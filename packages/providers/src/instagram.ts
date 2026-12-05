// InstagramProvider — Instagram API with Instagram Login
// (Phase 3, Prompt 3.1; Meta workstream A: Instagram Login path,
// server-token connect + exact error mapping).
//
// Official docs consulted 2026-11-28 (see docs/API_NOTES.md):
// Instagram API with Instagram Login, host graph.instagram.com,
// Graph API v26.0. Only Instagram Professional accounts (Business or
// Creator) linked to a Facebook Page can publish. Permissions
// (Instagram Login): instagram_business_basic,
// instagram_business_content_publish, pages_show_list,
// pages_read_engagement. (The old Facebook Login path used
// instagram_basic / instagram_content_publish on graph.facebook.com —
// that path is no longer used by this adapter.)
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
// Server-token mode (Worker secrets): when constructed with
// credentials {accessToken, accountId}, connect() verifies the IG
// account directly with GET /{ig-user-id}?fields=id,username,
// account_type — the account MUST be BUSINESS or CREATOR (personal
// accounts cannot publish). When credentials.pageId is also supplied,
// the Page link is verified with
// GET /{page-id}?fields=instagram_business_account on
// graph.facebook.com — it must return this IG id, else connect fails
// with a clear "not linked" error.
// Demo mode: fixtures answer every step; labelled "ডেমো মোড" in UI.

import { BaseProvider, type BaseProviderOptions } from "./base";
import {
  GRAPH_HOST,
  GRAPH_VERSION,
  mapMetaError,
  metaRequestJson,
} from "./facebook";
import type { DirectMessageInput, DirectMessageResult, PostInput, ProviderError, ProviderMetrics, PublishResult } from "./types";
import type { HttpResponse } from "./http";

export const INSTAGRAM_GRAPH_HOST = `https://graph.instagram.com/${GRAPH_VERSION}`;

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
   * Instagram Login authorize URL. Scopes are EXACTLY
   * instagram_business_basic, instagram_business_content_publish,
   * pages_show_list, pages_read_engagement.
   */
  override beginOAuth(redirectUri: string, state?: string): string | null {
    const clientId = this.credentials.clientId;
    if (this.demoMode || !clientId) return null;
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      scope: "instagram_business_basic,instagram_business_content_publish,pages_show_list,pages_read_engagement",
      response_type: "code",
      ...(state ? { state } : {}),
    });
    return `https://www.instagram.com/oauth/authorize?${params.toString()}`;
  }

  protected async fetchAccount(): Promise<{ accountId: string; displayName: string }> {
    const igUserId = this.credentials.accountId;
    if (igUserId) {
      // Server-token mode (Worker secrets): verify the IG account
      // directly — no /me/accounts round-trip (that is Facebook Login).
      const account = await this.verifyInstagramAccount(igUserId);
      await this.verifyPageLink(igUserId);
      return account;
    }
    // OAuth mode (Instagram Login): /me resolves the IG user.
    const { body } = await this.requestJson(
      `${INSTAGRAM_GRAPH_HOST}/me?fields=id,username,account_type`,
      { headers: this.authHeaders() },
    );
    const me = body as { id?: string; username?: string; account_type?: string };
    if (!me.id) {
      throw new Error("Instagram did not return an account id — reconnect with Instagram Login");
    }
    const account = this.requireProfessionalAccount(me.id, me.username, me.account_type);
    await this.verifyPageLink(me.id);
    return account;
  }

  /** GET /{ig-user-id}?fields=id,username,account_type — must be BUSINESS or CREATOR. */
  private async verifyInstagramAccount(
    igUserId: string,
  ): Promise<{ accountId: string; displayName: string }> {
    const { body } = await this.requestJson(
      `${INSTAGRAM_GRAPH_HOST}/${igUserId}?fields=id,username,account_type`,
      { headers: this.authHeaders() },
    );
    const acc = body as { id?: string; username?: string; account_type?: string };
    if (!acc.id) {
      throw new Error("Instagram account lookup did not return an account id");
    }
    return this.requireProfessionalAccount(acc.id, acc.username, acc.account_type);
  }

  private requireProfessionalAccount(
    id: string,
    username: string | undefined,
    accountType: string | undefined,
  ): { accountId: string; displayName: string } {
    if (accountType !== "BUSINESS" && accountType !== "CREATOR") {
      throw new Error(
        "Instagram account must be a Business or Creator account to publish — personal accounts cannot publish via the API",
      );
    }
    return { accountId: id, displayName: username ?? id };
  }

  /**
   * When credentials.pageId is set, verify the IG account is linked
   * to that Facebook Page: GET /{page-id}?fields=
   * instagram_business_account on graph.facebook.com must return this
   * IG id. Skipped when no pageId is configured.
   */
  private async verifyPageLink(igUserId: string): Promise<void> {
    const pageId = this.credentials.pageId;
    if (!pageId) return;
    const { body } = await this.requestJson(
      `${GRAPH_HOST}/${pageId}?fields=instagram_business_account`,
      { headers: this.authHeaders() },
    );
    const linkedId = (body as { instagram_business_account?: { id?: string } })
      .instagram_business_account?.id;
    if (linkedId !== igUserId) {
      throw new Error(
        "Instagram account is not linked to this Facebook Page — link the Business/Creator account to the Page in Meta Business Suite first",
      );
    }
  }

  /**
   * Comment-to-DM (Phase 8): send one private message from the IG
   * professional account. Endpoint: POST /{ig-user-id}/messages,
   * messaging_type=RESPONSE. Needs instagram_manage_messages on the
   * Facebook Login path (instagram_business_manage_messages on
   * Instagram Login) — NEITHER scope is in this adapter's OAuth
   * scope list, so DMs need a scope decision before they can work
   * with an Instagram Login token; the call itself is unchanged and
   * still targets graph.facebook.com. Idempotent on dm.id.
   */
  async sendDirectMessage(dm: DirectMessageInput): Promise<DirectMessageResult> {
    return this.doSendDirectMessage(dm, GRAPH_HOST);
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
    // Insights need instagram_business_manage_insights; the posting
    // scopes alone do not grant them, so metrics are best-effort.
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
