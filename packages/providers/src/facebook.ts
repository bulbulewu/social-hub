// FacebookProvider — Meta Graph API (Phase 3, Prompt 3.1; Meta
// workstream A: server-token connect + exact error mapping).
//
// Official docs consulted 2026-11-28 (see docs/API_NOTES.md for the
// full list): Graph API v26.0, host graph.facebook.com; videos on
// graph-video.facebook.com; Reels via the /video_reels edge with
// rupload.facebook.com. Permissions: pages_show_list,
// pages_read_engagement, pages_manage_posts (Advanced Access + App
// Review for public users; Development mode works on the developer's
// own Pages).
//
// Flow: OAuth login for the user's own Meta app (app id/secret from
// env only) -> short-lived user token -> exchange for a long-lived
// token (GET /oauth/access_token?grant_type=fb_exchange_token) ->
// Page token via GET /me/accounts -> token stored ONLY server-side
// (Supabase encrypted / Worker secret); the client only ever calls the
// Worker route /api/publish. Token expiry -> `needsReconnect` and a
// "reconnect needed" auth error, never a silent failure.
//
// Server-token mode (Worker secrets): when constructed with
// credentials {accessToken, accountId}, the access token IS the Page
// token, so connect() verifies it directly with
// GET /{page-id}?fields=id,name — a Page token cannot call
// /me/accounts (that needs a user token). An expired/invalid Page
// token (Graph OAuthException code 190) maps to kind "auth" with the
// exact message "Page token expired — generate a new long-lived token".
// Rate limits (HTTP 429, or error.code 4/17/32) map to kind
// "rate_limited" with retryAfterMs from the response when present.
//
// Endpoints used:
//   POST /{page-id}/feed        text/link (published=false +
//                                scheduled_publish_time for scheduling)
//   POST /{page-id}/photos      single image (url or multipart source)
//   POST /{page-id}/videos      video, host graph-video.facebook.com
//   POST /{page-id}/video_reels Reels: upload_phase=start -> upload to
//                                rupload.facebook.com -> upload_phase=finish
// Demo mode (no credentials): every call is answered by the recorded
// fixtures in src/fixtures.ts and labelled "ডেমো মোড" in the UI.

import { BaseProvider, HttpFailure, type BaseProviderOptions } from "./base";
import {
  errorMessageFromBody,
  type HttpClient,
  type HttpResponse,
} from "./http";
import type {
  ConnectResult,
  DirectMessageInput,
  DirectMessageResult,
  FirstCommentInput,
  FirstCommentResult,
  PostInput,
  ProviderError,
  ProviderMetrics,
  PublishResult,
} from "./types";

export const GRAPH_VERSION = "v26.0";
export const GRAPH_HOST = `https://graph.facebook.com/${GRAPH_VERSION}`;
export const GRAPH_VIDEO_HOST = `https://graph-video.facebook.com/${GRAPH_VERSION}`;

/** Exact message for an expired/invalid Page token (Graph code 190). */
export const PAGE_TOKEN_EXPIRED_MESSAGE =
  "Page token expired — generate a new long-lived token";

/**
 * An HTTP failure from a Meta Graph call, carrying the Graph error
 * code (body.error.code) when the platform sent one — e.g. 190
 * (OAuthException: token expired/invalid) or 4/17/32 (rate limits).
 * The shared base HttpFailure drops the code, so Meta adapters throw
 * this instead (see metaRequestJson) and map it in toProviderError.
 */
export class MetaHttpFailure extends HttpFailure {
  readonly metaCode?: number;
  constructor(
    status: number,
    message: string,
    retryAfterMs?: number,
    metaCode?: number,
  ) {
    super(status, message, retryAfterMs);
    this.metaCode = metaCode;
  }
}

/** Read body.error.code from a Graph error envelope, when present. */
export function metaCodeFromBody(body: unknown): number | undefined {
  if (typeof body === "object" && body !== null) {
    const err = (body as Record<string, unknown>).error;
    if (err && typeof err === "object" && typeof (err as Record<string, unknown>).code === "number") {
      return (err as Record<string, unknown>).code as number;
    }
  }
  return undefined;
}

/**
 * Same contract as BaseProvider.requestJson, but failures are thrown
 * as MetaHttpFailure with the Graph error code attached, so
 * mapMetaError can map them exactly. Meta adapters override
 * requestJson to delegate here.
 */
export async function metaRequestJson(
  http: HttpClient,
  url: string,
  init: { method?: string; headers?: Record<string, string>; body?: unknown },
): Promise<{ status: number; body: unknown; headers: HttpResponse["headers"] }> {
  const res = await http(url, {
    method: init.method ?? "GET",
    headers: {
      ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(init.headers ?? {}),
    },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  const text = await res.text();
  let body: unknown = text;
  try {
    body = text ? (JSON.parse(text) as unknown) : {};
  } catch {
    body = { message: text };
  }
  if (!res.ok) {
    const retryAfter = res.headers.get("retry-after");
    throw new MetaHttpFailure(
      res.status,
      errorMessageFromBody(body, `HTTP ${res.status}`),
      retryAfter ? Number(retryAfter) * 1000 : undefined,
      metaCodeFromBody(body),
    );
  }
  return { status: res.status, body, headers: res.headers };
}

/**
 * Exact Meta error mapping shared by the Facebook and Instagram
 * adapters. Returns null when the error is not a Meta-mapped one and
 * the caller should fall back to the base mapping.
 *  - Graph OAuthException code 190 (expired/invalid token) -> kind
 *    "auth" with the exact PAGE_TOKEN_EXPIRED_MESSAGE.
 *  - HTTP 429, or Graph error code 4/17/32 (rate limits) -> kind
 *    "rate_limited", retryAfterMs from the response when present.
 */
export function mapMetaError(err: unknown, providerId: string): ProviderError | null {
  if (err instanceof MetaHttpFailure) {
    if (err.metaCode === 190) {
      return {
        kind: "auth",
        message: PAGE_TOKEN_EXPIRED_MESSAGE,
        permanent: true,
      };
    }
    if (
      err.status === 429 ||
      err.metaCode === 4 ||
      err.metaCode === 17 ||
      err.metaCode === 32
    ) {
      return {
        kind: "rate_limited",
        message:
          `${providerId}: Meta rate limit` +
          (err.metaCode !== undefined ? ` (error code ${err.metaCode})` : "") +
          " — retry later",
        retryAfterMs: err.retryAfterMs,
      };
    }
  }
  return null;
}

export class FacebookProvider extends BaseProvider {
  constructor(options: BaseProviderOptions = {}) {
    super(
      "facebook",
      { text: true, image: true, video: true, carousel: true, schedulingNative: true },
      options,
    );
  }

  /** Meta Graph calls carry the error code — map it exactly. */
  protected override async requestJson(
    url: string,
    init: { method?: string; headers?: Record<string, string>; body?: unknown },
  ): Promise<{ status: number; body: unknown; headers: HttpResponse["headers"] }> {
    return metaRequestJson(this.http, url, init);
  }

  protected override toProviderError(err: unknown): ProviderError {
    return mapMetaError(err, this.id) ?? super.toProviderError(err);
  }

  /** Meta OAuth authorize URL (Facebook Login, Pages permissions). */
  override beginOAuth(redirectUri: string, state?: string): string | null {
    const clientId = this.credentials.clientId;
    if (this.demoMode || !clientId) return null;
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      scope: "pages_show_list,pages_read_engagement,pages_manage_posts,pages_manage_engagement",
      response_type: "code",
      ...(state ? { state } : {}),
    });
    return `https://www.facebook.com/${GRAPH_VERSION}/dialog/oauth?${params.toString()}`;
  }

  protected async fetchAccount(): Promise<{ accountId: string; displayName: string }> {
    const pageId = this.credentials.accountId;
    if (pageId) {
      // Server-token mode (Worker secrets): the stored token IS the
      // Page token, so verify it directly against the Page. A Page
      // token cannot call /me/accounts — that needs a user token.
      // An expired token fails here with Graph code 190 (mapped to
      // the exact "Page token expired" auth error by toProviderError).
      const { body } = await this.requestJson(
        `${GRAPH_HOST}/${pageId}?fields=id,name`,
        { headers: this.authHeaders() },
      );
      const page = body as { id?: string; name?: string };
      if (!page.id) {
        throw new Error("Facebook Page lookup did not return a Page id");
      }
      return { accountId: page.id, displayName: page.name ?? page.id };
    }
    // OAuth mode: user token -> list the Pages it manages.
    const { body } = await this.requestJson(`${GRAPH_HOST}/me/accounts`, {
      headers: this.authHeaders(),
    });
    const data = (body as { data?: { id: string; name: string; access_token: string }[] }).data ?? [];
    const page = data[0];
    if (!page) {
      throw new Error("no Facebook Page found for this account — the user must manage at least one Page");
    }
    // The Page token is what publishes; keep it server-side only.
    this.credentials = { ...this.credentials, accessToken: page.access_token, accountId: page.id };
    return { accountId: page.id, displayName: page.name };
  }

  protected async doRefreshToken(): Promise<string> {
    // Exchange the short-lived user token for a long-lived one (60 days);
    // a Page token derived from it does not expire. Needs the app id +
    // secret server-side — both come from Worker env, never from code.
    const appId = this.credentials.clientId;
    if (!appId) throw new Error("cannot refresh: no Meta app id configured (env META_APP_ID)");
    const url =
      `${GRAPH_HOST}/oauth/access_token?grant_type=fb_exchange_token` +
      `&client_id=${encodeURIComponent(appId)}` +
      `&fb_exchange_token=${encodeURIComponent(this.credentials.accessToken ?? "")}`;
    const { body } = await this.requestJson(url, { headers: this.authHeaders() });
    const expiresIn = (body as { expires_in?: number }).expires_in ?? 60 * 24 * 60 * 60;
    return new Date(Date.now() + expiresIn * 1000).toISOString();
  }

  /**
   * Comment-to-DM (Phase 8): send one private message from the Page.
   * Endpoint: POST /{page-id}/messages, messaging_type=RESPONSE.
   * Needs the pages_messaging permission (App Review for public use;
   * Development mode works on the developer's own Pages). Idempotent
   * on dm.id — a retry returns the original result, never a second DM.
   */
  async sendDirectMessage(dm: DirectMessageInput): Promise<DirectMessageResult> {
    return this.doSendDirectMessage(dm, GRAPH_HOST);
  }

  /**
   * First comment (Phase C): POST /{post-id}/comments with the Page
   * token. Needs the pages_manage_engagement permission on the token
   * (App Review for public users; Development mode works on the
   * developer's own Pages). A token without it fails here with a
   * permission error — recorded on the target, never faked.
   */
  async postFirstComment(input: FirstCommentInput): Promise<FirstCommentResult> {
    return this.doPostFirstComment(input, async (externalId, text) => {
      const { body } = await this.requestJson(`${GRAPH_HOST}/${externalId}/comments`, {
        method: "POST",
        headers: this.authHeaders(),
        body: { message: text },
      });
      return (body as { id?: string }).id;
    });
  }

  protected async doPublish(post: PostInput): Promise<PublishResult> {
    const pageId = this.accountId ?? this.credentials.accountId;
    if (!pageId) return this.validationResult("no Facebook Page selected — connect a Page first");
    const media = post.media ?? [];
    const video = media.find((m) => m.kind === "video");
    const images = media.filter((m) => m.kind === "image");
    const scheduled = this.scheduledParams(post);

    if (video) {
      // Reels are short vertical videos; regular videos use /videos.
      // The adapter treats a video with a Reels-length body the same way
      // the docs do: /video_reels when the caller marks it a Reel is a
      // Phase 7 concern — here /videos is the documented video path.
      const { body } = await this.requestJson(`${GRAPH_VIDEO_HOST}/${pageId}/videos`, {
        method: "POST",
        headers: this.authHeaders(),
        body: {
          file_url: video.url,
          title: post.body.slice(0, 100),
          description: post.body,
          ...scheduled,
        },
      });
      return this.okResult(body);
    }

    if (images.length === 1) {
      const { body } = await this.requestJson(`${GRAPH_HOST}/${pageId}/photos`, {
        method: "POST",
        headers: this.authHeaders(),
        body: { url: images[0].url, caption: post.body, ...scheduled },
      });
      return this.okResult(body);
    }

    if (images.length > 1) {
      // Multi-photo: upload each unpublished, then attach to one feed post.
      const attached: { media_fbid: string }[] = [];
      for (const img of images) {
        const { body } = await this.requestJson(`${GRAPH_HOST}/${pageId}/photos`, {
          method: "POST",
          headers: this.authHeaders(),
          body: { url: img.url, published: false },
        });
        attached.push({ media_fbid: String((body as { id: string }).id) });
      }
      const { body } = await this.requestJson(`${GRAPH_HOST}/${pageId}/feed`, {
        method: "POST",
        headers: this.authHeaders(),
        body: { message: post.body, attached_media: attached, ...scheduled },
      });
      return this.okResult(body);
    }

    const { body } = await this.requestJson(`${GRAPH_HOST}/${pageId}/feed`, {
      method: "POST",
      headers: this.authHeaders(),
      body: { message: post.body, ...scheduled },
    });
    return this.okResult(body);
  }

  /** Native scheduling: published=false + Unix scheduled_publish_time. */
  private scheduledParams(post: PostInput): Record<string, unknown> {
    if (!post.scheduledAt) return { published: true };
    const at = new Date(post.scheduledAt).getTime();
    if (Number.isNaN(at) || at <= Date.now()) return { published: true };
    return { published: false, scheduled_publish_time: Math.floor(at / 1000) };
  }

  private okResult(body: unknown): PublishResult {
    const id = (body as { id?: string; post_id?: string }).post_id
      ?? (body as { id?: string }).id;
    return {
      ok: true,
      externalId: id,
      publishedAt: new Date().toISOString(),
      url: id ? `https://www.facebook.com/${id}` : undefined,
    };
  }

  protected async doGetMetrics(externalId: string): Promise<ProviderMetrics> {
    const { body } = await this.requestJson(
      `${GRAPH_HOST}/${externalId}?fields=likes.summary(true),comments.summary(true),shares`,
      { headers: this.authHeaders() },
    );
    const b = body as {
      likes?: { summary?: { total_count?: number } };
      comments?: { summary?: { total_count?: number } };
      shares?: { count?: number };
    };
    const likes = b.likes?.summary?.total_count ?? 0;
    const comments = b.comments?.summary?.total_count ?? 0;
    const shares = b.shares?.count ?? 0;
    return {
      externalId,
      reach: 0,
      impressions: likes + comments + shares,
      likes,
      comments,
      shares,
      fetchedAt: new Date().toISOString(),
    };
  }
}

export type { ConnectResult };
