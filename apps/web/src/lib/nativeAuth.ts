// Native (Capacitor) Google OAuth — deep link back into the installed app.
//
// The bug (2026-12-05, voice call): in the installed Android app, tapping
// Google sign-in opened the system browser and after login the user stayed
// in Chrome — the app never got the session. signInWithOAuth always
// redirected to window.location.origin (the Vercel web URL), and nothing
// listened for a deep link back into the app.
//
// Native flow now:
//  - signInWithGoogle passes redirectTo com.socialhub.app://auth/callback
//    when Capacitor.isNativePlatform() (the web flow is unchanged).
//  - the AndroidManifest intent-filter for that scheme/host/path brings
//    the app back; the Capacitor App plugin fires 'appUrlOpen'.
//  - this module exchanges the returned ?code= (PKCE) via
//    supabase.auth.exchangeCodeForSession, or sets the session from
//    #access_token / #refresh_token if that is what arrives.
//  - a cold start from the deep link is covered by App.getLaunchUrl().
//
// The Supabase dashboard must whitelist com.socialhub.app://auth/callback
// as a Redirect URL (done separately, not in this repo).
import { App } from "@capacitor/app";
import { Capacitor } from "@capacitor/core";
import type { SupabaseClient } from "@supabase/supabase-js";

/** Exact deep-link URL whitelisted in the Supabase dashboard. */
export const NATIVE_OAUTH_REDIRECT_URL = "com.socialhub.app://auth/callback";
const NATIVE_OAUTH_SCHEME = "com.socialhub.app";
const NATIVE_OAUTH_HOST = "auth";
const NATIVE_OAUTH_PATH = "/callback";

/** Minimal Supabase surface this module needs (keeps unit tests simple). */
export type OAuthSupabaseClient = Pick<SupabaseClient, "auth">;

export function isNativeApp(): boolean {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

/**
 * redirectTo for Google OAuth: the deep link in the native app, the web
 * origin on the web. `webOrigin` is a parameter (default: the current
 * origin) so the choice is unit-testable without a browser.
 */
export function googleOAuthRedirectTo(
  isNative: boolean = isNativeApp(),
  webOrigin: string =
    typeof window !== "undefined" ? window.location.origin : "",
): string {
  return isNative ? NATIVE_OAUTH_REDIRECT_URL : webOrigin;
}

export interface AuthCallbackParams {
  code?: string;
  accessToken?: string;
  refreshToken?: string;
}

/**
 * Parse an OAuth callback URL. Returns null unless it is exactly our
 * native callback URL (scheme + host + path) and carries a code or an
 * access token — other deep links (e.g. socialhub://auth) are ignored.
 */
export function parseAuthCallbackUrl(rawUrl: string): AuthCallbackParams | null {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  if (
    url.protocol !== `${NATIVE_OAUTH_SCHEME}:` ||
    url.hostname !== NATIVE_OAUTH_HOST ||
    url.pathname !== NATIVE_OAUTH_PATH
  ) {
    return null;
  }
  const code = url.searchParams.get("code") ?? undefined;
  const hash = new URLSearchParams(
    url.hash.startsWith("#") ? url.hash.slice(1) : url.hash,
  );
  const accessToken = hash.get("access_token") ?? undefined;
  const refreshToken = hash.get("refresh_token") ?? undefined;
  if (!code && !accessToken) return null;
  return { code, accessToken, refreshToken };
}

/**
 * Complete a native OAuth callback against Supabase. Returns null on
 * success, an error string otherwise. Never throws.
 */
export async function completeNativeOAuthCallback(
  rawUrl: string,
  supabase: OAuthSupabaseClient,
): Promise<string | null> {
  const params = parseAuthCallbackUrl(rawUrl);
  if (!params) return "not-an-auth-callback";
  try {
    if (params.code) {
      // PKCE (Supabase JS default): the code verifier lives in the
      // WebView's localStorage from signInWithOAuth, so the exchange
      // works when the app resumes from the deep link.
      const { error } = await supabase.auth.exchangeCodeForSession(params.code);
      return error ? error.message : null;
    }
    if (params.accessToken) {
      if (!params.refreshToken) return "missing-refresh-token";
      const { error } = await supabase.auth.setSession({
        access_token: params.accessToken,
        refresh_token: params.refreshToken,
      });
      return error ? error.message : null;
    }
    return "no-code-or-token";
  } catch (e) {
    return e instanceof Error ? e.message : "callback-failed";
  }
}

let listenerRegistered = false;

/**
 * Register the native OAuth deep-link listener once (native app only).
 * Also handles a cold start from the deep link via App.getLaunchUrl().
 * Returns a cleanup function. Safe to call on the web (no-op).
 */
export function registerNativeAuthListener(
  supabase: OAuthSupabaseClient,
): () => void {
  // isNativeApp() is the gate: false on the web and in non-native runtimes.
  if (!isNativeApp() || listenerRegistered) {
    return () => {};
  }
  listenerRegistered = true;
  let handle: { remove: () => Promise<void> } | null = null;
  let removed = false;
  const onUrl = (url: string) => {
    void completeNativeOAuthCallback(url, supabase);
  };
  void App.addListener("appUrlOpen", (data) => {
    if (data.url) onUrl(data.url);
  }).then((h) => {
    handle = h;
    if (removed) void h.remove();
  });
  // Cold start: the app was launched by the deep link itself.
  void App.getLaunchUrl()
    .then((launch) => {
      if (launch?.url) onUrl(launch.url);
    })
    .catch(() => {});
  return () => {
    removed = true;
    listenerRegistered = false;
    if (handle) void handle.remove();
  };
}
