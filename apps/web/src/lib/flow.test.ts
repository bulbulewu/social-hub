// Google Flow shortcut tests for the Creative Studio.
// Flow has no API/key/SDK, so the "integration" is a guided
// handoff: the button must link to flow.google.com, and both
// locales must carry every Flow string the card renders.
import { describe, expect, it } from "vitest";
import { bn } from "../i18n/bn";
import { en } from "../i18n/en";
import { GOOGLE_FLOW_FREE_CREDITS_PER_DAY, GOOGLE_FLOW_URL } from "./flow";

const FLOW_KEYS = [
  "flowTitle",
  "flowBody",
  "flowOpen",
  "flowCopyPrompt",
  "flowCopied",
  "flowCopyFailed",
  "flowHint",
] as const;

describe("Google Flow shortcut", () => {
  it("links to flow.google.com (the only Flow entry point — no API exists)", () => {
    expect(GOOGLE_FLOW_URL).toBe("https://flow.google.com");
  });

  it("states the free tier: 50 credits a day", () => {
    expect(GOOGLE_FLOW_FREE_CREDITS_PER_DAY).toBe(50);
  });

  it("has every Flow string in both locales, non-empty", () => {
    for (const key of FLOW_KEYS) {
      const bnText = bn.studio[key];
      const enText = en.studio[key];
      expect(typeof bnText).toBe("string");
      expect(typeof enText).toBe("string");
      expect(bnText.length).toBeGreaterThan(0);
      expect(enText.length).toBeGreaterThan(0);
    }
  });

  it("the Flow body explains the free tier in both languages", () => {
    expect(en.studio.flowBody).toContain("50");
    expect(en.studio.flowBody).toContain("free");
    expect(bn.studio.flowBody).toContain("৫০");
    expect(bn.studio.flowBody).toContain("ফ্রি");
  });
});
