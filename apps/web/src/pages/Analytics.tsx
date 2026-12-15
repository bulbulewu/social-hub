// Analytics page (Phase 5, Prompt 5.2; extended Phase 9, Prompt 9.1;
// Phase 11: keyword monitoring covers all 18 platforms — live on
// YouTube, Bluesky, Mastodon, Threads, VK and Vimeo via official
// search; other platforms stay paused, never scraped).
//
// PDF export: one-click branded report via jsPDF (lazy-loaded on
// click, never in the main bundle — see lib/pdfExport.ts). The data
// comes from @social-hub/core buildPdfReportData; jsPDF's built-in
// fonts are Latin-1 only, so Bengali names render as "?" (numbers
// are always exact). In demo mode the rows are demo rows and the
// answer is labelled demo.
import { useEffect, useMemo, useState } from "react";
import { answerQuestion, engagementOf, runQuery } from "@social-hub/ai";
import {
  aggregateMetrics,
  buildComparisonRows,
  buildHeatmap,
  buildKpiGoal,
  classifySentimentKeyword,
  COMPETITOR_PLATFORMS,
  listeningAvailability,
  matchMentions,
  metricsToCsv,
  removeCompetitor,
  summarizeSentiment,
  validateCompetitor,
  validateKpiGoalInput,
  validateMonitor,
  goalsProgress,
  KPI_METRICS,
  type KpiCurrentStats,
  type KpiGoal,
  type KpiGoalStatus,
  type KpiMetric,
  type Competitor,
  type CompetitorInput,
  type KeywordMonitor,
  type ListeningPlatform,
  type Mention,
  type MetricPlatform,
  type MetricSnapshot,
} from "@social-hub/core";
import { PLATFORM_IDS, PLATFORM_NAMES } from "@social-hub/providers";
import { useSettings } from "../lib/settings";
import { aiErrorMessage, useAi } from "../lib/ai";
import { useAuth } from "../lib/auth";
import { useInbox } from "../lib/inbox";
import { getAnalyticsRows } from "../lib/analytics";
import {
  browserStorage,
  createCompetitorToStore,
  loadCompetitors,
  saveCompetitors,
} from "../lib/competitors";
import {
  createKpiGoalToStore,
  loadKpiGoals,
  removeKpiGoalFromList,
  saveKpiGoals,
  updateKpiGoalInList,
} from "../lib/kpiGoals";
import {
  createKeywordMonitorToStore,
  loadKeywordMonitors,
  saveKeywordMonitors,
} from "../lib/keywordMonitors";
import { exportPdfReport, type PdfLabels } from "../lib/pdfExport";
import { useBranding } from "../lib/branding";
import { ReportSchedulesSection } from "../components/ReportSchedules";
import { PostAnalyticsSection } from "../components/PostAnalytics";
import { en as enStrings } from "../i18n";
import { Card, EmptyState } from "../components/ui";

interface ChatMsg {
  role: "user" | "answer";
  text: string;
  source?: "gemini" | "demo";
}

// Demo mentions for keyword monitoring (no live YouTube search runs
// without the user's own key — see the listening note in the UI).
const DEMO_MENTIONS: Mention[] = [
  {
    id: "vid_demo_1",
    platform: "youtube",
    keyword: "",
    author: "Demo Channel",
    text: "Our winter sale haul — everything is on offer this week!",
    url: "https://www.youtube.com/watch?v=demo1",
    publishedAt: "2026-11-28T08:00:00Z",
  },
  {
    id: "vid_demo_2",
    platform: "youtube",
    keyword: "",
    author: "Another Channel",
    text: "A calm vlog about winter mornings, no sale here.",
    publishedAt: "2026-11-28T09:00:00Z",
  },
];

function downloadFile(filename: string, text: string, mime: string): void {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

// Competitor benchmarking section (Phase 9 follow-up). The list is
// stored per workspace in localStorage (lib/competitors.ts); the
// shape matches the future Supabase `competitors` table. YouTube
// competitors show DEMO stats from a mocked channels.list response
// (labelled demo); other platforms are manual-entry only. Live
// YouTube stats need the metrics Worker + the user's own Google key
// — the web app never calls YouTube directly, and no key lives here.
function CompetitorsSection({
  workspaceId,
  ownPosts,
  ownReach,
  ownEngagement,
}: {
  workspaceId: string;
  ownPosts: number;
  ownReach: number;
  ownEngagement: number;
}) {
  const { strings } = useSettings();
  const t = strings.analytics.competitors;
  const storage = useMemo(() => browserStorage(), []);
  const [competitors, setCompetitors] = useState<Competitor[]>(() =>
    loadCompetitors(storage, workspaceId),
  );
  // Reload whenever the current workspace changes — the initial
  // state above only knows the workspace active at mount; without
  // this, workspace A's competitors would stay visible in B and a
  // save there would copy them into B.
  useEffect(() => {
    setCompetitors(loadCompetitors(storage, workspaceId));
  }, [storage, workspaceId]);
  const [name, setName] = useState("");
  const [platform, setPlatform] = useState<string>("youtube");
  const [handle, setHandle] = useState("");
  const [notes, setNotes] = useState("");
  const [manualFollowers, setManualFollowers] = useState("");
  const [manualPosts, setManualPosts] = useState("");
  const [formError, setFormError] = useState("");
  const [note, setNote] = useState("");

  const rows = useMemo(
    () =>
      buildComparisonRows(
        { followers: null, posts: ownPosts, reach: ownReach, engagement: ownEngagement },
        competitors,
      ),
    [competitors, ownPosts, ownReach, ownEngagement],
  );

  const parseCount = (raw: string): number | undefined => {
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : NaN;
  };

  const addCompetitor = () => {
    const input: CompetitorInput = {
      name,
      platform,
      handle,
      notes: notes.trim() || undefined,
      ...(platform === "youtube"
        ? {}
        : {
            manualFollowers: parseCount(manualFollowers),
            manualPosts: parseCount(manualPosts),
          }),
    };
    const check = validateCompetitor(input);
    if (!check.ok) {
      setFormError(
        check.error === "name_required"
          ? t.nameRequired
          : check.error === "handle_required"
            ? t.handleRequired
            : check.error === "followers_invalid"
              ? t.followersInvalid
              : t.postsInvalid,
      );
      return;
    }
    const next = [...competitors, createCompetitorToStore(input, workspaceId)];
    setCompetitors(next);
    saveCompetitors(storage, workspaceId, next);
    setName("");
    setHandle("");
    setNotes("");
    setManualFollowers("");
    setManualPosts("");
    setFormError("");
    setNote(t.added);
  };

  const removeOne = (id: string) => {
    const next = removeCompetitor(competitors, id);
    setCompetitors(next);
    saveCompetitors(storage, workspaceId, next);
    setNote(t.removed);
  };

  const sourceLabel = (source: string): string =>
    source === "demo"
      ? t.sourceDemo
      : source === "manual"
        ? t.sourceManual
        : source === "own"
          ? t.sourceOwn
          : t.sourceNone;

  const fmt = (n: number | null): string => (n === null ? t.unknown : n.toLocaleString());
  const fmtSigned = (n: number | null): string =>
    n === null ? t.unknown : `${n > 0 ? "+" : ""}${n.toLocaleString()}`;

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
      <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">{t.title}</h2>
      <p className="text-sm text-slate-500 dark:text-slate-400">{t.subtitle}</p>
      <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">{t.liveNote}</p>

      <div className="mt-3 flex flex-wrap gap-2">
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={t.namePlaceholder}
          aria-label={t.name}
          className="min-w-40 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
        />
        <select
          value={platform}
          onChange={(e) => setPlatform(e.target.value)}
          aria-label={t.platform}
          className="rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
        >
          {COMPETITOR_PLATFORMS.map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </select>
        <input
          value={handle}
          onChange={(e) => setHandle(e.target.value)}
          placeholder={t.handlePlaceholder}
          aria-label={t.handle}
          className="min-w-40 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
        />
        <input
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          placeholder={t.notesPlaceholder}
          aria-label={t.notes}
          className="min-w-40 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
        />
        {platform !== "youtube" && (
          <>
            <input
              value={manualFollowers}
              onChange={(e) => setManualFollowers(e.target.value)}
              placeholder={t.manualFollowers}
              aria-label={t.manualFollowers}
              inputMode="numeric"
              className="w-40 rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
            />
            <input
              value={manualPosts}
              onChange={(e) => setManualPosts(e.target.value)}
              placeholder={t.manualPosts}
              aria-label={t.manualPosts}
              inputMode="numeric"
              className="w-40 rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
            />
          </>
        )}
        <button
          type="button"
          onClick={addCompetitor}
          className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
        >
          {t.add}
        </button>
      </div>
      {formError && (
        <p role="alert" className="mt-2 text-sm font-medium text-red-700 dark:text-red-300">
          {formError}
        </p>
      )}
      {note && <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">{note}</p>}

      {competitors.length === 0 ? (
        <p className="mt-3 text-sm text-slate-500 dark:text-slate-400">{t.noCompetitors}</p>
      ) : (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-96 text-sm">
            <thead>
              <tr className="text-left text-slate-500 dark:text-slate-400">
                <th className="py-1 pr-2">{t.name}</th>
                <th className="py-1 pr-2">{t.platform}</th>
                <th className="py-1 pr-2">{t.followers}</th>
                <th className="py-1 pr-2">{t.posts}</th>
                <th className="py-1 pr-2">{t.reach}</th>
                <th className="py-1 pr-2">{t.engagement}</th>
                <th className="py-1 pr-2">{t.engagementRate}</th>
                <th className="py-1 pr-2">
                  {t.followers} {t.vsYou}
                </th>
                <th className="py-1 pr-2">{t.source}</th>
                <th className="py-1" aria-label="actions" />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="border-t border-slate-100 dark:border-slate-800">
                  <td className="py-2 pr-2 font-medium text-slate-800 dark:text-slate-100">
                    {r.isOwn ? t.you : r.name}
                  </td>
                  <td className="py-2 pr-2">{r.platform}</td>
                  <td className="py-2 pr-2">{fmt(r.followers)}</td>
                  <td className="py-2 pr-2">{fmt(r.posts)}</td>
                  <td className="py-2 pr-2">{fmt(r.reach)}</td>
                  <td className="py-2 pr-2">{fmt(r.engagement)}</td>
                  <td className="py-2 pr-2">
                    {r.engagementRate === null ? t.unknown : `${(r.engagementRate * 100).toFixed(1)}%`}
                  </td>
                  <td className="py-2 pr-2">{r.isOwn ? t.unknown : fmtSigned(r.followersVsOwn)}</td>
                  <td className="py-2 pr-2">{sourceLabel(r.statsSource)}</td>
                  <td className="py-2">
                    {!r.isOwn && (
                      <button
                        type="button"
                        onClick={() => removeOne(r.id)}
                        className="rounded-lg border border-slate-300 px-2 py-1 text-xs text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-800"
                      >
                        {t.remove}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function SentimentSummarySection() {
  const { strings } = useSettings();
  const { threads } = useInbox();
  const t = strings.sentiment;
  const summary = useMemo(() => {
    const results = threads.flatMap((thread) =>
      thread.messages
        .filter((m) => m.direction === "in")
        .map((m) => classifySentimentKeyword(m.body)),
    );
    return summarizeSentiment(results);
  }, [threads]);
  const rows = [
    { label: t.positive, count: summary.positive, share: summary.share.positive, bar: "bg-green-500" },
    { label: t.neutral, count: summary.neutral, share: summary.share.neutral, bar: "bg-slate-400" },
    { label: t.negative, count: summary.negative, share: summary.share.negative, bar: "bg-red-500" },
  ];
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
      <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">{t.title}</h2>
      <p className="text-sm text-slate-500 dark:text-slate-400">{t.subtitle}</p>
      {summary.total === 0 ? (
        <p className="mt-3 text-sm text-slate-500 dark:text-slate-400">{t.noMessages}</p>
      ) : (
        <>
          <p className="mt-3 text-sm text-slate-600 dark:text-slate-300">
            {t.total}: {summary.total}
          </p>
          <ul className="mt-2 space-y-2 text-sm">
            {rows.map((r) => (
              <li key={r.label} className="flex items-center gap-3">
                <span className="w-24 text-slate-800 dark:text-slate-100">{r.label}</span>
                <span className="h-3 flex-1 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                  <span
                    className={`block h-full rounded-full ${r.bar}`}
                    style={{ width: `${Math.round(r.share * 100)}%` }}
                  />
                </span>
                <span className="w-20 text-right text-slate-500 dark:text-slate-400">
                  {r.count} ({Math.round(r.share * 100)}%)
                </span>
              </li>
            ))}
          </ul>
          <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">{t.keywordNote}</p>
        </>
      )}
    </section>
  );
}

function GoalsSection({
  workspaceId,
  stats,
  isDemo,
}: {
  workspaceId: string;
  stats: KpiCurrentStats;
  isDemo: boolean;
}) {
  const { strings } = useSettings();
  const t = strings.kpiGoals;
  const storage = useMemo(() => browserStorage(), []);
  const [goals, setGoals] = useState<KpiGoal[]>(() => loadKpiGoals(storage, workspaceId));
  // Reload whenever the current workspace changes (same reason as
  // CompetitorsSection above — stale goals would otherwise be saved
  // into the wrong workspace).
  useEffect(() => {
    setGoals(loadKpiGoals(storage, workspaceId));
  }, [storage, workspaceId]);
  const [metric, setMetric] = useState<KpiMetric>("reach");
  const [target, setTarget] = useState("");
  const [periodStart, setPeriodStart] = useState(() => new Date().toISOString().slice(0, 10));
  const [periodEnd, setPeriodEnd] = useState("");
  const [currentFollowers, setCurrentFollowers] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [formError, setFormError] = useState("");
  const [note, setNote] = useState("");

  const progress = useMemo(() => goalsProgress(goals, stats), [goals, stats]);
  const metricLabel = (m: KpiMetric): string =>
    m === "followers"
      ? t.followers
      : m === "reach"
        ? t.reach
        : m === "posts_per_week"
          ? t.postsPerWeek
          : t.engagementRate;
  const statusLabel = (s: KpiGoalStatus): string =>
    s === "achieved"
      ? t.statusAchieved
      : s === "on_track"
        ? t.statusOnTrack
        : s === "behind"
          ? t.statusBehind
          : t.statusNoData;
  const statusClass = (s: KpiGoalStatus): string =>
    s === "achieved"
      ? "bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200"
      : s === "on_track"
        ? "bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-200"
        : s === "behind"
          ? "bg-amber-100 text-amber-800 dark:bg-amber-900 dark:text-amber-200"
          : "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200";
  const barClass = (s: KpiGoalStatus): string =>
    s === "achieved" ? "bg-green-600" : s === "on_track" ? "bg-blue-600" : s === "behind" ? "bg-amber-500" : "bg-slate-300 dark:bg-slate-600";

  const persist = (next: KpiGoal[]) => {
    setGoals(next);
    saveKpiGoals(storage, workspaceId, next);
  };

  const resetForm = () => {
    setMetric("reach");
    setTarget("");
    setPeriodStart(new Date().toISOString().slice(0, 10));
    setPeriodEnd("");
    setCurrentFollowers("");
    setEditingId(null);
    setFormError("");
  };

  const saveGoal = () => {
    const parsedTarget = Number(target);
    const parsedCurrent = currentFollowers.trim() === "" ? null : Number(currentFollowers);
    const input = {
      metric,
      target: parsedTarget,
      periodStart,
      periodEnd: periodEnd.trim() || null,
      currentValue: metric === "followers" ? parsedCurrent : null,
    };
    if (editingId) {
      const existing = goals.find((g) => g.id === editingId);
      if (!existing) return;
      const check = validateKpiGoalInput(
        input,
        goals.filter((g) => g.id !== editingId),
      );
      if (!check.ok) {
        setFormError(errorMessage(check.error));
        return;
      }
      const updated: KpiGoal = {
        ...buildKpiGoal(input, workspaceId, editingId),
        createdAt: existing.createdAt,
      };
      persist(updateKpiGoalInList(goals, updated));
      resetForm();
      setNote(t.updated);
      return;
    }
    const created = createKpiGoalToStore(input, workspaceId, goals);
    if (!created.ok) {
      setFormError(errorMessage(created.error));
      return;
    }
    persist([...goals, created.goal]);
    resetForm();
    setNote(t.added);
  };

  const errorMessage = (error: string): string =>
    error === "target_invalid"
      ? t.targetInvalid
      : error === "period_invalid"
        ? t.periodInvalid
        : error === "current_invalid"
          ? t.currentInvalid
          : error === "duplicate_metric"
            ? t.duplicateMetric
            : t.targetInvalid;

  const startEdit = (goal: KpiGoal) => {
    setEditingId(goal.id);
    setMetric(goal.metric);
    setTarget(String(goal.target));
    setPeriodStart(goal.periodStart);
    setPeriodEnd(goal.periodEnd ?? "");
    setCurrentFollowers(goal.currentValue === null ? "" : String(goal.currentValue));
    setFormError("");
    setNote("");
  };

  const removeOne = (id: string) => {
    persist(removeKpiGoalFromList(goals, id));
    if (editingId === id) resetForm();
    setNote(t.removed);
  };

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
      <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">{t.title}</h2>
      <p className="text-sm text-slate-500 dark:text-slate-400">{t.subtitle}</p>
      {isDemo && <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">{t.demoNote}</p>}
      <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{t.storedNote}</p>
      {metric === "followers" && (
        <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{t.followersManualNote}</p>
      )}

      <div className="mt-3 flex flex-wrap gap-2">
        <select
          value={metric}
          onChange={(e) => setMetric(e.target.value as KpiMetric)}
          aria-label={t.metric}
          className="rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
        >
          {KPI_METRICS.map((m) => (
            <option key={m} value={m}>
              {metricLabel(m)}
            </option>
          ))}
        </select>
        <input
          value={target}
          onChange={(e) => setTarget(e.target.value)}
          placeholder={t.targetPlaceholder}
          aria-label={t.target}
          inputMode="decimal"
          className="w-40 rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
        />
        <input
          type="date"
          value={periodStart}
          onChange={(e) => setPeriodStart(e.target.value)}
          aria-label={t.periodStart}
          className="rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
        />
        <input
          type="date"
          value={periodEnd}
          onChange={(e) => setPeriodEnd(e.target.value)}
          aria-label={t.periodEnd}
          className="rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
        />
        {metric === "followers" && (
          <input
            value={currentFollowers}
            onChange={(e) => setCurrentFollowers(e.target.value)}
            placeholder={t.currentFollowersPlaceholder}
            aria-label={t.currentFollowers}
            inputMode="decimal"
            className="w-40 rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
          />
        )}
        <button
          type="button"
          onClick={saveGoal}
          className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
        >
          {editingId ? t.save : t.add}
        </button>
        {editingId && (
          <button
            type="button"
            onClick={resetForm}
            className="rounded-lg px-3 py-2 text-sm font-medium text-slate-600 hover:underline dark:text-slate-300"
          >
            {t.cancel}
          </button>
        )}
      </div>
      <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
        {t.periodStart} · {t.periodEnd} — {t.periodEndHint}
      </p>
      {formError && (
        <p role="alert" className="mt-2 text-sm font-medium text-red-700 dark:text-red-300">
          {formError}
        </p>
      )}
      {note && <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">{note}</p>}

      {goals.length === 0 ? (
        <p className="mt-3 text-sm text-slate-500 dark:text-slate-400">{t.noGoals}</p>
      ) : (
        <ul className="mt-3 space-y-4">
          {progress.map((p) => (
            <li key={p.goal.id} className="rounded-xl border border-slate-200 p-3 dark:border-slate-700">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm font-medium text-slate-900 dark:text-slate-100">
                  {metricLabel(p.goal.metric)} —{" "}
                  {p.current === null ? "—" : p.current.toLocaleString()} / {p.target.toLocaleString()}
                  {p.goal.metric === "engagement_rate" ? "%" : ""}
                </span>
                <span
                  className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${statusClass(p.status)}`}
                >
                  {statusLabel(p.status)}
                </span>
              </div>
              <div
                className="mt-2 h-2 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-700"
                role="progressbar"
                aria-valuenow={Math.round(p.ratio * 100)}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-label={`${metricLabel(p.goal.metric)} ${Math.round(p.percent)}%`}
              >
                <div className={`h-full ${barClass(p.status)}`} style={{ width: `${Math.max(2, p.ratio * 100)}%` }} />
              </div>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                {Math.round(p.percent)}% ·{" "}
                {p.status === "achieved"
                  ? t.statusAchieved
                  : p.status === "no_data"
                    ? t.statusNoData
                    : `${p.remaining.toLocaleString()} ${t.remaining}`}
                {p.goal.periodEnd ? ` · ${p.goal.periodStart} – ${p.goal.periodEnd}` : ""}
              </p>
              <div className="mt-2 flex gap-2">
                <button
                  type="button"
                  onClick={() => startEdit(p.goal)}
                  className="rounded-lg border border-slate-300 px-2 py-1 text-xs text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  {t.edit}
                </button>
                <button
                  type="button"
                  onClick={() => removeOne(p.goal.id)}
                  className="rounded-lg border border-slate-300 px-2 py-1 text-xs text-red-600 hover:bg-red-50 dark:border-slate-600 dark:text-red-400 dark:hover:bg-slate-800"
                >
                  {t.remove}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function AnalyticsPage() {
  const { strings } = useSettings();
  const { client } = useAi();
  const { currentWorkspace } = useAuth();
  const { effective } = useBranding();
  const rows = useMemo(() => getAnalyticsRows(), []);
  const snapshots: MetricSnapshot[] = useMemo(
    () =>
      rows.map((r) => ({
        postId: r.id,
        externalId: r.id,
        platform: r.platform as MetricPlatform,
        date: r.date,
        hour: r.hour,
        reach: r.reach,
        // Demo rows carry no impressions — the demo snapshot reuses
        // reach; live snapshots from the metrics table have the real
        // number. Labelled demo in the UI.
        impressions: r.reach,
        likes: r.likes,
        comments: r.comments,
        shares: r.shares,
        fetchedAt: new Date().toISOString(),
      })),
    [rows],
  );
  const summary = useMemo(() => aggregateMetrics(snapshots), [snapshots]);
  const heatmap = useMemo(() => buildHeatmap(snapshots), [snapshots]);
  const maxHeat = Math.max(0, ...heatmap.map((c) => c.avgEngagement));
  const reach = rows.reduce((s, r) => s + r.reach, 0);
  const engagement = rows.reduce((s, r) => s + engagementOf(r), 0);
  // KPI goal inputs (Phase 11): from the same rows the page already
  // shows. getAnalyticsRows() returns demo rows until live metrics
  // land, so the Goals section labels them demo.
  const kpiStats: KpiCurrentStats = useMemo(() => {
    if (rows.length === 0) return { reach: null, postsPerWeek: null, engagementRate: null };
    const dates = rows.map((r) => r.date).sort();
    const max = new Date(`${dates[dates.length - 1] ?? ""}T00:00:00Z`).getTime();
    const postsPerWeek = rows.filter(
      (r) => (max - new Date(`${r.date}T00:00:00Z`).getTime()) / 86_400_000 <= 7,
    ).length;
    return { reach, postsPerWeek, engagementRate: summary.avgEngagementRate };
  }, [rows, reach, summary]);
  const best = runQuery("best_time", rows);
  const topPosts = useMemo(
    () =>
      runQuery("top_posts", rows).data.top as {
        title: string;
        platform: string;
        date: string;
        reach: number;
        engagement: number;
      }[],
    [rows],
  );
  const periodLabel = useMemo(() => {
    if (rows.length === 0) return "";
    const dates = rows.map((r) => r.date).sort();
    const first = dates[0] ?? "";
    const last = dates[dates.length - 1] ?? "";
    return first === last ? first : `${first} – ${last}`;
  }, [rows]);
  const [question, setQuestion] = useState("");
  const [messages, setMessages] = useState<ChatMsg[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [csvNote, setCsvNote] = useState("");
  const [pdfBusy, setPdfBusy] = useState(false);
  const [pdfNote, setPdfNote] = useState("");
  const [pdfError, setPdfError] = useState("");
  const monitorStorage = useMemo(() => browserStorage(), []);
  // Keyword monitors are per workspace (lib/keywordMonitors.ts):
  // the list is reloaded on every workspace switch, and a monitor
  // added here is stamped with the current workspace — the old code
  // kept one global list with workspaceId "demo" for every workspace.
  const workspaceId = currentWorkspace?.id ?? "demo";
  const [monitors, setMonitors] = useState<KeywordMonitor[]>(() =>
    loadKeywordMonitors(monitorStorage, workspaceId, workspaceId),
  );
  useEffect(() => {
    setMonitors(loadKeywordMonitors(monitorStorage, workspaceId, workspaceId));
  }, [monitorStorage, workspaceId]);
  const [keyword, setKeyword] = useState("");
  const [monitorPlatform, setMonitorPlatform] = useState<ListeningPlatform | "any">("youtube");
  const [monitorError, setMonitorError] = useState("");
  const alerts = useMemo(() => matchMentions(monitors, DEMO_MENTIONS), [monitors]);

  const ask = async (q: string) => {
    const text = q.trim();
    if (!text || busy) return;
    setBusy(true);
    setError("");
    setMessages((prev) => [...prev, { role: "user", text }]);
    setQuestion("");
    try {
      const ans = await answerQuestion(text, rows, client);
      setMessages((prev) => [...prev, { role: "answer", text: ans.answer, source: ans.source }]);
    } catch (e) {
      setError(aiErrorMessage(e, strings.ai));
    } finally {
      setBusy(false);
    }
  };

  const exportCsv = () => {
    downloadFile("social-hub-metrics.csv", metricsToCsv(snapshots), "text/csv");
    setCsvNote(strings.analytics.exportCsvDone);
  };

  const exportPdf = async () => {
    if (pdfBusy || rows.length === 0) return;
    setPdfBusy(true);
    setPdfError("");
    setPdfNote("");
    try {
      // PDF labels are ALWAYS English: jsPDF's built-in font is
      // Latin-only, so Bengali labels would render as "?" in the
      // report. The on-screen UI keeps the user's language; only
      // the exported PDF is English.
      const pdf = enStrings.analytics;
      const labels: PdfLabels = {
        reportTitle: pdf.pdfReportTitle,
        workspace: pdf.pdfWorkspace,
        period: pdf.pdfPeriod,
        generated: pdf.pdfGenerated,
        totals: pdf.pdfTotals,
        perPlatform: pdf.perPlatform,
        platform: pdf.platform,
        posts: pdf.posts,
        reach: pdf.reach,
        engagement: pdf.engagement,
        avgEngagementRate: pdf.avgEngagementRate,
        topPosts: pdf.topPosts,
        postTitle: pdf.pdfPostTitle,
        date: pdf.pdfDate,
        bestTime: pdf.bestTime,
        bestTimeNone: pdf.pdfBestTimeNone,
        page: pdf.pdfPage,
      };
      await exportPdfReport(
        {
          summary,
          topPosts,
          workspaceName: currentWorkspace?.name ?? "",
          periodLabel,
          // White-label branding: the report header uses the
          // instance's effective brand instead of "Social Hub".
          brand: effective.appName,
          primaryColor: effective.primaryColor,
        },
        labels,
      );
      setPdfNote(strings.analytics.exportPdfDone);
    } catch {
      setPdfError(strings.analytics.exportPdfFailed);
    } finally {
      setPdfBusy(false);
    }
  };

  const addMonitor = () => {
    const check = validateMonitor({ keyword, platform: monitorPlatform });
    if (!check.ok) {
      setMonitorError(strings.analytics.monitorKeywordRequired);
      return;
    }
    const monitor = createKeywordMonitorToStore(
      { keyword, platform: monitorPlatform },
      workspaceId,
    );
    const next = [...monitors, monitor];
    setMonitors(next);
    saveKeywordMonitors(monitorStorage, workspaceId, next);
    setKeyword("");
    setMonitorError("");
  };

  if (rows.length === 0) {
    return (
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-slate-100">{strings.analytics.title}</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">{strings.analytics.subtitle}</p>
        </div>
        <PostAnalyticsSection />
        <div>
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              disabled
              title={strings.analytics.exportPdfEmpty}
              className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
            >
              {strings.analytics.exportPdf}
            </button>
            <span className="self-center text-xs text-slate-500 dark:text-slate-400">{strings.analytics.exportPdfEmpty}</span>
          </div>
        </div>
        <EmptyState title={strings.empty.title} description={strings.askData.noRows} icon="📊" />
        <SentimentSummarySection />
        <GoalsSection
          workspaceId={currentWorkspace?.id ?? "demo"}
          stats={{ reach: null, postsPerWeek: null, engagementRate: null }}
          isDemo
        />
        <ReportSchedulesSection
          workspaceId={currentWorkspace?.id ?? "demo"}
          demoCsvText={metricsToCsv([])}
          demoCsvFilename="social-hub-metrics.csv"
        />
        <CompetitorsSection
          workspaceId={currentWorkspace?.id ?? "demo"}
          ownPosts={0}
          ownReach={0}
          ownEngagement={0}
        />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900 dark:text-slate-100">{strings.analytics.title}</h1>
        <p className="text-sm text-slate-500 dark:text-slate-400">{strings.analytics.subtitle}</p>
        <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">{strings.analytics.demoRowsNote}</p>
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={exportCsv}
            className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
          >
            {strings.analytics.exportCsv}
          </button>
          <button
            type="button"
            onClick={() => void exportPdf()}
            disabled={pdfBusy || rows.length === 0}
            className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
          >
            {pdfBusy ? strings.analytics.exportPdfGenerating : strings.analytics.exportPdf}
          </button>
        </div>
        {csvNote && <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">{csvNote}</p>}
        {pdfNote && <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">{pdfNote}</p>}
        {pdfError && (
          <p role="alert" className="mt-2 text-sm font-medium text-red-700 dark:text-red-300">{pdfError}</p>
        )}
      </div>

      <PostAnalyticsSection />

      <div className="grid gap-3 sm:grid-cols-4">
        <Card title={strings.analytics.totalPosts} value={String(rows.length)} />
        <Card title={strings.analytics.reach} value={reach.toLocaleString()} />
        <Card title={strings.analytics.engagement} value={engagement.toLocaleString()} />
        <Card
          title={strings.analytics.avgEngagementRate}
          value={`${(summary.avgEngagementRate * 100).toFixed(1)}%`}
        />
      </div>

      <SentimentSummarySection />
      <GoalsSection
        workspaceId={currentWorkspace?.id ?? "demo"}
        stats={kpiStats}
        isDemo
      />

      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">{strings.analytics.perPlatform}</h2>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-96 text-sm">
            <thead>
              <tr className="text-left text-slate-500 dark:text-slate-400">
                <th className="py-1 pr-2">{strings.analytics.platform}</th>
                <th className="py-1 pr-2">{strings.analytics.posts}</th>
                <th className="py-1 pr-2">{strings.analytics.reach}</th>
                <th className="py-1 pr-2">{strings.analytics.engagement}</th>
                <th className="py-1">{strings.analytics.avgEngagementRate}</th>
              </tr>
            </thead>
            <tbody>
              {summary.perPlatform.map((p) => (
                <tr key={p.platform} className="border-t border-slate-100 dark:border-slate-800">
                  <td className="py-2 pr-2 font-medium text-slate-800 dark:text-slate-100">{p.platform}</td>
                  <td className="py-2 pr-2">{p.posts}</td>
                  <td className="py-2 pr-2">{p.reach.toLocaleString()}</td>
                  <td className="py-2 pr-2">{p.engagement.toLocaleString()}</td>
                  <td className="py-2">{(p.avgEngagementRate * 100).toFixed(1)}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">{strings.analytics.heatmap}</h2>
        <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{strings.analytics.heatmapNote}</p>
        <div className="mt-3 overflow-x-auto">
          <table className="border-collapse text-xs">
            <thead>
              <tr>
                <th className="p-1" aria-label="day" />
                {Array.from({ length: 24 }, (_, h) => (
                  <th key={h} className="p-1 text-center font-normal text-slate-500 dark:text-slate-400">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {strings.analytics.dayNames.map((dayName, day) => (
                <tr key={day}>
                  <td className="p-1 pr-2 text-right font-medium text-slate-600 dark:text-slate-300">{dayName}</td>
                  {Array.from({ length: 24 }, (_, hour) => {
                    const cell = heatmap.find((c) => c.day === day && c.hour === hour);
                    const v = cell?.avgEngagement ?? 0;
                    const intensity = maxHeat > 0 ? v / maxHeat : 0;
                    return (
                      <td
                        key={hour}
                        title={cell && cell.posts > 0 ? `${dayName} ${hour}:00 — ${v.toFixed(0)} avg engagement (${cell.posts} posts)` : strings.analytics.heatmapNoData}
                        className="h-6 w-6 border border-slate-100 dark:border-slate-800"
                        style={{ backgroundColor: `rgba(37, 99, 235, ${intensity * 0.85})` }}
                      />
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-3 text-sm text-slate-600 dark:text-slate-300">
          {strings.analytics.bestTime}:{" "}
          <strong>{best.data.bestHour !== undefined ? `${String(best.data.bestHour).padStart(2, "0")}:00` : "—"}</strong>
        </p>
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">{strings.analytics.topPosts}</h2>
        <ul className="mt-3 space-y-2 text-sm">
          {topPosts.map(
            (t, i) => (
              <li key={i} className="flex flex-wrap justify-between gap-2 border-b border-slate-100 pb-2 dark:border-slate-800">
                <span className="text-slate-800 dark:text-slate-100">
                  {i + 1}. “{t.title}” · {t.platform} · {t.date}
                </span>
                <span className="text-slate-500 dark:text-slate-400">
                  {strings.analytics.reach} {t.reach.toLocaleString()} · {strings.analytics.engagement} {t.engagement}
                </span>
              </li>
            ),
          )}
        </ul>
      </section>

      <CompetitorsSection
        workspaceId={currentWorkspace?.id ?? "demo"}
        ownPosts={rows.length}
        ownReach={reach}
        ownEngagement={engagement}
      />

      <ReportSchedulesSection
        workspaceId={currentWorkspace?.id ?? "demo"}
        demoCsvText={metricsToCsv(snapshots)}
        demoCsvFilename="social-hub-metrics.csv"
      />

      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">{strings.analytics.listening}</h2>
        <p className="text-sm text-slate-500 dark:text-slate-400">{strings.analytics.listeningSubtitle}</p>
        <div className="mt-3 flex flex-wrap gap-2">
          <input
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder={strings.analytics.keywordPlaceholder}
            aria-label={strings.analytics.keyword}
            className="min-w-40 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
          />
          <select
            value={monitorPlatform}
            onChange={(e) => setMonitorPlatform(e.target.value as ListeningPlatform | "any")}
            aria-label={strings.analytics.platform}
            className="rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
          >
            {PLATFORM_IDS.map((p) => (
              <option key={p} value={p}>
                {PLATFORM_NAMES[p]}
              </option>
            ))}
            <option value="any">{strings.analytics.monitorAny}</option>
          </select>
          <button
            type="button"
            onClick={addMonitor}
            className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
          >
            {strings.analytics.addMonitor}
          </button>
        </div>
        {monitorError && (
          <p role="alert" className="mt-2 text-sm font-medium text-red-700 dark:text-red-300">{monitorError}</p>
        )}
        <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">{strings.analytics.listeningLiveNote}</p>
        <ul className="mt-3 space-y-2 text-sm">
          {monitors.map((m) => {
            const avail =
              m.platform === "any"
                ? listeningAvailability("youtube")
                : listeningAvailability(m.platform);
            return (
              <li key={m.id} className="flex flex-wrap justify-between gap-2 border-b border-slate-100 pb-2 dark:border-slate-800">
                <span className="text-slate-800 dark:text-slate-100">“{m.keyword}” · {m.platform}</span>
                <span className="text-slate-500 dark:text-slate-400">
                  {avail.available ? strings.analytics.monitorLive : strings.analytics.monitorPaused}
                </span>
              </li>
            );
          })}
        </ul>
        <h3 className="mt-4 text-base font-semibold text-slate-900 dark:text-slate-100">{strings.analytics.alertsTitle}</h3>
        <p className="text-xs text-amber-700 dark:text-amber-300">{strings.analytics.demoMentionsNote}</p>
        {alerts.length === 0 ? (
          <p className="mt-2 text-sm text-slate-500 dark:text-slate-400">{strings.analytics.noAlerts}</p>
        ) : (
          <ul className="mt-2 space-y-2 text-sm">
            {alerts.map((a) => (
              <li key={a.mentionId} className="rounded-lg border border-slate-200 p-3 dark:border-slate-700">
                <p className="text-slate-800 dark:text-slate-100">
                  <strong>{a.author}</strong> ({a.platform}): {a.text}
                </p>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  {strings.analytics.keyword}: “{a.keyword}”
                </p>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">{strings.askData.title}</h2>
        <p className="text-sm text-slate-500 dark:text-slate-400">{strings.askData.subtitle}</p>
        <div className="mt-3 flex flex-wrap gap-2">
          {strings.askData.suggestions.map((s) => (
            <button
              key={s}
              type="button"
              disabled={busy}
              onClick={() => void ask(s)}
              className="rounded-full border border-slate-300 px-3 py-1.5 text-xs text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-800 disabled:opacity-50"
            >
              {s}
            </button>
          ))}
        </div>
        <div className="mt-4 space-y-3">
          {messages.map((m, i) => (
            <div
              key={i}
              className={`rounded-xl border p-3 text-sm whitespace-pre-wrap ${
                m.role === "user"
                  ? "border-blue-200 bg-blue-50 dark:border-blue-800 dark:bg-blue-950"
                  : "border-slate-200 dark:border-slate-700"
              }`}
            >
              <p className="text-slate-800 dark:text-slate-100">{m.text}</p>
              {m.role === "answer" && (
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  {m.source === "demo" ? strings.askData.demoAnswerNote : strings.askData.geminiAnswerNote}
                </p>
              )}
            </div>
          ))}
        </div>
        <div className="mt-4 flex flex-wrap gap-2">
          <input
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void ask(question);
            }}
            placeholder={strings.askData.placeholder}
            aria-label={strings.askData.placeholder}
            className="min-w-52 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
          />
          <button
            type="button"
            disabled={busy || !question.trim()}
            onClick={() => void ask(question)}
            className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
          >
            {busy ? strings.askData.asking : strings.askData.ask}
          </button>
        </div>
        {error && (
          <p role="alert" className="mt-3 text-sm font-medium text-red-700 dark:text-red-300">
            {error}
          </p>
        )}
      </section>
    </div>
  );
}
