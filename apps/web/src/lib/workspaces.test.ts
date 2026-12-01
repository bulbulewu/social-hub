// Regression tests for the workspace-persistence bug (2026-11-30):
// the old createWorkspace did `.insert(...).select("id").single()`.
// PostgREST applies the SELECT RLS policy to INSERT...SELECT results,
// and before the membership row exists the new workspace is invisible
// to its own creator — so the select returned 0 rows, the app fell
// back to a local-only workspace, and the workspace vanished on reload
// while the UI still showed "created".
//
// The fake client below deliberately has NO `.select` method on its
// insert builder: if the implementation ever goes back to
// select-after-insert, every test here throws instead of passing.
import { describe, expect, it } from "vitest";
import {
  createLiveWorkspace,
  type WorkspaceDb,
} from "./workspaces";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface InsertCall {
  table: string;
  row: Record<string, unknown>;
}

class FakeDb implements WorkspaceDb {
  readonly inserts: InsertCall[] = [];
  failTable: string | null = null;

  from(table: string) {
    return {
      insert: async (row: Record<string, unknown>) => {
        this.inserts.push({ table, row });
        if (this.failTable === table) {
          return { error: { message: `insert into ${table} denied` } };
        }
        return { error: null };
      },
    };
  }
}

describe("createLiveWorkspace", () => {
  it("inserts the workspace with a client-generated UUID, then the owner membership", async () => {
    const db = new FakeDb();
    const res = await createLiveWorkspace(db, {
      userId: "user_1",
      name: "Social Hub",
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.workspace.id).toMatch(UUID_RE);
    expect(res.workspace.name).toBe("Social Hub");
    expect(res.workspace.role).toBe("owner");
    expect(db.inserts).toHaveLength(2);
    const [ws, member] = db.inserts;
    expect(ws!.table).toBe("workspaces");
    expect(ws!.row.id).toBe(res.workspace.id);
    expect(ws!.row.name).toBe("Social Hub");
    expect(ws!.row.created_by).toBe("user_1");
    // The membership references the SAME id the workspace was created with.
    expect(member!.table).toBe("workspace_members");
    expect(member!.row.workspace_id).toBe(res.workspace.id);
    expect(member!.row.user_id).toBe("user_1");
    expect(member!.row.role).toBe("owner");
  });

  it("never calls .select() on the insert (the fake builder has no such method)", async () => {
    const db = new FakeDb();
    // If the implementation called .select("id").single() on the
    // insert result, this would throw a TypeError here.
    const res = await createLiveWorkspace(db, { userId: "user_1", name: "X" });
    expect(res.ok).toBe(true);
    expect(db.inserts).toHaveLength(2);
  });

  it("returns an error and inserts no membership when the workspace insert fails", async () => {
    const db = new FakeDb();
    db.failTable = "workspaces";
    const res = await createLiveWorkspace(db, { userId: "user_1", name: "X" });
    expect(res).toEqual({ ok: false, error: "workspace-insert-failed" });
    expect(db.inserts).toHaveLength(1);
    expect(db.inserts[0]!.table).toBe("workspaces");
  });

  it("returns an error (never a fake success) when the membership insert fails", async () => {
    const db = new FakeDb();
    db.failTable = "workspace_members";
    const res = await createLiveWorkspace(db, { userId: "user_1", name: "X" });
    expect(res).toEqual({ ok: false, error: "membership-insert-failed" });
    expect(db.inserts).toHaveLength(2);
  });
});
