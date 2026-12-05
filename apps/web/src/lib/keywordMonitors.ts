// Keyword-monitor storage — web app (Phase A, Workstream 3).
//
// Monitors used to live under ONE global localStorage key with a
// hardcoded `workspaceId: "demo"`, so every workspace saw — and
// added to — the same monitor list. They are now stored per
// workspace (same pattern as lib/competitors.ts): the stored list
// keeps every workspace's monitors, loads filter to the current
// workspace, and saves preserve the other workspaces' rows.
//
// Pure + injectable (StorageLike), so isolation tests can feed rows
// from two workspaces into one store.
import type { KeywordMonitor } from "@social-hub/core";
import { browserStorage, type StorageLike } from "./competitors";
import { newId } from "./demo";

export type { StorageLike };

const MONITOR_KEY = "sh_keyword_monitors_v1";

/** The seeded monitor a workspace starts with (labelled demo in the UI). */
export function seedMonitors(workspaceId: string): KeywordMonitor[] {
  return [
    {
      id: "mon_demo_1",
      workspaceId,
      keyword: "winter sale",
      platform: "youtube",
      enabled: true,
      createdAt: "2026-11-28",
    },
  ];
}

function parseStored(raw: string | null): KeywordMonitor[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as KeywordMonitor[];
    return Array.isArray(parsed) ? parsed.filter((m) => m && typeof m.id === "string") : [];
  } catch {
    return [];
  }
}

/**
 * Load one workspace's monitors. A workspace with no stored monitors
 * gets the seeded demo monitor (not persisted — same as
 * lib/competitors.ts). Legacy monitors stored before workspaces
 * existed (workspaceId "demo" or missing) belong to the workspace
 * open at upgrade time: pass it as `legacyOwnerId` and they are
 * claimed there once.
 */
export function loadKeywordMonitors(
  storage: StorageLike,
  workspaceId: string,
  legacyOwnerId: string | null = null,
): KeywordMonitor[] {
  const all = parseStored(storage.getItem(MONITOR_KEY));
  const mine = all.filter((m) => m.workspaceId === workspaceId);
  if (mine.length > 0) return mine;
  if (legacyOwnerId === workspaceId) {
    const legacy = all.filter((m) => !m.workspaceId || m.workspaceId === "demo");
    if (legacy.length > 0) {
      // Claim once and PERSIST the claim: otherwise the next
      // workspace to load would claim the same legacy rows again.
      const claimed = legacy.map((m) => ({ ...m, workspaceId }));
      saveKeywordMonitors(storage, workspaceId, claimed);
      return claimed;
    }
  }
  return seedMonitors(workspaceId);
}

export function saveKeywordMonitors(
  storage: StorageLike,
  workspaceId: string,
  list: KeywordMonitor[],
): void {
  try {
    const all = parseStored(storage.getItem(MONITOR_KEY));
    // Preserve other workspaces' rows — and legacy rows that have
    // NOT been claimed into this workspace's list (a claimed row
    // keeps its id, so the stale legacy copy is dropped).
    const savedIds = new Set(list.map((m) => m.id));
    const others = all.filter(
      (m) => m.workspaceId !== workspaceId && !savedIds.has(m.id),
    );
    storage.setItem(MONITOR_KEY, JSON.stringify([...others, ...list]));
  } catch {
    // Ignore storage failures.
  }
}

/** Build a monitor to store, stamped with the current workspace. */
export function createKeywordMonitorToStore(
  input: { keyword: string; platform: KeywordMonitor["platform"] },
  workspaceId: string,
): KeywordMonitor {
  return {
    id: newId("mon"),
    workspaceId,
    keyword: input.keyword.trim(),
    platform: input.platform,
    enabled: true,
    createdAt: new Date().toISOString(),
  };
}

export { browserStorage };
export { MONITOR_KEY };
