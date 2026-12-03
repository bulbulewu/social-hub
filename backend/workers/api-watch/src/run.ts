// api-watch runner — the script the GitHub Actions workflows call.
// Run from the repo root:
//   node backend/workers/api-watch/src/run.ts watch    (daily)
//   node backend/workers/api-watch/src/run.ts canary   (hourly)
//
// `watch`: fetch every config.json changelog page, extract text, hash,
// compare with backend/workers/api-watch/state.json. On a REAL change
// (not a first-run baseline) it writes:
//   - release/changelog-drafts/<date>-<source>.json (draft entry, NOT published)
//   - .api-watch-changes.json (repo root, consumed by the workflow to open issues)
// and updates state.json. The workflow commits state.json + drafts back.
// No Gemini call happens here (default off); a GEMINI_API_KEY secret
// is accepted but unused — the draft stays a pure-function draft.
//
// `canary`: cheap read-only calls per provider (only when that
// provider's key secret exists); failures mark the provider
// 'degraded' in release/platform-status.json. No key → skipped.
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildPlatformStatus,
  detectChanges,
  draftChangelogEntry,
  extractMainText,
  issueBodyFor,
  type CanaryResult,
  type PlatformStatusFile,
  type WatchSource,
  type WatchState,
} from "./apiWatch.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..", "..", "..", "..");
const CONFIG_PATH = join(HERE, "..", "config.json");
const STATE_PATH = join(HERE, "..", "state.json");
const DRAFTS_DIR = join(REPO, "release", "changelog-drafts");
const CHANGES_PATH = join(REPO, ".api-watch-changes.json");
const STATUS_PATH = join(REPO, "release", "platform-status.json");

function readJson<T>(path: string, fallback: T): T {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch {
    return fallback;
  }
}

async function fetchText(url: string): Promise<string | null> {
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 30_000);
    try {
      const res = await fetch(url, {
        signal: ctrl.signal,
        headers: { "User-Agent": "SocialHub-API-Watch/0.1 (+https://github.com)" },
      });
      if (!res.ok) {
        console.error(`watch: ${url} -> HTTP ${res.status}`);
        return null;
      }
      return await res.text();
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    console.error(`watch: ${url} -> ${err instanceof Error ? err.message : err}`);
    return null;
  }
}

async function runWatch(): Promise<void> {
  const config = readJson<{ sources: WatchSource[] }>(CONFIG_PATH, { sources: [] });
  const prev = readJson<WatchState>(STATE_PATH, {});
  const nowIso = new Date().toISOString();
  const texts: Record<string, string> = {};
  for (const source of config.sources) {
    const html = await fetchText(source.url);
    if (html === null) continue;
    texts[source.id] = extractMainText(html);
  }
  const { changes, nextState } = detectChanges(config.sources, texts, prev, nowIso);
  writeFileSync(STATE_PATH, JSON.stringify(nextState, null, 2) + "\n", "utf8");

  const real = changes.filter((c) => !c.isBaseline);
  const issues: { title: string; body: string; draftPath: string }[] = [];
  mkdirSync(DRAFTS_DIR, { recursive: true });
  for (const change of real) {
    const source = config.sources.find((s) => s.id === change.sourceId);
    const draft = draftChangelogEntry(change, nowIso, source?.affects ?? [change.platform]);
    const fileName = `${nowIso.slice(0, 10)}-${change.sourceId}.json`;
    const draftPath = join(DRAFTS_DIR, fileName);
    writeFileSync(draftPath, JSON.stringify(draft, null, 2) + "\n", "utf8");
    issues.push({
      title: `[api-watch] ${change.label} changed`,
      body: issueBodyFor(change, draft),
      draftPath: `release/changelog-drafts/${fileName}`,
    });
    console.log(`watch: CHANGE ${change.sourceId} -> draft ${fileName}`);
  }
  for (const c of changes.filter((x) => x.isBaseline)) {
    console.log(`watch: BASELINE ${c.sourceId} (no issue on first sighting)`);
  }
  writeFileSync(CHANGES_PATH, JSON.stringify({ changes: issues }, null, 2) + "\n", "utf8");
  console.log(`watch: ${real.length} change(s), ${issues.length} issue draft(s)`);
}

async function canaryCall(url: string, timeoutMs = 15_000): Promise<{ ok: boolean; error?: string }> {
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(url, { signal: ctrl.signal });
      return res.ok ? { ok: true } : { ok: false, error: `HTTP ${res.status}` };
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "fetch failed" };
  }
}

async function runCanary(): Promise<void> {
  const nowIso = new Date().toISOString();
  const results: CanaryResult[] = [];
  const env = process.env;
  // Meta Graph API: cheap read-only /me with the user's Page token.
  if (env.META_PAGE_ACCESS_TOKEN) {
    const r = await canaryCall(
      `https://graph.facebook.com/v26.0/me?access_token=${encodeURIComponent(env.META_PAGE_ACCESS_TOKEN)}`,
    );
    results.push({ provider: "facebook", ok: r.ok, checkedAt: nowIso, error: r.error });
    results.push({ provider: "instagram", ok: r.ok, checkedAt: nowIso, error: r.error });
  } else {
    console.log("canary: facebook/instagram skipped (no META_PAGE_ACCESS_TOKEN)");
  }
  // YouTube Data API: one videos.list read (1 unit) with the user's key.
  if (env.YOUTUBE_API_KEY) {
    const r = await canaryCall(
      `https://www.googleapis.com/youtube/v3/videos?part=id&id=dQw4w9WgXcQ&key=${encodeURIComponent(env.YOUTUBE_API_KEY)}`,
    );
    results.push({ provider: "youtube", ok: r.ok, checkedAt: nowIso, error: r.error });
  } else {
    console.log("canary: youtube skipped (no YOUTUBE_API_KEY)");
  }
  // Bluesky: the public AppView read needs no key — cheap and always on.
  const bsky = await canaryCall(
    "https://public.api.bsky.app/xrpc/app.bsky.actor.getProfile?actor=bsky.app",
  );
  results.push({ provider: "bluesky", ok: bsky.ok, checkedAt: nowIso, error: bsky.error });
  // TikTok / X / LinkedIn / Mastodon / Threads / VK / Vimeo /
  // Pinterest / Tumblr / Telegram / Google Business / WooCommerce:
  // no free cheap read-only call without a dedicated token — skipped,
  // never faked as ok. Reddit: never checked at all (demo-only).
  for (const p of ["tiktok", "x", "linkedin", "mastodon", "threads", "vk", "vimeo", "pinterest", "tumblr", "telegram", "google_business", "woocommerce"]) {
    console.log(`canary: ${p} skipped (no token configured)`);
  }
  if (results.length === 0) {
    console.log("canary: no providers checked — platform-status.json unchanged");
    return;
  }
  const prev = existsSync(STATUS_PATH)
    ? readJson<PlatformStatusFile | null>(STATUS_PATH, null)
    : null;
  const next = buildPlatformStatus(results, prev, nowIso);
  writeFileSync(STATUS_PATH, JSON.stringify(next, null, 2) + "\n", "utf8");
  console.log(`canary: ${results.map((r) => `${r.provider}=${r.ok ? "ok" : "degraded"}`).join(", ")}`);
}

const mode = process.argv[2] ?? "watch";
if (mode === "canary") await runCanary();
else await runWatch();
