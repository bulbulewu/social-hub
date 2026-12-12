// BloggerSocialProvider tests.
// Mocked HTTP only; no real Blogger call is made. Each test asserts
// the exact endpoint + body the official Blogger API v3 docs describe
// (see docs/API_NOTES.md).
import { describe, expect, it } from "vitest";
import { cannedResponse, createRecordingClient } from "../http";
import {
  BloggerSocialProvider,
  bloggerHtmlFromText,
  splitBloggerTitle,
} from "../blogger";
import { PROVIDER_ACCESS } from "../access";
import { createRealRegistry } from "../registry";
import { metricsAvailability } from "../metrics";
import type { PostInput } from "../types";

function postInput(id: string, overrides: Partial<PostInput> = {}): PostInput {
  return { id, postId: `post_${id}`, accountId: "acc_1", body: "Hello world", ...overrides };
}

const IMAGE = { url: "https://example.invalid/pic.jpg", kind: "image" as const };
const VIDEO = { url: "https://example.invalid/clip.mp4", kind: "video" as const };

const BLOGS = {
  items: [
    {
      id: "1449555590143897670",
      name: "মজার ধামাকা",
      url: "https://mojar-dhamaka.blogspot.com/",
    },
  ],
};

function live(blogId?: string) {
  // Captured request bodies, for assertions (the recording client's
  // `body` is `string | Uint8Array`, so JSON bodies are read here via
  // the handler's parsed `jsonBody`, like the other provider tests).
  const captured: { postBody?: unknown; tokenForm?: string } = {};
  const { client, requests } = createRecordingClient((req) => {
    if (req.url.includes("/users/self/blogs")) {
      return cannedResponse(200, BLOGS);
    }
    if (req.url.includes("oauth2.googleapis.com/token")) {
      captured.tokenForm = typeof req.body === "string" ? req.body : "";
      return cannedResponse(200, {
        access_token: "blog-access-2",
        expires_in: 3600,
        token_type: "Bearer",
      });
    }
    if (req.url.includes("/blogs/") && req.url.includes("/posts") && req.method === "POST") {
      captured.postBody = req.jsonBody;
      return cannedResponse(200, {
        id: "post_1",
        url: "https://mojar-dhamaka.blogspot.com/2026/12/hello-world.html",
      });
    }
    return cannedResponse(404, { error: { message: "not mocked" } });
  });
  const provider = new BloggerSocialProvider({
    http: client,
    ...(blogId ? { blogId } : {}),
    credentials: {
      accessToken: "blog_token",
      refreshToken: "blog_refresh",
      clientId: "yt-client",
      clientSecret: "yt-secret",
    },
    sleep: async () => {},
  });
  return { provider, requests, captured };
}

describe("splitBloggerTitle / bloggerHtmlFromText", () => {
  it("takes the first non-empty line as the title and the rest as content", () => {
    expect(splitBloggerTitle("My title\nLine two\nLine three")).toEqual({
      title: "My title",
      content: "Line two\nLine three",
    });
  });

  it("a one-line body becomes both title and content", () => {
    expect(splitBloggerTitle("Only one line")).toEqual({
      title: "Only one line",
      content: "Only one line",
    });
  });

  it("skips leading blank lines when finding the title", () => {
    expect(splitBloggerTitle("\n\n  Title here  \nBody text")).toEqual({
      title: "Title here",
      content: "Body text",
    });
  });

  it("escapes HTML and wraps paragraphs", () => {
    expect(bloggerHtmlFromText("a <b> & c\n\nsecond para")).toBe(
      "<p>a &lt;b&gt; &amp; c</p>\n<p>second para</p>",
    );
  });

  it("turns single newlines into <br>", () => {
    expect(bloggerHtmlFromText("line one\nline two")).toBe(
      "<p>line one<br>line two</p>",
    );
  });
});

describe("BloggerSocialProvider", () => {
  it("builds the Google authorize URL with the blogger scope + offline access", () => {
    const provider = new BloggerSocialProvider({
      credentials: { clientId: "yt-client" },
      demoMode: false,
    });
    const url = provider.beginOAuth(
      "https://social-hub-murex-psi.vercel.app/auth/blogger/callback",
      "ws_1",
    );
    expect(url).not.toBeNull();
    const parsed = new URL(url as string);
    expect(`${parsed.origin}${parsed.pathname}`).toBe(
      "https://accounts.google.com/o/oauth2/v2/auth",
    );
    expect(parsed.searchParams.get("client_id")).toBe("yt-client");
    expect(parsed.searchParams.get("scope")).toBe(
      "https://www.googleapis.com/auth/blogger",
    );
    expect(parsed.searchParams.get("redirect_uri")).toBe(
      "https://social-hub-murex-psi.vercel.app/auth/blogger/callback",
    );
    expect(parsed.searchParams.get("access_type")).toBe("offline");
    expect(parsed.searchParams.get("prompt")).toBe("consent");
    expect(parsed.searchParams.get("state")).toBe("ws_1");
  });

  it("resolves the first blog via GET /users/self/blogs at connect", async () => {
    const { provider, requests } = live();
    const conn = await provider.connect();
    expect(conn.ok).toBe(true);
    expect(conn.accountId).toBe("1449555590143897670");
    expect(conn.displayName).toBe("মজার ধামাকা");
    expect(provider.blog).toBe("1449555590143897670");
    expect(
      requests.some((r) => r.url.includes("/users/self/blogs")),
    ).toBe(true);
  });

  it("publishes with the first line as title and HTML content, isDraft=false", async () => {
    const { provider, requests, captured } = live();
    await provider.connect();
    const res = await provider.publish(
      postInput("p1", { body: "Hello title\nFirst para.\n\nSecond para." }),
    );
    expect(res.ok).toBe(true);
    expect(res.externalId).toBe("post_1");
    expect(res.url).toBe("https://mojar-dhamaka.blogspot.com/2026/12/hello-world.html");
    const req = requests.find(
      (r) => r.url.includes("/blogs/1449555590143897670/posts") && r.method === "POST",
    );
    expect(req).toBeDefined();
    expect(req?.url).toContain("isDraft=false");
    const body = captured.postBody as Record<string, unknown>;
    expect(body.title).toBe("Hello title");
    expect(body.content).toBe("<p>First para.</p>\n<p>Second para.</p>");
  });

  it("embeds attached images as <img> tags in the post content", async () => {
    const { provider, captured } = live();
    await provider.connect();
    const res = await provider.publish(
      postInput("p2", { body: "Title\nBody text", media: [IMAGE] }),
    );
    expect(res.ok).toBe(true);
    const body = captured.postBody as Record<string, unknown>;
    expect(String(body.content)).toContain(
      '<img src="https://example.invalid/pic.jpg">',
    );
  });

  it("refuses video attachments (Blogger posts cannot carry video)", async () => {
    const { provider } = live();
    await provider.connect();
    const res = await provider.publish(
      postInput("p3", { body: "Title\nBody", media: [VIDEO] }),
    );
    expect(res.ok).toBe(false);
    expect(res.error?.kind).toBe("validation");
  });

  it("refuses an empty body", async () => {
    const { provider } = live();
    await provider.connect();
    const res = await provider.publish(postInput("p4", { body: "   \n  " }));
    expect(res.ok).toBe(false);
    expect(res.error?.kind).toBe("validation");
  });

  it("uses the configured blog id instead of discovering one at publish time", async () => {
    const { provider, requests } = live("999");
    await provider.connect();
    const res = await provider.publish(postInput("p5", { body: "T\nB" }));
    expect(res.ok).toBe(true);
    expect(
      requests.some((r) => r.url.includes("/blogs/999/posts")),
    ).toBe(true);
    // connect() verifies via /users/self/blogs once; publish must not
    // discover again when the blog id is configured.
    expect(
      requests.filter((r) => r.url.includes("/users/self/blogs")).length,
    ).toBe(1);
  });

  it("refreshes the Google access token with the refresh_token grant", async () => {
    const { provider, requests, captured } = live();
    await provider.connect();
    const refreshed = await provider.refreshToken();
    expect(refreshed.ok).toBe(true);
    expect(provider.currentCredentials.accessToken).toBe("blog-access-2");
    const req = requests.find((r) =>
      r.url.includes("oauth2.googleapis.com/token"),
    );
    expect(req).toBeDefined();
    const form = new URLSearchParams(captured.tokenForm ?? "");
    expect(form.get("grant_type")).toBe("refresh_token");
    expect(form.get("client_id")).toBe("yt-client");
    expect(form.get("client_secret")).toBe("yt-secret");
    expect(form.get("refresh_token")).toBe("blog_refresh");
  });

  it("reports honest zero metrics (Blogger has no per-post endpoint)", async () => {
    const { provider } = live();
    const m = await provider.getMetrics("post_1");
    expect(m.externalId).toBe("post_1");
    expect(m.likes).toBe(0);
    expect(m.comments).toBe(0);
    expect(m.reach).toBe(0);
    expect(metricsAvailability("blogger").status).toBe("not_available");
  });

  it("demo mode answers from fixtures and never calls the live API", async () => {
    const provider = new BloggerSocialProvider({});
    expect(provider.demoMode).toBe(true);
    const conn = await provider.connect();
    expect(conn.ok).toBe(true);
    const res = await provider.publish(postInput("demo1", { body: "T\nB" }));
    expect(res.ok).toBe(true);
    expect(res.externalId).toBe("demo_blogger_post_1");
  });

  it("is registered in the real registry and has free access metadata", () => {
    const registry = createRealRegistry();
    const provider = registry.get("blogger");
    expect(provider).toBeInstanceOf(BloggerSocialProvider);
    expect(provider?.capabilities.text).toBe(true);
    expect(provider?.capabilities.image).toBe(true);
    expect(provider?.capabilities.video).toBe(false);
    expect(PROVIDER_ACCESS.blogger.accessLevel).toBe("free");
    expect(PROVIDER_ACCESS.blogger.requiresPaidOrAudit).toBe(false);
    expect(PROVIDER_ACCESS.blogger.scopes).toEqual([
      "https://www.googleapis.com/auth/blogger",
    ]);
  });
});
