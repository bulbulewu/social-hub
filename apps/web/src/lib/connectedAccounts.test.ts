// Tests for lib/connectedAccounts — the shared source of truth
// behind Settings' connected list and the Dashboard's
// "Connected accounts" count. The loader is pure + injectable, so
// these run against a fake Supabase client (no network, no keys).
import { describe, expect, it } from "vitest";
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
