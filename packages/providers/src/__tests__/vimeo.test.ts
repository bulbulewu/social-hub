// Vimeo provider tests.
// Mocked HTTP only; no real Vimeo call is made. Each test asserts
// the exact endpoint + body the Vimeo API 3.4 describes (POST
// /me/videos -> tus PATCH -> HEAD verify; see docs/API_NOTES.md).
import { describe, expect, it } from "vitest";
import { cannedResponse, createRecordingClient } from "../http";
import { VimeoProvider } from "../vimeo";
import { PROVIDER_ACCESS } from "../access";
import { createRealRegistry } from "../registry";
import type { PostInput } from "../types";

function postInput(id: string, overrides: Partial<PostInput> = {}): PostInput {
  return { id, postId: `post_${id}`, accountId: "acc_1", body: "Demo video\nA test clip", ...overrides };
}

const IMAGE = { url: "https://example.invalid/pic.jpg", kind: "image" as const };
const VIDEO = { url: "https://example.invalid/clip.mp4", kind: "video" as const };
const TOKEN = "demo-vimeo-token";
const UPLOAD_LINK = "https://files.tus.vimeo.com/demo-upload";

function live(options: { shortUpload?: boolean } = {}) {
  let uploadSize = 0;
  const { client, requests } = createRecordingClient((req) => {
    if (req.url.includes("/me") && req.method === "GET" && !req.url.includes("/videos")) {
      return cannedResponse(200, {
        uri: "/users/123456789",
        name: "Demo User",
        link: "https://vimeo.com/demo_user",
      });
    }
    if (req.url.includes("/me/videos") && req.method === "POST") {
      const body = (req.jsonBody ?? {}) as { upload?: { size?: number } };
      uploadSize = Number(body.upload?.size ?? 0);
      return cannedResponse(200, {
        uri: "/videos/987654321",
        name: "Demo video",
        link: "https://vimeo.com/987654321",
        upload: { status: "in_progress", approach: "tus", upload_link: UPLOAD_LINK },
      });
    }
    if (req.url === UPLOAD_LINK && req.method === "PATCH") {
      return cannedResponse(204, "");
    }
    if (req.url === UPLOAD_LINK && req.method === "HEAD") {
      // Short upload when asked: the adapter must refuse a partial video.
      const offset = options.shortUpload ? Math.max(0, uploadSize - 1) : uploadSize;
      return cannedResponse(200, "", { "Upload-Offset": String(offset) });
    }
    if (req.url.includes("/videos/987654321") && req.method === "GET") {
      return cannedResponse(200, {
        uri: "/videos/987654321",
        name: "Demo video",
        stats: { plays: 120 },
        metadata: { connections: { likes: { total: 9 }, comments: { total: 2 } } },
      });
    }
    if (req.url.includes("example.invalid")) {
      // The adapter fetches the video bytes from the media URL first.
      return cannedResponse(200, "fake-video-bytes");
    }
    return cannedResponse(404, { error: "not mocked" });
  });
  const provider = new VimeoProvider({
    http: client,
    credentials: { accessToken: TOKEN, clientId: "demo-client-id" },
    sleep: async () => {},
  });
  return { provider, requests, client };
}

describe("VimeoProvider", () => {
  it("resolves the account via GET /me with the versioned Accept header", async () => {
    const { provider, requests } = live();
    const conn = await provider.connect();
    expect(conn.ok).toBe(true);
    expect(conn.accountId).toBe("123456789");
    expect(conn.displayName).toBe("Demo User");
    const me = requests.find((r) => r.url.includes("/me"));
    expect(me?.url).toBe("https://api.vimeo.com/me");
    expect(me?.headers.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(me?.headers.Accept).toBe("application/vnd.vimeo.*+json;version=3.4");
  });

  it("uploads a video: POST /me/videos (tus) -> PATCH upload_link -> HEAD verify", async () => {
    const { provider, requests } = live();
    await provider.connect();
    const res = await provider.publish(postInput("t1", { media: [VIDEO] }));
    expect(res.ok).toBe(true);
    expect(res.externalId).toBe("987654321");

    const create = requests.find((r) => r.url.includes("/me/videos") && r.method === "POST");
    expect(create?.url).toBe("https://api.vimeo.com/me/videos");
    const createBody = JSON.parse((create?.body as string) ?? "{}") as Record<string, unknown>;
    expect(createBody.upload).toEqual({ approach: "tus", size: "fake-video-bytes".length });
    expect(createBody.name).toBe("Demo video");
    expect(createBody.description).toBe("Demo video\nA test clip");
    expect(createBody.privacy).toEqual({ view: "anybody" });

    const patch = requests.find((r) => r.url === UPLOAD_LINK && r.method === "PATCH");
    expect(patch?.headers["Tus-Resumable"]).toBe("1.0.0");
    expect(patch?.headers["Upload-Offset"]).toBe("0");
    expect(patch?.headers["Content-Type"]).toBe("application/offset+octet-stream");
    expect(patch?.body).toBeInstanceOf(Uint8Array);

    const head = requests.find((r) => r.url === UPLOAD_LINK && r.method === "HEAD");
    expect(head?.headers["Tus-Resumable"]).toBe("1.0.0");
  });

  it("refuses a text-only post (Vimeo is video-only)", async () => {
    const { provider } = live();
    await provider.connect();
    const res = await provider.publish(postInput("t2"));
    expect(res.ok).toBe(false);
    expect(res.error?.kind).toBe("validation");
  });

  it("refuses an image-only post", async () => {
    const { provider } = live();
    await provider.connect();
    const res = await provider.publish(postInput("t3", { media: [IMAGE] }));
    expect(res.ok).toBe(false);
    expect(res.error?.kind).toBe("validation");
  });

  it("refuses two videos or a video with images", async () => {
    const { provider } = live();
    await provider.connect();
    const two = await provider.publish(
      postInput("t4", { media: [VIDEO, { url: "https://example.invalid/clip2.mp4", kind: "video" as const }] }),
    );
    expect(two.ok).toBe(false);
    expect(two.error?.kind).toBe("validation");
    const mixed = await provider.publish(postInput("t5", { media: [VIDEO, IMAGE] }));
    expect(mixed.ok).toBe(false);
    expect(mixed.error?.kind).toBe("validation");
  });

  it("refuses a partial upload when HEAD reports fewer bytes than sent", async () => {
    const { provider } = live({ shortUpload: true });
    await provider.connect();
    const res = await provider.publish(postInput("t6", { media: [VIDEO] }));
    expect(res.ok).toBe(false);
    expect(res.error?.message).toContain("upload incomplete");
  });

  it("reads metrics from GET /videos/:id (plays -> reach + impressions, likes, comments)", async () => {
    const { provider, requests } = live();
    await provider.connect();
    const metrics = await provider.getMetrics("987654321");
    expect(metrics.reach).toBe(120);
    expect(metrics.impressions).toBe(120);
    expect(metrics.likes).toBe(9);
    expect(metrics.comments).toBe(2);
    expect(metrics.shares).toBe(0);
    const get = requests.find((r) => r.url.includes("/videos/987654321"));
    expect(get?.method).toBe("GET");
  });

  it("builds the OAuth authorize URL with the publishing scopes", () => {
    const { provider } = live();
    const url = provider.beginOAuth("https://social-hub-murex-psi.vercel.app/auth/vimeo/callback", "ws_1");
    expect(url).toContain("https://api.vimeo.com/oauth/authorize");
    expect(url).toContain("response_type=code");
    expect(url).toContain("scope=public+private+upload+edit+stats");
  });

  it("demo mode uploads from fixtures with no credentials", async () => {
    const provider = new VimeoProvider({ sleep: async () => {} });
    expect(provider.demoMode).toBe(true);
    await provider.connect();
    const res = await provider.publish(postInput("d1", { media: [VIDEO] }));
    expect(res.ok).toBe(true);
    expect(res.externalId).toBe("demo_vimeo_video_1");
    const metrics = await provider.getMetrics("demo_vimeo_video_1");
    expect(metrics.reach).toBe(120);
    expect(metrics.likes).toBe(9);
  });
});

describe("Vimeo registry + access", () => {
  it("createRealRegistry registers Vimeo in demo mode by default", () => {
    const registry = createRealRegistry();
    expect(registry.ids).toContain("vimeo");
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
    const p = registry.get("vimeo") as unknown as { demoMode: boolean };
    expect(p.demoMode).toBe(true);
  });

  it("flags Vimeo as audit-required (upload access needs Vimeo's approval)", () => {
    expect(PROVIDER_ACCESS.vimeo.requiresPaidOrAudit).toBe(true);
    expect(PROVIDER_ACCESS.vimeo.accessLevel).toBe("audit-required");
    expect(PROVIDER_ACCESS.vimeo.scopes).toEqual(["public", "private", "upload", "edit", "stats"]);
    expect(PROVIDER_ACCESS.vimeo.gateNote).toContain("upload-access approval");
  });
});
