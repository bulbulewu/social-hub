// Connection health center (Phase C, v0.5.0).
//
// One honest list of every connection in the current workspace:
// platform, account name + external id, status, token expiry and
// last-verified time. Token VALUES never reach the browser — expiry
// and last-verified are the non-secret metadata columns migration
// 0025 adds to social_accounts (stamped by the scheduler Worker on
// publish/connect). Before 0025 the loader falls back to status
// only and the UI says expiry is unknown, never guessed.
import { isSupabaseConfigured, supabase } from "./supabase";

export interface ConnectionHealth {
  accountId: string;
  provider: string;
  displayName: string;
  externalAccountId: string | null;
  status: "active" | "needs_reconnect" | "revoked" | string;
  tokenExpiresAt: string | null;
  lastVerifiedAt: string | null;
  updatedAt: string | null;
}

export type HealthState =
  | "live"
  | "expiring_soon"
  | "expired"
  | "needs_reconnect"
  | "revoked"
  | "unknown_expiry";

/** Days before expiry at which a connection counts as expiring soon. */
export const EXPIRING_SOON_DAYS = 7;

/** Pure health classification — unit-tested. */
export function healthState(
  conn: Pick<ConnectionHealth, "status" | "tokenExpiresAt">,
  now: Date = new Date(),
): HealthState {
  if (conn.status === "revoked") return "revoked";
  if (conn.status === "needs_reconnect") return "needs_reconnect";
  if (!conn.tokenExpiresAt) return "unknown_expiry";
  const expires = new Date(conn.tokenExpiresAt).getTime();
  if (Number.isNaN(expires)) return "unknown_expiry";
  if (expires <= now.getTime()) return "expired";
  if (expires - now.getTime() <= EXPIRING_SOON_DAYS * 24 * 60 * 60 * 1000) {
    return "expiring_soon";
  }
  return "live";
}

/** Whole days until expiry (negative = already expired), or null. */
export function daysUntilExpiry(
  tokenExpiresAt: string | null,
  now: Date = new Date(),
): number | null {
  if (!tokenExpiresAt) return null;
  const expires = new Date(tokenExpiresAt).getTime();
  if (Number.isNaN(expires)) return null;
  return Math.floor((expires - now.getTime()) / (24 * 60 * 60 * 1000));
}

interface HealthRow {
  id: string;
  provider: string;
  display_name: string | null;
  external_account_id: string | null;
  status: string;
  token_expires_at?: string | null;
  last_verified_at?: string | null;
  updated_at: string | null;
}

function mapRow(row: HealthRow): ConnectionHealth {
  return {
    accountId: row.id,
    provider: row.provider,
    displayName: row.display_name ?? row.provider,
    externalAccountId: row.external_account_id ?? null,
    status: row.status,
    tokenExpiresAt: row.token_expires_at ?? null,
    lastVerifiedAt: row.last_verified_at ?? null,
    updatedAt: row.updated_at ?? null,
  };
}

/** Load every connection (any status) for one workspace. */
export async function loadConnectionHealth(
  workspaceId: string,
): Promise<{ connections: ConnectionHealth[]; hasHealthColumns: boolean }> {
  if (!isSupabaseConfigured || !supabase) {
    return { connections: [], hasHealthColumns: false };
  }
  const full = await supabase
    .from("social_accounts")
    .select(
      "id, provider, display_name, external_account_id, status, token_expires_at, last_verified_at, updated_at",
    )
    .eq("workspace_id", workspaceId)
    .order("provider", { ascending: true });
  if (!full.error && full.data) {
    return {
      connections: (full.data as HealthRow[]).map(mapRow),
      hasHealthColumns: true,
    };
  }
  // Pre-migration 0025: status-only fallback.
  const basic = await supabase
    .from("social_accounts")
    .select("id, provider, display_name, external_account_id, status, updated_at")
    .eq("workspace_id", workspaceId)
    .order("provider", { ascending: true });
  return {
    connections: ((basic.data ?? []) as HealthRow[]).map(mapRow),
    hasHealthColumns: false,
  };
}

// ---------------------------------------------------------------------------
// Onboarding checklist (pure progress logic)
// ---------------------------------------------------------------------------

export interface OnboardingInput {
  connectedCount: number;
  hasGeminiKey: boolean;
  postCount: number;
}

export interface OnboardingStep {
  id: "connect" | "gemini" | "first_post";
  done: boolean;
}

export function onboardingSteps(input: OnboardingInput): {
  steps: OnboardingStep[];
  doneCount: number;
  total: number;
  complete: boolean;
} {
  const steps: OnboardingStep[] = [
    { id: "connect", done: input.connectedCount > 0 },
    { id: "gemini", done: input.hasGeminiKey },
    { id: "first_post", done: input.postCount > 0 },
  ];
  const doneCount = steps.filter((s) => s.done).length;
  return { steps, doneCount, total: steps.length, complete: doneCount === steps.length };
}

const DISMISS_KEY = "sh_onboarding_dismissed_v1";

export function isOnboardingDismissed(workspaceId: string): boolean {
  try {
    const raw = localStorage.getItem(DISMISS_KEY);
    const list = raw ? (JSON.parse(raw) as string[]) : [];
    return Array.isArray(list) && list.includes(workspaceId);
  } catch {
    return false;
  }
}

export function dismissOnboarding(workspaceId: string): void {
  try {
    const raw = localStorage.getItem(DISMISS_KEY);
    const list = raw ? (JSON.parse(raw) as string[]) : [];
    const next = [...new Set([...(Array.isArray(list) ? list : []), workspaceId])];
    localStorage.setItem(DISMISS_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage failures.
  }
}
