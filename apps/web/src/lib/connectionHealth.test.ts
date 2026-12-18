// Connection health + onboarding pure logic (Phase C).
import { describe, expect, it } from "vitest";
import {
  daysUntilExpiry,
  healthState,
  onboardingSteps,
} from "./connectionHealth";

const now = new Date("2026-12-18T00:00:00Z");
const inDays = (d: number) =>
  new Date(now.getTime() + d * 24 * 60 * 60 * 1000).toISOString();

describe("healthState", () => {
  it("active with far expiry = live", () => {
    expect(healthState({ status: "active", tokenExpiresAt: inDays(30) }, now)).toBe("live");
  });
  it("active expiring within 7 days = expiring_soon", () => {
    expect(healthState({ status: "active", tokenExpiresAt: inDays(3) }, now)).toBe(
      "expiring_soon",
    );
  });
  it("past expiry = expired", () => {
    expect(healthState({ status: "active", tokenExpiresAt: inDays(-1) }, now)).toBe("expired");
  });
  it("needs_reconnect wins over expiry", () => {
    expect(
      healthState({ status: "needs_reconnect", tokenExpiresAt: inDays(30) }, now),
    ).toBe("needs_reconnect");
  });
  it("revoked and unknown expiry are honest states", () => {
    expect(healthState({ status: "revoked", tokenExpiresAt: null }, now)).toBe("revoked");
    expect(healthState({ status: "active", tokenExpiresAt: null }, now)).toBe(
      "unknown_expiry",
    );
    expect(healthState({ status: "active", tokenExpiresAt: "junk" }, now)).toBe(
      "unknown_expiry",
    );
  });
});

describe("daysUntilExpiry", () => {
  it("counts whole days, null when unknown", () => {
    expect(daysUntilExpiry(inDays(10), now)).toBe(10);
    expect(daysUntilExpiry(null, now)).toBeNull();
  });
});

describe("onboardingSteps", () => {
  it("new workspace: 0/3", () => {
    const r = onboardingSteps({ connectedCount: 0, hasGeminiKey: false, postCount: 0 });
    expect(r.doneCount).toBe(0);
    expect(r.complete).toBe(false);
    expect(r.steps.map((s) => s.id)).toEqual(["connect", "gemini", "first_post"]);
  });
  it("partial and complete progress", () => {
    expect(
      onboardingSteps({ connectedCount: 1, hasGeminiKey: false, postCount: 2 }).doneCount,
    ).toBe(2);
    expect(
      onboardingSteps({ connectedCount: 2, hasGeminiKey: true, postCount: 1 }).complete,
    ).toBe(true);
  });
});
