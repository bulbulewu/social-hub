// Tumblr provider tests.
// Mocked HTTP only; no real Tumblr call is made. Each test asserts the
// exact endpoint + body the official API v2 docs describe
// (see docs/API_NOTES.md).
import { describe, expect, it } from "vitest";
import { cannedResponse, createRecordingClient } from "../http";
import { TumblrProvider, buildTumblrMultipartBody, tumblrMediaType } from "../tumblr";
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
    if (req.url.includes("/v2/user/info")) {
      return cannedResponse(200, {
        meta: { status: 200, msg: "OK" },
        response: {
          user: {
            name: "tumblr_user",
            blogs: [{ name: "my-blog", url: "https://my-blog.tumblr.com/", title: "My Blog" }],
          },
        },
      });
    }
    if (req.url.includes("/v2/oauth2/token")) {
      return cannedResponse(200, {
        access_token: "tumb_new",
        expires_in: 3600,
        token_type: "Bearer",
        scope: "basic write offline_access",
        refresh_token: "tumbr_new",
      });
    }
    if (req.url.includes("/notes")) {
      return cannedResponse(200, {
        meta: { status: 200, msg: "OK" },
        response: { notes: [], total_notes: 12, total_likes: 8, total_reblogs: 3 },
      });
    }
    if (req.url.includes("/v2/blog/") && req.url.includes("/posts") && req.method === "POST") {
      return cannedResponse(201, {
        meta: { status: 201, msg: "Created" },
        response: { id: "1234567891234567" },
      });
    }
    if (req.url === IMAGE.url || req.url === VIDEO.url) {
      return cannedResponse(200, "fake-media-bytes");
    }
    return cannedResponse(404, { error: { message: "not mocked" } });
  });
  const provider = new TumblrProvider({
    http: client,
    credentials: {
      accessToken: "tumb_token",
      refreshToken: "tumbr_token",
      clientId: "tumb-client",
      clientSecret: "tumb-secret",
    },
    sleep: async () => {},
  });
  return { provider, requests };
}

describe("TumblrProvider", () => {
  it("resolves the first blog via GET /v2/user/info at connect", async () => {
    const { provider } = live();
    const conn = await provider.connect();
    expect(conn.ok).toBe(true);
    expect(conn.accountId).toBe("my-blog");
    expect(conn.displayName).toBe("My Blog");
    expect(provider.blog).toBe("my-blog");
  });

  it("creates a text post via POST /v2/blog/{blog}/posts with an NPF text block", async () => {
    const { provider, requests } = live();
    await provider.connect();
    const res = await provider.publish(postInput("t1"));
    expect(res.ok).toBe(true);
    expect(res.externalId).toBe("1234567891234567");
    const create = requests.find((r) => r.url.includes("/posts") && r.method === "POST");
    expect(create?.url).toBe("https://api.tumblr.com/v2/blog/my-blog/posts");
    expect(create?.headers.Authorization).toBe("Bearer tumb_token");
    expect(create?.headers["User-Agent"]).toContain("SocialHub");
    const body = JSON.parse((create?.body as string) ?? "{}") as {
      content?: { type?: string; text?: string }[];
      state?: string;
    };
    expect(body.content).toEqual([{ type: "text", text: "Hello world" }]);
    expect(body.state).toBe("published");
  });

  it("uses the blogId option instead of the first blog", async () => {
    const { client } = createRecordingClient((req) => {
      if (req.url.includes("/v2/user/info")) {
        return cannedResponse(200, {
          meta: { status: 200, msg: "OK" },
          response: {
            user: {
              name: "tumblr_user",
              blogs: [{ name: "first-blog", url: "https://first-blog.tumblr.com/", title: "First Blog" }],
            },
          },
        });
      }
      if (req.url.includes("/v2/blog/chosen-blog/posts")) {
        return cannedResponse(201, {
          meta: { status: 201, msg: "Created" },
          response: { id: "1234567891234567" },
        });
      }
      return cannedResponse(404, { error: { message: "not mocked" } });
    });
    const provider = new TumblrProvider({
      http: client,
      blogId: "chosen-blog",
      credentials: { accessToken: "tumb_token" },
      sleep: async () => {},
    });
    await provider.connect();
    const res = await provider.publish(postInput("t2"));
    expect(res.ok).toBe(true);
    expect(provider.blog).toBe("chosen-blog");
  });

  it("uploads a photo post as multipart: json part + media part keyed by identifier", async () => {
    const { provider, requests } = live();
    await provider.connect();
    const res = await provider.publish(postInput("t3", { media: [IMAGE] }));
    expect(res.ok).toBe(true);
    const create = requests.find((r) => r.url.includes("/posts") && r.method === "POST");
    expect(create?.headers["Content-Type"]).toContain("multipart/form-data");
    const text = new TextDecoder().decode(create?.body as Uint8Array);
    expect(text).toContain('name="json"');
    expect(text).toContain('"type":"image"');
    expect(text).toContain('"identifier":"media-0"');
    expect(text).toContain('name="media-0"; filename="image-1.jpg"');
    expect(text).toContain("Content-Type: image/jpeg");
    expect(text).toContain("fake-media-bytes");
  });

  it("uploads a video post with a video NPF block + video/mp4 part", async () => {
    const { provider, requests } = live();
    await provider.connect();
    const res = await provider.publish(postInput("t4", { media: [VIDEO] }));
    expect(res.ok).toBe(true);
    const create = requests.find((r) => r.url.includes("/posts") && r.method === "POST");
    const text = new TextDecoder().decode(create?.body as Uint8Array);
    expect(text).toContain('"type":"video"');
    expect(text).toContain('"type":"video/mp4"');
    expect(text).toContain('name="media-0"; filename="video-1.mp4"');
  });

  it("schedules natively: a future scheduledAt becomes state=queue + publish_on", async () => {
    const { provider, requests } = live();
    await provider.connect();
    const res = await provider.publish(
      postInput("t5", { scheduledAt: "2999-06-01T09:00:00.000Z" }),
    );
    expect(res.ok).toBe(true);
    const create = requests.find((r) => r.url.includes("/posts") && r.method === "POST");
    const body = JSON.parse((create?.body as string) ?? "{}") as Record<string, unknown>;
    expect(body.state).toBe("queue");
    expect(body.publish_on).toBe("2999-06-01T09:00:00.000Z");
  });

  it("refreshes the token with grant_type=refresh_token, rotating the refresh token", async () => {
    const { provider, requests } = live();
    const res = await provider.refreshToken();
    expect(res.ok).toBe(true);
    const tokenReq = requests.find((r) => r.url.includes("/v2/oauth2/token"));
    expect(tokenReq?.method).toBe("POST");
    expect(tokenReq?.headers["Content-Type"]).toBe("application/x-www-form-urlencoded");
    expect(tokenReq?.body as string).toContain("grant_type=refresh_token");
    expect(tokenReq?.body as string).toContain("refresh_token=tumbr_token");
    expect(tokenReq?.body as string).toContain("client_id=tumb-client");
  });

  it("falls back to the documented 42-minute token lifetime when expires_in is missing", async () => {
    // The official docs' example token response carries expires_in 2520.
    const { client } = createRecordingClient((req) => {
      if (req.url.includes("/v2/oauth2/token")) {
        return cannedResponse(200, {
          access_token: "tumb_new",
          token_type: "Bearer",
          scope: "basic write offline_access",
          refresh_token: "tumbr_new",
        });
      }
      return cannedResponse(404, { error: { message: "not mocked" } });
    });
    const provider = new TumblrProvider({
      http: client,
      credentials: {
        accessToken: "tumb_token",
        refreshToken: "tumbr_token",
        clientId: "tumb-client",
        clientSecret: "tumb-secret",
      },
      sleep: async () => {},
    });
    const before = Date.now();
    const res = await provider.refreshToken();
    expect(res.ok).toBe(true);
    const expiresMs = new Date(res.expiresAt ?? 0).getTime() - before;
    expect(expiresMs).toBeGreaterThanOrEqual(2520 * 1000 - 1000);
    expect(expiresMs).toBeLessThanOrEqual(2520 * 1000 + 1000);
  });

  it("beginOAuth returns the Tumblr authorize URL with basic + write + offline_access", async () => {
    const { provider } = live();
    const url = provider.beginOAuth("https://example.invalid/callback", "state_1");
    expect(url).toContain("https://www.tumblr.com/oauth2/authorize");
    expect(url).toContain("client_id=tumb-client");
    expect(url).toContain("response_type=code");
    // URLSearchParams encodes the space-delimited scope with "+".
    expect(url).toContain("scope=basic+write+offline_access");
  });

  it("reads metrics from /notes (conversation mode): likes + reblogs, no views", async () => {
    const { provider, requests } = live();
    await provider.connect();
    const metrics = await provider.getMetrics("1234567891234567");
    expect(metrics.likes).toBe(8);
    expect(metrics.shares).toBe(3);
    expect(metrics.reach).toBe(0);
    expect(metrics.impressions).toBe(0);
    const notes = requests.find((r) => r.url.includes("/notes"));
    expect(notes?.url).toContain("/v2/blog/my-blog/notes?id=1234567891234567&mode=conversation");
  });

  it("surfaces Tumblr's errors-array message instead of a bare HTTP status", async () => {
    const { client } = createRecordingClient((req) => {
      if (req.url.includes("/v2/user/info")) {
        return cannedResponse(200, {
          meta: { status: 200, msg: "OK" },
          response: { user: { name: "tumblr_user", blogs: [{ name: "my-blog", title: "My Blog" }] } },
        });
      }
      if (req.url.includes("/posts")) {
        return cannedResponse(400, {
          meta: { status: 400, msg: "Bad Request" },
          errors: [{ title: "'content' must be an array", code: 8001 }],
        });
      }
      return cannedResponse(404, { error: { message: "not mocked" } });
    });
    const provider = new TumblrProvider({
      http: client,
      credentials: { accessToken: "tumb_token" },
      sleep: async () => {},
    });
    await provider.connect();
    const res = await provider.publish(postInput("t6"));
    expect(res.ok).toBe(false);
    expect(res.error?.message).toContain("'content' must be an array");
  });

  it("demo mode posts from fixtures with no credentials (text + photo + video)", async () => {
    const provider = new TumblrProvider({ sleep: async () => {} });
    expect(provider.demoMode).toBe(true);
    await provider.connect();
    const text = await provider.publish(postInput("d1"));
    expect(text.ok).toBe(true);
    expect(text.externalId).toBe("demo_tumblr_post_1");
    const photo = await provider.publish(postInput("d2", { media: [IMAGE] }));
    expect(photo.ok).toBe(true);
    const video = await provider.publish(postInput("d3", { media: [VIDEO] }));
    expect(video.ok).toBe(true);
    const metrics = await provider.getMetrics("demo_tumblr_post_1");
    expect(metrics.likes).toBe(8);
    expect(metrics.shares).toBe(3);
  });
});

describe("tumblrMediaType + buildTumblrMultipartBody", () => {
  it("guesses MIME types from URL extensions", () => {
    expect(tumblrMediaType("https://example.invalid/a.png", "image")).toBe("image/png");
    expect(tumblrMediaType("https://example.invalid/a.gif", "image")).toBe("image/gif");
    expect(tumblrMediaType("https://example.invalid/a.mov", "video")).toBe("video/quicktime");
    expect(tumblrMediaType("https://example.invalid/a.mp4", "video")).toBe("video/mp4");
    expect(tumblrMediaType("https://example.invalid/a", "image")).toBe("image/jpeg");
  });

  it("builds a multipart body with the json part first", () => {
    const bytes = buildTumblrMultipartBody(
      { content: [{ type: "text", text: "hi" }] },
      [{ identifier: "media-0", filename: "a.jpg", contentType: "image/jpeg", bytes: new Uint8Array([1, 2, 3]) }],
      "B",
    );
    const text = new TextDecoder().decode(bytes);
    expect(text).toContain('--B\r\nContent-Disposition: form-data; name="json"');
    expect(text).toContain('{"content":[{"type":"text","text":"hi"}]}');
    expect(text).toContain('name="media-0"; filename="a.jpg"');
    expect(text.endsWith("--B--\r\n")).toBe(true);
  });
});

describe("Tumblr registry + access", () => {
  it("createRealRegistry registers Tumblr in demo mode by default", () => {
    const registry = createRealRegistry();
    expect(registry.ids).toContain("tumblr");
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
    const p = registry.get("tumblr") as unknown as { demoMode: boolean };
    expect(p.demoMode).toBe(true);
  });

  it("flags Tumblr as free (own app, OAuth 2.0, no review)", () => {
    expect(PROVIDER_ACCESS.tumblr.requiresPaidOrAudit).toBe(false);
    expect(PROVIDER_ACCESS.tumblr.accessLevel).toBe("free");
    expect(PROVIDER_ACCESS.tumblr.scopes).toEqual(["basic", "write", "offline_access"]);
    expect(PROVIDER_ACCESS.tumblr.setupPortal).toContain("tumblr.com/oauth/apps");
  });
});
