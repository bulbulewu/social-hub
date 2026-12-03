// Custom-domain app URL resolution tests (Phase 11): VITE_APP_URL wins
// when set; anything blank falls back to the default production URL.
import { describe, expect, it } from "vitest";
import {
  DEFAULT_APP_URL,
  getAppUrl,
  resolveAppUrl,
} from "./appUrl";

describe("resolveAppUrl", () => {
  it("returns the configured VITE_APP_URL", () => {
    expect(resolveAppUrl("https://app.example.com")).toBe("https://app.example.com");
  });

  it("falls back to the default URL when unset", () => {
    expect(resolveAppUrl(undefined)).toBe(DEFAULT_APP_URL);
    expect(DEFAULT_APP_URL).toBe("https://social-hub-murex-psi.vercel.app");
  });

  it("falls back to the default URL for blank values", () => {
    expect(resolveAppUrl("")).toBe(DEFAULT_APP_URL);
    expect(resolveAppUrl("   ")).toBe(DEFAULT_APP_URL);
  });

  it("trims surrounding whitespace from a configured URL", () => {
    expect(resolveAppUrl("  https://app.example.com  ")).toBe("https://app.example.com");
  });
});

describe("getAppUrl", () => {
  it("reads VITE_APP_URL from the environment", () => {
    expect(getAppUrl({ VITE_APP_URL: "https://app.example.com" })).toBe(
      "https://app.example.com",
    );
  });

  it("falls back to the default URL when the env var is unset", () => {
    expect(getAppUrl({})).toBe(DEFAULT_APP_URL);
  });
});
