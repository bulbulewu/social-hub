// Password reset ("পাসওয়ার্ড ভুলে গেছেন?") — v0.2.6.
// The app had no forgot/reset flow: a user who typed their Gmail
// password into the app's email+password form always failed, because
// the app's password is a separate Supabase password. These tests
// cover the reset request, the recovery-link hash parsing, and the
// new-password validation behind the new flow.
import { describe, expect, it, vi } from "vitest";
import {
  MIN_PASSWORD_LENGTH,
  isValidEmail,
  parseRecoveryHash,
  passwordResetRedirectTo,
  requestPasswordReset,
  updatePassword,
  validateNewPassword,
} from "./passwordReset";

function fakeSupabase() {
  return {
    auth: {
      resetPasswordForEmail: vi.fn().mockResolvedValue({ error: null }),
      updateUser: vi.fn().mockResolvedValue({ error: null }),
    },
  };
}

describe("passwordResetRedirectTo", () => {
  it("points at <origin>/reset-password", () => {
    expect(passwordResetRedirectTo("https://social-hub-murex-psi.vercel.app")).toBe(
      "https://social-hub-murex-psi.vercel.app/reset-password",
    );
  });

  it("stays under the whitelisted dashboard pattern (/**)", () => {
    const url = passwordResetRedirectTo("https://social-hub-murex-psi.vercel.app");
    expect(url.startsWith("https://social-hub-murex-psi.vercel.app/")).toBe(true);
  });
});

describe("isValidEmail", () => {
  it("accepts a normal address", () => {
    expect(isValidEmail("bulbulworka1@gmail.com")).toBe(true);
  });

  it("rejects missing @, missing domain and blanks", () => {
    expect(isValidEmail("not-an-email")).toBe(false);
    expect(isValidEmail("a@b")).toBe(false);
    expect(isValidEmail("")).toBe(false);
    expect(isValidEmail("a b@c.com")).toBe(false);
  });
});

describe("validateNewPassword", () => {
  it("rejects passwords shorter than the minimum", () => {
    expect(validateNewPassword("12345", "12345")).toBe("too-short");
    expect(validateNewPassword("", "")).toBe("too-short");
  });

  it("rejects a mismatched confirmation", () => {
    expect(validateNewPassword("123456", "123457")).toBe("mismatch");
  });

  it("accepts a matching password of minimum length", () => {
    expect(validateNewPassword("a".repeat(MIN_PASSWORD_LENGTH), "a".repeat(MIN_PASSWORD_LENGTH))).toBe(null);
  });
});

describe("parseRecoveryHash", () => {
  const hash =
    "#access_token=tok123&refresh_token=ref456&expires_in=3600&token_type=bearer&type=recovery";

  it("parses a Supabase recovery hash", () => {
    expect(parseRecoveryHash(hash)).toEqual({
      accessToken: "tok123",
      refreshToken: "ref456",
      type: "recovery",
    });
  });

  it("rejects a non-recovery hash", () => {
    expect(
      parseRecoveryHash("#access_token=tok123&refresh_token=ref456&type=signup"),
    ).toBe(null);
  });

  it("rejects a recovery hash without an access token", () => {
    expect(parseRecoveryHash("#type=recovery&refresh_token=ref456")).toBe(null);
  });

  it("rejects empty and garbage hashes", () => {
    expect(parseRecoveryHash("")).toBe(null);
    expect(parseRecoveryHash("#")).toBe(null);
    expect(parseRecoveryHash("not-a-hash")).toBe(null);
  });
});

describe("requestPasswordReset", () => {
  it("calls resetPasswordForEmail with the email and the reset-page redirect", async () => {
    const client = fakeSupabase();
    const err = await requestPasswordReset(
      client as never,
      "bulbulworka1@gmail.com",
      "https://social-hub-murex-psi.vercel.app",
    );
    expect(err).toBe(null);
    expect(client.auth.resetPasswordForEmail).toHaveBeenCalledWith(
      "bulbulworka1@gmail.com",
      { redirectTo: "https://social-hub-murex-psi.vercel.app/reset-password" },
    );
  });

  it("returns the error message when Supabase refuses (e.g. rate limit)", async () => {
    const client = fakeSupabase();
    client.auth.resetPasswordForEmail.mockResolvedValue({
      error: { message: "Email rate limit exceeded" },
    });
    const err = await requestPasswordReset(client as never, "a@b.com", "https://example.com");
    expect(err).toBe("Email rate limit exceeded");
  });

  it("never throws", async () => {
    const client = fakeSupabase();
    client.auth.resetPasswordForEmail.mockRejectedValue(new Error("network down"));
    await expect(
      requestPasswordReset(client as never, "a@b.com", "https://example.com"),
    ).resolves.toBe("network down");
  });
});

describe("updatePassword", () => {
  it("calls updateUser with the new password", async () => {
    const client = fakeSupabase();
    const err = await updatePassword(client as never, "new-secret-1");
    expect(err).toBe(null);
    expect(client.auth.updateUser).toHaveBeenCalledWith({ password: "new-secret-1" });
  });

  it("returns the error message when the session is gone (expired link)", async () => {
    const client = fakeSupabase();
    client.auth.updateUser.mockResolvedValue({
      error: { message: "Auth session missing!" },
    });
    const err = await updatePassword(client as never, "new-secret-1");
    expect(err).toBe("Auth session missing!");
  });

  it("never throws", async () => {
    const client = fakeSupabase();
    client.auth.updateUser.mockRejectedValue(new Error("network down"));
    await expect(updatePassword(client as never, "new-secret-1")).resolves.toBe("network down");
  });
});
