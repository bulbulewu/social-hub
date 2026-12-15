// Meta per-workspace connection tests (v0.4.0 Phase 1).
// All network calls are mocked — no Graph API, Supabase, or live
// publishing is ever touched. Test placeholders only.
//
// Acceptance mapping (spec items 1-5):
//  A preview shows Page name+id+workspace; cancel saves nothing.
//  B disconnect in Voice workspace leaves Test Workspace intact.
//  C connecting the (mock) Voice of Deen Dastaan Page shows its
//    exact name/id in status (Settings + Dashboard read this).
//  D test post is explicit: mocked success returns the platform
//    post id/link, mocked failure returns the exact error, and
//    Connect itself makes no publish call.
//  Scheduler: credentials resolve by the post's workspace/account;
//    no connection fails closed, never the global/Test token.
import { describe, expect, it, vi, afterEach, beforeEach } from "vitest";
import worker, { type Env } from "./index";
import {
  GRAPH_HOST,
  cannedResponse,
  type HttpClient,
} from "@social-hub/providers";
import {
  getMetaStatus,
  handleMetaClaim,
  handleMetaClaimPreview,
  handleMetaConnect,
  handleMetaDisconnect,
  handleMetaExpectedName,
  handleMetaLive,
  handleMetaPreview,
  handleMetaTestPost,
  loadMetaProvidersForDue,
  metaReadiness,
  registerMetaProvider,
  MetaError,
  type MetaConnectionRow,
  type MetaDeps,
  type MetaEnv,
  type MetaLiveStatusRow,
  type MetaPlatform,
  type MetaSocialAccountRow,
  type MetaStore,
  type MetaTestPostInput,
} from "./meta";

const SUPABASE_URL = "https://test.supabase.co";
const TEST_WS = "ws_test";
const VOICE_WS = "ws_voice";
const ENCRYPTION_KEY = "ab".repeat(32); // 64 hex chars = 32 bytes

const APP_ENV: MetaEnv = {
  SUPABASE_URL,
  SUPABASE_SERVICE_ROLE_KEY: "service-key",
  META_APP_ID: "app_1",
  META_APP_SECRET: "app-secret",
  META_TOKEN_ENCRYPTION_KEY: ENCRYPTION_KEY,
};

/** Legacy global secrets pointing at the মজার ধামাকা Page/IG. */
const LEGACY_ENV: MetaEnv = {
  ...APP_ENV,
  META_PAGE_ID: "page_mojar",
  META_PAGE_ACCESS_TOKEN: "mojar-page-token",
  META_IG_USER_ID: "ig_mojar",
  META_IG_ACCESS_TOKEN: "mojar-ig-token",
};

const PAGES: Record<string, { name: string; token: string }> = {
  page_mojar: { name: "মজার ধামাকা", token: "mojar-page-token" },
  page_voice: { name: "Voice of Deen Dastaan", token: "voice-page-token" },
};
const IGS: Record<string, { username: string; token: string; linkedPage: string }> = {
  ig_mojar: { username: "mojar_dhamaka_bd", token: "mojar-ig-token", linkedPage: "page_mojar" },
  ig_voice: { username: "voiceofdeendastaan", token: "voice-ig-token", linkedPage: "page_voice" },
};

function jsonResponse(status: number, body: unknown) {
  const text = JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => JSON.parse(text) as unknown,
    text: async () => text,
  };
}

/** In-memory MetaStore spanning several workspaces. */
class InMemoryMetaStore implements MetaStore {
  readonly live = new Map<string, MetaLiveStatusRow>();
  readonly accounts: (MetaSocialAccountRow & {
    workspaceId: string;
    provider: MetaPlatform;
  })[] = [];
  readonly connections = new Map<string, MetaConnectionRow>();
  readonly posts: (MetaTestPostInput & { id: string })[] = [];
  readonly workspaceNames = new Map<string, string>([
    [TEST_WS, "Test Workspace"],
    [VOICE_WS, "Voice of Deen Dastaan"],
  ]);
  migrationMissing = false;
  private seq = 0;

  private key(ws: string, platform: MetaPlatform) {
    return `${ws}:${platform}`;
  }

  async getWorkspaceName(workspaceId: string) {
    return this.workspaceNames.get(workspaceId) ?? null;
  }

  async getLiveStatus(workspaceId: string, platform: MetaPlatform) {
    return this.live.get(this.key(workspaceId, platform)) ?? null;
  }

  async setLiveStatus(
    workspaceId: string,
    platform: MetaPlatform,
    patch: Partial<MetaLiveStatusRow>,
  ) {
    const cur = this.live.get(this.key(workspaceId, platform)) ?? {
      liveVerified: false,
      liveEnabled: true,
      verifiedAt: null,
      testPostId: null,
    };
    this.live.set(this.key(workspaceId, platform), { ...cur, ...patch });
  }

  async getSocialAccount(workspaceId: string, platform: MetaPlatform) {
    const rows = this.accounts.filter(
      (a) => a.workspaceId === workspaceId && a.provider === platform,
    );
    return rows.find((a) => a.status === "active") ?? rows[0] ?? null;
  }

  async upsertSocialAccount(
    workspaceId: string,
    provider: MetaPlatform,
    externalAccountId: string,
    displayName: string,
  ) {
    const ex = this.accounts.find(
      (a) => a.workspaceId === workspaceId && a.provider === provider,
    );
    if (ex) {
      ex.externalAccountId = externalAccountId;
      ex.displayName = displayName;
      ex.status = "active";
      return ex.id;
    }
    this.seq += 1;
    const id = `acc_${this.seq}`;
    this.accounts.push({
      id,
      workspaceId,
      provider,
      externalAccountId,
      displayName,
      status: "active",
    });
    return id;
  }

  async revokeSocialAccount(workspaceId: string, platform: MetaPlatform) {
    for (const a of this.accounts) {
      if (a.workspaceId === workspaceId && a.provider === platform) {
        a.status = "revoked";
      }
    }
  }

  async getConnection(workspaceId: string, platform: MetaPlatform) {
    if (this.migrationMissing) {
      throw new MetaError(503, "migration 0023 missing", "migration_required");
    }
    return this.connections.get(this.key(workspaceId, platform)) ?? null;
  }

  async saveConnection(row: MetaConnectionRow) {
    if (this.migrationMissing) {
      throw new MetaError(503, "migration 0023 missing", "migration_required");
    }
    this.connections.set(this.key(row.workspaceId, row.platform), { ...row });
  }

  async deleteConnection(workspaceId: string, platform: MetaPlatform) {
    if (this.migrationMissing) {
      throw new MetaError(503, "migration 0023 missing", "migration_required");
    }
    this.connections.delete(this.key(workspaceId, platform));
  }

  async setExpectedDisplayName(
    workspaceId: string,
    platform: MetaPlatform,
    expectedDisplayName: string | null,
  ) {
    const row = this.connections.get(this.key(workspaceId, platform));
    if (row) row.expectedDisplayName = expectedDisplayName;
  }

  async createTestPost(input: MetaTestPostInput) {
    this.seq += 1;
    const postId = `post_${this.seq}`;
    this.posts.push({ ...input, id: postId });
    return { postId, targetId: `target_${this.seq}` };
  }
}

interface StubOptions {
  roles?: Record<string, string>;
  members?: string[];
}

function stubFetch(options: StubOptions = {}) {
  const requests: { url: string; method: string; authorization?: string }[] = [];
  const fetchImpl = async (input: string, init: RequestInit = {}) => {
    const headers = (init.headers ?? {}) as Record<string, string>;
    const auth = headers.Authorization ?? "";
    requests.push({ url: input, method: init.method ?? "GET", authorization: auth });
    if (input === `${SUPABASE_URL}/auth/v1/user`) {
      return auth === "Bearer good-jwt"
        ? jsonResponse(200, { id: "user_1" })
        : jsonResponse(401, { error: "bad jwt" });
    }
    if (input.includes("/rest/v1/workspace_members")) {
      const members = options.members ?? ["user_1"];
      const ws = decodeURIComponent(input.split("workspace_id=eq.")[1]?.split("&")[0] ?? "");
      const role = options.roles?.[ws] ?? "owner";
      return jsonResponse(200, members.map((user_id) => ({ user_id, role })));
    }
    if (input.startsWith(`${GRAPH_HOST}/`)) {
      const rest = input.slice(GRAPH_HOST.length + 1);
      const [id, query] = rest.split("?fields=") as [string, string];
      if (query === "id,name" && PAGES[id]) {
        return auth === `Bearer ${PAGES[id]!.token}`
          ? jsonResponse(200, { id, name: PAGES[id]!.name })
          : jsonResponse(400, { error: { code: 190, message: "Error validating access token" } });
      }
      if (query === "id,username" && IGS[id]) {
        return auth === `Bearer ${IGS[id]!.token}`
          ? jsonResponse(200, { id, username: IGS[id]!.username })
          : jsonResponse(400, { error: { code: 190, message: "Error validating access token" } });
      }
      if (query?.includes("instagram_business_account") && PAGES[id]) {
        const linked = Object.entries(IGS).find(([, v]) => v.linkedPage === id);
        const isIgToken = Object.values(IGS).some((v) => auth === `Bearer ${v.token}`);
        return jsonResponse(
          200,
          isIgToken && linked
            ? { instagram_business_account: { id: linked[0] } }
            : { id },
        );
      }
    }
    throw new Error(`unexpected fetch: ${input}`);
  };
  return { fetchImpl, requests };
}

/** Mocked provider transport: real adapters over canned Graph. */
function mockProviderHttp(publishRequests: { url: string; authorization?: string }[]): HttpClient {
  return async (url, init) => {
    const method = init?.method ?? "GET";
    const auth = (init?.headers as Record<string, string> | undefined)?.Authorization;
    const idOf = () =>
      url.startsWith(`${GRAPH_HOST}/`) ? url.slice(GRAPH_HOST.length + 1).split(/[/?]/)[0]! : "";
    if (method === "GET" && url.includes("?fields=id,name")) {
      const id = idOf();
      return PAGES[id] && auth === `Bearer ${PAGES[id]!.token}`
        ? cannedResponse(200, { id, name: PAGES[id]!.name })
        : cannedResponse(400, { error: { code: 190, message: "Error validating access token" } });
    }
    if (method === "GET" && url.includes("?fields=id,username")) {
      const id = idOf();
      return IGS[id] && auth === `Bearer ${IGS[id]!.token}`
        ? cannedResponse(200, { id, username: IGS[id]!.username })
        : cannedResponse(400, { error: { code: 190, message: "Error validating access token" } });
    }
    if (method === "GET" && url.includes("instagram_business_account")) {
      const pageId = idOf();
      const linked = Object.entries(IGS).find(([, v]) => v.linkedPage === pageId);
      const isIgToken = Object.values(IGS).some((v) => auth === `Bearer ${v.token}`);
      return cannedResponse(
        200,
        isIgToken && linked ? { instagram_business_account: { id: linked[0] } } : { id: pageId },
      );
    }
    if (method === "POST" && url.endsWith("/feed")) {
      publishRequests.push({ url, authorization: auth });
      const pageId = idOf();
      return PAGES[pageId] && auth === `Bearer ${PAGES[pageId]!.token}`
        ? cannedResponse(200, { id: `${pageId}_post123` })
        : cannedResponse(400, { error: { code: 190, message: "Error validating access token" } });
    }
    if (method === "POST" && url.endsWith("/media")) {
      publishRequests.push({ url, authorization: auth });
      return cannedResponse(200, { id: "container_1" });
    }
    if (method === "GET" && url.includes("?fields=status_code")) {
      return cannedResponse(200, { status_code: "FINISHED" });
    }
    if (method === "POST" && url.endsWith("/media_publish")) {
      publishRequests.push({ url, authorization: auth });
      return cannedResponse(200, { id: "media_1" });
    }
    if (method === "GET" && url.includes("?fields=permalink")) {
      return cannedResponse(200, { permalink: "https://www.instagram.com/p/media_1/" });
    }
    throw new Error(`unexpected provider HTTP: ${method} ${url}`);
  };
}

function deps(
  store: MetaStore,
  fetchImpl: ReturnType<typeof stubFetch>["fetchImpl"],
  publishRequests: { url: string; authorization?: string }[] = [],
  extra: Partial<MetaDeps> = {},
): MetaDeps {
  return {
    fetchImpl,
    store,
    now: () => new Date("2026-12-15T20:00:00.000Z"),
    createProvider: (env, platform, credentials) =>
      registerMetaProvider(env, platform, credentials, {
        http: mockProviderHttp(publishRequests),
      }),
    ...extra,
  };
}

const AUTH = "Bearer good-jwt";
const VOICE_FB_CREDS = { accountId: "page_voice", accessToken: "voice-page-token" };
const MOJAR_FB_CREDS = { accountId: "page_mojar", accessToken: "mojar-page-token" };

async function connectVoiceFb(store: InMemoryMetaStore, fetchImpl: ReturnType<typeof stubFetch>["fetchImpl"]) {
  const res = await handleMetaConnect(
    APP_ENV,
    {
      workspaceId: VOICE_WS,
      platform: "facebook",
      credentials: VOICE_FB_CREDS,
      confirmedExternalAccountId: "page_voice",
      authHeader: AUTH,
    },
    deps(store, fetchImpl),
  );
  expect(res.status).toBe(200);
  return res;
}

/** Pre-Phase-1 reality: Test Workspace verified-live with মজার
 *  ধামাকা Page+IG; Voice wrongly linked to the same Page, no
 *  verified test post. */
async function seedLegacyReality(store: InMemoryMetaStore) {
  await store.upsertSocialAccount(TEST_WS, "facebook", "page_mojar", "মজার ধামাকা");
  await store.upsertSocialAccount(TEST_WS, "instagram", "ig_mojar", "mojar_dhamaka_bd");
  await store.upsertSocialAccount(VOICE_WS, "facebook", "page_mojar", "মজার ধামাকা");
  await store.setLiveStatus(TEST_WS, "facebook", {
    liveVerified: true,
    liveEnabled: true,
    testPostId: "page_mojar_old",
  });
  await store.setLiveStatus(TEST_WS, "instagram", {
    liveVerified: true,
    liveEnabled: true,
    testPostId: "media_old",
  });
}

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("metaReadiness (app-level secrets only)", () => {
  it("missing app secrets are named; Page/IG secrets are not required", () => {
    const r = metaReadiness({});
    expect(r.facebook.ready).toBe(false);
    expect(r.facebook.missing).toEqual([
      "META_APP_ID",
      "META_APP_SECRET",
      "META_TOKEN_ENCRYPTION_KEY",
    ]);
    expect(metaReadiness(APP_ENV).facebook).toEqual({ ready: true, missing: [] });
    expect(metaReadiness({ ...APP_ENV, META_TOKEN_ENCRYPTION_KEY: "short" }).facebook.ready).toBe(false);
  });
});

describe("A: preview + confirmation (cancel saves nothing)", () => {
  it("Voice workspace FB preview shows Page name+id+workspace and saves nothing", async () => {
    const store = new InMemoryMetaStore();
    const { fetchImpl, requests } = stubFetch();
    const res = await handleMetaPreview(
      APP_ENV,
      { workspaceId: VOICE_WS, platform: "facebook", credentials: VOICE_FB_CREDS, authHeader: AUTH },
      deps(store, fetchImpl),
    );
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      ok: true,
      displayName: "Voice of Deen Dastaan",
      externalAccountId: "page_voice",
      workspaceName: "Voice of Deen Dastaan",
    });
    expect(store.connections.size).toBe(0);
    expect(store.accounts.length).toBe(0);
    expect(requests.some((r) => r.url.includes("/feed"))).toBe(false);
    expect(JSON.stringify(res.body)).not.toContain("voice-page-token");
  });

  it("connect without confirmation, or with a changed identity, saves nothing", async () => {
    const store = new InMemoryMetaStore();
    const { fetchImpl } = stubFetch();
    const noConfirm = await handleMetaConnect(
      APP_ENV,
      { workspaceId: VOICE_WS, platform: "facebook", credentials: VOICE_FB_CREDS, authHeader: AUTH },
      deps(store, fetchImpl),
    );
    expect(noConfirm.status).toBe(400);
    expect(noConfirm.body.code).toBe("confirmation_required");
    const changed = await handleMetaConnect(
      APP_ENV,
      {
        workspaceId: VOICE_WS,
        platform: "facebook",
        credentials: VOICE_FB_CREDS,
        confirmedExternalAccountId: "page_mojar",
        authHeader: AUTH,
      },
      deps(store, fetchImpl),
    );
    expect(changed.status).toBe(409);
    expect(changed.body.code).toBe("identity_changed");
    expect(store.connections.size).toBe(0);
    expect(store.accounts.length).toBe(0);
  });

  it("wrong token for the Page id -> token_expired, nothing saved", async () => {
    const store = new InMemoryMetaStore();
    const { fetchImpl } = stubFetch();
    const res = await handleMetaPreview(
      APP_ENV,
      {
        workspaceId: VOICE_WS,
        platform: "facebook",
        credentials: { accountId: "page_voice", accessToken: "mojar-page-token" },
        authHeader: AUTH,
      },
      deps(store, fetchImpl),
    );
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("token_expired");
    expect(store.connections.size).toBe(0);
  });
});

describe("C: connect stores encrypted per-workspace identity", () => {
  it("connecting the Voice Page shows exact name/id in status; token encrypted only", async () => {
    const store = new InMemoryMetaStore();
    const { fetchImpl, requests } = stubFetch();
    const publishRequests: { url: string }[] = [];
    const res = await handleMetaConnect(
      APP_ENV,
      {
        workspaceId: VOICE_WS,
        platform: "facebook",
        credentials: VOICE_FB_CREDS,
        confirmedExternalAccountId: "page_voice",
        authHeader: AUTH,
      },
      deps(store, fetchImpl, publishRequests),
    );
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      displayName: "Voice of Deen Dastaan",
      externalAccountId: "page_voice",
      workspaceName: "Voice of Deen Dastaan",
    });
    // D: Connect itself makes no publish call.
    expect(publishRequests.length).toBe(0);
    expect(requests.some((r) => r.url.includes("/feed"))).toBe(false);
    const row = store.connections.get(`${VOICE_WS}:facebook`)!;
    expect(row.tokenCiphertext).not.toContain("voice-page-token");
    expect(row.tokenNonce.length).toBeGreaterThan(0);
    expect(JSON.stringify(res.body)).not.toContain("voice-page-token");
    expect(JSON.stringify(res.body)).not.toContain(row.tokenCiphertext);
    const status = await getMetaStatus(
      APP_ENV,
      { workspaceId: VOICE_WS, authHeader: AUTH },
      deps(store, fetchImpl),
    );
    const body = status.body as unknown as {
      facebook: Record<string, unknown>;
      workspaceName: string;
    };
    expect(body.workspaceName).toBe("Voice of Deen Dastaan");
    expect(body.facebook).toMatchObject({
      connected: true,
      verified: true,
      ready: true,
      displayName: "Voice of Deen Dastaan",
      externalAccountId: "page_voice",
    });
    expect(JSON.stringify(status.body)).not.toContain("voice-page-token");
    expect(JSON.stringify(status.body)).not.toContain(row.tokenCiphertext);
    const other = await getMetaStatus(
      APP_ENV,
      { workspaceId: TEST_WS, authHeader: AUTH },
      deps(store, fetchImpl),
    );
    expect(
      (other.body as { facebook: { connected: boolean } }).facebook.connected,
    ).toBe(false);
  });

  it("Instagram connect verifies identity + Page link; wrong link -> not_linked", async () => {
    const store = new InMemoryMetaStore();
    const { fetchImpl } = stubFetch();
    const ok = await handleMetaConnect(
      APP_ENV,
      {
        workspaceId: VOICE_WS,
        platform: "instagram",
        credentials: {
          accountId: "ig_voice",
          accessToken: "voice-ig-token",
          linkedPageId: "page_voice",
        },
        confirmedExternalAccountId: "ig_voice",
        authHeader: AUTH,
      },
      deps(store, fetchImpl),
    );
    expect(ok.status).toBe(200);
    expect(ok.body.displayName).toBe("voiceofdeendastaan");
    const bad = await handleMetaPreview(
      APP_ENV,
      {
        workspaceId: TEST_WS,
        platform: "instagram",
        credentials: {
          accountId: "ig_voice",
          accessToken: "voice-ig-token",
          linkedPageId: "page_mojar",
        },
        authHeader: AUTH,
      },
      deps(store, fetchImpl),
    );
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe("not_linked");
  });

  it("expected-name mismatch is flagged, never auto-removed", async () => {
    const store = new InMemoryMetaStore();
    const { fetchImpl } = stubFetch();
    await connectVoiceFb(store, fetchImpl);
    const res = await handleMetaExpectedName(
      APP_ENV,
      {
        workspaceId: VOICE_WS,
        platform: "facebook",
        expectedDisplayName: "মজার ধামাকা",
        authHeader: AUTH,
      },
      deps(store, fetchImpl),
    );
    expect(res.body.nameMismatch).toBe(true);
    const status = await getMetaStatus(
      APP_ENV,
      { workspaceId: VOICE_WS, authHeader: AUTH },
      deps(store, fetchImpl),
    );
    expect(
      (status.body as { facebook: { nameMismatch: boolean; connected: boolean } })
        .facebook,
    ).toMatchObject({ nameMismatch: true, connected: true });
  });
});

describe("legacy claim seed + B: disconnect isolation", () => {
  it("status auto-seeds only the verified Test Workspace; Voice stays legacy/unverified", async () => {
    const store = new InMemoryMetaStore();
    await seedLegacyReality(store);
    const { fetchImpl } = stubFetch();
    const test = await getMetaStatus(
      LEGACY_ENV,
      { workspaceId: TEST_WS, authHeader: AUTH },
      deps(store, fetchImpl),
    );
    const testBody = test.body as unknown as {
      facebook: Record<string, unknown>;
      instagram: Record<string, unknown>;
    };
    expect(testBody.facebook).toMatchObject({
      connected: true,
      verified: true,
      displayName: "মজার ধামাকা",
      externalAccountId: "page_mojar",
    });
    expect(testBody.instagram).toMatchObject({
      connected: true,
      verified: true,
      displayName: "mojar_dhamaka_bd",
      externalAccountId: "ig_mojar",
    });
    const row = store.connections.get(`${TEST_WS}:facebook`)!;
    expect(row.tokenCiphertext).not.toContain("mojar-page-token");

    const voice = await getMetaStatus(
      LEGACY_ENV,
      { workspaceId: VOICE_WS, authHeader: AUTH },
      deps(store, fetchImpl),
    );
    const voiceFb = (voice.body as { facebook: Record<string, unknown> }).facebook;
    expect(voiceFb).toMatchObject({
      connected: false,
      verified: false,
      ready: false,
      legacyConnected: true,
      legacyDisplayName: "মজার ধামাকা",
      legacyExternalAccountId: "page_mojar",
      claimAvailable: false,
    });
    expect(store.connections.has(`${VOICE_WS}:facebook`)).toBe(false);
  });

  it("B: disconnecting মজার ধামাকা from Voice does not affect Test Workspace", async () => {
    const store = new InMemoryMetaStore();
    await seedLegacyReality(store);
    const { fetchImpl } = stubFetch();
    await getMetaStatus(LEGACY_ENV, { workspaceId: TEST_WS, authHeader: AUTH }, deps(store, fetchImpl));
    expect(store.connections.has(`${TEST_WS}:facebook`)).toBe(true);

    const res = await handleMetaDisconnect(
      LEGACY_ENV,
      { workspaceId: VOICE_WS, platform: "facebook", authHeader: AUTH },
      deps(store, fetchImpl),
    );
    expect(res.status).toBe(200);
    expect((await store.getSocialAccount(VOICE_WS, "facebook"))?.status).toBe("revoked");
    expect(store.connections.has(`${TEST_WS}:facebook`)).toBe(true);
    expect((await store.getSocialAccount(TEST_WS, "facebook"))?.status).toBe("active");
    expect((await store.getLiveStatus(TEST_WS, "facebook"))?.liveVerified).toBe(true);
    const test = await getMetaStatus(
      LEGACY_ENV,
      { workspaceId: TEST_WS, authHeader: AUTH },
      deps(store, fetchImpl),
    );
    expect(
      (test.body as { facebook: { connected: boolean; verified: boolean } }).facebook,
    ).toMatchObject({ connected: true, verified: true });
  });

  it("manual claim: owner of the verified workspace only", async () => {
    const store = new InMemoryMetaStore();
    await seedLegacyReality(store);
    const { fetchImpl } = stubFetch();
    const voiceClaim = await handleMetaClaimPreview(
      LEGACY_ENV,
      { workspaceId: VOICE_WS, platform: "facebook", authHeader: AUTH },
      deps(store, fetchImpl),
    );
    expect(voiceClaim.status).toBe(400);
    expect(voiceClaim.body.code).toBe("claim_not_available");
    const editorFetch = stubFetch({ roles: { [TEST_WS]: "editor" } });
    const editorClaim = await handleMetaClaimPreview(
      LEGACY_ENV,
      { workspaceId: TEST_WS, platform: "facebook", authHeader: AUTH },
      deps(store, editorFetch.fetchImpl),
    );
    expect(editorClaim.status).toBe(403);
    const preview = await handleMetaClaimPreview(
      LEGACY_ENV,
      { workspaceId: TEST_WS, platform: "facebook", authHeader: AUTH },
      deps(store, fetchImpl),
    );
    expect(preview.body).toMatchObject({
      displayName: "মজার ধামাকা",
      externalAccountId: "page_mojar",
      workspaceName: "Test Workspace",
    });
    expect(store.connections.size).toBe(0);
    const claim = await handleMetaClaim(
      LEGACY_ENV,
      {
        workspaceId: TEST_WS,
        platform: "facebook",
        confirmedExternalAccountId: "page_mojar",
        authHeader: AUTH,
      },
      deps(store, fetchImpl),
    );
    expect(claim.status).toBe(200);
    const row = store.connections.get(`${TEST_WS}:facebook`)!;
    expect(row.tokenCiphertext).not.toContain("mojar-page-token");
  });
});

describe("D: explicit test post", () => {
  it("no connection in this workspace -> not_connected, no publish", async () => {
    const store = new InMemoryMetaStore();
    const { fetchImpl } = stubFetch();
    const publishRequests: { url: string }[] = [];
    const res = await handleMetaTestPost(
      LEGACY_ENV,
      { workspaceId: VOICE_WS, platform: "facebook", authHeader: AUTH },
      deps(store, fetchImpl, publishRequests),
    );
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("not_connected");
    expect(publishRequests.length).toBe(0);
    expect(store.posts.length).toBe(0);
  });

  it("mocked success returns the real platform post id + link and records it", async () => {
    const store = new InMemoryMetaStore();
    const { fetchImpl } = stubFetch();
    await connectVoiceFb(store, fetchImpl);
    const publishRequests: { url: string; authorization?: string }[] = [];
    const res = await handleMetaTestPost(
      APP_ENV,
      { workspaceId: VOICE_WS, platform: "facebook", authHeader: AUTH },
      deps(store, fetchImpl, publishRequests),
    );
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      ok: true,
      externalId: "page_voice_post123",
      displayName: "Voice of Deen Dastaan",
      externalAccountId: "page_voice",
    });
    expect(String(res.body.url)).toContain("page_voice_post123");
    expect(publishRequests).toEqual([
      {
        url: `${GRAPH_HOST}/page_voice/feed`,
        authorization: "Bearer voice-page-token",
      },
    ]);
    expect(store.posts.length).toBe(1);
    expect((await store.getLiveStatus(VOICE_WS, "facebook"))?.liveVerified).toBe(true);
  });

  it("mocked failure shows the exact provider error and writes nothing", async () => {
    const store = new InMemoryMetaStore();
    const { fetchImpl } = stubFetch();
    await connectVoiceFb(store, fetchImpl);
    const failing = deps(store, fetchImpl, [], {
      createProvider: async () =>
        ({
          publish: async () => ({
            ok: false,
            error: { kind: "auth", message: "exact Graph failure: token revoked" },
          }),
        }) as never,
    });
    const res = await handleMetaTestPost(
      APP_ENV,
      { workspaceId: VOICE_WS, platform: "facebook", authHeader: AUTH },
      failing,
    );
    expect(res.status).toBe(502);
    expect(res.body.error).toBe("exact Graph failure: token revoked");
    expect(store.posts.length).toBe(0);
  });
});

describe("scheduler credential resolution", () => {
  it("post in workspace A uses A's token/Page; B uses B's; C with none fails closed", async () => {
    const store = new InMemoryMetaStore();
    const { fetchImpl } = stubFetch();
    await connectVoiceFb(store, fetchImpl);
    await handleMetaConnect(
      APP_ENV,
      {
        workspaceId: TEST_WS,
        platform: "facebook",
        credentials: MOJAR_FB_CREDS,
        confirmedExternalAccountId: "page_mojar",
        authHeader: AUTH,
      },
      deps(store, fetchImpl),
    );
    const voiceAccount = await store.getSocialAccount(VOICE_WS, "facebook");
    const testAccount = await store.getSocialAccount(TEST_WS, "facebook");
    const publishRequests: { url: string; authorization?: string }[] = [];
    const providers = await loadMetaProvidersForDue(
      LEGACY_ENV,
      [
        { workspaceId: VOICE_WS, platform: "facebook", accountId: voiceAccount!.id },
        { workspaceId: TEST_WS, platform: "facebook", accountId: testAccount!.id },
        { workspaceId: "ws_empty", platform: "facebook", accountId: "acc_none" },
        { workspaceId: VOICE_WS, platform: "facebook", accountId: testAccount!.id },
      ],
      deps(store, fetchImpl, publishRequests),
    );
    expect(providers.size).toBe(2);
    const voiceProvider = providers.get(`${voiceAccount!.id}:facebook`)!;
    const testProvider = providers.get(`${testAccount!.id}:facebook`)!;
    await voiceProvider.publish({ id: "t1", postId: "p1", accountId: voiceAccount!.id, body: "hi" });
    await testProvider.publish({ id: "t2", postId: "p2", accountId: testAccount!.id, body: "hi" });
    expect(publishRequests).toEqual([
      { url: `${GRAPH_HOST}/page_voice/feed`, authorization: "Bearer voice-page-token" },
      { url: `${GRAPH_HOST}/page_mojar/feed`, authorization: "Bearer mojar-page-token" },
    ]);
  });

  it("live switch off -> no provider for that workspace", async () => {
    const store = new InMemoryMetaStore();
    const { fetchImpl } = stubFetch();
    await connectVoiceFb(store, fetchImpl);
    await store.setLiveStatus(VOICE_WS, "facebook", { liveEnabled: false });
    const account = await store.getSocialAccount(VOICE_WS, "facebook");
    const providers = await loadMetaProvidersForDue(
      APP_ENV,
      [{ workspaceId: VOICE_WS, platform: "facebook", accountId: account!.id }],
      deps(store, fetchImpl),
    );
    expect(providers.size).toBe(0);
  });

  it("pre-migration: only the verified workspace publishes via legacy; Voice fails closed", async () => {
    const store = new InMemoryMetaStore();
    store.migrationMissing = true;
    await seedLegacyReality(store);
    const { fetchImpl } = stubFetch();
    const testAccount = await store.getSocialAccount(TEST_WS, "facebook");
    const voiceAccount = await store.getSocialAccount(VOICE_WS, "facebook");
    const providers = await loadMetaProvidersForDue(
      LEGACY_ENV,
      [
        { workspaceId: TEST_WS, platform: "facebook", accountId: testAccount!.id },
        { workspaceId: VOICE_WS, platform: "facebook", accountId: voiceAccount!.id },
      ],
      deps(store, fetchImpl),
    );
    expect([...providers.keys()]).toEqual([`${testAccount!.id}:facebook`]);
    const status = await getMetaStatus(
      LEGACY_ENV,
      { workspaceId: TEST_WS, authHeader: AUTH },
      deps(store, fetchImpl),
    );
    expect((status.body as { migrationRequired: boolean }).migrationRequired).toBe(true);
  });
});

describe("live switch + auth", () => {
  it("live=true needs a verified connection; off always works", async () => {
    const store = new InMemoryMetaStore();
    const { fetchImpl } = stubFetch();
    const denied = await handleMetaLive(
      APP_ENV,
      { workspaceId: VOICE_WS, platform: "facebook", live: true, authHeader: AUTH },
      deps(store, fetchImpl),
    );
    expect(denied.status).toBe(400);
    expect(denied.body.code).toBe("not_verified");
    await connectVoiceFb(store, fetchImpl);
    const on = await handleMetaLive(
      APP_ENV,
      { workspaceId: VOICE_WS, platform: "facebook", live: true, authHeader: AUTH },
      deps(store, fetchImpl),
    );
    expect(on.body).toEqual({ ok: true, liveEnabled: true });
    const off = await handleMetaLive(
      APP_ENV,
      { workspaceId: VOICE_WS, platform: "facebook", live: false, authHeader: AUTH },
      deps(store, fetchImpl),
    );
    expect(off.body).toEqual({ ok: true, liveEnabled: false });
  });

  it("bad JWT -> 401, non-member -> 403", async () => {
    const store = new InMemoryMetaStore();
    const { fetchImpl } = stubFetch();
    const bad = await getMetaStatus(
      APP_ENV,
      { workspaceId: VOICE_WS, authHeader: "Bearer nope" },
      deps(store, fetchImpl),
    );
    expect(bad.status).toBe(401);
    const nonMember = stubFetch({ members: [] });
    const denied = await getMetaStatus(
      APP_ENV,
      { workspaceId: VOICE_WS, authHeader: AUTH },
      deps(store, nonMember.fetchImpl),
    );
    expect(denied.status).toBe(403);
  });
});

describe("registerMetaProvider", () => {
  it("without app id -> null; with credentials + mocked Graph -> connected", async () => {
    const publishRequests: { url: string }[] = [];
    expect(
      await registerMetaProvider({}, "facebook", {
        accountId: "page_voice",
        accessToken: "voice-page-token",
      }),
    ).toBeNull();
    const provider = await registerMetaProvider(
      APP_ENV,
      "facebook",
      { accountId: "page_voice", accessToken: "voice-page-token" },
      { http: mockProviderHttp(publishRequests) },
    );
    expect(provider?.id).toBe("facebook");
  });
});

describe("POST /meta/* routes", () => {
  it("unknown platform/action and missing workspaceId -> 400", async () => {
    const env: Env = { ...APP_ENV };
    const post = (path: string, body: unknown) =>
      new Request(`https://worker.test${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: AUTH },
        body: JSON.stringify(body),
      });
    const { fetchImpl } = stubFetch();
    vi.stubGlobal("fetch", fetchImpl);
    expect((await worker.fetch(post("/meta/connect", { workspaceId: VOICE_WS, platform: "nope" }), env)).status).toBe(400);
    expect((await worker.fetch(post("/meta/bogus", { workspaceId: VOICE_WS, platform: "facebook" }), env)).status).toBe(400);
    expect((await worker.fetch(post("/meta/status", {}), env)).status).toBe(400);
    expect((await worker.fetch(post("/accounts/disconnect", { workspaceId: VOICE_WS }), env)).status).toBe(400);
  });
});
