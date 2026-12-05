// RSS feed storage — web app (Phase A, Workstream 3).
//
// RSS feeds used to live under ONE global localStorage key with no
// workspace id at all, so every workspace saw — and fetched into —
// the same feeds. They are now stored per workspace (same pattern
// as lib/competitors.ts): the stored list keeps every workspace's
// feeds, loads filter to the current workspace, and saves preserve
// the other workspaces' rows. Fetching a feed creates posts through
// the posts store, which is already workspace-scoped, so a feed in
// workspace A can never create posts in workspace B.
//
// The "seen" map (sh_rss_seen_v1) stays keyed by feed id: feed ids
// are unique per workspace once feeds are scoped, so seen items are
// transitively scoped too.
//
// Pure + injectable (StorageLike), so isolation tests can feed rows
// from two workspaces into one store.
import type { DemoPlatform } from "./demo";
import { browserStorage, type StorageLike } from "./competitors";
import { newId } from "./demo";

export type { StorageLike };

export const FEEDS_KEY = "sh_rss_feeds_v1";

export interface StoredFeed {
  id: string;
  workspaceId: string;
  url: string;
  template: string;
  frequency: "hourly" | "daily" | "weekly";
  platforms: DemoPlatform[];
  mode: "draft" | "scheduled";
}

function parseStored(raw: string | null): StoredFeed[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as StoredFeed[];
    return Array.isArray(parsed) ? parsed.filter((f) => f && typeof f.id === "string") : [];
  } catch {
    return [];
  }
}

/**
 * Load one workspace's feeds. Legacy feeds stored before workspaces
 * existed (no workspaceId) belong to the workspace open at upgrade
 * time: pass it as `legacyOwnerId` and they are claimed there once.
 */
export function loadRssFeeds(
  storage: StorageLike,
  workspaceId: string,
  legacyOwnerId: string | null = null,
): StoredFeed[] {
  const all = parseStored(storage.getItem(FEEDS_KEY));
  const mine = all.filter((f) => f.workspaceId === workspaceId);
  if (mine.length > 0) return mine;
  if (legacyOwnerId === workspaceId) {
    const legacy = all.filter((f) => !f.workspaceId);
    if (legacy.length > 0) {
      // Claim once and PERSIST the claim: otherwise the next
      // workspace to load would claim the same legacy feeds again.
      const claimed = legacy.map((f) => ({ ...f, workspaceId }));
      saveRssFeeds(storage, workspaceId, claimed);
      return claimed;
    }
  }
  return [];
}

export function saveRssFeeds(
  storage: StorageLike,
  workspaceId: string,
  list: StoredFeed[],
): void {
  try {
    const all = parseStored(storage.getItem(FEEDS_KEY));
    // Preserve other workspaces' rows — and legacy rows that have
    // NOT been claimed into this workspace's list (a claimed feed
    // keeps its id, so the stale legacy copy is dropped).
    const savedIds = new Set(list.map((f) => f.id));
    const others = all.filter(
      (f) => f.workspaceId !== workspaceId && !savedIds.has(f.id),
    );
    storage.setItem(FEEDS_KEY, JSON.stringify([...others, ...list]));
  } catch {
    // Ignore storage failures.
  }
}

/** Build a feed to store, stamped with the current workspace. */
export function createRssFeedToStore(
  input: {
    url: string;
    template: string;
    frequency: StoredFeed["frequency"];
    platforms: DemoPlatform[];
    mode: StoredFeed["mode"];
  },
  workspaceId: string,
): StoredFeed {
  return {
    id: newId("feed"),
    workspaceId,
    url: input.url,
    template: input.template,
    frequency: input.frequency,
    platforms: input.platforms,
    mode: input.mode,
  };
}

export { browserStorage };
