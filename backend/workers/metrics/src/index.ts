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
//     keyword listening (YouTube search.list). Without it no YouTube
//     mention is ever fetched. Bluesky listening needs no key: its
//     public AppView searchPosts endpoint is wired unconditionally.
//   ALLOW_MOCK_METRICS=true — ONLY for local testing (MockProvider).
//     Without it the Worker registers NO providers and fetches nothing.
//
// Phase 11: the metrics job itself covers all 17 platforms — a
// target whose platform has no per-post endpoint (or Reddit, always)
// reports `unavailable` with the reason, and live-capable targets
// fetch through their adapter's official endpoint. What this entry
// point does NOT do yet is register LIVE providers: live tokens live
// in Supabase (platform_oauth_tokens) behind the scheduler Worker's
// token loader (loadPlatformTokens / connectPlatformProvider), and
// duplicating that loader here would drift. Until that loader is
// shared, live runs register no providers — targets report "no
// provider registered" instead of ever storing demo-fixture numbers
// as live metrics. ALLOW_MOCK_METRICS covers local testing with the
// full 17-platform mock registry.
//
// NOT DEPLOYED: no Cloudflare account exists.
//   pnpm --filter @social-hub/metrics-worker test
import { createDefaultRegistry, ProviderRegistry } from "@social-hub/providers";
import {
  createBlueskyMentionFetcher,
  createYouTubeMentionFetcher,
  runMetricsJob,
  type MetricsReport,
} from "./metrics";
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
  // Mention fetching, per platform (official endpoints only):
  // YouTube is key-gated, Bluesky is public (no key). Mastodon,
  // Threads, VK and Vimeo also have official search endpoints, but
  // their fetchers need the user's connected token — they stay
  // unwired until the scheduler's token loader is shared (see the
  // header note); their monitors stay paused, never scraped.
  const fetchYouTube = createYouTubeMentionFetcher(env.YOUTUBE_API_KEY);
  const fetchBluesky = createBlueskyMentionFetcher();
  return runMetricsJob(store, registry, {
    dryRun,
    fetchMentions: async (platform, keyword) => {
      if (platform === "youtube") return fetchYouTube(keyword);
      if (platform === "bluesky") return fetchBluesky(keyword);
      return [];
    },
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
