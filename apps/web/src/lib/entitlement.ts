// Trial / activation entitlement (v0.5.1) — pure state machine.
//
// Commercial model: 3-day free trial (once per device + once per
// mobile/email, enforced by the licence server), then a purchased
// activation key gives lifetime access. The owner account is NEVER
// gated. Workspaces/data are untouched by the gate — it only decides
// whether the main app or the gate screen renders.
//
// Server calls go through the scheduler Worker's POST /licence proxy
// (the licence server itself sends no CORS headers).

import { SCHEDULER_WORKER_URL } from "./youtubeConnect";

/** The owner's own account — always passes, no trial/key ever. */
export const OWNER_EMAIL = "bulbulworka1@gmail.com";

export const BUY_URL = "https://shop.bulbulhub.com/product/social";
export const APK_URL = "https://shop.bulbulhub.com/download/social-hub.apk";

/** Offline grace for a previously validated lifetime key. */
export const OFFLINE_GRACE_SECONDS = 7 * 24 * 60 * 60;

const ENTITLEMENT_KEY = "social-hub-entitlement-v1";
const DEVICE_KEY = "social-hub-device-id";

export interface StoredEntitlement {
  /** Mobile number or email the trial/key belongs to. */
  username: string;
  kind: "trial" | "lifetime";
  /** Unix seconds; 0 for lifetime. */
  expiresUtc: number;
  /** Present only for lifetime (kept so it can re-validate on load). */
  licenceKey?: string;
  /** Unix seconds of the last successful server validation. */
  lastValidatedUtc: number;
}

export interface LicenceServerResult {
  ok?: boolean;
  active?: boolean;
  trial?: boolean;
  expires_utc?: number;
  message?: string;
  reason?: string;
  plan?: string;
}

export type EntitlementStatus =
  | "owner"
  | "lifetime"
  | "trial-active"
  | "trial-expired"
  | "grace-expired"
  | "none";

export interface EntitlementDecision {
  status: EntitlementStatus;
  /** True when the main app may render. */
  allowed: boolean;
  /** Whole days left (trial only, ceil, min 0). */
  daysLeft?: number;
}

export function isOwnerEmail(email: string | null | undefined): boolean {
  return (email ?? "").trim().toLowerCase() === OWNER_EMAIL;
}

/**
 * Decide from local state alone (no network). `networkFailed` is set
 * when a lifetime re-validation could not reach the server: within
 * the 7-day grace the app still opens; past it the gate shows with a
 * retry. Trial expiry is always enforced from the stored expiry.
 */
export function evaluateEntitlement(input: {
  email: string | null | undefined;
  stored: StoredEntitlement | null;
  nowUtc: number;
  networkFailed?: boolean;
}): EntitlementDecision {
  if (isOwnerEmail(input.email)) return { status: "owner", allowed: true };
  const stored = input.stored;
  if (!stored) return { status: "none", allowed: false };
  if (stored.kind === "lifetime") {
    if (
      input.networkFailed &&
      input.nowUtc - stored.lastValidatedUtc > OFFLINE_GRACE_SECONDS
    ) {
      return { status: "grace-expired", allowed: false };
    }
    return { status: "lifetime", allowed: true };
  }
  // trial
  if (input.nowUtc < stored.expiresUtc) {
    return {
      status: "trial-active",
      allowed: true,
      daysLeft: Math.max(
        0,
        Math.ceil((stored.expiresUtc - input.nowUtc) / 86400),
      ),
    };
  }
  return { status: "trial-expired", allowed: false, daysLeft: 0 };
}

/**
 * Fold a licence-server verdict into stored state. Returns the new
 * stored entitlement, or null when the server says not active (the
 * caller shows `reason`/`message` and keeps any previous trial
 * record so the expired-trial screen can still be shown — pass
 * `previous` and it is returned unchanged on failure, except a
 * lifetime record the server now rejects, which is dropped).
 */
export function applyServerResult(input: {
  username: string;
  licenceKey?: string;
  result: LicenceServerResult;
  nowUtc: number;
  previous: StoredEntitlement | null;
}): StoredEntitlement | null {
  const { result } = input;
  if (!result.ok || !result.active) {
    if (input.previous?.kind === "lifetime" && input.licenceKey) {
      // The stored key itself was rejected — drop it.
      return null;
    }
    return input.previous;
  }
  const isLifetime =
    !result.trial &&
    (result.plan === "LIFETIME" || !result.expires_utc);
  if (isLifetime) {
    return {
      username: input.username,
      kind: "lifetime",
      expiresUtc: 0,
      licenceKey: input.licenceKey,
      lastValidatedUtc: input.nowUtc,
    };
  }
  return {
    username: input.username,
    kind: "trial",
    expiresUtc: result.expires_utc ?? 0,
    lastValidatedUtc: input.nowUtc,
  };
}

// --- localStorage persistence (browser only; guarded for tests) ---

export function loadEntitlement(): StoredEntitlement | null {
  try {
    const raw = localStorage.getItem(ENTITLEMENT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredEntitlement>;
    if (
      typeof parsed.username !== "string" ||
      (parsed.kind !== "trial" && parsed.kind !== "lifetime") ||
      typeof parsed.expiresUtc !== "number"
    ) {
      return null;
    }
    return {
      username: parsed.username,
      kind: parsed.kind,
      expiresUtc: parsed.expiresUtc,
      licenceKey:
        typeof parsed.licenceKey === "string" ? parsed.licenceKey : undefined,
      lastValidatedUtc:
        typeof parsed.lastValidatedUtc === "number"
          ? parsed.lastValidatedUtc
          : 0,
    };
  } catch {
    return null;
  }
}

export function saveEntitlement(stored: StoredEntitlement | null): void {
  try {
    if (stored) localStorage.setItem(ENTITLEMENT_KEY, JSON.stringify(stored));
    else localStorage.removeItem(ENTITLEMENT_KEY);
  } catch {
    // Storage unavailable (private mode) — gate still works per-load.
  }
}

/** Persistent per-device id (trial is once per device, server-side). */
export function deviceId(): string {
  try {
    const existing = localStorage.getItem(DEVICE_KEY);
    if (existing) return existing;
    const id =
      typeof crypto !== "undefined" && "randomUUID" in crypto
        ? crypto.randomUUID()
        : `dev-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
    localStorage.setItem(DEVICE_KEY, id);
    return id;
  } catch {
    return "unknown-device";
  }
}

// --- server calls (through the scheduler Worker proxy) ---

async function licenceCall(
  payload: Record<string, string>,
  fetchFn: typeof fetch = fetch,
): Promise<LicenceServerResult> {
  const res = await fetchFn(`${SCHEDULER_WORKER_URL}/licence`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = (await res.json()) as LicenceServerResult;
  return data;
}

export function startTrial(
  input: { name: string; username: string },
  fetchFn: typeof fetch = fetch,
): Promise<LicenceServerResult> {
  return licenceCall(
    {
      action: "start_trial",
      name: input.name,
      username: input.username,
      device_id: deviceId(),
    },
    fetchFn,
  );
}

export function validateKey(
  input: { username: string; licenceKey: string },
  fetchFn: typeof fetch = fetch,
): Promise<LicenceServerResult> {
  return licenceCall(
    {
      action: "validate_key",
      username: input.username,
      licence_key: input.licenceKey,
      device_id: deviceId(),
    },
    fetchFn,
  );
}
