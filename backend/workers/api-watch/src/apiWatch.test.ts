// api-watch tests (Phase 9, Prompt 9.4) — pure functions, no network.
// Proves: a changed page produces an issue draft + changelog entry,
// a first sighting is a baseline (no issue), the Update Center shows
// the new card after the draft is merged into changelog.json, and a
// failed canary marks the provider 'degraded'.
import { describe, expect, it } from "vitest";
import { evaluateUpdates } from "@social-hub/update-client";
import {
  buildPlatformStatus,
  detectChanges,
  draftChangelogEntry,
  extractMainText,
  issueBodyFor,
  sha256Hex,
  type WatchSource,
} from "./apiWatch";

const SOURCES: WatchSource[] = [
  {
    id: "youtube-data",
    platform: "youtube",
    label: "YouTube Data API revision history",
    url: "https://developers.google.com/youtube/data/revision_history",
    affects: ["youtube"],
  },
];

const PAGE_V1 = "<html><head><style>.x{}</style></head><body><nav>menu</nav><main><h1>Revision History</h1><p>November 16, 2026: co-views added to view counts.</p></main></body></html>";
const PAGE_V2 = "<html><body><main><h1>Revision History</h1><p>November 16, 2026: co-views added to view counts.</p><p>December 1, 2026: the videos.insert quota cost is deprecated and removed.</p></main></body></html>";

describe("extractMainText + sha256", () => {
  it("strips scripts/styles/nav and hashes stably", () => {
    const text = extractMainText(PAGE_V1);
    expect(text).toContain("Revision History");
    expect(text).not.toContain(".x{}");
    expect(text).not.toContain("menu");
    expect(sha256Hex(text)).toBe(sha256Hex(extractMainText(PAGE_V1)));
    expect(sha256Hex(text)).not.toBe(sha256Hex(extractMainText(PAGE_V2)));
  });
});

describe("detectChanges", () => {
  it("first sighting is a baseline, not a change to alert on", () => {
    const { changes, nextState } = detectChanges(
      SOURCES,
      { "youtube-data": extractMainText(PAGE_V1) },
      {},
      "2026-11-28T06:00:00Z",
    );
    expect(changes).toHaveLength(1);
    expect(changes[0]?.isBaseline).toBe(true);
    expect(nextState["youtube-data"]?.hash).toBe(sha256Hex(extractMainText(PAGE_V1)));
  });

  it("an unchanged page produces no change; a changed page produces one", () => {
    const prev = {
      "youtube-data": {
        hash: sha256Hex(extractMainText(PAGE_V1)),
        checkedAt: "2026-11-28T06:00:00Z",
        excerpt: extractMainText(PAGE_V1).slice(0, 500),
      },
    };
    const same = detectChanges(SOURCES, { "youtube-data": extractMainText(PAGE_V1) }, prev, "2026-11-29T06:00:00Z");
    expect(same.changes).toHaveLength(0);
    const changed = detectChanges(SOURCES, { "youtube-data": extractMainText(PAGE_V2) }, prev, "2026-11-29T06:00:00Z");
    expect(changed.changes).toHaveLength(1);
    expect(changed.changes[0]?.isBaseline).toBe(false);
    expect(changed.changes[0]?.oldHash).toBe(prev["youtube-data"].hash);
  });
});

describe("draftChangelogEntry + issue", () => {
  it("simulating a changed page produces an issue draft + changelog entry", () => {
    const prev = {
      "youtube-data": {
        hash: sha256Hex(extractMainText(PAGE_V1)),
        checkedAt: "2026-11-28T06:00:00Z",
        excerpt: extractMainText(PAGE_V1).slice(0, 500),
      },
    };
    const { changes } = detectChanges(SOURCES, { "youtube-data": extractMainText(PAGE_V2) }, prev, "2026-11-29T06:00:00Z");
    const change = changes[0];
    expect(change).toBeDefined();
    if (!change) return;
    const draft = draftChangelogEntry(change, "2026-11-29T06:00:00Z", ["youtube"]);
    expect(draft.type).toBe("platform-change");
    expect(draft.platform).toBe("youtube");
    expect(draft.title_bn).toContain("YouTube");
    expect(draft.what_changed_bn).toContain("deprecated");
    expect(draft.what_to_do_bn.length).toBeGreaterThan(0);
    expect(draft.what_to_do_en.length).toBeGreaterThan(0);
    // "deprecated and removed" trips the required heuristic.
    expect(draft.severity).toBe("required");
    expect(draft.severity_heuristic).toBe(true);
    const body = issueBodyFor(change, draft);
    expect(body).toContain("Platform API change detected");
    expect(body).toContain("NOT published");
    expect(body).toContain(change.url);
  });
});

describe("Update Center shows the card after merge", () => {
  it("evaluateUpdates picks up the merged platform-change entry from a fixture changelog", () => {
    // Fixture changelog: what release/changelog.json looks like AFTER
    // a human merges the draft above — with the draft's version
    // replaced by the next app release (0.1.1), as version_note says.
    const changelog = {
      latest: "0.1.1",
      releases: [
        {
          version: "0.1.1",
          date: "2026-11-29",
          type: "platform-change",
          severity: "required",
          platform: "youtube",
          title_bn: "YouTube Data API revision history পরিবর্তন হয়েছে",
          title_en: "YouTube Data API revision history changed",
          what_changed_bn: "অফিসিয়াল চেঞ্জলগ পেজে নতুন লেখা এসেছে",
          what_changed_en: "The official changelog page has new text",
          what_to_do_bn: ["চেঞ্জলগের পুরো লেখাটি পড়ুন।"],
          what_to_do_en: ["Read the full changelog entry."],
          affects: ["youtube"],
        },
      ],
    };
    const result = evaluateUpdates("0.1.0", changelog);
    expect(result.releases).toHaveLength(1);
    expect(result.releases[0]?.type).toBe("platform-change");
    expect(result.releases[0]?.platform).toBe("youtube");
    expect(result.severity).toBe("required");
  });
});

describe("canary", () => {
  it("a failed canary marks the provider degraded, a passing one ok", () => {
    const now = "2026-11-28T07:00:00Z";
    const status = buildPlatformStatus(
      [
        { provider: "youtube", ok: true, checkedAt: now },
        { provider: "facebook", ok: false, checkedAt: now, error: "HTTP 401" },
      ],
      { updatedAt: "2026-11-27T07:00:00Z", providers: [{ id: "youtube", status: "ok", checkedAt: "2026-11-27T07:00:00Z" }] },
      now,
    );
    expect(status.providers.find((p) => p.id === "youtube")?.status).toBe("ok");
    expect(status.providers.find((p) => p.id === "facebook")?.status).toBe("degraded");
    expect(status.providers.find((p) => p.id === "facebook")?.error).toBe("HTTP 401");
    expect(status.updatedAt).toBe(now);
  });
});
