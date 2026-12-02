// Image-provider choice for the Creative Studio image panel.
// Pollinations is the default: free with no key. Gemini is the
// paid-API alternative ($0.039/image) and needs the user's own key.
// Kept as pure logic (not inside the component) so the picker rules
// are unit-testable without a DOM renderer.
export type ImageProviderId = "pollinations" | "gemini";

export const DEFAULT_IMAGE_PROVIDER: ImageProviderId = "pollinations";

/** True when the chosen provider cannot run yet (Gemini with no key). */
export function imageProviderNeedsKey(
  provider: ImageProviderId,
  hasGeminiKey: boolean,
): boolean {
  return provider === "gemini" && !hasGeminiKey;
}
