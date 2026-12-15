// Real per-post analytics section (v0.4.0 Phase 3, spec item 7).
//
// Published targets of the CURRENT workspace with the latest
// stored snapshot; Refresh asks the scheduler Worker to fetch
// fresh numbers through this workspace's own connected accounts.
// — = the platform does not provide that field (never zero);
// "not fetched yet" = no snapshot; demo posts are labelled and
// carry no numbers. Summary totals for the last 7/28 days come
// from the same stored rows (core summarizeAnalyticsWindow).
import { useCallback, useEffect, useMemo, useState } from "react";
import { summarizeAnalyticsWindow } from "@social-hub/core";
import { PLATFORM_NAMES } from "@social-hub/providers";
import { useSettings } from "../lib/settings";
import { useAuth } from "../lib/auth";
import { usePosts } from "../lib/posts";
import { appMode } from "../lib/supabase";
import {
  demoPostAnalyticsRows,
  loadPostAnalytics,
  refreshPostAnalytics,
  type PostAnalyticsRow,
  type RefreshOutcome,
} from "../lib/postAnalytics";
import { publishedUrlForTarget } from "../lib/publishedUrl";
import { formatInZone } from "../lib/timezone";

function cell(value: number | null): string {
  return value === null ? "—" : value.toLocaleString("en-US");
}

export function PostAnalyticsSection() {
  const { strings, lang } = useSettings();
  const t = strings.phase3;
  const { currentWorkspace } = useAuth();
  const { posts, timezone } = usePosts();
  const workspaceId = currentWorkspace?.id ?? null;
  const isDemo = appMode !== "live";
  const [rows, setRows] = useState<PostAnalyticsRow[]>([]);
  const [days, setDays] = useState<7 | 28>(7);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [failures, setFailures] = useState<RefreshOutcome["failures"]>([]);

  const load = useCallback(async () => {
    if (!workspaceId) {
      setRows([]);
      return;
    }
    if (isDemo) {
      setRows(demoPostAnalyticsRows(posts, workspaceId));
      return;
    }
    setRows(await loadPostAnalytics(workspaceId));
  }, [workspaceId, isDemo, posts]);

  useEffect(() => {
    setRows([]);
    setNotice("");
    setFailures([]);
    void load();
  }, [workspaceId, load]);

  const summary = useMemo(
    () =>
      workspaceId
        ? summarizeAnalyticsWindow(rows, workspaceId, days)
        : null,
    [rows, workspaceId, days],
  );

  const refresh = async () => {
    if (!workspaceId || busy) return;
    setBusy(true);
    setNotice("");
    setFailures([]);
    try {
      const outcome = await refreshPostAnalytics(workspaceId);
      if (!outcome.ok) {
        setNotice(t.analyticsRefreshFailed.replace("{error}", outcome.error ?? ""));
        return;
      }
      setNotice(
        t.analyticsRefreshDone
          .replace("{refreshed}", String(outcome.refreshed))
          .replace("{failed}", String(outcome.failed))
          .replace("{unavailable}", String(outcome.unavailable)),
      );
      setFailures(outcome.failures);
      await load();
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
            {t.analyticsTitle}
            {isDemo && (
              <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800 dark:bg-amber-900 dark:text-amber-200">
                {strings.demoDataLabel}
              </span>
            )}
          </h2>
          <p className="mt-1 max-w-2xl text-sm text-slate-500 dark:text-slate-400">
            {t.analyticsSubtitle}
          </p>
          {isDemo && (
            <p className="mt-1 text-sm text-amber-700 dark:text-amber-300">
              {t.analyticsDemoNote}
            </p>
          )}
        </div>
        {!isDemo && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void refresh()}
            className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-60"
          >
            {busy ? t.analyticsRefreshing : t.analyticsRefresh}
          </button>
        )}
      </div>

      <div className="mt-3 flex gap-2" role="group" aria-label={t.analyticsSummary}>
        {([7, 28] as const).map((d) => (
          <button
            key={d}
            type="button"
            aria-pressed={days === d}
            onClick={() => setDays(d)}
            className={`rounded-full border px-3 py-1 text-sm ${
              days === d
                ? "border-blue-600 bg-blue-600 text-white"
                : "border-slate-300 text-slate-700 dark:border-slate-600 dark:text-slate-200"
            }`}
          >
            {d === 7 ? t.analyticsLast7 : t.analyticsLast28}
          </button>
        ))}
      </div>

      {summary && summary.perPlatform.length > 0 && (
        <div className="mt-3 overflow-x-auto">
          <h3 className="text-sm font-medium text-slate-700 dark:text-slate-200">
            {t.analyticsSummary} — {days === 7 ? t.analyticsLast7 : t.analyticsLast28}
          </h3>
          {summary.noData && (
            <p className="mt-1 text-sm text-amber-700 dark:text-amber-300">
              {t.analyticsNoData}
            </p>
          )}
          <table className="mt-2 w-full text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-700">
                <th className="px-2 py-1">{t.analyticsPlatform}</th>
                <th className="px-2 py-1">{t.analyticsReach}</th>
                <th className="px-2 py-1">{t.analyticsViews}</th>
                <th className="px-2 py-1">{t.analyticsLikes}</th>
                <th className="px-2 py-1">{t.analyticsComments}</th>
                <th className="px-2 py-1">{t.analyticsShares}</th>
                <th className="px-2 py-1" />
              </tr>
            </thead>
            <tbody>
              {summary.perPlatform.map((p) => (
                <tr key={p.platform} className="border-b border-slate-100 dark:border-slate-800">
                  <td className="px-2 py-1 font-medium">
                    {PLATFORM_NAMES[p.platform] ?? p.platform}
                  </td>
                  <td className="px-2 py-1">{cell(p.reach)}</td>
                  <td className="px-2 py-1">{cell(p.views)}</td>
                  <td className="px-2 py-1">{cell(p.likes)}</td>
                  <td className="px-2 py-1">{cell(p.comments)}</td>
                  <td className="px-2 py-1">{cell(p.shares)}</td>
                  <td className="px-2 py-1 text-xs text-slate-500 dark:text-slate-400">
                    {p.postsWithData} {t.analyticsPostsWithData}
                    {p.postsWithoutData > 0
                      ? ` · ${p.postsWithoutData} ${t.analyticsPostsWithoutData}`
                      : ""}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {notice && (
        <p role="status" className="mt-3 text-sm text-slate-700 dark:text-slate-200">
          {notice}
        </p>
      )}
      {failures.length > 0 && (
        <div className="mt-2 text-sm text-amber-700 dark:text-amber-300">
          <p>{t.analyticsPartialFailures}</p>
          <ul className="list-inside list-disc">
            {failures.map((f) => (
              <li key={f.targetId}>
                {PLATFORM_NAMES[f.platform as keyof typeof PLATFORM_NAMES] ?? f.platform}:{" "}
                {f.category}
                {f.message ? ` — ${f.message}` : ""}
              </li>
            ))}
          </ul>
        </div>
      )}

      {rows.length === 0 ? (
        <p className="mt-3 text-sm text-slate-500 dark:text-slate-400">
          {t.analyticsNoPosts}
        </p>
      ) : (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-700">
                <th className="px-2 py-1">{t.analyticsPost}</th>
                <th className="px-2 py-1">{t.analyticsPlatform}</th>
                <th className="px-2 py-1">{t.analyticsAccount}</th>
                <th className="px-2 py-1">{t.analyticsPublishedAt}</th>
                <th className="px-2 py-1">{t.analyticsReach}</th>
                <th className="px-2 py-1">{t.analyticsViews}</th>
                <th className="px-2 py-1">{t.analyticsLikes}</th>
                <th className="px-2 py-1">{t.analyticsComments}</th>
                <th className="px-2 py-1">{t.analyticsShares}</th>
                <th className="px-2 py-1">{t.analyticsFetchedAt}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const url = publishedUrlForTarget(
                  row.platform,
                  row.externalId,
                  row.externalUrl,
                );
                return (
                  <tr key={row.targetId} className="border-b border-slate-100 align-top dark:border-slate-800">
                    <td className="max-w-56 px-2 py-1">
                      <span className="block truncate">{row.bodyPreview || row.externalId}</span>
                      {url && (
                        <a
                          href={url}
                          target="_blank"
                          rel="noreferrer"
                          className="text-xs font-medium text-blue-600 hover:underline dark:text-blue-400"
                        >
                          🔗 {t.analyticsOpenPost}
                        </a>
                      )}
                      {row.demo && (
                        <span className="ml-1 rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-800 dark:bg-amber-900 dark:text-amber-200">
                          {strings.demoDataLabel}
                        </span>
                      )}
                    </td>
                    <td className="px-2 py-1">
                      {PLATFORM_NAMES[row.platform] ?? row.platform}
                    </td>
                    <td className="px-2 py-1">
                      {row.accountName ?? "—"}
                      {row.externalAccountId ? (
                        <span className="block text-xs text-slate-500 dark:text-slate-400">
                          {row.externalAccountId}
                        </span>
                      ) : null}
                    </td>
                    <td className="px-2 py-1">
                      {row.publishedAt
                        ? formatInZone(row.publishedAt, timezone, lang)
                        : "—"}
                    </td>
                    <td className="px-2 py-1">{cell(row.reach)}</td>
                    <td className="px-2 py-1">{cell(row.views)}</td>
                    <td className="px-2 py-1">{cell(row.likes)}</td>
                    <td className="px-2 py-1">{cell(row.comments)}</td>
                    <td className="px-2 py-1">{cell(row.shares)}</td>
                    <td className="px-2 py-1 text-xs text-slate-500 dark:text-slate-400">
                      {row.fetchedAt
                        ? formatInZone(row.fetchedAt, timezone, lang)
                        : t.analyticsNeverFetched}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
