// BloggerSocialProvider — Blogger API v3 (SocialProvider).
//
// Official docs consulted 2026-12-11 (see docs/API_NOTES.md):
//   https://developers.google.com/blogger/docs/3.0/reference
//   Base: https://www.googleapis.com/blogger/v3
//   Posts insert: POST /blogs/{blogId}/posts {title, content, labels?}
//     + optional ?isDraft=true (default false — publishes immediately)
//     -> {id, url, ...} (the Posts resource).
//   Blogs listByUser: GET /users/self/blogs
//     -> {items: [{id, name, description, url, ...}]}.
//   Scope: https://www.googleapis.com/auth/blogger
//   OAuth: Google authorize https://accounts.google.com/o/oauth2/v2/auth
//     with access_type=offline + prompt=consent for a refresh token;
//     refresh at https://oauth2.googleapis.com/token
//     (grant_type=refresh_token, form-encoded, client_id + client_secret).
//   No per-post metrics endpoint exists — doGetMetrics returns zeros
//   (see packages/providers/src/metrics.ts).
//
// Title convention (like YouTube): the post's first line is the title,
// the rest is the body. Content is HTML: plain text is escaped and
// wrapped in <p> blocks; attached images are embedded as <img> tags
// (their URLs are public Supabase links). Video attachments are
// refused — Blogger posts cannot carry video.
//
// The article-shaped BloggerProvider in ./blog.ts (Composer draft ->
// WordPress/Blogger/Medium) is a different class: it publishes a
// BlogArticle {title, body} and is used by the Bio page. This class
// is the scheduler SocialProvider (PostInput) and is exported as
// BloggerSocialProvider so the two never collide.

import { BaseProvider, HttpFailure, type BaseProviderOptions } from "./base";
import type {
  PostInput,
  ProviderMetrics,
  PublishResult,
} from "./types";

export const BLOGGER_API_BASE = "https://www.googleapis.com/blogger/v3";
export const BLOGGER_OAUTH_URL =
  "https://accounts.google.com/o/oauth2/v2/auth";
export const BLOGGER_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const BLOGGER_SCOPES = ["https://www.googleapis.com/auth/blogger"];
/** Composer guard — the Blogger API documents no per-post text limit. */
export const BLOGGER_TEXT_LIMIT = 5000;

export interface BloggerSocialProviderOptions extends BaseProviderOptions {
  /** Blog to post to (numeric blog id). Defaults to the first blog
   *  from GET /users/self/blogs at connect time. */
  blogId?: string;
}

/** Split a Composer body into a Blogger title + body text: the first
 *  non-empty line is the title, the rest is the content. A one-line
 *  body becomes both title and content. */
export function splitBloggerTitle(body: string): {
  title: string;
  content: string;
} {
  const lines = body.split("\n");
  const firstIdx = lines.findIndex((l) => l.trim() !== "");
  if (firstIdx === -1) return { title: "", content: "" };
  const title = lines[firstIdx]!.trim();
  const rest = lines.slice(firstIdx + 1).join("\n").trim();
  return { title, content: rest || title };
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/** Plain text -> simple Blogger HTML: blank-line-separated paragraphs,
 *  single newlines become <br>. */
export function bloggerHtmlFromText(text: string): string {
  return text
    .split(/\n\s*\n/)
    .map((para) => `<p>${escapeHtml(para.trim()).replaceAll("\n", "<br>")}</p>`)
    .filter((p) => p !== "<p></p>")
    .join("\n");
}

export class BloggerSocialProvider extends BaseProvider {
  private readonly blogIdOption?: string;
  private blogId: string | null = null;

  constructor(options: BloggerSocialProviderOptions = {}) {
    super(
      "blogger",
      {
        text: true,
        image: true,
        video: false,
        carousel: false,
        schedulingNative: false,
      },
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
      redirect_uri: redirectUri,
      // Blogger only: read/write the user's blogs. access_type=offline
      // + prompt=consent so Google returns a refresh token (same
      // pattern as the YouTube + Google Business adapters).
      scope: BLOGGER_SCOPES.join(" "),
      response_type: "code",
      access_type: "offline",
      prompt: "consent",
      ...(state ? { state } : {}),
    });
    return `${BLOGGER_OAUTH_URL}?${params.toString()}`;
  }

  /**
   * Live-mode token refresh: the refresh_token grant against
   * Google's token endpoint (same shape as YouTube's — see
   * packages/providers/src/youtube.ts). Google answers 400 for
   * invalid_grant / invalid_client — both are auth failures
   * (revoked or wrong credentials), not validation.
   */
  protected override async doRefreshToken(): Promise<string> {
    const { clientId, clientSecret, refreshToken } = this.credentials;
    if (!clientId || !clientSecret || !refreshToken) {
      throw new HttpFailure(
        401,
        "blogger: cannot refresh — client id/secret or refresh token missing",
      );
    }
    const form = new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: "refresh_token",
    });
    const res = await this.http(BLOGGER_TOKEN_URL, {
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
      throw new HttpFailure(status, `blogger: token refresh failed — ${message}`);
    }
    const token = body as { access_token?: string; expires_in?: number };
    if (!token.access_token) {
      throw new Error("blogger: token refresh returned no access token");
    }
    this.credentials = { ...this.credentials, accessToken: token.access_token };
    return new Date(Date.now() + (token.expires_in ?? 3600) * 1000).toISOString();
  }

  protected async fetchAccount(): Promise<{
    accountId: string;
    displayName: string;
  }> {
    const blogs = await this.fetchUserBlogs();
    const blog = blogs[0];
    if (!blog?.id) throw new Error("no Blogger blog found for this Google account");
    if (!this.blogIdOption) this.blogId = blog.id;
    return { accountId: blog.id, displayName: blog.name ?? blog.id };
  }

  private async fetchUserBlogs(): Promise<
    { id?: string; name?: string; url?: string }[]
  > {
    const { body } = await this.requestJson(
      `${BLOGGER_API_BASE}/users/self/blogs`,
      { headers: this.authHeaders() },
    );
    const items = (body as { items?: { id?: string; name?: string; url?: string }[] })
      .items;
    return items ?? [];
  }

  private async resolveBlogId(): Promise<string | null> {
    if (this.blogIdOption) return this.blogIdOption;
    if (this.blogId) return this.blogId;
    const blogs = await this.fetchUserBlogs();
    this.blogId = blogs[0]?.id ?? null;
    return this.blogId;
  }

  protected async doPublish(post: PostInput): Promise<PublishResult> {
    const blogId = await this.resolveBlogId();
    if (!blogId) {
      return this.validationResult(
        "no Blogger blog found — create a blog on Blogger first, then connect again",
      );
    }
    const text = post.body.slice(0, BLOGGER_TEXT_LIMIT);
    if (!text.trim()) {
      return this.validationResult("Blogger needs text — an empty post cannot be published");
    }
    const media = post.media ?? [];
    if (media.some((m) => m.kind === "video")) {
      return this.validationResult(
        "Blogger posts cannot carry video — attach images or text only",
      );
    }
    const { title, content } = splitBloggerTitle(text);
    let html = bloggerHtmlFromText(content);
    for (const item of media) {
      if (item.kind !== "image") continue;
      html += `\n<p><img src="${escapeHtml(item.url)}"${item.altText ? ` alt="${escapeHtml(item.altText)}"` : ""}></p>`;
    }
    const { body } = await this.requestJson(
      `${BLOGGER_API_BASE}/blogs/${encodeURIComponent(blogId)}/posts?isDraft=false`,
      {
        method: "POST",
        headers: this.authHeaders(),
        body: { title, content: html },
      },
    );
    const obj = body as { id?: string; url?: string };
    if (!obj.id) throw new Error("Blogger did not return a post id");
    return {
      ok: true,
      externalId: obj.id,
      url: obj.url,
      publishedAt: new Date().toISOString(),
    };
  }

  protected async doGetMetrics(externalId: string): Promise<ProviderMetrics> {
    // Blogger API v3 exposes no per-post metrics endpoint (page views
    // are blog-level only) — honest zeros, never invented numbers.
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
