// Image-provider picker rules for the Creative Studio image panel.
// Pollinations is the free default (no key); Gemini needs the key.
import { describe, expect, it } from "vitest";
import { DEFAULT_IMAGE_PROVIDER, imageProviderNeedsKey } from "./imageProvider";

describe("image provider picker", () => {
  it("defaults to Pollinations — the free, no-key provider", () => {
    expect(DEFAULT_IMAGE_PROVIDER).toBe("pollinations");
  });

  it("Pollinations never needs a key; Gemini needs one", () => {
    expect(imageProviderNeedsKey("pollinations", false)).toBe(false);
    expect(imageProviderNeedsKey("pollinations", true)).toBe(false);
    expect(imageProviderNeedsKey("gemini", false)).toBe(true);
    expect(imageProviderNeedsKey("gemini", true)).toBe(false);
  });
});
