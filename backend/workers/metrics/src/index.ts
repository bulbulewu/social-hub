// Cloudflare Worker entry — nightly metrics + listening (Phase 9),
// plus scheduled report delivery (Phase 11).
//
// Cron Trigger (wrangler.toml): every night 02:00 UTC. Also exposes a
// manual POST /run endpoint (?dry_run=1 to simulate) and POST
// /run-reports for scheduled reports (same auth), plus POST
// /run-growth for the YouTube Growth job (same auth; ?dry_run=1
// reads only — Data API + Supabase reads, no writes).
//
// SECRETS (Worker secrets only — never in the repo):
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY — the Supabase project.
//   METRICS_SECRET — Bearer token for POST /run and POST /run-reports.
//     Without it, both endpoints only answer dry-run requests (live
//     runs need the secret).
//   YOUTUBE_API_KEY — optional; the user's own Google Cloud key for
//     keyword listening (YouTube search.list). Without it no YouTube
//     mention is ever fetched. Bluesky listening needs no key: its
//     public AppView searchPosts endpoint is wired unconditionally.
//     The same key also drives the YouTube Growth job (growth.ts,
//     v0.2.7): without it the growth job is skipped, never failed.
//   YOUTUBE_CLIENT_ID / YOUTUBE_CLIENT_SECRET — the user's own
//     Google OAuth client: the Growth job refreshes a tracked
//     channel's owner token through YouTubeProvider to read the
//     Analytics API (watch hours + per-video 28d stats). A failed
//     refresh degrades that channel to public stats only.
//   RESEND_API_KEY — optional; the user's own Resend key for emailed
//     reports. WITHOUT it, email schedules are archived only and
//     recorded as "email_not_configured" — nothing is ever sent.
//   REPORT_FROM_EMAIL — optional; the From address on report emails
//     (default: reports@socialhub.local — set a verified sender in
//     Resend before enabling email delivery).
//   ALLOW_MOCK_METRICS=true — ONLY for local testing (MockProvider).
//     Without it the Worker registers NO providers and fetches nothing.
//
// Phase 11: the metrics job itself covers all 18 platforms — a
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
import { createResendEmailSender, runReportsJob, type ReportsReport } from "./reports";
import { runGrowthJob, SupabaseGrowthStore, type GrowthReport } from "./growth";
import { SupabaseReportStore } from "./reportStore";
import { SupabaseMetricsStore } from "./supabaseStore";

export interface Env {
  SUPABASE_URL?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
  METRICS_SECRET?: string;
  YOUTUBE_API_KEY?: string;
  YOUTUBE_CLIENT_ID?: string;
  YOUTUBE_CLIENT_SECRET?: string;
  ALLOW_MOCK_METRICS?: string;
  DRY_RUN?: string;
  RESEND_API_KEY?: string;
  REPORT_FROM_EMAIL?: string;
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

// Scheduled reports (Phase 11) run in the same nightly job, after
// the metrics pull — a reports failure must never fail the metrics
// run, so the caller catches and logs it. Email needs RESEND_API_KEY;
// without it the job archives only (see reports.ts).
async function runReportsOnce(env: Env, dryRun: boolean): Promise<ReportsReport> {
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
    throw new Error(
      "Metrics worker is not configured: set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY as Worker secrets.",
    );
  }
  const store = new SupabaseReportStore(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);
  return runReportsJob(store, {
    dryRun,
    emailSender: env.RESEND_API_KEY
      ? createResendEmailSender(env.RESEND_API_KEY, env.REPORT_FROM_EMAIL ?? "reports@socialhub.local")
      : undefined,
  });
}

// YouTube Growth job (v0.2.7, growth.ts): weekly snapshots +
// new-video promo drafts for tracked channels. Runs in the same
// nightly job, after the metrics pull — a growth failure is logged,
// never fatal, and a missing key or unapplied migration 0020 skips
// the growth job only (runGrowthJob reports `skipped`).
async function runGrowthOnce(env: Env, dryRun: boolean): Promise<GrowthReport> {
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
    throw new Error(
      "Metrics worker is not configured: set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY as Worker secrets.",
    );
  }
  const store = new SupabaseGrowthStore(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);
  return runGrowthJob({
    store,
    apiKey: env.YOUTUBE_API_KEY,
    clientId: env.YOUTUBE_CLIENT_ID,
    clientSecret: env.YOUTUBE_CLIENT_SECRET,
    dryRun,
  });
}

export default {
  async scheduled(_event: ScheduledEvent, env: Env, ctx: ExecutionContext): Promise<void> {
    const dryRun = env.DRY_RUN === "true";
    ctx.waitUntil(
      (async () => {
        try {
          await runOnce(env, dryRun);
        } catch (err: unknown) {
          console.error("metrics job failed:", err instanceof Error ? err.message : err);
        }
        // Growth runs after metrics; a growth failure is logged, never fatal.
        try {
          await runGrowthOnce(env, dryRun);
        } catch (err: unknown) {
          console.error("growth job failed:", err instanceof Error ? err.message : err);
        }
        // Reports run after metrics; a reports failure is logged, never fatal.
        try {
          await runReportsOnce(env, dryRun);
        } catch (err: unknown) {
          console.error("reports job failed:", err instanceof Error ? err.message : err);
        }
      })(),
    );
  },

  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (request.method !== "POST" || (url.pathname !== "/run" && url.pathname !== "/run-reports" && url.pathname !== "/run-growth")) {
      return json({ error: "Use POST /run, POST /run-reports or POST /run-growth (add ?dry_run=1 to simulate)." }, 404);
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
      if (url.pathname === "/run-reports") {
        const report = await runReportsOnce(env, dryRun);
        return json(report);
      }
      if (url.pathname === "/run-growth") {
        const report = await runGrowthOnce(env, dryRun);
        return json(report);
      }
      const report = await runOnce(env, dryRun);
      return json(report);
    } catch (err) {
      return json({ error: err instanceof Error ? err.message : "metrics job failed" }, 500);
    }
  },
};
