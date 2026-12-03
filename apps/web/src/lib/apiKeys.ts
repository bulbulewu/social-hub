// Workspace-scoped REST API keys — Phase 11, features 12 + 13.
//
// A key looks like `shub_<43 base64url chars>` (32 random bytes).
// Generated in the browser, shown ONCE in Settings, and NEVER stored:
// only its SHA-256 hash + a public prefix (first 12 chars) are
// inserted into Supabase `api_keys` (migration 0018). The REST API
// Worker (backend/workers/api) hashes the presented Bearer key and
// looks the hash up. Revocation sets revoked_at — keys are never
// deleted, so a revoked key stays visible in Settings as revoked.
//
// Same "no select-after-insert" rule as workspaces.ts: the row id is
// generated on the client (crypto.randomUUID) and the insert has no
// `.select()`, so the call cannot silently return zero rows under RLS.
export type ApiScope = "read:posts" | "write:posts" | "publish" | "analytics";

export const API_SCOPES: readonly ApiScope[] = [
  "read:posts",
  "write:posts",
  "publish",
  "analytics",
];

export const API_KEY_PREFIX = "shub_";
/** Public prefix stored in the DB so Settings can tell keys apart. */
export const API_KEY_STORED_PREFIX_LENGTH = 12;

export interface ApiKeyRow {
  id: string;
  workspace_id: string;
  name: string;
  key_prefix: string;
  scopes: ApiScope[];
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
}

/** Minimal Supabase surface this module uses (see workspaces.ts). */
export interface ApiKeysDb {
  from(table: string): {
    select(columns?: string): {
      eq(
        column: string,
        value: unknown,
      ): {
        order(
          column: string,
          opts: { ascending: boolean },
        ): PromiseLike<{
          data: ApiKeyRow[] | null;
          error: { message: string } | null;
        }>;
      };
    };
    insert(
      row: Record<string, unknown>,
    ): PromiseLike<{ error: { message: string } | null }>;
    update(patch: Record<string, unknown>): {
      eq(
        column: string,
        value: unknown,
      ): PromiseLike<{ error: { message: string } | null }>;
    };
  };
}

function toHex(bytes: ArrayBuffer): string {
  return [...new Uint8Array(bytes)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** SHA-256 hex of a key value (WebCrypto). The value never leaves the browser. */
export async function hashApiKeyValue(key: string): Promise<string> {
  if (!crypto.subtle) {
    throw new Error("WebCrypto is unavailable in this browser");
  }
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
  return toHex(digest);
}

/** Cryptographically random key: `shub_` + 43 base64url chars. */
export function generateApiKey(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return `shub_${btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}`;
}

/** The public prefix stored in the DB (first 12 chars, e.g. `shub_Ab3dEf`). */
export function apiKeyPrefix(key: string): string {
  return key.slice(0, API_KEY_STORED_PREFIX_LENGTH);
}

export async function listApiKeys(
  db: ApiKeysDb,
  workspaceId: string,
): Promise<ApiKeyRow[]> {
  const { data, error } = await db
    .from("api_keys")
    .select("*")
    .eq("workspace_id", workspaceId)
    .order("created_at", { ascending: false });
  if (error || !data) return [];
  return data;
}

export type CreateApiKeyResult =
  | { ok: true; row: ApiKeyRow; key: string }
  | { ok: false; error: string };

/**
 * Generate a key, insert ONLY its hash + prefix, and return the full
 * key value to the caller — the caller must show it once and then
 * drop it. The value is never stored, logged or sent anywhere else.
 */
export async function createApiKey(
  db: ApiKeysDb,
  input: { workspaceId: string; name: string; scopes: ApiScope[] },
): Promise<CreateApiKeyResult> {
  const name = input.name.trim();
  if (!name) return { ok: false, error: "name-required" };
  const scopes = input.scopes.filter((s) => API_SCOPES.includes(s));
  if (scopes.length === 0) return { ok: false, error: "scope-required" };
  const key = generateApiKey();
  let keyHash: string;
  try {
    keyHash = await hashApiKeyValue(key);
  } catch {
    return { ok: false, error: "webcrypto-unavailable" };
  }
  const row: ApiKeyRow = {
    id: crypto.randomUUID(),
    workspace_id: input.workspaceId,
    name,
    key_prefix: apiKeyPrefix(key),
    scopes,
    created_at: new Date().toISOString(),
    last_used_at: null,
    revoked_at: null,
  };
  const { error } = await db.from("api_keys").insert({
    id: row.id,
    workspace_id: row.workspace_id,
    name: row.name,
    key_prefix: row.key_prefix,
    key_hash: keyHash,
    scopes: row.scopes,
  });
  if (error) return { ok: false, error: "insert-failed" };
  return { ok: true, row, key };
}

export async function revokeApiKey(db: ApiKeysDb, keyId: string): Promise<boolean> {
  const { error } = await db
    .from("api_keys")
    .update({ revoked_at: new Date().toISOString() })
    .eq("id", keyId);
  return !error;
}
