// Connected-account identities — the ONE source of truth both
// Settings and the Dashboard read (v0.4.0 Phase 1: name + external
// id, workspace-scoped, verified-only counting).
//
// Rows come from `social_accounts` (active rows for the CURRENT
// workspace only). Tokens are never readable here — only provider,
// display_name and external_account_id. For Facebook/Instagram an
// active row alone is NOT proof of a live connection (the old
// shared-setup link): Meta platforms count only when the Worker's
// per-workspace status says connected + verified + live-enabled
// (see countVerifiedConnected). Other platforms' active rows were
// verified against their platform API at connect time.
import { useCallback, useEffect, useState } from "react";
import { useAuth } from "./auth";
import { isSupabaseConfigured, supabase } from "./supabase";
import { SCHEDULER_WORKER_URL } from "./youtubeConnect";
import { metaEffectiveLive, type MetaStatus } from "./metaStatus";

/** provider -> account display name, e.g. { youtube: "Mojar Dhamaka" }. */
export type ConnectedAccountNames = Record<string, string>;

export interface ConnectedAccountDetail {
  provider: string;
  displayName: string;
  externalAccountId: string | null;
  /** social_accounts.id — exact target for bulk scheduling. */
  accountId?: string | null;
}

export type ConnectedAccountDetails = Record<string, ConnectedAccountDetail>;

/** Minimal shape of the Supabase query used here, so tests can pass
 *  a fake client. */
export interface ConnectedAccountsDb {
  from(table: string): {
    select(columns: string): {
      eq(column: string, value: string): {
        eq(
          column: string,
          value: string,
        ): Promise<{
          data: Array<{
            id?: string | null;
            provider: string | null;
            display_name: string | null;
            external_account_id?: string | null;
          }> | null;
        }>;
      };
    };
  };
}

/** Load connected-account names for one workspace (active rows). */
export async function loadConnectedAccountNames(
  db: ConnectedAccountsDb,
  workspaceId: string,
): Promise<ConnectedAccountNames> {
  const { data } = await db
    .from("social_accounts")
    .select("provider, display_name")
    .eq("workspace_id", workspaceId)
    .eq("status", "active");
  const names: ConnectedAccountNames = {};
  for (const row of data ?? []) {
    if (row.provider && row.display_name) names[row.provider] = row.display_name;
  }
  return names;
}

/** Load connected-account identities (name + external id) for one
 *  workspace. Strictly workspace-scoped: another workspace's rows
 *  are never returned. */
export async function loadConnectedAccounts(
  db: ConnectedAccountsDb,
  workspaceId: string,
): Promise<ConnectedAccountDetails> {
  const { data } = await db
    .from("social_accounts")
    .select("id, provider, display_name, external_account_id")
    .eq("workspace_id", workspaceId)
    .eq("status", "active");
  const details: ConnectedAccountDetails = {};
  for (const row of data ?? []) {
    if (row.provider && row.display_name) {
      details[row.provider] = {
        provider: row.provider,
        displayName: row.display_name,
        externalAccountId: row.external_account_id ?? null,
        accountId: row.id ?? null,
      };
    }
  }
  return details;
}

/** Every active account row for one workspace as a LIST — unlike the
 *  provider-keyed record above, multiple accounts on one platform
 *  (e.g. two YouTube channels) all survive. Bulk scheduling selects
 *  from this list so targets are exact accounts, never "the platform". */
export async function loadConnectedAccountList(
  db: ConnectedAccountsDb,
  workspaceId: string,
): Promise<ConnectedAccountDetail[]> {
  const { data } = await db
    .from("social_accounts")
    .select("id, provider, display_name, external_account_id")
    .eq("workspace_id", workspaceId)
    .eq("status", "active");
  const out: ConnectedAccountDetail[] = [];
  for (const row of data ?? []) {
    if (row.provider && row.display_name) {
      out.push({
        provider: row.provider,
        displayName: row.display_name,
        externalAccountId: row.external_account_id ?? null,
        accountId: row.id ?? null,
      });
    }
  }
  return out;
}

/** Accounts whose stored token died (scheduler flipped status to
 *  needs_reconnect after a permanent auth/refresh failure). Settings
 *  shows a reconnect warning for these instead of a false Live badge;
 *  they never count as connected. */
export async function loadNeedsReconnectAccounts(
  db: ConnectedAccountsDb,
  workspaceId: string,
): Promise<ConnectedAccountDetails> {
  const { data } = await db
    .from("social_accounts")
    .select("id, provider, display_name, external_account_id")
    .eq("workspace_id", workspaceId)
    .eq("status", "needs_reconnect");
  const details: ConnectedAccountDetails = {};
  for (const row of data ?? []) {
    if (row.provider && row.display_name) {
      details[row.provider] = {
        provider: row.provider,
        displayName: row.display_name,
        externalAccountId: row.external_account_id ?? null,
        accountId: row.id ?? null,
      };
    }
  }
  return details;
}

const META_PROVIDERS = new Set(["facebook", "instagram"]);

/**
 * Verified-live connected accounts for the Dashboard count + list.
 * Non-Meta active rows count (verified at connect). Facebook /
 * Instagram count ONLY with a per-workspace verified live
 * connection from the Worker status — a legacy shared-setup row or
 * another workspace's connection never counts. Identity shown is
 * the Worker's live-fetched name/id for Meta.
 */
export function verifiedConnectedAccounts(
  details: ConnectedAccountDetails,
  metaStatus: MetaStatus | null,
): ConnectedAccountDetail[] {
  const out: ConnectedAccountDetail[] = [];
  for (const detail of Object.values(details)) {
    if (!META_PROVIDERS.has(detail.provider)) {
      out.push(detail);
    }
  }
  for (const platform of ["facebook", "instagram"] as const) {
    if (metaEffectiveLive(platform, metaStatus)) {
      const p = metaStatus![platform];
      out.push({
        provider: platform,
        displayName: p.displayName ?? details[platform]?.displayName ?? platform,
        externalAccountId:
          p.externalAccountId ?? details[platform]?.externalAccountId ?? null,
        accountId: details[platform]?.accountId ?? null,
      });
    }
  }
  return out.sort((a, b) => a.provider.localeCompare(b.provider));
}

export function countVerifiedConnected(
  details: ConnectedAccountDetails,
  metaStatus: MetaStatus | null,
): number {
  return verifiedConnectedAccounts(details, metaStatus).length;
}

/** Disconnect a platform from the current workspace via the Worker
 *  (deletes stored tokens server-side, revokes the account row).
 *  Only this workspace is touched. */
export async function disconnectAccount(
  workspaceId: string,
  provider: string,
  accessToken: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  let res: Response;
  try {
    res = await fetch(`${SCHEDULER_WORKER_URL}/accounts/disconnect`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({ workspaceId, provider }),
    });
  } catch {
    return { ok: false, error: "network" };
  }
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    return {
      ok: false,
      error: typeof body.error === "string" ? body.error : `http-${res.status}`,
    };
  }
  return { ok: true };
}

/** Live connected accounts for the current workspace. Clears on
 *  workspace switch so the previous workspace's accounts never
 *  flash in the new one. `loading` is true until the first load
 *  for the current workspace settles (live mode only). */
export function useConnectedAccounts() {
  const { currentWorkspace } = useAuth();
  const [connectedDetails, setConnectedDetails] =
    useState<ConnectedAccountDetails>({});
  const [needsReconnect, setNeedsReconnect] =
    useState<ConnectedAccountDetails>({});
  const [loading, setLoading] = useState(isSupabaseConfigured);
  const refresh = useCallback(async () => {
    if (!isSupabaseConfigured || !supabase || !currentWorkspace) {
      setConnectedDetails({});
      setNeedsReconnect({});
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const db = supabase as unknown as ConnectedAccountsDb;
      const [details, reconnect] = await Promise.all([
        loadConnectedAccounts(db, currentWorkspace.id),
        loadNeedsReconnectAccounts(db, currentWorkspace.id).catch(
          () => ({}) as ConnectedAccountDetails,
        ),
      ]);
      setConnectedDetails(details);
      setNeedsReconnect(reconnect);
    } catch {
      // A failed load shows the empty state honestly instead of
      // spinning forever — but `loading` must clear either way.
    } finally {
      setLoading(false);
    }
  }, [currentWorkspace]);
  useEffect(() => {
    setConnectedDetails({});
    setNeedsReconnect({});
    void refresh();
  }, [refresh]);
  const markConnected = useCallback(
    (platform: string, displayName: string, externalAccountId?: string | null) => {
      setConnectedDetails((prev) => ({
        ...prev,
        [platform]: {
          provider: platform,
          displayName,
          externalAccountId: externalAccountId ?? prev[platform]?.externalAccountId ?? null,
        },
      }));
    },
    [],
  );
  const markDisconnected = useCallback((platform: string) => {
    setConnectedDetails((prev) => {
      const next = { ...prev };
      delete next[platform];
      return next;
    });
  }, []);
  const connectedNames: ConnectedAccountNames = Object.fromEntries(
    Object.values(connectedDetails).map((d) => [d.provider, d.displayName]),
  );
  return {
    connectedNames,
    connectedDetails,
    needsReconnect,
    markConnected,
    markDisconnected,
    refresh,
    loading,
  };
}
