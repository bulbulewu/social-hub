// MCP token auth — Phase 9, Prompt 9.3.
//
// A personal access token is generated in Settings (web app,
// lib/mcpToken.ts): the app shows the token ONCE and stores only its
// SHA-256 hash in localStorage. This server is started with the hash
// in SOCIAL_HUB_MCP_TOKEN_HASH and the token itself in
// SOCIAL_HUB_MCP_TOKEN (Claude Desktop config env); it verifies the
// token against the hash at startup with a constant-time compare and
// refuses to start on mismatch. The token value is never logged.
//
// This is local stdio transport: the token proves the process that
// spawned the server is the user's own desktop client — it is not a
// network credential and must never be pasted into a chat.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export function generateToken(): string {
  return `sh_pat_${randomBytes(24).toString("base64url")}`;
}

/** Constant-time compare of a presented token against a stored SHA-256 hex hash. */
export function verifyToken(token: string, expectedHash: string): boolean {
  if (!token || !expectedHash) return false;
  const a = Buffer.from(hashToken(token), "utf8");
  const b = Buffer.from(expectedHash, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/** Startup check: returns an error message, or null when auth is OK. */
export function checkStartupAuth(env: Record<string, string | undefined>): string | null {
  const hash = env.SOCIAL_HUB_MCP_TOKEN_HASH;
  const token = env.SOCIAL_HUB_MCP_TOKEN;
  if (!hash) return "SOCIAL_HUB_MCP_TOKEN_HASH is not set — generate a token in Settings first (see packages/mcp-server/README.md).";
  if (!token) return "SOCIAL_HUB_MCP_TOKEN is not set — put the token from Settings in the client config env.";
  if (!verifyToken(token, hash)) return "SOCIAL_HUB_MCP_TOKEN does not match SOCIAL_HUB_MCP_TOKEN_HASH — regenerate the token in Settings.";
  return null;
}
