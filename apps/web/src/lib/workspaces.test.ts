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
  MAX_WORKSPACES,
  createLiveWorkspace,
  normalizeWorkspaceName,
  validateWorkspaceName,
  type WorkspaceDb,
} from "./workspaces";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface InsertCall {
  table: string;
  row: Record<string, unknown>;
}

interface UpdateCall {
  table: string;
  row: Record<string, unknown>;
  column: string;
  value: unknown;
}

class FakeDb implements WorkspaceDb {
  readonly inserts: InsertCall[] = [];
  readonly updates: UpdateCall[] = [];
  failTable: string | null = null;
  /** Error the workspaces insert returns instead of the generic one. */
  wsError: { message: string; code?: string } | null = null;
  /** When true, the description update reports an error. */
  failUpdate = false;
  /** When true, the description update throws. */
  throwOnUpdate = false;

  from(table: string) {
    return {
      insert: async (row: Record<string, unknown>) => {
        this.inserts.push({ table, row });
        if (this.failTable === table) {
          return { error: { message: `insert into ${table} denied` } };
        }
        if (table === "workspaces" && this.wsError) {
          return { error: this.wsError };
        }
        return { error: null };
      },
      update: (row: Record<string, unknown>) => ({
        eq: async (column: string, value: unknown) => {
          this.updates.push({ table, row, column, value });
          if (this.throwOnUpdate) throw new Error("update exploded");
          if (this.failUpdate) {
            return { error: { message: "update denied" } };
          }
          return { error: null };
        },
      }),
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

describe("MAX_WORKSPACES / normalizeWorkspaceName / validateWorkspaceName", () => {
  it("MAX_WORKSPACES is 101 (must match migration 0021's trigger)", () => {
    expect(MAX_WORKSPACES).toBe(101);
  });

  it("trims and collapses whitespace", () => {
    expect(normalizeWorkspaceName("  Voice   of  Deen  ")).toBe(
      "Voice of Deen",
    );
    expect(normalizeWorkspaceName("\tমজার\n ধামাকা\t")).toBe("মজার ধামাকা");
  });

  it("accepts Bengali and English names", () => {
    expect(validateWorkspaceName("মজার ধামাকা")).toEqual({
      ok: true,
      name: "মজার ধামাকা",
    });
    expect(validateWorkspaceName("Voice of Deen Dastaan")).toEqual({
      ok: true,
      name: "Voice of Deen Dastaan",
    });
    // Normalized (trimmed/collapsed) name is what comes back.
    expect(validateWorkspaceName("  Voice   of Deen  ")).toEqual({
      ok: true,
      name: "Voice of Deen",
    });
  });

  it("rejects empty / whitespace-only names", () => {
    expect(validateWorkspaceName("")).toEqual({
      ok: false,
      error: "empty",
    });
    expect(validateWorkspaceName("   \n\t  ")).toEqual({
      ok: false,
      error: "empty",
    });
  });

  it("rejects names over 100 chars after normalizing, accepts exactly 100", () => {
    expect(validateWorkspaceName("a".repeat(101))).toEqual({
      ok: false,
      error: "too-long",
    });
    expect(validateWorkspaceName("a".repeat(100))).toEqual({
      ok: true,
      name: "a".repeat(100),
    });
    // 101 Bengali chars is too long too (counted in characters, not bytes).
    expect(validateWorkspaceName("অ".repeat(101))).toEqual({
      ok: false,
      error: "too-long",
    });
  });
});

describe("createLiveWorkspace error mapping + description (migration 0021)", () => {
  it("maps the limit trigger error to 'limit-reached' and inserts no membership", async () => {
    const db = new FakeDb();
    db.wsError = {
      message:
        "workspace_limit_reached: user user_1 already has 101 workspaces (max 101)",
    };
    const res = await createLiveWorkspace(db, { userId: "user_1", name: "X" });
    expect(res).toEqual({ ok: false, error: "limit-reached" });
    expect(db.inserts).toHaveLength(1);
  });

  it("maps a 23505 name unique violation to 'duplicate-name'", async () => {
    const db = new FakeDb();
    db.wsError = {
      message:
        'duplicate key value violates unique constraint "workspaces_creator_name_unique_idx"',
      code: "23505",
    };
    const res = await createLiveWorkspace(db, { userId: "user_1", name: "X" });
    expect(res).toEqual({ ok: false, error: "duplicate-name" });
    expect(db.inserts).toHaveLength(1);
  });

  it("still maps an unknown workspace insert error to 'workspace-insert-failed'", async () => {
    const db = new FakeDb();
    db.wsError = { message: "something else broke", code: "XX000" };
    const res = await createLiveWorkspace(db, { userId: "user_1", name: "X" });
    expect(res).toEqual({ ok: false, error: "workspace-insert-failed" });
  });

  it("saves a non-empty description with a separate update after the membership", async () => {
    const db = new FakeDb();
    const res = await createLiveWorkspace(db, {
      userId: "user_1",
      name: "My Hub",
      description: "My channel hub",
    });
    expect(res.ok).toBe(true);
    expect(db.updates).toHaveLength(1);
    expect(db.updates[0]).toEqual({
      table: "workspaces",
      row: { description: "My channel hub" },
      column: "id",
      value: res.ok ? res.workspace.id : undefined,
    });
  });

  it("skips the description update when no description is passed", async () => {
    const db = new FakeDb();
    const res = await createLiveWorkspace(db, { userId: "user_1", name: "X" });
    expect(res.ok).toBe(true);
    expect(db.updates).toHaveLength(0);
  });

  it("skips the description update for a whitespace-only description", async () => {
    const db = new FakeDb();
    const res = await createLiveWorkspace(db, {
      userId: "user_1",
      name: "X",
      description: "   ",
    });
    expect(res.ok).toBe(true);
    expect(db.updates).toHaveLength(0);
  });

  it("a failing description update does NOT fail the create (pre-migration DBs have no description column)", async () => {
    const db = new FakeDb();
    db.failUpdate = true;
    const res = await createLiveWorkspace(db, {
      userId: "user_1",
      name: "X",
      description: "dropped pre-migration",
    });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.workspace.name).toBe("X");
  });

  it("a throwing description update does NOT fail the create", async () => {
    const db = new FakeDb();
    db.throwOnUpdate = true;
    const res = await createLiveWorkspace(db, {
      userId: "user_1",
      name: "X",
      description: "dropped pre-migration",
    });
    expect(res.ok).toBe(true);
  });

  it("still succeeds when the db has no update() at all (minimal fake)", async () => {
    const minimalDb: WorkspaceDb = {
      from(table: string) {
        return {
          insert: async () => ({ error: null }),
        };
      },
    };
    const res = await createLiveWorkspace(minimalDb, {
      userId: "user_1",
      name: "X",
      description: "no update method",
    });
    expect(res.ok).toBe(true);
  });
});
