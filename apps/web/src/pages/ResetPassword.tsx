import { useEffect, useState } from "react";
import { useSettings } from "../lib/settings";
import { appMode, supabase } from "../lib/supabase";
import {
  isValidEmail,
  requestPasswordReset,
  updatePassword,
  validateNewPassword,
} from "../lib/passwordReset";

// Password reset page — v0.2.6. Rendered at /reset-password BEFORE the
// auth gate (App.tsx), because the user arrives here from the Supabase
// recovery email while signed out, with the session carried in the URL
// hash (#access_token=...&type=recovery).
//
// How the link becomes a session: the supabase-js client is created
// with detectSessionInUrl (the default) — it consumes the hash on page
// load and stores the recovery session. So getSession() below is the
// source of truth: a session means the link was good; no session means
// it expired, was already used, or the user navigated here directly.
// updateUser({ password }) then works on that recovery session —
// including for an account originally created via Google OAuth, which
// gains email+password sign-in as well.
type PageState = "checking" | "ready" | "done" | "invalid" | "demo";

export function ResetPasswordPage() {
  const { strings } = useSettings();
  const [state, setState] = useState<PageState>("checking");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [email, setEmail] = useState("");
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (appMode === "demo" || !supabase) {
      setState("demo");
      return;
    }
    let cancelled = false;
    void supabase.auth.getSession().then(({ data }) => {
      if (cancelled) return;
      if (data.session) {
        // Valid recovery link (or an already-signed-in user who opened
        // the page directly): the session is there, set the password.
        setState("ready");
        return;
      }
      // No session. The link cannot be used — either it expired, was
      // already used, or the user navigated here without a link at all.
      // Offer a fresh one.
      setState("invalid");
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const submitNewPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    const invalid = validateNewPassword(password, confirm);
    if (invalid === "too-short") {
      setError(strings.auth.errorPasswordShort);
      return;
    }
    if (invalid === "mismatch") {
      setError(strings.auth.errorPasswordMismatch);
      return;
    }
    if (!supabase) return;
    setBusy(true);
    const err = await updatePassword(supabase, password);
    setBusy(false);
    if (err) {
      // The recovery session is gone (link expired between check and
      // submit, or the tab was open too long): send them to resend.
      setError(err);
      setState("invalid");
      return;
    }
    setState("done");
  };

  const resend = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setInfo("");
    if (!isValidEmail(email.trim())) {
      setError(strings.auth.errorInvalidEmail);
      return;
    }
    if (!supabase) return;
    setBusy(true);
    const err = await requestPasswordReset(supabase, email.trim());
    setBusy(false);
    if (err) {
      setError(err);
      return;
    }
    setInfo(strings.auth.resetLinkSent);
  };

  const card =
    "w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900";
  const input =
    "w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100";
  const label =
    "mb-1 block text-sm font-medium text-slate-700 dark:text-slate-200";
  const primary =
    "w-full rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50";

  return (
    <div className="flex min-h-full items-center justify-center bg-slate-50 px-4 py-10 dark:bg-slate-950">
      <div className={card}>
        <h1 className="mb-1 text-xl font-bold text-slate-900 dark:text-slate-100">
          {strings.auth.resetTitle}
        </h1>
        {state === "checking" && (
          <p role="status" className="text-sm text-slate-500 dark:text-slate-400">
            {strings.auth.resetChecking}
          </p>
        )}
        {state === "demo" && (
          <>
            <p role="alert" className="text-sm text-red-600 dark:text-red-400">
              {strings.auth.resetNeedsLive}
            </p>
            <a
              href="/login"
              className="mt-4 block w-full text-center text-sm text-blue-600 hover:underline dark:text-blue-400"
            >
              {strings.auth.backToSignIn}
            </a>
          </>
        )}
        {state === "ready" && (
          <form onSubmit={(e) => void submitNewPassword(e)} className="mt-4 space-y-3">
            <p className="text-sm text-slate-500 dark:text-slate-400">
              {strings.auth.resetPageIntro}
            </p>
            <div>
              <label htmlFor="reset-password" className={label}>
                {strings.auth.newPassword}
              </label>
              <input
                id="reset-password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="new-password"
                className={input}
              />
            </div>
            <div>
              <label htmlFor="reset-confirm" className={label}>
                {strings.auth.confirmPassword}
              </label>
              <input
                id="reset-confirm"
                type="password"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                autoComplete="new-password"
                className={input}
              />
            </div>
            {error && (
              <p role="alert" className="text-sm text-red-600 dark:text-red-400">
                {error}
              </p>
            )}
            <button type="submit" disabled={busy} className={primary}>
              {strings.auth.resetTitle}
            </button>
          </form>
        )}
        {state === "done" && (
          <>
            <p role="status" className="mt-2 text-sm text-slate-700 dark:text-slate-200">
              {strings.auth.resetDone}
            </p>
            <button
              type="button"
              onClick={() => window.location.assign("/")}
              className={`${primary} mt-4`}
            >
              {strings.auth.openApp}
            </button>
          </>
        )}
        {state === "invalid" && (
          <form onSubmit={(e) => void resend(e)} className="mt-4 space-y-3">
            <p role="alert" className="text-sm text-red-600 dark:text-red-400">
              {strings.auth.resetLinkInvalid}
            </p>
            <div>
              <label htmlFor="reset-email" className={label}>
                {strings.auth.email}
              </label>
              <input
                id="reset-email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                autoComplete="email"
                className={input}
              />
            </div>
            {error && (
              <p role="alert" className="text-sm text-red-600 dark:text-red-400">
                {error}
              </p>
            )}
            {info && (
              <p role="status" className="text-sm text-green-700 dark:text-green-400">
                {info}
              </p>
            )}
            <button type="submit" disabled={busy} className={primary}>
              {strings.auth.resetSendAgain}
            </button>
            <a
              href="/login"
              className="block w-full text-center text-sm text-blue-600 hover:underline dark:text-blue-400"
            >
              {strings.auth.backToSignIn}
            </a>
          </form>
        )}
      </div>
    </div>
  );
}
