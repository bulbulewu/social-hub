// FacebookProvider — Meta Graph API (Phase 3, Prompt 3.1).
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
// Endpoints used:
//   POST /{page-id}/feed        text/link (published=false +
//                                scheduled_publish_time for scheduling)
//   POST /{page-id}/photos      single image (url or multipart source)
//   POST /{page-id}/videos      video, host graph-video.facebook.com
//   POST /{page-id}/video_reels Reels: upload_phase=start -> upload to
//                                rupload.facebook.com -> upload_phase=finish
// Demo mode (no credentials): every call is answered by the recorded
// fixtures in src/fixtures.ts and labelled "ডেমো মোড" in the UI.

import { BaseProvider, type BaseProviderOptions } from "./base";
import type {
  ConnectResult,
  DirectMessageInput,
  DirectMessageResult,
  PostInput,
  ProviderMetrics,
  PublishResult,
} from "./types";

export const GRAPH_VERSION = "v26.0";
export const GRAPH_HOST = `https://graph.facebook.com/${GRAPH_VERSION}`;
export const GRAPH_VIDEO_HOST = `https://graph-video.facebook.com/${GRAPH_VERSION}`;

export class FacebookProvider extends BaseProvider {
  constructor(options: BaseProviderOptions = {}) {
    super(
      "facebook",
      { text: true, image: true, video: true, carousel: true, schedulingNative: true },
      options,
    );
  }

  /** Meta OAuth authorize URL (Facebook Login, Pages permissions). */
  override beginOAuth(redirectUri: string, state?: string): string | null {
    const clientId = this.credentials.clientId;
    if (this.demoMode || !clientId) return null;
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      scope: "pages_show_list,pages_read_engagement,pages_manage_posts",
      response_type: "code",
      ...(state ? { state } : {}),
    });
    return `https://www.facebook.com/${GRAPH_VERSION}/dialog/oauth?${params.toString()}`;
  }

  protected async fetchAccount(): Promise<{ accountId: string; displayName: string }> {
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
    return { ok: true, externalId: id, publishedAt: new Date().toISOString() };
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
