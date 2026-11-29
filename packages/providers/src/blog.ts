// Blog providers — Phase 9, Prompt 9.2.
//
// A Composer draft can be posted as an article (title, body, featured
// image URL, tags) to:
//
//  - WordPress: REST API `POST {site}/wp-json/wp/v2/posts` with an
//    Application Password (Basic auth: username:application-password).
//    Media: `POST {site}/wp-json/wp/v2/media` is NOT done here — the
//    featured image is passed as a URL in the post content/meta when
//    the caller supplies one; uploading bytes needs the media endpoint
//    and is left to the live setup (documented in the result).
//  - Blogger: REST API `POST https://www.googleapis.com/blogger/v3/blogs/{blogId}/posts`
//    with the user's own Google OAuth token. The app has no Blogger
//    OAuth flow yet, so without a token the adapter reports
//    `not_configured` (disabled card in the UI).
//  - Medium: there is no free, maintained official "publish a post"
//    write API for new integrations (Medium's API is deprecated and
//    requires an integration token the user must already own). This
//    adapter therefore produces a Medium-compatible EXPORT (Markdown
//    + front matter) the user imports/pastes into Medium — it never
//    pretends to publish live. `publish()` returns `exportOnly: true`
//    with the markdown; the UI offers download/copy.
//
// All three run in DEMO/MOCK mode without credentials: they validate
// the article and return a demo result, never a fake live post id.
// Real publishing needs the user's own site / token (see
// docs/API_NOTES.md and the Settings setup cards).

import { fetchHttpClient, type HttpClient } from "./http";

export interface BlogArticle {
  title: string;
  /** HTML or Markdown body — WordPress/Blogger take HTML; Medium export is Markdown. */
  body: string;
  tags?: string[];
  /** Featured image URL (remote). */
  featuredImageUrl?: string;
  /** 'draft' (default) or 'publish'. */
  status?: "draft" | "publish";
}

export interface BlogPublishResult {
  ok: boolean;
  /** Live URL of the published post, when actually published. */
  url?: string;
  /** Platform-side post id, when actually published. */
  externalId?: string;
  /** True when this is a demo/mock result, not a live publish. */
  demo?: boolean;
  /** True for Medium: nothing was published; `exportText` is the file to import. */
  exportOnly?: boolean;
  exportText?: string;
  error?: string;
}

export interface BlogProviderOptions {
  http?: HttpClient;
  /** Force demo mode even when credentials are present (tests). */
  demoMode?: boolean;
}

function validateArticle(article: BlogArticle): string | null {
  if (!article.title.trim()) return "title is required";
  if (!article.body.trim()) return "body is required";
  if (article.featuredImageUrl) {
    try {
      const u = new URL(article.featuredImageUrl);
      if (u.protocol !== "http:" && u.protocol !== "https:")
        return "featuredImageUrl must be an http(s) URL";
    } catch {
      return "featuredImageUrl must be a valid URL";
    }
  }
  return null;
}

function basicAuth(username: string, password: string): string {
  const bytes = new TextEncoder().encode(`${username}:${password}`);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return `Basic ${btoa(binary)}`;
}

async function postJson(
  http: HttpClient,
  url: string,
  headers: Record<string, string>,
  body: unknown,
): Promise<{ status: number; json: unknown }> {
  const res = await http(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let json: unknown = text;
  try {
    json = text ? (JSON.parse(text) as unknown) : {};
  } catch {
    json = { message: text };
  }
  return { status: res.status, json };
}

function errorFrom(json: unknown, fallback: string): string {
  const obj = json as { message?: string; error?: { message?: string } };
  return obj?.error?.message ?? obj?.message ?? fallback;
}

/** WordPress (self-hosted or WordPress.com with an application password). */
export class WordPressProvider {
  readonly id = "wordpress" as const;
  private readonly http: HttpClient;
  private readonly siteUrl: string;
  private readonly username?: string;
  private readonly appPassword?: string;
  readonly demoMode: boolean;

  constructor(
    siteUrl: string,
    credentials: { username?: string; appPassword?: string } = {},
    options: BlogProviderOptions = {},
  ) {
    this.siteUrl = siteUrl.replace(/\/$/, "");
    this.username = credentials.username;
    this.appPassword = credentials.appPassword;
    this.demoMode =
      options.demoMode ?? !(this.username && this.appPassword);
    this.http = options.http ?? fetchHttpClient;
  }

  async publish(article: BlogArticle): Promise<BlogPublishResult> {
    const problem = validateArticle(article);
    if (problem) return { ok: false, error: problem };
    if (this.demoMode) {
      return {
        ok: true,
        demo: true,
        url: `${this.siteUrl}/?p=demo`,
        externalId: "demo_wp_post",
      };
    }
    const body: Record<string, unknown> = {
      title: article.title,
      content: article.body,
      status: article.status ?? "draft",
      tags: article.tags ?? [],
    };
    if (article.featuredImageUrl) {
      body.content = `<p><img src="${article.featuredImageUrl}" alt="" /></p>\n${article.body}`;
    }
    const { status, json } = await postJson(
      this.http,
      `${this.siteUrl}/wp-json/wp/v2/posts`,
      { Authorization: basicAuth(this.username ?? "", this.appPassword ?? "") },
      body,
    );
    if (status < 200 || status >= 300)
      return { ok: false, error: `WordPress: ${errorFrom(json, `HTTP ${status}`)}` };
    const obj = json as { id?: number; link?: string };
    return { ok: true, externalId: String(obj.id ?? ""), url: obj.link };
  }
}

/** Blogger (Google). Needs the user's own OAuth access token. */
export class BloggerProvider {
  readonly id = "blogger" as const;
  private readonly http: HttpClient;
  private readonly blogId: string;
  private readonly accessToken?: string;
  readonly demoMode: boolean;

  constructor(
    blogId: string,
    credentials: { accessToken?: string } = {},
    options: BlogProviderOptions = {},
  ) {
    this.blogId = blogId;
    this.accessToken = credentials.accessToken;
    this.demoMode = options.demoMode ?? !this.accessToken;
    this.http = options.http ?? fetchHttpClient;
  }

  async publish(article: BlogArticle): Promise<BlogPublishResult> {
    const problem = validateArticle(article);
    if (problem) return { ok: false, error: problem };
    if (this.demoMode) {
      return {
        ok: true,
        demo: true,
        url: `https://www.blogger.com/blog/post/edit/${this.blogId}/demo`,
        externalId: "demo_blogger_post",
      };
    }
    const body: Record<string, unknown> = {
      title: article.title,
      content: article.body,
      labels: article.tags ?? [],
    };
    if (article.featuredImageUrl) {
      body.content = `<p><img src="${article.featuredImageUrl}" alt="" /></p>\n${article.body}`;
    }
    const { status, json } = await postJson(
      this.http,
      `https://www.googleapis.com/blogger/v3/blogs/${encodeURIComponent(this.blogId)}/posts`,
      { Authorization: `Bearer ${this.accessToken}` },
      body,
    );
    if (status < 200 || status >= 300)
      return { ok: false, error: `Blogger: ${errorFrom(json, `HTTP ${status}`)}` };
    const obj = json as { id?: string; url?: string };
    return { ok: true, externalId: obj.id, url: obj.url };
  }
}

/** Medium — export only (see the header: no live publish is faked). */
export class MediumExport {
  readonly id = "medium" as const;

  /** Build the Markdown + front-matter file the user imports into Medium. */
  toMarkdown(article: BlogArticle): string {
    const problem = validateArticle(article);
    if (problem) throw new Error(problem);
    const tags = (article.tags ?? []).map((t) => `  - ${t}`).join("\n");
    const image = article.featuredImageUrl
      ? `\n![featured](${article.featuredImageUrl})\n`
      : "";
    return `---\ntitle: ${article.title.replace(/\n/g, " ")}\n${tags ? `tags:\n${tags}\n` : ""}---\n${image}\n${article.body}\n`;
  }

  async publish(article: BlogArticle): Promise<BlogPublishResult> {
    try {
      return {
        ok: true,
        exportOnly: true,
        demo: true,
        exportText: this.toMarkdown(article),
      };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : "invalid article" };
    }
  }
}
