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
//
// Minimal Worker types are declared locally so this package needs no
// @cloudflare/workers-types dependency.
import { createDefaultRegistry, ProviderRegistry } from "@social-hub/providers";
import { runScheduler, type SchedulerReport } from "./scheduler";
import { SupabaseStore } from "./supabaseStore";

export interface Env {
  SUPABASE_URL?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
  SCHEDULER_SECRET?: string;
  ALLOW_MOCK_PUBLISH?: string;
  DRY_RUN?: string;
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

async function runOnce(env: Env, dryRun: boolean): Promise<SchedulerReport> {
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
    throw new Error(
      "Scheduler is not configured: set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY as Worker secrets.",
    );
  }
  const store = new SupabaseStore(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);
  // No real providers exist yet (Phase 3). Mock providers are only
  // allowed when explicitly enabled for testing — otherwise the run
  // skips every due post and publishes nothing.
  const registry: ProviderRegistry =
    env.ALLOW_MOCK_PUBLISH === "true"
      ? createDefaultRegistry()
      : new ProviderRegistry();
  return runScheduler(store, registry, { dryRun });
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
