// Avatar BYOK stub tests (Phase 7): the stub never fakes a video.
import { describe, expect, it } from "vitest";
import { AvatarError, ByokAvatarProvider, memoryAvatarKeyStore } from "../avatar";

describe("ByokAvatarProvider", () => {
  it("is not_configured without a key, and generate() throws no_key", async () => {
    const provider = new ByokAvatarProvider(memoryAvatarKeyStore());
    expect(await provider.status()).toBe("not_configured");
    await expect(provider.generate({ script: "হ্যালো" })).rejects.toMatchObject({
      kind: "no_key",
    });
    await expect(provider.generate({ script: "হ্যালো" })).rejects.toBeInstanceOf(AvatarError);
  });

  it("is not_connected with a key saved — still never ready, never generates", async () => {
    const store = memoryAvatarKeyStore();
    const provider = new ByokAvatarProvider(store);
    await provider.configure("  test-avatar-key-123  ");
    expect(store.key).toBe("test-avatar-key-123");
    expect(await provider.status()).toBe("not_connected");
    await expect(provider.generate({ script: "হ্যালো" })).rejects.toMatchObject({
      kind: "not_connected",
    });
    await provider.clearKey();
    expect(await provider.status()).toBe("not_configured");
  });

  it("configure rejects an empty key", async () => {
    const provider = new ByokAvatarProvider(memoryAvatarKeyStore());
    await expect(provider.configure("   ")).rejects.toMatchObject({ kind: "no_key" });
  });
});
