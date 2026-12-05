// Workspace manage (Phase A Workstream 2): last-used memory, count
// label, delete guard + typed confirm, rename duplicate check, and
// live rename/delete against a fake Supabase client. No network.
// Runs in node: localStorage is an in-memory stand-in (the module
// only touches it inside functions, never at import time).
import { beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  deleteLiveWorkspace,
  formatCountLabel,
  isDuplicateWorkspaceName,
  isLastWorkspace,
  lastWorkspaceKey,
  loadLastWorkspaceId,
  renameLiveWorkspace,
  resolveCurrentWorkspaceId,
  saveLastWorkspaceId,
  typedConfirmMatches,
  type WorkspaceManageDb,
} from "./workspaceManage";

// In-memory stand-in for localStorage (vitest runs in node here).
const _mem = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", {
  value: {
    getItem: (k: string) => _mem.get(k) ?? null,
    setItem: (k: string, v: string) => {
      _mem.set(k, v);
    },
    removeItem: (k: string) => {
      _mem.delete(k);
    },
    clear: () => {
      _mem.clear();
    },
  },
  configurable: true,
});

class FakeManageDb implements WorkspaceManageDb {
  readonly updates: { row: Record<string, unknown>; column: string; value: unknown }[] = [];
  readonly deletes: { column: string; value: unknown }[] = [];
  updateError: { message: string; code?: string } | null = null;
  deleteError: { message: string; code?: string } | null = null;
  hasUpdate = true;
  hasDelete = true;

  from(_table: string) {
    return {
      update: this.hasUpdate
        ? (row: Record<string, unknown>) => ({
            eq: async (column: string, value: unknown) => {
              this.updates.push({ row, column, value });
              return { error: this.updateError };
            },
          })
        : undefined,
      delete: this.hasDelete
        ? () => ({
            eq: async (column: string, value: unknown) => {
              this.deletes.push({ column, value });
              return { error: this.deleteError };
            },
          })
        : undefined,
    };
  }
}

describe("last-used workspace memory (localStorage, per user)", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("key is per-user so shared browsers do not leak across users", () => {
    expect(lastWorkspaceKey("user_a")).toBe("sh_last_workspace_v1:user_a");
    expect(lastWorkspaceKey("user_a")).not.toBe(lastWorkspaceKey("user_b"));
  });

  it("saves and loads the last-used id for the same user only", () => {
    saveLastWorkspaceId("user_a", "ws_2");
    expect(loadLastWorkspaceId("user_a")).toBe("ws_2");
    expect(loadLastWorkspaceId("user_b")).toBeNull();
  });

  it("returns null with no user and clears on null", () => {
    expect(loadLastWorkspaceId(null)).toBeNull();
    saveLastWorkspaceId("user_a", "ws_2");
    saveLastWorkspaceId("user_a", null);
    expect(loadLastWorkspaceId("user_a")).toBeNull();
  });
});

describe("resolveCurrentWorkspaceId", () => {
  const ids = ["ws_1", "ws_2", "ws_3"];

  it("restores the stored last-used id when it is still in the list", () => {
    expect(resolveCurrentWorkspaceId(null, ids, "ws_2")).toBe("ws_2");
  });

  it("falls back to the first workspace when the stored id is unknown (deleted / revoked)", () => {
    expect(resolveCurrentWorkspaceId(null, ids, "ws_gone")).toBe("ws_1");
    expect(resolveCurrentWorkspaceId(null, ids, null)).toBe("ws_1");
  });

  it("keeps the already-current workspace on a list refresh (no yanking)", () => {
    expect(resolveCurrentWorkspaceId("ws_3", ids, "ws_2")).toBe("ws_3");
  });

  it("falls back to stored/first when the previous id left the list", () => {
    expect(resolveCurrentWorkspaceId("ws_gone", ids, "ws_2")).toBe("ws_2");
    expect(resolveCurrentWorkspaceId("ws_gone", ids, null)).toBe("ws_1");
  });

  it("returns null for an empty list", () => {
    expect(resolveCurrentWorkspaceId(null, [], "ws_1")).toBeNull();
  });
});

describe("switcher count label", () => {
  it('formats "3 / 101" from the i18n template (never a hardcoded 101)', () => {
    expect(formatCountLabel("Workspaces: {count} / {max}", 3, 101)).toBe(
      "Workspaces: 3 / 101",
    );
    expect(formatCountLabel("ওয়ার্কস্পেস: {count} / {max}", 101, 101)).toBe(
      "ওয়ার্কস্পেস: 101 / 101",
    );
  });
});

describe("delete guard + typed confirm", () => {
  it("the last remaining workspace cannot be deleted", () => {
    expect(isLastWorkspace(1)).toBe(true);
    expect(isLastWorkspace(0)).toBe(true);
    expect(isLastWorkspace(2)).toBe(false);
    expect(isLastWorkspace(101)).toBe(false);
  });

  it("typed confirm requires the EXACT name — mismatch blocks, match proceeds", () => {
    expect(typedConfirmMatches("Test Workspace", "Test Workspace")).toBe(true);
    expect(typedConfirmMatches("test workspace", "Test Workspace")).toBe(false);
    expect(typedConfirmMatches("Test Workspace ", "Test Workspace")).toBe(false);
    expect(typedConfirmMatches("", "Test Workspace")).toBe(false);
    expect(typedConfirmMatches("Test", "Test Workspace")).toBe(false);
  });
});

describe("isDuplicateWorkspaceName (rename pre-check)", () => {
  const list = [
    { id: "a", name: "Mojar Dhamaka" },
    { id: "b", name: "Voice of Deen" },
  ];

  it("flags an existing name (normalized, case-insensitive)", () => {
    expect(isDuplicateWorkspaceName(list, "Voice of Deen", "a")).toBe(true);
    expect(isDuplicateWorkspaceName(list, "  voice   of deen ", "a")).toBe(true);
  });

  it("does not flag the workspace being renamed itself, or a fresh name", () => {
    expect(isDuplicateWorkspaceName(list, "Voice of Deen", "b")).toBe(false);
    expect(isDuplicateWorkspaceName(list, "New Hub", "a")).toBe(false);
  });
});

describe("renameLiveWorkspace", () => {
  it("updates the row name by id", async () => {
    const db = new FakeManageDb();
    const res = await renameLiveWorkspace(db, { id: "ws_1", name: "New Name" });
    expect(res).toEqual({ ok: true });
    expect(db.updates).toEqual([
      { row: { name: "New Name" }, column: "id", value: "ws_1" },
    ]);
  });

  it("maps a 23505 unique violation to 'duplicate-name'", async () => {
    const db = new FakeManageDb();
    db.updateError = {
      message:
        'duplicate key value violates unique constraint "workspaces_creator_name_unique_idx"',
      code: "23505",
    };
    const res = await renameLiveWorkspace(db, { id: "ws_1", name: "Taken" });
    expect(res).toEqual({ ok: false, error: "duplicate-name" });
  });

  it("maps any other failure (incl. RLS for a non-owner) to 'rename-failed'", async () => {
    const db = new FakeManageDb();
    db.updateError = { message: "new row violates row-level security policy" };
    const res = await renameLiveWorkspace(db, { id: "ws_1", name: "X" });
    expect(res).toEqual({ ok: false, error: "rename-failed" });
  });

  it("fails honestly when the client has no update()", async () => {
    const db = new FakeManageDb();
    db.hasUpdate = false;
    const res = await renameLiveWorkspace(db, { id: "ws_1", name: "X" });
    expect(res).toEqual({ ok: false, error: "rename-failed" });
    expect(db.updates).toHaveLength(0);
  });
});

describe("deleteLiveWorkspace", () => {  it("deletes the row by id (workspace-owned rows cascade server-side)", async () => {
    const db = new FakeManageDb();
    const res = await deleteLiveWorkspace(db, { id: "ws_1" });
    expect(res).toEqual({ ok: true });
    expect(db.deletes).toEqual([{ column: "id", value: "ws_1" }]);
  });

  it("maps any failure (incl. RLS for a non-owner) to 'delete-failed'", async () => {
    const db = new FakeManageDb();
    db.deleteError = { message: "new row violates row-level security policy" };
    const res = await deleteLiveWorkspace(db, { id: "ws_1" });
    expect(res).toEqual({ ok: false, error: "delete-failed" });
    expect(db.deletes).toHaveLength(1);
  });

  it("fails honestly when the client has no delete()", async () => {
    const db = new FakeManageDb();
    db.hasDelete = false;
    const res = await deleteLiveWorkspace(db, { id: "ws_1" });
    expect(res).toEqual({ ok: false, error: "delete-failed" });
  });
});

describe("rename/delete against a realistic Supabase-shaped client", () => {
  // REGRESSION (live bug 2026-12-05, v0.2.8): Rename and Delete both
  // HUNG in the live app — the dialog stayed open with the button
  // disabled forever, no error, no success — while Create worked.
  //
  // ROOT CAUSE: renameLiveWorkspace / deleteLiveWorkspace extracted
  // the query-builder methods UNBOUND:
  //   const update = db.from("workspaces").update;
  //   await update({ name }).eq("id", id);
  // The real @supabase/postgrest-js PostgrestQueryBuilder.update()
  // and .delete() read `this` (they call this.cloneRequestState()),
  // so an unbound call throws
  //   TypeError: Cannot read properties of undefined (reading 'cloneRequestState')
  // inside the async function — the promise REJECTED. auth.tsx awaited
  // it, and the TopBar modals only had `.then((err) => ...)` with no
  // rejection handler, so setBusy(false) never ran: the button stayed
  // disabled forever. Create worked because createLiveWorkspace calls
  // `.insert(...)` as a METHOD on the builder (bound `this`).
  //
  // WHY THE OLD TESTS MISSED IT: FakeManageDb's update/delete are
  // arrow-function closures with no `this` dependence, so unbound
  // extraction worked fine against the fake. This fake mimics the
  // real client: update()/delete() are class methods that read `this`
  // and throw TypeError when called unbound — exactly like
  // postgrest-js 2.119.2 (verified against the installed package).
  class RealisticQueryBuilder {
    readonly updates: { row: Record<string, unknown>; column: string; value: unknown }[] =
      [];
    readonly deletes: { column: string; value: unknown }[] = [];
    updateError: { message: string; code?: string } | null = null;
    deleteError: { message: string; code?: string } | null = null;

    cloneRequestState() {
      return { url: "https://example.supabase.co/rest/v1/workspaces", headers: {} };
    }

    update(row: Record<string, unknown>) {
      // Throws TypeError when called unbound (this === undefined),
      // exactly like the real PostgrestQueryBuilder.update().
      const { url } = this.cloneRequestState();
      void url;
      return {
        eq: async (column: string, value: unknown) => {
          this.updates.push({ row, column, value });
          return { error: this.updateError };
        },
      };
    }

    delete() {
      const { url } = this.cloneRequestState();
      void url;
      return {
        eq: async (column: string, value: unknown) => {
          this.deletes.push({ column, value });
          return { error: this.deleteError };
        },
      };
    }
  }

  class RealisticManageDb implements WorkspaceManageDb {
    readonly query = new RealisticQueryBuilder();
    from(_table: string) {
      return this.query;
    }
  }

  it("rename resolves (does not hang/reject) against the realistic client", async () => {
    const db = new RealisticManageDb();
    const res = await renameLiveWorkspace(db, { id: "ws_1", name: "New Name" });
    expect(res).toEqual({ ok: true });
    expect(db.query.updates).toEqual([
      { row: { name: "New Name" }, column: "id", value: "ws_1" },
    ]);
  });

  it("delete resolves (does not hang/reject) against the realistic client", async () => {
    const db = new RealisticManageDb();
    const res = await deleteLiveWorkspace(db, { id: "ws_1" });
    expect(res).toEqual({ ok: true });
    expect(db.query.deletes).toEqual([{ column: "id", value: "ws_1" }]);
  });

  it("rename never rejects when the query itself throws — it returns 'rename-failed'", async () => {
    const db = new RealisticManageDb();
    db.query.update = () => {
      throw new Error("network down");
    };
    const res = await renameLiveWorkspace(db, { id: "ws_1", name: "X" });
    expect(res).toEqual({ ok: false, error: "rename-failed" });
  });

  it("delete never rejects when the query itself throws — it returns 'delete-failed'", async () => {
    const db = new RealisticManageDb();
    db.query.delete = () => {
      throw new Error("network down");
    };
    const res = await deleteLiveWorkspace(db, { id: "ws_1" });
    expect(res).toEqual({ ok: false, error: "delete-failed" });
  });
});

describe("switching workspaces does not sign out (auth.tsx wiring)", () => {
  it("switchWorkspace only sets state + remembers the choice — no signOut, no reload", () => {
    // Pinned from source: the switch path is state-only, and the
    // current workspace is resolved through resolveCurrentWorkspaceId
    // (last-used restore) on load. A real render test would need a
    // full AuthProvider + Supabase mock; the pure resolver above
    // covers the selection logic.
    const src = readFileSync(new URL("./auth.tsx", import.meta.url), "utf-8");
    const start = src.indexOf("const switchWorkspace = useCallback(");
    expect(start).toBeGreaterThan(-1);
    const end = src.indexOf("\n  );", start);
    expect(end).toBeGreaterThan(start);
    const block = src.slice(start, end);
    expect(block).toContain("setCurrentWorkspaceId(id)");
    expect(block).toContain("saveLastWorkspaceId");
    expect(block).not.toContain("signOut");
    expect(block).not.toContain("location.reload");
    expect(block).not.toContain("signIn");
    expect(src).toContain("resolveCurrentWorkspaceId(");
    expect(src).toContain("loadLastWorkspaceId(userId)");
  });
});
