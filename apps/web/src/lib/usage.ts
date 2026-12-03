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

/** The recorder every AI call site shares — one function, no duplicates. */
export function recordAiUsage(
  storage: StorageLike,
  provider: UsageProvider,
  feature: UsageFeature,
  at: Date = new Date(),
): void {
  try {
    const entries = loadUsageEntries(storage);
    storage.setItem(USAGE_KEY, JSON.stringify(recordUsage(entries, provider, feature, at)));
  } catch {
    // Ignore storage failures — usage counting must never break a feature.
  }
}

/** The GeminiClient `onAiCall` callback: records the call as it completes. */
export function geminiUsageRecorder(storage: StorageLike): (call: AiCallRecord) => void {
  return (call) => recordAiUsage(storage, call.provider, call.feature);
}

/** The Pollinations `onCall` callback for one generated image. */
export function pollinationsUsageRecorder(storage: StorageLike): () => void {
  return () => recordAiUsage(storage, "pollinations", "image");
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

export function loadUsageSummary(storage: StorageLike, now: Date = new Date()): UsageSummary {
  return summarizeUsage(loadUsageEntries(storage), now);
}

/** Clear the locally counted usage (the counts are local-only, so this only clears this browser). */
export function clearUsage(storage: StorageLike): void {
  try {
    storage.setItem(USAGE_KEY, JSON.stringify([]));
  } catch {
    // Ignore storage failures.
  }
}

/** The browser's localStorage, shared with the competitors store. */
export function usageStorage(): StorageLike {
  return browserStorage();
}
