// Native OAuth deep link (v0.2.4) — the installed Android app opened the
// system browser for Google sign-in and never got the session back, because
// signInWithOAuth always redirected to the Vercel web origin and nothing
// listened for a deep link. The fix: native redirectTo
// com.socialhub.app://auth/callback + an appUrlOpen listener that exchanges
// the returned ?code= (PKCE) or sets the session from #access_token.
//
// v0.2.5: the authorize URL is opened in a Chrome Custom Tab via
// @capacitor/browser (skipBrowserRedirect), with a pending-OAuth flag so
// the Auth page can show a retry hint when the callback never arrives.
// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockAddListener = vi.fn();
const mockGetLaunchUrl = vi.fn();
const mockIsNativePlatform = vi.fn();
const mockBrowserOpen = vi.fn();
const mockBrowserClose = vi.fn();

vi.mock("@capacitor/app", () => ({
  App: {
    addListener: (...args: unknown[]) => mockAddListener(...args),
    getLaunchUrl: (...args: unknown[]) => mockGetLaunchUrl(...args),
  },
}));
vi.mock("@capacitor/browser", () => ({
  Browser: {
    open: (...args: unknown[]) => mockBrowserOpen(...args),
    close: (...args: unknown[]) => mockBrowserClose(...args),
  },
}));
vi.mock("@capacitor/core", () => ({
  Capacitor: { isNativePlatform: (...args: unknown[]) => mockIsNativePlatform(...args) },
}));

import {
  NATIVE_OAUTH_PENDING_KEY,
  NATIVE_OAUTH_REDIRECT_URL,
  clearNativeOAuthPending,
  completeNativeOAuthCallback,
  googleOAuthRedirectTo,
  isNativeApp,
  isNativeOAuthPending,
  markNativeOAuthPending,
  parseAuthCallbackUrl,
  registerNativeAuthListener,
  startNativeGoogleOAuth,
} from "./nativeAuth";

const CALLBACK = NATIVE_OAUTH_REDIRECT_URL;

function fakeSupabase() {
  return {
    auth: {
      exchangeCodeForSession: vi.fn().mockResolvedValue({ error: null }),
      setSession: vi.fn().mockResolvedValue({ error: null }),
      signInWithOAuth: vi.fn().mockResolvedValue({
        data: { url: "https://accounts.google.com/o/oauth2/v2/auth?client_id=x" },
        error: null,
      }),
    },
  };
}

describe("googleOAuthRedirectTo", () => {
  it("uses the deep link on native, the web origin on the web", () => {
    expect(googleOAuthRedirectTo(true, "https://social-hub-murex-psi.vercel.app")).toBe(
      "com.socialhub.app://auth/callback",
    );
    expect(googleOAuthRedirectTo(false, "https://social-hub-murex-psi.vercel.app")).toBe(
      "https://social-hub-murex-psi.vercel.app",
    );
  });

  it("isNativeApp follows Capacitor.isNativePlatform", () => {
    mockIsNativePlatform.mockReturnValueOnce(true);
    expect(isNativeApp()).toBe(true);
    mockIsNativePlatform.mockReturnValueOnce(false);
    expect(isNativeApp()).toBe(false);
  });
});

describe("parseAuthCallbackUrl", () => {
  it("parses a PKCE code callback", () => {
    expect(parseAuthCallbackUrl(`${CALLBACK}?code=abc123`)).toEqual({
      code: "abc123",
      accessToken: undefined,
      refreshToken: undefined,
    });
  });

  it("parses a hash-token callback", () => {
    expect(
      parseAuthCallbackUrl(`${CALLBACK}#access_token=tok&refresh_token=ref`),
    ).toEqual({ code: undefined, accessToken: "tok", refreshToken: "ref" });
  });

  it("rejects other schemes, hosts, paths and malformed URLs", () => {
    expect(parseAuthCallbackUrl("socialhub://auth?code=abc")).toBeNull();
    expect(parseAuthCallbackUrl("com.socialhub.app://other/callback?code=abc")).toBeNull();
    expect(parseAuthCallbackUrl("com.socialhub.app://auth/other?code=abc")).toBeNull();
    expect(parseAuthCallbackUrl("https://social-hub-murex-psi.vercel.app/?code=abc")).toBeNull();
    expect(parseAuthCallbackUrl(`${CALLBACK}`)).toBeNull();
    expect(parseAuthCallbackUrl("not a url")).toBeNull();
  });
});

describe("completeNativeOAuthCallback", () => {
  it("exchanges the PKCE code", async () => {
    const sb = fakeSupabase();
    expect(await completeNativeOAuthCallback(`${CALLBACK}?code=abc123`, sb as never)).toBeNull();
    expect(sb.auth.exchangeCodeForSession).toHaveBeenCalledWith("abc123");
    expect(sb.auth.setSession).not.toHaveBeenCalled();
  });

  it("sets the session from hash tokens", async () => {
    const sb = fakeSupabase();
    expect(
      await completeNativeOAuthCallback(`${CALLBACK}#access_token=tok&refresh_token=ref`, sb as never),
    ).toBeNull();
    expect(sb.auth.setSession).toHaveBeenCalledWith({
      access_token: "tok",
      refresh_token: "ref",
    });
  });

  it("ignores non-callback URLs and surfaces exchange errors", async () => {
    const sb = fakeSupabase();
    expect(await completeNativeOAuthCallback("socialhub://auth?code=abc", sb as never)).toBe(
      "not-an-auth-callback",
    );
    expect(sb.auth.exchangeCodeForSession).not.toHaveBeenCalled();
    sb.auth.exchangeCodeForSession.mockResolvedValueOnce({ error: { message: "bad code" } });
    expect(await completeNativeOAuthCallback(`${CALLBACK}?code=bad`, sb as never)).toBe("bad code");
  });
});

describe("registerNativeAuthListener", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetLaunchUrl.mockResolvedValue(undefined);
    mockAddListener.mockResolvedValue({ remove: vi.fn() });
  });

  it("does nothing on the web", () => {
    mockIsNativePlatform.mockReturnValue(false);
    const cleanup = registerNativeAuthListener(fakeSupabase() as never);
    expect(mockAddListener).not.toHaveBeenCalled();
    expect(mockGetLaunchUrl).not.toHaveBeenCalled();
    cleanup();
  });

  it("registers appUrlOpen once on native and exchanges the code it delivers", async () => {
    mockIsNativePlatform.mockReturnValue(true);
    const sb = fakeSupabase();
    const holder: { fn: ((data: { url: string }) => void) | null } = { fn: null };
    mockAddListener.mockImplementation((_event: string, fn: (d: { url: string }) => void) => {
      holder.fn = fn;
      return Promise.resolve({ remove: vi.fn() });
    });
    const cleanup = registerNativeAuthListener(sb as never);
    // Second registration is a no-op (listener registered once).
    registerNativeAuthListener(sb as never);
    await Promise.resolve();
    expect(mockAddListener).toHaveBeenCalledTimes(1);
    expect(mockAddListener).toHaveBeenCalledWith("appUrlOpen", expect.any(Function));
    holder.fn?.({ url: `${CALLBACK}?code=from-listener` });
    await Promise.resolve();
    expect(sb.auth.exchangeCodeForSession).toHaveBeenCalledWith("from-listener");
    cleanup();
  });

  it("handles a cold start from the deep link via getLaunchUrl", async () => {
    mockIsNativePlatform.mockReturnValue(true);
    mockGetLaunchUrl.mockResolvedValue({ url: `${CALLBACK}?code=cold-start` });
    const sb = fakeSupabase();
    const cleanup = registerNativeAuthListener(sb as never);
    await new Promise((r) => setTimeout(r, 0));
    expect(sb.auth.exchangeCodeForSession).toHaveBeenCalledWith("cold-start");
    cleanup();
  });
});

describe("pending-OAuth flag", () => {
  beforeEach(() => {
    clearNativeOAuthPending();
  });

  it("is set by mark, read by isPending, cleared by clear", () => {
    expect(isNativeOAuthPending()).toBe(false);
    markNativeOAuthPending();
    expect(localStorage.getItem(NATIVE_OAUTH_PENDING_KEY)).toContain('"at"');
    expect(isNativeOAuthPending()).toBe(true);
    clearNativeOAuthPending();
    expect(isNativeOAuthPending()).toBe(false);
  });

  it("treats a stale flag as not pending", () => {
    localStorage.setItem(
      NATIVE_OAUTH_PENDING_KEY,
      JSON.stringify({ at: Date.now() - 60 * 60 * 1000 }),
    );
    expect(isNativeOAuthPending()).toBe(false);
    expect(localStorage.getItem(NATIVE_OAUTH_PENDING_KEY)).toBeNull();
  });
});

describe("startNativeGoogleOAuth (v0.2.5 Custom Tab flow)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearNativeOAuthPending();
    mockBrowserOpen.mockResolvedValue(undefined);
    mockBrowserClose.mockResolvedValue(undefined);
  });

  it("asks Supabase for the URL WITHOUT navigating, then opens it in the browser tab", async () => {
    const sb = fakeSupabase();
    expect(await startNativeGoogleOAuth(sb as never)).toBeNull();
    expect(sb.auth.signInWithOAuth).toHaveBeenCalledWith({
      provider: "google",
      options: {
        redirectTo: "com.socialhub.app://auth/callback",
        skipBrowserRedirect: true,
      },
    });
    expect(mockBrowserOpen).toHaveBeenCalledWith({
      url: "https://accounts.google.com/o/oauth2/v2/auth?client_id=x",
    });
    expect(isNativeOAuthPending()).toBe(true);
  });

  it("surfaces the Supabase error and never opens a tab", async () => {
    const sb = fakeSupabase();
    sb.auth.signInWithOAuth.mockResolvedValueOnce({
      data: { url: null },
      error: { message: "oauth failed" },
    });
    expect(await startNativeGoogleOAuth(sb as never)).toBe("oauth failed");
    expect(mockBrowserOpen).not.toHaveBeenCalled();
    expect(isNativeOAuthPending()).toBe(false);
  });

  it("clears the pending flag when opening the tab fails", async () => {
    const sb = fakeSupabase();
    mockBrowserOpen.mockRejectedValueOnce(new Error("no browser"));
    expect(await startNativeGoogleOAuth(sb as never)).toBe("no browser");
    expect(isNativeOAuthPending()).toBe(false);
  });
});

describe("registerNativeAuthListener — deep-link event + tab close (v0.2.5)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearNativeOAuthPending();
    mockGetLaunchUrl.mockResolvedValue(undefined);
    mockAddListener.mockResolvedValue({ remove: vi.fn() });
    mockBrowserOpen.mockResolvedValue(undefined);
    mockBrowserClose.mockResolvedValue(undefined);
  });

  it("accepts MainActivity's socialhub:deep-link window event", async () => {
    mockIsNativePlatform.mockReturnValue(true);
    const sb = fakeSupabase();
    const cleanup = registerNativeAuthListener(sb as never);
    window.dispatchEvent(
      new CustomEvent("socialhub:deep-link", {
        detail: { url: `${CALLBACK}?code=from-custom-event` },
      }),
    );
    await new Promise((r) => setTimeout(r, 0));
    expect(sb.auth.exchangeCodeForSession).toHaveBeenCalledWith("from-custom-event");
    cleanup();
  });

  it("clears the pending flag and closes the tab on a successful callback", async () => {
    mockIsNativePlatform.mockReturnValue(true);
    const sb = fakeSupabase();
    markNativeOAuthPending();
    const cleanup = registerNativeAuthListener(sb as never);
    window.dispatchEvent(
      new CustomEvent("socialhub:deep-link", {
        detail: { url: `${CALLBACK}?code=ok` },
      }),
    );
    await new Promise((r) => setTimeout(r, 0));
    expect(isNativeOAuthPending()).toBe(false);
    expect(mockBrowserClose).toHaveBeenCalled();
    cleanup();
  });

  it("keeps the pending flag when the callback exchange fails (retry hint stays)", async () => {
    mockIsNativePlatform.mockReturnValue(true);
    const sb = fakeSupabase();
    sb.auth.exchangeCodeForSession.mockResolvedValueOnce({
      error: { message: "bad code" },
    });
    markNativeOAuthPending();
    const cleanup = registerNativeAuthListener(sb as never);
    window.dispatchEvent(
      new CustomEvent("socialhub:deep-link", {
        detail: { url: `${CALLBACK}?code=bad` },
      }),
    );
    await new Promise((r) => setTimeout(r, 0));
    expect(isNativeOAuthPending()).toBe(true);
    expect(mockBrowserClose).not.toHaveBeenCalled();
    cleanup();
  });
});
