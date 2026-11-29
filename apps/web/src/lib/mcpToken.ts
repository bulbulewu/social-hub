// MCP personal access token — Phase 9, Prompt 9.3.
//
// Generated in Settings. The token is shown ONCE; the app stores
// ONLY its SHA-256 hash in localStorage (WebCrypto). The MCP server
// is started with the hash (SOCIAL_HUB_MCP_TOKEN_HASH) and the token
// (SOCIAL_HUB_MCP_TOKEN) and refuses to start on mismatch. Revoking
// deletes the hash — the server then cannot start. The token value
// is never stored, logged or sent anywhere by this app.
const MCP_HASH_KEY = "sh_mcp_token_hash_v1";

function toHex(bytes: ArrayBuffer): string {
  return [...new Uint8Array(bytes)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export async function hashMcpToken(token: string): Promise<string> {
  if (!crypto.subtle) {
    // Very old browser fallback: plain SHA-256 is unavailable, so use
    // a non-cryptographic marker the server will reject — never store
    // a fake hash that could pass. The UI tells the user to upgrade.
    throw new Error("WebCrypto is unavailable in this browser");
  }
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return toHex(digest);
}

export function generateMcpToken(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return `sh_pat_${btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}`;
}

export function loadMcpTokenHash(): string | null {
  try {
    return localStorage.getItem(MCP_HASH_KEY);
  } catch {
    return null;
  }
}

export function saveMcpTokenHash(hash: string): void {
  try {
    localStorage.setItem(MCP_HASH_KEY, hash);
  } catch {
    // Storage blocked — the token cannot be registered.
  }
}

export function revokeMcpToken(): void {
  try {
    localStorage.removeItem(MCP_HASH_KEY);
  } catch {
    // Ignore.
  }
}
