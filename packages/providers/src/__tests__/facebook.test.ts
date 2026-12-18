// FacebookProvider tests (Phase 3, Prompt 3.1 — AGENTS.md rule 7;
// Meta workstream A: server-token connect + exact error mapping).
// Mocked HTTP only: a recording client answers like the Graph API
// and the test asserts the exact endpoint, method and body.
// No real Meta API is called; no real token exists anywhere here.
import { describe, expect, it } from "vitest";
import { cannedResponse, createRecordingClient } from "../http";
import {
  FacebookProvider,
  GRAPH_HOST,
  GRAPH_VIDEO_HOST,
  PAGE_TOKEN_EXPIRED_MESSAGE,
} from "../facebook";
import type { PostInput } from "../types";

function postInput(id: string, overrides: Partial<PostInput> = {}): PostInput {
  return { id, postId: `post_${id}`, accountId: "acc_1", body: "Hello Facebook", ...overrides };
}

function liveProvider() {
  const { client, requests } = createRecordingClient((req) => {
    if (req.url.includes("/page_123?fields=id,name")) {
      return cannedResponse(200, { id: "page_123", name: "Test Page" });
    }
    if (req.url.includes("/me/accounts")) {
      return cannedResponse(200, {
        data: [{ id: "page_123", name: "Test Page", access_token: "page-token" }],
      });
    }
    if (req.url.includes("/oauth/access_token")) {
      return cannedResponse(200, { access_token: "long-lived", expires_in: 5184000 });
    }
    if (req.url.includes("/feed")) return cannedResponse(200, { id: "page_123_post_9" });
    if (req.url.includes("/photos")) return cannedResponse(200, { id: "photo_9", post_id: "page_123_post_9" });
    if (req.url.includes("/videos")) return cannedResponse(200, { id: "video_9" });
    return cannedResponse(404, { error: { message: "not mocked" } });
  });
  const provider = new FacebookProvider({
    http: client,
    credentials: { accessToken: "user-token", clientId: "app-id" },
    sleep: async () => {},
  });
  return { provider, requests };
}

describe("FacebookProvider", () => {
  it("connects via /me/accounts and resolves the Page id", async () => {
    const { provider } = liveProvider();
    const res = await provider.connect();
    expect(res.ok).toBe(true);
    expect(res.accountId).toBe("page_123");
    expect(res.displayName).toBe("Test Page");
  });

  it("publishes text to /{page-id}/feed", async () => {
    const { provider, requests } = liveProvider();
    await provider.connect();
    const res = await provider.publish(postInput("t1"));
    expect(res.ok).toBe(true);
    expect(res.externalId).toBe("page_123_post_9");
    const feed = requests.find((r) => r.url.includes("/feed"));
    expect(feed?.method).toBe("POST");
    expect(feed?.url).toBe(`${GRAPH_HOST}/page_123/feed`);
    expect(JSON.parse((feed?.body as string) ?? "{}").message).toBe("Hello Facebook");
  });

  it("schedules natively: published=false + scheduled_publish_time", async () => {
    const { provider, requests } = liveProvider();
    await provider.connect();
    const future = new Date(Date.now() + 3600_000).toISOString();
    const res = await provider.publish(postInput("t2", { scheduledAt: future }));
    expect(res.ok).toBe(true);
    const feed = requests.find((r) => r.url.includes("/feed"));
    const body = JSON.parse((feed?.body as string) ?? "{}") as Record<string, unknown>;
    expect(body.published).toBe(false);
    expect(body.scheduled_publish_time).toBe(Math.floor(new Date(future).getTime() / 1000));
  });

  it("publishes a single image to /{page-id}/photos", async () => {
    const { provider, requests } = liveProvider();
    await provider.connect();
    const res = await provider.publish(
      postInput("t3", { media: [{ url: "https://example.invalid/pic.jpg", kind: "image" }] }),
    );
    expect(res.ok).toBe(true);
    const photo = requests.find((r) => r.url.includes("/photos"));
    expect(photo?.url).toBe(`${GRAPH_HOST}/page_123/photos`);
    expect(JSON.parse((photo?.body as string) ?? "{}").url).toBe("https://example.invalid/pic.jpg");
  });

  it("publishes video to the graph-video host", async () => {
    const { provider, requests } = liveProvider();
    await provider.connect();
    const res = await provider.publish(
      postInput("t4", { media: [{ url: "https://example.invalid/clip.mp4", kind: "video" }] }),
    );
    expect(res.ok).toBe(true);
    expect(res.externalId).toBe("video_9");
    const video = requests.find((r) => r.url.includes("/videos"));
    expect(video?.url.startsWith(GRAPH_VIDEO_HOST)).toBe(true);
  });

  it("is idempotent: the same id publishes once (one HTTP call)", async () => {
    const { provider, requests } = liveProvider();
    await provider.connect();
    const first = await provider.publish(postInput("t5"));
    const second = await provider.publish(postInput("t5"));
    expect(first.externalId).toBe(second.externalId);
    expect(requests.filter((r) => r.url.includes("/feed")).length).toBe(1);
  });

  it("refreshes an expired token via the long-lived exchange", async () => {
    const { provider } = liveProvider();
    await provider.connect();
    const res = await provider.refreshToken();
    expect(res.ok).toBe(true);
    expect(provider.needsReconnect).toBe(false);
  });

  it("demo mode publishes from fixtures with no credentials", async () => {
    const provider = new FacebookProvider({ sleep: async () => {} });
    expect(provider.demoMode).toBe(true);
    await provider.connect();
    const res = await provider.publish(postInput("d1"));
    expect(res.ok).toBe(true);
    expect(res.externalId?.startsWith("demo_facebook_")).toBe(true);
  });

  it("refuses to publish before connect()", async () => {
    const provider = new FacebookProvider({ sleep: async () => {} });
    const res = await provider.publish(postInput("d2"));
    expect(res.ok).toBe(false);
    expect(res.error?.kind).toBe("auth");
  });

  it("maps a 403 to an auth error", async () => {
    const { client } = createRecordingClient(() =>
      cannedResponse(403, { error: { message: "permissions error" } }),
    );
    const provider = new FacebookProvider({
      http: client,
      credentials: { accessToken: "bad-token", accountId: "page_123" },
      sleep: async () => {},
    });
    // Bypass connect (it would hit the mocked 403 too) by connecting in
    // demo mode first is not possible here — instead publish directly:
    // publish() refuses while not connected, so assert connect() fails auth.
    const res = await provider.connect();
    expect(res.ok).toBe(false);
    expect(res.error?.kind).toBe("auth");
  });

  it("beginOAuth requests the Pages scopes", async () => {
    const provider = new FacebookProvider({
      credentials: { accessToken: "user-token", clientId: "app-id" },
      sleep: async () => {},
    });
    const url = provider.beginOAuth("https://example.invalid/auth/facebook/callback", "state_1");
    expect(url).not.toBeNull();
    const parsed = new URL(url as string);
    expect(parsed.host).toBe("www.facebook.com");
    expect(parsed.searchParams.get("scope")).toBe(
      "pages_show_list,pages_read_engagement,pages_manage_posts,pages_manage_engagement",
    );
    expect(parsed.searchParams.get("client_id")).toBe("app-id");
  });
});

describe("FacebookProvider server-token connect (Workstream A)", () => {
  it("verifies a Page token via GET /{page-id}?fields=id,name — never /me/accounts", async () => {
    const { client, requests } = createRecordingClient((req) => {
      if (req.url.includes("/page_123?fields=id,name")) {
        return cannedResponse(200, { id: "page_123", name: "Test Page" });
      }
      return cannedResponse(404, { error: { message: "not mocked" } });
    });
    const provider = new FacebookProvider({
      http: client,
      credentials: { accessToken: "page-token", accountId: "page_123" },
      sleep: async () => {},
    });
    const res = await provider.connect();
    expect(res.ok).toBe(true);
    expect(res.accountId).toBe("page_123");
    expect(res.displayName).toBe("Test Page");
    expect(requests.some((r) => r.url.includes("/me/accounts"))).toBe(false);
    expect(requests).toHaveLength(1);
  });

  it("maps an expired Page token (Graph code 190) to auth with the exact message", async () => {
    const { client } = createRecordingClient((req) => {
      if (req.url.includes("/page_123?fields=id,name")) {
        return cannedResponse(400, {
          error: {
            message: "Error validating access token: Session has expired on Monday, 01-Dec-26 00:00:00 PST.",
            type: "OAuthException",
            code: 190,
            error_subcode: 463,
          },
        });
      }
      return cannedResponse(404, { error: { message: "not mocked" } });
    });
    const provider = new FacebookProvider({
      http: client,
      credentials: { accessToken: "expired-token", accountId: "page_123" },
      sleep: async () => {},
    });
    const res = await provider.connect();
    expect(res.ok).toBe(false);
    expect(res.error?.kind).toBe("auth");
    expect(res.error?.message).toBe(PAGE_TOKEN_EXPIRED_MESSAGE);
  });

  it("maps HTTP 401 with code 190 to the same exact auth message", async () => {
    const { client } = createRecordingClient(() =>
      cannedResponse(401, {
        error: { message: "Error validating access token.", type: "OAuthException", code: 190 },
      }),
    );
    const provider = new FacebookProvider({
      http: client,
      credentials: { accessToken: "expired-token", accountId: "page_123" },
      sleep: async () => {},
    });
    const res = await provider.connect();
    expect(res.ok).toBe(false);
    expect(res.error?.kind).toBe("auth");
    expect(res.error?.message).toBe(PAGE_TOKEN_EXPIRED_MESSAGE);
  });

  it("maps HTTP 429 to rate_limited with retryAfterMs from Retry-After", async () => {
    const { client } = createRecordingClient(() =>
      cannedResponse(
        429,
        { error: { message: "Application request limit reached", type: "OAuthException", code: 4 } },
        { "retry-after": "120" },
      ),
    );
    const provider = new FacebookProvider({
      http: client,
      credentials: { accessToken: "page-token", accountId: "page_123" },
      sleep: async () => {},
    });
    const res = await provider.connect();
    expect(res.ok).toBe(false);
    expect(res.error?.kind).toBe("rate_limited");
    expect(res.error?.retryAfterMs).toBe(120_000);
  });

  it("maps Graph error code 4 on a non-429 status to rate_limited", async () => {
    const { client } = createRecordingClient(() =>
      cannedResponse(400, {
        error: { message: "Application request limit reached", type: "OAuthException", code: 4 },
      }),
    );
    const provider = new FacebookProvider({
      http: client,
      credentials: { accessToken: "page-token", accountId: "page_123" },
      sleep: async () => {},
    });
    const res = await provider.connect();
    expect(res.ok).toBe(false);
    expect(res.error?.kind).toBe("rate_limited");
    expect(res.error?.retryAfterMs).toBeUndefined();
  });

  it("publish result carries the post url https://www.facebook.com/{post-id}", async () => {
    const { provider } = liveProvider();
    await provider.connect();
    const feedRes = await provider.publish(postInput("u1"));
    expect(feedRes.ok).toBe(true);
    expect(feedRes.url).toBe("https://www.facebook.com/page_123_post_9");
    const photoRes = await provider.publish(
      postInput("u2", { media: [{ url: "https://example.invalid/pic.jpg", kind: "image" }] }),
    );
    expect(photoRes.ok).toBe(true);
    expect(photoRes.url).toBe("https://www.facebook.com/page_123_post_9");
  });
});

describe("FacebookProvider sendDirectMessage (Phase 8)", () => {
  function dmProvider() {
    const { client, requests } = createRecordingClient((req) => {
      if (req.url.includes("/page_123?fields=id,name")) {
        return cannedResponse(200, { id: "page_123", name: "Test Page" });
      }
      if (req.url.includes("/me/accounts")) {
        return cannedResponse(200, {
          data: [{ id: "page_123", name: "Test Page", access_token: "page-token" }],
        });
      }
      if (req.url.includes("/messages")) {
        return cannedResponse(200, { recipient_id: "psid_1", message_id: "mid_9" });
      }
      return cannedResponse(404, { error: { message: "not mocked" } });
    });
    const provider = new FacebookProvider({
      http: client,
      credentials: { accessToken: "user-token", clientId: "app-id" },
      sleep: async () => {},
    });
    return { provider, requests };
  }

  it("sends a DM to POST /{page-id}/messages with messaging_type RESPONSE", async () => {
    const { provider, requests } = dmProvider();
    await provider.connect();
    const res = await provider.sendDirectMessage({
      id: "dm_1",
      accountId: "page_123",
      recipientId: "psid_1",
      text: "Hi, here is your link",
    });
    expect(res.ok).toBe(true);
    expect(res.externalId).toBe("mid_9");
    const dm = requests.find((r) => r.url.includes("/messages"));
    expect(dm?.method).toBe("POST");
    expect(dm?.url).toBe(`${GRAPH_HOST}/page_123/messages`);
    const body = JSON.parse((dm?.body as string) ?? "{}") as Record<string, unknown>;
    expect(body).toEqual({
      recipient: { id: "psid_1" },
      messaging_type: "RESPONSE",
      message: { text: "Hi, here is your link" },
    });
  });

  it("is idempotent: the same dm id sends once (one HTTP call)", async () => {
    const { provider, requests } = dmProvider();
    await provider.connect();
    const dm = { id: "dm_1", accountId: "page_123", recipientId: "psid_1", text: "Hi" };
    const first = await provider.sendDirectMessage(dm);
    const second = await provider.sendDirectMessage(dm);
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    expect(second.externalId).toBe(first.externalId);
    expect(requests.filter((r) => r.url.includes("/messages")).length).toBe(1);
  });

  it("refuses to send a DM before connect()", async () => {
    const { provider } = dmProvider();
    const res = await provider.sendDirectMessage({
      id: "dm_1",
      accountId: "page_123",
      recipientId: "psid_1",
      text: "Hi",
    });
    expect(res.ok).toBe(false);
    expect(res.error?.kind).toBe("auth");
  });

  it("demo mode sends a DM from fixtures with no credentials", async () => {
    const provider = new FacebookProvider({ sleep: async () => {} });
    expect(provider.demoMode).toBe(true);
    await provider.connect();
    const res = await provider.sendDirectMessage({
      id: "dm_demo",
      accountId: "demo_page_1",
      recipientId: "demo_psid_1",
      text: "Hi (demo)",
    });
    expect(res.ok).toBe(true);
    expect(res.externalId?.startsWith("demo_facebook_")).toBe(true);
  });
});
