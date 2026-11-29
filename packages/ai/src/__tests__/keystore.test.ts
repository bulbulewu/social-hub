// Keystore tests (Phase 5, Prompt 5.1).
// Round-trip with an in-memory storage; the stored value must never
// contain the plaintext key.
import { describe, expect, it } from "vitest";
import { GEMINI_KEY_STORAGE_KEY, GeminiKeyStore } from "../keystore";

describe("GeminiKeyStore", () => {
  it("round-trips a key and never stores it in plaintext", async () => {
    const storage = GeminiKeyStore.memoryStorage();
    const store = new GeminiKeyStore(storage);
    await expect(store.hasKey()).resolves.toBe(false);
    await store.saveKey("AIzaSyTestKey123456");
    await expect(store.hasKey()).resolves.toBe(true);
    await expect(store.getKey()).resolves.toBe("AIzaSyTestKey123456");
    const stored = storage.getItem(GEMINI_KEY_STORAGE_KEY) ?? "";
    expect(stored).not.toContain("AIzaSyTestKey123456");
    expect(stored.startsWith("aes:") || stored.startsWith("xor:")).toBe(true);
    store.clearKey();
    await expect(store.hasKey()).resolves.toBe(false);
  });

  it("rejects an empty key", async () => {
    const store = new GeminiKeyStore(GeminiKeyStore.memoryStorage());
    await expect(store.saveKey("   ")).rejects.toThrow();
  });
});
