// GoogleBusinessProvider — Google Business Profile API.
//
// Official docs consulted 2026-12-02 (see docs/API_NOTES.md):
//   Create a local post (the only post type the API supports):
//     POST https://mybusiness.googleapis.com/v4/accounts/{accountId}/
//       locations/{locationId}/localPosts
//     Body (LocalPost): {languageCode, topicType: "STANDARD", summary,
//       media: [{mediaFormat: "PHOTO", sourceUrl}], scheduledTime?,
//       callToAction? {actionType: BOOK|ORDER|SHOP|LEARN_MORE|SIGN_UP|
//       CALL, url}}. topicType is required; STANDARD = a plain update
//       (EVENT/OFFER need an event object, ALERT is restricted).
//     media[] takes sourceUrl only — the photo must already be at a
//       public URL Google can fetch; there is no media upload endpoint
//       for local posts. Product posts cannot be created via the API.
//     Response: the created LocalPost {name:
//       "accounts/{a}/locations/{l}/localPosts/{id}", state:
//       PROCESSING|LIVE|SCHEDULED|REJECTED, searchUrl}.
//     Native scheduling: `scheduledTime` (RFC 3339) — if set, the post
//       is published at that time and its state is SCHEDULED.
//   Discovery (three different hosts — the API is federated):
//     GET https://mybusinessaccountmanagement.googleapis.com/v1/accounts
//       -> {accounts: [{name: "accounts/{id}"}]}
//     GET https://mybusinessbusinessinformation.googleapis.com/v1/
//       accounts/{accountId}/locations?readMask=name,title&pageSize=100
//       -> {locations: [{name, title}]}. readMask is REQUIRED.
//     GET .../v1/{locationName}?readMask=name,title -> one location.
//   OAuth 2.0: scope https://www.googleapis.com/auth/business.manage
//     ("Manage your Business Profile on Google"), access_type=offline +
//     prompt=consent for a refresh token; refresh at
//     POST https://oauth2.googleapis.com/token (form-encoded
//     grant_type=refresh_token — same as YouTube).
//
// Access gate (free, but approved): the Google My Business API is free
// ("available to registered users at no charge") BUT Google only shows
// it in the Cloud console after approving the project's API access
// request (Basic API Access) — so accessLevel is "audit-required":
// the adapter works once Google approves the project, and nothing it
// creates is public before that. The user needs their own Google
// Cloud project + a Business Profile location they manage.
//
// Metrics: there is NO per-post metrics endpoint. The Business Profile
// Performance API reports location-level metrics only, so getMetrics()
// returns zeros rather than inventing numbers (same honesty rule as
// LinkedIn/TikTok).
// Demo mode: fixtures answer every call; labelled "ডেমো মোড" in UI.

import { BaseProvider, HttpFailure, type BaseProviderOptions } from "./base";
import type {
  PostInput,
  ProviderMetrics,
  PublishResult,
} from "./types";

export const GBP_API_BASE = "https://mybusiness.googleapis.com/v4";
export const GBP_ACCOUNT_MGMT_BASE =
  "https://mybusinessaccountmanagement.googleapis.com/v1";
export const GBP_BUSINESS_INFO_BASE =
  "https://mybusinessbusinessinformation.googleapis.com/v1";
export const GBP_OAUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const GBP_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const GBP_SCOPES = ["https://www.googleapis.com/auth/business.manage"];
/** Summary (post text) limit, per the posting guides (1,500 chars). */
export const GBP_TEXT_LIMIT = 1500;

export interface GoogleBusinessProviderOptions extends BaseProviderOptions {
  /** Location resource name, e.g. "accounts/123/locations/456".
   *  When set, connect() reads that location directly instead of
   *  discovering the first account + first location. */
  locationName?: string;
}

export class GoogleBusinessProvider extends BaseProvider {
  private readonly locationNameOption?: string;
  private locationName: string | null = null;

  constructor(options: GoogleBusinessProviderOptions = {}) {
    super(
      "google_business",
      { text: true, image: true, video: false, carousel: false, schedulingNative: true },
      options,
    );
    this.locationNameOption = options.locationName ?? options.credentials?.locationName;
  }

  /** The location posts go to (chosen location, or the first found at connect). */
  get location(): string | null {
    return this.locationNameOption ?? this.locationName;
  }

  override beginOAuth(redirectUri: string, state?: string): string | null {
    const clientId = this.credentials.clientId;
    if (this.demoMode || !clientId) return null;
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      scope: GBP_SCOPES.join(" "),
      response_type: "code",
      access_type: "offline",
      prompt: "consent",
      ...(state ? { state } : {}),
    });
    return `${GBP_OAUTH_URL}?${params.toString()}`;
  }

  /**
   * Live-mode token refresh: the refresh_token grant at Google's token
   * endpoint (form-encoded, same shape as YouTube's — the refresh token
   * itself never changes).
   */
  protected override async doRefreshToken(): Promise<string> {
    const { clientId, clientSecret, refreshToken } = this.credentials;
    if (!clientId || !clientSecret || !refreshToken) {
      throw new HttpFailure(
        401,
        "google_business: cannot refresh — client id/secret or refresh token missing",
      );
    }
    const form = new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: "refresh_token",
    });
    const res = await this.http(GBP_TOKEN_URL, {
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
      const errBody =
        typeof body === "object" && body !== null
          ? (body as { error?: unknown; error_description?: unknown })
          : {};
      const message =
        typeof errBody.error_description === "string"
          ? errBody.error_description
          : typeof errBody.error === "string"
            ? errBody.error
            : `HTTP ${res.status}`;
      const status =
        errBody.error === "invalid_grant" || errBody.error === "invalid_client"
          ? 401
          : res.status;
      throw new HttpFailure(status, `google_business: token refresh failed — ${message}`);
    }
    const token = body as { access_token?: string; expires_in?: number };
    if (!token.access_token) {
      throw new Error("google_business: token refresh returned no access token");
    }
    this.credentials = { ...this.credentials, accessToken: token.access_token };
    return new Date(Date.now() + (token.expires_in ?? 3600) * 1000).toISOString();
  }

  protected async fetchAccount(): Promise<{ accountId: string; displayName: string }> {
    const locationName = await this.resolveLocationName();
    if (!locationName) {
      throw new Error("could not resolve a Google Business Profile location — create a Business Profile and manage a location first");
    }
    // Read the location title for the display name.
    const { body } = await this.requestJson(
      `${GBP_BUSINESS_INFO_BASE}/${locationName}?readMask=name,title`,
      { headers: this.authHeaders() },
    );
    const location = body as { name?: string; title?: string };
    return {
      accountId: location.name ?? locationName,
      displayName: location.title ?? locationName,
    };
  }

  private async resolveLocationName(): Promise<string | null> {
    if (this.locationNameOption) return this.locationNameOption;
    if (this.locationName) return this.locationName;
    this.locationName = await this.discoverFirstLocation();
    return this.locationName;
  }

  /**
   * Discovery (docs: "Find your account and location IDs"): list the
   * accounts, then list that account's locations (readMask required).
   * The adapter posts to the FIRST location by default.
   */
  private async discoverFirstLocation(): Promise<string | null> {
    const { body: accountsBody } = await this.requestJson(
      `${GBP_ACCOUNT_MGMT_BASE}/accounts`,
      { headers: this.authHeaders() },
    );
    const accounts = (accountsBody as { accounts?: { name?: string }[] }).accounts ?? [];
    const accountName = accounts[0]?.name;
    if (!accountName) return null;
    const { body: locationsBody } = await this.requestJson(
      `${GBP_BUSINESS_INFO_BASE}/${accountName}/locations?readMask=name,title&pageSize=100`,
      { headers: this.authHeaders() },
    );
    const locations = (locationsBody as { locations?: { name?: string }[] }).locations ?? [];
    return locations[0]?.name ?? null;
  }

  protected async doPublish(post: PostInput): Promise<PublishResult> {
    const locationName = await this.resolveLocationName();
    if (!locationName) {
      return this.validationResult(
        "no Google Business Profile location found — create a Business Profile and manage a location first, then connect again",
      );
    }
    const media = post.media ?? [];
    const video = media.find((m) => m.kind === "video");
    if (video) {
      return this.validationResult(
        "Google Business Profile local posts take photos only — video posts are not supported by the API",
      );
    }
    const images = media.filter((m) => m.kind === "image");
    const summary = post.body.slice(0, GBP_TEXT_LIMIT);
    const body: Record<string, unknown> = {
      languageCode: "en-US",
      topicType: "STANDARD",
      summary,
    };
    if (images.length > 0) {
      // media[] takes sourceUrl only — the photo must be at a public
      // URL Google can fetch; there is no media upload endpoint.
      body.media = images.map((img) => ({ mediaFormat: "PHOTO", sourceUrl: img.url }));
    }
    // Native scheduling: a future scheduledAt becomes scheduledTime
    // (RFC 3339) and the post's state is SCHEDULED until then.
    if (post.scheduledAt && new Date(post.scheduledAt).getTime() > Date.now()) {
      body.scheduledTime = new Date(post.scheduledAt).toISOString();
    }
    const { body: resBody } = await this.requestJson(
      `${GBP_API_BASE}/${locationName}/localPosts`,
      {
        method: "POST",
        headers: this.authHeaders(),
        body,
      },
    );
    const name = (resBody as { name?: string }).name;
    if (!name) throw new Error("Google Business Profile did not return a post name");
    return { ok: true, externalId: name, publishedAt: new Date().toISOString() };
  }

  protected async doGetMetrics(_externalId: string): Promise<ProviderMetrics> {
    // No per-post metrics endpoint exists: the Business Profile
    // Performance API reports location-level metrics only. Return zeros
    // rather than inventing numbers (same rule as LinkedIn/TikTok).
    return {
      externalId: _externalId,
      reach: 0,
      impressions: 0,
      likes: 0,
      comments: 0,
      shares: 0,
      fetchedAt: new Date().toISOString(),
    };
  }
}
