// Connected-account display names — the ONE source of truth both
// Settings and the Dashboard read.
//
// Root cause of the Dashboard bug: Settings queried Supabase
// `social_accounts` inline while the Dashboard hardcoded "0", so the
// two pages disagreed (8 platforms connected in Settings, 0 on the
// Dashboard). Both pages now use this hook, which reads exactly the
// rows Settings read: active accounts for the current workspace.
// Tokens themselves are never readable here (migration 0006) —
// only provider + display_name.
import { useCallback, useEffect, useState } from "react";
import { useAuth } from "./auth";
import { isSupabaseConfigured, supabase } from "./supabase";

/** provider -> account display name, e.g. { youtube: "Mojar Dhamaka" }. */
export type ConnectedAccountNames = Record<string, string>;

/** Minimal shape of the Supabase query used here, so tests can pass
 *  a fake client (the real client is cast with `as unknown as`,
 *  the same pattern Settings already uses for listApiKeys). */
export interface ConnectedAccountsDb {
  from(table: string): {
    select(columns: string): {
      eq(column: string, value: string): {
        eq(
          column: string,
          value: string,
        ): Promise<{
          data: Array<{ provider: string | null; display_name: string | null }> | null;
        }>;
      };
    };
  };
}

/** Load the connected-account names for one workspace: active rows
 *  of `social_accounts` (provider + display_name). Pure + injectable
 *  so tests can pass a fake db. */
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

/** Live connected accounts for the current workspace. In demo mode
 *  (no Supabase keys) this is always empty — the Dashboard then
 *  honestly shows 0 with its "Demo data" label. `markConnected`
 *  lets a just-finished connect flow add its platform immediately,
 *  without waiting for a reload (Settings' TokenConnectForm).
 *
 * `loading` is true until the first load for the current workspace
 * settles (live mode only). It starts true when Supabase is
 * configured so the Dashboard never flashes all-zero counts and the
 * "No accounts connected yet" banner on first paint, before the
 * query has even run (live bug 2026-12-05). */
export function useConnectedAccounts() {
  const { currentWorkspace } = useAuth();
  const [connectedNames, setConnectedNames] = useState<ConnectedAccountNames>({});
  const [loading, setLoading] = useState(isSupabaseConfigured);
  useEffect(() => {
    if (!isSupabaseConfigured || !supabase || !currentWorkspace) {
      setConnectedNames({});
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    void loadConnectedAccountNames(
      supabase as unknown as ConnectedAccountsDb,
      currentWorkspace.id,
    )
      .then((names) => {
        if (!cancelled) {
          setConnectedNames(names);
          setLoading(false);
        }
      })
      .catch(() => {
        // A failed load leaves the previous (empty) names; the
        // Dashboard then shows the empty state honestly instead of
        // spinning forever — but `loading` must clear either way.
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [currentWorkspace]);
  const markConnected = useCallback((platform: string, displayName: string) => {
    setConnectedNames((prev) => ({ ...prev, [platform]: displayName }));
  }, []);
  return { connectedNames, markConnected, loading };
}
