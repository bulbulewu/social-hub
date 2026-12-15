// Per-workspace Meta token encryption (v0.4.0 Phase 1).
//
// Each workspace's Facebook Page token / Instagram token is stored
// in Supabase (meta_workspace_connections, migration 0023) ONLY as
// AES-256-GCM ciphertext. The key comes from the server-only Worker
// secret META_TOKEN_ENCRYPTION_KEY — it never reaches the browser,
// the repo, or a log line. The table itself is service-role-only
// (RLS on, no policies), so the browser cannot read even the
// ciphertext.
//
// The ciphertext is bound to its owner as GCM additional
// authenticated data (workspace + platform + external account id):
// a row copied into another workspace, or pointed at a different
// Page, will not decrypt. Tampering with ciphertext or nonce, or
// using the wrong key, fails authentication — decryption never
// returns garbage plaintext.
//
// Key format: 32 random bytes as 64 hex chars (what the deploy
// script generates) or as base64 / base64url. Anything else is
// rejected — a short passphrase is never silently stretched.
type MetaPlatform = "facebook" | "instagram";

export const META_TOKEN_KEY_VERSION = 1;

export interface EncryptedToken {
  ciphertext: string; // base64
  nonce: string; // base64, 12 bytes
  keyVersion: number;
}

export interface TokenBinding {
  workspaceId: string;
  platform: MetaPlatform;
  externalAccountId: string;
}

function base64ToBytes(b64: string): Uint8Array {
  const normalized = b64.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

/** Parse the Worker secret into 32 key bytes, or null when it is
 *  missing / malformed. Never logs the value. */
export function parseEncryptionKey(secret: string | undefined): Uint8Array | null {
  if (!secret) return null;
  const trimmed = secret.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    const bytes = new Uint8Array(32);
    for (let i = 0; i < 32; i++) {
      bytes[i] = parseInt(trimmed.slice(i * 2, i * 2 + 2), 16);
    }
    return bytes;
  }
  try {
    const bytes = base64ToBytes(trimmed);
    return bytes.length === 32 ? bytes : null;
  } catch {
    return null;
  }
}

async function importKey(secret: string | undefined): Promise<CryptoKey> {
  const raw = parseEncryptionKey(secret);
  if (!raw) {
    throw new Error(
      "META_TOKEN_ENCRYPTION_KEY is missing or malformed on the server",
    );
  }
  return crypto.subtle.importKey("raw", raw as BufferSource, "AES-GCM", false, [
    "encrypt",
    "decrypt",
  ]);
}

function aad(binding: TokenBinding): Uint8Array {
  return new TextEncoder().encode(
    `social-hub:meta:v${META_TOKEN_KEY_VERSION}:${binding.workspaceId}:${binding.platform}:${binding.externalAccountId}`,
  );
}

/** Encrypt one workspace token for storage. Random 96-bit nonce per
 *  call, so re-saving the same token never yields the same row. */
export async function encryptMetaToken(
  plaintext: string,
  keySecret: string | undefined,
  binding: TokenBinding,
): Promise<EncryptedToken> {
  const key = await importKey(keySecret);
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv: nonce as BufferSource,
      additionalData: aad(binding) as BufferSource,
    },
    key,
    new TextEncoder().encode(plaintext),
  );
  return {
    ciphertext: bytesToBase64(new Uint8Array(cipher)),
    nonce: bytesToBase64(nonce),
    keyVersion: META_TOKEN_KEY_VERSION,
  };
}

/** Decrypt a stored workspace token. Throws on a wrong key, a
 *  tampered ciphertext/nonce, or a binding mismatch (row moved to
 *  another workspace/platform/account) — callers fail closed. */
export async function decryptMetaToken(
  stored: { ciphertext: string; nonce: string; keyVersion: number },
  keySecret: string | undefined,
  binding: TokenBinding,
): Promise<string> {
  if (stored.keyVersion !== META_TOKEN_KEY_VERSION) {
    throw new Error(
      `unsupported Meta token key version ${stored.keyVersion}`,
    );
  }
  const key = await importKey(keySecret);
  const plain = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: base64ToBytes(stored.nonce) as BufferSource,
      additionalData: aad(binding) as BufferSource,
    },
    key,
    base64ToBytes(stored.ciphertext) as BufferSource,
  );
  return new TextDecoder().decode(plain);
}
