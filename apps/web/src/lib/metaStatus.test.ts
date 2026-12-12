// Tests for lib/metaStatus — the Meta (Facebook + Instagram) status /
// connect / test-post / live helpers. All Worker calls are mocked
// fetch; no live Meta/Graph endpoint is ever called, and no secret
// value is ever handled (booleans and names only).
import { describe, expect, it, vi, afterEach } from "vitest";
import {
  connectMeta,
  fetchMetaStatus,
  metaBadgeState,
  metaEffectiveLive,
  metaSetupChecklist,
  missingMetaSecrets,
  requiredMetaSecrets,
  sendMetaTestPost,
  setMetaLive,
  type MetaStatus,
} from "./metaStatus";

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

function fullStatus(): MetaStatus {
  return {
    meta: {
      appId: true,
      appSecret: true,
      pageId: true,
      pageToken: true,
      igUserId: true,
      igToken: true,
      pageTokenValid: true,
      igTokenValid: true,
    },
    facebook: { ready: true, liveVerified: true, liveEnabled: true },
    instagram: { ready: true, liveVerified: true, liveEnabled: false },
  };
}

describe("fetchMetaStatus", () => {
  it("parses the boolean-only status and POSTs with a Bearer JWT", async () => {
    let seenUrl = "";
    let seenAuth = "";
    let seenBody: Record<string, unknown> = {};
    vi.stubGlobal(
      "fetch",
      async (url: string, init: { headers: Record<string, string>; body: string }) => {
        seenUrl = url;
        seenAuth = init.headers.Authorization;
        seenBody = JSON.parse(init.body) as Record<string, unknown>;
        return jsonResponse(200, { ok: true, meta: fullStatus().meta, facebook: fullStatus().facebook, instagram: fullStatus().instagram });
      },
    );
    const res = await fetchMetaStatus("ws_1", "jwt-token");
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.status).toEqual(fullStatus());
    expect(seenUrl).toContain("/meta/status");
    expect(seenAuth).toBe("Bearer jwt-token");
    expect(seenBody).toEqual({ workspaceId: "ws_1" });
  });

  it("coerces missing fields to false instead of trusting the payload", async () => {
    vi.stubGlobal(
      "fetch",
      async () => jsonResponse(200, { ok: true, meta: { appId: true }, facebook: { ready: true } }),
    );
    const res = await fetchMetaStatus("ws_1", "jwt");
    expect(res).toEqual({
      ok: true,
      status: {
        meta: {
          appId: true,
          appSecret: false,
          pageId: false,
          pageToken: false,
          igUserId: false,
          igToken: false,
          pageTokenValid: false,
          igTokenValid: false,
        },
        facebook: { ready: true, liveVerified: false, liveEnabled: false },
        instagram: { ready: false, liveVerified: false, liveEnabled: false },
      },
    });
  });

  it("returns the Worker's error on a failed status call", async () => {
    vi.stubGlobal(
      "fetch",
      async () => jsonResponse(401, { error: "unauthorized", code: "unauthorized" }),
    );
    const res = await fetchMetaStatus("ws_1", "bad-jwt");
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toBe("unauthorized");
      expect(res.errorCode).toBe("unauthorized");
    }
  });

  it("returns network when the fetch itself fails", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new Error("boom");
    });
    const res = await fetchMetaStatus("ws_1", "jwt");
    expect(res).toEqual({ ok: false, error: "network" });
  });
});

describe("connectMeta", () => {
  it("returns the display name on success", async () => {
    vi.stubGlobal(
      "fetch",
      async (url: string, init: { body: string }) => {
        expect(url).toContain("/meta/connect");
        expect(JSON.parse(init.body)).toEqual({ workspaceId: "ws_1", platform: "facebook" });
        return jsonResponse(200, { ok: true, displayName: "Mojar Dhamaka" });
      },
    );
    const res = await connectMeta("ws_1", "facebook", "jwt");
    expect(res).toEqual({ ok: true, displayName: "Mojar Dhamaka" });
  });

  it("passes the missing secrets through on a setup-incomplete error", async () => {
    vi.stubGlobal(
      "fetch",
      async () =>
        jsonResponse(400, {
          error: "setup incomplete",
          code: "setup_incomplete",
          missing: ["pageToken"],
        }),
    );
    const res = await connectMeta("ws_1", "facebook", "jwt");
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toBe("setup incomplete");
      expect(res.errorCode).toBe("setup_incomplete");
      expect(res.missing).toEqual(["pageToken"]);
    }
  });
});

describe("sendMetaTestPost", () => {
  it("returns the real post id and link on success", async () => {
    vi.stubGlobal(
      "fetch",
      async (url: string, init: { body: string }) => {
        expect(url).toContain("/meta/test-post");
        expect(JSON.parse(init.body)).toEqual({ workspaceId: "ws_1", platform: "instagram" });
        return jsonResponse(200, {
          ok: true,
          externalId: "18000000000000001",
          url: "https://www.instagram.com/p/ABC123/",
        });
      },
    );
    const res = await sendMetaTestPost("ws_1", "instagram", "jwt");
    expect(res).toEqual({
      ok: true,
      externalId: "18000000000000001",
      url: "https://www.instagram.com/p/ABC123/",
    });
  });

  it("returns the exact Worker error on failure", async () => {
    vi.stubGlobal(
      "fetch",
      async () => jsonResponse(400, { error: "Page token expired", code: "token_expired" }),
    );
    const res = await sendMetaTestPost("ws_1", "facebook", "jwt");
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toBe("Page token expired");
      expect(res.errorCode).toBe("token_expired");
    }
  });

  it("succeeds without a link when the platform returned no permalink (Instagram best-effort)", async () => {
    vi.stubGlobal(
      "fetch",
      async () => jsonResponse(200, { ok: true, externalId: "18000000000000001" }),
    );
    const res = await sendMetaTestPost("ws_1", "instagram", "jwt");
    expect(res).toEqual({ ok: true, externalId: "18000000000000001", url: undefined });
  });

  it("rejects a success body without a post id", async () => {
    vi.stubGlobal("fetch", async () => jsonResponse(200, { ok: true }));
    const res = await sendMetaTestPost("ws_1", "facebook", "jwt");
    expect(res).toEqual({ ok: false, error: "bad-response" });
  });
});

describe("setMetaLive", () => {
  it("returns liveEnabled on success and sends the switch value", async () => {
    vi.stubGlobal(
      "fetch",
      async (url: string, init: { body: string }) => {
        expect(url).toContain("/meta/live");
        expect(JSON.parse(init.body)).toEqual({ workspaceId: "ws_1", platform: "facebook", live: true });
        return jsonResponse(200, { ok: true, liveEnabled: true });
      },
    );
    const res = await setMetaLive("ws_1", "facebook", true, "jwt");
    expect(res).toEqual({ ok: true, liveEnabled: true });
  });

  it("returns the exact error when turning live on is refused", async () => {
    vi.stubGlobal(
      "fetch",
      async () =>
        jsonResponse(400, { error: "not verified — send a test post first", code: "not_verified" }),
    );
    const res = await setMetaLive("ws_1", "facebook", true, "jwt");
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toBe("not verified — send a test post first");
      expect(res.errorCode).toBe("not_verified");
    }
  });
});

describe("requiredMetaSecrets / missingMetaSecrets", () => {
  it("requires the page secrets for Facebook and the IG secrets for Instagram", () => {
    expect(requiredMetaSecrets("facebook")).toEqual(["appId", "appSecret", "pageId", "pageToken"]);
    expect(requiredMetaSecrets("instagram")).toEqual(["appId", "appSecret", "igUserId", "igToken"]);
  });

  it("reports everything missing with no status (demo mode / unreachable Worker)", () => {
    expect(missingMetaSecrets("facebook", null)).toEqual([
      "appId",
      "appSecret",
      "pageId",
      "pageToken",
    ]);
    expect(missingMetaSecrets("instagram", null)).toEqual([
      "appId",
      "appSecret",
      "igUserId",
      "igToken",
    ]);
  });

  it("reports only the secrets still missing from a partial status", () => {
    const status = fullStatus();
    status.meta.pageToken = false;
    status.meta.igUserId = false;
    expect(missingMetaSecrets("facebook", status)).toEqual(["pageToken"]);
    expect(missingMetaSecrets("instagram", status)).toEqual(["igUserId"]);
  });

  it("reports nothing missing when all required secrets are present", () => {
    const status = fullStatus();
    expect(missingMetaSecrets("facebook", status)).toEqual([]);
    expect(missingMetaSecrets("instagram", status)).toEqual([]);
  });
});

describe("metaEffectiveLive", () => {
  it("is live only when ready, verified and enabled", () => {
    const status = fullStatus();
    expect(metaEffectiveLive("facebook", status)).toBe(true);
    // Instagram is ready + verified but the switch is off.
    expect(metaEffectiveLive("instagram", status)).toBe(false);
    status.instagram.liveEnabled = true;
    expect(metaEffectiveLive("instagram", status)).toBe(true);
    status.instagram.liveVerified = false;
    expect(metaEffectiveLive("instagram", status)).toBe(false);
  });

  it("is never live with no status", () => {
    expect(metaEffectiveLive("facebook", null)).toBe(false);
    expect(metaEffectiveLive("instagram", null)).toBe(false);
  });
});

describe("metaBadgeState", () => {
  it("reads live only when ready, test-post verified and Live switch on", () => {
    const status = fullStatus();
    // Facebook in fullStatus: ready + verified + enabled.
    expect(metaBadgeState("facebook", status)).toBe("live");
    // Instagram in fullStatus: ready + verified, switch off.
    expect(metaBadgeState("instagram", status)).toBe("demo");
    status.instagram.liveEnabled = true;
    expect(metaBadgeState("instagram", status)).toBe("live");
  });

  it("reads demo when connected but not verified, or not ready", () => {
    const status = fullStatus();
    status.facebook.liveVerified = false;
    expect(metaBadgeState("facebook", status)).toBe("demo");
    status.facebook.liveVerified = true;
    status.facebook.ready = false;
    expect(metaBadgeState("facebook", status)).toBe("demo");
  });

  it("reads demo with no status yet", () => {
    expect(metaBadgeState("facebook", null)).toBe("demo");
    expect(metaBadgeState("instagram", null)).toBe("demo");
  });
});

describe("metaSetupChecklist", () => {
  it("is all Not done with no status", () => {
    expect(metaSetupChecklist(null)).toEqual({ app: false, permissions: false, secrets: false });
  });

  it("is all Done when every secret is present and both tokens are valid", () => {
    expect(metaSetupChecklist(fullStatus())).toEqual({
      app: true,
      permissions: true,
      secrets: true,
    });
  });

  it("marks the app step Not done when the secret is missing, and permissions Not done when a token is invalid", () => {
    const status = fullStatus();
    status.meta.appSecret = false;
    status.meta.pageTokenValid = false;
    expect(metaSetupChecklist(status)).toEqual({
      app: false,
      permissions: false,
      secrets: true,
    });
  });
});
