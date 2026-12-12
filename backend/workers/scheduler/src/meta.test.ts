// Meta Graph API handlers tests (scheduler Worker, Workstream B).
// All network calls are mocked — no Meta Graph API, Supabase, or
// live provider is ever touched. Test placeholders only
// ("page-secret" / "ig-secret", distinct so the stub can tell the
// Page-link check attempts apart).
//
// The fetch stub answers the Supabase auth + membership calls and
// the direct Graph calls the handlers make. The provider used by the
// test-post handler is the REAL FacebookProvider / InstagramProvider
// built by registerMetaPlatform over a mocked HTTP transport
// (cannedResponse), so the publish path is the real adapter code.
import { describe, expect, it, vi, afterEach } from "vitest";
import worker, { type Env } from "./index";
import {
  GRAPH_HOST,
  cannedResponse,
  type HttpClient,
} from "@social-hub/providers";
import {
  getMetaStatus,
  handleMetaConnect,
  handleMetaLive,
  handleMetaTestPost,
  metaReadiness,
  registerMetaPlatform,
  SupabaseMetaStore,
  META_TEST_ICON_URL,
  type MetaDeps,
  type MetaEnv,
  type MetaLiveStatusRow,
  type MetaPlatform,
  type MetaStore,
  type MetaTestPostInput,
} from "./meta";

const SUPABASE_URL = "https://test.supabase.co";
// Unified Login: IG calls go to graph.facebook.com (GRAPH_HOST),
// never graph.instagram.com.
const WS = "ws_1";

const FULL_ENV: MetaEnv = {
  SUPABASE_URL,
  SUPABASE_SERVICE_ROLE_KEY: "service-key",
  META_APP_ID: "app_1",
  META_APP_SECRET: "secret-1",
  META_PAGE_ID: "page_1",
  META_PAGE_ACCESS_TOKEN: "page-secret",
  META_IG_USER_ID: "ig_1",
  META_IG_ACCESS_TOKEN: "ig-secret",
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

/** In-memory MetaStore for the handler tests. */
class InMemoryMetaStore implements MetaStore {
  readonly live = new Map<string, MetaLiveStatusRow>();
  readonly accounts: {
    id: string;
    workspaceId: string;
    provider: MetaPlatform;
    externalAccountId: string;
    displayName: string;
  }[] = [];
  readonly posts: (MetaTestPostInput & { id: string; status: string })[] = [];
  readonly targets: {
    id: string;
    postId: string;
    socialAccountId: string;
    externalId: string;
    publishedAt: string;
    externalUrl?: string;
    status: string;
  }[] = [];
  private seq = 0;

  private nextId(prefix: string): string {
    this.seq += 1;
    return `${prefix}_${this.seq}`;
  }

  async getLiveStatus(
    workspaceId: string,
    platform: MetaPlatform,
  ): Promise<MetaLiveStatusRow | null> {
    return this.live.get(`${workspaceId}:${platform}`) ?? null;
  }

  async setLiveStatus(
    workspaceId: string,
    platform: MetaPlatform,
    patch: Partial<MetaLiveStatusRow>,
  ): Promise<void> {
    const cur = this.live.get(`${workspaceId}:${platform}`) ?? {
      liveVerified: false,
      liveEnabled: true,
      verifiedAt: null,
      testPostId: null,
    };
    this.live.set(`${workspaceId}:${platform}`, { ...cur, ...patch });
  }

  async upsertSocialAccount(
    workspaceId: string,
    provider: MetaPlatform,
    externalAccountId: string,
    displayName: string,
  ): Promise<string> {
    const ex = this.accounts.find(
      (a) => a.workspaceId === workspaceId && a.provider === provider,
    );
    if (ex) {
      ex.externalAccountId = externalAccountId;
      ex.displayName = displayName;
      return ex.id;
    }
    const id = this.nextId("acc");
    this.accounts.push({ id, workspaceId, provider, externalAccountId, displayName });
    return id;
  }

  async createTestPost(
    input: MetaTestPostInput,
  ): Promise<{ postId: string; targetId: string }> {
    const postId = this.nextId("post");
    this.posts.push({ ...input, id: postId, status: "published" });
    const targetId = this.nextId("target");
    this.targets.push({
      id: targetId,
      postId,
      socialAccountId: input.socialAccountId,
      externalId: input.externalId,
      publishedAt: input.publishedAt,
      ...(input.externalUrl ? { externalUrl: input.externalUrl } : {}),
      status: "published",
    });
    return { postId, targetId };
  }
}

interface StubOptions {
  goodJwt?: string;
  members?: string[];
  /** Graph 400 {error:{code:190}} on the Page lookup. */
  pageExpired?: boolean;
  /** Graph 400 {error:{code:190}} on the IG lookup. */
  igExpired?: boolean;
  /** False = the Page's instagram_business_account is a different id. */
  igLinked?: boolean;
  /**
   * Page-link check scenarios (Graph field-level permission
   * filtering, verified live 2026-12-12): which token's read
   * proves the link. "page" (default) = Page-token read returns
   * the match; "ig" = Page-token read omits the linkage fields
   * (no instagram_basic), IG-token read returns the match;
   * "connected" = the match appears under
   * connected_instagram_account only; "none" = neither read shows
   * a match.
   */
  igLinkMatch?: "page" | "ig" | "connected" | "none";
  /** HTTP status for the Page-token link read (erroring attempt). */
  igLinkPageStatus?: number;
  /** HTTP status for the IG-token link read (erroring attempt). */
  igLinkIgStatus?: number;
  pageTokenValid?: boolean;
  igTokenValid?: boolean;
}

function stubFetch(options: StubOptions = {}) {
  const requests: { url: string; method: string; authorization?: string }[] = [];
  const goodJwt = options.goodJwt ?? "good-jwt";
  const fetchImpl = async (input: string, init: RequestInit = {}) => {
    const headers = (init.headers ?? {}) as Record<string, string>;
    requests.push({
      url: input,
      method: init.method ?? "GET",
      authorization: headers.Authorization,
    });
    if (input === `${SUPABASE_URL}/auth/v1/user`) {
      const auth = headers.Authorization ?? "";
      return auth === `Bearer ${goodJwt}`
        ? jsonResponse(200, { id: "user_1" })
        : jsonResponse(401, { error: "bad jwt" });
    }
    if (input.includes("/rest/v1/workspace_members")) {
      const members = options.members ?? ["user_1"];
      return jsonResponse(200, members.map((user_id) => ({ user_id })));
    }
    // Facebook Graph (graph.facebook.com/v26.0).
    if (input === `${GRAPH_HOST}/page_1?fields=id,name`) {
      if (options.pageExpired) {
        return jsonResponse(400, {
          error: { code: 190, message: "Error validating access token" },
        });
      }
      return jsonResponse(200, { id: "page_1", name: "Test Page" });
    }
    if (input === `${GRAPH_HOST}/page_1?fields=id`) {
      return options.pageTokenValid === false
        ? jsonResponse(400, { error: { code: 190, message: "expired" } })
        : jsonResponse(200, { id: "page_1" });
    }
    if (
      input ===
      `${GRAPH_HOST}/page_1?fields=instagram_business_account,connected_instagram_account`
    ) {
      const isPageToken = headers.Authorization === "Bearer page-secret";
      if (isPageToken && options.pageExpired) {
        return jsonResponse(400, {
          error: { code: 190, message: "Error validating access token" },
        });
      }
      const errStatus = isPageToken
        ? options.igLinkPageStatus
        : options.igLinkIgStatus;
      if (errStatus) {
        return jsonResponse(errStatus, {
          error: { code: 10, message: "permission denied" },
        });
      }
      const match = options.igLinkMatch ?? "page";
      if (options.igLinked === false || match === "none") {
        return jsonResponse(200, {
          instagram_business_account: { id: "ig_other" },
        });
      }
      if (match === "connected") {
        return isPageToken
          ? jsonResponse(200, { connected_instagram_account: { id: "ig_1" } })
          : jsonResponse(200, {});
      }
      if (match === "ig") {
        // Field filtering: the Page token (no instagram_basic)
        // sees neither linkage field; the IG token sees the match.
        return isPageToken
          ? jsonResponse(200, { id: "page_1" })
          : jsonResponse(200, { instagram_business_account: { id: "ig_1" } });
      }
      return jsonResponse(200, {
        instagram_business_account: { id: "ig_1" },
      });
    }
    // Instagram account on graph.facebook.com (Unified Login SUAT;
    // no account_type field on this host).
    if (input === `${GRAPH_HOST}/ig_1?fields=id,username`) {
      if (options.igExpired) {
        return jsonResponse(400, {
          error: { code: 190, message: "Error validating access token" },
        });
      }
      return jsonResponse(200, {
        id: "ig_1",
        username: "test_ig",
      });
    }
    if (input === `${GRAPH_HOST}/ig_1?fields=id`) {
      return options.igTokenValid === false
        ? jsonResponse(400, { error: { code: 190, message: "expired" } })
        : jsonResponse(200, { id: "ig_1" });
    }
    throw new Error(`unexpected fetch: ${input}`);
  };
  return { fetchImpl, requests };
}

function deps(
  store: MetaStore,
  fetchImpl: ReturnType<typeof stubFetch>["fetchImpl"],
  extra: Partial<MetaDeps> = {},
): MetaDeps {
  return {
    fetchImpl,
    store,
    now: () => new Date("2026-12-05T20:00:00.000Z"),
    ...extra,
  };
}

const AUTH = { workspaceId: WS, authHeader: "Bearer good-jwt" };

/** Mocked HTTP transport for the real providers (registerMetaPlatform
 *  builds the provider over this instead of the live network). */
function mockProviderHttp(scenario: "fb-ok" | "fb-fail" | "ig-ok"): HttpClient {
  return async (url, init) => {
    const method = init?.method ?? "GET";
    // Facebook server-token connect: GET /{page-id}?fields=id,name.
    if (url === `${GRAPH_HOST}/page_1?fields=id,name`) {
      return cannedResponse(200, { id: "page_1", name: "Test Page" });
    }
    // Facebook publish: POST /{page-id}/feed.
    if (url === `${GRAPH_HOST}/page_1/feed` && method === "POST") {
      if (scenario === "fb-fail") {
        return cannedResponse(400, {
          error: { code: 190, message: "Error validating access token" },
        });
      }
      return cannedResponse(200, { id: "page_1_12345" });
    }
    // Instagram server-token connect: account + Page link, both on
    // graph.facebook.com.
    if (url === `${GRAPH_HOST}/ig_1?fields=id,username`) {
      return cannedResponse(200, {
        id: "ig_1",
        username: "test_ig",
      });
    }
    if (
      url ===
      `${GRAPH_HOST}/page_1?fields=instagram_business_account,connected_instagram_account`
    ) {
      return cannedResponse(200, { instagram_business_account: { id: "ig_1" } });
    }
    // Instagram container flow (graph.facebook.com).
    if (url === `${GRAPH_HOST}/ig_1/media` && method === "POST") {
      return cannedResponse(200, { id: "container_1" });
    }
    if (url === `${GRAPH_HOST}/container_1?fields=status_code`) {
      return cannedResponse(200, { status_code: "FINISHED" });
    }
    if (url === `${GRAPH_HOST}/ig_1/media_publish` && method === "POST") {
      return cannedResponse(200, { id: "media_1" });
    }
    if (url === `${GRAPH_HOST}/media_1?fields=permalink`) {
      return cannedResponse(200, { permalink: "https://www.instagram.com/p/media_1/" });
    }
    throw new Error(`unexpected provider HTTP: ${method} ${url}`);
  };
}

function providerDeps(
  store: InMemoryMetaStore,
  fetchImpl: ReturnType<typeof stubFetch>["fetchImpl"],
  scenario: "fb-ok" | "fb-fail" | "ig-ok",
): MetaDeps {
  return deps(store, fetchImpl, {
    createProvider: (env, platform) =>
      registerMetaPlatform(env, platform, { http: mockProviderHttp(scenario) }),
  });
}

describe("metaReadiness", () => {
  it("all-missing secrets: nothing ready, missing lists name every secret", () => {
    const r = metaReadiness({});
    expect(r.facebook.ready).toBe(false);
    expect(r.facebook.missing).toEqual([
      "META_APP_ID",
      "META_APP_SECRET",
      "META_PAGE_ID",
      "META_PAGE_ACCESS_TOKEN",
    ]);
    expect(r.instagram.ready).toBe(false);
    expect(r.instagram.missing).toEqual([
      "META_APP_ID",
      "META_APP_SECRET",
      "META_IG_USER_ID",
      "META_IG_ACCESS_TOKEN",
    ]);
  });

  it("full env: both platforms ready", () => {
    const r = metaReadiness(FULL_ENV);
    expect(r.facebook).toEqual({ ready: true, missing: [] });
    expect(r.instagram).toEqual({ ready: true, missing: [] });
  });
});

describe("getMetaStatus", () => {
  it("all-missing secrets: all booleans false, no crash, no Graph calls", async () => {
    const store = new InMemoryMetaStore();
    const { fetchImpl, requests } = stubFetch();
    const result = await getMetaStatus(
      { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY: "service-key" },
      AUTH,
      deps(store, fetchImpl),
    );
    expect(result.status).toBe(200);
    expect(result.body).toEqual({
      ok: true,
      meta: {
        appId: false,
        appSecret: false,
        pageId: false,
        pageToken: false,
        igUserId: false,
        igToken: false,
        pageTokenValid: false,
        igTokenValid: false,
      },
      facebook: { ready: false, liveVerified: false, liveEnabled: true },
      instagram: { ready: false, liveVerified: false, liveEnabled: true },
    });
    // No secret value ever appears in the body.
    expect(JSON.stringify(result.body)).not.toContain("page-secret");
    expect(JSON.stringify(result.body)).not.toContain("ig-secret");
    expect(requests.some((r) => r.url.includes("graph.facebook.com"))).toBe(false);
    expect(requests.some((r) => r.url.includes("graph.instagram.com"))).toBe(false);
  });

  it("full env: ready + token-valid flags from one cheap Graph GET each", async () => {
    const store = new InMemoryMetaStore();
    await store.setLiveStatus(WS, "facebook", {
      liveVerified: true,
      verifiedAt: "2026-12-05T19:00:00.000Z",
      testPostId: "page_1_999",
    });
    const { fetchImpl, requests } = stubFetch({ igTokenValid: false });
    const result = await getMetaStatus(FULL_ENV, AUTH, deps(store, fetchImpl));
    expect(result.status).toBe(200);
    const body = result.body as unknown as {
      meta: Record<string, boolean>;
      facebook: Record<string, boolean>;
      instagram: Record<string, boolean>;
    };
    expect(body.meta).toEqual({
      appId: true,
      appSecret: true,
      pageId: true,
      pageToken: true,
      igUserId: true,
      igToken: true,
      pageTokenValid: true,
      igTokenValid: false,
    });
    expect(body.facebook).toEqual({
      ready: true,
      liveVerified: true,
      liveEnabled: true,
    });
    expect(body.instagram).toEqual({
      ready: true,
      liveVerified: false,
      liveEnabled: true,
    });
    // Both token checks hit graph.facebook.com (Unified Login);
    // graph.instagram.com is never called.
    expect(
      requests.filter((r) => r.url.includes("graph.facebook.com")).length,
    ).toBe(2);
    expect(
      requests.filter((r) => r.url.includes("graph.instagram.com")).length,
    ).toBe(0);
  });

  it("bad JWT -> 401, non-member -> 403", async () => {
    const store = new InMemoryMetaStore();
    const { fetchImpl } = stubFetch();
    const bad = await getMetaStatus(FULL_ENV, {
      workspaceId: WS,
      authHeader: "Bearer nope",
    }, deps(store, fetchImpl));
    expect(bad.status).toBe(401);
    const { fetchImpl: fetchImpl2 } = stubFetch({ members: [] });
    const nonMember = await getMetaStatus(FULL_ENV, AUTH, deps(store, fetchImpl2));
    expect(nonMember.status).toBe(403);
  });
});

describe("getMetaStatus without migration 0022 (platform_live_status missing)", () => {
  /** The real SupabaseMetaStore over a fetch that 404s the live-status
   *  table (PostgREST PGRST205, "relation does not exist") — the state
   *  of a live DB before migration 0022 is applied. */
  function tableMissingStore() {
    const { fetchImpl } = stubFetch();
    const fetchWithMissingTable = async (input: string, init?: RequestInit) => {
      if (input.includes("/rest/v1/platform_live_status")) {
        return jsonResponse(404, { message: "relation does not exist" });
      }
      return fetchImpl(input, init);
    };
    return {
      store: new SupabaseMetaStore(
        { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY: "service-key" },
        fetchWithMissingTable,
      ),
      fetchImpl,
    };
  }

  it("getLiveStatus returns null instead of throwing", async () => {
    const { store } = tableMissingStore();
    expect(await store.getLiveStatus(WS, "facebook")).toBeNull();
    expect(await store.getLiveStatus(WS, "instagram")).toBeNull();
  });

  it("getMetaStatus still returns 200 with readiness booleans, liveVerified false", async () => {
    const { store, fetchImpl } = tableMissingStore();
    const result = await getMetaStatus(FULL_ENV, AUTH, deps(store, fetchImpl));
    expect(result.status).toBe(200);
    const body = result.body as unknown as {
      meta: Record<string, boolean>;
      facebook: Record<string, boolean>;
      instagram: Record<string, boolean>;
    };
    expect(body.meta.appId).toBe(true);
    expect(body.facebook).toEqual({ ready: true, liveVerified: false, liveEnabled: true });
    expect(body.instagram).toEqual({ ready: true, liveVerified: false, liveEnabled: true });
  });
});

describe("handleMetaConnect", () => {
  it("facebook success: upserts the social_accounts row, returns the Page name", async () => {
    const store = new InMemoryMetaStore();
    const { fetchImpl } = stubFetch();
    const result = await handleMetaConnect(
      FULL_ENV,
      { ...AUTH, platform: "facebook" },
      deps(store, fetchImpl),
    );
    expect(result).toEqual({ status: 200, body: { ok: true, displayName: "Test Page" } });
    expect(store.accounts).toEqual([
      {
        id: expect.any(String),
        workspaceId: WS,
        provider: "facebook",
        externalAccountId: "page_1",
        displayName: "Test Page",
      },
    ]);
  });

  it("setup incomplete: 400 with the missing secret names", async () => {
    const store = new InMemoryMetaStore();
    const { fetchImpl } = stubFetch();
    const result = await handleMetaConnect(
      { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY: "service-key" },
      { ...AUTH, platform: "facebook" },
      deps(store, fetchImpl),
    );
    expect(result.status).toBe(400);
    expect(result.body).toEqual({
      ok: false,
      error: "setup incomplete",
      code: "setup_incomplete",
      missing: [
        "META_APP_ID",
        "META_APP_SECRET",
        "META_PAGE_ID",
        "META_PAGE_ACCESS_TOKEN",
      ],
    });
    expect(store.accounts).toEqual([]);
  });

  it("facebook token expired (Graph 190) -> token_expired, nothing stored", async () => {
    const store = new InMemoryMetaStore();
    const { fetchImpl } = stubFetch({ pageExpired: true });
    const result = await handleMetaConnect(
      FULL_ENV,
      { ...AUTH, platform: "facebook" },
      deps(store, fetchImpl),
    );
    expect(result.status).toBe(400);
    expect(result.body).toEqual({
      ok: false,
      error: "Page token expired — generate a new long-lived token",
      code: "token_expired",
    });
    expect(store.accounts).toEqual([]);
  });

  it("instagram success: professional account linked to the Page", async () => {
    const store = new InMemoryMetaStore();
    const { fetchImpl, requests } = stubFetch();
    const result = await handleMetaConnect(
      FULL_ENV,
      { ...AUTH, platform: "instagram" },
      deps(store, fetchImpl),
    );
    expect(result).toEqual({ status: 200, body: { ok: true, displayName: "test_ig" } });
    expect(store.accounts[0]?.externalAccountId).toBe("ig_1");
    expect(store.accounts[0]?.displayName).toBe("test_ig");
    // Unified Login: IG lookup + Page-link check on
    // graph.facebook.com, no account_type field, never
    // graph.instagram.com.
    expect(requests.some((r) => r.url === `${GRAPH_HOST}/ig_1?fields=id,username`)).toBe(true);
    expect(requests.some((r) => r.url.includes("account_type"))).toBe(false);
    expect(requests.some((r) => r.url.includes("graph.instagram.com"))).toBe(false);
  });

  it("instagram not linked to the Page -> not_linked", async () => {
    const store = new InMemoryMetaStore();
    const { fetchImpl } = stubFetch({ igLinked: false });
    const result = await handleMetaConnect(
      FULL_ENV,
      { ...AUTH, platform: "instagram" },
      deps(store, fetchImpl),
    );
    expect(result.status).toBe(400);
    expect(result.body).toEqual({
      ok: false,
      error: "Instagram account is not linked to this Facebook Page",
      code: "not_linked",
    });
    expect(store.accounts).toEqual([]);
  });

  // Page-link check fallback (2026-12-12): Graph omits the linkage
  // fields for the Page token (no instagram_basic), so the check
  // retries with the IG token and accepts either linkage field.
  const LINK_URL = `${GRAPH_HOST}/page_1?fields=instagram_business_account,connected_instagram_account`;

  it("instagram link proven by IG token when Page-token read omits the fields", async () => {
    const store = new InMemoryMetaStore();
    const { fetchImpl, requests } = stubFetch({ igLinkMatch: "ig" });
    const result = await handleMetaConnect(
      FULL_ENV,
      { ...AUTH, platform: "instagram" },
      deps(store, fetchImpl),
    );
    expect(result).toEqual({ status: 200, body: { ok: true, displayName: "test_ig" } });
    expect(store.accounts[0]?.externalAccountId).toBe("ig_1");
    const linkReads = requests.filter((r) => r.url === LINK_URL);
    expect(linkReads.map((r) => r.authorization)).toEqual([
      "Bearer page-secret",
      "Bearer ig-secret",
    ]);
  });

  it("instagram link proven via connected_instagram_account field", async () => {
    const store = new InMemoryMetaStore();
    const { fetchImpl } = stubFetch({ igLinkMatch: "connected" });
    const result = await handleMetaConnect(
      FULL_ENV,
      { ...AUTH, platform: "instagram" },
      deps(store, fetchImpl),
    );
    expect(result).toEqual({ status: 200, body: { ok: true, displayName: "test_ig" } });
    expect(store.accounts[0]?.externalAccountId).toBe("ig_1");
  });

  it("instagram link: neither token shows a match -> not_linked, observed ids logged", async () => {
    const store = new InMemoryMetaStore();
    const { fetchImpl, requests } = stubFetch({ igLinkMatch: "none" });
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const result = await handleMetaConnect(
        FULL_ENV,
        { ...AUTH, platform: "instagram" },
        deps(store, fetchImpl),
      );
      expect(result.status).toBe(400);
      expect(result.body).toEqual({
        ok: false,
        error: "Instagram account is not linked to this Facebook Page",
        code: "not_linked",
      });
      expect(store.accounts).toEqual([]);
      // Both tokens were tried before giving up.
      const linkReads = requests.filter((r) => r.url === LINK_URL);
      expect(linkReads.map((r) => r.authorization)).toEqual([
        "Bearer page-secret",
        "Bearer ig-secret",
      ]);
      // Diagnosis log carries observed ids, never token values.
      const logged = errorSpy.mock.calls.flat().join(" ");
      expect(logged).toContain("ig_other");
      expect(logged).not.toContain("page-secret");
      expect(logged).not.toContain("ig-secret");
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("instagram link: Page-token read errors (403) but IG token matches -> success", async () => {
    const store = new InMemoryMetaStore();
    const { fetchImpl } = stubFetch({ igLinkMatch: "ig", igLinkPageStatus: 403 });
    const result = await handleMetaConnect(
      FULL_ENV,
      { ...AUTH, platform: "instagram" },
      deps(store, fetchImpl),
    );
    expect(result).toEqual({ status: 200, body: { ok: true, displayName: "test_ig" } });
    expect(store.accounts[0]?.externalAccountId).toBe("ig_1");
  });

  it("instagram link: IG-token read errors but Page token matches -> success, no retry needed", async () => {
    const store = new InMemoryMetaStore();
    const { fetchImpl, requests } = stubFetch({ igLinkIgStatus: 403 });
    const result = await handleMetaConnect(
      FULL_ENV,
      { ...AUTH, platform: "instagram" },
      deps(store, fetchImpl),
    );
    expect(result).toEqual({ status: 200, body: { ok: true, displayName: "test_ig" } });
    // Page-token attempt already proved the link: exactly one read.
    const linkReads = requests.filter((r) => r.url === LINK_URL);
    expect(linkReads).toHaveLength(1);
    expect(linkReads[0]?.authorization).toBe("Bearer page-secret");
  });

  it("instagram success with the DEFAULT fetch (no injected fetchImpl): no Illegal invocation", async () => {
    // Regression (2026-12-12): resolveDeps stored the global fetch
    // unbound and the Page-link check called it as a method
    // (d.fetchImpl(...)), so Workers' fetch threw "Illegal
    // invocation: function called with incorrect `this` reference".
    // Simulate that this-sensitivity: the stubbed global fetch
    // throws unless called plainly (this undefined/globalThis).
    const store = new InMemoryMetaStore();
    const { fetchImpl: routed } = stubFetch();
    const thisSensitiveFetch = function (
      this: unknown,
      input: string,
      init?: RequestInit,
    ) {
      if (this !== undefined && this !== globalThis) {
        throw new TypeError(
          "Illegal invocation: function called with incorrect `this` reference",
        );
      }
      return routed(input, init);
    };
    vi.stubGlobal("fetch", thisSensitiveFetch);
    try {
      const result = await handleMetaConnect(
        FULL_ENV,
        { ...AUTH, platform: "instagram" },
        // No fetchImpl injected — the default global-fetch path.
        { store, now: () => new Date("2026-12-05T20:00:00.000Z") },
      );
      expect(result).toEqual({
        status: 200,
        body: { ok: true, displayName: "test_ig" },
      });
      expect(store.accounts[0]?.externalAccountId).toBe("ig_1");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("handleMetaTestPost", () => {
  it("facebook success: liveVerified set + post/target rows with the right labels", async () => {
    const store = new InMemoryMetaStore();
    const { fetchImpl } = stubFetch();
    const result = await handleMetaTestPost(
      FULL_ENV,
      { ...AUTH, platform: "facebook" },
      providerDeps(store, fetchImpl, "fb-ok"),
    );
    expect(result.status).toBe(200);
    expect(result.body).toEqual({
      ok: true,
      externalId: "page_1_12345",
      url: "https://www.facebook.com/page_1_12345",
    });
    expect(await store.getLiveStatus(WS, "facebook")).toEqual({
      liveVerified: true,
      liveEnabled: true,
      verifiedAt: "2026-12-05T20:00:00.000Z",
      testPostId: "page_1_12345",
    });
    expect(store.posts).toHaveLength(1);
    const post = store.posts[0]!;
    expect(post.body).toContain("🧪 Social Hub test post — please ignore.");
    expect(post.body).toContain("2026-12-05T20:00:00.000Z");
    expect(post.status).toBe("published");
    expect(post.labels).toEqual(["Voice of Deen Dastaan", "test"]);
    expect(post.media).toEqual([]);
    expect(post.createdBy).toBe("user_1");
    expect(store.targets).toHaveLength(1);
    expect(store.targets[0]).toMatchObject({
      status: "published",
      externalId: "page_1_12345",
      publishedAt: "2026-12-05T20:00:00.000Z",
      externalUrl: "https://www.facebook.com/page_1_12345",
    });
    expect(store.targets[0]?.socialAccountId).toBe(store.accounts[0]?.id);
  });

  it("instagram success: image test post via the container flow, permalink stored", async () => {
    const store = new InMemoryMetaStore();
    const { fetchImpl } = stubFetch();
    const result = await handleMetaTestPost(
      FULL_ENV,
      { ...AUTH, platform: "instagram" },
      providerDeps(store, fetchImpl, "ig-ok"),
    );
    expect(result.status).toBe(200);
    expect(result.body).toEqual({
      ok: true,
      externalId: "media_1",
      url: "https://www.instagram.com/p/media_1/",
    });
    expect((await store.getLiveStatus(WS, "instagram"))?.liveVerified).toBe(true);
    expect(store.posts).toHaveLength(1);
    expect(store.posts[0]?.media).toEqual([
      { kind: "image", url: META_TEST_ICON_URL },
    ]);
    expect(store.targets[0]?.externalUrl).toBe("https://www.instagram.com/p/media_1/");
  });

  it("facebook failure: exact provider error, NO flag and NO rows", async () => {
    const store = new InMemoryMetaStore();
    const { fetchImpl } = stubFetch();
    const result = await handleMetaTestPost(
      FULL_ENV,
      { ...AUTH, platform: "facebook" },
      providerDeps(store, fetchImpl, "fb-fail"),
    );
    expect(result.status).toBe(502);
    expect(result.body).toEqual({
      ok: false,
      error: "Page token expired — generate a new long-lived token",
    });
    expect(await store.getLiveStatus(WS, "facebook")).toBeNull();
    expect(store.posts).toEqual([]);
    expect(store.targets).toEqual([]);
  });

  it("setup incomplete: 400 with the missing list, nothing published", async () => {
    const store = new InMemoryMetaStore();
    const { fetchImpl } = stubFetch();
    const result = await handleMetaTestPost(
      { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY: "service-key" },
      { ...AUTH, platform: "instagram" },
      providerDeps(store, fetchImpl, "ig-ok"),
    );
    expect(result.status).toBe(400);
    expect(result.body).toMatchObject({
      ok: false,
      error: "setup incomplete",
      code: "setup_incomplete",
    });
    expect(store.posts).toEqual([]);
  });
});

describe("handleMetaLive", () => {
  it("live=true without a verified test post -> not_verified", async () => {
    const store = new InMemoryMetaStore();
    const { fetchImpl } = stubFetch();
    const result = await handleMetaLive(
      FULL_ENV,
      { ...AUTH, platform: "facebook", live: true },
      deps(store, fetchImpl),
    );
    expect(result.status).toBe(400);
    expect(result.body).toEqual({
      ok: false,
      error: "Run a successful test post first",
      code: "not_verified",
    });
  });

  it("live=false disables, live=true re-enables only after verification", async () => {
    const store = new InMemoryMetaStore();
    const { fetchImpl } = stubFetch();
    const off = await handleMetaLive(
      FULL_ENV,
      { ...AUTH, platform: "facebook", live: false },
      deps(store, fetchImpl),
    );
    expect(off).toEqual({ status: 200, body: { ok: true, liveEnabled: false } });
    expect((await store.getLiveStatus(WS, "facebook"))?.liveEnabled).toBe(false);
    // Still not verified -> cannot turn back on.
    const onBlocked = await handleMetaLive(
      FULL_ENV,
      { ...AUTH, platform: "facebook", live: true },
      deps(store, fetchImpl),
    );
    expect(onBlocked.status).toBe(400);
    // Verify, then live=true works.
    await store.setLiveStatus(WS, "facebook", {
      liveVerified: true,
      verifiedAt: "2026-12-05T20:00:00.000Z",
      testPostId: "page_1_12345",
    });
    const on = await handleMetaLive(
      FULL_ENV,
      { ...AUTH, platform: "facebook", live: true },
      deps(store, fetchImpl),
    );
    expect(on).toEqual({ status: 200, body: { ok: true, liveEnabled: true } });
  });
});

describe("registerMetaPlatform", () => {
  it("without secrets -> null, no network touched", async () => {
    const throwing: HttpClient = async () => {
      throw new Error("must not fetch without secrets");
    };
    expect(await registerMetaPlatform({}, "facebook", { http: throwing })).toBeNull();
    expect(await registerMetaPlatform({}, "instagram", { http: throwing })).toBeNull();
  });

  it("with secrets + mocked Graph -> a connected provider", async () => {
    const fb = await registerMetaPlatform(FULL_ENV, "facebook", {
      http: mockProviderHttp("fb-ok"),
    });
    expect(fb).not.toBeNull();
    expect(fb?.id).toBe("facebook");
    const ig = await registerMetaPlatform(FULL_ENV, "instagram", {
      http: mockProviderHttp("ig-ok"),
    });
    expect(ig).not.toBeNull();
    expect(ig?.id).toBe("instagram");
  });

  it("with secrets but a failing connect -> null, never throws", async () => {
    const failing: HttpClient = async () => cannedResponse(400, {
      error: { code: 190, message: "Error validating access token" },
    });
    expect(
      await registerMetaPlatform(FULL_ENV, "facebook", { http: failing }),
    ).toBeNull();
    expect(
      await registerMetaPlatform(FULL_ENV, "instagram", { http: failing }),
    ).toBeNull();
  });

  it("instagram without META_PAGE_ID -> null (the Page link cannot be checked)", async () => {
    const { META_PAGE_ID: _omit, ...envWithoutPage } = FULL_ENV;
    void _omit;
    expect(
      await registerMetaPlatform(envWithoutPage, "instagram", {
        http: mockProviderHttp("ig-ok"),
      }),
    ).toBeNull();
  });
});

describe("POST /meta/* routes", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function routeStubFetch() {
    const { fetchImpl } = stubFetch();
    return async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/rest/v1/platform_live_status")) {
        return jsonResponse(200, []);
      }
      return fetchImpl(url, init ?? {});
    };
  }

  const ENV: Env = {
    SUPABASE_URL,
    SUPABASE_SERVICE_ROLE_KEY: "service-key",
    ...FULL_ENV,
  };

  it("POST /meta/status returns the status body", async () => {
    vi.stubGlobal("fetch", routeStubFetch());
    const res = await worker.fetch(
      new Request("https://scheduler.test/meta/status", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer good-jwt",
        },
        body: JSON.stringify({ workspaceId: WS }),
      }),
      ENV,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; facebook: { ready: boolean } };
    expect(body.ok).toBe(true);
    expect(body.facebook.ready).toBe(true);
  });

  it("unknown platform -> 400, unknown action -> 400, missing workspaceId -> 400", async () => {
    vi.stubGlobal("fetch", routeStubFetch());
    const post = (path: string, payload: unknown) =>
      worker.fetch(
        new Request(`https://scheduler.test${path}`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: "Bearer good-jwt",
          },
          body: JSON.stringify(payload),
        }),
        ENV,
      );
    const badPlatform = await post("/meta/connect", {
      workspaceId: WS,
      platform: "myspace",
    });
    expect(badPlatform.status).toBe(400);
    expect(((await badPlatform.json()) as { code: string }).code).toBe(
      "unknown_platform",
    );
    const badAction = await post("/meta/bogus", { workspaceId: WS, platform: "facebook" });
    expect(badAction.status).toBe(400);
    const noWorkspace = await post("/meta/status", {});
    expect(noWorkspace.status).toBe(400);
  });
});
