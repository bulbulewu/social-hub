// Connection health center + onboarding checklist (Phase C).
import { useCallback, useEffect, useState } from "react";
import { PLATFORM_NAMES } from "@social-hub/providers";
import { useAuth } from "../lib/auth";
import { useSettings } from "../lib/settings";
import { appMode } from "../lib/supabase";
import {
  daysUntilExpiry,
  dismissOnboarding,
  healthState,
  isOnboardingDismissed,
  loadConnectionHealth,
  onboardingSteps,
  type ConnectionHealth,
  type HealthState,
} from "../lib/connectionHealth";
import { Card } from "./ui";
import type { PageId } from "../lib/pages";

const STATE_STYLES: Record<HealthState, string> = {
  live: "bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200",
  unknown_expiry:
    "bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200",
  expiring_soon:
    "bg-amber-100 text-amber-800 dark:bg-amber-900 dark:text-amber-200",
  expired: "bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200",
  needs_reconnect:
    "bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200",
  revoked: "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300",
};

export function ConnectionHealthPanel() {
  const { strings, lang } = useSettings();
  const { currentWorkspace } = useAuth();
  const workspaceId = currentWorkspace?.id ?? null;
  const [connections, setConnections] = useState<ConnectionHealth[]>([]);
  const [hasHealthColumns, setHasHealthColumns] = useState(true);
  const [loading, setLoading] = useState(false);
  const t = strings.phaseC;

  const refresh = useCallback(async () => {
    if (!workspaceId) return;
    setLoading(true);
    try {
      const result = await loadConnectionHealth(workspaceId);
      setConnections(result.connections);
      setHasHealthColumns(result.hasHealthColumns);
    } finally {
      setLoading(false);
    }
  }, [workspaceId]);

  useEffect(() => {
    setConnections([]);
    void refresh();
  }, [refresh]);

  const fmt = (iso: string | null): string =>
    iso
      ? new Date(iso).toLocaleString(lang === "bn" ? "bn-BD" : "en-US")
      : "—";

  const stateLabel = (conn: ConnectionHealth): string => {
    const state = healthState(conn);
    if (state === "expiring_soon") {
      return t.healthExpiringSoon.replace(
        "{days}",
        String(daysUntilExpiry(conn.tokenExpiresAt) ?? 0),
      );
    }
    return {
      live: t.healthLive,
      unknown_expiry: t.healthUnknownExpiry,
      expired: t.healthExpired,
      needs_reconnect: t.healthNeedsReconnect,
      revoked: t.healthRevoked,
      expiring_soon: t.healthExpiringSoon,
    }[state];
  };

  return (
    <Card title={t.healthTitle}>
      <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">{t.healthHint}</p>
      {appMode === "demo" ? (
        <p className="mt-2 text-sm text-amber-700 dark:text-amber-300">
          {t.healthDemoNote}
        </p>
      ) : (
        <>
          {!hasHealthColumns && (
            <p className="mt-2 text-xs text-amber-700 dark:text-amber-300">
              {t.healthSetupPending}
            </p>
          )}
          {connections.length === 0 ? (
            <p className="mt-2 text-sm text-slate-500 dark:text-slate-400">
              {loading ? strings.common.loading : t.healthEmpty}
            </p>
          ) : (
            <ul className="mt-3 space-y-2">
              {connections.map((conn) => (
                <li
                  key={conn.accountId}
                  className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-slate-200 px-3 py-2 text-sm dark:border-slate-700"
                >
                  <strong className="text-slate-800 dark:text-slate-100">
                    {(PLATFORM_NAMES as Record<string, string>)[conn.provider] ??
                      conn.provider}
                  </strong>
                  <span className="text-slate-700 dark:text-slate-200">
                    {conn.displayName}
                    {conn.externalAccountId ? ` (${conn.externalAccountId})` : ""}
                  </span>
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${STATE_STYLES[healthState(conn)]}`}
                  >
                    {stateLabel(conn)}
                  </span>
                  <span className="text-xs text-slate-500 dark:text-slate-400">
                    {t.healthExpiresAt}: {fmt(conn.tokenExpiresAt)} ·{" "}
                    {t.healthLastVerified}:{" "}
                    {conn.lastVerifiedAt ? fmt(conn.lastVerifiedAt) : t.healthNeverVerified}
                  </span>
                </li>
              ))}
            </ul>
          )}
          <button
            type="button"
            onClick={() => void refresh()}
            className="mt-3 rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            {t.healthRefresh}
          </button>
        </>
      )}
    </Card>
  );
}

export function OnboardingChecklist({
  connectedCount,
  hasGeminiKey,
  postCount,
  onNavigate,
}: {
  connectedCount: number;
  hasGeminiKey: boolean;
  postCount: number;
  onNavigate: (p: PageId) => void;
}) {
  const { strings } = useSettings();
  const { currentWorkspace } = useAuth();
  const workspaceId = currentWorkspace?.id ?? null;
  const [dismissed, setDismissed] = useState(false);
  const t = strings.phaseC;

  useEffect(() => {
    setDismissed(workspaceId ? isOnboardingDismissed(workspaceId) : false);
  }, [workspaceId]);

  if (!workspaceId || dismissed) return null;
  const { steps, doneCount, total, complete } = onboardingSteps({
    connectedCount,
    hasGeminiKey,
    postCount,
  });
  const labels: Record<string, { text: string; page: PageId }> = {
    connect: { text: t.onboardingConnect, page: "settings" },
    gemini: { text: t.onboardingGemini, page: "settings" },
    first_post: { text: t.onboardingFirstPost, page: "composer" },
  };

  return (
    <section className="rounded-2xl border border-blue-200 bg-blue-50 p-5 dark:border-blue-800 dark:bg-blue-950">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold text-blue-900 dark:text-blue-100">
          {t.onboardingTitle}
        </h2>
        <span className="text-sm font-medium text-blue-800 dark:text-blue-200">
          {complete
            ? t.onboardingDone
            : t.onboardingProgress
                .replace("{done}", String(doneCount))
                .replace("{total}", String(total))}
        </span>
      </div>
      <p className="mt-1 text-sm text-blue-800 dark:text-blue-200">{t.onboardingHint}</p>
      <div
        className="mt-3 h-2 overflow-hidden rounded-full bg-blue-100 dark:bg-blue-900"
        role="progressbar"
        aria-valuenow={doneCount}
        aria-valuemax={total}
      >
        <div
          className="h-full bg-blue-600 transition-all"
          style={{ width: `${(doneCount / total) * 100}%` }}
        />
      </div>
      <ul className="mt-3 space-y-2">
        {steps.map((step) => (
          <li key={step.id} className="flex flex-wrap items-center gap-2 text-sm">
            <span aria-hidden="true">{step.done ? "✅" : "⬜"}</span>
            <span
              className={
                step.done
                  ? "text-blue-700 line-through dark:text-blue-300"
                  : "text-blue-900 dark:text-blue-100"
              }
            >
              {labels[step.id].text}
            </span>
            {!step.done && (
              <button
                type="button"
                onClick={() => onNavigate(labels[step.id].page)}
                className="rounded-lg bg-blue-600 px-3 py-1 text-xs font-medium text-white hover:bg-blue-700"
              >
                {t.onboardingGo}
              </button>
            )}
          </li>
        ))}
      </ul>
      <button
        type="button"
        onClick={() => {
          dismissOnboarding(workspaceId);
          setDismissed(true);
        }}
        className="mt-3 text-sm font-medium text-blue-700 underline dark:text-blue-300"
      >
        {t.onboardingDismiss}
      </button>
    </section>
  );
}
