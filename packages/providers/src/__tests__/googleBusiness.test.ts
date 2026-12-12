// Google Business Profile provider tests.
// Mocked HTTP only; no real Google call is made. Each test asserts the
// exact endpoint + body the official v4 docs describe
// (see docs/API_NOTES.md).
import { describe, expect, it } from "vitest";
import { cannedResponse, createRecordingClient } from "../http";
import { GoogleBusinessProvider } from "../googleBusiness";
import { PROVIDER_ACCESS } from "../access";
import { createRealRegistry } from "../registry";
import type { PostInput } from "../types";

function postInput(id: string, overrides: Partial<PostInput> = {}): PostInput {
  return { id, postId: `post_${id}`, accountId: "acc_1", body: "Hello world", ...overrides };
}

const IMAGE = { url: "https://example.invalid/pic.jpg", kind: "image" as const };
const VIDEO = { url: "https://example.invalid/clip.mp4", kind: "video" as const };
const LOCATION = "accounts/acc_9/locations/loc_9";

function live() {
  const { client, requests } = createRecordingClient((req) => {
    if (req.url.includes("mybusinessaccountmanagement.googleapis.com") && req.url.includes("/accounts")) {
      return cannedResponse(200, { accounts: [{ name: "accounts/acc_9" }] });
    }
    if (req.url.includes("mybusinessbusinessinformation.googleapis.com") && req.url.includes("/locations/loc_9?")) {
      return cannedResponse(200, { name: LOCATION, title: "Demo Business" });
    }
    if (req.url.includes("mybusinessbusinessinformation.googleapis.com") && req.url.includes("/locations?")) {
      return cannedResponse(200, { locations: [{ name: LOCATION, title: "Demo Business" }] });
    }
    if (req.url.includes("oauth2.googleapis.com/token")) {
      return cannedResponse(200, { access_token: "gbp_new", expires_in: 3600 });
    }
    if (req.url.includes("mybusiness.googleapis.com/v4/") && req.url.includes("/localPosts")) {
      return cannedResponse(200, {
        name: `${LOCATION}/localPosts/post_9`,
        state: "LIVE",
        searchUrl: "https://example.invalid/post_9",
      });
    }
    return cannedResponse(404, { error: { message: "not mocked" } });
  });
  const provider = new GoogleBusinessProvider({
    http: client,
    credentials: {
      accessToken: "gbp_token",
      refreshToken: "gbpr_token",
      clientId: "gbp-client",
      clientSecret: "gbp-secret",
    },
    sleep: async () => {},
  });
  return { provider, requests };
}

describe("GoogleBusinessProvider", () => {
  it("discovers the first account + location at connect, then creates a STANDARD local post", async () => {
    const { provider, requests } = live();
    const conn = await provider.connect();
    expect(conn.ok).toBe(true);
    expect(conn.accountId).toBe(LOCATION);
    expect(conn.displayName).toBe("Demo Business");
    const res = await provider.publish(postInput("t1"));
    expect(res.ok).toBe(true);
    expect(res.externalId).toBe(`${LOCATION}/localPosts/post_9`);
    const create = requests.find((r) => r.url.includes("/localPosts") && r.method === "POST");
    expect(create).toBeDefined();
    expect(create?.url).toBe(`https://mybusiness.googleapis.com/v4/${LOCATION}/localPosts`);
    const body = JSON.parse((create?.body as string) ?? "{}") as Record<string, unknown>;
    expect(body.topicType).toBe("STANDARD");
    expect(body.summary).toBe("Hello world");
    expect(body.languageCode).toBe("en-US");
    expect(body.media).toBeUndefined();
  });

  it("uses the locationName option instead of discovering accounts/locations", async () => {
    const { client, requests } = createRecordingClient((req) => {
      if (req.url.includes("/locations/loc_9?")) {
        return cannedResponse(200, { name: LOCATION, title: "Demo Business" });
      }
      if (req.url.includes("/localPosts")) {
        return cannedResponse(200, { name: `${LOCATION}/localPosts/post_9`, state: "LIVE" });
      }
      return cannedResponse(404, { error: { message: "not mocked" } });
    });
    const provider = new GoogleBusinessProvider({
      http: client,
      locationName: LOCATION,
      credentials: { accessToken: "gbp_token" },
      sleep: async () => {},
    });
    await provider.connect();
    const res = await provider.publish(postInput("t2"));
    expect(res.ok).toBe(true);
    expect(provider.location).toBe(LOCATION);
    expect(requests.some((r) => r.url.includes("mybusinessaccountmanagement"))).toBe(false);
  });

  it("sends attached images as PHOTO media with sourceUrl", async () => {
    const { provider, requests } = live();
    await provider.connect();
    const res = await provider.publish(postInput("t3", { media: [IMAGE] }));
    expect(res.ok).toBe(true);
    const create = requests.find((r) => r.url.includes("/localPosts") && r.method === "POST");
    const body = JSON.parse((create?.body as string) ?? "{}") as {
      media?: { mediaFormat?: string; sourceUrl?: string }[];
    };
    expect(body.media).toEqual([{ mediaFormat: "PHOTO", sourceUrl: IMAGE.url }]);
  });

  it("rejects video posts (local posts take photos only)", async () => {
    const { provider } = live();
    await provider.connect();
    const res = await provider.publish(postInput("t4", { media: [VIDEO] }));
    expect(res.ok).toBe(false);
    expect(res.error?.kind).toBe("validation");
  });

  it("sends a future scheduledAt as scheduledTime (native scheduling)", async () => {
    const { provider, requests } = live();
    await provider.connect();
    const res = await provider.publish(
      postInput("t5", { scheduledAt: "2999-06-01T09:00:00.000Z" }),
    );
    expect(res.ok).toBe(true);
    const create = requests.find((r) => r.url.includes("/localPosts") && r.method === "POST");
    const body = JSON.parse((create?.body as string) ?? "{}") as Record<string, unknown>;
    expect(body.scheduledTime).toBe("2999-06-01T09:00:00.000Z");
  });

  it("does not send scheduledTime for a past scheduledAt", async () => {
    const { provider, requests } = live();
    await provider.connect();
    const res = await provider.publish(
      postInput("t6", { scheduledAt: "2001-06-01T09:00:00.000Z" }),
    );
    expect(res.ok).toBe(true);
    const create = requests.find((r) => r.url.includes("/localPosts") && r.method === "POST");
    const body = JSON.parse((create?.body as string) ?? "{}") as Record<string, unknown>;
    expect(body.scheduledTime).toBeUndefined();
  });

  it("truncates the summary to 1,500 characters", async () => {
    const { provider, requests } = live();
    await provider.connect();
    const res = await provider.publish(postInput("t7", { body: "x".repeat(2000) }));
    expect(res.ok).toBe(true);
    const create = requests.find((r) => r.url.includes("/localPosts") && r.method === "POST");
    const body = JSON.parse((create?.body as string) ?? "{}") as Record<string, unknown>;
    expect((body.summary as string).length).toBe(1500);
  });

  it("refreshes the token with grant_type=refresh_token (form-encoded)", async () => {
    const { provider, requests } = live();
    const res = await provider.refreshToken();
    expect(res.ok).toBe(true);
    const tokenReq = requests.find((r) => r.url.includes("oauth2.googleapis.com/token"));
    expect(tokenReq?.method).toBe("POST");
    expect(tokenReq?.headers["Content-Type"]).toBe("application/x-www-form-urlencoded");
    expect(tokenReq?.body as string).toContain("grant_type=refresh_token");
    expect(tokenReq?.body as string).toContain("refresh_token=gbpr_token");
    expect(tokenReq?.body as string).toContain("client_id=gbp-client");
  });

  it("beginOAuth returns the Google authorize URL with the business.manage scope", async () => {
    const { provider } = live();
    const url = provider.beginOAuth("https://example.invalid/callback", "state_1");
    expect(url).toContain("https://accounts.google.com/o/oauth2/v2/auth");
    expect(url).toContain("client_id=gbp-client");
    expect(url).toContain("response_type=code");
    expect(url).toContain("access_type=offline");
    expect(decodeURIComponent(url ?? "")).toContain(
      "https://www.googleapis.com/auth/business.manage",
    );
  });

  it("getMetrics returns zeros — no per-post metrics endpoint exists", async () => {
    const { provider } = live();
    await provider.connect();
    const metrics = await provider.getMetrics("post_9");
    expect(metrics.reach).toBe(0);
    expect(metrics.impressions).toBe(0);
    expect(metrics.likes).toBe(0);
  });

  it("demo mode discovers + posts from fixtures with no credentials", async () => {
    const provider = new GoogleBusinessProvider({ sleep: async () => {} });
    expect(provider.demoMode).toBe(true);
    const conn = await provider.connect();
    expect(conn.ok).toBe(true);
    // Demo connect() returns the generic demo account (base behaviour —
    // fetchAccount is a live-only hook); discovery runs at publish time.
    expect(conn.displayName).toBe("Demo google_business account");
    const res = await provider.publish(postInput("d1", { media: [IMAGE] }));
    expect(res.ok).toBe(true);
    expect(res.externalId?.startsWith("accounts/demo_account_1/locations/")).toBe(true);
  });
});

describe("Google Business registry + access", () => {
  it("createRealRegistry registers Google Business in demo mode by default", () => {
    const registry = createRealRegistry();
    expect(registry.ids).toContain("google_business");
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
    const p = registry.get("google_business") as unknown as { demoMode: boolean };
    expect(p.demoMode).toBe(true);
  });

  it("flags Google Business as audit-gated (Google must approve the project's API access first)", () => {
    expect(PROVIDER_ACCESS.google_business.requiresPaidOrAudit).toBe(true);
    expect(PROVIDER_ACCESS.google_business.accessLevel).toBe("audit-required");
    expect(PROVIDER_ACCESS.google_business.scopes).toEqual([
      "https://www.googleapis.com/auth/business.manage",
    ]);
    expect(PROVIDER_ACCESS.google_business.setupPortal).toContain("console.cloud.google.com");
  });
});
