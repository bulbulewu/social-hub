// VK (VKontakte) provider tests.
// Mocked HTTP only; no real VK call is made. Each test asserts the
// exact endpoint + body the VK API docs describe (see docs/API_NOTES.md).
import { describe, expect, it } from "vitest";
import { cannedResponse, createRecordingClient } from "../http";
import { VkProvider, buildVkUploadBody } from "../vk";
import { PROVIDER_ACCESS } from "../access";
import { createRealRegistry } from "../registry";
import type { PostInput } from "../types";

function postInput(id: string, overrides: Partial<PostInput> = {}): PostInput {
  return { id, postId: `post_${id}`, accountId: "acc_1", body: "Hello VK", ...overrides };
}

const IMAGE = { url: "https://example.invalid/pic.jpg", kind: "image" as const };
const VIDEO = { url: "https://example.invalid/clip.mp4", kind: "video" as const };

function formBody(req: { body?: unknown }): URLSearchParams {
  return new URLSearchParams((req.body as string) ?? "");
}

function live() {
  const { client, requests } = createRecordingClient((req) => {
    if (req.url.includes("/method/users.get")) {
      return cannedResponse(200, {
        response: [{ id: 123456, first_name: "VK", last_name: "User" }],
      });
    }
    if (req.url.includes("/method/photos.getWallUploadServer")) {
      return cannedResponse(200, {
        response: { upload_url: "https://pu.vk.com/demo-upload", album_id: 1, group_id: 0 },
      });
    }
    if (req.url.includes("pu.vk.com/demo-upload")) {
      return cannedResponse(200, { server: 123, photo: "demo-photo-json", hash: "demo-hash" });
    }
    if (req.url.includes("/method/photos.saveWallPhoto")) {
      return cannedResponse(200, { response: [{ id: 456, owner_id: 123456 }] });
    }
    if (req.url.includes("/method/video.save")) {
      return cannedResponse(200, {
        response: {
          video_id: 789,
          owner_id: 123456,
          upload_url: "https://pu.vk.com/demo-video-upload",
          title: "demo",
        },
      });
    }
    if (req.url.includes("pu.vk.com/demo-video-upload")) {
      return cannedResponse(200, { size: 1234, video_id: 789 });
    }
    if (req.url.includes("/method/wall.post")) {
      return cannedResponse(200, { response: { post_id: 999 } });
    }
    if (req.url.includes("/method/wall.getById")) {
      return cannedResponse(200, {
        response: {
          count: 1,
          items: [
            {
              id: 999,
              owner_id: 123456,
              likes: { count: 12 },
              comments: { count: 3 },
              reposts: { count: 2 },
              views: { count: 150 },
            },
          ],
        },
      });
    }
    if (req.url === IMAGE.url || req.url === VIDEO.url) {
      return cannedResponse(200, "fake-media-bytes");
    }
    return cannedResponse(404, { error: { message: "not mocked" } });
  });
  const provider = new VkProvider({
    http: client,
    credentials: { accessToken: "vk_token", clientId: "vk-client", clientSecret: "vk-secret" },
    sleep: async () => {},
  });
  return { provider, requests };
}

describe("VkProvider", () => {
  it("resolves the user via users.get at connect", async () => {
    const { provider } = live();
    const conn = await provider.connect();
    expect(conn.ok).toBe(true);
    expect(conn.accountId).toBe("123456");
    expect(conn.displayName).toBe("VK User");
  });

  it("posts a text post via wall.post with message + guid + owner_id", async () => {
    const { provider, requests } = live();
    await provider.connect();
    const res = await provider.publish(postInput("t1"));
    expect(res.ok).toBe(true);
    expect(res.externalId).toBe("123456_999");
    const call = requests.find((r) => r.url.includes("/method/wall.post"));
    expect(call?.url).toBe("https://api.vk.com/method/wall.post");
    const form = formBody(call!);
    expect(form.get("message")).toBe("Hello VK");
    expect(form.get("guid")).toBe("t1");
    expect(form.get("owner_id")).toBe("123456");
    expect(form.get("v")).toBe("5.199");
    expect(form.get("access_token")).toBe("vk_token");
    expect(form.get("from_group")).toBeNull();
  });

  it("posts on behalf of a community: negative owner_id + from_group=1", async () => {
    const { client, requests } = createRecordingClient((req) => {
      if (req.url.includes("/method/users.get")) {
        return cannedResponse(200, {
          response: [{ id: 123456, first_name: "VK", last_name: "User" }],
        });
      }
      if (req.url.includes("/method/wall.post")) {
        return cannedResponse(200, { response: { post_id: 999 } });
      }
      return cannedResponse(404, { error: { message: "not mocked" } });
    });
    const provider = new VkProvider({
      http: client,
      ownerId: "-123456",
      credentials: { accessToken: "vk_token" },
      sleep: async () => {},
    });
    await provider.connect();
    const res = await provider.publish(postInput("t2"));
    expect(res.ok).toBe(true);
    expect(res.externalId).toBe("-123456_999");
    const call = requests.find((r) => r.url.includes("/method/wall.post"));
    const form = formBody(call!);
    expect(form.get("owner_id")).toBe("-123456");
    expect(form.get("from_group")).toBe("1");
  });

  it("uploads a photo via getWallUploadServer -> upload -> saveWallPhoto -> attachment", async () => {
    const { provider, requests } = live();
    await provider.connect();
    const res = await provider.publish(postInput("t3", { media: [IMAGE] }));
    expect(res.ok).toBe(true);
    const serverCall = requests.find((r) => r.url.includes("/method/photos.getWallUploadServer"));
    expect(serverCall).toBeDefined();
    const upload = requests.find((r) => r.url.includes("pu.vk.com/demo-upload"));
    expect(upload?.headers["Content-Type"]).toContain("multipart/form-data");
    const uploadText = new TextDecoder().decode(upload?.body as Uint8Array);
    expect(uploadText).toContain('name="photo"; filename="photo.jpg"');
    expect(uploadText).toContain("Content-Type: image/jpeg");
    const save = requests.find((r) => r.url.includes("/method/photos.saveWallPhoto"));
    const saveForm = formBody(save!);
    expect(saveForm.get("server")).toBe("123");
    expect(saveForm.get("photo")).toBe("demo-photo-json");
    expect(saveForm.get("hash")).toBe("demo-hash");
    const post = requests.find((r) => r.url.includes("/method/wall.post"));
    expect(formBody(post!).get("attachments")).toBe("photo123456_456");
  });

  it("uploads a video via video.save -> upload (video_file) -> attachment", async () => {
    const { provider, requests } = live();
    await provider.connect();
    const res = await provider.publish(postInput("t4", { media: [VIDEO] }));
    expect(res.ok).toBe(true);
    const save = requests.find((r) => r.url.includes("/method/video.save"));
    expect(save).toBeDefined();
    const upload = requests.find((r) => r.url.includes("pu.vk.com/demo-video-upload"));
    const uploadText = new TextDecoder().decode(upload?.body as Uint8Array);
    expect(uploadText).toContain('name="video_file"; filename="video.mp4"');
    expect(uploadText).toContain("Content-Type: video/mp4");
    const post = requests.find((r) => r.url.includes("/method/wall.post"));
    expect(formBody(post!).get("attachments")).toBe("video123456_789");
  });

  it("schedules natively: a future scheduledAt becomes publish_date (Unix seconds)", async () => {
    const { provider, requests } = live();
    await provider.connect();
    const res = await provider.publish(
      postInput("t5", { scheduledAt: "2999-06-01T09:00:00.000Z" }),
    );
    expect(res.ok).toBe(true);
    const call = requests.find((r) => r.url.includes("/method/wall.post"));
    expect(formBody(call!).get("publish_date")).toBe(
      String(Math.floor(new Date("2999-06-01T09:00:00.000Z").getTime() / 1000)),
    );
  });

  it("beginOAuth returns the oauth.vk.com authorize URL with wall/photos/video/groups/offline", async () => {
    const { provider } = live();
    const url = provider.beginOAuth("https://example.invalid/callback", "state_1");
    expect(url).toContain("https://oauth.vk.com/authorize");
    expect(url).toContain("client_id=vk-client");
    expect(url).toContain("response_type=code");
    expect(url).toContain("scope=wall%2Cphotos%2Cvideo%2Cgroups%2Coffline");
    expect(url).toContain("v=5.199");
  });

  it("reads metrics from wall.getById, including view counts", async () => {
    const { provider, requests } = live();
    await provider.connect();
    const metrics = await provider.getMetrics("123456_999");
    expect(metrics.likes).toBe(12);
    expect(metrics.comments).toBe(3);
    expect(metrics.shares).toBe(2);
    expect(metrics.reach).toBe(150);
    expect(metrics.impressions).toBe(150);
    const call = requests.find((r) => r.url.includes("/method/wall.getById"));
    expect(formBody(call!).get("posts")).toBe("123456_999");
  });

  it("surfaces VK's {error: {error_msg}} instead of a bare HTTP status", async () => {
    const { client } = createRecordingClient((req) => {
      if (req.url.includes("/method/users.get")) {
        return cannedResponse(200, {
          response: [{ id: 123456, first_name: "VK", last_name: "User" }],
        });
      }
      if (req.url.includes("/method/wall.post")) {
        return cannedResponse(200, {
          error: { error_code: 5, error_msg: "User authorization failed: no access_token passed." },
        });
      }
      return cannedResponse(404, { error: { message: "not mocked" } });
    });
    const provider = new VkProvider({
      http: client,
      credentials: { accessToken: "vk_token" },
      sleep: async () => {},
    });
    await provider.connect();
    const res = await provider.publish(postInput("t6"));
    expect(res.ok).toBe(false);
    expect(res.error?.message).toContain("User authorization failed");
  });

  it("demo mode posts from fixtures with no credentials (text + photo + video)", async () => {
    const provider = new VkProvider({ sleep: async () => {} });
    expect(provider.demoMode).toBe(true);
    await provider.connect();
    const text = await provider.publish(postInput("d1"));
    expect(text.ok).toBe(true);
    // Demo connect() never calls users.get, so the generic demo
    // account id is used as the owner in the external id.
    expect(text.externalId).toBe("demo_vk_account_999");
    const photo = await provider.publish(postInput("d2", { media: [IMAGE] }));
    expect(photo.ok).toBe(true);
    const video = await provider.publish(postInput("d3", { media: [VIDEO] }));
    expect(video.ok).toBe(true);
    const metrics = await provider.getMetrics("123456_999");
    expect(metrics.likes).toBe(12);
    expect(metrics.reach).toBe(150);
  });
});

describe("buildVkUploadBody", () => {
  it("builds a multipart body with one file part", () => {
    const bytes = buildVkUploadBody(
      { fieldName: "photo", filename: "p.jpg", contentType: "image/jpeg", bytes: new Uint8Array([1, 2, 3]) },
      "B",
    );
    const text = new TextDecoder().decode(bytes);
    expect(text).toContain('--B\r\nContent-Disposition: form-data; name="photo"; filename="p.jpg"');
    expect(text).toContain("Content-Type: image/jpeg");
    expect(text.endsWith("--B--\r\n")).toBe(true);
  });
});

describe("VK registry + access", () => {
  it("createRealRegistry registers VK in demo mode by default", () => {
    const registry = createRealRegistry();
    expect(registry.ids).toContain("vk");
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
    const p = registry.get("vk") as unknown as { demoMode: boolean };
    expect(p.demoMode).toBe(true);
  });

  it("flags VK as free (own app, OAuth 2.0, offline = non-expiring token)", () => {
    expect(PROVIDER_ACCESS.vk.requiresPaidOrAudit).toBe(false);
    expect(PROVIDER_ACCESS.vk.accessLevel).toBe("free");
    expect(PROVIDER_ACCESS.vk.scopes).toEqual(["wall", "photos", "video", "groups", "offline"]);
    expect(PROVIDER_ACCESS.vk.setupPortal).toContain("vk.com/editapp");
  });
});
