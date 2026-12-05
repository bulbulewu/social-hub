// Tests for lib/connectedAccounts — the shared source of truth
// behind Settings' connected list and the Dashboard's
// "Connected accounts" count. The loader is pure + injectable, so
// these run against a fake Supabase client (no network, no keys).
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  loadConnectedAccountNames,
  type ConnectedAccountsDb,
} from "./connectedAccounts";

type Row = { provider: string | null; display_name: string | null };

/** Fake Supabase client recording the exact query it was asked. */
function fakeDb(rows: Row[] | null) {
  const calls: string[] = [];
  const terminal = {
    eq(column: string, value: string) {
      calls.push(`eq:${column}=${value}`);
      return Promise.resolve({ data: rows });
    },
  };
  const db: ConnectedAccountsDb & { calls: string[] } = {
    calls,
    from(table: string) {
      calls.push(`from:${table}`);
      return {
        select(columns: string) {
          calls.push(`select:${columns}`);
          return {
            eq(column: string, value: string) {
              calls.push(`eq:${column}=${value}`);
              return terminal;
            },
          };
        },
      };
    },
  };
  return db;
}

describe("first-load loading state (live bug 2026-12-05)", () => {
  // On first Dashboard load the app briefly rendered all-zero counts
  // AND the "No accounts connected yet" banner before live data
  // arrived — both wrong until the queries settle. The fix: the
  // hooks expose `loading` and the Dashboard shows a loading state
  // instead of the empty state until the data has loaded. These pins
  // guard the wiring (hooks cannot render in vitest's node env, so
  // the contract is pinned from source, the repo's usual approach).
  it("useConnectedAccounts exposes `loading`, true until the first live load settles", () => {
    const src = readFileSync(
      new URL("./connectedAccounts.ts", import.meta.url),
      "utf-8",
    );
    expect(src).toContain("return { connectedNames, markConnected, loading }");
    expect(src).toContain("setLoading(true)");
    expect(src).toContain("setLoading(false)");
    // A failed load must still clear loading (never spin forever).
    expect(src).toContain(".catch(() => {");
  });

  it("usePosts exposes `loading`, cleared in a finally in refresh()", () => {
    const src = readFileSync(new URL("./posts.tsx", import.meta.url), "utf-8");
    expect(src).toContain("loading: boolean;");
    expect(src).toContain("setLoading(true)");
    expect(src).toContain("} finally {");
    expect(src).toContain("setLoading(false);");
  });

  it("Dashboard gates the empty state and zero counts on loading", () => {
    const src = readFileSync(
      new URL("../pages/Dashboard.tsx", import.meta.url),
      "utf-8",
    );
    expect(src).toContain("const loading = accountsLoading || postsLoading;");
    // Loading state instead of the banner while data is in flight…
    expect(src).toContain("{strings.common.loading}");
    // …and the banner only once loading has finished with 0 accounts.
    expect(src).toContain("connectedCount === 0 && (");
    // Count cards show "…" while loading, never a flash of 0.
    expect(src).toContain('value={loading ? "…" : String(scheduled)}');
    expect(src).toContain('value={loading ? "…" : String(connectedCount)}');
    // The bottom empty state also waits for loading to finish.
    expect(src).toContain("{!loading && posts.length === 0 && (");
  });
});

describe("loadConnectedAccountNames", () => {
  it("queries active social_accounts rows for the workspace only", async () => {
    const db = fakeDb([
      { provider: "youtube", display_name: "Mojar Dhamaka" },
      { provider: "mastodon", display_name: "@mojar_dhamaka@mastodon.social" },
    ]);
    const names = await loadConnectedAccountNames(db, "ws-1");
    expect(names).toEqual({
      youtube: "Mojar Dhamaka",
      mastodon: "@mojar_dhamaka@mastodon.social",
    });
    expect(db.calls).toEqual([
      "from:social_accounts",
      "select:provider, display_name",
      "eq:workspace_id=ws-1",
      "eq:status=active",
    ]);
  });

  it("skips rows without a provider or display name", async () => {
    const db = fakeDb([
      { provider: "telegram", display_name: "Mojar Dhamaka" },
      { provider: null, display_name: "Nameless" },
      { provider: "bluesky", display_name: null },
      { provider: "", display_name: "Empty" },
    ]);
    const names = await loadConnectedAccountNames(db, "ws-1");
    expect(names).toEqual({ telegram: "Mojar Dhamaka" });
  });

  it("returns an empty map when there are no rows", async () => {
    const db = fakeDb(null);
    await expect(loadConnectedAccountNames(db, "ws-1")).resolves.toEqual({});
    const empty = fakeDb([]);
    await expect(loadConnectedAccountNames(empty, "ws-1")).resolves.toEqual({});
  });
});
