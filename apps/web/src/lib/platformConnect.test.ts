// Tests for the Phase 10 web-side connect helpers
// (apps/web/src/lib/platformConnect.ts). All Worker calls are mocked
// fetch — no real credential or live platform is ever used here.
// The Worker endpoints (/oauth/<platform>/callback + /verify) are
// covered only as a contract: request shape + response parsing.
// Live verification needs a real client id / credential per platform.
import { describe, expect, it, vi, afterEach } from "vitest";
import {
  OAUTH_PLATFORMS,
  exchangePlatformCode,
  generatePkcePair,
  platformAuthorizeUrl,
  platformAuthorizeUrlAsync,
  platformCallbackPath,
  platformCallbackUrl,
  platformClientId,
  takeTikTokCodeVerifier,
  takeXCodeVerifier,
  tiktokPkceVerifierKey,
  verifyPlatformCredentials,
  xPkceVerifierKey,
  type OAuthPlatformId,
} from "./platformConnect";
import { SCHEDULER_WORKER_URL } from "./youtubeConnect";

const FAKE_ENV: Record<string, string> = {
  VITE_TUMBLR_CLIENT_ID: "tumblr-test-id",
  VITE_PINTEREST_CLIENT_ID: "pinterest-test-id",
  VITE_VK_CLIENT_ID: "vk-test-id",
  VITE_VIMEO_CLIENT_ID: "vimeo-test-id",
  VITE_GOOGLE_BUSINESS_CLIENT_ID: "gbp-test-id",
  VITE_THREADS_CLIENT_ID: "threads-test-id",
  VITE_X_CLIENT_ID: "x-test-id",
  VITE_TIKTOK_CLIENT_KEY: "tiktok-test-id",
  // Blogger reuses the shared Google OAuth client (the YouTube one).
  VITE_YOUTUBE_CLIENT_ID: "youtube-test-id",
  VITE_LINKEDIN_CLIENT_ID: "linkedin-test-id",
};

const AUTHORIZE_HOSTS: Record<OAuthPlatformId, string> = {
  tumblr: "https://www.tumblr.com/oauth2/authorize",
  pinterest: "https://www.pinterest.com/oauth/",
  vk: "https://oauth.vk.com/authorize",
  vimeo: "https://api.vimeo.com/oauth/authorize",
  google_business: "https://accounts.google.com/o/oauth2/v2/auth",
  threads: "https://threads.com/oauth/authorize",
  x: "https://x.com/i/oauth2/authorize",
  tiktok: "https://www.tiktok.com/v2/auth/authorize/",
  blogger: "https://accounts.google.com/o/oauth2/v2/auth",
  linkedin: "https://www.linkedin.com/oauth/v2/authorization",
};

/** sessionStorage is absent in the node test env — stub a Map-backed one. */
function stubSessionStorage() {
  const map = new Map<string, string>();
  vi.stubGlobal("sessionStorage", {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
  });
  return map;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

function jsonResponse(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

describe("platformClientId / platformAuthorizeUrl", () => {
  it("returns the fake client id per platform", () => {
    for (const platform of OAUTH_PLATFORMS) {
      expect(platformClientId(platform, FAKE_ENV)).toContain("test-id");
    }
  });

  it("returns undefined (and a null authorize URL) without a client id", () => {
    for (const platform of OAUTH_PLATFORMS) {
      expect(platformClientId(platform, {})).toBeUndefined();
      expect(platformAuthorizeUrl(platform, "ws_1", {})).toBeNull();
    }
  });

  // X and TikTok need a real PKCE challenge, so the sync builder
  // returns null for them — the async builder is covered below.
  const SYNC_PLATFORMS = OAUTH_PLATFORMS.filter((p) => p !== "x" && p !== "tiktok");
  it.each(SYNC_PLATFORMS)(
    "builds the %s authorize URL with client id, callback and workspace state",
    (platform) => {
      const url = platformAuthorizeUrl(platform, "ws_1", FAKE_ENV);
      expect(url).not.toBeNull();
      const parsed = new URL(url as string);
      expect(`${parsed.origin}${parsed.pathname}`).toBe(AUTHORIZE_HOSTS[platform]);
      expect(parsed.searchParams.get("client_id")).toContain("test-id");
      expect(parsed.searchParams.get("redirect_uri")).toBe(
        platformCallbackUrl(platform),
      );
      expect(parsed.searchParams.get("state")).toBe("ws_1");
      expect(parsed.searchParams.get("response_type")).toBe("code");
    },
  );

  it("returns null for x on the sync builder (X needs the async PKCE path)", () => {
    expect(platformAuthorizeUrl("x", "ws_1", FAKE_ENV)).toBeNull();
  });

  it("returns null for tiktok on the sync builder (TikTok needs the async PKCE path)", () => {
    expect(platformAuthorizeUrl("tiktok", "ws_1", FAKE_ENV)).toBeNull();
  });

  it("blogger: reuses the YouTube client id and asks for the blogger scope with offline access", () => {
    expect(platformClientId("blogger", FAKE_ENV)).toBe("youtube-test-id");
    const url = platformAuthorizeUrl("blogger", "ws_1", FAKE_ENV);
    expect(url).not.toBeNull();
    const parsed = new URL(url as string);
    expect(`${parsed.origin}${parsed.pathname}`).toBe(
      "https://accounts.google.com/o/oauth2/v2/auth",
    );
    expect(parsed.searchParams.get("client_id")).toBe("youtube-test-id");
    expect(parsed.searchParams.get("scope")).toBe(
      "https://www.googleapis.com/auth/blogger",
    );
    expect(parsed.searchParams.get("redirect_uri")).toBe(
      "https://social-hub-murex-psi.vercel.app/auth/blogger/callback",
    );
    expect(parsed.searchParams.get("access_type")).toBe("offline");
    expect(parsed.searchParams.get("prompt")).toBe("consent");
  });

  it("requests offline access for Google Business (refresh token)", () => {
    const url = platformAuthorizeUrl("google_business", "ws_1", FAKE_ENV);
    const parsed = new URL(url as string);
    expect(parsed.searchParams.get("access_type")).toBe("offline");
  });
});

describe("X PKCE authorize (platformAuthorizeUrlAsync)", () => {
  it("generates a 64-char verifier whose S256 challenge matches", async () => {
    const { verifier, challenge } = await generatePkcePair();
    expect(verifier).toMatch(/^[A-Za-z0-9\-._~]{64}$/);
    const digest = await globalThis.crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(verifier),
    );
    const expected = btoa(String.fromCharCode(...new Uint8Array(digest)))
      .replaceAll("+", "-")
      .replaceAll("/", "_")
      .replace(/=+$/, "");
    expect(challenge).toBe(expected);
    expect(challenge).not.toContain("CHALLENGE_FROM_PKCE");
  });

  it("builds the x authorize URL with the real challenge and stores the verifier", async () => {
    const store = stubSessionStorage();
    const url = await platformAuthorizeUrlAsync("x", "ws_1", FAKE_ENV);
    expect(url).not.toBeNull();
    const parsed = new URL(url as string);
    expect(`${parsed.origin}${parsed.pathname}`).toBe(AUTHORIZE_HOSTS.x);
    expect(parsed.searchParams.get("client_id")).toBe("x-test-id");
    expect(parsed.searchParams.get("redirect_uri")).toBe(platformCallbackUrl("x"));
    expect(parsed.searchParams.get("state")).toBe("ws_1");
    const challenge = parsed.searchParams.get("code_challenge");
    expect(challenge).toBeTruthy();
    expect(parsed.searchParams.get("code_challenge_method")).toBe("S256");
    // The verifier is stored for the callback and matches the challenge.
    const verifier = store.get(xPkceVerifierKey("ws_1"));
    expect(verifier).toBeTruthy();
    const digest = await globalThis.crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(verifier as string),
    );
    const expected = btoa(String.fromCharCode(...new Uint8Array(digest)))
      .replaceAll("+", "-")
      .replaceAll("/", "_")
      .replace(/=+$/, "");
    expect(challenge).toBe(expected);
    // takeXCodeVerifier is single-use: it returns the verifier once,
    // then it is gone.
    expect(takeXCodeVerifier("ws_1")).toBe(verifier);
    expect(takeXCodeVerifier("ws_1")).toBeUndefined();
    expect(store.has(xPkceVerifierKey("ws_1"))).toBe(false);
  });

  it("builds the tiktok authorize URL with the real challenge and stores the verifier", async () => {
    const store = stubSessionStorage();
    const url = await platformAuthorizeUrlAsync("tiktok", "ws_1", FAKE_ENV);
    expect(url).not.toBeNull();
    const parsed = new URL(url as string);
    expect(`${parsed.origin}${parsed.pathname}`).toBe(AUTHORIZE_HOSTS.tiktok);
    expect(parsed.searchParams.get("client_key")).toBe("tiktok-test-id");
    expect(parsed.searchParams.get("redirect_uri")).toBe(platformCallbackUrl("tiktok"));
    expect(parsed.searchParams.get("state")).toBe("ws_1");
    const challenge = parsed.searchParams.get("code_challenge");
    expect(challenge).toBeTruthy();
    expect(parsed.searchParams.get("code_challenge_method")).toBe("S256");
    // The verifier is stored for the callback and matches the challenge.
    const verifier = store.get(tiktokPkceVerifierKey("ws_1"));
    expect(verifier).toBeTruthy();
    const digest = await globalThis.crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(verifier as string),
    );
    const expected = btoa(String.fromCharCode(...new Uint8Array(digest)))
      .replaceAll("+", "-")
      .replaceAll("/", "_")
      .replace(/=+$/, "");
    expect(challenge).toBe(expected);
    // takeTikTokCodeVerifier is single-use: it returns the verifier
    // once, then it is gone.
    expect(takeTikTokCodeVerifier("ws_1")).toBe(verifier);
    expect(takeTikTokCodeVerifier("ws_1")).toBeUndefined();
    expect(store.has(tiktokPkceVerifierKey("ws_1"))).toBe(false);
  });

  it("returns null without a client id (and stores no verifier)", async () => {
    const store = stubSessionStorage();
    expect(await platformAuthorizeUrlAsync("x", "ws_1", {})).toBeNull();
    expect(store.has(xPkceVerifierKey("ws_1"))).toBe(false);
  });

  it("delegates non-X platforms to the sync builder", async () => {
    const url = await platformAuthorizeUrlAsync("tumblr", "ws_1", FAKE_ENV);
    expect(url).toBe(platformAuthorizeUrl("tumblr", "ws_1", FAKE_ENV));
  });
});

describe("platformCallbackUrl / platformCallbackPath", () => {
  it("follows the YouTube pattern for every OAuth platform", () => {
    for (const platform of OAUTH_PLATFORMS) {
      expect(platformCallbackUrl(platform)).toBe(
        `https://social-hub-murex-psi.vercel.app/auth/${platform}/callback`,
      );
      expect(platformCallbackPath(platform)).toBe(`/auth/${platform}/callback`);
    }
  });
});

describe("exchangePlatformCode", () => {
  it("POSTs code + workspaceId with the JWT and reads accountName", async () => {
    let seenUrl = "";
    let seenInit: RequestInit | undefined;
    vi.stubGlobal(
      "fetch",
      async (url: string, init: RequestInit) => {
        seenUrl = url;
        seenInit = init;
        return jsonResponse(200, { ok: true, accountName: "My Blog" });
      },
    );
    const res = await exchangePlatformCode("tumblr", {
      code: "good-code",
      workspaceId: "ws_1",
      accessToken: "jwt",
    });
    expect(res).toEqual({ ok: true, displayName: "My Blog" });
    expect(seenUrl).toBe(`${SCHEDULER_WORKER_URL}/oauth/tumblr/callback`);
    expect(seenInit?.method).toBe("POST");
    expect(
      (seenInit?.headers as Record<string, string>)["Authorization"],
    ).toBe("Bearer jwt");
    expect(JSON.parse(seenInit?.body as string)).toEqual({
      code: "good-code",
      workspaceId: "ws_1",
    });
  });

  it("includes the PKCE codeVerifier for x (and only when given)", async () => {
    let seenBody = "";
    vi.stubGlobal(
      "fetch",
      async (_url: string, init: RequestInit) => {
        seenBody = init.body as string;
        return jsonResponse(200, { ok: true, accountName: "@alice" });
      },
    );
    const res = await exchangePlatformCode("x", {
      code: "good-code",
      workspaceId: "ws_1",
      accessToken: "jwt",
      codeVerifier: "verifier-abc-123",
    });
    expect(res).toEqual({ ok: true, displayName: "@alice" });
    expect(JSON.parse(seenBody)).toEqual({
      code: "good-code",
      workspaceId: "ws_1",
      codeVerifier: "verifier-abc-123",
    });
  });

  it("includes the PKCE codeVerifier for tiktok (and only when given)", async () => {
    let seenBody = "";
    vi.stubGlobal(
      "fetch",
      async (_url: string, init: RequestInit) => {
        seenBody = init.body as string;
        return jsonResponse(200, { ok: true, accountName: "Alice" });
      },
    );
    const res = await exchangePlatformCode("tiktok", {
      code: "good-code",
      workspaceId: "ws_1",
      accessToken: "jwt",
      codeVerifier: "verifier-abc-123",
    });
    expect(res).toEqual({ ok: true, displayName: "Alice" });
    expect(JSON.parse(seenBody)).toEqual({
      code: "good-code",
      workspaceId: "ws_1",
      codeVerifier: "verifier-abc-123",
    });
  });

  it("passes the Worker's error code through on failure", async () => {
    vi.stubGlobal(
      "fetch",
      async () =>
        jsonResponse(400, { error: "code expired", code: "invalid_grant" }),
    );
    const res = await exchangePlatformCode("pinterest", {
      code: "stale-code",
      workspaceId: "ws_1",
      accessToken: "jwt",
    });
    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe("invalid_grant");
    expect(res.error).toBe("code expired");
  });

  it("returns network when the fetch itself fails", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new Error("boom");
    });
    const res = await exchangePlatformCode("vk", {
      code: "code",
      workspaceId: "ws_1",
      accessToken: "jwt",
    });
    expect(res).toEqual({ ok: false, error: "network" });
  });

  it("falls back to http-<status> when the error body is not JSON", async () => {
    vi.stubGlobal("fetch", async () => ({
      ok: false,
      status: 500,
      json: async () => {
        throw new Error("not json");
      },
    }));
    const res = await exchangePlatformCode("threads", {
      code: "code",
      workspaceId: "ws_1",
      accessToken: "jwt",
    });
    expect(res).toEqual({ ok: false, error: "http-500", errorCode: undefined });
  });
});

describe("verifyPlatformCredentials", () => {
  it("POSTs Telegram credentials to /oauth/telegram/verify and reads displayName", async () => {
    let seenUrl = "";
    let seenBody = "";
    vi.stubGlobal(
      "fetch",
      async (url: string, init: RequestInit) => {
        seenUrl = url;
        seenBody = init.body as string;
        return jsonResponse(200, { ok: true, displayName: "@mychannel" });
      },
    );
    const res = await verifyPlatformCredentials("telegram", {
      workspaceId: "ws_1",
      accessToken: "jwt",
      credentials: { botToken: "bot-token", chatId: "@mychannel" },
    });
    expect(res).toEqual({ ok: true, displayName: "@mychannel" });
    expect(seenUrl).toBe(`${SCHEDULER_WORKER_URL}/oauth/telegram/verify`);
    expect(JSON.parse(seenBody)).toEqual({
      workspaceId: "ws_1",
      credentials: { botToken: "bot-token", chatId: "@mychannel" },
    });
  });

  it("POSTs WooCommerce credentials including the optional product id", async () => {
    let seenBody = "";
    vi.stubGlobal(
      "fetch",
      async (_url: string, init: RequestInit) => {
        seenBody = init.body as string;
        return jsonResponse(200, { ok: true, accountName: "myshop.com" });
      },
    );
    const res = await verifyPlatformCredentials("woocommerce", {
      workspaceId: "ws_1",
      accessToken: "jwt",
      credentials: {
        storeUrl: "https://myshop.com",
        consumerKey: "ck_test",
        consumerSecret: "cs_test",
        productId: "42",
      },
    });
    expect(res).toEqual({ ok: true, displayName: "myshop.com" });
    expect(JSON.parse(seenBody).credentials.productId).toBe("42");
  });

  it("passes the Worker's error through for bad Bluesky credentials", async () => {
    vi.stubGlobal(
      "fetch",
      async () =>
        jsonResponse(401, {
          error: "invalid handle or app password",
          code: "invalid_credentials",
        }),
    );
    const res = await verifyPlatformCredentials("bluesky", {
      workspaceId: "ws_1",
      accessToken: "jwt",
      credentials: { handle: "bad.bsky.social", appPassword: "wrong" },
    });
    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe("invalid_credentials");
    expect(res.error).toContain("invalid handle");
  });

  it("returns network when the fetch itself fails", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new Error("boom");
    });
    const res = await verifyPlatformCredentials("mastodon", {
      workspaceId: "ws_1",
      accessToken: "jwt",
      credentials: { instance: "mastodon.social", accessToken: "token" },
    });
    expect(res).toEqual({ ok: false, error: "network" });
  });
});
