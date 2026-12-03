// Platform API watcher — core (Phase 9, Prompt 9.4).
//
// The daily job fetches each official changelog page in config.json,
// extracts its main text, hashes it, and compares with the last
// stored hash (state.json, committed back by the workflow). On a
// change it produces:
//   - a GitHub Issue body (title + diff excerpt), and
//   - a DRAFT changelog entry (Bangla + English) written to
//     release/changelog-drafts/ — NEVER to release/changelog.json.
//     A human reviews the draft and merges it; only then does the
//     app's Update Center show the card.
//
// The draft is produced by a PURE function (no live Gemini call in
// the workflow). The workflow may optionally call Gemini only if a
// GEMINI_API_KEY secret exists — default OFF, and the draft is still
// only a draft. Severity is a keyword heuristic ('required' when the
// changed text mentions deprecation / removal / sunset / breaking);
// a human corrects it before merging.
//
// Canary checks (hourly) are separate: cheap read-only calls per
// provider; a failure marks that provider 'degraded' in
// release/platform-status.json. Live canary calls only run with the
// user's own keys; tests use mocked calls.
import { createHash } from "node:crypto";

export interface WatchSource {
  id: string;
  platform: string;
  label: string;
  url: string;
  affects: string[];
}

export interface WatchStateEntry {
  hash: string;
  checkedAt: string;
  /** First 500 chars of the extracted text (for the issue diff). */
  excerpt: string;
}

export type WatchState = Record<string, WatchStateEntry>;

export function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/**
 * Extract readable text from a fetched changelog page: drop
 * <script>/<style>/<nav>/<header>/<footer> blocks and all tags,
 * decode common entities, collapse whitespace. The result is what
 * gets hashed — navigation chrome and ads do not trigger false
 * changes. (Best-effort HTML handling; the hash only needs to be
 * stable for the same page, not perfect.)
 */
export function extractMainText(html: string): string {
  let text = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<nav[\s\S]*?<\/nav>/gi, " ")
    .replace(/<footer[\s\S]*?<\/footer>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/g, "'");
  text = text.replace(/\s+/g, " ").trim();
  return text;
}

export interface PageChange {
  sourceId: string;
  platform: string;
  label: string;
  url: string;
  oldHash: string | null;
  newHash: string;
  /** True on the very first run for this source (baseline, no issue). */
  isBaseline: boolean;
  oldExcerpt: string;
  newExcerpt: string;
}

/** Compare freshly fetched texts against stored state. Pure. */
export function detectChanges(
  sources: WatchSource[],
  texts: Record<string, string>,
  prev: WatchState,
  nowIso: string,
): { changes: PageChange[]; nextState: WatchState } {
  const changes: PageChange[] = [];
  const nextState: WatchState = { ...prev };
  for (const source of sources) {
    const text = texts[source.id];
    if (text === undefined) continue; // fetch failed — keep old state
    const hash = sha256Hex(text);
    const excerpt = text.slice(0, 500);
    const old = prev[source.id];
    if (!old) {
      // First sighting: record the baseline, do NOT open an issue.
      changes.push({
        sourceId: source.id,
        platform: source.platform,
        label: source.label,
        url: source.url,
        oldHash: null,
        newHash: hash,
        isBaseline: true,
        oldExcerpt: "",
        newExcerpt: excerpt,
      });
    } else if (old.hash !== hash) {
      changes.push({
        sourceId: source.id,
        platform: source.platform,
        label: source.label,
        url: source.url,
        oldHash: old.hash,
        newHash: hash,
        isBaseline: false,
        oldExcerpt: old.excerpt,
        newExcerpt: excerpt,
      });
    }
    nextState[source.id] = { hash, checkedAt: nowIso, excerpt };
  }
  return { changes, nextState };
}

export interface ChangelogDraft {
  version: string;
  date: string;
  type: "platform-change";
  severity: "optional" | "required";
  platform: string;
  title_bn: string;
  title_en: string;
  what_changed_bn: string;
  what_changed_en: string;
  what_to_do_bn: string[];
  what_to_do_en: string[];
  affects: string[];
  source_url: string;
  /** First lines that differ, for the human reviewer. */
  diff_excerpt: string;
  /** True when severity came from the keyword heuristic (review it). */
  severity_heuristic: boolean;
  /**
   * The Update Center only shows releases with a semver version, so
   * the human merging this draft MUST replace `version` with the next
   * app release version (e.g. "0.1.1") before merging into
   * release/changelog.json. Until then the draft is invisible to the
   * app — by design, so an unreviewed draft can never surface.
   */
  version_note: string;
}

const REQUIRED_HINTS = [
  "deprecat",
  "remov",
  "sunset",
  "breaking",
  "discontinu",
  "no longer",
  "end of life",
  "retir",
];

const PLATFORM_FEATURES: Record<string, { bn: string[]; en: string[] }> = {
  facebook: { bn: ["Facebook পোস্ট প্রকাশ", "Facebook মেট্রিক্স"], en: ["Facebook publishing", "Facebook metrics"] },
  instagram: { bn: ["Instagram পোস্ট প্রকাশ"], en: ["Instagram publishing"] },
  youtube: { bn: ["YouTube ভিডিও আপলোড", "YouTube কোটা"], en: ["YouTube video upload", "YouTube quota"] },
  tiktok: { bn: ["TikTok পোস্ট (ড্রাফট মোড)"], en: ["TikTok posting (draft mode)"] },
  x: { bn: ["X পোস্ট"], en: ["X posting"] },
  linkedin: { bn: ["LinkedIn পোস্ট"], en: ["LinkedIn posting"] },
  // Phase 11: the 11 Phase 10 platforms. Reddit's entry is honest
  // about its state — the watcher only reads a public docs page; the
  // Reddit adapter itself stays demo-only and is never called.
  pinterest: { bn: ["Pinterest পিন প্রকাশ", "Pinterest মেট্রিক্স"], en: ["Pinterest pin publishing", "Pinterest metrics"] },
  threads: { bn: ["Threads পোস্ট", "Threads মেট্রিক্স", "Threads লিসনিং"], en: ["Threads posting", "Threads metrics", "Threads listening"] },
  bluesky: { bn: ["Bluesky পোস্ট", "Bluesky মেট্রিক্স", "Bluesky লিসনিং"], en: ["Bluesky posting", "Bluesky metrics", "Bluesky listening"] },
  reddit: { bn: ["Reddit পোস্ট (ডেমো-শুধু, বন্ধ)"], en: ["Reddit posting (demo-only, unavailable)"] },
  google_business: { bn: ["Google Business পোস্ট"], en: ["Google Business posting"] },
  telegram: { bn: ["Telegram পোস্ট"], en: ["Telegram posting"] },
  tumblr: { bn: ["Tumblr পোস্ট", "Tumblr মেট্রিক্স"], en: ["Tumblr posting", "Tumblr metrics"] },
  vk: { bn: ["VK পোস্ট", "VK মেট্রিক্স", "VK লিসনিং"], en: ["VK posting", "VK metrics", "VK listening"] },
  mastodon: { bn: ["Mastodon পোস্ট", "Mastodon মেট্রিক্স", "Mastodon লিসনিং"], en: ["Mastodon posting", "Mastodon metrics", "Mastodon listening"] },
  vimeo: { bn: ["Vimeo ভিডিও আপলোড", "Vimeo মেট্রিক্স", "Vimeo লিসনিং"], en: ["Vimeo video upload", "Vimeo metrics", "Vimeo listening"] },
  woocommerce: { bn: ["WooCommerce প্রোডাক্ট প্রকাশ"], en: ["WooCommerce product publishing"] },
};

/**
 * Draft a changelog entry from a detected change. PURE — no network,
 * no AI. The Bangla/English text is templated from the page excerpt
 * and the platform's affected features; a human rewrites it before
 * merging (the workflow never publishes it).
 */
export function draftChangelogEntry(
  change: PageChange,
  dateIso: string,
  affects: string[],
): ChangelogDraft {
  const lower = change.newExcerpt.toLowerCase();
  const required = REQUIRED_HINTS.some((h) => lower.includes(h));
  const features = PLATFORM_FEATURES[change.platform] ?? {
    bn: ["পোস্ট প্রকাশ"],
    en: ["posting"],
  };
  const excerpt = change.newExcerpt.slice(0, 300);
  return {
    version: `platform-${change.sourceId}-${dateIso.slice(0, 10)}`,
    date: dateIso.slice(0, 10),
    type: "platform-change",
    severity: required ? "required" : "optional",
    platform: change.platform,
    title_bn: `${change.label} পরিবর্তন হয়েছে`,
    title_en: `${change.label} changed`,
    what_changed_bn: `অফিসিয়াল চেঞ্জলগ পেজে নতুন লেখা এসেছে: ${excerpt} (প্রভাবিত ফিচার: ${features.bn.join(", ")})`,
    what_changed_en: `The official changelog page has new text: ${excerpt} (Affected features: ${features.en.join(", ")})`,
    what_to_do_bn: [
      "চেঞ্জলগের পুরো লেখাটি পড়ুন (নিচের source_url দেখুন)।",
      "প্রভাবিত ফিচারটি পরীক্ষা করুন; সমস্যা হলে অ্যাপ আপডেটের জন্য অপেক্ষা করুন।",
    ],
    what_to_do_en: [
      "Read the full changelog entry (see source_url below).",
      "Check the affected feature; wait for an app update if it is broken.",
    ],
    affects,
    source_url: change.url,
    diff_excerpt: excerpt,
    severity_heuristic: true,
    version_note:
      "Replace version with the next app release version (e.g. 0.1.1) before merging — the Update Center only shows semver releases.",
  };
}

/** GitHub Issue body for a detected change (markdown). */
export function issueBodyFor(change: PageChange, draft: ChangelogDraft): string {
  return [
    `## Platform API change detected: ${change.label}`,
    "",
    `Source: ${change.url}`,
    `Detected: ${new Date().toISOString().slice(0, 10)}`,
    `Severity (heuristic — please verify): **${draft.severity}**`,
    "",
    "### What changed (excerpt of the new page text)",
    "",
    "```",
    change.newExcerpt.slice(0, 1000),
    "```",
    "",
    "### Draft changelog entry (Bangla + English — NOT published)",
    "",
    "A draft was written to `release/changelog-drafts/`. Review it,",
    "fix the wording/severity, then merge it into `release/changelog.json`",
    "so the app's Update Center shows the card. Never auto-publish.",
    "IMPORTANT: set the draft's `version` to the next app release",
    "(e.g. 0.1.1) before merging — the Update Center only shows",
    "releases with a semver version.",
    "",
    `- Affected features: ${draft.affects.join(", ")}`,
    `- What to do (bn): ${draft.what_to_do_bn.join(" ")}`,
  ].join("\n");
}

// ---------------------------------------------------------------- canary ---

export type ProviderStatus = "ok" | "degraded";

export interface CanaryResult {
  provider: string;
  ok: boolean;
  checkedAt: string;
  error?: string;
}

export interface PlatformStatusFile {
  updatedAt: string;
  providers: { id: string; status: ProviderStatus; checkedAt: string; error?: string }[];
}

/** Merge canary results into the platform-status.json shape. Pure. */
export function buildPlatformStatus(
  results: CanaryResult[],
  previous: PlatformStatusFile | null,
  nowIso: string,
): PlatformStatusFile {
  const byId = new Map(
    (previous?.providers ?? []).map((p) => [p.id, p]),
  );
  for (const r of results) {
    byId.set(r.provider, {
      id: r.provider,
      status: r.ok ? "ok" : "degraded",
      checkedAt: r.checkedAt,
      ...(r.ok ? {} : { error: r.error ?? "canary check failed" }),
    });
  }
  return {
    updatedAt: nowIso,
    providers: [...byId.values()].sort((a, b) => a.id.localeCompare(b.id)),
  };
}
