// Reddit provider tests (Phase 3 follow-up: Reddit adapter).
// Mocked HTTP only; no real Reddit call is made. Each test asserts
// the exact endpoint + form body the official Reddit Data API
// describes (see docs/API_NOTES.md).
import { describe, expect, it } from "vitest";
import { cannedResponse, createRecordingClient } from "../http";
import { RedditProvider } from "../reddit";
import { PROVIDER_ACCESS } from "../access";
import { createRealRegistry } from "../registry";
import type { PostInput } from "../types";

function postInput(id: string, overrides: Partial<PostInput> = {}): PostInput {
  return { id, postId: `post_${id}`, accountId: "acc_1", body: "Hello world", ...overrides };
}

const IMAGE = { url: "https://example.invalid/pic.jpg", kind: "image" as const };
const VIDEO = { url: "https://example.invalid/clip.mp4", kind: "video" as const };

function live(submitBody?: unknown) {
  const { client, requests } = createRecordingClient((req) => {
    if (req.url.includes("/api/v1/me")) {
      return cannedResponse(200, { name: "demo_user", id: "1" });
    }
    if (req.url.includes("/api/v1/access_token")) {
      return cannedResponse(200, {
        access_token: "reddit_new",
        token_type: "bearer",
        expires_in: 3600,
        scope: "identity submit read",
      });
    }
    if (req.url.includes("/api/submit")) {
      return cannedResponse(200, submitBody ?? {
        json: {
          data: { id: "post_9", name: "t3_post_9", url: "https://www.reddit.com/r/test/comments/post_9/hello/" },
          errors: [],
        },
      });
    }
    if (req.url.includes("/api/info")) {
      return cannedResponse(200, {
        kind: "Listing",
        data: {
          children: [
            { kind: "t3", data: { id: "post_9", name: "t3_post_9", score: 15, ups: 15, downs: 0, num_comments: 4 } },
          ],
        },
      });
    }
    return cannedResponse(404, { error: { message: "not mocked" } });
  });
  const provider = new RedditProvider({
    http: client,
    subreddit: "test",
    credentials: {
      accessToken: "reddit-token",
      refreshToken: "reddit-refresh",
      clientId: "reddit-client",
      clientSecret: "reddit-secret",
    },
    sleep: async () => {},
  });
  return { provider, requests };
}

function formOf(requests: { url: string; body?: string | Uint8Array }[], urlPart: string): URLSearchParams {
  const req = requests.find((r) => r.url.includes(urlPart));
  return new URLSearchParams((req?.body as string) ?? "");
}

describe("RedditProvider", () => {
  it("submits a self post: form-encoded POST /api/submit with sr/kind/title/text", async () => {
    const { provider, requests } = live();
    const conn = await provider.connect();
    expect(conn.ok).toBe(true);
    expect(conn.accountId).toBe("demo_user");
    const res = await provider.publish(postInput("t1"));
    expect(res.ok).toBe(true);
    expect(res.externalId).toBe("t3_post_9");
    const submit = requests.find((r) => r.url.includes("/api/submit"));
    expect(submit?.method).toBe("POST");
    expect(submit?.headers["Content-Type"]).toBe("application/x-www-form-urlencoded");
    expect(submit?.headers["User-Agent"]).toBe("web:social-hub:1.0");
    const form = formOf(requests, "/api/submit");
    expect(form.get("sr")).toBe("test");
    expect(form.get("kind")).toBe("self");
    expect(form.get("title")).toBe("Hello world");
    expect(form.get("text")).toBe("Hello world");
    expect(form.get("api_type")).toBe("json");
  });

  it("submits an image post with kind=image + the image URL", async () => {
    const { provider, requests } = live();
    await provider.connect();
    const res = await provider.publish(postInput("t2", { media: [IMAGE] }));
    expect(res.ok).toBe(true);
    const form = formOf(requests, "/api/submit");
    expect(form.get("kind")).toBe("image");
    expect(form.get("url")).toBe(IMAGE.url);
  });

  it("submits a video post with kind=video + video_poster_url", async () => {
    const { provider, requests } = live();
    await provider.connect();
    const res = await provider.publish(postInput("t3", { media: [VIDEO, IMAGE] }));
    expect(res.ok).toBe(true);
    const form = formOf(requests, "/api/submit");
    expect(form.get("kind")).toBe("video");
    expect(form.get("url")).toBe(VIDEO.url);
    expect(form.get("video_poster_url")).toBe(IMAGE.url);
  });

  it("refuses a video post without a poster image", async () => {
    const { provider } = live();
    await provider.connect();
    const res = await provider.publish(postInput("t4", { media: [VIDEO] }));
    expect(res.ok).toBe(false);
    expect(res.error?.kind).toBe("validation");
  });

  it("refuses more than one image (Reddit takes one image per post)", async () => {
    const { provider } = live();
    await provider.connect();
    const res = await provider.publish(
      postInput("t5", { media: [IMAGE, { url: "https://example.invalid/pic2.jpg", kind: "image" }] }),
    );
    expect(res.ok).toBe(false);
    expect(res.error?.kind).toBe("validation");
  });

  it("refuses to publish with no subreddit configured (live mode)", async () => {
    const { client } = createRecordingClient((req) => {
      if (req.url.includes("/api/v1/me")) {
        return cannedResponse(200, { name: "demo_user" });
      }
      return cannedResponse(404, { error: { message: "not mocked" } });
    });
    const provider = new RedditProvider({
      http: client,
      credentials: { accessToken: "reddit-token" },
      sleep: async () => {},
    });
    await provider.connect();
    const res = await provider.publish(postInput("t6"));
    expect(res.ok).toBe(false);
    expect(res.error?.kind).toBe("validation");
    expect(res.error?.message).toContain("subreddit");
  });

  it("surfaces Reddit's own submit errors instead of pretending success", async () => {
    const { provider } = live({
      json: {
        data: {},
        errors: [["RATELIMIT", "you are doing that too much. try again in 5 minutes.", "ratelimit"]],
      },
    });
    await provider.connect();
    const res = await provider.publish(postInput("t7"));
    expect(res.ok).toBe(false);
    expect(res.error?.message).toContain("RATELIMIT");
  });

  it("reads post metrics via /api/info (ups + comment count)", async () => {
    const { provider, requests } = live();
    await provider.connect();
    const metrics = await provider.getMetrics("t3_post_9");
    expect(metrics.likes).toBe(15);
    expect(metrics.comments).toBe(4);
    expect(metrics.reach).toBe(0);
    expect(metrics.impressions).toBe(0);
    const info = requests.find((r) => r.url.includes("/api/info"));
    expect(info?.url).toContain("id=t3_post_9");
  });

  it("refreshes with grant_type=refresh_token + Basic auth", async () => {
    const { provider, requests } = live();
    const res = await provider.refreshToken();
    expect(res.ok).toBe(true);
    const token = requests.find((r) => r.url.includes("/api/v1/access_token"));
    expect(token?.method).toBe("POST");
    expect(token?.headers.Authorization).toBe(`Basic ${btoa("reddit-client:reddit-secret")}`);
    expect(token?.headers["Content-Type"]).toBe("application/x-www-form-urlencoded");
    expect(token?.body as string).toContain("grant_type=refresh_token");
  });

  it("beginOAuth returns the Reddit authorize URL with duration=permanent", async () => {
    const { provider } = live();
    const url = provider.beginOAuth("https://example.invalid/callback", "state_1");
    expect(url).toContain("https://www.reddit.com/api/v1/authorize");
    expect(url).toContain("client_id=reddit-client");
    expect(url).toContain("duration=permanent");
    expect(url).toContain("scope=identity+submit+read");
  });

  it("demo mode posts from fixtures with no credentials (r/test)", async () => {
    const provider = new RedditProvider({ sleep: async () => {} });
    expect(provider.demoMode).toBe(true);
    expect(provider.subreddit).toBe("test");
    await provider.connect();
    const res = await provider.publish(postInput("d1"));
    expect(res.ok).toBe(true);
    expect(res.externalId).toBe("t3_demo_post_1");
    const metrics = await provider.getMetrics(res.externalId ?? "");
    expect(metrics.likes).toBe(15);
    expect(metrics.comments).toBe(4);
  });
});

describe("Reddit registry + access", () => {
  it("createRealRegistry registers Reddit in demo mode by default", () => {
    const registry = createRealRegistry();
    expect(registry.ids).toContain("reddit");
    expect(registry.ids).toEqual([
      "facebook",
      "instagram",
      "youtube",
      "tiktok",
      "x",
      "linkedin",
      "pinterest",
      "threads",
      "bluesky",
      "reddit",
      "google_business",
      "telegram",
      "tumblr",
      "vk",
      "mastodon",
      "vimeo",
      "woocommerce",
      "blogger",
    ]);
    const p = registry.get("reddit") as unknown as { demoMode: boolean };
    expect(p.demoMode).toBe(true);
  });

  it("flags Reddit as gated: new public Data API access is closed", () => {
    expect(PROVIDER_ACCESS.reddit.requiresPaidOrAudit).toBe(true);
    expect(PROVIDER_ACCESS.reddit.accessLevel).toBe("audit-required");
    expect(PROVIDER_ACCESS.reddit.scopes).toContain("submit");
    expect(PROVIDER_ACCESS.reddit.gateNote).toContain("31 Oct 2026");
    expect(PROVIDER_ACCESS.reddit.gateNote).toContain("March 2027");
  });
});
