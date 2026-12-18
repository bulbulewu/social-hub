// LinkedInProvider — LinkedIn Posts API (Phase 3, Prompt 3.3).
//
// Official docs consulted 2026-11-28 (see docs/API_NOTES.md):
//   POST https://api.linkedin.com/rest/posts — current endpoint
//     (replaces the legacy POST /v2/ugcPosts)
//   Headers on every call: Linkedin-Version: YYYYMM (here 202611,
//     the latest version at the time of writing) and
//     X-Restli-Protocol-Version: 2.0.0
//   Success: HTTP 201, new post URN in the x-restli-id response
//     header (urn:li:share:… or urn:li:ugcPost:…).
//   Body: { author: "urn:li:person:{id}", commentary, lifecycleState:
//     "PUBLISHED", visibility: "PUBLIC", distribution:
//     { feedDistribution: "MAIN_FEED" } }
//   Image: register the upload first —
//     POST /rest/images?action=initializeUpload, PUT the bytes to the
//     returned uploadUrl, then reference the image URN in
//     content.media.
//   Scopes: w_member_social (self-serve "Share on LinkedIn" product —
//     free, post as the member). Posting as a company Page needs
//     w_organization_social from the vetted Community Management API
//     and an eligible Page role — this adapter posts as the MEMBER.
//   Author URN: the `sub` from Sign In with LinkedIn (OpenID Connect
//     userinfo, scopes openid + profile).
//   No native scheduling; our scheduler publishes at the due time.
//   Reading a member's own posts needs r_member_social, which
//   LinkedIn has closed to new requests — so getMetrics returns 0s
//   and the UI must not promise LinkedIn analytics (see API_NOTES).
// Demo mode: fixtures answer every call; labelled "ডেমো মোড" in UI.

import { BaseProvider, HttpFailure, type BaseProviderOptions } from "./base";
import type {
  FirstCommentInput,
  FirstCommentResult,
  PostInput,
  ProviderMetrics,
  PublishResult,
} from "./types";

const API_BASE = "https://api.linkedin.com";
const LINKEDIN_VERSION = "202611";

export class LinkedInProvider extends BaseProvider {
  constructor(options: BaseProviderOptions = {}) {
    super(
      "linkedin",
      { text: true, image: true, video: true, carousel: false, schedulingNative: true },
      options,
    );
  }

  override beginOAuth(redirectUri: string, state?: string): string | null {
    const clientId = this.credentials.clientId;
    if (this.demoMode || !clientId) return null;
    const params = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: redirectUri,
      scope: "openid profile w_member_social",
      ...(state ? { state } : {}),
    });
    return `https://www.linkedin.com/oauth/v2/authorization?${params.toString()}`;
  }

  private versionHeaders(extra: Record<string, string> = {}): Record<string, string> {
    return this.authHeaders({
      "Linkedin-Version": LINKEDIN_VERSION,
      "X-Restli-Protocol-Version": "2.0.0",
      ...extra,
    });
  }

  protected async fetchAccount(): Promise<{ accountId: string; displayName: string }> {
    const { body } = await this.requestJson(`${API_BASE}/v2/userinfo`, {
      headers: this.authHeaders(),
    });
    const b = body as { sub?: string; name?: string };
    if (!b.sub) throw new Error("could not resolve the LinkedIn member (userinfo returned no sub)");
    return { accountId: `urn:li:person:${b.sub}`, displayName: b.name ?? b.sub };
  }

  protected async doPublish(post: PostInput): Promise<PublishResult> {
    const author = this.accountId ?? this.credentials.accountId;
    if (!author) return this.validationResult("no LinkedIn member connected (author URN missing)");
    const media = post.media ?? [];
    const image = media.find((m) => m.kind === "image");
    const video = media.find((m) => m.kind === "video");
    if (video) {
      return this.validationResult(
        "LinkedIn video upload needs the Videos API register/upload flow — text and image posts are supported in this build",
      );
    }
    let imageUrn: string | null = null;
    if (image) imageUrn = await this.uploadImage(author, image.url);

    const { headers, status } = await this.requestJson(`${API_BASE}/rest/posts`, {
      method: "POST",
      headers: this.versionHeaders(),
      body: {
        author,
        commentary: post.body,
        visibility: "PUBLIC",
        distribution: { feedDistribution: "MAIN_FEED" },
        lifecycleState: "PUBLISHED",
        ...(imageUrn
          ? { content: { media: { title: post.body.slice(0, 100), id: imageUrn } } }
          : {}),
      },
    });
    if (status !== 201) throw new Error(`LinkedIn returned HTTP ${status}`);
    const urn = headers.get("x-restli-id");
    return { ok: true, externalId: urn ?? undefined, publishedAt: new Date().toISOString() };
  }

  /**
   * First comment (Phase C): POST
   * /rest/socialActions/{postUrn}/comments as the member
   * (w_member_social). The post URN is the x-restli-id captured at
   * publish time (urn:li:share:… / urn:li:ugcPost:…), URL-encoded
   * in the path. Comment id comes back in x-restli-id / body id.
   */
  async postFirstComment(input: FirstCommentInput): Promise<FirstCommentResult> {
    return this.doPostFirstComment(input, async (externalId, text) => {
      const actor = this.accountId ?? this.credentials.accountId;
      if (!actor) throw new Error("no LinkedIn member connected (actor URN missing)");
      const { body, headers } = await this.requestJson(
        `${API_BASE}/rest/socialActions/${encodeURIComponent(externalId)}/comments`,
        {
          method: "POST",
          headers: this.versionHeaders(),
          body: { actor, message: { text } },
        },
      );
      return headers.get("x-restli-id") ?? (body as { id?: string }).id ?? undefined;
    });
  }

  /** Register an image upload, PUT the bytes, return the image URN. */
  private async uploadImage(author: string, imageUrl: string): Promise<string> {
    const { body } = await this.requestJson(`${API_BASE}/rest/images?action=initializeUpload`, {
      method: "POST",
      headers: this.versionHeaders(),
      body: { initializeUploadRequest: { owner: author } },
    });
    const value = (body as { value?: { image?: string; uploadMechanism?: Record<string, { uploadUrl?: string }> } }).value;
    const uploadUrl = value?.uploadMechanism?.["com.linkedin.digitalmedia.uploading.MediaUploadHttpRequest"]?.uploadUrl;
    const imageUrn = value?.image;
    if (!imageUrn) throw new Error("LinkedIn image initializeUpload returned no image URN");
    if (this.demoMode || !uploadUrl) return imageUrn;
    const res = await fetch(imageUrl);
    if (!res.ok) throw new Error(`could not fetch image for LinkedIn upload (${imageUrl})`);
    const put = await fetch(uploadUrl, {
      method: "PUT",
      headers: { Authorization: `Bearer ${this.credentials.accessToken ?? ""}` },
      body: await res.arrayBuffer(),
    });
    if (!put.ok) throw new Error(`LinkedIn image upload failed (HTTP ${put.status})`);
    return imageUrn;
  }

  protected override async doRefreshToken(): Promise<string> {
    // LinkedIn issues refresh tokens only to approved partners. With
    // one, use the refresh_token grant; without one, FAIL honestly —
    // the base-class default would fake a +60-day expiry and the
    // account would look live while every publish 401s. The scheduler
    // turns this failure into status=needs_reconnect in Settings.
    const { refreshToken, clientId, clientSecret } = this.credentials;
    if (!refreshToken || !clientId || !clientSecret) {
      throw new HttpFailure(
        401,
        "linkedin: access token expired and no refresh token was granted — reconnect needed",
      );
    }
    const form = new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      client_id: clientId,
      client_secret: clientSecret,
    });
    const res = await this.http("https://www.linkedin.com/oauth/v2/accessToken", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form.toString(),
    });
    const text = await res.text();
    let body: unknown = text;
    try {
      body = text ? (JSON.parse(text) as unknown) : {};
    } catch {
      body = { message: text };
    }
    if (!res.ok) {
      throw new HttpFailure(res.status, `linkedin: token refresh failed — HTTP ${res.status}`);
    }
    const token = body as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
    };
    if (!token.access_token) {
      throw new Error("linkedin: token refresh returned no access token");
    }
    this.credentials = {
      ...this.credentials,
      accessToken: token.access_token,
      ...(token.refresh_token ? { refreshToken: token.refresh_token } : {}),
    };
    return new Date(Date.now() + (token.expires_in ?? 5184000) * 1000).toISOString();
  }

  protected async doGetMetrics(externalId: string): Promise<ProviderMetrics> {
    // r_member_social (read your own posts) is closed to new requests,
    // so there is no supported metrics endpoint for member posts.
    // Return zeros rather than inventing numbers.
    return {
      externalId,
      reach: 0,
      impressions: 0,
      likes: 0,
      comments: 0,
      shares: 0,
      fetchedAt: new Date().toISOString(),
    };
  }
}
