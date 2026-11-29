// Cloudflare Worker entry — RSS auto-post (Phase 3, Prompt 3.4).
//
// Cron Trigger (wrangler.toml): every 15 minutes. Also exposes a manual
// POST /run endpoint for testing.
//
// SECRETS (Worker secrets only — never in the repo):
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY — the Supabase project.
//   RSS_SECRET — optional Bearer <redacted> for the manual /run route.
//
// No Cloudflare account or Supabase project exists yet, so this Worker
// has never been deployed; runRssWorker is proven by the in-memory
// tests (src/rss.test.ts) instead.
import { runRssWorker, type RssReport } from "./rssWorker";
import { SupabaseRssStore } from "./store";

export interface Env {
  SUPABASE_URL?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
  RSS_SECRET?: string;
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

async function runOnce(env: Env): Promise<RssReport> {
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
    throw new Error(
      "RSS Worker is not configured: set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY as Worker secrets.",
    );
  }
  const store = new SupabaseRssStore(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);
  return runRssWorker(store);
}

export default {
  async scheduled(
    _event: ScheduledEvent,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<void> {
    ctx.waitUntil(
      runOnce(env).catch((err: unknown) => {
        console.error("rss worker failed:", err instanceof Error ? err.message : err);
      }),
    );
  },

  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (request.method !== "POST" || url.pathname !== "/run") {
      return json({ error: "Use POST /run." }, 404);
    }
    if (env.RSS_SECRET) {
      const auth = request.headers.get("Authorization") ?? "";
      if (auth !== `Bearer ${env.RSS_SECRET}`) {
        return json({ error: "unauthorized" }, 401);
      }
    } else {
      // No secret configured: refuse manual runs entirely, so a live
      // run (which creates draft posts) can never be triggered by
      // anyone who finds the URL. (Phase 9 security fix — see
      // docs/SECURITY.md. Same fix as the scheduler's /run.)
      return json({ error: "RSS_SECRET is not configured" }, 401);
    }
    try {
      return json(await runOnce(env));
    } catch (err) {
      return json(
        { error: err instanceof Error ? err.message : "rss worker failed" },
        500,
      );
    }
  },
};
