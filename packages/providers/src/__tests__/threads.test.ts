// Threads provider tests (Phase 3 follow-up: Threads adapter).
// Mocked HTTP only; no real Meta call is made. Each test asserts the
// exact endpoint + body the official Threads API (v1.0) describes
// (see docs/API_NOTES.md).
import { describe, expect, it } from "vitest";
import { cannedResponse, createRecordingClient } from "../http";
import { ThreadsProvider } from "../threads";
import { PROVIDER_ACCESS } from "../access";
import { createRealRegistry } from "../registry";
import type { PostInput } from "../types";

function postInput(id: string, overrides: Partial<PostInput> = {}): PostInput {
  return { id, postId: `post_${id}`, accountId: "acc_1", body: "Hello world", ...overrides };
}

const IMAGE = { url: "https://example.invalid/pic.jpg", kind: "image" as const };
const VIDEO = { url: "https://example.invalid/clip.mp4", kind: "video" as const };

function live() {
  let containerSeq = 0;
  const { client, requests } = createRecordingClient((req) => {
    if (req.url.includes("/v1.0/me?fields=")) {
      return cannedResponse(200, { id: "threads_user_9", username: "demo_user" });
    }
    if (req.url.includes("/refresh_access_token")) {
      return cannedResponse(200, { access_token: "th_refreshed", expires_in: 5184000 });
    }
    if (req.url.includes("/me/threads_publish")) {
      return cannedResponse(200, { id: "thread_post_9" });
    }
    if (req.url.includes("/me/threads") && req.method === "POST") {
      containerSeq += 1;
      return cannedResponse(200, { id: `container_${containerSeq}` });
    }
    if (req.url.includes("/insights")) {
      return cannedResponse(200, {
        data: [
          { name: "views", values: [{ value: 120 }] },
          { name: "likes", values: [{ value: 9 }] },
          { name: "replies", values: [{ value: 2 }] },
          { name: "reposts", values: [{ value: 1 }] },
          { name: "quotes", values: [{ value: 0 }] },
          { name: "shares", values: [{ value: 0 }] },
        ],
      });
    }
    if (req.url.includes("fields=status")) {
      return cannedResponse(200, { id: "container_1", status: "FINISHED" });
    }
    return cannedResponse(404, { error: { message: "not mocked" } });
  });
  const provider = new ThreadsProvider({
    http: client,
    credentials: { accessToken: "th-token", clientId: "th-client-id" },
    sleep: async () => {},
  });
  return { provider, requests };
}

describe("ThreadsProvider", () => {
  it("publishes a text post: container TEXT then threads_publish", async () => {
    const { provider, requests } = live();
    const conn = await provider.connect();
    expect(conn.ok).toBe(true);
    expect(conn.accountId).toBe("threads_user_9");
    const res = await provider.publish(postInput("t1"));
    expect(res.ok).toBe(true);
    expect(res.externalId).toBe("thread_post_9");
    const container = requests.find((r) => r.url.includes("/me/threads") && r.method === "POST");
    expect(JSON.parse((container?.body as string) ?? "{}")).toEqual({
      media_type: "TEXT",
      text: "Hello world",
    });
    // TEXT posts publish without a status poll.
    expect(requests.some((r) => r.url.includes("fields=status"))).toBe(false);
    const publish = requests.find((r) => r.url.includes("/me/threads_publish"));
    expect(JSON.parse((publish?.body as string) ?? "{}")).toEqual({ creation_id: "container_1" });
  });

  it("rejects posts over 500 characters", async () => {
    const { provider } = live();
    await provider.connect();
    const res = await provider.publish(postInput("t2", { body: "x".repeat(501) }));
    expect(res.ok).toBe(false);
    expect(res.error?.kind).toBe("validation");
  });

  it("publishes an image post: container IMAGE, poll status, then publish", async () => {
    const { provider, requests } = live();
    await provider.connect();
    const res = await provider.publish(postInput("t3", { media: [IMAGE] }));
    expect(res.ok).toBe(true);
    const container = requests.find((r) => r.url.includes("/me/threads") && r.method === "POST");
    expect(JSON.parse((container?.body as string) ?? "{}")).toEqual({
      media_type: "IMAGE",
      image_url: IMAGE.url,
      text: "Hello world",
    });
    const poll = requests.find((r) => r.url.includes("fields=status"));
    expect(poll?.url).toContain("/v1.0/container_1?fields=status");
    const publish = requests.find((r) => r.url.includes("/me/threads_publish"));
    expect(JSON.parse((publish?.body as string) ?? "{}")).toEqual({ creation_id: "container_1" });
  });

  it("publishes a video post with media_type VIDEO + video_url", async () => {
    const { provider, requests } = live();
    await provider.connect();
    const res = await provider.publish(postInput("t4", { media: [VIDEO] }));
    expect(res.ok).toBe(true);
    const container = requests.find((r) => r.url.includes("/me/threads") && r.method === "POST");
    expect(JSON.parse((container?.body as string) ?? "{}")).toEqual({
      media_type: "VIDEO",
      video_url: VIDEO.url,
      text: "Hello world",
    });
  });

  it("publishes a carousel: child containers then a CAROUSEL parent", async () => {
    const { provider, requests } = live();
    await provider.connect();
    const media = [1, 2, 3].map((n) => ({ url: `https://example.invalid/pic${n}.jpg`, kind: "image" as const }));
    const res = await provider.publish(postInput("t5", { media }));
    expect(res.ok).toBe(true);
    const containers = requests.filter(
      (r) => r.url.includes("/me/threads") && !r.url.includes("threads_publish") && r.method === "POST",
    );
    expect(containers).toHaveLength(4);
    const children = containers.slice(0, 3).map((r) => JSON.parse((r.body as string) ?? "{}"));
    for (const child of children) {
      expect(child.media_type).toBe("IMAGE");
      expect(child.is_carousel_item).toBe(true);
    }
    const parent = JSON.parse((containers[3].body as string) ?? "{}") as Record<string, unknown>;
    expect(parent.media_type).toBe("CAROUSEL");
    expect(parent.children).toEqual(["container_1", "container_2", "container_3"]);
    const publish = requests.find((r) => r.url.includes("/me/threads_publish"));
    expect(JSON.parse((publish?.body as string) ?? "{}")).toEqual({ creation_id: "container_4" });
  });

  it("rejects more than 10 carousel items", async () => {
    const { provider } = live();
    await provider.connect();
    const media = Array.from({ length: 11 }, (_, i) => ({
      url: `https://example.invalid/pic${i}.jpg`,
      kind: "image" as const,
    }));
    const res = await provider.publish(postInput("t6", { media }));
    expect(res.ok).toBe(false);
    expect(res.error?.kind).toBe("validation");
  });

  it("reads post insights: views/likes/replies/reposts", async () => {
    const { provider, requests } = live();
    await provider.connect();
    const metrics = await provider.getMetrics("thread_post_9");
    expect(metrics.reach).toBe(120);
    expect(metrics.impressions).toBe(120);
    expect(metrics.likes).toBe(9);
    expect(metrics.comments).toBe(2);
    expect(metrics.shares).toBe(1);
    const insights = requests.find((r) => r.url.includes("/insights"));
    expect(insights?.url).toContain("/v1.0/thread_post_9/insights");
    expect(insights?.url).toContain("metric=views,likes,replies,reposts,quotes,shares");
  });

  it("refreshes with grant_type=th_refresh_token and no app secret", async () => {
    const { provider, requests } = live();
    const res = await provider.refreshToken();
    expect(res.ok).toBe(true);
    const refresh = requests.find((r) => r.url.includes("/refresh_access_token"));
    expect(refresh?.method).toBe("GET");
    // Current Meta docs' examples use the .com token host.
    expect(refresh?.url).toContain("https://graph.threads.com/refresh_access_token");
    expect(refresh?.url).toContain("grant_type=th_refresh_token");
    expect(refresh?.url).toContain("access_token=th-token");
    expect(refresh?.headers.Authorization ?? "").not.toContain("Basic");
  });

  it("beginOAuth returns the threads.com authorize URL with all three scopes", async () => {
    const { provider } = live();
    const url = provider.beginOAuth("https://example.invalid/callback", "state_1");
    expect(url).toContain("https://threads.com/oauth/authorize");
    expect(url).not.toContain("threads.net");
    expect(url).toContain("client_id=th-client-id");
    expect(url).toContain("response_type=code");
    expect(decodeURIComponent(url ?? "")).toContain(
      "threads_basic,threads_content_publish,threads_manage_insights",
    );
  });

  it("demo mode posts from fixtures with no credentials", async () => {
    const provider = new ThreadsProvider({ sleep: async () => {} });
    expect(provider.demoMode).toBe(true);
    await provider.connect();
    const res = await provider.publish(postInput("d1", { media: [IMAGE] }));
    expect(res.ok).toBe(true);
    expect(res.externalId?.startsWith("demo_threads_")).toBe(true);
    const metrics = await provider.getMetrics(res.externalId ?? "demo_threads_post_1");
    expect(metrics.impressions).toBe(120);
    expect(metrics.likes).toBe(9);
  });
});

describe("Threads registry + access", () => {
  it("createRealRegistry registers Threads in demo mode by default", () => {
    const registry = createRealRegistry();
    expect(registry.ids).toContain("threads");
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
    const p = registry.get("threads") as unknown as { demoMode: boolean };
    expect(p.demoMode).toBe(true);
  });

  it("flags Threads as free (same Meta app family, App Review only for public users)", () => {
    expect(PROVIDER_ACCESS.threads.requiresPaidOrAudit).toBe(false);
    expect(PROVIDER_ACCESS.threads.accessLevel).toBe("free");
    expect(PROVIDER_ACCESS.threads.scopes).toContain("threads_basic");
    expect(PROVIDER_ACCESS.threads.scopes).toContain("threads_content_publish");
    expect(PROVIDER_ACCESS.threads.setupPortal).toContain("developers.facebook.com");
  });
});
