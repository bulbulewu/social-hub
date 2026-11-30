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
//     OAuth client (YouTube publishing): the callback endpoint exchanges
//     the authorization code, and runOnce registers a real
//     YouTubeProvider per connected channel (see youtubeOAuth.ts).
//
// Minimal Worker types are declared locally so this package needs no
// @cloudflare/workers-types dependency.
import { createDefaultRegistry, ProviderRegistry } from "@social-hub/providers";
import { runScheduler, type SchedulerReport } from "./scheduler";
import { SupabaseStore } from "./supabaseStore";
import {
  connectYouTubeProvider,
  handleYouTubeOAuthCallback,
  loadYouTubeTokens,
} from "./youtubeOAuth";

export interface Env {
  SUPABASE_URL?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
  SCHEDULER_SECRET?: string;
  ALLOW_MOCK_PUBLISH?: string;
  DRY_RUN?: string;
  YOUTUBE_CLIENT_ID?: string;
  YOUTUBE_CLIENT_SECRET?: string;
}

interface ScheduledEvent {
  cron: string;
  scheduledTime: number;
}

interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

export async function runOnce(env: Env, dryRun: boolean): Promise<SchedulerReport> {
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
    throw new Error(
      "Scheduler is not configured: set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY as Worker secrets.",
    );
  }
  const store = new SupabaseStore(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);
  const registry = await buildRegistry(env, store);
  return runScheduler(store, registry, { dryRun });
}

/**
 * Registry for one run.
 *
 * Mock providers only when ALLOW_MOCK_PUBLISH is set (local testing).
 * Otherwise a real YouTubeProvider is registered per connected channel —
 * but only when a YouTube target is actually due: connect() costs 1
 * YouTube unit per run, so empty minutes must not burn quota. A channel
 * whose token cannot be refreshed simply stays unregistered, so its
 * targets stay pending (never failed for our own token problem).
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
  let due: { platform: string }[] = [];
  try {
    due = await store.listDue(new Date().toISOString());
  } catch (err) {
    console.error(
      "scheduler: due peek failed:",
      err instanceof Error ? err.message : err,
    );
    return registry;
  }
  if (!due.some((t) => t.platform === "youtube")) return registry;
  let tokens;
  try {
    tokens = await loadYouTubeTokens(env);
  } catch (err) {
    console.error(
      "scheduler: could not load YouTube tokens:",
      err instanceof Error ? err.message : err,
    );
    return registry;
  }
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
  return registry;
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
    // YouTube OAuth callback (web app posts the ?code= here with the
    // user's Supabase JWT — see youtubeOAuth.ts). The refresh token is
    // stored server-side and never returned to the browser.
    if (request.method === "POST" && url.pathname === "/oauth/youtube/callback") {
      let body: unknown;
      try {
        body = await request.json();
      } catch {
        return json({ error: "invalid JSON body" }, 400);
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
        return json({ error: "code and workspaceId are required" }, 400);
      }
      const result = await handleYouTubeOAuthCallback(env, {
        code,
        workspaceId,
        authHeader: request.headers.get("Authorization"),
      });
      return json(result.body, result.status);
    }
    if (request.method !== "POST" || url.pathname !== "/run") {
      return json({ error: "Use POST /run (add ?dry_run=1 to simulate)." }, 404);
    }
    if (env.SCHEDULER_SECRET) {
      const auth = request.headers.get("Authorization") ?? "";
      if (auth !== `Bearer ${env.SCHEDULER_SECRET}`) {
        return json({ error: "unauthorized" }, 401);
      }
    } else if (url.searchParams.get("dry_run") !== "1") {
      // No secret configured: only dry runs are allowed, so a live run
      // can never be triggered by anyone who finds the URL. (Phase 9
      // security fix — see docs/SECURITY.md.)
      return json({ error: "SCHEDULER_SECRET is not configured — only ?dry_run=1 is allowed" }, 401);
    }
    try {
      const report = await runOnce(env, url.searchParams.get("dry_run") === "1");
      return json(report);
    } catch (err) {
      return json(
        { error: err instanceof Error ? err.message : "scheduler failed" },
        500,
      );
    }
  },
};
