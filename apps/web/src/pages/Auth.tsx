import { useEffect, useState } from "react";
import { useAuth } from "../lib/auth";
import { useBranding } from "../lib/branding";
import {
  clearNativeOAuthPending,
  isNativeApp,
  isNativeOAuthPending,
} from "../lib/nativeAuth";
import { useSettings } from "../lib/settings";
import { appMode } from "../lib/supabase";

export function AuthPage() {
  const { strings } = useSettings();
  const { effective } = useBranding();
  const { signInDemo, signUp, signIn, signInWithGoogle, requestPasswordReset } = useAuth();
  const [mode, setMode] = useState<"signin" | "signup" | "forgot">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [error, setError] = useState("");
  const [resetSent, setResetSent] = useState(false);
  const [busy, setBusy] = useState(false);
  // Native app only: a Google sign-in is in flight (Custom Tab open).
  // The flag is set when the tab opens and cleared when the deep-link
  // callback succeeds. If the callback never arrives, this hint stays
  // with a retry — the user is never left on a dead sign-in page.
  const [oauthPending, setOauthPending] = useState(
    () => isNativeApp() && isNativeOAuthPending(),
  );
  useEffect(() => {
    if (!isNativeApp()) return;
    const refresh = () => setOauthPending(isNativeOAuthPending());
    refresh();
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setResetSent(false);
    if (mode === "forgot") {
      // Password reset (v0.2.6): Supabase emails a recovery link to
      // <web origin>/reset-password. The Gmail password is Google's
      // own password — it never works here — so this is how an
      // email+password sign-in gets (or regains) a password.
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
        setError(strings.auth.errorInvalidEmail);
        return;
      }
      if (appMode === "demo") {
        setError(strings.auth.resetNeedsLive);
        return;
      }
      setBusy(true);
      const err = await requestPasswordReset(email.trim());
      setBusy(false);
      if (err && err !== "demo") setError(err);
      else setResetSent(true);
      return;
    }
    if (!email.trim() || !password) {
      setError(strings.auth.errorFillAll);
      return;
    }
    if (mode === "signup" && password.length < 6) {
      setError(strings.auth.errorPasswordShort);
      return;
    }
    setBusy(true);
    if (appMode === "demo") {
      // Demo mode: local demo session, no server call at all.
      signInDemo(email.trim());
      setBusy(false);
      return;
    }
    const err =
      mode === "signup"
        ? await signUp(email.trim(), password, displayName.trim() || email.trim())
        : await signIn(email.trim(), password);
    setBusy(false);
    if (err && err !== "demo") setError(err);
  };

  const google = async () => {
    setError("");
    const err = await signInWithGoogle();
    if (err === "demo") setError(strings.auth.googleNeedsSupabase);
    else if (err) setError(err);
    else if (isNativeApp()) setOauthPending(isNativeOAuthPending());
  };

  return (
    <div className="flex min-h-full items-center justify-center bg-slate-50 px-4 py-10 dark:bg-slate-950">
      <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <div className="mb-5 flex items-center gap-3">
          {effective.logoDataUrl ? (
            <img src={effective.logoDataUrl} alt="" className="h-11 w-11 rounded-xl object-contain" />
          ) : (
            <img src="/icon-192.png" alt="" className="h-11 w-11 rounded-xl" />
          )}
          <div>
            <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100">
              {effective.isCustom ? effective.appName : strings.auth.title}
            </h1>
            <p className="text-sm text-slate-500 dark:text-slate-400">{strings.auth.subtitle}</p>
          </div>
        </div>

        {appMode === "demo" && (
          <p role="status" className="mb-4 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100">
            ⚠️ {strings.demoModeBanner} — {strings.auth.demoSignInNote}
          </p>
        )}

        <form onSubmit={submit} className="space-y-3">
          {mode === "forgot" && (
            <p className="text-sm text-slate-500 dark:text-slate-400">
              {strings.auth.forgotIntro}
            </p>
          )}
          {mode === "signup" && (
            <div>
              <label htmlFor="auth-name" className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-200">
                {strings.auth.displayName}
              </label>
              <input
                id="auth-name"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
              />
            </div>
          )}
          <div>
            <label htmlFor="auth-email" className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-200">
              {strings.auth.email}
            </label>
            <input
              id="auth-email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoComplete="email"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
            />
          </div>
          {mode !== "forgot" && (
            <div>
              <label htmlFor="auth-password" className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-200">
                {strings.auth.password}
              </label>
              <input
                id="auth-password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete={mode === "signup" ? "new-password" : "current-password"}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
              />
            </div>
          )}
          {error && (
            <p role="alert" className="text-sm text-red-600 dark:text-red-400">{error}</p>
          )}
          {resetSent && (
            <p role="status" className="text-sm text-green-700 dark:text-green-400">
              {strings.auth.resetLinkSent}
            </p>
          )}
          <button
            type="submit"
            disabled={busy}
            className="w-full rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
          >
            {mode === "signup"
              ? strings.auth.signUp
              : mode === "forgot"
                ? strings.auth.sendResetLink
                : strings.auth.signIn}
          </button>
        </form>

        {mode === "signin" && appMode !== "demo" && (
          <button
            type="button"
            onClick={() => {
              setMode("forgot");
              setError("");
            }}
            className="mt-3 w-full text-center text-sm text-blue-600 hover:underline dark:text-blue-400"
          >
            {strings.auth.forgotPassword}
          </button>
        )}

        <button
          type="button"
          onClick={() => void google()}
          className="mt-3 w-full rounded-lg border border-slate-300 px-4 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-800"
        >
          {strings.auth.signInWithGoogle}
        </button>

        {oauthPending && appMode !== "demo" && (
          <div
            role="status"
            className="mt-3 rounded-lg border border-blue-300 bg-blue-50 px-3 py-2 text-sm text-blue-900 dark:border-blue-800 dark:bg-blue-950 dark:text-blue-100"
          >
            <p>{strings.auth.nativeOAuthPending}</p>
            <div className="mt-2 flex gap-2">
              <button
                type="button"
                onClick={() => void google()}
                className="rounded-lg bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700"
              >
                {strings.auth.nativeOAuthRetry}
              </button>
              <button
                type="button"
                onClick={() => {
                  clearNativeOAuthPending();
                  setOauthPending(false);
                }}
                className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200"
              >
                {strings.auth.nativeOAuthCancel}
              </button>
            </div>
          </div>
        )}

        {appMode === "demo" && (
          <button
            type="button"
            onClick={() => {
              const demoEmail = email.trim() || "demo@social-hub.local";
              signInDemo(demoEmail);
            }}
            className="mt-3 w-full rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-medium text-white hover:bg-slate-700 dark:bg-slate-100 dark:text-slate-900"
          >
            {strings.auth.demoSignIn}
          </button>
        )}

        <button
          type="button"
          onClick={() =>
            setMode(mode === "signin" ? "signup" : "signin")
          }
          className="mt-4 w-full text-center text-sm text-blue-600 hover:underline dark:text-blue-400"
        >
          {mode === "forgot"
            ? strings.auth.backToSignIn
            : mode === "signin"
              ? strings.auth.noAccount
              : strings.auth.haveAccount}
        </button>
      </div>
    </div>
  );
}
