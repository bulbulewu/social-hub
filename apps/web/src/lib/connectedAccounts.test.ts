// Tests for lib/connectedAccounts — the shared source of truth
// behind Settings' connected list and the Dashboard's
// "Connected accounts" count. The loader is pure + injectable, so
// these run against a fake Supabase client (no network, no keys).
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  countVerifiedConnected,
  loadConnectedAccountNames,
  loadConnectedAccounts,
  loadNeedsReconnectAccounts,
  verifiedConnectedAccounts,
  type ConnectedAccountsDb,
} from "./connectedAccounts";
import { EMPTY_META_STATUS, type MetaStatus } from "./metaStatus";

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
    expect(src).toContain("markDisconnected");
    expect(src).toContain("setConnectedDetails({});");
    expect(src).toContain("setLoading(true)");
    expect(src).toContain("setLoading(false)");
    // A failed load must still clear loading (never spin forever).
    expect(src).toContain("} finally {");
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
    expect(src).toContain(
      "const loading = accountsLoading || postsLoading || metaLoading;",
    );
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

describe("E: verified connected count (Dashboard)", () => {
  const details = {
    youtube: { provider: "youtube", displayName: "মজার ধামাকা", externalAccountId: "ch_1" },
    facebook: { provider: "facebook", displayName: "মজার ধামাকা", externalAccountId: "page_mojar" },
    instagram: { provider: "instagram", displayName: "mojar_dhamaka_bd", externalAccountId: "ig_mojar" },
  };

  it("empty workspace shows 0, no demo numbers", () => {
    expect(countVerifiedConnected({}, null)).toBe(0);
    expect(countVerifiedConnected({}, EMPTY_META_STATUS)).toBe(0);
    expect(verifiedConnectedAccounts({}, null)).toEqual([]);
  });

  it("legacy/unverified Meta rows do not count; other platforms do", () => {
    // No Worker status (or legacy-only): only YouTube counts.
    expect(countVerifiedConnected(details, null)).toBe(1);
    const legacy = structuredClone(EMPTY_META_STATUS) as MetaStatus;
    legacy.facebook.legacyConnected = true;
    legacy.facebook.legacyDisplayName = "মজার ধামাকা";
    expect(countVerifiedConnected(details, legacy)).toBe(1);
  });

  it("verified live Meta connections count with live identity name+id", () => {
    const status = structuredClone(EMPTY_META_STATUS) as MetaStatus;
    status.facebook = {
      ...status.facebook,
      connected: true,
      verified: true,
      ready: true,
      liveEnabled: true,
      displayName: "Voice of Deen Dastaan",
      externalAccountId: "page_voice",
    };
    const list = verifiedConnectedAccounts(details, status);
    expect(list).toHaveLength(2);
    expect(list.find((a) => a.provider === "facebook")).toEqual({
      provider: "facebook",
      displayName: "Voice of Deen Dastaan",
      externalAccountId: "page_voice",
      accountId: null,
    });
    // Live switch off -> not counted as live.
    status.facebook.liveEnabled = false;
    expect(countVerifiedConnected(details, status)).toBe(1);
  });

  it("loadConnectedAccounts is workspace-scoped and returns ids", async () => {
    const db = fakeDb([
      { provider: "facebook", display_name: "Voice of Deen Dastaan" },
    ]) as ConnectedAccountsDb & { calls: string[] };
    const loaded = await loadConnectedAccounts(db, "ws_voice");
    expect(loaded.facebook?.displayName).toBe("Voice of Deen Dastaan");
    expect(db.calls).toContain("eq:workspace_id=ws_voice");
    expect(db.calls).toContain("select:id, provider, display_name, external_account_id");
  });
});

describe("loadNeedsReconnectAccounts", () => {
  it("queries only needs_reconnect rows for the workspace", async () => {
    const db = fakeDb([
      { provider: "linkedin", display_name: "Alice LinkedIn" },
    ] as Row[]);
    const out = await loadNeedsReconnectAccounts(db, "ws_1");
    expect(out["linkedin"]?.displayName).toBe("Alice LinkedIn");
    expect(db.calls).toContain("eq:workspace_id=ws_1");
    expect(db.calls).toContain("eq:status=needs_reconnect");
  });
});
