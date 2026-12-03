// REST API key auth — Phase 11, features 12 + 13.
//
// A key looks like `shub_<43 base64url chars>` (32 random bytes).
// Only its SHA-256 hash + a public prefix (first 12 chars) are ever
// stored — in Supabase `api_keys` (migration 0018), written by the
// Settings page in the web app. The full value is shown ONCE at
// creation and never stored, logged or sent anywhere. This Worker
// hashes the presented Bearer key (WebCrypto — available in Workers
// and in Node 20+ for tests) and looks the hash up with the service
// role key; a revoked key (revoked_at set) never authenticates.
// Same hash/verify pattern as the MCP token (packages/mcp-server/
// src/auth.ts), extended with workspace scoping + per-endpoint scopes.

export type ApiScope = "read:posts" | "write:posts" | "publish" | "analytics";

export const API_SCOPES: readonly ApiScope[] = [
  "read:posts",
  "write:posts",
  "publish",
  "analytics",
];

export const KEY_PREFIX = "shub_";
/** Public prefix stored in the DB so Settings can tell keys apart. */
export const STORED_PREFIX_LENGTH = 12;

/** The key row as the Worker reads it (service role, by hash). */
export interface ApiKeyRow {
  id: string;
  workspace_id: string;
  scopes: string[];
  revoked_at: string | null;
}

/** SHA-256 hex of a key value (WebCrypto). */
export async function hashApiKey(key: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(key),
  );
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** Constant-time compare of two hex hashes (same length required). */
export function hashesEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export function isApiKeyFormat(key: string): boolean {
  return key.startsWith(KEY_PREFIX) && key.length === KEY_PREFIX.length + 43;
}

/** Pull the Bearer token out of an Authorization header, or null. */
export function bearerToken(request: Request): string | null {
  const header = request.headers.get("Authorization");
  if (!header || !header.startsWith("Bearer ")) return null;
  const token = header.slice("Bearer ".length).trim();
  return token ? token : null;
}

/** True when the key row is usable: not revoked and has the scope. */
export function keyHasScope(key: ApiKeyRow, scope: ApiScope): boolean {
  if (key.revoked_at) return false;
  return key.scopes.includes(scope);
}
