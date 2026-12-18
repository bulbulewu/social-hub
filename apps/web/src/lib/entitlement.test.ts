import { describe, expect, it } from "vitest";
import {
  applyServerResult,
  evaluateEntitlement,
  isOwnerEmail,
  OFFLINE_GRACE_SECONDS,
  type StoredEntitlement,
} from "./entitlement";

const NOW = 1_800_000_000;

const trial: StoredEntitlement = {
  username: "01700000000",
  kind: "trial",
  expiresUtc: NOW + 2 * 86400,
  lastValidatedUtc: NOW,
};

const lifetime: StoredEntitlement = {
  username: "user@example.com",
  kind: "lifetime",
  expiresUtc: 0,
  licenceKey: "KEY-1",
  lastValidatedUtc: NOW,
};

describe("owner bypass", () => {
  it("owner email always passes, even with no entitlement", () => {
    expect(isOwnerEmail("bulbulworka1@gmail.com")).toBe(true);
    expect(isOwnerEmail(" BulbulWorkA1@Gmail.com ")).toBe(true);
    const d = evaluateEntitlement({
      email: "bulbulworka1@gmail.com",
      stored: null,
      nowUtc: NOW,
      networkFailed: true,
    });
    expect(d).toEqual({ status: "owner", allowed: true });
  });

  it("other emails are not owner", () => {
    expect(isOwnerEmail("someone@example.com")).toBe(false);
    expect(isOwnerEmail(null)).toBe(false);
    expect(isOwnerEmail(undefined)).toBe(false);
  });
});

describe("evaluateEntitlement", () => {
  it("no entitlement -> gate", () => {
    expect(
      evaluateEntitlement({ email: "a@b.com", stored: null, nowUtc: NOW }),
    ).toEqual({ status: "none", allowed: false });
  });

  it("trial active with days left", () => {
    const d = evaluateEntitlement({
      email: "a@b.com",
      stored: trial,
      nowUtc: NOW,
    });
    expect(d.status).toBe("trial-active");
    expect(d.allowed).toBe(true);
    expect(d.daysLeft).toBe(2);
  });

  it("trial expiry enforced from stored expiry even offline", () => {
    const d = evaluateEntitlement({
      email: "a@b.com",
      stored: trial,
      nowUtc: trial.expiresUtc + 1,
      networkFailed: true,
    });
    expect(d).toEqual({ status: "trial-expired", allowed: false, daysLeft: 0 });
  });

  it("lifetime allowed; offline grace 7 days then gate", () => {
    expect(
      evaluateEntitlement({ email: "a@b.com", stored: lifetime, nowUtc: NOW })
        .allowed,
    ).toBe(true);
    expect(
      evaluateEntitlement({
        email: "a@b.com",
        stored: lifetime,
        nowUtc: NOW + OFFLINE_GRACE_SECONDS - 60,
        networkFailed: true,
      }).allowed,
    ).toBe(true);
    const past = evaluateEntitlement({
      email: "a@b.com",
      stored: lifetime,
      nowUtc: NOW + OFFLINE_GRACE_SECONDS + 60,
      networkFailed: true,
    });
    expect(past).toEqual({ status: "grace-expired", allowed: false });
    // Back online (validation succeeded) -> allowed again regardless.
    expect(
      evaluateEntitlement({
        email: "a@b.com",
        stored: lifetime,
        nowUtc: NOW + OFFLINE_GRACE_SECONDS + 60,
        networkFailed: false,
      }).allowed,
    ).toBe(true);
  });
});

describe("applyServerResult", () => {
  it("trial verdict stores expiry", () => {
    const stored = applyServerResult({
      username: "01700000000",
      result: {
        ok: true,
        active: true,
        trial: true,
        expires_utc: NOW + 3 * 86400,
        plan: "TRIAL",
      },
      nowUtc: NOW,
      previous: null,
    });
    expect(stored).toEqual({
      username: "01700000000",
      kind: "trial",
      expiresUtc: NOW + 3 * 86400,
      lastValidatedUtc: NOW,
    });
  });

  it("lifetime verdict (plan LIFETIME, expires 0) stores key", () => {
    const stored = applyServerResult({
      username: "user@example.com",
      licenceKey: "KEY-1",
      result: { ok: true, active: true, trial: false, expires_utc: 0, plan: "LIFETIME" },
      nowUtc: NOW,
      previous: trial,
    });
    expect(stored?.kind).toBe("lifetime");
    expect(stored?.licenceKey).toBe("KEY-1");
    expect(stored?.expiresUtc).toBe(0);
  });

  it("invalid key keeps previous trial record (expired screen data)", () => {
    const stored = applyServerResult({
      username: "01700000000",
      licenceKey: "BOGUS",
      result: { ok: false, active: false, reason: "INVALID_KEY" },
      nowUtc: NOW,
      previous: trial,
    });
    expect(stored).toBe(trial);
  });

  it("server rejecting the stored lifetime key drops it", () => {
    const stored = applyServerResult({
      username: "user@example.com",
      licenceKey: "KEY-1",
      result: { ok: false, active: false, reason: "INVALID_KEY" },
      nowUtc: NOW,
      previous: lifetime,
    });
    expect(stored).toBeNull();
  });

  it("trial already used keeps previous (null) and gate stays", () => {
    const stored = applyServerResult({
      username: "01700000000",
      result: { ok: false, active: false, reason: "TRIAL_ALREADY_USED" },
      nowUtc: NOW,
      previous: null,
    });
    expect(stored).toBeNull();
  });
});
