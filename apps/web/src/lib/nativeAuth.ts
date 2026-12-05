// Native (Capacitor) Google OAuth — deep link back into the installed app.
//
// The bug (2026-12-05, voice call + user report with v0.2.4): in the
// installed Android app, tapping Google sign-in opened the system browser
// and after login the user stayed in Chrome — the app never got the
// session. v0.2.4 fixed the redirectTo (com.socialhub.app://auth/callback,
// whitelisted in the Supabase dashboard — verified 2026-12-05) and added
// the appUrlOpen listener, but signInWithOAuth still did
// window.location.assign(authorizeUrl) INSIDE the WebView. Capacitor's
// WebViewClient intercepts any navigation to a host outside its allow-list
// and opens it in the SYSTEM browser instead — so the OAuth page left the
// app, and the return leg depended entirely on Chrome handing the
// custom-scheme redirect back to the app, which it did not do reliably.
//
// v0.2.5 flow (the Capacitor-documented OAuth pattern):
//  - signInWithOAuth with skipBrowserRedirect: true returns the authorize
//    URL instead of navigating; we open it in a Chrome Custom Tab via
//    @capacitor/browser. The Custom Tab closes itself when the
//    custom-scheme redirect fires, and the app resumes via 'appUrlOpen'.
//  - a pending-OAuth flag (localStorage) is set at sign-in and cleared on
//    success. If the callback never arrives, the Auth page shows the flag
//    with a retry/cancel — the user is never left staring at a dead page.
//  - the listener also accepts MainActivity's 'socialhub:deep-link' window
//    event (a second path for the same ACTION_VIEW intent).
//  - a cold start from the deep link is covered by App.getLaunchUrl().
//
// The Supabase dashboard must whitelist com.socialhub.app://auth/callback
// as a Redirect URL (done separately, not in this repo).
import { App } from "@capacitor/app";
import { Browser } from "@capacitor/browser";
import { Capacitor } from "@capacitor/core";
import type { SupabaseClient } from "@supabase/supabase-js";

/** Exact deep-link URL whitelisted in the Supabase dashboard. */
export const NATIVE_OAUTH_REDIRECT_URL = "com.socialhub.app://auth/callback";
const NATIVE_OAUTH_SCHEME = "com.socialhub.app";
const NATIVE_OAUTH_HOST = "auth";
const NATIVE_OAUTH_PATH = "/callback";

/** localStorage key for the pending native OAuth attempt. */
export const NATIVE_OAUTH_PENDING_KEY = "sh_native_oauth_pending_v1";
/** A pending flag older than this is stale (user gave up / tab died). */
export const NATIVE_OAUTH_PENDING_TTL_MS = 15 * 60 * 1000;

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

/** Mark a native OAuth attempt as in-flight (cleared on success). */
export function markNativeOAuthPending(): void {
  try {
    localStorage.setItem(
      NATIVE_OAUTH_PENDING_KEY,
      JSON.stringify({ at: Date.now() }),
    );
  } catch {
    // Storage blocked — the pending hint just won't show.
  }
}

/** Clear the pending-OAuth flag (success, or the user cancelled). */
export function clearNativeOAuthPending(): void {
  try {
    localStorage.removeItem(NATIVE_OAUTH_PENDING_KEY);
  } catch {
    // Ignore.
  }
}

/** True when a native OAuth attempt is in flight and not stale. */
export function isNativeOAuthPending(): boolean {
  try {
    const raw = localStorage.getItem(NATIVE_OAUTH_PENDING_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw) as { at?: unknown };
    const at = typeof parsed.at === "number" ? parsed.at : 0;
    if (Date.now() - at > NATIVE_OAUTH_PENDING_TTL_MS) {
      clearNativeOAuthPending();
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

/** Close the Custom Tab opened for OAuth (no-op if none is open). */
export async function closeNativeBrowser(): Promise<void> {
  try {
    await Browser.close();
  } catch {
    // No tab open, or the plugin is unavailable — never fatal.
  }
}

/**
 * Start Google OAuth in the native app: ask Supabase for the authorize URL
 * WITHOUT navigating (skipBrowserRedirect), then open it in a Chrome
 * Custom Tab. The tab closes itself on the custom-scheme redirect and the
 * app resumes via 'appUrlOpen'. Returns null on success (tab opened), an
 * error string otherwise. Never throws. Web callers must not use this —
 * it is native-only (the web flow keeps the plain redirect).
 */
export async function startNativeGoogleOAuth(
  supabase: OAuthSupabaseClient,
): Promise<string | null> {
  try {
    const { data, error } = await supabase.auth.signInWithOAuth({
      provider: "google",
      options: {
        redirectTo: NATIVE_OAUTH_REDIRECT_URL,
        skipBrowserRedirect: true,
      },
    });
    if (error) return error.message;
    const url = data?.url;
    if (!url) return "no-authorize-url";
    markNativeOAuthPending();
    try {
      await Browser.open({ url });
    } catch (e) {
      clearNativeOAuthPending();
      return e instanceof Error ? e.message : "browser-open-failed";
    }
    return null;
  } catch (e) {
    clearNativeOAuthPending();
    return e instanceof Error ? e.message : "oauth-start-failed";
  }
}

let listenerRegistered = false;

/**
 * Register the native OAuth deep-link listener once (native app only).
 * Listens on BOTH paths the app can receive the callback on:
 *  - Capacitor's 'appUrlOpen' (the manifest intent-filter), and
 *  - MainActivity's 'socialhub:deep-link' window event (same intent).
 * Also handles a cold start from the deep link via App.getLaunchUrl().
 * On a successful callback the pending flag is cleared and the Custom Tab
 * is closed; on a failed callback the flag is KEPT so the Auth page can
 * show its retry hint. Returns a cleanup function. Safe to call on the
 * web (no-op).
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
    void completeNativeOAuthCallback(url, supabase).then((err) => {
      if (!err) {
        clearNativeOAuthPending();
        void closeNativeBrowser();
      }
      // On error the pending flag stays: the Auth page shows retry.
    });
  };
  void App.addListener("appUrlOpen", (data) => {
    if (data.url) onUrl(data.url);
  }).then((h) => {
    handle = h;
    if (removed) void h.remove();
  });
  // Second path: MainActivity forwards the same ACTION_VIEW intent as a
  // window CustomEvent ('socialhub:deep-link', detail { url }).
  const onDeepLinkEvent = (e: Event) => {
    const url = (e as CustomEvent<{ url?: unknown }>).detail?.url;
    if (typeof url === "string" && url) onUrl(url);
  };
  if (typeof window !== "undefined") {
    window.addEventListener("socialhub:deep-link", onDeepLinkEvent);
  }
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
    if (typeof window !== "undefined") {
      window.removeEventListener("socialhub:deep-link", onDeepLinkEvent);
    }
  };
}
