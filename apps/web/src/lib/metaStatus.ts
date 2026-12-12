// Meta (Facebook + Instagram) Graph API status/connect helpers (web app side).
//
// Meta is NOT OAuth like YouTube/X/TikTok and NOT a typed-credential
// platform — there is no authorize URL and no token the user types
// here. The Page long-lived token, IG user id and IG token live ONLY
// as scheduler Worker secrets; the web app asks the Worker for a
// boolean-only status (which secrets exist, which tokens are still
// valid) and for the per-platform live state. No secret VALUE is ever
// returned here, stored here, or shown in the UI — only names and
// booleans. Until the user supplies the Worker secrets, every Meta
// status is Not done and Connect stays disabled — a Live state is
// never faked.
//
// Endpoints (implemented by the scheduler Worker):
//   POST {SCHEDULER_WORKER_URL}/meta/status   {workspaceId}
//   POST {SCHEDULER_WORKER_URL}/meta/connect  {workspaceId, platform}
//   POST {SCHEDULER_WORKER_URL}/meta/test-post {workspaceId, platform}
//   POST {SCHEDULER_WORKER_URL}/meta/live     {workspaceId, platform, live}
// All calls carry the signed-in user's Supabase JWT as Bearer auth,
// following the exchangeYouTubeCode result pattern ({ok, error?,
// errorCode?, missing?}).
import { useCallback, useEffect, useState } from "react";
import { SCHEDULER_WORKER_URL } from "./youtubeConnect";
import { supabase } from "./supabase";

export type MetaPlatform = "facebook" | "instagram";

export const META_PLATFORMS: readonly MetaPlatform[] = ["facebook", "instagram"];

/** Which secrets exist / which tokens are still valid — booleans only,
 *  never values. Field names match the Worker's /meta/status contract. */
export interface MetaSecretPresence {
  appId: boolean;
  appSecret: boolean;
  pageId: boolean;
  pageToken: boolean;
  igUserId: boolean;
  igToken: boolean;
  pageTokenValid: boolean;
  igTokenValid: boolean;
}

export type MetaSecretKey = keyof MetaSecretPresence;

/** Per-platform live state from the Worker. `ready` = the required
 *  secrets for that platform are present. */
export interface MetaPlatformStatus {
  ready: boolean;
  liveVerified: boolean;
  liveEnabled: boolean;
}

export interface MetaStatus {
  meta: MetaSecretPresence;
  facebook: MetaPlatformStatus;
  instagram: MetaPlatformStatus;
}

export type MetaResult<T extends object = object> =
  | ({ ok: true } & T)
  | {
      ok: false;
      error: string;
      /** Stable machine-readable reason from the Worker. */
      errorCode?: string;
      /** Secret names still missing (connect errors). */
      missing?: string[];
    };

export type MetaStatusResult = MetaResult<{ status: MetaStatus }>;
export type MetaConnectResult = MetaResult<{ displayName?: string }>;
export type MetaTestPostResult = MetaResult<{ externalId: string; url?: string }>;
export type MetaLiveResult = MetaResult<{ liveEnabled: boolean }>;

/** All-false status: what the UI shows when the Worker has no Meta
 *  secrets yet (or the status could not be read). */
export const EMPTY_META_STATUS: MetaStatus = {
  meta: {
    appId: false,
    appSecret: false,
    pageId: false,
    pageToken: false,
    igUserId: false,
    igToken: false,
    pageTokenValid: false,
    igTokenValid: false,
  },
  facebook: { ready: false, liveVerified: false, liveEnabled: false },
  instagram: { ready: false, liveVerified: false, liveEnabled: false },
};

function toBool(value: unknown): boolean {
  return value === true;
}

function normalizeStatus(body: Record<string, unknown>): MetaStatus {
  const meta = (body.meta ?? {}) as Record<string, unknown>;
  const platform = (key: string): MetaPlatformStatus => {
    const p = (body[key] ?? {}) as Record<string, unknown>;
    return {
      ready: toBool(p.ready),
      liveVerified: toBool(p.liveVerified),
      liveEnabled: toBool(p.liveEnabled),
    };
  };
  return {
    meta: {
      appId: toBool(meta.appId),
      appSecret: toBool(meta.appSecret),
      pageId: toBool(meta.pageId),
      pageToken: toBool(meta.pageToken),
      igUserId: toBool(meta.igUserId),
      igToken: toBool(meta.igToken),
      pageTokenValid: toBool(meta.pageTokenValid),
      igTokenValid: toBool(meta.igTokenValid),
    },
    facebook: platform("facebook"),
    instagram: platform("instagram"),
  };
}

async function postMeta<T extends object>(
  path: string,
  workspaceId: string,
  accessToken: string,
  extraBody?: Record<string, unknown>,
): Promise<MetaResult<T>> {
  let res: Response;
  try {
    res = await fetch(`${SCHEDULER_WORKER_URL}${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({ workspaceId, ...extraBody }),
    });
  } catch {
    return { ok: false, error: "network" };
  }
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    return {
      ok: false,
      error: typeof body.error === "string" ? body.error : `http-${res.status}`,
      errorCode: typeof body.code === "string" ? body.code : undefined,
      missing: Array.isArray(body.missing)
        ? (body.missing as unknown[]).filter((m): m is string => typeof m === "string")
        : undefined,
    };
  }
  return { ok: true, ...(body as unknown as T) };
}

/** Boolean-only Meta status for one workspace. Never returns a
 *  secret value — normalizeStatus coerces every field to boolean. */
export async function fetchMetaStatus(
  workspaceId: string,
  accessToken: string,
): Promise<MetaStatusResult> {
  const res = await postMeta<{ meta?: unknown; facebook?: unknown; instagram?: unknown }>(
    "/meta/status",
    workspaceId,
    accessToken,
  );
  if (!res.ok) return res;
  return { ok: true, status: normalizeStatus(res as unknown as Record<string, unknown>) };
}

/** Verify a Meta platform's Worker secrets and record the connected
 *  account name (displayName only — no token ever comes back). */
export async function connectMeta(
  workspaceId: string,
  platform: MetaPlatform,
  accessToken: string,
): Promise<MetaConnectResult> {
  const res = await postMeta<{ displayName?: string }>(
    "/meta/connect",
    workspaceId,
    accessToken,
    { platform },
  );
  if (!res.ok) return res;
  return {
    ok: true,
    displayName: typeof res.displayName === "string" ? res.displayName : undefined,
  };
}

/** Publish one real test post through the Worker (Settings only).
 *  On success the real post id comes back, plus the public link when
 *  the platform returned one — the Worker's `url` is optional
 *  (Instagram's permalink is best-effort and may be absent), so a
 *  missing link must NOT turn a published test post into a failure.
 *  On failure the exact Worker error comes back. The Worker enforces
 *  setup-incomplete itself — the UI pre-checks `ready` first so the
 *  user sees which items are missing without a round trip. */
export async function sendMetaTestPost(
  workspaceId: string,
  platform: MetaPlatform,
  accessToken: string,
): Promise<MetaTestPostResult> {
  const res = await postMeta<{ externalId?: string; url?: string }>(
    "/meta/test-post",
    workspaceId,
    accessToken,
    { platform },
  );
  if (!res.ok) return res;
  if (typeof res.externalId !== "string") {
    return { ok: false, error: "bad-response" };
  }
  return {
    ok: true,
    externalId: res.externalId,
    url: typeof res.url === "string" ? res.url : undefined,
  };
}

/** Flip a platform's live switch. Turning live ON requires a
 *  verified test post (the Worker enforces this); turning OFF is
 *  always allowed. The UI refreshes the status afterwards — the
 *  effective Live state is ready && liveVerified && liveEnabled. */
export async function setMetaLive(
  workspaceId: string,
  platform: MetaPlatform,
  live: boolean,
  accessToken: string,
): Promise<MetaLiveResult> {
  const res = await postMeta<{ liveEnabled?: boolean }>(
    "/meta/live",
    workspaceId,
    accessToken,
    { platform, live },
  );
  if (!res.ok) return res;
  return { ok: true, liveEnabled: toBool(res.liveEnabled) };
}

// -- Setup helpers (pure, names only — no values) ------------------------

/** Secret names (never values) a platform needs before Connect works. */
export function requiredMetaSecrets(platform: MetaPlatform): MetaSecretKey[] {
  return platform === "facebook"
    ? ["appId", "appSecret", "pageId", "pageToken"]
    : ["appId", "appSecret", "igUserId", "igToken"];
}

/** Required secrets still missing for a platform. With no status
 *  (demo mode, or the Worker not reached) everything is missing. */
export function missingMetaSecrets(
  platform: MetaPlatform,
  status: MetaStatus | null,
): MetaSecretKey[] {
  if (!status) return requiredMetaSecrets(platform);
  return requiredMetaSecrets(platform).filter((key) => !status.meta[key]);
}

/** Effective Live for a platform: ready AND test-post verified AND
 *  the live switch on. Anything else is Demo — never faked. */
export function metaEffectiveLive(platform: MetaPlatform, status: MetaStatus | null): boolean {
  if (!status) return false;
  const p = status[platform];
  return p.ready && p.liveVerified && p.liveEnabled;
}

/** Settings platform-card header badge state for a Meta platform:
 *  "live" only when effectively Live (ready + test-post verified +
 *  live switch on); connected-but-unverified, live-disabled, not
 *  ready, or no status yet all read "demo". The header badge must
 *  never claim Demo while posts really publish, nor Live before a
 *  verified test post. */
export function metaBadgeState(
  platform: MetaPlatform,
  status: MetaStatus | null,
): "live" | "demo" {
  return metaEffectiveLive(platform, status) ? "live" : "demo";
}

/** The Settings "Meta setup" checklist, from the status booleans:
 *  - app: the Meta app exists (id + secret present as Worker secrets).
 *  - permissions: the permissions + App Review step worked — the only
 *    observable proof the Worker can report is that both tokens are
 *    still valid (a page token with pages_manage_posts and an IG token
 *    with instagram_content_publish only exist once the app
 *    has those permissions). There is no separate review-status field
 *    in the /meta/status contract.
 *  - secrets: the Page token, IG user id and IG token are all in
 *    Worker secrets. */
export function metaSetupChecklist(status: MetaStatus | null): {
  app: boolean;
  permissions: boolean;
  secrets: boolean;
} {
  if (!status) return { app: false, permissions: false, secrets: false };
  return {
    app: status.meta.appId && status.meta.appSecret,
    permissions: status.meta.pageTokenValid && status.meta.igTokenValid,
    secrets: status.meta.pageId && status.meta.pageToken && status.meta.igUserId && status.meta.igToken,
  };
}

// -- React hook ------------------------------------------------------------

/** Live Meta status for the current workspace. In demo mode (no
 *  Supabase session) the status stays null — every item Not done and
 *  Connect disabled — until the user supplies the Worker secrets. */
export function useMetaStatus(workspaceId: string | null): {
  status: MetaStatus | null;
  loading: boolean;
  error: string;
  refresh: () => Promise<void>;
} {
  const [status, setStatus] = useState<MetaStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const refresh = useCallback(async () => {
    if (!workspaceId || !supabase) {
      setStatus(null);
      return;
    }
    setLoading(true);
    setError("");
    const { data } = await supabase.auth.getSession();
    const accessToken = data.session?.access_token;
    if (!accessToken) {
      setLoading(false);
      setStatus(null);
      return;
    }
    const res = await fetchMetaStatus(workspaceId, accessToken);
    setLoading(false);
    if (res.ok) {
      setStatus(res.status);
    } else {
      setError(res.error);
      setStatus(null);
    }
  }, [workspaceId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return { status, loading, error, refresh };
}
