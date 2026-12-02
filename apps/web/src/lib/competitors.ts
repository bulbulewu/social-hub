// Competitor storage — web app (competitor benchmarking).
//
// Demo mode: competitors live in localStorage, per workspace, and
// are clearly labelled demo in the UI. The stored shape is the same
// `@social-hub/core` Competitor shape a future Supabase
// `competitors` table will hold (no migration is added in this
// step), so the list can move to Supabase without changing the UI.
// Live mode uses the same localStorage list for now — the table
// does not exist yet, and the UI says live stats need the metrics
// Worker key (see the note in the Analytics page).
//
// YouTube demo stats: a MOCKED channels.list response (real shape,
// deterministic numbers derived from the handle) is run through the
// real `parseYouTubeChannelListResponse` parser, so the demo path
// and the future live path share one parser. The numbers are demo
// only and labelled as such — never presented as live data.

import {
  buildCompetitor,
  parseYouTubeChannelListResponse,
  type Competitor,
  type CompetitorInput,
} from "@social-hub/core";
import { newId } from "./demo";

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const COMPETITORS_KEY = "sh_competitors_v1";

/** The browser's localStorage, or a no-op in-memory store when unavailable. */
export function browserStorage(): StorageLike {
  try {
    if (typeof localStorage !== "undefined") return localStorage;
  } catch {
    // Fall through to the in-memory store.
  }
  const mem = new Map<string, string>();
  return {
    getItem: (key) => mem.get(key) ?? null,
    setItem: (key, value) => {
      mem.set(key, value);
    },
  };
}

export function loadCompetitors(storage: StorageLike, workspaceId: string): Competitor[] {
  try {
    const raw = storage.getItem(COMPETITORS_KEY);
    if (!raw) return seedCompetitors(workspaceId);
    const parsed = JSON.parse(raw) as Competitor[];
    if (!Array.isArray(parsed)) return seedCompetitors(workspaceId);
    const mine = parsed.filter((c) => c && c.workspaceId === workspaceId);
    return mine.length > 0 ? mine : seedCompetitors(workspaceId);
  } catch {
    return seedCompetitors(workspaceId);
  }
}

export function saveCompetitors(storage: StorageLike, workspaceId: string, list: Competitor[]): void {
  try {
    const raw = storage.getItem(COMPETITORS_KEY);
    let all: Competitor[] = [];
    try {
      const parsed = raw ? (JSON.parse(raw) as Competitor[]) : [];
      if (Array.isArray(parsed)) all = parsed;
    } catch {
      all = [];
    }
    const others = all.filter((c) => c && c.workspaceId !== workspaceId);
    storage.setItem(COMPETITORS_KEY, JSON.stringify([...others, ...list]));
  } catch {
    // Ignore storage failures.
  }
}

/**
 * Mocked YouTube `channels.list?part=statistics,snippet` response
 * for a handle — DEMO ONLY. Numbers are deterministic from the
 * handle (same handle → same numbers), parsed with the real parser.
 * No network call, no API key.
 */
export function demoYouTubeChannelResponse(handle: string): unknown {
  let hash = 0;
  for (const ch of handle) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  const subscribers = 5000 + (hash % 90000);
  const videos = 20 + (hash % 400);
  const views = subscribers * (40 + (hash % 120));
  return {
    kind: "youtube#channelListResponse",
    items: [
      {
        kind: "youtube#channel",
        id: handle,
        snippet: { title: handle },
        statistics: {
          viewCount: String(views),
          subscriberCount: String(subscribers),
          hiddenSubscriberCount: false,
          videoCount: String(videos),
        },
      },
    ],
  };
}

/**
 * Build a competitor to store: YouTube gets demo stats from the
 * mocked channels.list response (labelled demo); other platforms
 * get manual counts only (statsSource "manual" when any count was
 * entered, "none" otherwise).
 */
export function createCompetitorToStore(
  input: CompetitorInput,
  workspaceId: string,
): Competitor {
  const id = newId("comp");
  if (input.platform === "youtube") {
    const parsed = parseYouTubeChannelListResponse(demoYouTubeChannelResponse(input.handle.trim()));
    if (parsed.ok) {
      return buildCompetitor(input, workspaceId, id, parsed.channel.stats, "demo");
    }
  }
  const hasManual =
    input.manualFollowers !== undefined || input.manualPosts !== undefined;
  return buildCompetitor(
    input,
    workspaceId,
    id,
    hasManual
      ? {
          followers: input.manualFollowers ?? null,
          posts: input.manualPosts ?? null,
          views: null,
        }
      : undefined,
    hasManual ? "manual" : "none",
  );
}

function seedCompetitors(workspaceId: string): Competitor[] {
  // One seeded YouTube competitor with demo stats, so the comparison
  // table is not empty on first visit. Labelled demo in the UI.
  const parsed = parseYouTubeChannelListResponse(
    demoYouTubeChannelResponse("UCdemoRivalChannel"),
  );
  const stats = parsed.ok ? parsed.channel.stats : undefined;
  return [
    buildCompetitor(
      {
        name: "Demo Rival Channel",
        platform: "youtube",
        handle: "UCdemoRivalChannel",
        notes: "Demo competitor — replace with a real channel.",
      },
      workspaceId,
      "comp_demo_1",
      stats,
      "demo",
    ),
  ];
}
