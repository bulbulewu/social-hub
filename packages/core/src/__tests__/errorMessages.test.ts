// Bangla platform-error explanations (Phase C).
import { describe, expect, it } from "vitest";
import { classifyPlatformError, explainPlatformError } from "../errorMessages";

describe("classifyPlatformError", () => {
  it("maps the common stored errors", () => {
    expect(classifyPlatformError("auth: Page token expired — generate a new long-lived token")).toBe("auth_expired");
    expect(classifyPlatformError("auth: (#190) Invalid OAuth access token")).toBe("auth_expired");
    expect(classifyPlatformError("validation: (#200) Permissions error")).toBe("permission");
    expect(classifyPlatformError("rate_limited: facebook: Meta rate limit (error code 17)")).toBe("rate_limited");
    expect(classifyPlatformError("validation: quotaExceeded — daily limit")).toBe("quota");
    expect(classifyPlatformError("duplicate_blocked: identical facebook post within 24h")).toBe("duplicate");
    expect(classifyPlatformError("validation: Instagram needs an image or video")).toBe("media");
    expect(classifyPlatformError("transient: fetch failed")).toBe("network");
    expect(classifyPlatformError("not_supported: telegram: first comment is not supported")).toBe("not_supported");
    expect(classifyPlatformError("validation: text too long")).toBe("validation");
    expect(classifyPlatformError("something entirely new")).toBe("unknown");
    expect(classifyPlatformError(null)).toBe("unknown");
    expect(classifyPlatformError("")).toBe("unknown");
  });
});

describe("explainPlatformError", () => {
  it("gives Bangla explanation + action for auth expiry", () => {
    const r = explainPlatformError("auth: token expired", "bn");
    expect(r.category).toBe("auth_expired");
    expect(r.message).toContain("টোকেন");
    expect(r.action).toContain("Retry");
    expect(r.retryable).toBe(true);
  });
  it("gives English when asked; validation is not retryable", () => {
    const r = explainPlatformError("validation: text too long", "en");
    expect(r.message).toContain("platform rule");
    expect(r.retryable).toBe(false);
  });
  it("every category has bn+en text", () => {
    const samples = [
      "auth: x", "permission x", "rate limit", "quota", "duplicate_blocked",
      "needs an image", "fetch failed", "not supported", "validation: x", "???",
    ];
    for (const s of samples) {
      for (const lang of ["bn", "en"] as const) {
        const r = explainPlatformError(s, lang);
        expect(r.message.length).toBeGreaterThan(10);
        expect(r.action.length).toBeGreaterThan(10);
      }
    }
  });
});
