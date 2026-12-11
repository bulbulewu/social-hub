// Cloudflare Worker entry — scheduler (Phase 2, Prompt 2.3).
//
// Cron Trigger (wrangler.toml): every minute. Also exposes a manual
// POST /run endpoint for testing (?dry_run=1 to simulate).
//
// SECRETS (Worker secrets only — never in the repo):
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY — the Supabase project.
//   SCHEDULER_SECRET — optional Bearer token for the manual /run route.
//   ALLOW_MOCK_PUBLISH=true — ONLY for local testing: lets the Worker
//     publish through MockProvider. Without it the Worker has NO
//     providers registered, so it skips every due post and changes
//     nothing. Real providers land in Phase 3.
//   YOUTUBE_CLIENT_ID, YOUTUBE_CLIENT_SECRET — the user's own Google
//     OAuth client (YouTube publishing AND Blogger publishing): the
//     callback endpoint exchanges the authorization code, and runOnce
//     registers a real YouTubeProvider per connected channel (see
//     youtubeOAuth.ts) and a real BloggerSocialProvider per connected
//     Blogger blog (see platformOAuth.ts — the same client, Blogger
//     API v3 scope, no separate Blogger secrets).
//   YOUTUBE_API_KEY — the user's own Google Cloud key for the
//     YouTube Data API: POST /growth/youtube/preview resolves a
//     handle / channel URL / channel id to public stats (see
//     growthPreview.ts, v0.2.7 Growth section).
//   11-platform connect (platformOAuth.ts): TUMBLR_CLIENT_ID /
//     TUMBLR_CLIENT_SECRET, PINTEREST_CLIENT_SECRET (+ optional
//     PINTEREST_CLIENT_ID), VK_CLIENT_SECRET (+ optional VK_CLIENT_ID),
//     VIMEO_CLIENT_ID / VIMEO_CLIENT_SECRET, GOOGLE_BUSINESS_CLIENT_ID /
//     GOOGLE_BUSINESS_CLIENT_SECRET, THREADS_CLIENT_ID /
//     THREADS_APP_SECRET. POST /oauth/:platform/callback exchanges the
//     code and POST /oauth/:platform/verify checks typed credentials;
//     both store server-side in platform_oauth_tokens (migration 0009)
//     and runOnce registers a real provider per connected account.
//
// Minimal Worker types are declared locally so this package needs no
// @cloudflare/workers-types dependency.
import { createDefaultRegistry, ProviderRegistry } from "@social-hub/providers";
import { createWebhookNotifier } from "@social-hub/core";
import { runScheduler, type SchedulerReport } from "./scheduler";
import { SupabaseStore } from "./supabaseStore";
import { activateDueQueues } from "./queues";
import { handleWebhookTest } from "./webhookTest";
import {
  connectYouTubeProvider,
  handleYouTubeOAuthCallback,
  loadYouTubeTokens,
} from "./youtubeOAuth";
import { handleYouTubeGrowthPreview } from "./growthPreview";
import {
  getMetaStatus,
  handleMetaConnect,
  handleMetaLive,
  handleMetaTestPost,
  isMetaPlatform,
  registerMetaPlatform,
} from "./meta";
import {
  CONNECT_PLATFORMS,
  connectPlatformProvider,
  handlePlatformOAuthCallback,
  handlePlatformVerify,
  isOAuthPlatform,
  isVerifyPlatform,
  loadPlatformTokens,
  type ConnectPlatformId,
} from "./platformOAuth";

export interface Env {
  SUPABASE_URL?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
  SCHEDULER_SECRET?: string;
  ALLOW_MOCK_PUBLISH?: string;
  DRY_RUN?: string;
  YOUTUBE_CLIENT_ID?: string;
  YOUTUBE_CLIENT_SECRET?: string;
  YOUTUBE_API_KEY?: string;
  // 10-platform connect (platformOAuth.ts). Client ids are public
  // (VITE_ vars in the web app); the Worker takes them as secrets
  // when set, and otherwise the callback body may carry `clientId`.
  TUMBLR_CLIENT_ID?: string;
  TUMBLR_CLIENT_SECRET?: string;
  PINTEREST_CLIENT_ID?: string;
  PINTEREST_CLIENT_SECRET?: string;
  VK_CLIENT_ID?: string;
  VK_CLIENT_SECRET?: string;
  VIMEO_CLIENT_ID?: string;
  VIMEO_CLIENT_SECRET?: string;
  GOOGLE_BUSINESS_CLIENT_ID?: string;
  GOOGLE_BUSINESS_CLIENT_SECRET?: string;
  THREADS_CLIENT_ID?: string;
  THREADS_APP_SECRET?: string;
  // Meta Graph API (meta.ts, Workstream B). The user's own Meta app:
  // the Page token + IG token are long-lived server tokens — they
  // live ONLY as Worker secrets, never in the browser or repo. No
  // Meta app exists yet (developer phone verification in progress),
  // so these are unset until the user supplies them.
  META_APP_ID?: string;
  META_APP_SECRET?: string;
  META_PAGE_ID?: string;
  META_PAGE_ACCESS_TOKEN?: string;
  META_IG_USER_ID?: string;
  META_IG_ACCESS_TOKEN?: string;
}

interface ScheduledEvent {
  cron: string;
  scheduledTime: number;
}

interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
}

function json(body: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { "Content-Type": "application/json", ...extraHeaders },
  });
}

// CORS — the web app POSTs to this Worker cross-origin
// (vercel.app -> workers.dev) with Content-Type: application/json and
// an Authorization header, so the browser sends a preflight OPTIONS.
// Without these headers the preflight fails and fetch throws, which
// the web app reports as a bare "network" error (bug 2026-11-30:
// the YouTube callback died this way even though the Worker was live).
// Only the app's own origins are ever reflected; anything else gets
// no Access-Control-Allow-Origin header.
const ALLOWED_ORIGINS = new Set([
  "https://social-hub-murex-psi.vercel.app",
  "http://localhost:3000",
  "http://localhost:5173",
]);

function corsHeaders(request: Request): Record<string, string> {
  const origin = request.headers.get("Origin");
  if (!origin || !ALLOWED_ORIGINS.has(origin)) return {};
  return { "Access-Control-Allow-Origin": origin, Vary: "Origin" };
}

function corsPreflight(request: Request): Response | null {
  if (request.method !== "OPTIONS") return null;
  const cors = corsHeaders(request);
  if (!cors["Access-Control-Allow-Origin"]) {
    return new Response(null, { status: 204 });
  }
  return new Response(null, {
    status: 204,
    headers: {
      ...cors,
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization",
      "Access-Control-Max-Age": "86400",
    },
  });
}

export async function runOnce(env: Env, dryRun: boolean): Promise<SchedulerReport> {
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
    throw new Error(
      "Scheduler is not configured: set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY as Worker secrets.",
    );
  }
  const store = new SupabaseStore(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);
  // Content queues (Phase 11) drain BEFORE the provider registry is
  // built: a queue's next item becomes an ordinary scheduled post, so
  // buildRegistry's due peek sees it and registers that platform's
  // provider. Otherwise the item would be skipped for "no provider"
  // in this run and only publish a minute later. In dry-run mode no
  // pre-drain happens — runScheduler reports the would-be drain.
  const now = new Date();
  const preActivated = dryRun
    ? undefined
    : (await activateDueQueues(store, { now: () => now })).activated;
  const registry = await buildRegistry(env, store);
  // Outbound webhooks (Phase 11, migration 0017): post.published /
  // post.failed are dispatched per workspace after each post rolls
  // up. A webhook failure never fails the publish (see scheduler.ts).
  const webhooks = createWebhookNotifier(store, { baseDelayMs: 500 });
  return runScheduler(store, registry, {
    dryRun,
    queueStore: store,
    ...(preActivated ? { preActivated } : {}),
    now: () => now,
    webhooks,
  });
}

/**
 * Registry for one run.
 *
 * Mock providers only when ALLOW_MOCK_PUBLISH is set (local testing).
 * Otherwise a real provider is registered per connected account — but
 * only when a target for that platform is actually due: connecting
 * costs a platform call per run, so empty minutes must not burn
 * quota / rate limits (the YouTube pattern). A platform whose tokens
 * cannot load or connect simply stays unregistered, so its targets
 * stay pending (never failed for our own token problem). One
 * platform's failure never blocks the others.
 */
export async function buildRegistry(
  env: Env,
  store: SupabaseStore,
): Promise<ProviderRegistry> {
  if (env.ALLOW_MOCK_PUBLISH === "true") {
    // Local testing only: mocks must be connected first, exactly like
    // the scheduler harness does (MockProvider refuses to publish
    // while not connected).
    const registry = createDefaultRegistry();
    for (const provider of registry.list()) await provider.connect();
    return registry;
  }
  const registry = new ProviderRegistry();
  let due: { platform: string; workspaceId: string }[] = [];
  try {
    due = await store.listDue(new Date().toISOString());
    // Kill switch (Phase 11): never connect a provider for a paused
    // workspace — no wasted quota or rate limit. This is only an
    // optimisation: runScheduler re-checks the flag and is the real
    // gate, so a failure here fails open to the old behaviour.
    try {
      const paused = new Set(await store.listPausedWorkspaceIds());
      due = due.filter((t) => !paused.has(t.workspaceId));
    } catch {
      // Fall through with the unfiltered peek; runScheduler still skips.
    }
  } catch (err) {
    console.error(
      "scheduler: due peek failed:",
      err instanceof Error ? err.message : err,
    );
    return registry;
  }
  const duePlatforms = new Set(due.map((t) => t.platform));
  // YouTube — unchanged (see youtubeOAuth.ts).
  if (duePlatforms.has("youtube")) {
    try {
      const tokens = await loadYouTubeTokens(env);
      for (const token of tokens.values()) {
        const provider = await connectYouTubeProvider(env, token).catch(() => null);
        if (provider) {
          registry.register(provider);
        } else {
          console.error(
            `scheduler: YouTube channel ${token.channelId} could not connect — its targets stay pending`,
          );
        }
      }
    } catch (err) {
      console.error(
        "scheduler: could not load YouTube tokens:",
        err instanceof Error ? err.message : err,
      );
    }
  }
  // The Phase 10 platforms + X — same pattern, one platform at a time.
  for (const platform of CONNECT_PLATFORMS) {
    if (!duePlatforms.has(platform)) continue;
    await registerPlatform(env, registry, platform);
  }
  // Meta (Facebook Page + Instagram, Workstream B): server-token
  // providers from Worker env only (see meta.ts). A platform whose
  // provider cannot connect stays unregistered, so its targets stay
  // pending — never failed for our own token problem.
  for (const platform of ["facebook", "instagram"] as const) {
    if (!duePlatforms.has(platform)) continue;
    const provider = await registerMetaPlatform(env, platform).catch(() => null);
    if (provider) {
      registry.register(provider);
    } else {
      console.error(
        `scheduler: meta ${platform} could not connect — its targets stay pending`,
      );
    }
  }
  return registry;
}

async function registerPlatform(
  env: Env,
  registry: ProviderRegistry,
  platform: ConnectPlatformId,
): Promise<void> {
  let tokens;
  try {
    tokens = await loadPlatformTokens(env, platform);
  } catch (err) {
    console.error(
      `scheduler: could not load ${platform} tokens:`,
      err instanceof Error ? err.message : err,
    );
    return;
  }
  for (const token of tokens.values()) {
    const provider = await connectPlatformProvider(env, platform, token).catch(
      () => null,
    );
    if (provider) {
      registry.register(provider);
    } else {
      console.error(
        `scheduler: ${platform} account ${token.accountId} could not connect — its targets stay pending`,
      );
    }
  }
}

export default {
  async scheduled(
    _event: ScheduledEvent,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<void> {
    const dryRun = env.DRY_RUN === "true";
    ctx.waitUntil(
      runOnce(env, dryRun).catch((err: unknown) => {
        // Never crash the cron: log and let the next minute retry.
        console.error("scheduler failed:", err instanceof Error ? err.message : err);
      }),
    );
  },

  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const cors = corsHeaders(request);
    // CORS preflight for the browser (see corsPreflight above).
    const preflight = corsPreflight(request);
    if (preflight) return preflight;
    // YouTube OAuth callback (web app posts the ?code= here with the
    // user's Supabase JWT — see youtubeOAuth.ts). The refresh token is
    // stored server-side and never returned to the browser.
    if (request.method === "POST" && url.pathname === "/oauth/youtube/callback") {
      let body: unknown;
      try {
        body = await request.json();
      } catch {
        return json({ error: "invalid JSON body" }, 400, cors);
      }
      const { code, workspaceId } = (body ?? {}) as {
        code?: unknown;
        workspaceId?: unknown;
      };
      if (
        typeof code !== "string" ||
        !code ||
        typeof workspaceId !== "string" ||
        !workspaceId
      ) {
        return json({ error: "code and workspaceId are required" }, 400, cors);
      }
      const result = await handleYouTubeOAuthCallback(env, {
        code,
        workspaceId,
        authHeader: request.headers.get("Authorization"),
      });
      return json(result.body, result.status, cors);
    }
    // YouTube Growth preview (v0.2.7, growthPreview.ts). POST
    // /growth/youtube/preview — {workspaceId, input} + the user's
    // Supabase JWT -> public channel stats, or {error}. Same auth
    // pattern as the OAuth callback above (JWT -> /auth/v1/user ->
    // workspace membership).
    if (request.method === "POST" && url.pathname === "/growth/youtube/preview") {
      let body: unknown;
      try {
        body = await request.json();
      } catch {
        return json({ error: "invalid JSON body" }, 400, cors);
      }
      const { workspaceId, input } = (body ?? {}) as {
        workspaceId?: unknown;
        input?: unknown;
      };
      if (
        typeof workspaceId !== "string" ||
        !workspaceId ||
        typeof input !== "string" ||
        !input
      ) {
        return json({ error: "workspaceId and input are required" }, 400, cors);
      }
      const result = await handleYouTubeGrowthPreview(env, {
        workspaceId,
        input,
        authHeader: request.headers.get("Authorization"),
      });
      return json(result.body, result.status, cors);
    }
    // 10-platform OAuth callback + token verify (platformOAuth.ts).
    // POST /oauth/:platform/callback — {code, workspaceId} (+ optional
    // public `clientId` for Pinterest/VK/X/TikTok, + PKCE `codeVerifier` for
    // X and TikTok) + Bearer JWT ->
    // {ok:true, accountName, displayName, accountId} or {error, code}.
    // POST /oauth/:platform/verify — {workspaceId, credentials} +
    // Bearer JWT -> {ok:true, displayName, accountName, accountId} or
    // {error, code}. Unknown platform -> 400. Tokens/credentials are
    // stored server-side and never appear in a response.
    if (request.method === "POST" && url.pathname.startsWith("/oauth/")) {
      const parts = url.pathname.split("/");
      const platform = parts[2] ?? "";
      const action = parts[3] ?? "";
      if (action === "callback" && isOAuthPlatform(platform)) {
        let body: unknown;
        try {
          body = await request.json();
        } catch {
          return json({ error: "invalid JSON body" }, 400, cors);
        }
        const { code, workspaceId, clientId, codeVerifier } = (body ?? {}) as {
          code?: unknown;
          workspaceId?: unknown;
          clientId?: unknown;
          codeVerifier?: unknown;
        };
        if (
          typeof code !== "string" ||
          !code ||
          typeof workspaceId !== "string" ||
          !workspaceId
        ) {
          return json({ error: "code and workspaceId are required" }, 400, cors);
        }
        const result = await handlePlatformOAuthCallback(env, platform, {
          code,
          workspaceId,
          authHeader: request.headers.get("Authorization"),
          ...(typeof clientId === "string" && clientId
            ? { clientId }
            : {}),
          ...(typeof codeVerifier === "string" && codeVerifier
            ? { codeVerifier }
            : {}),
        });
        return json(result.body, result.status, cors);
      }
      if (action === "verify" && isVerifyPlatform(platform)) {
        let body: unknown;
        try {
          body = await request.json();
        } catch {
          return json({ error: "invalid JSON body" }, 400, cors);
        }
        const { workspaceId, credentials } = (body ?? {}) as {
          workspaceId?: unknown;
          credentials?: unknown;
        };
        if (
          typeof workspaceId !== "string" ||
          !workspaceId ||
          !credentials ||
          typeof credentials !== "object"
        ) {
          return json(
            { error: "workspaceId and credentials are required" },
            400,
            cors,
          );
        }
        const result = await handlePlatformVerify(env, platform, {
          workspaceId,
          credentials: credentials as Record<string, unknown>,
          authHeader: request.headers.get("Authorization"),
        });
        return json(result.body, result.status, cors);
      }
      return json(
        { error: `unknown platform or action: ${platform}/${action}`, code: "unknown_platform" },
        400,
        cors,
      );
    }
    // Outbound webhooks — test send (Phase 11). POST /webhooks/test
    // — {subscriptionId, workspaceId} + Bearer Supabase JWT ->
    // {ok, httpStatus, attempts} or {error}. The Worker signs the
    // test event with the stored secret and logs the attempt; the
    // browser never sees the secret.
    if (request.method === "POST" && url.pathname === "/webhooks/test") {
      let body: unknown;
      try {
        body = await request.json();
      } catch {
        return json({ error: "invalid JSON body" }, 400, cors);
      }
      const { subscriptionId, workspaceId } = (body ?? {}) as {
        subscriptionId?: unknown;
        workspaceId?: unknown;
      };
      if (
        typeof subscriptionId !== "string" ||
        !subscriptionId ||
        typeof workspaceId !== "string" ||
        !workspaceId
      ) {
        return json({ error: "subscriptionId and workspaceId are required" }, 400, cors);
      }
      if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
        return json({ error: "Supabase is not configured" }, 500, cors);
      }
      const store = new SupabaseStore(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);
      const result = await handleWebhookTest(
        env,
        {
          subscriptionId,
          workspaceId,
          authHeader: request.headers.get("Authorization"),
        },
        { store },
      );
      return json(result.body, result.status, cors);
    }
    // Meta Graph API (meta.ts, Workstream B).
    // POST /meta/status — {workspaceId} + Bearer JWT ->
    //   {ok, meta: {booleans only}, facebook: {...}, instagram: {...}}.
    // POST /meta/connect — {workspaceId, platform} + Bearer JWT ->
    //   {ok, displayName} or {error, code} (setup_incomplete /
    //   token_expired / not_professional / not_linked).
    // POST /meta/test-post — {workspaceId, platform} + Bearer JWT ->
    //   {ok, externalId, url?} or {error} (publishes one real test post).
    // POST /meta/live — {workspaceId, platform, live} + Bearer JWT ->
    //   {ok, liveEnabled} or {error, code: "not_verified"}.
    // Unknown platform -> 400. Tokens are never returned.
    if (request.method === "POST" && url.pathname.startsWith("/meta/")) {
      const action = url.pathname.slice("/meta/".length);
      let body: unknown;
      try {
        body = await request.json();
      } catch {
        return json({ error: "invalid JSON body" }, 400, cors);
      }
      const { workspaceId, platform, live } = (body ?? {}) as {
        workspaceId?: unknown;
        platform?: unknown;
        live?: unknown;
      };
      if (typeof workspaceId !== "string" || !workspaceId) {
        return json({ error: "workspaceId is required" }, 400, cors);
      }
      const authHeader = request.headers.get("Authorization");
      if (action === "status") {
        const result = await getMetaStatus(env, { workspaceId, authHeader });
        return json(result.body, result.status, cors);
      }
      if (typeof platform !== "string" || !isMetaPlatform(platform)) {
        return json(
          { error: `unknown platform: ${String(platform ?? "")}`, code: "unknown_platform" },
          400,
          cors,
        );
      }
      if (action === "connect") {
        const result = await handleMetaConnect(env, {
          workspaceId,
          platform,
          authHeader,
        });
        return json(result.body, result.status, cors);
      }
      if (action === "test-post") {
        const result = await handleMetaTestPost(env, {
          workspaceId,
          platform,
          authHeader,
        });
        return json(result.body, result.status, cors);
      }
      if (action === "live") {
        if (typeof live !== "boolean") {
          return json({ error: "live is required (true/false)" }, 400, cors);
        }
        const result = await handleMetaLive(env, {
          workspaceId,
          platform,
          live,
          authHeader,
        });
        return json(result.body, result.status, cors);
      }
      return json(
        { error: `unknown meta action: ${action}`, code: "unknown_platform" },
        400,
        cors,
      );
    }
    if (request.method !== "POST" || url.pathname !== "/run") {
      return json({ error: "Use POST /run (add ?dry_run=1 to simulate)." }, 404, cors);
    }
    if (env.SCHEDULER_SECRET) {
      const auth = request.headers.get("Authorization") ?? "";
      if (auth !== `Bearer ${env.SCHEDULER_SECRET}`) {
        return json({ error: "unauthorized" }, 401, cors);
      }
    } else if (url.searchParams.get("dry_run") !== "1") {
      // No secret configured: only dry runs are allowed, so a live run
      // can never be triggered by anyone who finds the URL. (Phase 9
      // security fix — see docs/SECURITY.md.)
      return json({ error: "SCHEDULER_SECRET is not configured — only ?dry_run=1 is allowed" }, 401, cors);
    }
    try {
      const report = await runOnce(env, url.searchParams.get("dry_run") === "1");
      return json(report, 200, cors);
    } catch (err) {
      return json(
        { error: err instanceof Error ? err.message : "scheduler failed" },
        500,
        cors,
      );
    }
  },
};
