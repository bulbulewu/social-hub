// Cloudflare Worker entry — nightly metrics + listening (Phase 9).
//
// Cron Trigger (wrangler.toml): every night 02:00 UTC. Also exposes a
// manual POST /run endpoint (?dry_run=1 to simulate).
//
// SECRETS (Worker secrets only — never in the repo):
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY — the Supabase project.
//   METRICS_SECRET — Bearer token for POST /run. Without it, /run only
//     answers dry-run requests (live runs need the secret).
//   YOUTUBE_API_KEY — optional; the user's own Google Cloud key for
//     keyword listening (YouTube search.list). Without it no mention
//     is ever fetched.
//   ALLOW_MOCK_METRICS=true — ONLY for local testing (MockProvider).
//     Without it the Worker registers NO providers and fetches nothing.
//
// NOT DEPLOYED: no Cloudflare account exists.
//   pnpm --filter @social-hub/metrics-worker test
import { createDefaultRegistry, ProviderRegistry } from "@social-hub/providers";
import { createYouTubeMentionFetcher, runMetricsJob, type MetricsReport } from "./metrics";
import { SupabaseMetricsStore } from "./supabaseStore";

export interface Env {
  SUPABASE_URL?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
  METRICS_SECRET?: string;
  YOUTUBE_API_KEY?: string;
  ALLOW_MOCK_METRICS?: string;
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

async function runOnce(env: Env, dryRun: boolean): Promise<MetricsReport> {
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
    throw new Error(
      "Metrics worker is not configured: set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY as Worker secrets.",
    );
  }
  const store = new SupabaseMetricsStore(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);
  const registry: ProviderRegistry =
    env.ALLOW_MOCK_METRICS === "true" ? createDefaultRegistry() : new ProviderRegistry();
  return runMetricsJob(store, registry, {
    dryRun,
    fetchYouTubeMentions: createYouTubeMentionFetcher(env.YOUTUBE_API_KEY),
  });
}

export default {
  async scheduled(_event: ScheduledEvent, env: Env, ctx: ExecutionContext): Promise<void> {
    const dryRun = env.DRY_RUN === "true";
    ctx.waitUntil(
      runOnce(env, dryRun).catch((err: unknown) => {
        console.error("metrics job failed:", err instanceof Error ? err.message : err);
      }),
    );
  },

  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (request.method !== "POST" || url.pathname !== "/run") {
      return json({ error: "Use POST /run (add ?dry_run=1 to simulate)." }, 404);
    }
    const dryRun = url.searchParams.get("dry_run") === "1";
    if (env.METRICS_SECRET) {
      const auth = request.headers.get("Authorization") ?? "";
      if (auth !== `Bearer ${env.METRICS_SECRET}`) {
        return json({ error: "unauthorized" }, 401);
      }
    } else if (!dryRun) {
      // No secret configured: only dry runs are allowed, so a live run
      // can never be triggered by anyone who finds the URL.
      return json({ error: "METRICS_SECRET is not configured — only ?dry_run=1 is allowed" }, 401);
    }
    try {
      const report = await runOnce(env, dryRun);
      return json(report);
    } catch (err) {
      return json({ error: err instanceof Error ? err.message : "metrics job failed" }, 500);
    }
  },
};
