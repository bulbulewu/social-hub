// TumblrProvider — Tumblr API v2 (Neue Post Format).
//
// Official docs consulted 2026-12-02 (see docs/API_NOTES.md):
//   https://www.tumblr.com/docs/en/api/v2
//   (official docs source: github.com/tumblr/docs — api.md)
//   All API requests start at https://api.tumblr.com/v2 and return
//   {meta: {status, msg}, response: {...}}; errors also carry an
//   `errors: [{title, code}]` array. A User-Agent header is required.
//   OAuth 2.0 (preferred over OAuth 1.0a for new apps):
//     GET https://www.tumblr.com/oauth2/authorize ?client_id&
//       response_type=code&scope&state&redirect_uri (scope is a
//       SPACE-delimited list).
//     POST https://api.tumblr.com/v2/oauth2/token (form-encoded):
//       grant_type=authorization_code + client_id + client_secret +
//       code (+ redirect_uri) -> {access_token, expires_in,
//       token_type, scope, refresh_token (only with offline_access)}.
//     Refresh: same endpoint, grant_type=refresh_token + client_id +
//       client_secret + refresh_token -> a NEW access token AND a new
//       refresh token (store the new one).
//     Scopes: "basic" (reads), "write" (posts), "offline_access"
//       (refresh token). Use Bearer tokens: Authorization: Bearer …
//   Create a post (NPF — the docs encourage this over legacy /post):
//     POST https://api.tumblr.com/v2/blog/{blog-identifier}/posts
//     Body: {content: [NPF blocks], state?, publish_on?, tags?}.
//       content is REQUIRED for new posts. States: "published"
//       (default), "queue", "draft", "private", "unapproved".
//       publish_on (ISO 8601, future) is IGNORED unless state is
//       "queue" — so native scheduling = state "queue" + publish_on.
//       Tags are a comma-separated string.
//     201 Created -> {response: {id: "1234567891234567"}} (the id is
//       intentionally a STRING for 32-bit safety).
//   Media (docs: "User Uploaded Media"): the create route also accepts
//     a multipart/form-data request whose FIRST part is the JSON body
//     (name="json") and later parts are the media bytes, keyed by the
//     `identifier` named in the JSON block, e.g. an image block
//     {type: "image", media: [{type: "image/jpeg", identifier:
//     "media-0"}]} + a part name="media-0". A video block is the same
//     shape with a single media object {type: "video/mp4",
//     identifier: "media-0"} (provider "tumblr" is assumed).
//   Account: GET /v2/user/info -> {response: {user: {name, blogs:
//     [{name, url, title}]}}} — the adapter posts to the FIRST blog
//     by default, or the configured blogId (blog name, hostname, or
//     UUID — all are interchangeable blog identifiers).
//   Metrics: GET /v2/blog/{blog-identifier}/notes?id={postId}&
//     mode=conversation -> {response: {notes, total_notes,
//     total_likes, total_reblogs}}. Tumblr exposes no view/reach
//     counts, so reach/impressions stay 0; comments are 0 (the
//     conversation total is not split out by the API).
//   Limits: 250 posts/day per user, 300 calls/minute per IP (per the
//   guides); the docs state no per-post text limit, so the Composer
//   uses 5,000 characters as a guard (see PLATFORM_LIMITS).
// Demo mode: fixtures answer every call; labelled "ডেমো মোড" in UI.

import { BaseProvider, HttpFailure, type BaseProviderOptions } from "./base";
import type {
  PostInput,
  ProviderMetrics,
  PublishResult,
} from "./types";

export const TUMBLR_API_BASE = "https://api.tumblr.com/v2";
export const TUMBLR_OAUTH_URL = "https://www.tumblr.com/oauth2/authorize";
export const TUMBLR_TOKEN_URL = "https://api.tumblr.com/v2/oauth2/token";
export const TUMBLR_SCOPES = ["basic", "write", "offline_access"];
/** Composer guard — the docs state no per-post text limit. */
export const TUMBLR_TEXT_LIMIT = 5000;
/** Tumblr's own User-Agent requirement (docs: every app must use one
 *  consistent value, or it may be suspended). */
export const TUMBLR_USER_AGENT = "SocialHub/0.2.0 (https://social-hub-murex-psi.vercel.app)";

export interface TumblrProviderOptions extends BaseProviderOptions {
  /** Blog to post to (name, hostname, or UUID). Defaults to the first
   *  blog found in /v2/user/info at connect time. */
  blogId?: string;
}

type NpfBlock = Record<string, unknown>;

/** Guess a media MIME type from a URL extension (for the NPF block). */
export function tumblrMediaType(url: string, kind: "image" | "video"): string {
  const ext = url.split("?")[0].split(".").pop()?.toLowerCase() ?? "";
  if (kind === "video") {
    if (ext === "mov") return "video/quicktime";
    if (ext === "webm") return "video/webm";
    return "video/mp4";
  }
  if (ext === "png") return "image/png";
  if (ext === "gif") return "image/gif";
  if (ext === "webp") return "image/webp";
  return "image/jpeg";
}

/**
 * Build the multipart body for an NPF create with uploaded media
 * (docs: first part is the JSON body under name="json", later parts
 * are the media bytes keyed by their block identifier).
 */
export function buildTumblrMultipartBody(
  json: Record<string, unknown>,
  files: { identifier: string; filename: string; contentType: string; bytes: Uint8Array }[],
  boundary: string,
): Uint8Array {
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const pushText = (s: string) => chunks.push(encoder.encode(s));
  pushText(
    `--${boundary}\r\nContent-Disposition: form-data; name="json"\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(json)}\r\n`,
  );
  for (const file of files) {
    pushText(
      `--${boundary}\r\nContent-Disposition: form-data; name="${file.identifier}"; filename="${file.filename}"\r\nContent-Type: ${file.contentType}\r\n\r\n`,
    );
    chunks.push(file.bytes);
    pushText("\r\n");
  }
  pushText(`--${boundary}--\r\n`);
  const total = chunks.reduce((n, c) => n + c.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

export class TumblrProvider extends BaseProvider {
  private readonly blogIdOption?: string;
  private blogId: string | null = null;

  constructor(options: TumblrProviderOptions = {}) {
    super(
      "tumblr",
      { text: true, image: true, video: true, carousel: true, schedulingNative: true },
      options,
    );
    this.blogIdOption = options.blogId ?? options.credentials?.blogId;
  }

  /** The blog posts go to (chosen blog, or the first blog at connect). */
  get blog(): string | null {
    return this.blogIdOption ?? this.blogId;
  }

  override beginOAuth(redirectUri: string, state?: string): string | null {
    const clientId = this.credentials.clientId;
    if (this.demoMode || !clientId) return null;
    const params = new URLSearchParams({
      client_id: clientId,
      response_type: "code",
      scope: TUMBLR_SCOPES.join(" "),
      redirect_uri: redirectUri,
      ...(state ? { state } : {}),
    });
    return `${TUMBLR_OAUTH_URL}?${params.toString()}`;
  }

  /**
   * Live-mode token refresh: the refresh_token grant. Tumblr wants a
   * form-encoded body with client_id + client_secret (NOT Basic auth).
   * Each refresh returns a NEW refresh token — store it.
   */
  protected override async doRefreshToken(): Promise<string> {
    const { clientId, clientSecret, refreshToken } = this.credentials;
    if (!clientId || !clientSecret || !refreshToken) {
      throw new HttpFailure(
        401,
        "tumblr: cannot refresh — client id/secret or refresh token missing",
      );
    }
    const form = new URLSearchParams({
      grant_type: "refresh_token",
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
    });
    const res = await this.http(TUMBLR_TOKEN_URL, {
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
      throw new HttpFailure(res.status, `tumblr: token refresh failed — ${message}`);
    }
    const token = body as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
    };
    if (!token.access_token) {
      throw new Error("tumblr: token refresh returned no access token");
    }
    this.credentials = {
      ...this.credentials,
      accessToken: token.access_token,
      ...(token.refresh_token ? { refreshToken: token.refresh_token } : {}),
    };
    // Fallback 2520s (42 min) is the value in the official docs'
    // example token response (github.com/tumblr/docs api.md).
    return new Date(Date.now() + (token.expires_in ?? 2520) * 1000).toISOString();
  }

  protected async fetchAccount(): Promise<{ accountId: string; displayName: string }> {
    const user = await this.fetchUserInfo();
    const blog = user.blogs[0];
    if (!blog?.name) throw new Error("could not resolve a Tumblr blog (user/info)");
    if (!this.blogIdOption) this.blogId = blog.name;
    return { accountId: blog.name, displayName: blog.title ?? blog.name };
  }

  private async fetchUserInfo(): Promise<{
    name?: string;
    blogs: { name?: string; title?: string; url?: string }[];
  }> {
    const { body } = await this.requestJson(`${TUMBLR_API_BASE}/user/info`, {
      headers: { ...this.authHeaders(), "User-Agent": TUMBLR_USER_AGENT },
    });
    const user = (body as { response?: { user?: { name?: string; blogs?: { name?: string; title?: string; url?: string }[] } } })
      .response?.user;
    if (!user) throw new Error("could not resolve the Tumblr user (user/info)");
    return { name: user.name, blogs: user.blogs ?? [] };
  }

  private async resolveBlogId(): Promise<string | null> {
    if (this.blogIdOption) return this.blogIdOption;
    if (this.blogId) return this.blogId;
    const user = await this.fetchUserInfo();
    this.blogId = user.blogs[0]?.name ?? null;
    return this.blogId;
  }

  protected async doPublish(post: PostInput): Promise<PublishResult> {
    const blogId = await this.resolveBlogId();
    if (!blogId) {
      return this.validationResult(
        "no Tumblr blog found — create a blog on Tumblr first, then connect again",
      );
    }
    const media = post.media ?? [];
    const text = post.body.slice(0, TUMBLR_TEXT_LIMIT);
    const content: NpfBlock[] = [{ type: "text", text }];
    const files: { identifier: string; filename: string; contentType: string; bytes: Uint8Array }[] = [];
    let mediaIndex = 0;
    for (const item of media) {
      const identifier = `media-${mediaIndex++}`;
      const contentType = tumblrMediaType(item.url, item.kind);
      if (item.kind === "image") {
        content.push({
          type: "image",
          media: [{ type: contentType, identifier }],
        });
      } else {
        content.push({
          type: "video",
          media: { type: contentType, identifier },
        });
      }
      files.push({
        identifier,
        filename: item.kind === "image" ? `image-${mediaIndex}.jpg` : `video-${mediaIndex}.mp4`,
        contentType,
        bytes: await this.fetchMediaBytes(item.url),
      });
    }

    const body: Record<string, unknown> = { content };
    // Native scheduling: a future scheduledAt becomes state "queue" +
    // publish_on (publish_on is ignored unless state is "queue").
    if (post.scheduledAt && new Date(post.scheduledAt).getTime() > Date.now()) {
      body.state = "queue";
      body.publish_on = new Date(post.scheduledAt).toISOString();
    } else {
      body.state = "published";
    }

    const url = `${TUMBLR_API_BASE}/blog/${encodeURIComponent(blogId)}/posts`;
    const headers = { ...this.authHeaders(), "User-Agent": TUMBLR_USER_AGENT };
    let id: string | undefined;
    if (files.length === 0) {
      const { body: resBody } = await this.requestJson(url, {
        method: "POST",
        headers,
        body,
      });
      id = (resBody as { response?: { id?: string } }).response?.id;
    } else {
      // Multipart upload: the JSON body is the first part (name="json"),
      // then one part per media file, keyed by its block identifier.
      const boundary = `----socialhub${Date.now()}${Math.floor(Math.random() * 1e9)}`;
      const multipart = buildTumblrMultipartBody(body, files, boundary);
      const res = await this.requestRaw(url, {
        method: "POST",
        headers: { ...headers, "Content-Type": `multipart/form-data; boundary=${boundary}` },
        body: multipart,
      });
      const resBody = JSON.parse(await res.text()) as { response?: { id?: string } };
      id = resBody.response?.id;
    }
    if (!id) throw new Error("Tumblr did not return a post id");
    return { ok: true, externalId: id, publishedAt: new Date().toISOString() };
  }

  private async fetchMediaBytes(mediaUrl: string): Promise<Uint8Array> {
    if (this.demoMode) return new TextEncoder().encode("demo-media-bytes");
    if (!mediaUrl) {
      throw new Error("could not fetch media bytes: the media item has no URL");
    }
    // Media URLs are public (Supabase public bucket) — no auth header.
    const res = await this.http(mediaUrl, { method: "GET" });
    if (!res.ok) {
      throw new Error(`media fetch failed with HTTP ${res.status} for ${mediaUrl}`);
    }
    if (res.arrayBuffer) return new Uint8Array(await res.arrayBuffer());
    throw new Error("could not fetch media bytes from media URL");
  }

  protected async doGetMetrics(externalId: string): Promise<ProviderMetrics> {
    const blogId = await this.resolveBlogId();
    if (!blogId) {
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
    // Notes in "conversation" mode carry total_likes + total_reblogs.
    // Tumblr exposes no view/reach counts — those stay 0.
    const { body } = await this.requestJson(
      `${TUMBLR_API_BASE}/blog/${encodeURIComponent(blogId)}/notes?id=${encodeURIComponent(externalId)}&mode=conversation`,
      { headers: { ...this.authHeaders(), "User-Agent": TUMBLR_USER_AGENT } },
    );
    const response = (body as {
      response?: { total_likes?: number; total_reblogs?: number };
    }).response ?? {};
    return {
      externalId,
      reach: 0,
      impressions: 0,
      likes: Number(response.total_likes ?? 0),
      comments: 0,
      shares: Number(response.total_reblogs ?? 0),
      fetchedAt: new Date().toISOString(),
    };
  }
}
