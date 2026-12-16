// Tests for lib/metaStatus — per-workspace Meta connection helpers
// (v0.4.0 Phase 1). Worker calls are mocked fetch; no live
// Meta/Graph endpoint is ever called, and no token value is ever
// returned to the browser.
import { describe, expect, it, vi, afterEach } from "vitest";
import {
  connectMeta,
  disconnectMeta,
  fetchMetaStatus,
  fillConfirmation,
  metaBadgeState,
  metaCardState,
  metaEffectiveLive,
  metaSetupChecklist,
  missingMetaSecrets,
  previewMetaConnection,
  requiredMetaSecrets,
  sendMetaTestPost,
  setMetaLive,
  EMPTY_META_STATUS,
  type MetaPlatformStatus,
  type MetaStatus,
} from "./metaStatus";
import { en } from "../i18n/en";
import { bn } from "../i18n/bn";

afterEach(() => {
  vi.unstubAllGlobals();
});

function jsonResponse(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

function platform(patch: Partial<MetaPlatformStatus> = {}): MetaPlatformStatus {
  return {
    ready: true,
    connected: true,
    verified: true,
    displayName: "Voice of Deen Dastaan",
    externalAccountId: "page_voice",
    liveVerified: false,
    liveEnabled: true,
    claimAvailable: false,
    legacyConnected: false,
    legacyDisplayName: null,
    legacyExternalAccountId: null,
    expectedDisplayName: null,
    nameMismatch: false,
    ...patch,
  };
}

function fullStatus(): MetaStatus {
  return {
    workspaceName: "Voice of Deen Dastaan",
    migrationRequired: false,
    meta: {
      appId: true,
      appSecret: true,
      encryptionKey: true,
      pageId: false,
      pageToken: false,
      igUserId: false,
      igToken: false,
      pageTokenValid: true,
      igTokenValid: false,
    },
    facebook: platform(),
    instagram: platform({
      connected: false,
      verified: false,
      ready: false,
      displayName: null,
      externalAccountId: null,
      liveEnabled: false,
    }),
  };
}

describe("fetchMetaStatus", () => {
  it("parses workspace-scoped identity and POSTs with a Bearer JWT", async () => {
    let seenUrl = "";
    let seenAuth = "";
    let seenBody: Record<string, unknown> = {};
    vi.stubGlobal(
      "fetch",
      async (url: string, init: { headers: Record<string, string>; body: string }) => {
        seenUrl = url;
        seenAuth = init.headers.Authorization;
        seenBody = JSON.parse(init.body) as Record<string, unknown>;
        return jsonResponse(200, { ok: true, ...fullStatus() });
      },
    );
    const res = await fetchMetaStatus("ws_voice", "jwt-token");
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.status).toEqual(fullStatus());
      expect(res.status.facebook.displayName).toBe("Voice of Deen Dastaan");
      expect(res.status.facebook.externalAccountId).toBe("page_voice");
    }
    expect(seenUrl).toContain("/meta/status");
    expect(seenAuth).toBe("Bearer jwt-token");
    expect(seenBody).toEqual({ workspaceId: "ws_voice" });
  });

  it("coerces missing fields to empty/false instead of trusting the payload", async () => {
    vi.stubGlobal("fetch", async () => jsonResponse(200, { ok: true, meta: { appId: true } }));
    const res = await fetchMetaStatus("ws_1", "jwt");
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.status.meta.appId).toBe(true);
      expect(res.status.meta.encryptionKey).toBe(false);
      expect(res.status.facebook.connected).toBe(false);
      expect(res.status.facebook.displayName).toBeNull();
      expect(res.status.workspaceName).toBeNull();
    }
  });

  it("returns network when the fetch itself fails", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new Error("boom");
    });
    await expect(fetchMetaStatus("ws_1", "jwt")).resolves.toEqual({
      ok: false,
      error: "network",
    });
  });
});

describe("A/C: preview -> confirm connect", () => {
  it("preview returns identity for the confirmation and sends credentials only to /meta/preview", async () => {
    const urls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      urls.push(url);
      return jsonResponse(200, {
        ok: true,
        displayName: "Voice of Deen Dastaan",
        externalAccountId: "page_voice",
        workspaceName: "Voice of Deen Dastaan",
      });
    });
    const res = await previewMetaConnection(
      "ws_voice",
      "facebook",
      { accountId: "page_voice", accessToken: "voice-token" },
      "jwt",
    );
    expect(res).toEqual({
      ok: true,
      identity: {
        displayName: "Voice of Deen Dastaan",
        externalAccountId: "page_voice",
        linkedPageId: null,
        workspaceName: "Voice of Deen Dastaan",
      },
    });
    expect(urls).toHaveLength(1);
    expect(urls[0]).toContain("/meta/preview");
    expect(urls.some((u) => u.includes("test-post"))).toBe(false);
  });

  it("confirmation text names Page, id and workspace (en + bn)", () => {
    const values = {
      name: "Voice of Deen Dastaan",
      id: "page_voice",
      workspace: "Voice of Deen Dastaan",
    };
    expect(
      fillConfirmation(en.providers.meta.connectConfirmFacebook, values),
    ).toBe(
      "Connect Facebook Page: Voice of Deen Dastaan (page_voice) to workspace Voice of Deen Dastaan?",
    );
    const bnText = fillConfirmation(bn.providers.meta.connectConfirmFacebook, values);
    expect(bnText).toContain("Voice of Deen Dastaan");
    expect(bnText).toContain("page_voice");
    // D: test-post confirmation names destination + workspace.
    expect(fillConfirmation(en.providers.meta.testPostConfirm, values)).toContain(
      "Voice of Deen Dastaan (page_voice)",
    );
    expect(fillConfirmation(en.providers.meta.testPostConfirm, values)).toContain(
      "workspace Voice of Deen Dastaan",
    );
  });

  it("connect sends the confirmed id and never calls test-post", async () => {
    const calls: { url: string; body: Record<string, unknown> }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: { body: string }) => {
      calls.push({ url, body: JSON.parse(init.body) });
      return jsonResponse(200, {
        ok: true,
        displayName: "Voice of Deen Dastaan",
        externalAccountId: "page_voice",
        workspaceName: "Voice of Deen Dastaan",
      });
    });
    const res = await connectMeta(
      "ws_voice",
      "facebook",
      { accountId: "page_voice", accessToken: "voice-token" },
      "page_voice",
      "jwt",
    );
    expect(res.ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toContain("/meta/connect");
    expect(calls[0]!.body.confirmedExternalAccountId).toBe("page_voice");
    expect(calls.some((c) => c.url.includes("test-post"))).toBe(false);
  });

  it("disconnect posts to /meta/disconnect for this workspace only", async () => {
    let seenBody: Record<string, unknown> = {};
    vi.stubGlobal("fetch", async (_url: string, init: { body: string }) => {
      seenBody = JSON.parse(init.body);
      return jsonResponse(200, { ok: true });
    });
    await expect(disconnectMeta("ws_voice", "facebook", "jwt")).resolves.toEqual({
      ok: true,
    });
    expect(seenBody).toEqual({ workspaceId: "ws_voice", platform: "facebook" });
  });
});

describe("D: sendMetaTestPost", () => {
  it("returns the real post id, link and identity on success", async () => {
    vi.stubGlobal("fetch", async () =>
      jsonResponse(200, {
        ok: true,
        externalId: "page_voice_post123",
        url: "https://www.facebook.com/page_voice_post123",
        displayName: "Voice of Deen Dastaan",
        externalAccountId: "page_voice",
      }),
    );
    await expect(sendMetaTestPost("ws_voice", "facebook", "jwt")).resolves.toEqual({
      ok: true,
      externalId: "page_voice_post123",
      url: "https://www.facebook.com/page_voice_post123",
      displayName: "Voice of Deen Dastaan",
      externalAccountId: "page_voice",
    });
  });

  it("returns the exact Worker error on failure; rejects id-less success", async () => {
    vi.stubGlobal("fetch", async () =>
      jsonResponse(502, { error: "exact Graph failure: token revoked" }),
    );
    const res = await sendMetaTestPost("ws_voice", "facebook", "jwt");
    expect(res).toEqual({ ok: false, error: "exact Graph failure: token revoked", errorCode: undefined, missing: undefined });
    vi.stubGlobal("fetch", async () => jsonResponse(200, { ok: true }));
    await expect(sendMetaTestPost("ws_voice", "facebook", "jwt")).resolves.toEqual({
      ok: false,
      error: "bad-response",
    });
  });
});

describe("honest live/badge state", () => {
  it("live only when this workspace is connected + verified + enabled", () => {
    const status = fullStatus();
    expect(metaEffectiveLive("facebook", status)).toBe(true);
    expect(metaBadgeState("facebook", status)).toBe("live");
    status.facebook.verified = false;
    expect(metaEffectiveLive("facebook", status)).toBe(false);
    expect(metaBadgeState("facebook", status)).toBe("demo");
    status.facebook.verified = true;
    status.facebook.connected = false;
    status.facebook.legacyConnected = true;
    expect(metaBadgeState("facebook", status)).toBe("demo");
    expect(metaEffectiveLive("facebook", null)).toBe(false);
    expect(metaBadgeState("instagram", EMPTY_META_STATUS)).toBe("demo");
  });

  it("app-level secrets only are required for connect", () => {
    expect(requiredMetaSecrets("facebook")).toEqual([
      "appId",
      "appSecret",
      "encryptionKey",
    ]);
    expect(missingMetaSecrets("instagram", null)).toEqual([
      "appId",
      "appSecret",
      "encryptionKey",
    ]);
    expect(missingMetaSecrets("facebook", fullStatus())).toEqual([]);
  });

  it("checklist reflects app, verification and encryption+migration", () => {
    expect(metaSetupChecklist(fullStatus())).toEqual({
      app: true,
      permissions: true,
      secrets: true,
    });
    const status = fullStatus();
    status.migrationRequired = true;
    expect(metaSetupChecklist(status).secrets).toBe(false);
    expect(metaSetupChecklist(null)).toEqual({
      app: false,
      permissions: false,
      secrets: false,
    });
  });

  it("Growth Facebook card reflects the real per-workspace state", () => {
    // Connected + verified + live in THIS workspace: name + id + Live.
    expect(metaCardState("facebook", fullStatus())).toEqual({
      kind: "connected",
      displayName: "Voice of Deen Dastaan",
      externalAccountId: "page_voice",
      live: true,
    });
    // Connected but not live: still connected, honestly not Live.
    const notLive = fullStatus();
    notLive.facebook.liveEnabled = false;
    expect(metaCardState("facebook", notLive)).toEqual({
      kind: "connected",
      displayName: "Voice of Deen Dastaan",
      externalAccountId: "page_voice",
      live: false,
    });
    // Legacy shared-setup link only: shown as legacy, never connected.
    const legacy = fullStatus();
    legacy.facebook = platform({
      connected: false,
      verified: false,
      ready: false,
      displayName: null,
      externalAccountId: null,
      liveEnabled: false,
      legacyConnected: true,
      legacyDisplayName: "মজার ধামাকা",
      legacyExternalAccountId: "page_mojar",
    });
    expect(metaCardState("facebook", legacy)).toEqual({
      kind: "legacy",
      displayName: "মজার ধামাকা",
      externalAccountId: "page_mojar",
    });
    // Nothing connected in this workspace / status not loaded yet.
    expect(metaCardState("facebook", EMPTY_META_STATUS)).toEqual({
      kind: "not-connected",
    });
    expect(metaCardState("facebook", null)).toEqual({ kind: "unknown" });
    // The stale hardcoded reason is gone from both languages, and
    // the connected templates carry name + id placeholders.
    expect(en.growth.facebookNotConnected).not.toContain(
      "developer phone verification",
    );
    expect(bn.growth.facebookNotConnected).not.toContain("ফোন যাচাইকরণে আটকে");
    expect(en.growth.facebookConnectedLive).toContain("{name}");
    expect(en.growth.facebookConnectedLive).toContain("{id}");
    expect(bn.growth.facebookConnectedLive).toContain("{name}");
    expect(bn.growth.facebookConnectedLive).toContain("{id}");
  });

  it("setMetaLive round-trips the switch", async () => {
    vi.stubGlobal("fetch", async () => jsonResponse(200, { ok: true, liveEnabled: true }));
    await expect(setMetaLive("ws_1", "facebook", true, "jwt")).resolves.toEqual({
      ok: true,
      liveEnabled: true,
    });
  });
});
