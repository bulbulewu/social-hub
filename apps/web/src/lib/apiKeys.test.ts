// REST API keys lib tests — Phase 11. No network, no Supabase.
import { describe, expect, it } from "vitest";
import {
  API_KEY_PREFIX,
  apiKeyPrefix,
  createApiKey,
  generateApiKey,
  hashApiKeyValue,
  listApiKeys,
  revokeApiKey,
  type ApiKeyRow,
  type ApiKeysDb,
} from "./apiKeys";

class FakeDb implements ApiKeysDb {
  rows: ApiKeyRow[] = [];
  failInsert = false;

  from(table: string) {
    if (table !== "api_keys") throw new Error(`unexpected table ${table}`);
    const db = this;
    return {
      select() {
        return {
          eq(_column: string, value: unknown) {
            return {
              order() {
                const data = db.rows.filter((r) => r.workspace_id === value);
                return Promise.resolve({ data, error: null });
              },
            };
          },
        };
      },
      insert(row: Record<string, unknown>) {
        if (db.failInsert) {
          return Promise.resolve({ error: { message: "insert denied" } });
        }
        // The full key value must never reach the DB row — only its
        // hash and the public 12-char prefix (which starts with shub_
        // by design).
        expect(row.key_hash).toMatch(/^[0-9a-f]{64}$/);
        expect("key" in row).toBe(false);
        expect(row.key_prefix as string).toHaveLength(12);
        expect((row.key_prefix as string).startsWith("shub_")).toBe(true);
        db.rows.push({
          id: row.id as string,
          workspace_id: row.workspace_id as string,
          name: row.name as string,
          key_prefix: row.key_prefix as string,
          scopes: row.scopes as ApiKeyRow["scopes"],
          created_at: new Date().toISOString(),
          last_used_at: null,
          revoked_at: null,
        });
        return Promise.resolve({ error: null });
      },
      update(patch: Record<string, unknown>) {
        return {
          eq(_column: string, value: unknown) {
            const row = db.rows.find((r) => r.id === value);
            if (row) row.revoked_at = patch.revoked_at as string;
            return Promise.resolve({ error: null });
          },
        };
      },
    };
  }
}

describe("generateApiKey / apiKeyPrefix", () => {
  it("generates shub_ + 43 base64url chars, unique each time", () => {
    const a = generateApiKey();
    const b = generateApiKey();
    expect(a).toMatch(/^shub_[A-Za-z0-9_-]{43}$/);
    expect(a).not.toBe(b);
    expect(apiKeyPrefix(a)).toBe(a.slice(0, 12));
    expect(apiKeyPrefix(a).startsWith(API_KEY_PREFIX)).toBe(true);
  });
});

describe("hashApiKeyValue", () => {
  it("is deterministic SHA-256 hex", async () => {
    const key = generateApiKey();
    const h1 = await hashApiKeyValue(key);
    const h2 = await hashApiKeyValue(key);
    expect(h1).toBe(h2);
    expect(h1).toMatch(/^[0-9a-f]{64}$/);
    expect(await hashApiKeyValue(key + "x")).not.toBe(h1);
  });
});

describe("createApiKey", () => {
  it("inserts only hash + prefix and returns the full key once", async () => {
    const db = new FakeDb();
    const res = await createApiKey(db, {
      workspaceId: "ws-1",
      name: "CI",
      scopes: ["read:posts", "publish"],
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.key).toMatch(/^shub_/);
    expect(res.row.key_prefix).toBe(res.key.slice(0, 12));
    expect(res.row.name).toBe("CI");
    expect(res.row.scopes).toEqual(["read:posts", "publish"]);
    expect(db.rows).toHaveLength(1);
  });

  it("rejects an empty name and empty scopes without touching the DB", async () => {
    const db = new FakeDb();
    expect((await createApiKey(db, { workspaceId: "ws-1", name: "  ", scopes: ["read:posts"] })).ok).toBe(false);
    expect((await createApiKey(db, { workspaceId: "ws-1", name: "x", scopes: [] })).ok).toBe(false);
    expect(db.rows).toHaveLength(0);
  });

  it("returns insert-failed when the DB refuses", async () => {
    const db = new FakeDb();
    db.failInsert = true;
    const res = await createApiKey(db, { workspaceId: "ws-1", name: "x", scopes: ["read:posts"] });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error).toBe("insert-failed");
  });
});

describe("listApiKeys / revokeApiKey", () => {
  it("lists a workspace's keys and revokes one", async () => {
    const db = new FakeDb();
    await createApiKey(db, { workspaceId: "ws-1", name: "one", scopes: ["read:posts"] });
    await createApiKey(db, { workspaceId: "ws-1", name: "two", scopes: ["analytics"] });
    await createApiKey(db, { workspaceId: "ws-2", name: "other", scopes: ["read:posts"] });
    const keys = await listApiKeys(db, "ws-1");
    expect(keys).toHaveLength(2);
    expect(await revokeApiKey(db, keys[0]!.id)).toBe(true);
    const after = await listApiKeys(db, "ws-1");
    expect(after.find((k) => k.id === keys[0]!.id)?.revoked_at).toBeTruthy();
    expect(after.find((k) => k.id === keys[1]!.id)?.revoked_at).toBeNull();
  });
});
