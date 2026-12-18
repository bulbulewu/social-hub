// Shared base for the real platform adapters (Phase 3).
//
// A real adapter is constructed with credentials injected from the
// server side only (Worker secret / Supabase encrypted token ref).
// When NO credentials are supplied the adapter runs in DEMO mode: it
// answers from the recorded fixtures (src/fixtures.ts), is clearly
// labelled "ডেমো মোড" in the UI, and never touches a real platform.
// No app id, secret, key or token is ever hardcoded here.
//
// Common behaviour for all adapters:
//  - connect(): demo -> a demo account; live -> resolve the account via
//    the platform's own "who am I" endpoint (subclass hook).
//  - publish(): idempotent on PostInput.id (same key returns the
//    original result), refuses to publish while not connected, maps
//    HTTP failures to ProviderErrorKind.
//  - refreshToken(): demo -> extends the demo token; live -> subclass
//    hook (long-lived exchange / refresh_token grant).
//  - Token expiry: `needsReconnect` is true when the stored token has
//    expired and a refresh failed — the UI then shows "reconnect needed".

import {
  errorMessageFromBody,
  fetchHttpClient,
  type HttpClient,
  type HttpResponse,
} from "./http";
import { createFixtureClient } from "./fixtures";
import type {
  ConnectResult,
  DirectMessageInput,
  DirectMessageResult,
  FirstCommentInput,
  FirstCommentResult,
  PlatformId,
  PostInput,
  ProviderCapabilities,
  ProviderError,
  ProviderErrorKind,
  ProviderMetrics,
  PublishResult,
  RefreshResult,
  SocialProvider,
} from "./types";

export interface ProviderCredentials {
  /** User access token — server-side only, never logged, never in the client. */
  accessToken?: string;
  refreshToken?: string;
  /** Platform account id: Page id / IG user id / channel id / person URN id. */
  accountId?: string;
  /** ISO timestamp the access token expires at. */
  expiresAt?: string;
  /** OAuth client id of the USER's own developer app (env only). */
  clientId?: string;
  /** OAuth client secret — server-side only, never in the client.
   *  Needed for the refresh_token grant (YouTube) and the code exchange. */
  clientSecret?: string;
  /** AT Protocol (Bluesky) only: the account handle (identifier) for
   *  the createSession call. The app password lives in `appPassword`. */
  handle?: string;
  /** AT Protocol (Bluesky) only: the account's APP password (Settings
   *  → Privacy and Security → App Passwords) — never the main account
   *  password, server-side only, never in the client. */
  appPassword?: string;
  /** Instagram only: the Facebook Page id the IG Professional account
   *  is linked to. When set, Instagram connect() verifies the link
   *  (GET /{page-id}?fields=instagram_business_account,
   *  connected_instagram_account) and refuses an unlinked account. */
  pageId?: string;
  /** Instagram only: Page access token tried FIRST for the Page-link
   *  check above, with the IG accessToken as fallback. Graph omits
   *  the linkage fields for a token without instagram_basic — which
   *  the Page token does not carry and the IG system-user token
   *  does — so both tokens get a chance to prove the link. When
   *  unset, only accessToken is tried. Server-side only, never in
   *  the client. */
  pageAccessToken?: string;
  /** Google Business Profile only: the location resource name posts go
   *  to, e.g. "accounts/123/locations/456". When unset, the adapter
   *  discovers the first account + first location at connect time. */
  locationName?: string;
  /** Telegram only: the bot token from @BotFather. It goes in the Bot
   *  API URL path (never an Authorization header), server-side only. */
  botToken?: string;
  /** Telegram only: the target chat — "@channelusername" or a numeric
   *  chat id (private channels are negative, usually starting -100). */
  chatId?: string;
  /** Tumblr + Blogger only: the blog posts go to (name, hostname, or
   *  UUID for Tumblr; numeric blog id for Blogger). When unset, the
   *  adapter uses the first blog found at connect time. */
  blogId?: string;
  /** VK only: the wall posts go to — a community as a negative id
   *  ("-123456") or a person as a positive id ("123456"). When unset,
   *  posts go to the token owner's own wall. */
  ownerId?: string;
  /** Mastodon only: the instance domain the account lives on, e.g.
   *  "mastodon.social" (no scheme, no trailing slash). Mastodon is
   *  federated — every instance is its own API host, so there is no
   *  single default; when unset, live mode refuses to connect. */
  instance?: string;
  /** WooCommerce only: the store's base URL, e.g.
   *  "https://yourstore.com" (no trailing slash). Every store is its
   *  own API host, so there is no default; when unset, live mode
   *  refuses to connect. */
  storeUrl?: string;
  /** WooCommerce only: the REST API consumer key (ck_…) from
   *  WooCommerce → Settings → Advanced → REST API. Basic auth over
   *  HTTPS, server-side only. */
  consumerKey?: string;
  /** WooCommerce only: the REST API consumer secret (cs_…). */
  consumerSecret?: string;
  /** WooCommerce only: an existing product id to UPDATE instead of
   *  creating a new product (a "product update" announcement). When
   *  unset, every publish creates a new product. */
  productId?: string;
}

export interface BaseProviderOptions {
  http?: HttpClient;
  credentials?: ProviderCredentials;
  /** Force demo mode even when credentials are present (tests). */
  demoMode?: boolean;
  /** Injectable sleep (tests pass a no-op; IG polling defaults to 60s). */
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number): Promise<void> =>
  ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve();

export abstract class BaseProvider implements SocialProvider {
  readonly id: PlatformId;
  readonly capabilities: ProviderCapabilities;
  /** True while no real credentials are configured — demo fixtures only. */
  readonly demoMode: boolean;

  protected readonly http: HttpClient;
  protected readonly sleep: (ms: number) => Promise<void>;
  protected credentials: ProviderCredentials;
  protected connected = false;
  protected accountId: string | null = null;
  protected displayName: string | null = null;
  protected needsReconnectFlag = false;
  private readonly publishedByKey = new Map<string, PublishResult>();
  private readonly dmByKey = new Map<string, DirectMessageResult>();
  private readonly firstCommentByKey = new Map<string, FirstCommentResult>();

  constructor(
    id: PlatformId,
    capabilities: ProviderCapabilities,
    options: BaseProviderOptions = {},
  ) {
    this.id = id;
    this.capabilities = capabilities;
    this.credentials = options.credentials ?? {};
    this.demoMode =
      options.demoMode ?? !this.credentials.accessToken;
    this.http =
      options.http ??
      (this.demoMode ? createFixtureClient(id) : fetchHttpClient);
    this.sleep = options.sleep ?? defaultSleep;
  }

  /** True when the stored token is expired and refresh failed. */
  get needsReconnect(): boolean {
    return this.needsReconnectFlag;
  }

  /** True when the stored token has passed its expiry time. */
  get tokenExpired(): boolean {
    if (!this.credentials.expiresAt) return false;
    return new Date(this.credentials.expiresAt).getTime() <= Date.now();
  }

  /** Current credentials (a copy) — the scheduler Worker reads this
   *  after a successful refreshToken() so rotated refresh tokens
   *  (Tumblr, Pinterest, Bluesky) are persisted back to server-side
   *  storage instead of living only in memory. Never sent to the
   *  browser; the Worker stores it service-role-only. */
  get currentCredentials(): ProviderCredentials {
    return { ...this.credentials };
  }

  /** OAuth authorize URL for the user's own app, or null in demo mode
   *  (the UI then shows the setup steps instead of a Connect button). */
  beginOAuth(_redirectUri: string, _state?: string): string | null {
    return null;
  }

  async connect(): Promise<ConnectResult> {
    if (this.demoMode) {
      this.connected = true;
      this.accountId = `demo_${this.id}_account`;
      this.displayName = `Demo ${this.id} account`;
      return {
        ok: true,
        accountId: this.accountId,
        displayName: this.displayName,
      };
    }
    if (!this.credentials.accessToken) {
      return {
        ok: false,
        error: {
          kind: "auth",
          message: `${this.id}: no access token — connect with OAuth first (see Settings setup steps)`,
          permanent: true,
        },
      };
    }
    try {
      const account = await this.fetchAccount();
      this.connected = true;
      this.accountId = account.accountId;
      this.displayName = account.displayName;
      return { ok: true, accountId: this.accountId, displayName: this.displayName };
    } catch (err) {
      return { ok: false, error: this.toProviderError(err) };
    }
  }

  async refreshToken(): Promise<RefreshResult> {
    if (this.demoMode) {
      const expiresAt = new Date(Date.now() + 60 * 24 * 60 * 60 * 1000).toISOString();
      this.credentials = { ...this.credentials, expiresAt };
      this.needsReconnectFlag = false;
      return { ok: true, expiresAt };
    }
    if (!this.credentials.accessToken && !this.credentials.refreshToken) {
      this.needsReconnectFlag = true;
      return {
        ok: false,
        error: { kind: "auth", message: `${this.id}: no token to refresh — reconnect needed`, permanent: true },
      };
    }
    try {
      const expiresAt = await this.doRefreshToken();
      this.credentials = { ...this.credentials, expiresAt };
      this.needsReconnectFlag = false;
      return { ok: true, expiresAt };
    } catch (err) {
      this.needsReconnectFlag = true;
      return { ok: false, error: this.toProviderError(err) };
    }
  }

  async publish(post: PostInput): Promise<PublishResult> {
    const existing = this.publishedByKey.get(post.id);
    if (existing) return { ...existing };
    if (!this.connected) {
      return {
        ok: false,
        error: {
          kind: "auth",
          message: `${this.id}: not connected`,
          permanent: true,
        },
      };
    }
    if (this.tokenExpired) {
      const refreshed = await this.refreshToken();
      if (!refreshed.ok) {
        return {
          ok: false,
          error: {
            kind: "auth",
            message: `${this.id}: token expired — reconnect needed`,
            permanent: true,
          },
        };
      }
    }
    try {
      const result = await this.doPublish(post);
      if (result.ok) this.publishedByKey.set(post.id, result);
      return result;
    } catch (err) {
      return { ok: false, error: this.toProviderError(err) };
    }
  }

  async getMetrics(externalId: string): Promise<ProviderMetrics> {
    try {
      return await this.doGetMetrics(externalId);
    } catch {
      // Metrics are best-effort: a failed read must not fail a publish.
      return {
        externalId,
        reach: 0,
        impressions: 0,
        likes: 0,
        comments: 0,
        shares: 0,
        fetchedAt: new Date().toISOString(),
      };
    }
  }

  // -- Hooks for subclasses ----------------------------------------------

  /** Live-mode "who am I" lookup. Demo mode never calls this. */
  protected abstract fetchAccount(): Promise<{
    accountId: string;
    displayName: string;
  }>;

  protected abstract doPublish(post: PostInput): Promise<PublishResult>;

  protected abstract doGetMetrics(externalId: string): Promise<ProviderMetrics>;

  /** Live-mode token refresh. Returns the new expiry ISO timestamp. */
  protected async doRefreshToken(): Promise<string> {
    // Default: no refresh endpoint — the token is used until it expires
    // and the user reconnects (Meta long-lived tokens last 60 days).
    return new Date(Date.now() + 60 * 24 * 60 * 60 * 1000).toISOString();
  }

  /**
   * Shared Meta DM send (Phase 8, Comment-to-DM) for the Facebook and
   * Instagram adapters: POST /{account-id}/messages with
   * messaging_type=RESPONSE (reply inside the 24-hour window / a
   * private reply to a comment). Idempotent on dm.id. `graphHost` is
   * passed in because the Graph host constant lives in facebook.ts
   * (importing it here would be circular).
   */
  protected async doSendDirectMessage(
    dm: DirectMessageInput,
    graphHost: string,
  ): Promise<DirectMessageResult> {
    const cached = this.dmByKey.get(dm.id);
    if (cached) return { ...cached };
    if (!this.connected) {
      return {
        ok: false,
        error: { kind: "auth", message: `${this.id}: not connected`, permanent: true },
      };
    }
    const accountId = dm.accountId || this.accountId || this.credentials.accountId;
    if (!accountId) {
      return {
        ok: false,
        error: { kind: "validation", message: `${this.id}: no Page/account selected — connect first`, permanent: true },
      };
    }
    if (!dm.recipientId || !dm.text.trim()) {
      return {
        ok: false,
        error: { kind: "validation", message: `${this.id}: DM needs a recipient and non-empty text`, permanent: true },
      };
    }
    try {
      const { body } = await this.requestJson(`${graphHost}/${accountId}/messages`, {
        method: "POST",
        headers: this.authHeaders(),
        body: {
          recipient: { id: dm.recipientId },
          messaging_type: "RESPONSE",
          message: { text: dm.text },
        },
      });
      const result: DirectMessageResult = {
        ok: true,
        externalId: (body as { message_id?: string }).message_id,
        sentAt: new Date().toISOString(),
      };
      this.dmByKey.set(dm.id, result);
      return result;
    } catch (err) {
      return { ok: false, error: this.toProviderError(err) };
    }
  }

  /**
   * Shared first-comment runner (Phase C): idempotent on input.id,
   * refuses while not connected / without a published post id / with
   * empty text, maps failures through toProviderError. Subclasses
   * supply only the platform call (`post`), which returns the
   * platform comment id. A first-comment failure NEVER fails the
   * publish itself — the scheduler records it on the target row.
   */
  protected async doPostFirstComment(
    input: FirstCommentInput,
    post: (externalId: string, text: string) => Promise<string | undefined>,
  ): Promise<FirstCommentResult> {
    const cached = this.firstCommentByKey.get(input.id);
    if (cached) return { ...cached };
    if (!this.connected) {
      return {
        ok: false,
        error: { kind: "auth", message: `${this.id}: not connected`, permanent: true },
      };
    }
    if (!input.externalId || !input.text.trim()) {
      return {
        ok: false,
        error: {
          kind: "validation",
          message: `${this.id}: first comment needs a published post id and non-empty text`,
          permanent: true,
        },
      };
    }
    try {
      const externalId = await post(input.externalId, input.text.trim());
      const result: FirstCommentResult = {
        ok: true,
        externalId,
        postedAt: new Date().toISOString(),
      };
      this.firstCommentByKey.set(input.id, result);
      return result;
    } catch (err) {
      return { ok: false, error: this.toProviderError(err) };
    }
  }

  // -- HTTP helpers ---------------------------------------------------------

  protected authHeaders(extra: Record<string, string> = {}): Record<string, string> {
    const token = this.demoMode ? "demo-token" : this.credentials.accessToken;
    return { Authorization: `Bearer ${token}`, ...extra };
  }

  protected async requestJson(
    url: string,
    init: { method?: string; headers?: Record<string, string>; body?: unknown },
  ): Promise<{ status: number; body: unknown; headers: HttpResponse["headers"] }> {
    const res = await this.http(url, {
      method: init.method ?? "GET",
      headers: {
        ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(init.headers ?? {}),
      },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    });
    const text = await res.text();
    let body: unknown = text;
    try {
      body = text ? (JSON.parse(text) as unknown) : {};
    } catch {
      body = { message: text };
    }
    if (!res.ok) {
      throw httpError(res.status, errorMessageFromBody(body, `HTTP ${res.status}`), res);
    }
    return { status: res.status, body, headers: res.headers };
  }

  /** Raw request (resumable uploads need the Location header). */
  protected async requestRaw(
    url: string,
    init: { method?: string; headers?: Record<string, string>; body?: string | Uint8Array },
  ): Promise<HttpResponse> {
    const res = await this.http(url, {
      method: init?.method ?? "GET",
      headers: init?.headers,
      body: init?.body,
    });
    if (!res.ok) {
      const text = await res.text();
      let body: unknown = text;
      try {
        body = text ? (JSON.parse(text) as unknown) : {};
      } catch {
        body = { message: text };
      }
      throw httpError(res.status, errorMessageFromBody(body, `HTTP ${res.status}`), res);
    }
    return res;
  }

  protected toProviderError(err: unknown): ProviderError {
    if (err instanceof HttpFailure) {
      const kind = httpKind(err.status);
      return {
        kind,
        message: `${this.id}: ${err.message}`,
        retryAfterMs: err.retryAfterMs,
        permanent:
          kind === "validation" || kind === "auth" || kind === "not_supported",
      };
    }
    if (err instanceof Error) {
      return { kind: "unknown", message: `${this.id}: ${err.message}` };
    }
    return { kind: "unknown", message: `${this.id}: unknown error` };
  }

  protected notConnectedResult(): PublishResult {
    return {
      ok: false,
      error: { kind: "auth", message: `${this.id}: not connected`, permanent: true },
    };
  }

  protected validationResult(message: string): PublishResult {
    return {
      ok: false,
      error: { kind: "validation", message: `${this.id}: ${message}`, permanent: true },
    };
  }
}

export class HttpFailure extends Error {
  readonly status: number;
  readonly retryAfterMs?: number;
  constructor(status: number, message: string, retryAfterMs?: number) {
    super(message);
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

function httpError(
  status: number,
  message: string,
  res: HttpResponse,
): HttpFailure {
  const retryAfter = res.headers.get("retry-after");
  const retryAfterMs = retryAfter
    ? Number(retryAfter) * 1000
    : undefined;
  return new HttpFailure(status, message, retryAfterMs);
}

function httpKind(status: number): ProviderErrorKind {
  if (status === 401 || status === 403) return "auth";
  if (status === 429) return "rate_limited";
  if (status >= 400 && status < 500) return "validation";
  if (status >= 500) return "transient";
  return "unknown";
}
