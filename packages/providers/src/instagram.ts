// InstagramProvider — Instagram Graph API via Facebook Login
// (Phase 3, Prompt 3.1).
//
// Official docs consulted 2026-11-28 (see docs/API_NOTES.md):
// Instagram API with Facebook Login, host graph.facebook.com,
// Graph API v26.0. Only Instagram Professional accounts (Business or
// Creator) linked to a Facebook Page can publish. Permissions:
// instagram_basic + instagram_content_publish (Facebook Login path;
// the Instagram Login path uses instagram_business_basic /
// instagram_business_content_publish on graph.instagram.com — same
// container flow, different host/scopes).
//
// Publishing is ALWAYS three steps, never one call:
//   1. POST /{ig-user-id}/media — create a container
//      (image_url | video_url + media_type=REELS, caption)
//   2. GET /{container-id}?fields=status_code — poll until FINISHED
//      (Meta guidance: about once a minute, up to ~5 minutes)
//   3. POST /{ig-user-id}/media_publish?creation_id=… — publish
// Carousels: one child container per item (is_carousel_item=true),
// then a parent container (media_type=CAROUSEL, children=[…]).
// Scheduling is NOT native to the Instagram API — our scheduler
// publishes at the due time instead (see scheduler, Phase 2).
// Daily cap: 50 API-published posts per rolling 24h (read it live via
// GET /{ig-user-id}/content_publishing_limit).
// Demo mode: fixtures answer every step; labelled "ডেমো মোড" in UI.

import { BaseProvider, type BaseProviderOptions } from "./base";
import { GRAPH_HOST, GRAPH_VERSION } from "./facebook";
import type { DirectMessageInput, DirectMessageResult, PostInput, ProviderMetrics, PublishResult } from "./types";

const MAX_POLLS = 5;

export class InstagramProvider extends BaseProvider {
  constructor(options: BaseProviderOptions = {}) {
    super(
      "instagram",
      { text: false, image: true, video: true, carousel: true, schedulingNative: true },
      options,
    );
  }

  override beginOAuth(redirectUri: string, state?: string): string | null {
    const clientId = this.credentials.clientId;
    if (this.demoMode || !clientId) return null;
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      scope: "instagram_basic,instagram_content_publish,pages_show_list,pages_read_engagement",
      response_type: "code",
      ...(state ? { state } : {}),
    });
    return `https://www.facebook.com/${GRAPH_VERSION}/dialog/oauth?${params.toString()}`;
  }

  protected async fetchAccount(): Promise<{ accountId: string; displayName: string }> {
    // Resolve the Page, then the Instagram professional account linked to it.
    const { body } = await this.requestJson(`${GRAPH_HOST}/me/accounts`, {
      headers: this.authHeaders(),
    });
    const pages = (body as { data?: { id: string; name: string }[] }).data ?? [];
    const page = pages[0];
    if (!page) throw new Error("no Facebook Page found — link the Instagram account to a Page first");
    const { body: pageBody } = await this.requestJson(
      `${GRAPH_HOST}/${page.id}?fields=instagram_business_account`,
      { headers: this.authHeaders() },
    );
    const ig = (pageBody as { instagram_business_account?: { id: string } }).instagram_business_account;
    if (!ig) {
      throw new Error("no Instagram Professional account linked to this Page (needs Business/Creator account)");
    }
    return { accountId: ig.id, displayName: page.name };
  }

  /**
   * Comment-to-DM (Phase 8): send one private message from the IG
   * professional account. Endpoint: POST /{ig-user-id}/messages,
   * messaging_type=RESPONSE. Needs instagram_manage_messages (App
   * Review for public use). Idempotent on dm.id.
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
    const { body } = await this.requestJson(`${GRAPH_HOST}/${igUserId}/media_publish`, {
      method: "POST",
      headers: this.authHeaders(),
      body: { creation_id: containerId },
    });
    const id = (body as { id?: string }).id;
    return { ok: true, externalId: id, publishedAt: new Date().toISOString() };
  }

  private async createContainer(
    igUserId: string,
    fields: Record<string, unknown>,
  ): Promise<string> {
    const { body } = await this.requestJson(`${GRAPH_HOST}/${igUserId}/media`, {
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
        `${GRAPH_HOST}/${containerId}?fields=status_code`,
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

  protected async doGetMetrics(externalId: string): Promise<ProviderMetrics> {
    // Insights need instagram_business_manage_insights; the posting
    // scopes alone do not grant them, so metrics are best-effort.
    const { body } = await this.requestJson(
      `${GRAPH_HOST}/${externalId}?fields=like_count,comments_count`,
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
