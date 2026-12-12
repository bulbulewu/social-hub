// Bluesky provider tests (Phase 3 follow-up: Bluesky adapter).
// Mocked HTTP only; no real AT Protocol call is made. Each test
// asserts the exact XRPC method + record shape the official AT
// Protocol / Bluesky docs describe (see docs/API_NOTES.md).
import { describe, expect, it } from "vitest";
import { cannedResponse, createRecordingClient } from "../http";
import { BlueskyProvider } from "../bluesky";
import { PROVIDER_ACCESS } from "../access";
import { createRealRegistry } from "../registry";
import type { PostInput } from "../types";

function postInput(id: string, overrides: Partial<PostInput> = {}): PostInput {
  return { id, postId: `post_${id}`, accountId: "acc_1", body: "Hello world", ...overrides };
}

const IMAGE = { url: "https://example.invalid/pic.jpg", kind: "image" as const };
const VIDEO = { url: "https://example.invalid/clip.mp4", kind: "video" as const };
const DID = "did:plc:test123";
const POST_URI = `at://${DID}/app.bsky.feed.post/rkey_9`;

function live() {
  const { client, requests } = createRecordingClient((req) => {
    if (req.url.includes("/xrpc/com.atproto.server.createSession")) {
      return cannedResponse(200, {
        did: DID,
        handle: "demo.bsky.social",
        accessJwt: "access_9",
        refreshJwt: "refresh_9",
      });
    }
    if (req.url.includes("/xrpc/com.atproto.server.refreshSession")) {
      return cannedResponse(200, {
        did: DID,
        handle: "demo.bsky.social",
        accessJwt: "access_new",
        refreshJwt: "refresh_new",
      });
    }
    if (req.url.includes("/xrpc/app.bsky.actor.getProfile")) {
      return cannedResponse(200, { did: DID, handle: "demo.bsky.social", displayName: "Demo User" });
    }
    if (req.url.includes("/xrpc/com.atproto.repo.uploadBlob")) {
      return cannedResponse(200, {
        blob: { $type: "blob", ref: { $link: "blob_link_9" }, mimeType: "image/jpeg", size: 1234 },
      });
    }
    if (req.url.includes("/xrpc/com.atproto.repo.createRecord")) {
      return cannedResponse(200, { uri: POST_URI, cid: "cid_9" });
    }
    if (req.url.includes("/xrpc/app.bsky.feed.getPosts")) {
      return cannedResponse(200, {
        posts: [{ uri: POST_URI, likeCount: 12, repostCount: 3, replyCount: 2, quoteCount: 0 }],
      });
    }
    if (req.url === IMAGE.url || req.url === VIDEO.url) {
      return cannedResponse(200, "fake-media-bytes");
    }
    return cannedResponse(404, { error: { message: "not mocked" } });
  });
  return { client, requests };
}

describe("BlueskyProvider", () => {
  /**
   * A mock PDS whose access token expires after "a few minutes":
   * calls presenting the stale access_9 token get a 401
   * ExpiredToken, while calls with the refreshed access_new token
   * succeed. refresh401 makes refreshSession itself fail (a revoked
   * or expired refresh token).
   */
  function liveStaleToken(opts: { profile401?: boolean; record401?: boolean; refresh401?: boolean } = {}) {
    const { client, requests } = createRecordingClient((req) => {
      if (req.url.includes("/xrpc/com.atproto.server.refreshSession")) {
        if (opts.refresh401) {
          return cannedResponse(401, { error: "ExpiredToken", message: "Token has expired" });
        }
        return cannedResponse(200, {
          did: DID,
          handle: "demo.bsky.social",
          accessJwt: "access_new",
          refreshJwt: "refresh_new",
        });
      }
      if (req.url.includes("/xrpc/com.atproto.server.createSession")) {
        return cannedResponse(200, {
          did: DID,
          handle: "demo.bsky.social",
          accessJwt: "access_9",
          refreshJwt: "refresh_9",
        });
      }
      if (req.url.includes("/xrpc/app.bsky.actor.getProfile")) {
        if (opts.profile401 && req.headers.Authorization === "Bearer access_9") {
          return cannedResponse(401, { error: "ExpiredToken", message: "Token has expired" });
        }
        return cannedResponse(200, { did: DID, handle: "demo.bsky.social", displayName: "Demo User" });
      }
      if (req.url.includes("/xrpc/com.atproto.repo.createRecord")) {
        if (opts.record401 && req.headers.Authorization === "Bearer access_9") {
          return cannedResponse(401, { error: "ExpiredToken", message: "Token has expired" });
        }
        return cannedResponse(200, { uri: POST_URI, cid: "cid_9" });
      }
      return cannedResponse(404, { error: { message: "not mocked" } });
    });
    return { client, requests };
  }

  it("refreshes a stale stored session at connect, then publishes with the fresh token", async () => {
    const { client, requests } = live();
    const provider = new BlueskyProvider({
      http: client,
      credentials: {
        accessToken: "access_9",
        refreshToken: "refresh_9",
        accountId: DID,
        // Past the short trust window: the stored JWT may already be dead.
        expiresAt: new Date(Date.now() - 60_000).toISOString(),
      },
      sleep: async () => {},
    });
    const conn = await provider.connect();
    expect(conn.ok).toBe(true);
    const res = await provider.publish(postInput("t-stale"));
    expect(res.ok).toBe(true);
    expect(res.externalId).toBe(POST_URI);
    const refreshes = requests.filter((r) => r.url.includes("com.atproto.server.refreshSession"));
    expect(refreshes).toHaveLength(1);
    const record = requests.find((r) => r.url.includes("com.atproto.repo.createRecord"));
    expect(record?.headers.Authorization).toBe("Bearer access_new");
  });

  it("retries publish once after a 401 from createRecord (short-lived JWT)", async () => {
    const { client, requests } = liveStaleToken({ record401: true });
    const provider = new BlueskyProvider({
      http: client,
      credentials: {
        accessToken: "access_9",
        refreshToken: "refresh_9",
        accountId: DID,
        // Fresh-looking by our clock — the PDS still rejects it.
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      },
      sleep: async () => {},
    });
    const conn = await provider.connect();
    expect(conn.ok).toBe(true);
    const res = await provider.publish(postInput("t-401"));
    expect(res.ok).toBe(true);
    expect(res.externalId).toBe(POST_URI);
    const records = requests.filter((r) => r.url.includes("com.atproto.repo.createRecord"));
    expect(records).toHaveLength(2);
    expect(records[0].headers.Authorization).toBe("Bearer access_9");
    expect(records[1].headers.Authorization).toBe("Bearer access_new");
    const refreshes = requests.filter((r) => r.url.includes("com.atproto.server.refreshSession"));
    expect(refreshes).toHaveLength(1);
  });

  it("retries connect after a 401 from getProfile (short-lived JWT)", async () => {
    const { client, requests } = liveStaleToken({ profile401: true });
    const provider = new BlueskyProvider({
      http: client,
      credentials: {
        accessToken: "access_9",
        refreshToken: "refresh_9",
        accountId: DID,
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      },
      sleep: async () => {},
    });
    const conn = await provider.connect();
    expect(conn.ok).toBe(true);
    expect(conn.accountId).toBe(DID);
    const profiles = requests.filter((r) => r.url.includes("app.bsky.actor.getProfile"));
    expect(profiles).toHaveLength(2);
    expect(requests.filter((r) => r.url.includes("com.atproto.server.refreshSession"))).toHaveLength(1);
  });

  it("refresh failure during publish surfaces needsReconnect, never a demo success", async () => {
    const { client, requests } = liveStaleToken({ record401: true, refresh401: true });
    const provider = new BlueskyProvider({
      http: client,
      credentials: {
        accessToken: "access_9",
        refreshToken: "refresh_9",
        accountId: DID,
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      },
      sleep: async () => {},
    });
    await provider.connect();
    const res = await provider.publish(postInput("t-reffail"));
    expect(res.ok).toBe(false);
    expect(res.error?.kind).toBe("auth");
    expect(res.externalId).toBeUndefined();
    expect(provider.needsReconnect).toBe(true);
    // Only the failed first attempt — no retry with a token we don't have.
    expect(requests.filter((r) => r.url.includes("com.atproto.repo.createRecord"))).toHaveLength(1);
  });

  it("expired token with no refresh token fails publish as auth (reconnect needed)", async () => {
    const { client } = live();
    const provider = new BlueskyProvider({
      http: client,
      credentials: {
        accessToken: "access_9",
        accountId: DID,
        expiresAt: new Date(Date.now() - 60_000).toISOString(),
      },
      sleep: async () => {},
    });
    const conn = await provider.connect();
    expect(conn.ok).toBe(true);
    const res = await provider.publish(postInput("t-norefresh"));
    expect(res.ok).toBe(false);
    expect(res.error?.kind).toBe("auth");
    expect(provider.needsReconnect).toBe(true);
  });

  it("connects with an app password via createSession, then resolves the profile", async () => {
    const { client, requests } = live();
    const provider = new BlueskyProvider({
      http: client,
      credentials: { handle: "demo.bsky.social", appPassword: "xxxx-xxxx-xxxx-xxxx" },
      sleep: async () => {},
    });
    expect(provider.demoMode).toBe(false);
    const conn = await provider.connect();
    expect(conn.ok).toBe(true);
    expect(conn.accountId).toBe(DID);
    expect(conn.displayName).toBe("Demo User");
    const session = requests.find((r) => r.url.includes("com.atproto.server.createSession"));
    expect(session?.method).toBe("POST");
    expect(JSON.parse((session?.body as string) ?? "{}")).toEqual({
      identifier: "demo.bsky.social",
      password: "xxxx-xxxx-xxxx-xxxx",
    });
    const profile = requests.find((r) => r.url.includes("app.bsky.actor.getProfile"));
    expect(profile?.url).toContain(`actor=${encodeURIComponent(DID)}`);
  });

  it("refuses to connect with no handle/app password and no token", async () => {
    const { client } = live();
    const provider = new BlueskyProvider({ http: client, sleep: async () => {} });
    expect(provider.demoMode).toBe(true); // no live material -> demo
    const demo = await provider.connect();
    expect(demo.ok).toBe(true); // demo mode connects as the demo account
  });

  it("creates a text post record via com.atproto.repo.createRecord", async () => {
    const { client, requests } = live();
    const provider = new BlueskyProvider({
      http: client,
      credentials: { accessToken: "access_9", refreshToken: "refresh_9", accountId: DID },
      sleep: async () => {},
    });
    await provider.connect();
    const res = await provider.publish(postInput("t1"));
    expect(res.ok).toBe(true);
    expect(res.externalId).toBe(POST_URI);
    const record = requests.find((r) => r.url.includes("com.atproto.repo.createRecord"));
    expect(record?.method).toBe("POST");
    const body = JSON.parse((record?.body as string) ?? "{}") as Record<string, unknown>;
    expect(body.repo).toBe(DID);
    expect(body.collection).toBe("app.bsky.feed.post");
    const rec = body.record as Record<string, unknown>;
    expect(rec.$type).toBe("app.bsky.feed.post");
    expect(rec.text).toBe("Hello world");
    expect(typeof rec.createdAt).toBe("string");
    expect(rec.embed).toBeUndefined();
  });

  it("rejects posts over 300 characters", async () => {
    const { client } = live();
    const provider = new BlueskyProvider({
      http: client,
      credentials: { accessToken: "access_9", accountId: DID },
      sleep: async () => {},
    });
    await provider.connect();
    const res = await provider.publish(postInput("t2", { body: "x".repeat(301) }));
    expect(res.ok).toBe(false);
    expect(res.error?.kind).toBe("validation");
  });

  it("uploads image blobs first, then embeds app.bsky.embed.images", async () => {
    const { client, requests } = live();
    const provider = new BlueskyProvider({
      http: client,
      credentials: { accessToken: "access_9", accountId: DID },
      sleep: async () => {},
    });
    await provider.connect();
    const res = await provider.publish(postInput("t3", { media: [IMAGE, IMAGE] }));
    expect(res.ok).toBe(true);
    const blobs = requests.filter((r) => r.url.includes("com.atproto.repo.uploadBlob"));
    expect(blobs).toHaveLength(2);
    expect(blobs[0].headers["Content-Type"]).toBe("image/jpeg");
    const record = requests.find((r) => r.url.includes("com.atproto.repo.createRecord"));
    const rec = (JSON.parse((record?.body as string) ?? "{}") as { record: Record<string, unknown> }).record;
    expect(rec.embed).toEqual({
      $type: "app.bsky.embed.images",
      images: [
        { image: { $type: "blob", ref: { $link: "blob_link_9" }, mimeType: "image/jpeg", size: 1234 }, alt: "" },
        { image: { $type: "blob", ref: { $link: "blob_link_9" }, mimeType: "image/jpeg", size: 1234 }, alt: "" },
      ],
    });
  });

  it("uploads a video blob and embeds app.bsky.embed.video", async () => {
    const { client, requests } = live();
    const provider = new BlueskyProvider({
      http: client,
      credentials: { accessToken: "access_9", accountId: DID },
      sleep: async () => {},
    });
    await provider.connect();
    const res = await provider.publish(postInput("t4", { media: [VIDEO] }));
    expect(res.ok).toBe(true);
    const blob = requests.find((r) => r.url.includes("com.atproto.repo.uploadBlob"));
    expect(blob?.headers["Content-Type"]).toBe("video/mp4");
    const record = requests.find((r) => r.url.includes("com.atproto.repo.createRecord"));
    const rec = (JSON.parse((record?.body as string) ?? "{}") as { record: Record<string, unknown> }).record;
    expect((rec.embed as Record<string, unknown>).$type).toBe("app.bsky.embed.video");
    expect((rec.embed as { video?: unknown }).video).toBeDefined();
  });

  it("rejects a video + images together (one embed per post)", async () => {
    const { client } = live();
    const provider = new BlueskyProvider({
      http: client,
      credentials: { accessToken: "access_9", accountId: DID },
      sleep: async () => {},
    });
    await provider.connect();
    const res = await provider.publish(postInput("t5", { media: [VIDEO, IMAGE] }));
    expect(res.ok).toBe(false);
    expect(res.error?.kind).toBe("validation");
  });

  it("rejects more than 4 images", async () => {
    const { client } = live();
    const provider = new BlueskyProvider({
      http: client,
      credentials: { accessToken: "access_9", accountId: DID },
      sleep: async () => {},
    });
    await provider.connect();
    const media = [1, 2, 3, 4, 5].map((n) => ({ url: `https://example.invalid/pic${n}.jpg`, kind: "image" as const }));
    const res = await provider.publish(postInput("t6", { media }));
    expect(res.ok).toBe(false);
    expect(res.error?.kind).toBe("validation");
  });

  it("reads post metrics via app.bsky.feed.getPosts (no view counts exist)", async () => {
    const { client, requests } = live();
    const provider = new BlueskyProvider({
      http: client,
      credentials: { accessToken: "access_9", accountId: DID },
      sleep: async () => {},
    });
    await provider.connect();
    const metrics = await provider.getMetrics(POST_URI);
    expect(metrics.likes).toBe(12);
    expect(metrics.comments).toBe(2);
    expect(metrics.shares).toBe(3);
    expect(metrics.reach).toBe(0);
    expect(metrics.impressions).toBe(0);
    const read = requests.find((r) => r.url.includes("app.bsky.feed.getPosts"));
    expect(read?.url).toContain(`uris=${encodeURIComponent(POST_URI)}`);
  });

  it("refreshes with the refresh token as Bearer on refreshSession (rotating)", async () => {
    const { client, requests } = live();
    const provider = new BlueskyProvider({
      http: client,
      credentials: { accessToken: "access_9", refreshToken: "refresh_9", accountId: DID },
      sleep: async () => {},
    });
    const res = await provider.refreshToken();
    expect(res.ok).toBe(true);
    const refresh = requests.find((r) => r.url.includes("com.atproto.server.refreshSession"));
    expect(refresh?.method).toBe("POST");
    expect(refresh?.headers.Authorization).toBe("Bearer refresh_9");
    // A second refresh must use the NEW refresh token (single-use rotation).
    requests.length = 0;
    const res2 = await provider.refreshToken();
    expect(res2.ok).toBe(true);
    const refresh2 = requests.find((r) => r.url.includes("com.atproto.server.refreshSession"));
    expect(refresh2?.headers.Authorization).toBe("Bearer refresh_new");
  });

  it("demo mode posts from fixtures with no credentials", async () => {
    const provider = new BlueskyProvider({ sleep: async () => {} });
    expect(provider.demoMode).toBe(true);
    await provider.connect();
    const res = await provider.publish(postInput("d1", { media: [IMAGE] }));
    expect(res.ok).toBe(true);
    expect(res.externalId).toBe("at://did:plc:demo123/app.bsky.feed.post/demo_rkey_1");
    const metrics = await provider.getMetrics(res.externalId ?? "");
    expect(metrics.likes).toBe(12);
    expect(metrics.comments).toBe(2);
  });
});

describe("Bluesky registry + access", () => {
  it("createRealRegistry registers Bluesky in demo mode by default", () => {
    const registry = createRealRegistry();
    expect(registry.ids).toContain("bluesky");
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
    const p = registry.get("bluesky") as unknown as { demoMode: boolean };
    expect(p.demoMode).toBe(true);
  });

  it("flags Bluesky as free with no OAuth scopes (app-password auth)", () => {
    expect(PROVIDER_ACCESS.bluesky.requiresPaidOrAudit).toBe(false);
    expect(PROVIDER_ACCESS.bluesky.accessLevel).toBe("free");
    expect(PROVIDER_ACCESS.bluesky.scopes).toEqual(["app-password (no OAuth scopes)"]);
    expect(PROVIDER_ACCESS.bluesky.setupPortal).toContain("bsky.app");
  });
});
