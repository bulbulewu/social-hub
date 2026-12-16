// Meta (Facebook + Instagram) per-workspace connection helpers
// (web app side, v0.4.0 Phase 1).
//
// Each workspace connects its OWN Page / IG account: the owner
// types that workspace's Page id + token (or IG id + token) in
// Settings, the Worker verifies the identity against Graph
// (/meta/preview, saves nothing), the UI asks "Connect Facebook
// Page: <name> (<id>) to workspace <workspace>?", and only on
// Confirm does /meta/connect store it — encrypted server-side.
// Cancel saves nothing. Connect never sends a test post; that is
// a separate explicit button with its own confirmation.
//
// Status is workspace-scoped: identity (name + id), verified
// (live Graph read with this workspace's token), and live state.
// Another workspace's connection never counts here. Tokens and
// ciphertext are never returned to the browser.
import { useCallback, useEffect, useState } from "react";
import { SCHEDULER_WORKER_URL } from "./youtubeConnect";
import { supabase } from "./supabase";

export type MetaPlatform = "facebook" | "instagram";

export const META_PLATFORMS: readonly MetaPlatform[] = ["facebook", "instagram"];

/** App-level server setup booleans — never values. pageId/pageToken/
 *  igUserId/igToken describe the legacy global secrets (claim seed
 *  only); pageTokenValid/igTokenValid now mean THIS workspace's
 *  stored token passed a live Graph read. */
export interface MetaSecretPresence {
  appId: boolean;
  appSecret: boolean;
  encryptionKey: boolean;
  pageId: boolean;
  pageToken: boolean;
  igUserId: boolean;
  igToken: boolean;
  pageTokenValid: boolean;
  igTokenValid: boolean;
}

export type MetaSecretKey = keyof MetaSecretPresence;

/** Per-workspace, per-platform connection state. */
export interface MetaPlatformStatus {
  /** connected && verified (live Graph read just succeeded). */
  ready: boolean;
  connected: boolean;
  verified: boolean;
  displayName: string | null;
  externalAccountId: string | null;
  liveVerified: boolean;
  liveEnabled: boolean;
  /** This workspace may claim the legacy global connection. */
  claimAvailable: boolean;
  /** Old shared-setup link with no per-workspace row (wrong-Page
   *  cleanup case): shown with a Disconnect offer, never counted
   *  as connected/live. */
  legacyConnected: boolean;
  legacyDisplayName: string | null;
  legacyExternalAccountId: string | null;
  expectedDisplayName: string | null;
  nameMismatch: boolean;
}

export interface MetaStatus {
  workspaceName: string | null;
  migrationRequired: boolean;
  meta: MetaSecretPresence;
  facebook: MetaPlatformStatus;
  instagram: MetaPlatformStatus;
}

export interface MetaCredentialsInput {
  accountId: string;
  accessToken: string;
  linkedPageId?: string;
  pageAccessToken?: string;
}

export interface MetaIdentity {
  displayName: string;
  externalAccountId: string;
  linkedPageId: string | null;
  workspaceName: string | null;
}

export type MetaResult<T extends object = object> =
  | ({ ok: true } & T)
  | {
      ok: false;
      error: string;
      errorCode?: string;
      missing?: string[];
    };

export type MetaStatusResult = MetaResult<{ status: MetaStatus }>;
export type MetaIdentityResult = MetaResult<{ identity: MetaIdentity }>;
export type MetaTestPostResult = MetaResult<{
  externalId: string;
  url?: string;
  displayName?: string;
  externalAccountId?: string;
}>;
export type MetaLiveResult = MetaResult<{ liveEnabled: boolean }>;

const EMPTY_PLATFORM: MetaPlatformStatus = {
  ready: false,
  connected: false,
  verified: false,
  displayName: null,
  externalAccountId: null,
  liveVerified: false,
  liveEnabled: false,
  claimAvailable: false,
  legacyConnected: false,
  legacyDisplayName: null,
  legacyExternalAccountId: null,
  expectedDisplayName: null,
  nameMismatch: false,
};

export const EMPTY_META_STATUS: MetaStatus = {
  workspaceName: null,
  migrationRequired: false,
  meta: {
    appId: false,
    appSecret: false,
    encryptionKey: false,
    pageId: false,
    pageToken: false,
    igUserId: false,
    igToken: false,
    pageTokenValid: false,
    igTokenValid: false,
  },
  facebook: { ...EMPTY_PLATFORM },
  instagram: { ...EMPTY_PLATFORM },
};

function toBool(value: unknown): boolean {
  return value === true;
}

function toStr(value: unknown): string | null {
  return typeof value === "string" && value ? value : null;
}

function normalizeStatus(body: Record<string, unknown>): MetaStatus {
  const meta = (body.meta ?? {}) as Record<string, unknown>;
  const platform = (key: string): MetaPlatformStatus => {
    const p = (body[key] ?? {}) as Record<string, unknown>;
    return {
      ready: toBool(p.ready),
      connected: toBool(p.connected),
      verified: toBool(p.verified),
      displayName: toStr(p.displayName),
      externalAccountId: toStr(p.externalAccountId),
      liveVerified: toBool(p.liveVerified),
      liveEnabled: toBool(p.liveEnabled),
      claimAvailable: toBool(p.claimAvailable),
      legacyConnected: toBool(p.legacyConnected),
      legacyDisplayName: toStr(p.legacyDisplayName),
      legacyExternalAccountId: toStr(p.legacyExternalAccountId),
      expectedDisplayName: toStr(p.expectedDisplayName),
      nameMismatch: toBool(p.nameMismatch),
    };
  };
  return {
    workspaceName: toStr(body.workspaceName),
    migrationRequired: toBool(body.migrationRequired),
    meta: {
      appId: toBool(meta.appId),
      appSecret: toBool(meta.appSecret),
      encryptionKey: toBool(meta.encryptionKey),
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

export async function fetchMetaStatus(
  workspaceId: string,
  accessToken: string,
): Promise<MetaStatusResult> {
  const res = await postMeta<Record<string, unknown>>(
    "/meta/status",
    workspaceId,
    accessToken,
  );
  if (!res.ok) return res;
  return { ok: true, status: normalizeStatus(res as unknown as Record<string, unknown>) };
}

function toIdentity(res: Record<string, unknown>): MetaIdentity | null {
  const displayName = toStr(res.displayName);
  const externalAccountId = toStr(res.externalAccountId);
  if (!displayName || !externalAccountId) return null;
  return {
    displayName,
    externalAccountId,
    linkedPageId: toStr(res.linkedPageId),
    workspaceName: toStr(res.workspaceName),
  };
}

/** Step 1 of connect: verify typed credentials, get the identity
 *  for the confirmation dialog. Saves nothing. */
export async function previewMetaConnection(
  workspaceId: string,
  platform: MetaPlatform,
  credentials: MetaCredentialsInput,
  accessToken: string,
): Promise<MetaIdentityResult> {
  const res = await postMeta<Record<string, unknown>>(
    "/meta/preview",
    workspaceId,
    accessToken,
    { platform, credentials },
  );
  if (!res.ok) return res;
  const identity = toIdentity(res as unknown as Record<string, unknown>);
  return identity ? { ok: true, identity } : { ok: false, error: "bad-response" };
}

/** Step 2: the user confirmed the identity — save this workspace's
 *  encrypted connection. Never publishes anything. */
export async function connectMeta(
  workspaceId: string,
  platform: MetaPlatform,
  credentials: MetaCredentialsInput,
  confirmedExternalAccountId: string,
  accessToken: string,
): Promise<MetaIdentityResult> {
  const res = await postMeta<Record<string, unknown>>(
    "/meta/connect",
    workspaceId,
    accessToken,
    { platform, credentials, confirmedExternalAccountId },
  );
  if (!res.ok) return res;
  const identity = toIdentity(res as unknown as Record<string, unknown>);
  return identity ? { ok: true, identity } : { ok: false, error: "bad-response" };
}

export async function disconnectMeta(
  workspaceId: string,
  platform: MetaPlatform,
  accessToken: string,
): Promise<MetaResult> {
  return postMeta("/meta/disconnect", workspaceId, accessToken, { platform });
}

/** One-time legacy claim (already-verified workspace, owner only):
 *  preview identity, then confirm. */
export async function previewMetaClaim(
  workspaceId: string,
  platform: MetaPlatform,
  accessToken: string,
): Promise<MetaIdentityResult> {
  const res = await postMeta<Record<string, unknown>>(
    "/meta/claim-preview",
    workspaceId,
    accessToken,
    { platform },
  );
  if (!res.ok) return res;
  const identity = toIdentity(res as unknown as Record<string, unknown>);
  return identity ? { ok: true, identity } : { ok: false, error: "bad-response" };
}

export async function claimMeta(
  workspaceId: string,
  platform: MetaPlatform,
  confirmedExternalAccountId: string,
  accessToken: string,
): Promise<MetaIdentityResult> {
  const res = await postMeta<Record<string, unknown>>(
    "/meta/claim",
    workspaceId,
    accessToken,
    { platform, confirmedExternalAccountId },
  );
  if (!res.ok) return res;
  const identity = toIdentity(res as unknown as Record<string, unknown>);
  return identity ? { ok: true, identity } : { ok: false, error: "bad-response" };
}

export async function setMetaExpectedName(
  workspaceId: string,
  platform: MetaPlatform,
  expectedDisplayName: string | null,
  accessToken: string,
): Promise<MetaResult<{ nameMismatch: boolean }>> {
  const res = await postMeta<{ nameMismatch?: unknown }>(
    "/meta/expected-name",
    workspaceId,
    accessToken,
    { platform, expectedDisplayName },
  );
  if (!res.ok) return res;
  return { ok: true, nameMismatch: toBool(res.nameMismatch) };
}

/** Explicit test post (separate button + confirmation in the UI).
 *  Returns the real platform post id + link, or the exact error. */
export async function sendMetaTestPost(
  workspaceId: string,
  platform: MetaPlatform,
  accessToken: string,
): Promise<MetaTestPostResult> {
  const res = await postMeta<{
    externalId?: string;
    url?: string;
    displayName?: string;
    externalAccountId?: string;
  }>("/meta/test-post", workspaceId, accessToken, { platform });
  if (!res.ok) return res;
  if (typeof res.externalId !== "string") {
    return { ok: false, error: "bad-response" };
  }
  return {
    ok: true,
    externalId: res.externalId,
    url: typeof res.url === "string" ? res.url : undefined,
    displayName: toStr(res.displayName) ?? undefined,
    externalAccountId: toStr(res.externalAccountId) ?? undefined,
  };
}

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

// -- Pure helpers ---------------------------------------------------------

/** Fill {name} / {id} / {workspace} / {platform} placeholders in an
 *  i18n confirmation template. */
export function fillConfirmation(
  template: string,
  values: Record<string, string>,
): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in values ? values[key]! : match,
  );
}

/** App-level server secrets a Meta connect needs (names only).
 *  Page/IG credentials are per-workspace, typed in Settings. */
export function requiredMetaSecrets(_platform: MetaPlatform): MetaSecretKey[] {
  return ["appId", "appSecret", "encryptionKey"];
}

export function missingMetaSecrets(
  platform: MetaPlatform,
  status: MetaStatus | null,
): MetaSecretKey[] {
  if (!status) return requiredMetaSecrets(platform);
  return requiredMetaSecrets(platform).filter((key) => !status.meta[key]);
}

/** Effective Live: THIS workspace has a verified connection (live
 *  Graph read with its own token) and the live switch is on.
 *  Connected-but-unverified, legacy-only, or another workspace's
 *  connection never counts — the Demo badge stays. */
export function metaEffectiveLive(platform: MetaPlatform, status: MetaStatus | null): boolean {
  if (!status) return false;
  const p = status[platform];
  return p.connected && p.verified && p.liveEnabled;
}

export function metaBadgeState(
  platform: MetaPlatform,
  status: MetaStatus | null,
): "live" | "demo" {
  return metaEffectiveLive(platform, status) ? "live" : "demo";
}

/** Display state for a per-workspace Meta account card (e.g. the
 *  Dashboard Growth section's Facebook Page card). Derived ONLY
 *  from this workspace's live status — never a hardcoded reason.
 *  "unknown" = status not loaded yet (or fetch failed / demo mode),
 *  so the UI must not claim "not connected" yet. A legacy
 *  shared-setup link is shown as itself, never as connected. */
export type MetaCardState =
  | {
      kind: "connected";
      displayName: string | null;
      externalAccountId: string | null;
      live: boolean;
    }
  | {
      kind: "legacy";
      displayName: string | null;
      externalAccountId: string | null;
    }
  | { kind: "not-connected" }
  | { kind: "unknown" };

export function metaCardState(
  platform: MetaPlatform,
  status: MetaStatus | null,
): MetaCardState {
  if (!status) return { kind: "unknown" };
  const p = status[platform];
  if (p.connected) {
    return {
      kind: "connected",
      displayName: p.displayName,
      externalAccountId: p.externalAccountId,
      live: metaEffectiveLive(platform, status),
    };
  }
  if (p.legacyConnected) {
    return {
      kind: "legacy",
      displayName: p.legacyDisplayName,
      externalAccountId: p.legacyExternalAccountId,
    };
  }
  return { kind: "not-connected" };
}

/** Settings "Meta setup" checklist:
 *  - app: Meta app id + secret present as Worker secrets.
 *  - permissions: a workspace token verified live (proof the app
 *    permissions work), or a legacy token still present.
 *  - secrets: encryption key set and migration 0023 applied, so
 *    per-workspace tokens can be stored. */
export function metaSetupChecklist(status: MetaStatus | null): {
  app: boolean;
  permissions: boolean;
  secrets: boolean;
} {
  if (!status) return { app: false, permissions: false, secrets: false };
  return {
    app: status.meta.appId && status.meta.appSecret,
    permissions:
      status.facebook.verified ||
      status.instagram.verified ||
      status.meta.pageToken ||
      status.meta.igToken,
    secrets: status.meta.encryptionKey && !status.migrationRequired,
  };
}

// -- React hook ------------------------------------------------------------

/** Live Meta status for the current workspace. Clears immediately
 *  on workspace switch so workspace A's identity never shows in B. */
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
    setStatus(null);
    void refresh();
  }, [refresh]);

  return { status, loading, error, refresh };
}
