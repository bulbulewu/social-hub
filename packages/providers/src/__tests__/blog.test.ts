// Blog provider tests (Phase 9, Prompt 9.2) — mocked HTTP, no keys.
import { describe, expect, it } from "vitest";
import { cannedResponse, createRecordingClient } from "../http";
import { BloggerProvider, MediumExport, WordPressProvider } from "../blog";

const article = {
  title: "Winter sale",
  body: "<p>Our winter sale is live.</p>",
  tags: ["sale", "winter"],
  featuredImageUrl: "https://example.com/hero.jpg",
};

describe("WordPressProvider", () => {
  it("posts to wp-json/wp/v2/posts with Basic auth and returns the live link", async () => {
    const { client, requests } = createRecordingClient(() =>
      cannedResponse(201, { id: 42, link: "https://mysite.example/winter-sale/" }),
    );
    const wp = new WordPressProvider(
      "https://mysite.example/",
      { username: "admin", appPassword: "abcd efgh" },
      { http: client },
    );
    const res = await wp.publish(article);
    expect(res.ok).toBe(true);
    expect(res.externalId).toBe("42");
    expect(res.url).toBe("https://mysite.example/winter-sale/");
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe("https://mysite.example/wp-json/wp/v2/posts");
    expect(requests[0]?.method).toBe("POST");
    expect(requests[0]?.headers.Authorization?.startsWith("Basic ")).toBe(true);
    const body = JSON.parse(String(requests[0]?.body)) as { title: string; status: string };
    expect(body.title).toBe("Winter sale");
    expect(body.status).toBe("draft");
  });

  it("demo mode without credentials returns a demo result, never a fake live id", async () => {
    const wp = new WordPressProvider("https://mysite.example/");
    const res = await wp.publish(article);
    expect(res.ok).toBe(true);
    expect(res.demo).toBe(true);
    expect(res.url).toContain("demo");
  });

  it("rejects an article without a title", async () => {
    const wp = new WordPressProvider("https://mysite.example/");
    const res = await wp.publish({ title: " ", body: "x" });
    expect(res.ok).toBe(false);
    expect(res.error).toContain("title");
  });
});

describe("BloggerProvider", () => {
  it("posts to the Blogger v3 endpoint with a Bearer token", async () => {
    const { client, requests } = createRecordingClient(() =>
      cannedResponse(200, { id: "post_7", url: "https://myblog.blogspot.com/2026/11/winter-sale.html" }),
    );
    const blogger = new BloggerProvider(
      "123456789",
      { accessToken: "ya29.test" },
      { http: client },
    );
    const res = await blogger.publish({ ...article, status: "publish" });
    expect(res.ok).toBe(true);
    expect(res.externalId).toBe("post_7");
    expect(requests[0]?.url).toContain("/blogger/v3/blogs/123456789/posts");
    expect(requests[0]?.headers.Authorization).toBe("Bearer ya29.test");
  });

  it("demo mode without a token returns a demo result", async () => {
    const blogger = new BloggerProvider("123456789");
    const res = await blogger.publish(article);
    expect(res.ok).toBe(true);
    expect(res.demo).toBe(true);
  });
});

describe("MediumExport", () => {
  it("produces a Markdown export with front matter — never a live publish", async () => {
    const medium = new MediumExport();
    const res = await medium.publish(article);
    expect(res.ok).toBe(true);
    expect(res.exportOnly).toBe(true);
    expect(res.exportText).toContain("title: Winter sale");
    expect(res.exportText).toContain("- sale");
    expect(res.exportText).toContain("![featured](https://example.com/hero.jpg)");
    expect(res.url).toBeUndefined();
  });
});
