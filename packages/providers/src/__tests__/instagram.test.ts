// InstagramProvider tests (Phase 3, Prompt 3.1; Meta workstream A:
// server-token connect + exact error mapping; adapted 2026-12-12 to
// Unified Login — every call on graph.facebook.com, no account_type
// field, no Instagram Login OAuth).
// Mocked HTTP only: the container -> poll -> publish flow is asserted
// request by request. No real Meta API is called.
import { describe, expect, it, vi } from "vitest";
import { cannedResponse, createRecordingClient } from "../http";
import { InstagramProvider, INSTAGRAM_GRAPH_HOST } from "../instagram";
import { GRAPH_HOST, PAGE_TOKEN_EXPIRED_MESSAGE } from "../facebook";
import type { PostInput } from "../types";

function postInput(id: string, overrides: Partial<PostInput> = {}): PostInput {
  return { id, postId: `post_${id}`, accountId: "acc_1", body: "Hello Instagram", ...overrides };
}

function liveProvider() {
  const { client, requests } = createRecordingClient((req) => {
    if (req.url.includes("/media_publish")) {
      return cannedResponse(200, { id: "ig_media_9" });
    }
    if (req.url.includes("/media") && req.method === "POST") {
      return cannedResponse(200, { id: "container_9" });
    }
    if (req.url.includes("fields=status_code")) {
      return cannedResponse(200, { id: "container_9", status_code: "FINISHED" });
    }
    if (req.url.includes("fields=permalink")) {
      return cannedResponse(200, { id: "ig_media_9", permalink: "https://www.instagram.com/p/ig_media_9/" });
    }
    if (req.url.includes("/ig_123?fields=id,username")) {
      return cannedResponse(200, { id: "ig_123", username: "test_ig" });
    }
    return cannedResponse(404, { error: { message: "not mocked" } });
  });
  const provider = new InstagramProvider({
    http: client,
    credentials: { accessToken: "user-token", accountId: "ig_123", clientId: "app-id" },
    sleep: async () => {},
  });
  return { provider, requests };
}

describe("InstagramProvider", () => {
  it("publishes a Reel: container -> poll FINISHED -> media_publish", async () => {
    const { provider, requests } = liveProvider();
    await provider.connect();
    const res = await provider.publish(
      postInput("t1", { media: [{ url: "https://example.invalid/reel.mp4", kind: "video" }] }),
    );
    expect(res.ok).toBe(true);
    expect(res.externalId).toBe("ig_media_9");
    // Unified Login: every call on graph.facebook.com, never
    // graph.instagram.com.
    expect(INSTAGRAM_GRAPH_HOST).toBe(GRAPH_HOST);
    expect(requests.every((r) => r.url.startsWith("https://graph.facebook.com/"))).toBe(true);
    expect(requests.some((r) => r.url.includes("graph.instagram.com"))).toBe(false);
    const container = requests.find((r) => r.url === `${INSTAGRAM_GRAPH_HOST}/ig_123/media`);
    expect(container?.method).toBe("POST");
    const containerBody = JSON.parse((container?.body as string) ?? "{}") as Record<string, unknown>;
    expect(containerBody.media_type).toBe("REELS");
    expect(containerBody.video_url).toBe("https://example.invalid/reel.mp4");
    const poll = requests.find((r) => r.url.includes("fields=status_code"));
    expect(poll).toBeDefined();
    expect(poll?.url.startsWith(INSTAGRAM_GRAPH_HOST)).toBe(true);
    const publish = requests.find((r) => r.url.includes("/media_publish"));
    expect(JSON.parse((publish?.body as string) ?? "{}").creation_id).toBe("container_9");
  });

  it("publishes a single image container", async () => {
    const { provider, requests } = liveProvider();
    await provider.connect();
    const res = await provider.publish(
      postInput("t2", { media: [{ url: "https://example.invalid/pic.jpg", kind: "image" }] }),
    );
    expect(res.ok).toBe(true);
    const container = requests.find((r) => r.url === `${INSTAGRAM_GRAPH_HOST}/ig_123/media`);
    const body = JSON.parse((container?.body as string) ?? "{}") as Record<string, unknown>;
    expect(body.image_url).toBe("https://example.invalid/pic.jpg");
    expect(body.media_type).toBeUndefined();
  });

  it("publishes a carousel: child containers then a CAROUSEL parent", async () => {
    const { provider, requests } = liveProvider();
    await provider.connect();
    const res = await provider.publish(
      postInput("t3", {
        media: [
          { url: "https://example.invalid/a.jpg", kind: "image" },
          { url: "https://example.invalid/b.jpg", kind: "image" },
        ],
      }),
    );
    expect(res.ok).toBe(true);
    const containers = requests.filter((r) => r.url === `${INSTAGRAM_GRAPH_HOST}/ig_123/media`);
    expect(containers.length).toBe(3);
    const parent = JSON.parse((containers[2]?.body as string) ?? "{}") as Record<string, unknown>;
    expect(parent.media_type).toBe("CAROUSEL");
    expect(parent.children).toEqual(["container_9", "container_9"]);
  });

  it("rejects text-only posts (Instagram needs media)", async () => {
    const { provider } = liveProvider();
    await provider.connect();
    const res = await provider.publish(postInput("t4"));
    expect(res.ok).toBe(false);
    expect(res.error?.kind).toBe("validation");
  });

  it("fails when the container never finishes (ERROR status)", async () => {
    const { client } = createRecordingClient((req) => {
      if (req.url.includes("/media_publish")) return cannedResponse(200, { id: "x" });
      if (req.url.includes("/media")) return cannedResponse(200, { id: "c1" });
      if (req.url.includes("fields=status_code")) return cannedResponse(200, { status_code: "ERROR" });
      if (req.url.includes("/ig_123?fields=id,username")) {
        return cannedResponse(200, { id: "ig_123", username: "test_ig" });
      }
      return cannedResponse(404, { error: { message: "not mocked" } });
    });
    const provider = new InstagramProvider({
      http: client,
      credentials: { accessToken: "tok", accountId: "ig_123" },
      sleep: async () => {},
    });
    await provider.connect();
    const res = await provider.publish(
      postInput("t5", { media: [{ url: "https://example.invalid/reel.mp4", kind: "video" }] }),
    );
    expect(res.ok).toBe(false);
    expect(res.error?.message).toContain("ERROR");
  });

  it("demo mode publishes a Reel from fixtures with no credentials", async () => {
    const provider = new InstagramProvider({ sleep: async () => {} });
    expect(provider.demoMode).toBe(true);
    await provider.connect();
    const res = await provider.publish(
      postInput("d1", { media: [{ url: "https://example.invalid/reel.mp4", kind: "video" }] }),
    );
    expect(res.ok).toBe(true);
    expect(res.externalId?.startsWith("demo_instagram_")).toBe(true);
    expect(res.url).toBe("https://www.instagram.com/p/demo_instagram_media_1/");
  });

  it("beginOAuth returns null (no Instagram Login authorize flow anymore)", async () => {
    const provider = new InstagramProvider({
      credentials: { accessToken: "user-token", accountId: "ig_123", clientId: "app-id" },
      sleep: async () => {},
    });
    expect(
      provider.beginOAuth("https://example.invalid/auth/instagram/callback", "state_1"),
    ).toBeNull();
  });

  it("publish result carries the media permalink as url", async () => {
    const { provider } = liveProvider();
    await provider.connect();
    const res = await provider.publish(
      postInput("u1", { media: [{ url: "https://example.invalid/reel.mp4", kind: "video" }] }),
    );
    expect(res.ok).toBe(true);
    expect(res.externalId).toBe("ig_media_9");
    expect(res.url).toBe("https://www.instagram.com/p/ig_media_9/");
  });

  it("publish still succeeds when the permalink lookup fails (no url)", async () => {
    const { client } = createRecordingClient((req) => {
      if (req.url.includes("/media_publish")) return cannedResponse(200, { id: "ig_media_9" });
      if (req.url.includes("/media") && req.method === "POST") {
        return cannedResponse(200, { id: "container_9" });
      }
      if (req.url.includes("fields=status_code")) {
        return cannedResponse(200, { id: "container_9", status_code: "FINISHED" });
      }
      if (req.url.includes("fields=permalink")) {
        return cannedResponse(404, { error: { message: "not found", code: 100 } });
      }
      if (req.url.includes("/ig_123?fields=id,username")) {
        return cannedResponse(200, { id: "ig_123", username: "test_ig" });
      }
      return cannedResponse(404, { error: { message: "not mocked" } });
    });
    const provider = new InstagramProvider({
      http: client,
      credentials: { accessToken: "tok", accountId: "ig_123", clientId: "app-id" },
      sleep: async () => {},
    });
    await provider.connect();
    const res = await provider.publish(
      postInput("u2", { media: [{ url: "https://example.invalid/reel.mp4", kind: "video" }] }),
    );
    expect(res.ok).toBe(true);
    expect(res.externalId).toBe("ig_media_9");
    expect(res.url).toBeUndefined();
  });
});

describe("InstagramProvider server-token connect (Workstream A)", () => {
  function serverTokenProvider(overrides: {
    pageId?: string;
    pageAccessToken?: string;
    linkedIgId?: string | null;
    /**
     * Page-link check scenarios (Graph field filtering, verified
     * live 2026-12-12): "ig" = Page-token read omits the linkage
     * fields, IG-token read returns the match; "connected" = match
     * under connected_instagram_account only; "none" = neither
     * token's read shows a match.
     */
    linkMatch?: "ig" | "connected" | "none";
    /** HTTP status for the Page-token link read (erroring attempt). */
    linkPageStatus?: number;
    /** HTTP status for the IG-token link read (erroring attempt). */
    linkIgStatus?: number;
  } = {}) {
    const { client, requests } = createRecordingClient((req) => {
      if (req.url.includes("/ig_123?fields=id,username")) {
        // graph.facebook.com IG User node: no account_type field.
        return cannedResponse(200, { id: "ig_123", username: "test_ig" });
      }
      if (req.url.includes("/page_1?fields=instagram_business_account")) {
        const isPageToken = req.headers.Authorization === "Bearer page-token";
        const errStatus = isPageToken
          ? overrides.linkPageStatus
          : overrides.linkIgStatus;
        if (errStatus) {
          return cannedResponse(errStatus, {
            error: { message: "permission denied", code: 10 },
          });
        }
        if (overrides.linkMatch === "none") {
          return cannedResponse(200, {
            instagram_business_account: { id: "ig_999" },
          });
        }
        if (overrides.linkMatch === "connected") {
          return isPageToken
            ? cannedResponse(200, { connected_instagram_account: { id: "ig_123" } })
            : cannedResponse(200, {});
        }
        if (overrides.linkMatch === "ig") {
          // Field filtering: Page token (no instagram_basic) sees
          // neither linkage field; IG token sees the match.
          return isPageToken
            ? cannedResponse(200, { id: "page_1" })
            : cannedResponse(200, { instagram_business_account: { id: "ig_123" } });
        }
        const linked = overrides.linkedIgId;
        return linked === null
          ? cannedResponse(200, {})
          : cannedResponse(200, { instagram_business_account: { id: linked ?? "ig_123" } });
      }
      return cannedResponse(404, { error: { message: "not mocked" } });
    });
    const provider = new InstagramProvider({
      http: client,
      credentials: {
        accessToken: "ig-token",
        accountId: "ig_123",
        ...(overrides.pageId ? { pageId: overrides.pageId } : {}),
        ...(overrides.pageAccessToken
          ? { pageAccessToken: overrides.pageAccessToken }
          : {}),
      },
      sleep: async () => {},
    });
    return { provider, requests };
  }

  it("verifies the account via GET /{ig-user-id}?fields=id,username on graph.facebook.com", async () => {
    const { provider, requests } = serverTokenProvider();
    const res = await provider.connect();
    expect(res.ok).toBe(true);
    expect(res.accountId).toBe("ig_123");
    expect(res.displayName).toBe("test_ig");
    expect(requests.some((r) => r.url.includes("/me/accounts"))).toBe(false);
    expect(requests.some((r) => r.url.includes("account_type"))).toBe(false);
    expect(requests.every((r) => r.url.startsWith("https://graph.facebook.com/"))).toBe(true);
    expect(requests.some((r) => r.url.includes("graph.instagram.com"))).toBe(false);
  });

  it("fails clearly when no IG user id is configured (no /me discovery)", async () => {
    const { client, requests } = createRecordingClient(() =>
      cannedResponse(404, { error: { message: "not mocked" } }),
    );
    const provider = new InstagramProvider({
      http: client,
      credentials: { accessToken: "ig-token" },
      sleep: async () => {},
    });
    const res = await provider.connect();
    expect(res.ok).toBe(false);
    expect(res.error?.message).toContain("META_IG_USER_ID");
    expect(requests).toEqual([]);
  });

  it("verifies the Page link when pageId is supplied (linked page passes)", async () => {
    const { provider, requests } = serverTokenProvider({
      pageId: "page_1",
      pageAccessToken: "page-token",
      linkedIgId: "ig_123",
    });
    const res = await provider.connect();
    expect(res.ok).toBe(true);
    const pageCheck = requests.find((r) => r.url.includes("/page_1?fields=instagram_business_account"));
    expect(pageCheck?.url.startsWith(GRAPH_HOST)).toBe(true);
    // The Page-node read uses the Page token, not the IG token
    // (the system-user token has no pages_* permission).
    expect(pageCheck?.headers.Authorization).toBe("Bearer page-token");
    const igCheck = requests.find((r) => r.url.includes("/ig_123?fields=id,username"));
    expect(igCheck?.headers.Authorization).toBe("Bearer ig-token");
  });

  it("rejects when the Page links a different IG account", async () => {
    const { provider } = serverTokenProvider({ pageId: "page_1", linkedIgId: "ig_999" });
    const res = await provider.connect();
    expect(res.ok).toBe(false);
    expect(res.error?.message).toContain("not linked to this Facebook Page");
  });

  it("rejects when the Page has no IG account linked at all", async () => {
    const { provider } = serverTokenProvider({ pageId: "page_1", linkedIgId: null });
    const res = await provider.connect();
    expect(res.ok).toBe(false);
    expect(res.error?.message).toContain("not linked to this Facebook Page");
  });

  // Page-link fallback (2026-12-12): Graph omits the linkage
  // fields for the Page token (no instagram_basic), so the check
  // retries with the IG token and accepts either linkage field.
  it("link proven by IG token when Page-token read omits the fields", async () => {
    const { provider, requests } = serverTokenProvider({
      pageId: "page_1",
      pageAccessToken: "page-token",
      linkMatch: "ig",
    });
    const res = await provider.connect();
    expect(res.ok).toBe(true);
    const linkReads = requests.filter((r) =>
      r.url.includes("/page_1?fields=instagram_business_account"),
    );
    expect(linkReads.map((r) => r.headers.Authorization)).toEqual([
      "Bearer page-token",
      "Bearer ig-token",
    ]);
    expect(
      linkReads.every((r) => r.url.includes("connected_instagram_account")),
    ).toBe(true);
  });

  it("link proven via connected_instagram_account field", async () => {
    const { provider } = serverTokenProvider({
      pageId: "page_1",
      pageAccessToken: "page-token",
      linkMatch: "connected",
    });
    const res = await provider.connect();
    expect(res.ok).toBe(true);
  });

  it("rejects when neither token's read shows a match", async () => {
    const { provider, requests } = serverTokenProvider({
      pageId: "page_1",
      pageAccessToken: "page-token",
      linkMatch: "none",
    });
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const res = await provider.connect();
      expect(res.ok).toBe(false);
      expect(res.error?.message).toContain("not linked to this Facebook Page");
      const linkReads = requests.filter((r) =>
        r.url.includes("/page_1?fields=instagram_business_account"),
      );
      expect(linkReads.map((r) => r.headers.Authorization)).toEqual([
        "Bearer page-token",
        "Bearer ig-token",
      ]);
      // Diagnosis log carries observed ids.
      expect(errorSpy.mock.calls.flat().join(" ")).toContain("ig_999");
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("link proven by IG token when Page-token read errors (403)", async () => {
    const { provider } = serverTokenProvider({
      pageId: "page_1",
      pageAccessToken: "page-token",
      linkMatch: "ig",
      linkPageStatus: 403,
    });
    const res = await provider.connect();
    expect(res.ok).toBe(true);
  });

  it("maps an expired token (Graph code 190) to auth with the exact message", async () => {
    const { client } = createRecordingClient((req) => {
      if (req.url.includes("/ig_123?fields=id,username")) {
        return cannedResponse(400, {
          error: {
            message: "Error validating access token: Session has expired.",
            type: "OAuthException",
            code: 190,
          },
        });
      }
      return cannedResponse(404, { error: { message: "not mocked" } });
    });
    const provider = new InstagramProvider({
      http: client,
      credentials: { accessToken: "expired-token", accountId: "ig_123" },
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
        { "retry-after": "60" },
      ),
    );
    const provider = new InstagramProvider({
      http: client,
      credentials: { accessToken: "ig-token", accountId: "ig_123" },
      sleep: async () => {},
    });
    const res = await provider.connect();
    expect(res.ok).toBe(false);
    expect(res.error?.kind).toBe("rate_limited");
    expect(res.error?.retryAfterMs).toBe(60_000);
  });

  it("maps Graph error code 4 on a non-429 status to rate_limited", async () => {
    const { client } = createRecordingClient(() =>
      cannedResponse(400, {
        error: { message: "Application request limit reached", type: "OAuthException", code: 4 },
      }),
    );
    const provider = new InstagramProvider({
      http: client,
      credentials: { accessToken: "ig-token", accountId: "ig_123" },
      sleep: async () => {},
    });
    const res = await provider.connect();
    expect(res.ok).toBe(false);
    expect(res.error?.kind).toBe("rate_limited");
  });
});

describe("InstagramProvider sendDirectMessage (Phase 8)", () => {
  it("sends a DM to POST /{ig-user-id}/messages", async () => {
    const { client, requests } = createRecordingClient((req) => {
      if (req.url.includes("/ig_123?fields=id,username")) {
        return cannedResponse(200, { id: "ig_123", username: "test_ig" });
      }
      if (req.url.includes("/messages")) {
        return cannedResponse(200, { recipient_id: "psid_1", message_id: "mid_ig_9" });
      }
      return cannedResponse(404, { error: { message: "not mocked" } });
    });
    const provider = new InstagramProvider({
      http: client,
      credentials: { accessToken: "user-token", accountId: "ig_123", clientId: "app-id" },
      sleep: async () => {},
    });
    await provider.connect();
    const res = await provider.sendDirectMessage({
      id: "dm_ig_1",
      accountId: "ig_123",
      recipientId: "psid_1",
      text: "Hi from IG",
    });
    expect(res.ok).toBe(true);
    expect(res.externalId).toBe("mid_ig_9");
    const dm = requests.find((r) => r.url.includes("/messages"));
    expect(dm?.url).toBe(`${GRAPH_HOST}/ig_123/messages`);
    const body = JSON.parse((dm?.body as string) ?? "{}") as Record<string, unknown>;
    expect(body.messaging_type).toBe("RESPONSE");
  });
});
