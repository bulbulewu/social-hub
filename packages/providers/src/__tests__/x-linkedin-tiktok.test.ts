// X, LinkedIn, TikTok providers + real registry tests
// (Phase 3, Prompt 3.3). Mocked HTTP only; no real platform is called.
// Each provider must expose its paid/audit gate, and the UI contract
// (PROVIDER_ACCESS) must flag X and TikTok as gated.
import { describe, expect, it } from "vitest";
import { cannedResponse, createRecordingClient } from "../http";
import { XProvider } from "../x";
import { LinkedInProvider } from "../linkedin";
import { TikTokProvider } from "../tiktok";
import { PROVIDER_ACCESS } from "../access";
import { createRealRegistry } from "../registry";
import type { PostInput } from "../types";

function postInput(id: string, overrides: Partial<PostInput> = {}): PostInput {
  return { id, postId: `post_${id}`, accountId: "acc_1", body: "Hello world", ...overrides };
}

describe("XProvider", () => {
  function live() {
    const { client, requests } = createRecordingClient((req) => {
      if (req.url.includes("/2/users/me")) {
        return cannedResponse(200, { data: { id: "u1", username: "demo_user", name: "Demo" } });
      }
      if (req.url.includes("/2/tweets")) {
        return cannedResponse(201, { data: { id: "tweet_9", text: "Hello world" } });
      }
      if (req.url.includes("/2/media/upload")) {
        return cannedResponse(200, { data: { media_id: "media_9" } });
      }
      return cannedResponse(404, { error: { message: "not mocked" } });
    });
    const provider = new XProvider({
      http: client,
      credentials: { accessToken: "x-token", clientId: "x-client-id" },
      sleep: async () => {},
    });
    return { provider, requests };
  }

  it("posts text to POST /2/tweets", async () => {
    const { provider, requests } = live();
    await provider.connect();
    const res = await provider.publish(postInput("t1"));
    expect(res.ok).toBe(true);
    expect(res.externalId).toBe("tweet_9");
    const tweet = requests.find((r) => r.url.includes("/2/tweets"));
    expect(tweet?.method).toBe("POST");
    expect(JSON.parse((tweet?.body as string) ?? "{}").text).toBe("Hello world");
  });

  it("rejects posts over 280 characters (free/Basic limit)", async () => {
    const { provider } = live();
    await provider.connect();
    const res = await provider.publish(postInput("t2", { body: "x".repeat(281) }));
    expect(res.ok).toBe(false);
    expect(res.error?.kind).toBe("validation");
  });

  it("uploads media first, then attaches media_ids to the tweet", async () => {
    // Demo transport + recording client: the INIT step is exercised
    // without fetching real bytes (live byte-fetch needs a reachable
    // media URL server-side; see docs/API_NOTES.md).
    const { client, requests } = createRecordingClient((req) => {
      if (req.url.includes("/2/tweets")) {
        return cannedResponse(201, { data: { id: "tweet_9", text: "Hello world" } });
      }
      if (req.url.includes("/2/media/upload")) {
        return cannedResponse(200, { data: { media_id: "media_9" } });
      }
      return cannedResponse(404, { error: { message: "not mocked" } });
    });
    const provider = new XProvider({ http: client, demoMode: true, sleep: async () => {} });
    await provider.connect();
    const res = await provider.publish(
      postInput("t3", { media: [{ url: "https://example.invalid/pic.jpg", kind: "image" }] }),
    );
    expect(res.ok).toBe(true);
    expect(requests.some((r) => r.url.includes("/2/media/upload"))).toBe(true);
    const tweet = requests.find((r) => r.url.includes("/2/tweets"));
    expect(JSON.parse((tweet?.body as string) ?? "{}").media.media_ids).toEqual(["media_9"]);
  });

  it("demo mode posts from fixtures with no credentials", async () => {
    const provider = new XProvider({ sleep: async () => {} });
    expect(provider.demoMode).toBe(true);
    await provider.connect();
    const res = await provider.publish(postInput("d1"));
    expect(res.ok).toBe(true);
    expect(res.externalId?.startsWith("demo_x_")).toBe(true);
  });
});

describe("LinkedInProvider", () => {
  function live() {
    const { client, requests } = createRecordingClient((req) => {
      if (req.url.includes("/v2/userinfo")) {
        return cannedResponse(200, { sub: "person_1", name: "Demo User" });
      }
      if (req.url.includes("/rest/images")) {
        return cannedResponse(200, {
          value: {
            image: "urn:li:image:img_9",
            uploadMechanism: {
              "com.linkedin.digitalmedia.uploading.MediaUploadHttpRequest": { uploadUrl: "https://api.linkedin.com/demo-upload" },
            },
          },
        });
      }
      if (req.url.includes("/rest/posts")) {
        return cannedResponse(201, {}, { "x-restli-id": "urn:li:share:share_9" });
      }
      return cannedResponse(404, { error: { message: "not mocked" } });
    });
    const provider = new LinkedInProvider({
      http: client,
      credentials: { accessToken: "li-token", clientId: "li-client-id" },
      sleep: async () => {},
    });
    return { provider, requests };
  }

  it("posts text to POST /rest/posts with the versioned headers", async () => {
    const { provider, requests } = live();
    const conn = await provider.connect();
    expect(conn.accountId).toBe("urn:li:person:person_1");
    const res = await provider.publish(postInput("t1"));
    expect(res.ok).toBe(true);
    expect(res.externalId).toBe("urn:li:share:share_9");
    const post = requests.find((r) => r.url.includes("/rest/posts"));
    expect(post?.headers["Linkedin-Version"]).toBe("202611");
    expect(post?.headers["X-Restli-Protocol-Version"]).toBe("2.0.0");
    const body = JSON.parse((post?.body as string) ?? "{}") as Record<string, unknown>;
    expect(body.author).toBe("urn:li:person:person_1");
    expect(body.lifecycleState).toBe("PUBLISHED");
  });

  it("registers an image upload before posting with media", async () => {
    // Demo transport + recording client: initializeUpload is exercised
    // without PUT-ing real bytes (live byte upload needs a reachable
    // image URL server-side; see docs/API_NOTES.md).
    const { client, requests } = createRecordingClient((req) => {
      if (req.url.includes("/rest/images")) {
        return cannedResponse(200, {
          value: {
            image: "urn:li:image:img_9",
            uploadMechanism: {
              "com.linkedin.digitalmedia.uploading.MediaUploadHttpRequest": { uploadUrl: "https://api.linkedin.com/demo-upload" },
            },
          },
        });
      }
      if (req.url.includes("/rest/posts")) {
        return cannedResponse(201, {}, { "x-restli-id": "urn:li:share:share_9" });
      }
      return cannedResponse(404, { error: { message: "not mocked" } });
    });
    const provider = new LinkedInProvider({ http: client, demoMode: true, sleep: async () => {} });
    await provider.connect();
    const res = await provider.publish(
      postInput("t2", { media: [{ url: "https://example.invalid/pic.jpg", kind: "image" }] }),
    );
    expect(res.ok).toBe(true);
    expect(requests.some((r) => r.url.includes("/rest/images?action=initializeUpload"))).toBe(true);
    const post = requests.find((r) => r.url.includes("/rest/posts"));
    const body = JSON.parse((post?.body as string) ?? "{}") as { content?: { media?: { id?: string } } };
    expect(body.content?.media?.id).toBe("urn:li:image:img_9");
  });

  it("demo mode posts from fixtures with no credentials", async () => {
    const provider = new LinkedInProvider({ sleep: async () => {} });
    expect(provider.demoMode).toBe(true);
    await provider.connect();
    const res = await provider.publish(postInput("d1"));
    expect(res.ok).toBe(true);
    expect(res.externalId?.startsWith("demo_linkedin_")).toBe(true);
  });
});

describe("TikTokProvider", () => {
  function live(mode: "inbox" | "direct", audited: boolean) {
    const { client, requests } = createRecordingClient((req) => {
      if (req.url.includes("/user/info/")) {
        return cannedResponse(200, { data: { user: { display_name: "Demo Creator", open_id: "tt_1" } } });
      }
      if (req.url.includes("/post/publish/inbox/video/init/")) {
        return cannedResponse(200, { data: { publish_id: "tt_draft_9" } });
      }
      if (req.url.includes("/post/publish/video/init/")) {
        return cannedResponse(200, { data: { publish_id: "tt_post_9" } });
      }
      return cannedResponse(404, { error: { message: "not mocked" } });
    });
    const provider = new TikTokProvider({
      http: client,
      credentials: { accessToken: "tt-token", clientId: "tt-client-key" },
      mode,
      audited,
      sleep: async () => {},
    });
    return { provider, requests };
  }

  const videoPost = (id: string) =>
    postInput(id, { media: [{ url: "https://example.invalid/clip.mp4", kind: "video" }] });

  it("inbox mode (default): sends a DRAFT and reports draft: true", async () => {
    const { provider, requests } = live("inbox", false);
    await provider.connect();
    const res = await provider.publish(videoPost("t1"));
    expect(res.ok).toBe(true);
    expect(res.draft).toBe(true);
    expect(res.externalId).toBe("tt_draft_9");
    expect(requests.some((r) => r.url.includes("/post/publish/inbox/video/init/"))).toBe(true);
  });

  it("direct mode without an audit is refused (never a private surprise post)", async () => {
    const { provider, requests } = live("direct", false);
    await provider.connect();
    const res = await provider.publish(videoPost("t2"));
    expect(res.ok).toBe(false);
    expect(res.error?.kind).toBe("auth");
    expect(requests.some((r) => r.url.includes("/post/publish/video/init/"))).toBe(false);
  });

  it("direct mode with audited=true publishes directly", async () => {
    const { provider } = live("direct", true);
    await provider.connect();
    const res = await provider.publish(videoPost("t3"));
    expect(res.ok).toBe(true);
    expect(res.draft).toBeUndefined();
    expect(res.externalId).toBe("tt_post_9");
  });

  it("rejects text-only posts (TikTok needs a video)", async () => {
    const { provider } = live("inbox", false);
    await provider.connect();
    const res = await provider.publish(postInput("t4"));
    expect(res.ok).toBe(false);
    expect(res.error?.kind).toBe("validation");
  });

  it("demo mode defaults to inbox drafts from fixtures", async () => {
    const provider = new TikTokProvider({ sleep: async () => {} });
    expect(provider.demoMode).toBe(true);
    expect(provider.publishMode).toBe("inbox");
    await provider.connect();
    const res = await provider.publish(videoPost("d1"));
    expect(res.ok).toBe(true);
    expect(res.draft).toBe(true);
  });
});

describe("createRealRegistry + PROVIDER_ACCESS", () => {
  it("registers all seventeen real adapters, all in demo mode by default", async () => {
    const registry = createRealRegistry();
    expect(registry.ids).toEqual(["facebook", "instagram", "youtube", "tiktok", "x", "linkedin", "pinterest", "threads", "bluesky", "reddit", "google_business", "telegram", "tumblr", "vk", "mastodon", "vimeo", "woocommerce"]);
    for (const p of registry.list()) {
      expect((p as unknown as { demoMode: boolean }).demoMode).toBe(true);
    }
  });

  it("flags X and TikTok as paid/audit-gated, and the rest as free", () => {
    expect(PROVIDER_ACCESS.x.requiresPaidOrAudit).toBe(true);
    expect(PROVIDER_ACCESS.x.accessLevel).toBe("limited-free");
    expect(PROVIDER_ACCESS.tiktok.requiresPaidOrAudit).toBe(true);
    expect(PROVIDER_ACCESS.tiktok.accessLevel).toBe("audit-required");
    expect(PROVIDER_ACCESS.facebook.requiresPaidOrAudit).toBe(false);
    expect(PROVIDER_ACCESS.instagram.requiresPaidOrAudit).toBe(false);
    expect(PROVIDER_ACCESS.youtube.requiresPaidOrAudit).toBe(false);
    expect(PROVIDER_ACCESS.linkedin.requiresPaidOrAudit).toBe(false);
  });

  it("every provider lists the scopes it requests", () => {
    for (const id of ["facebook", "instagram", "youtube", "x", "linkedin", "tiktok"] as const) {
      expect(PROVIDER_ACCESS[id].scopes.length).toBeGreaterThan(0);
      expect(PROVIDER_ACCESS[id].setupPortal.length).toBeGreaterThan(0);
    }
  });

  it("YouTube access metadata lists both OAuth scopes (upload + readonly)", () => {
    // Regression (2026-12-01): PROVIDER_ACCESS.youtube.scopes listed
    // youtube.upload only, so Settings showed "অনুমতি: youtube.upload"
    // even though beginOAuth requests youtube.readonly too (v0.2.0).
    // The Settings label renders this list, so it must match the real
    // OAuth request.
    expect(PROVIDER_ACCESS.youtube.scopes).toContain(
      "https://www.googleapis.com/auth/youtube.upload",
    );
    expect(PROVIDER_ACCESS.youtube.scopes).toContain(
      "https://www.googleapis.com/auth/youtube.readonly",
    );
  });
});
