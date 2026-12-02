// RedditProvider — Reddit Data API (oauth.reddit.com).
//
// Official docs consulted 2026-12-02 (see docs/API_NOTES.md):
//   POST https://oauth.reddit.com/api/submit (form-encoded):
//     sr, kind (link | self | image | video | videogif), title
//     (≤300 chars), text (selftext, markdown, ≤40,000), url (link /
//     image / video URL), video_poster_url (required for video),
//     api_type=json, resubmit, nsfw, spoiler, flair_id, sendreplies.
//     Answers {json: {data: {id, name: "t3_…", url}, errors: []}} —
//     a 200 can still carry errors (e.g. RATELIMIT, subreddit rules).
//   Account: GET https://oauth.reddit.com/api/v1/me.
//   Metrics: GET https://oauth.reddit.com/api/info?id=t3_<id>
//     -> Listing children[0].data {score, ups, downs, num_comments,
//     upvote_ratio}. Reddit exposes no view counts.
//   OAuth: authorize https://www.reddit.com/api/v1/authorize
//     ?client_id&response_type=code&state&redirect_uri&
//     duration=permanent&scope=identity,submit,read; token exchange
//     + refresh POST https://www.reddit.com/api/v1/access_token,
//     Basic auth (client_id:client_secret), form-encoded
//     grant_type=authorization_code / refresh_token. Access token
//     ~1h; duration=permanent issues a refresh token.
//   Every call needs a unique descriptive User-Agent header
//   (platform:app-id:version (by /u/username)) and a bearer token
//   on oauth.reddit.com. Rate limit: 100 queries/min per OAuth
//   client ID. No native scheduling — the scheduler publishes at
//   the due time. New/low-karma accounts may hit a captcha gate
//   the API cannot pass — submit then fails with Reddit's error.
//   Every post needs a subreddit (sr); this adapter posts to ONE
//   configured subreddit per connection (option `subreddit`).
//
// ⚠️ ACCESS CLOSED TO NEW APPS (honest status, 2026-12-02):
//   Reddit announced 2026-09-30 (r/redditdev) that new requests
//   for public Data API access closed on 2026-10-31; access removal
//   for unregistered apps starts 2027-01-12 and remaining public
//   access ends March 2027. A NEW app cannot get a Data API key —
//   the route for new community apps is the Developer Platform
//   (Devvit). This adapter is therefore accessLevel
//   "audit-required" and is only usable by an already-approved app
//   (registered by 2027-01-12) until March 2027. The adapter is
//   still built on the real, documented endpoints so existing
//   approved apps keep working — nothing here is faked — but the
//   user should NOT plan a new Reddit integration on it.
// Demo mode: fixtures answer every step; labelled "ডেমো মোড" in UI.

import { BaseProvider, HttpFailure, type BaseProviderOptions } from "./base";
import { errorMessageFromBody } from "./http";
import type { PostInput, ProviderMetrics, PublishResult } from "./types";

export const REDDIT_API_BASE = "https://oauth.reddit.com";
export const REDDIT_TOKEN_URL = "https://www.reddit.com/api/v1/access_token";
export const REDDIT_OAUTH_URL = "https://www.reddit.com/api/v1/authorize";
export const REDDIT_SCOPES = ["identity", "submit", "read"];
/** Post title limit (characters). */
export const REDDIT_TITLE_LIMIT = 300;
/** Self-post body limit (characters). */
export const REDDIT_TEXT_LIMIT = 40_000;
/** Default User-Agent (Reddit requires a unique descriptive one). */
export const REDDIT_DEFAULT_USER_AGENT = "web:social-hub:1.0";

export interface RedditProviderOptions extends BaseProviderOptions {
  /** Target subreddit (without the r/ prefix). Required in live mode. */
  subreddit?: string;
  /** Descriptive User-Agent for Reddit's API (see header comment). */
  userAgent?: string;
}

export class RedditProvider extends BaseProvider {
  private readonly subredditOption?: string;
  private readonly userAgent: string;

  constructor(options: RedditProviderOptions = {}) {
    super(
      "reddit",
      { text: true, image: true, video: true, carousel: false, schedulingNative: false },
      options,
    );
    this.subredditOption = options.subreddit;
    this.userAgent = options.userAgent ?? REDDIT_DEFAULT_USER_AGENT;
  }

  /** The subreddit posts go to (demo mode defaults to r/test). */
  get subreddit(): string | undefined {
    return this.subredditOption ?? (this.demoMode ? "test" : undefined);
  }

  override beginOAuth(redirectUri: string, state?: string): string | null {
    const clientId = this.credentials.clientId;
    if (this.demoMode || !clientId) return null;
    const params = new URLSearchParams({
      client_id: clientId,
      response_type: "code",
      state: state ?? "",
      redirect_uri: redirectUri,
      // permanent: a refresh token is issued, so the connection
      // survives the 1-hour access token.
      duration: "permanent",
      scope: REDDIT_SCOPES.join(" "),
    });
    return `${REDDIT_OAUTH_URL}?${params.toString()}`;
  }

  /**
   * Live-mode token refresh: the refresh_token grant. Reddit wants a
   * form-encoded body with HTTP Basic auth (client_id:client_secret).
   */
  protected override async doRefreshToken(): Promise<string> {
    const { clientId, clientSecret, refreshToken } = this.credentials;
    if (!clientId || !clientSecret || !refreshToken) {
      throw new HttpFailure(
        401,
        "reddit: cannot refresh — client id/secret or refresh token missing",
      );
    }
    const form = new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
    });
    const body = await this.requestForm(REDDIT_TOKEN_URL, form, {
      Authorization: `Basic ${btoa(`${clientId}:${clientSecret}`)}`,
    });
    const token = body as { access_token?: string; refresh_token?: string; expires_in?: number };
    if (!token.access_token) {
      throw new Error("reddit: token refresh returned no access token");
    }
    this.credentials = {
      ...this.credentials,
      accessToken: token.access_token,
      ...(token.refresh_token ? { refreshToken: token.refresh_token } : {}),
    };
    return new Date(Date.now() + (token.expires_in ?? 3600) * 1000).toISOString();
  }

  protected async fetchAccount(): Promise<{ accountId: string; displayName: string }> {
    const { body } = await this.requestJson(`${REDDIT_API_BASE}/api/v1/me`, {
      headers: this.redditHeaders(),
    });
    const me = body as { name?: string; id?: string };
    if (!me.name) throw new Error("could not resolve the Reddit account (/api/v1/me)");
    return { accountId: me.name, displayName: me.name };
  }

  protected async doPublish(post: PostInput): Promise<PublishResult> {
    const sr = this.subreddit;
    if (!sr) {
      return this.validationResult(
        "no subreddit configured — set the target subreddit for this Reddit connection first",
      );
    }
    const media = post.media ?? [];
    const video = media.find((m) => m.kind === "video");
    const images = media.filter((m) => m.kind === "image");
    if (images.length > 1) {
      return this.validationResult(
        "Reddit posts take at most one image — as the image itself, or as a video poster",
      );
    }
    if (video && !images[0]) {
      return this.validationResult(
        "Reddit video posts need a poster image — attach an image as well as the video",
      );
    }
    const title = (post.body.split("\n")[0]?.trim() || "Untitled post").slice(0, REDDIT_TITLE_LIMIT);
    const form = new URLSearchParams({
      sr,
      title,
      api_type: "json",
      resubmit: "false",
      sendreplies: "true",
    });
    if (video) {
      form.set("kind", "video");
      form.set("url", video.url);
      form.set("video_poster_url", images[0].url);
    } else if (images.length === 1) {
      form.set("kind", "image");
      form.set("url", images[0].url);
    } else {
      // Self post: the whole body is the markdown selftext.
      form.set("kind", "self");
      form.set("text", post.body.slice(0, REDDIT_TEXT_LIMIT));
    }
    const body = await this.requestForm(`${REDDIT_API_BASE}/api/submit`, form);
    const json = (body as { json?: { data?: { id?: string; name?: string }; errors?: unknown[][] } }).json;
    const errors = json?.errors ?? [];
    if (errors.length > 0) {
      // Reddit answers 200 with errors in the body (rate limit,
      // subreddit rules, captcha gate, …) — surface them, never
      // pretend the post went out.
      const messages = errors
        .map((e) => (Array.isArray(e) ? `${e[0]}: ${e[1]}` : String(e)))
        .join("; ");
      return {
        ok: false,
        error: { kind: "validation", message: `reddit: ${messages}`, permanent: true },
      };
    }
    const name = json?.data?.name;
    if (!name) throw new Error("Reddit did not return a post id");
    return { ok: true, externalId: name, publishedAt: new Date().toISOString() };
  }

  protected async doGetMetrics(externalId: string): Promise<ProviderMetrics> {
    const fullname = externalId.startsWith("t3_") ? externalId : `t3_${externalId}`;
    const { body } = await this.requestJson(
      `${REDDIT_API_BASE}/api/info?id=${encodeURIComponent(fullname)}`,
      { headers: this.redditHeaders() },
    );
    const child = (
      body as {
        data?: { children?: { data?: { ups?: number; num_comments?: number } }[] };
      }
    ).data?.children?.[0]?.data;
    return {
      externalId,
      // Reddit exposes no view counts — reach/impressions stay 0.
      reach: 0,
      impressions: 0,
      likes: child?.ups ?? 0,
      comments: child?.num_comments ?? 0,
      shares: 0,
      fetchedAt: new Date().toISOString(),
    };
  }

  private redditHeaders(extra: Record<string, string> = {}): Record<string, string> {
    return { ...this.authHeaders(), "User-Agent": this.userAgent, ...extra };
  }

  /** POST a form-encoded body; returns the parsed JSON (throws on HTTP error). */
  private async requestForm(
    url: string,
    form: URLSearchParams,
    extraHeaders: Record<string, string> = {},
  ): Promise<unknown> {
    const res = await this.http(url, {
      method: "POST",
      headers: {
        ...this.redditHeaders(extraHeaders),
        "Content-Type": "application/x-www-form-urlencoded",
      },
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
      throw new HttpFailure(res.status, errorMessageFromBody(body, `HTTP ${res.status}`));
    }
    return body;
  }
}
