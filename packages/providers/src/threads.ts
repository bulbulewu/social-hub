// ThreadsProvider — Meta Threads API (v1.0).
//
// Official docs consulted 2026-12-02 (see docs/API_NOTES.md):
//   Host: https://graph.threads.net/v1.0 (also graph.threads.com —
//     the official overview says both work; the current docs'
//     examples use graph.threads.com).
//   Publishing is ALWAYS container -> poll -> publish, like Instagram:
//     1. POST /v1.0/me/threads — create a container
//        (media_type TEXT | IMAGE | VIDEO | CAROUSEL, text,
//         image_url | video_url; carousel children first with
//         is_carousel_item=true, then a parent CAROUSEL container
//         with children=[…]).
//     2. GET /v1.0/{container-id}?fields=status — poll until
//        FINISHED (media needs processing time; TEXT posts publish
//        without waiting).
//     3. POST /v1.0/me/threads_publish {creation_id} — publish.
//   Account: GET /v1.0/me?fields=id,username.
//   Metrics: GET /v1.0/{media-id}/insights?metric=views,likes,
//     replies,reposts,quotes,shares -> {data: [{name, values:
//     [{value}]}]} (scope threads_manage_insights).
//   Quota: GET /v1.0/{threads-user-id}/threads_publishing_limit
//     (250 API-published posts per profile per 24h).
//   OAuth (Meta Threads API docs, "Get Access Tokens", updated
//     2026-08-12, checked 2026-12-02): the Authorization Window is
//     https://threads.com/oauth/authorize ?client_id&redirect_uri&
//     scope&response_type=code (NOT threads.net — Meta moved Threads
//     from threads.net to threads.com); code exchange POST
//     https://graph.threads.com/oauth/access_token (form-encoded,
//     client_secret = the THREADS app secret, not the app's main
//     secret) -> short-lived token (1h); long-lived exchange GET
//     https://graph.threads.com/access_token?
//     grant_type=th_exchange_token&client_secret&access_token
//     (60 days); refresh GET https://graph.threads.com/
//     refresh_access_token?grant_type=th_refresh_token&access_token
//     (no secret; token must be at least 24h old and not expired;
//     new token good for another 60 days — an expired token can ONLY
//     be replaced by doing the OAuth flow again).
//     The API host graph.threads.net is still supported per the
//     official overview, so the v1.0 calls keep it; only the OAuth
//     URLs use the .com host the current docs show.
//   Scopes: threads_basic (required for everything),
//     threads_content_publish (publish), threads_manage_insights
//     (metrics). threads_manage_insights needs App Review for
//     public users; in Development mode it works for the app owner
//     and added testers.
//   Limits: text ≤500 characters; image JPEG/PNG via public URL;
//     video MP4/MOV up to 5 minutes; carousel up to 10 items;
//     250 posts/day/profile. No native scheduling — the Social Hub
//     scheduler publishes at the due time instead.
//   Same Meta app family as Facebook/Instagram, but the app needs
//   the "Access the Threads API" use case and its own Threads app
//   secret. Since Sept 2025 no Instagram link is required.
// Demo mode: fixtures answer every step; labelled "ডেমো মোড" in UI.

import { BaseProvider, HttpFailure, type BaseProviderOptions } from "./base";
import type { PostInput, ProviderMetrics, PublishResult } from "./types";

export const THREADS_API_BASE = "https://graph.threads.net/v1.0";
/** Authorize host per the CURRENT Meta docs (threads.com, not threads.net). */
export const THREADS_OAUTH_URL = "https://threads.com/oauth/authorize";
/** Token endpoints use the .com host the current Meta docs' examples show. */
export const THREADS_TOKEN_BASE = "https://graph.threads.com";
export const THREADS_SCOPES = [
  "threads_basic",
  "threads_content_publish",
  "threads_manage_insights",
];
/** Threads post text limit (characters). */
export const THREADS_TEXT_LIMIT = 500;
/** Carousel: up to 10 items. */
export const THREADS_CAROUSEL_MAX = 10;
const MAX_POLLS = 5;
/** Media containers need ~30s of processing before they can publish. */
const POLL_WAIT_MS = 30_000;

export class ThreadsProvider extends BaseProvider {
  constructor(options: BaseProviderOptions = {}) {
    super(
      "threads",
      { text: true, image: true, video: true, carousel: true, schedulingNative: false },
      options,
    );
  }

  override beginOAuth(redirectUri: string, state?: string): string | null {
    const clientId = this.credentials.clientId;
    if (this.demoMode || !clientId) return null;
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      scope: THREADS_SCOPES.join(","),
      response_type: "code",
      ...(state ? { state } : {}),
    });
    return `${THREADS_OAUTH_URL}?${params.toString()}`;
  }

  /**
   * Live-mode token refresh: the th_refresh_token grant. Unlike the
   * code exchange and the long-lived exchange, the refresh needs NO
   * app secret — just the current long-lived token, which must be at
   * least 24 hours old and not yet expired. An expired token cannot
   * be refreshed at all: the user must do the OAuth flow again
   * (the base class then surfaces needsReconnect).
   */
  protected override async doRefreshToken(): Promise<string> {
    const token = this.credentials.accessToken;
    if (!token) {
      throw new HttpFailure(401, "threads: cannot refresh — no access token stored");
    }
    const url =
      `${THREADS_TOKEN_BASE}/refresh_access_token` +
      `?grant_type=th_refresh_token&access_token=${encodeURIComponent(token)}`;
    const { body } = await this.requestJson(url, { headers: this.authHeaders() });
    const refreshed = body as { access_token?: string; expires_in?: number };
    if (!refreshed.access_token) {
      throw new Error("threads: token refresh returned no access token");
    }
    this.credentials = { ...this.credentials, accessToken: refreshed.access_token };
    return new Date(Date.now() + (refreshed.expires_in ?? 60 * 24 * 60 * 60) * 1000).toISOString();
  }

  protected async fetchAccount(): Promise<{ accountId: string; displayName: string }> {
    const { body } = await this.requestJson(`${THREADS_API_BASE}/me?fields=id,username`, {
      headers: this.authHeaders(),
    });
    const me = body as { id?: string; username?: string };
    if (!me.id) throw new Error("could not resolve the Threads account (/me)");
    return { accountId: me.id, displayName: me.username ?? me.id };
  }

  protected async doPublish(post: PostInput): Promise<PublishResult> {
    if (post.body.length > THREADS_TEXT_LIMIT) {
      return this.validationResult(
        `Threads posts hold at most ${THREADS_TEXT_LIMIT} characters — this post has ${post.body.length}`,
      );
    }
    const media = post.media ?? [];
    const video = media.find((m) => m.kind === "video");
    const images = media.filter((m) => m.kind === "image");

    let containerId: string;
    let needsPoll = false;
    if (video) {
      containerId = await this.createContainer({
        media_type: "VIDEO",
        video_url: video.url,
        text: post.body,
      });
      needsPoll = true;
    } else if (images.length === 1) {
      containerId = await this.createContainer({
        media_type: "IMAGE",
        image_url: images[0].url,
        text: post.body,
      });
      needsPoll = true;
    } else if (images.length > 1) {
      if (images.length > THREADS_CAROUSEL_MAX) {
        return this.validationResult(
          `Threads carousels hold at most ${THREADS_CAROUSEL_MAX} items — this post has ${images.length}`,
        );
      }
      const children: string[] = [];
      for (const img of images) {
        children.push(
          await this.createContainer({ media_type: "IMAGE", image_url: img.url, is_carousel_item: true }),
        );
      }
      containerId = await this.createContainer({
        media_type: "CAROUSEL",
        children,
        text: post.body,
      });
      needsPoll = true;
    } else {
      containerId = await this.createContainer({ media_type: "TEXT", text: post.body });
    }

    // Media containers must finish processing before they can be
    // published (TEXT containers publish straight away).
    if (needsPoll) await this.waitForFinished(containerId);

    const { body } = await this.requestJson(`${THREADS_API_BASE}/me/threads_publish`, {
      method: "POST",
      headers: this.authHeaders(),
      body: { creation_id: containerId },
    });
    const id = (body as { id?: string }).id;
    if (!id) throw new Error("Threads did not return a media id");
    return { ok: true, externalId: id, publishedAt: new Date().toISOString() };
  }

  private async createContainer(fields: Record<string, unknown>): Promise<string> {
    const { body } = await this.requestJson(`${THREADS_API_BASE}/me/threads`, {
      method: "POST",
      headers: this.authHeaders(),
      body: fields,
    });
    const id = (body as { id?: string }).id;
    if (!id) throw new Error("Threads did not return a container id");
    return id;
  }

  /** Poll the container until FINISHED (media processing takes ~30s). */
  private async waitForFinished(containerId: string): Promise<void> {
    for (let attempt = 0; attempt < MAX_POLLS; attempt++) {
      const { body } = await this.requestJson(
        `${THREADS_API_BASE}/${containerId}?fields=status`,
        { headers: this.authHeaders() },
      );
      const status = (body as { status?: string }).status;
      if (status === "FINISHED") return;
      if (status === "ERROR" || status === "EXPIRED") {
        throw new Error(`Threads media processing failed (status ${status})`);
      }
      // IN_PROGRESS (or unknown): wait. In demo mode the fixture
      // answers FINISHED at once, so this sleep never runs in tests.
      await this.sleep(POLL_WAIT_MS);
    }
    throw new Error("Threads media did not finish processing in time (5 polls)");
  }

  protected async doGetMetrics(externalId: string): Promise<ProviderMetrics> {
    const { body } = await this.requestJson(
      `${THREADS_API_BASE}/${encodeURIComponent(externalId)}/insights` +
        `?metric=views,likes,replies,reposts,quotes,shares`,
      { headers: this.authHeaders() },
    );
    const values = parseThreadsInsights(body);
    return {
      externalId,
      // Threads documents views as total impressions, not unique reach.
      reach: values.views,
      impressions: values.views,
      likes: values.likes,
      comments: values.replies,
      // Reposts are the closest share signal; quotes have no field.
      shares: values.reposts,
      fetchedAt: new Date().toISOString(),
    };
  }
}

/**
 * Parse a Threads insights response:
 * { data: [{ name: "views", values: [{ value: 120 }] }, …] }.
 * Unknown shapes read as zeros rather than invented numbers.
 */
export function parseThreadsInsights(body: unknown): {
  views: number;
  likes: number;
  replies: number;
  reposts: number;
  quotes: number;
  shares: number;
} {
  const zero = { views: 0, likes: 0, replies: 0, reposts: 0, quotes: 0, shares: 0 };
  const data =
    typeof body === "object" && body !== null
      ? (body as { data?: unknown }).data
      : undefined;
  if (!Array.isArray(data)) return zero;
  const out = { ...zero };
  for (const row of data as { name?: string; values?: { value?: number }[] }[]) {
    if (typeof row?.name !== "string") continue;
    const key = row.name as keyof typeof out;
    if (!(key in out)) continue;
    out[key] = Number(row.values?.[0]?.value ?? 0);
  }
  return out;
}
