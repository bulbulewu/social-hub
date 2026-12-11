// Pinterest provider tests (Phase 3 follow-up: Pinterest adapter).
// Mocked HTTP only; no real Pinterest call is made. Each test asserts
// the exact endpoint + body the official v5 docs describe
// (see docs/API_NOTES.md).
import { describe, expect, it } from "vitest";
import { cannedResponse, createRecordingClient } from "../http";
import { PinterestProvider } from "../pinterest";
import { PROVIDER_ACCESS } from "../access";
import { createRealRegistry } from "../registry";
import type { PostInput } from "../types";

function postInput(id: string, overrides: Partial<PostInput> = {}): PostInput {
  return { id, postId: `post_${id}`, accountId: "acc_1", body: "Hello world", ...overrides };
}

const IMAGE = { url: "https://example.invalid/pic.jpg", kind: "image" as const };
const VIDEO = { url: "https://example.invalid/clip.mp4", kind: "video" as const };

function live() {
  const { client, requests } = createRecordingClient((req) => {
    if (req.url.includes("/v5/user_account") && !req.url.includes("/analytics")) {
      return cannedResponse(200, { username: "pin_user", account_type: "BUSINESS" });
    }
    if (req.url.includes("/v5/boards")) {
      return cannedResponse(200, { items: [{ id: "board_9", name: "My Board" }] });
    }
    if (req.url.includes("/v5/oauth/token")) {
      return cannedResponse(200, {
        access_token: "pina_new",
        expires_in: 2592000,
        refresh_token: "pinr_new",
        refresh_token_expires_in: 5184000,
      });
    }
    if (req.url.includes("/v5/media") && req.method === "POST") {
      return cannedResponse(201, {
        media_id: "media_9",
        upload_url: "https://pinterest-media-upload.s3-accelerate.amazonaws.com/demo",
        upload_parameters: { key: "k9", AWSAccessKeyId: "ak9", policy: "p9", signature: "s9" },
      });
    }
    if (req.url.includes("pinterest-media-upload.s3-accelerate.amazonaws.com")) {
      return cannedResponse(204, "");
    }
    if (req.url.includes("/v5/media/")) {
      return cannedResponse(200, { media_id: "media_9", status: "succeeded" });
    }
    if (req.url.includes("/v5/pins/") && req.url.includes("/analytics")) {
      return cannedResponse(200, {
        all: { summary_metrics: { IMPRESSION: 45, SAVE: 6, PIN_CLICK: 4, OUTBOUND_CLICK: 2 } },
      });
    }
    if (req.url.includes("/v5/pins")) {
      return cannedResponse(201, { id: "pin_9", title: "Hello world" });
    }
    if (req.url === VIDEO.url) {
      return cannedResponse(200, "fake-video-bytes");
    }
    return cannedResponse(404, { error: { message: "not mocked" } });
  });
  const provider = new PinterestProvider({
    http: client,
    credentials: {
      accessToken: "pina_token",
      refreshToken: "pinr_token",
      clientId: "pin-client",
      clientSecret: "pin-secret",
    },
    sleep: async () => {},
  });
  return { provider, requests };
}

describe("PinterestProvider", () => {
  it("creates an image Pin via POST /v5/pins with board_id + image_url media_source", async () => {
    const { provider, requests } = live();
    const conn = await provider.connect();
    expect(conn.ok).toBe(true);
    expect(conn.accountId).toBe("pin_user");
    const res = await provider.publish(postInput("t1", { media: [IMAGE] }));
    expect(res.ok).toBe(true);
    expect(res.externalId).toBe("pin_9");
    const pin = requests.find((r) => r.url.includes("/v5/pins") && r.method === "POST");
    expect(pin).toBeDefined();
    const body = JSON.parse((pin?.body as string) ?? "{}") as Record<string, unknown>;
    expect(body.board_id).toBe("board_9");
    expect(body.title).toBe("Hello world");
    expect(body.description).toBe("Hello world");
    expect(body.media_source).toEqual({ source_type: "image_url", url: IMAGE.url });
  });

  it("uses the boardId option instead of the first board", async () => {
    const { client } = createRecordingClient((req) => {
      if (req.url.includes("/v5/user_account")) {
        return cannedResponse(200, { username: "pin_user" });
      }
      if (req.url.includes("/v5/pins")) {
        return cannedResponse(201, { id: "pin_9" });
      }
      return cannedResponse(404, { error: { message: "not mocked" } });
    });
    const provider = new PinterestProvider({
      http: client,
      boardId: "board_chosen",
      credentials: { accessToken: "pina_token" },
      sleep: async () => {},
    });
    await provider.connect();
    const res = await provider.publish(postInput("t2", { media: [IMAGE] }));
    expect(res.ok).toBe(true);
    expect(provider.board).toBe("board_chosen");
    expect(res.externalId).toBe("pin_9");
  });

  it("creates a carousel Pin (2–5 images) via multiple_image_urls", async () => {
    const { provider, requests } = live();
    await provider.connect();
    const media = [1, 2, 3].map((n) => ({ url: `https://example.invalid/pic${n}.jpg`, kind: "image" as const }));
    const res = await provider.publish(postInput("t3", { media }));
    expect(res.ok).toBe(true);
    const pin = requests.find((r) => r.url.includes("/v5/pins") && r.method === "POST");
    const body = JSON.parse((pin?.body as string) ?? "{}") as {
      media_source?: { source_type?: string; items?: { url: string }[] };
    };
    expect(body.media_source?.source_type).toBe("multiple_image_urls");
    expect(body.media_source?.items).toHaveLength(3);
  });

  it("rejects text-only posts (a Pin needs media)", async () => {
    const { provider } = live();
    await provider.connect();
    const res = await provider.publish(postInput("t4"));
    expect(res.ok).toBe(false);
    expect(res.error?.kind).toBe("validation");
  });

  it("rejects more than 5 images (carousel max)", async () => {
    const { provider } = live();
    await provider.connect();
    const media = [1, 2, 3, 4, 5, 6].map((n) => ({
      url: `https://example.invalid/pic${n}.jpg`,
      kind: "image" as const,
    }));
    const res = await provider.publish(postInput("t5", { media }));
    expect(res.ok).toBe(false);
    expect(res.error?.kind).toBe("validation");
  });

  it("uploads a video Pin: register -> S3 multipart upload -> poll -> create Pin", async () => {
    const { provider, requests } = live();
    await provider.connect();
    const res = await provider.publish(postInput("t6", { media: [VIDEO, IMAGE] }));
    expect(res.ok).toBe(true);
    expect(res.externalId).toBe("pin_9");
    const register = requests.find((r) => r.url.includes("/v5/media") && r.method === "POST");
    expect(register).toBeDefined();
    expect(JSON.parse((register?.body as string) ?? "{}")).toEqual({ media_type: "video" });
    const upload = requests.find((r) => r.url.includes("pinterest-media-upload.s3-accelerate.amazonaws.com"));
    expect(upload?.method).toBe("POST");
    expect(upload?.headers["Content-Type"]).toContain("multipart/form-data");
    const multipartText = new TextDecoder().decode(upload?.body as Uint8Array);
    expect(multipartText).toContain('name="key"');
    expect(multipartText).toContain('name="file"; filename="video.mp4"');
    expect(requests.some((r) => r.url.includes("/v5/media/media_9"))).toBe(true);
    const pin = requests.find((r) => r.url.includes("/v5/pins") && r.method === "POST");
    const body = JSON.parse((pin?.body as string) ?? "{}") as {
      media_source?: Record<string, unknown>;
    };
    expect(body.media_source).toEqual({
      source_type: "video_id",
      media_id: "media_9",
      cover_image_url: IMAGE.url,
    });
  });

  it("video Pin without a cover image uses a 1s keyframe cover", async () => {
    const { provider, requests } = live();
    await provider.connect();
    const res = await provider.publish(postInput("t7", { media: [VIDEO] }));
    expect(res.ok).toBe(true);
    const pin = requests.find((r) => r.url.includes("/v5/pins") && r.method === "POST");
    const body = JSON.parse((pin?.body as string) ?? "{}") as {
      media_source?: Record<string, unknown>;
    };
    expect(body.media_source).toEqual({
      source_type: "video_id",
      media_id: "media_9",
      cover_image_key_frame_time: 1000,
    });
  });

  it("reads Pin analytics: impressions + saves from summary_metrics", async () => {
    const { provider, requests } = live();
    await provider.connect();
    const metrics = await provider.getMetrics("pin_9");
    expect(metrics.reach).toBe(45);
    expect(metrics.impressions).toBe(45);
    expect(metrics.likes).toBe(6); // saves are Pinterest's engagement signal
    expect(requests.some((r) => r.url.includes("/v5/pins/pin_9/analytics"))).toBe(true);
    const analytics = requests.find((r) => r.url.includes("/analytics"));
    expect(analytics?.url).toContain("metric_types=IMPRESSION,SAVE,PIN_CLICK,OUTBOUND_CLICK");
  });

  it("refreshes the token with grant_type=refresh_token + Basic auth, rotating the refresh token", async () => {
    const { provider, requests } = live();
    const res = await provider.refreshToken();
    expect(res.ok).toBe(true);
    const tokenReq = requests.find((r) => r.url.includes("/v5/oauth/token"));
    expect(tokenReq?.method).toBe("POST");
    expect(tokenReq?.headers.Authorization).toBe(`Basic ${btoa("pin-client:pin-secret")}`);
    expect(tokenReq?.headers["Content-Type"]).toBe("application/x-www-form-urlencoded");
    expect(tokenReq?.body as string).toContain("grant_type=refresh_token");
    expect(tokenReq?.body as string).toContain("refresh_token=pinr_token");
  });

  it("beginOAuth returns the Pinterest authorize URL with all five scopes", async () => {
    const { provider } = live();
    const url = provider.beginOAuth("https://example.invalid/callback", "state_1");
    expect(url).toContain("https://www.pinterest.com/oauth/");
    expect(url).toContain("client_id=pin-client");
    expect(url).toContain("response_type=code");
    expect(decodeURIComponent(url ?? "")).toContain(
      "boards:read,boards:write,pins:read,pins:write,user_accounts:read",
    );
  });

  it("demo mode posts from fixtures with no credentials", async () => {
    const provider = new PinterestProvider({ sleep: async () => {} });
    expect(provider.demoMode).toBe(true);
    await provider.connect();
    const res = await provider.publish(postInput("d1", { media: [IMAGE] }));
    expect(res.ok).toBe(true);
    expect(res.externalId?.startsWith("demo_pinterest_")).toBe(true);
    const metrics = await provider.getMetrics(res.externalId ?? "demo_pinterest_pin_1");
    expect(metrics.impressions).toBe(45);
    expect(metrics.likes).toBe(6);
  });

  it("demo video Pin runs the whole media cycle from fixtures", async () => {
    const provider = new PinterestProvider({ sleep: async () => {} });
    await provider.connect();
    const res = await provider.publish(postInput("d2", { media: [VIDEO, IMAGE] }));
    expect(res.ok).toBe(true);
    expect(res.externalId?.startsWith("demo_pinterest_")).toBe(true);
  });
});

describe("Pinterest registry + access", () => {
  it("createRealRegistry registers Pinterest in demo mode by default", () => {
    const registry = createRealRegistry();
    expect(registry.ids).toContain("pinterest");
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
    const p = registry.get("pinterest") as unknown as { demoMode: boolean };
    expect(p.demoMode).toBe(true);
  });

  it("flags Pinterest as audit-gated (Trial pins are owner-only until Standard access)", () => {
    expect(PROVIDER_ACCESS.pinterest.requiresPaidOrAudit).toBe(true);
    expect(PROVIDER_ACCESS.pinterest.accessLevel).toBe("audit-required");
    expect(PROVIDER_ACCESS.pinterest.scopes).toContain("pins:write");
    expect(PROVIDER_ACCESS.pinterest.scopes).toContain("boards:write");
    expect(PROVIDER_ACCESS.pinterest.setupPortal).toContain("developers.pinterest.com");
  });
});
