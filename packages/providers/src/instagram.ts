// InstagramProvider — Instagram API with Unified Login
// (Phase 3, Prompt 3.1; Meta workstream A: server-token connect +
// exact error mapping; adapted 2026-12-12 from Instagram Login to
// Unified Login).
//
// Meta no longer offers "API setup with Instagram login" for newer
// apps. The app's token is a Business Integration System User
// Access Token (never expires) from the Unified Login setup, so —
// per Meta's Unified Login migration guide (updated Oct 2026) —
// every call goes to graph.facebook.com with the explicit IG
// professional account id, and the permissions are the
// Facebook-Login family: instagram_basic,
// instagram_content_publish (plus pages_show_list /
// pages_read_engagement for the Page link). The old Instagram
// Login setup used graph.instagram.com with
// instagram_business_basic / instagram_business_content_publish;
// that token type is no longer issued to this app.
//
// Only Instagram Professional accounts (Business or Creator) can
// publish. On this host the IG User node has no account_type field
// (that is an Instagram Login field) — professional status is
// proven by the Page-link check below: only a professional account
// appears as a Page's instagram_business_account.
//
// Publishing is ALWAYS three steps, never one call:
//   1. POST /{ig-user-id}/media — create a container
//      (image_url | video_url + media_type=REELS, caption)
//   2. GET /{container-id}?fields=status_code — poll until FINISHED
//      (Meta guidance: about once a minute, up to ~5 minutes)
//   3. POST /{ig-user-id}/media_publish?creation_id=… — publish
// Carousels: one child container per item (is_carousel_item=true),
// then a parent container (media_type=CAROUSEL, children=[…]).
// After a successful publish the adapter best-effort fetches
// GET /{media-id}?fields=permalink for PublishResult.url — a failed
// permalink lookup never fails the publish.
// Scheduling is NOT native to the Instagram API — our scheduler
// publishes at the due time instead (see scheduler, Phase 2).
// Daily cap: 50 API-published posts per rolling 24h (read it live via
// GET /{ig-user-id}/content_publishing_limit).
//
// Server-token mode (Worker secrets): constructed with credentials
// {accessToken, accountId}, connect() verifies the IG account
// directly with GET /{ig-user-id}?fields=id,username. When
// credentials.pageId is also supplied, the Page link is verified
// with GET /{page-id}?fields=instagram_business_account,
// connected_instagram_account — either field must return this IG
// id, else connect fails with a clear "not linked" error. That
// check tries credentials.pageAccessToken first, then the IG
// token: Graph omits the linkage fields for a token without
// instagram_basic (the Page token), while the IG system-user
// token carries it. See verifyPageLink.
// Demo mode: fixtures answer every step; labelled "ডেমো মোড" in UI.

import { BaseProvider, type BaseProviderOptions } from "./base";
import { GRAPH_HOST, mapMetaError, metaRequestJson } from "./facebook";
import type { DirectMessageInput, DirectMessageResult, FirstCommentInput, FirstCommentResult, PostInput, ProviderError, ProviderMetrics, PublishResult } from "./types";
import type { HttpResponse } from "./http";

/**
 * Instagram Graph host. Unified Login (and Facebook Login) tokens
 * are called on graph.facebook.com — the same host as the Facebook
 * adapter; graph.instagram.com only accepts Instagram Login
 * tokens, which Meta no longer issues to newer apps.
 */
export const INSTAGRAM_GRAPH_HOST = GRAPH_HOST;

const MAX_POLLS = 5;

export class InstagramProvider extends BaseProvider {
  constructor(options: BaseProviderOptions = {}) {
    super(
      "instagram",
      { text: false, image: true, video: true, carousel: true, schedulingNative: true },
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

  /**
   * No OAuth authorize URL: Meta retired the Instagram Login
   * authorize flow (instagram.com/oauth/authorize with
   * instagram_business_* scopes) for newer apps, and Unified Login
   * onboarding runs through a dashboard configuration login URL
   * (config_id) this deployment does not use. Instagram connects
   * with the server token from Worker secrets instead (Settings →
   * Meta setup → Connect), so the UI shows setup steps, not an
   * OAuth button.
   */
  override beginOAuth(_redirectUri: string, _state?: string): string | null {
    return null;
  }

  protected async fetchAccount(): Promise<{ accountId: string; displayName: string }> {
    const igUserId = this.credentials.accountId;
    if (!igUserId) {
      // Unified Login calls use the explicit IG professional
      // account id — /me resolves to the system user, not the IG
      // account, so there is no token-only discovery path.
      throw new Error(
        "Instagram user id is not configured — set META_IG_USER_ID in Worker secrets",
      );
    }
    // Server-token mode (Worker secrets): verify the IG account
    // directly — no /me/accounts round-trip.
    const account = await this.verifyInstagramAccount(igUserId);
    await this.verifyPageLink(igUserId);
    return account;
  }

  /**
   * GET /{ig-user-id}?fields=id,username on graph.facebook.com.
   * The IG User node on this host has no account_type field (that
   * is Instagram Login only); professional status is proven by the
   * Page-link check — only a Business/Creator account appears as a
   * Page's instagram_business_account.
   */
  private async verifyInstagramAccount(
    igUserId: string,
  ): Promise<{ accountId: string; displayName: string }> {
    const { body } = await this.requestJson(
      `${INSTAGRAM_GRAPH_HOST}/${igUserId}?fields=id,username`,
      { headers: this.authHeaders() },
    );
    const acc = body as { id?: string; username?: string };
    if (!acc.id) {
      throw new Error("Instagram account lookup did not return an account id");
    }
    return { accountId: acc.id, displayName: acc.username ?? acc.id };
  }

  /**
   * When credentials.pageId is set, verify the IG account is linked
   * to that Facebook Page: GET /{page-id}?fields=
   * instagram_business_account,connected_instagram_account must
   * return this IG id in either field. Tries the Page token first
   * (when supplied), then the IG token: Graph field-level
   * permission filtering silently OMITS the linkage fields for a
   * token without instagram_basic — which the Page token does not
   * carry — while the IG system-user token does (verified live
   * 2026-12-12). A failed/erroring attempt never aborts the check
   * while another token can still prove the link. Skipped when no
   * pageId is configured.
   */
  private async verifyPageLink(igUserId: string): Promise<void> {
    const pageId = this.credentials.pageId;
    if (!pageId) return;
    const attempts: { label: string; headers: Record<string, string> }[] = [];
    const pageToken = this.credentials.pageAccessToken;
    if (pageToken) {
      attempts.push({
        label: "page-token",
        headers: { Authorization: `Bearer ${pageToken}` },
      });
    }
    if (!pageToken || pageToken !== this.credentials.accessToken) {
      attempts.push({ label: "ig-token", headers: this.authHeaders() });
    }
    const observed: string[] = [];
    for (const { label, headers } of attempts) {
      try {
        const { body } = await this.requestJson(
          `${GRAPH_HOST}/${pageId}?fields=instagram_business_account,connected_instagram_account`,
          { headers },
        );
        const fields = body as {
          instagram_business_account?: { id?: string };
          connected_instagram_account?: { id?: string };
        };
        const businessId = fields.instagram_business_account?.id;
        const connectedId = fields.connected_instagram_account?.id;
        if (businessId === igUserId || connectedId === igUserId) return;
        observed.push(
          `${label}: instagram_business_account=${businessId ?? "absent"}, ` +
            `connected_instagram_account=${connectedId ?? "absent"}`,
        );
      } catch (err) {
        observed.push(
          `${label}: ${err instanceof Error ? err.message : "request failed"}`,
        );
      }
    }
    console.error(
      `instagram Page-link check: no match for page ${pageId}, ig ${igUserId} — ${observed.join("; ")}`,
    );
    throw new Error(
      "Instagram account is not linked to this Facebook Page — link the Business/Creator account to the Page in Meta Business Suite first",
    );
  }

  /**
   * Comment-to-DM (Phase 8): send one private message from the IG
   * professional account. Endpoint: POST /{ig-user-id}/messages,
   * messaging_type=RESPONSE, on graph.facebook.com. Needs
   * instagram_manage_messages — the Unified Login system-user token
   * carries it. Idempotent on dm.id.
   */
  async sendDirectMessage(dm: DirectMessageInput): Promise<DirectMessageResult> {
    return this.doSendDirectMessage(dm, GRAPH_HOST);
  }

  /**
   * First comment (Phase C): POST /{media-id}/comments on the
   * published media. Needs the instagram_manage_comments permission
   * on the token; without it Meta returns a permission error, which
   * the scheduler records on the target instead of faking success.
   */
  async postFirstComment(input: FirstCommentInput): Promise<FirstCommentResult> {
    return this.doPostFirstComment(input, async (externalId, text) => {
      const { body } = await this.requestJson(
        `${INSTAGRAM_GRAPH_HOST}/${externalId}/comments`,
        {
          method: "POST",
          headers: this.authHeaders(),
          body: { message: text },
        },
      );
      return (body as { id?: string }).id;
    });
  }

  protected async doPublish(post: PostInput): Promise<PublishResult> {
    const igUserId = this.accountId ?? this.credentials.accountId;
    if (!igUserId) return this.validationResult("no Instagram account connected");
    const media = post.media ?? [];
    if (media.length === 0) {
      return this.validationResult("Instagram needs an image or video — text-only posts are not supported");
    }
    const video = media.find((m) => m.kind === "video");
    const images = media.filter((m) => m.kind === "image");

    let containerId: string;
    if (video) {
      containerId = await this.createContainer(igUserId, {
        media_type: "REELS",
        video_url: video.url,
        caption: post.body,
        share_to_feed: true,
      });
    } else if (images.length === 1) {
      containerId = await this.createContainer(igUserId, {
        image_url: images[0].url,
        caption: post.body,
      });
    } else {
      // Carousel: child containers, then a parent CAROUSEL container.
      const children: string[] = [];
      for (const img of images.slice(0, 10)) {
        children.push(
          await this.createContainer(igUserId, { image_url: img.url, is_carousel_item: true }),
        );
      }
      containerId = await this.createContainer(igUserId, {
        media_type: "CAROUSEL",
        caption: post.body,
        children,
      });
    }

    await this.waitForFinished(containerId);
    const { body } = await this.requestJson(`${INSTAGRAM_GRAPH_HOST}/${igUserId}/media_publish`, {
      method: "POST",
      headers: this.authHeaders(),
      body: { creation_id: containerId },
    });
    const id = (body as { id?: string }).id;
    return {
      ok: true,
      externalId: id,
      publishedAt: new Date().toISOString(),
      url: await this.fetchPermalink(id),
    };
  }

  private async createContainer(
    igUserId: string,
    fields: Record<string, unknown>,
  ): Promise<string> {
    const { body } = await this.requestJson(`${INSTAGRAM_GRAPH_HOST}/${igUserId}/media`, {
      method: "POST",
      headers: this.authHeaders(),
      body: fields,
    });
    const id = (body as { id?: string }).id;
    if (!id) throw new Error("Instagram did not return a container id");
    return id;
  }

  /** Poll the container until FINISHED (Meta: ~once a minute, ≤5 min). */
  private async waitForFinished(containerId: string): Promise<void> {
    for (let attempt = 0; attempt < MAX_POLLS; attempt++) {
      const { body } = await this.requestJson(
        `${INSTAGRAM_GRAPH_HOST}/${containerId}?fields=status_code`,
        { headers: this.authHeaders() },
      );
      const status = (body as { status_code?: string }).status_code;
      if (status === "FINISHED") return;
      if (status === "ERROR" || status === "EXPIRED") {
        throw new Error(`Instagram media processing failed (status ${status})`);
      }
      // IN_PROGRESS (or unknown): wait. In demo mode the fixture answers
      // FINISHED at once, so this sleep never runs in tests.
      await this.sleep(60_000);
    }
    throw new Error("Instagram media did not finish processing in time (5 polls)");
  }

  /**
   * Best-effort permalink lookup for a published media id. A failed
   * lookup returns undefined — it never fails a successful publish.
   */
  private async fetchPermalink(mediaId: string | undefined): Promise<string | undefined> {
    if (!mediaId) return undefined;
    try {
      const { body } = await this.requestJson(
        `${INSTAGRAM_GRAPH_HOST}/${mediaId}?fields=permalink`,
        { headers: this.authHeaders() },
      );
      const permalink = (body as { permalink?: string }).permalink;
      return typeof permalink === "string" && permalink ? permalink : undefined;
    } catch {
      return undefined;
    }
  }

  protected async doGetMetrics(externalId: string): Promise<ProviderMetrics> {
    // Insights need instagram_manage_insights; the posting
    // permissions alone do not grant them, so metrics are best-effort.
    const { body } = await this.requestJson(
      `${INSTAGRAM_GRAPH_HOST}/${externalId}?fields=like_count,comments_count`,
      { headers: this.authHeaders() },
    );
    const b = body as { like_count?: number; comments_count?: number };
    return {
      externalId,
      reach: 0,
      impressions: 0,
      likes: b.like_count ?? 0,
      comments: b.comments_count ?? 0,
      shares: 0,
      fetchedAt: new Date().toISOString(),
    };
  }
}
