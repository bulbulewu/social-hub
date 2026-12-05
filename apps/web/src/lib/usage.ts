// AI usage counting — web app (Phase 11).
//
// The single shared counting helper for every AI call site: Gemini
// calls report through GeminiClient's `onAiCall` (wired in
// lib/ai.tsx) and Pollinations images through
// `generatePollinationsImage`'s `onCall` (wired in Media.tsx). Both
// funnel here — no call site keeps its own counter.
//
// Counts live in localStorage (this browser only) as
// `@social-hub/core` UsageEntry rows. Only successful live calls are
// recorded; demo answers (no key, no network call) and failed calls
// never reach this helper. The counts are NOT a bill: Gemini and
// Pollinations billing — if any — is governed by the providers, not
// by this app (the Settings Usage section says so in plain language).
import {
  recordUsage,
  summarizeUsage,
  type UsageEntry,
  type UsageFeature,
  type UsageProvider,
  type UsageSummary,
} from "@social-hub/core";
import type { AiCallRecord } from "@social-hub/ai";
import { browserStorage, type StorageLike } from "./competitors";

export type { UsageEntry, UsageFeature, UsageProvider, UsageSummary };
export type { StorageLike } from "./competitors";

const USAGE_KEY = "sh_ai_usage_v1";

/**
 * The workspace AI calls are recorded against. The Gemini recorder
 * is created once at module load (lib/ai.tsx), before any component
 * knows the current workspace, so the current workspace id is kept
 * here and set by useAi() whenever it changes. There is only ever
 * one current workspace at a time, so one module-level value is
 * enough — and it keeps every call site (Gemini + Pollinations)
 * recording against the same workspace.
 */
let currentWorkspaceId: string | null = null;

/** Set the workspace AI usage is recorded against (called by useAi). */
export function setUsageWorkspaceId(workspaceId: string | null): void {
  currentWorkspaceId = workspaceId;
}

/** The workspace AI usage is currently recorded against. */
export function getUsageWorkspaceId(): string | null {
  return currentWorkspaceId;
}

/** The recorder every AI call site shares — one function, no duplicates. */
export function recordAiUsage(
  storage: StorageLike,
  provider: UsageProvider,
  feature: UsageFeature,
  at: Date = new Date(),
  workspaceId: string | null = currentWorkspaceId,
): void {
  try {
    const entries = loadUsageEntries(storage);
    storage.setItem(
      USAGE_KEY,
      JSON.stringify(recordUsage(entries, provider, feature, at, workspaceId)),
    );
  } catch {
    // Ignore storage failures — usage counting must never break a feature.
  }
}

/** The GeminiClient `onAiCall` callback: records the call as it completes. */
export function geminiUsageRecorder(
  storage: StorageLike,
  getWorkspaceId: () => string | null = getUsageWorkspaceId,
): (call: AiCallRecord) => void {
  return (call) => recordAiUsage(storage, call.provider, call.feature, new Date(), getWorkspaceId());
}

/** The Pollinations `onCall` callback for one generated image. */
export function pollinationsUsageRecorder(
  storage: StorageLike,
  getWorkspaceId: () => string | null = getUsageWorkspaceId,
): () => void {
  return () => recordAiUsage(storage, "pollinations", "image", new Date(), getWorkspaceId());
}

export function loadUsageEntries(storage: StorageLike): UsageEntry[] {
  try {
    const raw = storage.getItem(USAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as UsageEntry[];
    return Array.isArray(parsed) ? parsed.filter((e) => e && typeof e.at === "string") : [];
  } catch {
    return [];
  }
}

export function loadUsageSummary(
  storage: StorageLike,
  now: Date = new Date(),
  workspaceId?: string | null,
): UsageSummary {
  return summarizeUsage(loadUsageEntries(storage), now, workspaceId);
}

/**
 * Clear the locally counted usage. With a workspace id, only that
 * workspace's entries are cleared (plus pre-scoping entries, which
 * cannot be attributed to any workspace); without one, everything
 * is cleared. Other workspaces' counts are never touched.
 */
export function clearUsage(storage: StorageLike, workspaceId?: string | null): void {
  try {
    if (!workspaceId) {
      storage.setItem(USAGE_KEY, JSON.stringify([]));
      return;
    }
    const kept = loadUsageEntries(storage).filter(
      (e) => e.workspaceId !== undefined && e.workspaceId !== workspaceId,
    );
    storage.setItem(USAGE_KEY, JSON.stringify(kept));
  } catch {
    // Ignore storage failures.
  }
}

/** The browser's localStorage, shared with the competitors store. */
export function usageStorage(): StorageLike {
  return browserStorage();
}
