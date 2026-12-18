// Trial / activation gate (v0.5.1).
//
// After Supabase login (live mode only — demo mode is a local,
// clearly-labelled sandbox and stays ungated), non-owner users need
// an entitlement: an active 3-day trial or a lifetime activation
// key. The owner account always passes. A stored lifetime key is
// re-validated with the server on load; if the network fails, a
// 7-day offline grace applies. Trial expiry is enforced from the
// stored expiry. The gate never touches workspaces/data.

import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "../lib/auth";
import { useSettings } from "../lib/settings";
import {
  APK_URL,
  applyServerResult,
  BUY_URL,
  evaluateEntitlement,
  isOwnerEmail,
  loadEntitlement,
  saveEntitlement,
  startTrial,
  validateKey,
  type EntitlementDecision,
  type LicenceServerResult,
  type StoredEntitlement,
} from "../lib/entitlement";

function nowUtc(): number {
  return Math.floor(Date.now() / 1000);
}

export interface EntitlementState {
  /** True while a stored lifetime key is being re-validated. */
  checking: boolean;
  decision: EntitlementDecision;
  stored: StoredEntitlement | null;
  /** Re-run the on-load validation (grace-expired retry). */
  retry: () => void;
  /** Fold a fresh server verdict in (trial start / activation). */
  accept: (
    username: string,
    licenceKey: string | undefined,
    result: LicenceServerResult,
  ) => void;
}

export function useEntitlement(): EntitlementState {
  const { user, mode } = useAuth();
  const email = user?.email ?? null;
  const gated = mode === "live" && !!user && !isOwnerEmail(email);
  const [stored, setStored] = useState<StoredEntitlement | null>(() =>
    loadEntitlement(),
  );
  const [checking, setChecking] = useState(false);
  const [networkFailed, setNetworkFailed] = useState(false);
  const checkedForRef = useRef<string | null>(null);

  const revalidate = useCallback(async () => {
    const current = loadEntitlement();
    setStored(current);
    if (!gated || current?.kind !== "lifetime" || !current.licenceKey) {
      setChecking(false);
      return;
    }
    setChecking(true);
    try {
      const result = await validateKey({
        username: current.username,
        licenceKey: current.licenceKey,
      });
      const next = applyServerResult({
        username: current.username,
        licenceKey: current.licenceKey,
        result,
        nowUtc: nowUtc(),
        previous: current,
      });
      saveEntitlement(next);
      setStored(next);
      setNetworkFailed(false);
    } catch {
      // Offline: evaluateEntitlement applies the 7-day grace.
      setNetworkFailed(true);
    } finally {
      setChecking(false);
    }
  }, [gated]);

  useEffect(() => {
    if (!gated) return;
    const marker = email ?? "";
    if (checkedForRef.current === marker) return;
    checkedForRef.current = marker;
    void revalidate();
  }, [gated, email, revalidate]);

  const accept = useCallback(
    (
      username: string,
      licenceKey: string | undefined,
      result: LicenceServerResult,
    ) => {
      const next = applyServerResult({
        username,
        licenceKey,
        result,
        nowUtc: nowUtc(),
        previous: loadEntitlement(),
      });
      saveEntitlement(next);
      setStored(next);
      setNetworkFailed(false);
    },
    [],
  );

  const decision: EntitlementDecision = !gated
    ? {
        status: isOwnerEmail(email) ? "owner" : "lifetime",
        allowed: true,
      }
    : evaluateEntitlement({
        email,
        stored,
        nowUtc: nowUtc(),
        networkFailed,
      });

  return {
    checking: gated && checking,
    decision,
    stored,
    retry: () => void revalidate(),
    accept,
  };
}

const inputClass =
  "w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100";
const labelClass =
  "mb-1 block text-sm font-medium text-slate-700 dark:text-slate-200";

export function LicenceGateScreen({
  state,
}: {
  state: EntitlementState;
}) {
  const { strings } = useSettings();
  const { signOut, user } = useAuth();
  const t = strings.licence;
  const expired = state.decision.status === "trial-expired";
  const grace = state.decision.status === "grace-expired";

  const [name, setName] = useState(user?.displayName ?? "");
  const [trialUsername, setTrialUsername] = useState("");
  const [keyUsername, setKeyUsername] = useState(
    state.stored?.username ?? "",
  );
  const [licenceKey, setLicenceKey] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const reasonError = (result: LicenceServerResult): string => {
    const reason = (result.reason ?? "").toUpperCase();
    if (reason.includes("INVALID") || reason.includes("KEY")) {
      return t.errorInvalidKey;
    }
    if (reason.includes("TRIAL") || reason.includes("USED")) {
      return t.errorTrialUsed;
    }
    return result.message?.trim() || t.errorGeneric;
  };

  const submitTrial = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    if (!name.trim() || !trialUsername.trim()) {
      setError(t.errorMissing);
      return;
    }
    setBusy(true);
    try {
      const result = await startTrial({
        name: name.trim(),
        username: trialUsername.trim(),
      });
      if (result.ok && result.active) {
        state.accept(trialUsername.trim(), undefined, result);
      } else {
        setError(reasonError(result));
      }
    } catch {
      setError(t.errorNetwork);
    } finally {
      setBusy(false);
    }
  };

  const submitKey = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    if (!keyUsername.trim() || !licenceKey.trim()) {
      setError(t.errorMissing);
      return;
    }
    setBusy(true);
    try {
      const result = await validateKey({
        username: keyUsername.trim(),
        licenceKey: licenceKey.trim(),
      });
      if (result.ok && result.active) {
        state.accept(keyUsername.trim(), licenceKey.trim(), result);
      } else {
        setError(reasonError(result));
      }
    } catch {
      setError(t.errorNetwork);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-dvh items-center justify-center bg-slate-50 px-4 py-8 dark:bg-slate-950">
      <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-700 dark:bg-slate-900">
        <div className="mb-5 flex items-center gap-3">
          <img src="/icon-192.png" alt="" className="h-11 w-11 rounded-xl" />
          <div>
            <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100">
              {expired ? t.trialExpiredTitle : grace ? t.graceTitle : t.gateTitle}
            </h1>
            <p className="text-sm text-slate-500 dark:text-slate-400">
              {expired ? t.trialExpiredHint : grace ? t.graceHint : t.gateSubtitle}
            </p>
          </div>
        </div>

        {error && (
          <p
            role="alert"
            className="mb-4 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-800 dark:bg-red-950 dark:text-red-100"
          >
            {error}
          </p>
        )}

        {grace ? (
          <button
            type="button"
            onClick={state.retry}
            className="w-full rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-blue-700"
          >
            {t.retry}
          </button>
        ) : (
          <>
            {!expired && (
              <form onSubmit={submitTrial} className="space-y-3">
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  {t.trialTitle}
                </h2>
                <p className="text-sm text-slate-500 dark:text-slate-400">
                  {t.trialHint}
                </p>
                <div>
                  <label htmlFor="lic-name" className={labelClass}>
                    {t.nameLabel}
                  </label>
                  <input
                    id="lic-name"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    autoComplete="name"
                    className={inputClass}
                  />
                </div>
                <div>
                  <label htmlFor="lic-trial-username" className={labelClass}>
                    {t.usernameLabel}
                  </label>
                  <input
                    id="lic-trial-username"
                    value={trialUsername}
                    onChange={(e) => setTrialUsername(e.target.value)}
                    autoComplete="tel"
                    className={inputClass}
                  />
                </div>
                <button
                  type="submit"
                  disabled={busy}
                  className="w-full rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                >
                  {t.startTrial}
                </button>
              </form>
            )}

            <form
              onSubmit={submitKey}
              className={`space-y-3 ${expired ? "" : "mt-6 border-t border-slate-200 pt-6 dark:border-slate-700"}`}
            >
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                {t.activateTitle}
              </h2>
              <p className="text-sm text-slate-500 dark:text-slate-400">
                {t.activateHint}
              </p>
              <div>
                <label htmlFor="lic-key-username" className={labelClass}>
                  {t.usernameLabel}
                </label>
                <input
                  id="lic-key-username"
                  value={keyUsername}
                  onChange={(e) => setKeyUsername(e.target.value)}
                  autoComplete="tel"
                  className={inputClass}
                />
              </div>
              <div>
                <label htmlFor="lic-key" className={labelClass}>
                  {t.keyLabel}
                </label>
                <input
                  id="lic-key"
                  value={licenceKey}
                  onChange={(e) => setLicenceKey(e.target.value)}
                  autoComplete="off"
                  className={inputClass}
                />
              </div>
              <button
                type="submit"
                disabled={busy}
                className="w-full rounded-lg bg-emerald-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                {t.activate}
              </button>
            </form>
          </>
        )}

        <div className="mt-6 space-y-2">
          <a
            href={BUY_URL}
            target="_blank"
            rel="noreferrer"
            className="block w-full rounded-lg border border-blue-600 px-4 py-2.5 text-center text-sm font-medium text-blue-700 hover:bg-blue-50 dark:text-blue-300 dark:hover:bg-blue-950"
          >
            {t.buy}
          </a>
          <a
            href={APK_URL}
            className="block w-full rounded-lg border border-slate-300 px-4 py-2.5 text-center text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            {t.downloadApk}
          </a>
          <button
            type="button"
            onClick={() => void signOut()}
            className="w-full text-center text-sm text-slate-500 hover:underline dark:text-slate-400"
          >
            {t.signOut}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Countdown banner shown inside the app while the trial runs. */
export function TrialBanner({ state }: { state: EntitlementState }) {
  const { strings } = useSettings();
  if (state.decision.status !== "trial-active") return null;
  const days = state.decision.daysLeft ?? 0;
  return (
    <p
      role="status"
      className="rounded-lg border border-blue-300 bg-blue-50 px-3 py-2 text-sm text-blue-900 dark:border-blue-800 dark:bg-blue-950 dark:text-blue-100"
    >
      ⏳ {strings.licence.trialBanner.replace("{days}", String(days))}{" "}
      <a
        href={BUY_URL}
        target="_blank"
        rel="noreferrer"
        className="font-semibold underline"
      >
        {strings.licence.trialBannerBuy}
      </a>
    </p>
  );
}
