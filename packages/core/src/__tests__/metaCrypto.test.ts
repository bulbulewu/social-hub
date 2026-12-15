// Encryption tests for per-workspace Meta tokens (v0.4.0 Phase 1):
// stored value is never plaintext, server-side decrypt works, and
// tamper / wrong key / wrong workspace binding all fail.
import { describe, expect, it } from "vitest";
import {
  decryptMetaToken,
  encryptMetaToken,
  parseEncryptionKey,
} from "../metaCrypto";

const KEY = "ab".repeat(32);
const OTHER_KEY = "cd".repeat(32);
const BINDING = {
  workspaceId: "ws_voice",
  platform: "facebook" as const,
  externalAccountId: "page_voice",
};

describe("metaCrypto", () => {
  it("round-trips and never stores plaintext", async () => {
    const stored = await encryptMetaToken("voice-page-token", KEY, BINDING);
    expect(stored.ciphertext).not.toContain("voice-page-token");
    expect(stored.nonce.length).toBeGreaterThan(0);
    expect(stored.keyVersion).toBe(1);
    await expect(decryptMetaToken(stored, KEY, BINDING)).resolves.toBe(
      "voice-page-token",
    );
    // Random nonce: same token encrypts differently every time.
    const again = await encryptMetaToken("voice-page-token", KEY, BINDING);
    expect(again.ciphertext).not.toBe(stored.ciphertext);
    expect(again.nonce).not.toBe(stored.nonce);
  });

  it("tampered ciphertext fails authentication", async () => {
    const stored = await encryptMetaToken("voice-page-token", KEY, BINDING);
    const bytes = atob(stored.ciphertext);
    const tampered = btoa(
      String.fromCharCode(bytes.charCodeAt(0) ^ 1) + bytes.slice(1),
    );
    await expect(
      decryptMetaToken({ ...stored, ciphertext: tampered }, KEY, BINDING),
    ).rejects.toThrow();
  });

  it("wrong key fails", async () => {
    const stored = await encryptMetaToken("voice-page-token", KEY, BINDING);
    await expect(decryptMetaToken(stored, OTHER_KEY, BINDING)).rejects.toThrow();
  });

  it("row moved to another workspace/platform/account fails (AAD binding)", async () => {
    const stored = await encryptMetaToken("voice-page-token", KEY, BINDING);
    await expect(
      decryptMetaToken(stored, KEY, { ...BINDING, workspaceId: "ws_test" }),
    ).rejects.toThrow();
    await expect(
      decryptMetaToken(stored, KEY, { ...BINDING, platform: "instagram" }),
    ).rejects.toThrow();
    await expect(
      decryptMetaToken(stored, KEY, { ...BINDING, externalAccountId: "page_mojar" }),
    ).rejects.toThrow();
  });

  it("key parsing accepts hex/base64 32 bytes, rejects passphrases", () => {
    expect(parseEncryptionKey(KEY)?.length).toBe(32);
    const b64 = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));
    expect(parseEncryptionKey(b64)?.length).toBe(32);
    expect(parseEncryptionKey("hunter2")).toBeNull();
    expect(parseEncryptionKey(undefined)).toBeNull();
    expect(parseEncryptionKey("")).toBeNull();
  });

  it("missing/malformed key throws a clear error, never encrypts weakly", async () => {
    await expect(encryptMetaToken("x", undefined, BINDING)).rejects.toThrow(
      /META_TOKEN_ENCRYPTION_KEY/,
    );
    await expect(encryptMetaToken("x", "short", BINDING)).rejects.toThrow(
      /META_TOKEN_ENCRYPTION_KEY/,
    );
  });
});
