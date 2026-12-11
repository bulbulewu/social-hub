// Mastodon provider tests.
// Mocked HTTP only; no real Mastodon call is made. Each test asserts
// the exact endpoint + body the official docs describe
// (docs.joinmastodon.org/methods/statuses/ and /methods/media/ —
// see docs/API_NOTES.md).
import { describe, expect, it } from "vitest";
import { cannedResponse, createRecordingClient } from "../http";
import { MastodonProvider } from "../mastodon";
import { PROVIDER_ACCESS } from "../access";
import { createRealRegistry } from "../registry";
import type { PostInput } from "../types";

function postInput(id: string, overrides: Partial<PostInput> = {}): PostInput {
  return { id, postId: `post_${id}`, accountId: "acc_1", body: "Hello world", ...overrides };
}

const IMAGE = { url: "https://example.invalid/pic.jpg", kind: "image" as const };
const VIDEO = { url: "https://example.invalid/clip.mp4", kind: "video" as const };
const INSTANCE = "mastodon.social";
const TOKEN = "demo-mastodon-token";

function live() {
  let mediaN = 0;
  const { client, requests } = createRecordingClient((req) => {
    if (req.url.includes("/api/v1/accounts/verify_credentials")) {
      return cannedResponse(200, {
        id: "12345",
        username: "demo_user",
        acct: "demo_user@mastodon.social",
        display_name: "Demo User",
      });
    }
    if (req.url.includes("/api/v2/media")) {
      return cannedResponse(200, {
        id: `media_${++mediaN}`,
        type: "image",
        url: "https://mastodon.social/media/demo.jpg",
        preview_url: "https://mastodon.social/media/demo-small.jpg",
        description: null,
        blurhash: null,
      });
    }
    if (req.url.includes("/api/v1/media/")) {
      return cannedResponse(200, {
        id: "media_1",
        type: "image",
        url: "https://mastodon.social/media/demo.jpg",
        preview_url: "https://mastodon.social/media/demo-small.jpg",
        description: null,
        blurhash: null,
      });
    }
    if (req.url.includes("/api/v1/statuses/") && req.method === "GET") {
      return cannedResponse(200, {
        id: "109123456789",
        favourites_count: 12,
        reblogs_count: 3,
        replies_count: 2,
      });
    }
    if (req.url.includes("/api/v1/statuses")) {
      const body = (req.jsonBody ?? {}) as Record<string, unknown>;
      if (body.scheduled_at) {
        return cannedResponse(200, {
          id: "sched_1",
          scheduled_at: body.scheduled_at,
          params: { text: body.status ?? "", media_ids: body.media_ids ?? null },
          media_attachments: [],
        });
      }
      return cannedResponse(200, {
        id: "109123456789",
        favourites_count: 12,
        reblogs_count: 3,
        replies_count: 2,
      });
    }
    if (req.url.includes("example.invalid")) {
      // The adapter fetches the media bytes from the post's media URL
      // server-side before uploading them to the instance.
      return cannedResponse(200, "fake-media-bytes");
    }
    return cannedResponse(404, { error: "not mocked" });
  });
  const provider = new MastodonProvider({
    http: client,
    instance: INSTANCE,
    credentials: { accessToken: TOKEN, clientId: "demo-client-id" },
    sleep: async () => {},
  });
  return { provider, requests, client };
}

describe("MastodonProvider", () => {
  it("resolves the account via verify_credentials on the configured instance", async () => {
    const { provider, requests } = live();
    const conn = await provider.connect();
    expect(conn.ok).toBe(true);
    expect(conn.accountId).toBe("12345");
    expect(conn.displayName).toBe("@demo_user@mastodon.social");
    const verify = requests.find((r) => r.url.includes("/verify_credentials"));
    expect(verify?.url).toBe(`https://${INSTANCE}/api/v1/accounts/verify_credentials`);
    expect(verify?.headers.Authorization).toBe(`Bearer ${TOKEN}`);
  });

  it("refuses to connect with no instance configured (never a hardcoded host)", async () => {
    const { client } = createRecordingClient(() => cannedResponse(404, { error: "not mocked" }));
    const provider = new MastodonProvider({
      http: client,
      credentials: { accessToken: TOKEN },
      sleep: async () => {},
    });
    expect(provider.instance).toBeUndefined();
    const conn = await provider.connect();
    expect(conn.ok).toBe(false);
    expect(conn.error?.message).toContain("no instance configured");
  });

  it("posts text via POST /api/v1/statuses with visibility + Idempotency-Key", async () => {
    const { provider, requests } = live();
    await provider.connect();
    const res = await provider.publish(postInput("t1"));
    expect(res.ok).toBe(true);
    expect(res.externalId).toBe("109123456789");
    const post = requests.find((r) => r.url.includes("/api/v1/statuses") && r.method === "POST");
    expect(post?.url).toBe(`https://${INSTANCE}/api/v1/statuses`);
    const body = JSON.parse((post?.body as string) ?? "{}") as Record<string, unknown>;
    expect(body.status).toBe("Hello world");
    expect(body.visibility).toBe("public");
    expect(post?.headers["Idempotency-Key"]).toBe("t1");
  });

  it("uploads an image via /api/v2/media first, then posts with media_ids", async () => {
    const { provider, requests } = live();
    await provider.connect();
    const res = await provider.publish(postInput("t2", { media: [IMAGE] }));
    expect(res.ok).toBe(true);
    const upload = requests.find((r) => r.url.includes("/api/v2/media"));
    expect(upload?.method).toBe("POST");
    expect(upload?.headers["Content-Type"]).toContain("multipart/form-data");
    const status = requests.find((r) => r.url.includes("/api/v1/statuses") && r.method === "POST");
    const body = JSON.parse((status?.body as string) ?? "{}") as Record<string, unknown>;
    expect(body.media_ids).toEqual(["media_1"]);
  });

  it("posts 4 images as one status with 4 media ids", async () => {
    const { provider, requests } = live();
    await provider.connect();
    const media = [1, 2, 3, 4].map((n) => ({
      url: `https://example.invalid/pic${n}.jpg`,
      kind: "image" as const,
    }));
    const res = await provider.publish(postInput("t3", { media }));
    expect(res.ok).toBe(true);
    const status = requests.find((r) => r.url.includes("/api/v1/statuses") && r.method === "POST");
    const body = JSON.parse((status?.body as string) ?? "{}") as Record<string, unknown>;
    expect(body.media_ids).toEqual(["media_1", "media_2", "media_3", "media_4"]);
  });

  it("rejects more than 4 attachments", async () => {
    const { provider } = live();
    await provider.connect();
    const media = Array.from({ length: 5 }, (_, n) => ({
      url: `https://example.invalid/pic${n}.jpg`,
      kind: "image" as const,
    }));
    const res = await provider.publish(postInput("t4", { media }));
    expect(res.ok).toBe(false);
    expect(res.error?.kind).toBe("validation");
  });

  it("rejects mixed image + video (Mastodon never mixes them)", async () => {
    const { provider } = live();
    await provider.connect();
    const res = await provider.publish(postInput("t5", { media: [IMAGE, VIDEO] }));
    expect(res.ok).toBe(false);
    expect(res.error?.kind).toBe("validation");
  });

  it("sends scheduled_at for a future scheduledAt and returns the ScheduledStatus id", async () => {
    const { provider, requests } = live();
    await provider.connect();
    const future = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const res = await provider.publish(postInput("t6", { scheduledAt: future }));
    expect(res.ok).toBe(true);
    expect(res.externalId).toBe("sched_1");
    const status = requests.find((r) => r.url.includes("/api/v1/statuses") && r.method === "POST");
    const body = JSON.parse((status?.body as string) ?? "{}") as Record<string, unknown>;
    expect(body.scheduled_at).toBe(future);
  });

  it("does not send scheduled_at for a past scheduledAt (scheduler publishes on time)", async () => {
    const { provider, requests } = live();
    await provider.connect();
    const past = new Date(Date.now() - 60 * 1000).toISOString();
    const res = await provider.publish(postInput("t7", { scheduledAt: past }));
    expect(res.ok).toBe(true);
    const status = requests.find((r) => r.url.includes("/api/v1/statuses") && r.method === "POST");
    const body = JSON.parse((status?.body as string) ?? "{}") as Record<string, unknown>;
    expect(body.scheduled_at).toBeUndefined();
  });

  it("reads metrics from GET /api/v1/statuses/:id (favourites/reblogs/replies, no views)", async () => {
    const { provider, requests } = live();
    await provider.connect();
    const metrics = await provider.getMetrics("109123456789");
    expect(metrics.likes).toBe(12);
    expect(metrics.shares).toBe(3);
    expect(metrics.comments).toBe(2);
    expect(metrics.reach).toBe(0);
    expect(metrics.impressions).toBe(0);
    const get = requests.find((r) => r.url.includes("/api/v1/statuses/109123456789"));
    expect(get?.method).toBe("GET");
  });

  it("builds the OAuth authorize URL on the configured instance with the publishing scopes", () => {
    const { provider } = live();
    const url = provider.beginOAuth("https://social-hub-murex-psi.vercel.app/auth/mastodon/callback", "ws_1");
    expect(url).toContain(`https://${INSTANCE}/oauth/authorize`);
    expect(url).toContain("response_type=code");
    expect(url).toContain("scope=read%3Aaccounts+write%3Astatuses+write%3Amedia");
  });

  it("demo mode posts from fixtures with no credentials and no instance", async () => {
    const provider = new MastodonProvider({ sleep: async () => {} });
    expect(provider.demoMode).toBe(true);
    expect(provider.instance).toBe("demo.instance");
    await provider.connect();
    const text = await provider.publish(postInput("d1"));
    expect(text.ok).toBe(true);
    expect(text.externalId).toBe("demo_mastodon_status_1");
    const photo = await provider.publish(postInput("d2", { media: [IMAGE] }));
    expect(photo.ok).toBe(true);
    expect(photo.externalId).toBe("demo_mastodon_status_1");
    const future = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const scheduled = await provider.publish(postInput("d3", { scheduledAt: future }));
    expect(scheduled.ok).toBe(true);
    expect(scheduled.externalId).toBe("demo_mastodon_scheduled_1");
    const metrics = await provider.getMetrics("demo_mastodon_status_1");
    expect(metrics.likes).toBe(12);
    expect(metrics.impressions).toBe(0);
  });
});

describe("Mastodon registry + access", () => {
  it("createRealRegistry registers Mastodon in demo mode by default", () => {
    const registry = createRealRegistry();
    expect(registry.ids).toContain("mastodon");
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
    const p = registry.get("mastodon") as unknown as { demoMode: boolean };
    expect(p.demoMode).toBe(true);
  });

  it("flags Mastodon as free (federated, no review, no fee)", () => {
    expect(PROVIDER_ACCESS.mastodon.requiresPaidOrAudit).toBe(false);
    expect(PROVIDER_ACCESS.mastodon.accessLevel).toBe("free");
    expect(PROVIDER_ACCESS.mastodon.scopes).toEqual([
      "read:accounts",
      "write:statuses",
      "write:media",
    ]);
    expect(PROVIDER_ACCESS.mastodon.gateNote).toContain("federated");
  });
});
