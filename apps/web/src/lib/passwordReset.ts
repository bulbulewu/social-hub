// Password reset ("পাসওয়ার্ড ভুলে গেছেন?") — v0.2.6.
//
// Why this exists: the app signs in two ways — Google OAuth and
// email+password (Supabase Auth). The Gmail password is Google's own
// password; it is NOT the app's password, so typing it into the app's
// email+password form always fails. The app had no way to set or reset
// its own password, so this flow adds one: request a reset link by
// email, then set a new password from the link.
//
// Flow (Supabase Auth, official behaviour):
//  - requestPasswordReset(email) calls resetPasswordForEmail with
//    redirectTo <web origin>/reset-password. Supabase emails a link to
//    that page carrying #access_token=...&type=recovery.
//  - The redirectTo is covered by the dashboard whitelist
//    https://social-hub-murex-psi.vercel.app/** (verified 2026-12-05) —
//    no dashboard change is needed. The reset page opens in the
//    browser from the email link (expected); after setting the password
//    the user signs in to the app with email + new password.
//  - On the reset page the supabase-js client (detectSessionInUrl,
//    the default) consumes the hash and establishes the recovery
//    session, so updateUser({ password }) works — including for an
//    account originally created via Google OAuth, which then gains
//    email+password sign-in as well.
//  - Supabase never reveals whether an email has an account: a reset
//    request for an unknown email still returns success, so the UI
//    always shows "link sent" on a no-error response.
//  - The reset email goes through Supabase's built-in email (2/hour
//    limit on the free plan) — same limit as buyer invites.
import type { SupabaseClient } from "@supabase/supabase-js";

/** Route of the reset page (App.tsx renders it before the auth gate). */
export const RESET_PASSWORD_PATH = "/reset-password";

/** Same minimum as the sign-up form (Auth.tsx). */
export const MIN_PASSWORD_LENGTH = 6;

/** Minimal Supabase surface this module needs (keeps unit tests simple). */
export type PasswordResetClient = Pick<SupabaseClient, "auth">;

/**
 * redirectTo for the recovery email: <web origin>/reset-password.
 * `webOrigin` is a parameter (default: the current origin) so the
 * choice is unit-testable without a browser. The URL must stay under
 * the whitelisted pattern https://social-hub-murex-psi.vercel.app/**.
 */
export function passwordResetRedirectTo(
  webOrigin: string =
    typeof window !== "undefined" ? window.location.origin : "",
): string {
  return `${webOrigin}${RESET_PASSWORD_PATH}`;
}

export function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

export type NewPasswordError = "too-short" | "mismatch";

/** Validate a new password + confirmation. Returns null when valid. */
export function validateNewPassword(
  password: string,
  confirm: string,
): NewPasswordError | null {
  if (password.length < MIN_PASSWORD_LENGTH) return "too-short";
  if (password !== confirm) return "mismatch";
  return null;
}

export interface RecoveryHashParams {
  accessToken: string;
  refreshToken: string;
  type: string;
}

/**
 * Parse a Supabase recovery URL hash
 * (#access_token=...&refresh_token=...&type=recovery). Returns null
 * unless it is a recovery hash carrying an access token.
 */
export function parseRecoveryHash(hash: string): RecoveryHashParams | null {
  const raw = hash.startsWith("#") ? hash.slice(1) : hash;
  if (!raw) return null;
  const params = new URLSearchParams(raw);
  const accessToken = params.get("access_token") ?? "";
  const refreshToken = params.get("refresh_token") ?? "";
  const type = params.get("type") ?? "";
  if (type !== "recovery" || !accessToken) return null;
  return { accessToken, refreshToken, type };
}

/**
 * Ask Supabase to email a password-reset link. Returns null on success
 * (Supabase answers success even for an unknown email — it never
 * reveals whether the account exists), an error string otherwise.
 * Never throws.
 */
export async function requestPasswordReset(
  client: PasswordResetClient,
  email: string,
  webOrigin?: string,
): Promise<string | null> {
  try {
    const { error } = await client.auth.resetPasswordForEmail(email, {
      redirectTo: passwordResetRedirectTo(webOrigin),
    });
    return error ? error.message : null;
  } catch (e) {
    return e instanceof Error ? e.message : "reset-request-failed";
  }
}

/**
 * Set the new password on the current (recovery) session. Returns null
 * on success, an error string otherwise. Never throws.
 */
export async function updatePassword(
  client: PasswordResetClient,
  password: string,
): Promise<string | null> {
  try {
    const { error } = await client.auth.updateUser({ password });
    return error ? error.message : null;
  } catch (e) {
    return e instanceof Error ? e.message : "password-update-failed";
  }
}
