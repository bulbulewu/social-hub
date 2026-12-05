import { useEffect, useState } from "react";
import { effectiveWorkspaceName, type WorkspaceBranding } from "@social-hub/media";
import { useSettings } from "../lib/settings";
import { useAuth } from "../lib/auth";
import { loadWorkspaceBranding, useBranding } from "../lib/branding";
import { useConnectedAccounts } from "../lib/connectedAccounts";
import { usePosts } from "../lib/posts";
import { PausedBanner } from "../components/PausedBanner";
import { YouTubeGrowth } from "../components/YouTubeGrowth";
import { Card, EmptyState } from "../components/ui";
import type { PageId } from "../lib/pages";

export function DashboardPage({ onNavigate }: { onNavigate: (p: PageId) => void }) {
  const { strings } = useSettings();
  const { mode, currentWorkspace } = useAuth();
  const { workspaceVersion } = useBranding();
  const { posts, loading: postsLoading } = usePosts();
  // Per-workspace client branding: the dashboard shows this
  // workspace's own display name + logo when set, else nothing
  // extra (the workspace switcher already shows the workspace name).
  const [wsBrand, setWsBrand] = useState<WorkspaceBranding | null>(null);
  useEffect(() => {
    setWsBrand(currentWorkspace ? loadWorkspaceBranding(currentWorkspace.id) : null);
  }, [currentWorkspace, workspaceVersion]);
  const showWsBrand =
    !!currentWorkspace &&
    !!wsBrand &&
    (!!wsBrand.displayName?.trim() || !!wsBrand.logoDataUrl);
  const wsName =
    currentWorkspace && wsBrand
      ? effectiveWorkspaceName(wsBrand, currentWorkspace.name)
      : "";
  const scheduled = posts.filter((p) => p.status === "scheduled").length;
  const pending = posts.filter((p) => p.status === "pending_approval").length;
  const published = posts.filter((p) => p.status === "published").length;
  // Connected accounts: the REAL count from social_accounts (the
  // same source Settings reads), not a hardcoded 0. In demo mode
  // there is no Supabase, so the hook returns {} and the count is
  // honestly 0 with the "Demo data" label; live it shows "Live".
  const { connectedNames, loading: accountsLoading } = useConnectedAccounts();
  const connectedCount = Object.keys(connectedNames).length;
  // First-load loading state (live bug 2026-12-05): before the posts
  // + connected-accounts queries settle, the Dashboard must NOT
  // render all-zero counts and the "No accounts connected yet" banner
  // — both are wrong until the data has actually arrived. While
  // loading, show a loading state and "…" in the count cards instead.
  const loading = accountsLoading || postsLoading;
  const recent = [...posts]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, 3);
  return (
    <div className="space-y-6">
      <PausedBanner onNavigate={onNavigate} />
      {/* Empty state — a workspace with 0 connected accounts (every new
          workspace starts this way: all platforms in Demo mode, no
          social_accounts rows) gets this prompt at the top of the
          Dashboard instead of a silent "0 connected accounts" card.
          It only shows once loading has finished (see `loading`
          above) — before that, the loading state renders instead. */}
      {loading ? (
        <div
          role="status"
          className="rounded-2xl border border-slate-200 bg-slate-50 p-4 dark:border-slate-700 dark:bg-slate-900"
        >
          <p className="text-sm text-slate-500 dark:text-slate-400">
            {strings.common.loading}
          </p>
        </div>
      ) : (
        connectedCount === 0 && (
          <div
            role="status"
            className="rounded-2xl border border-amber-200 bg-amber-50 p-4 dark:border-amber-800 dark:bg-amber-950"
          >
            <p className="text-sm font-semibold text-amber-900 dark:text-amber-100">
              {strings.dashboard.noAccountsTitle}
            </p>
            <p className="mt-1 text-sm text-amber-800 dark:text-amber-200">
              {strings.dashboard.noAccountsBody}
            </p>
            <button
              type="button"
              onClick={() => onNavigate("settings")}
              className="mt-3 rounded-lg bg-amber-600 px-4 py-2 text-sm font-medium text-white hover:bg-amber-700"
            >
              {strings.nav.settings}
            </button>
          </div>
        )
      )}
      {showWsBrand && (
        <div className="flex items-center gap-3">
          {wsBrand?.logoDataUrl && (
            <img src={wsBrand.logoDataUrl} alt="" className="h-12 w-12 rounded-xl object-contain" />
          )}
          <p className="text-xl font-bold text-slate-900 dark:text-slate-100">{wsName}</p>
        </div>
      )}
      <div>
        <h1 className="text-2xl font-bold text-slate-900 dark:text-slate-100">
          {strings.dashboard.title}
        </h1>
        <p className="text-sm text-slate-500 dark:text-slate-400">{strings.dashboard.subtitle}</p>
      </div>
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Card title={strings.dashboard.scheduledPosts} value={loading ? "…" : String(scheduled)} subtitle={strings.demoDataLabel} />
        <Card title={strings.dashboard.pendingApproval} value={loading ? "…" : String(pending)} subtitle={strings.demoDataLabel} />
        <Card title={strings.dashboard.published} value={loading ? "…" : String(published)} subtitle={strings.demoDataLabel} />
        <Card title={strings.dashboard.connectedAccounts} value={loading ? "…" : String(connectedCount)} subtitle={mode === "demo" ? strings.demoDataLabel : strings.liveModeLabel} />
      </div>
      <Card title={strings.dashboard.quickActions}>
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => onNavigate("composer")}
            className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
          >
            {strings.empty.cta}
          </button>
          <button
            type="button"
            onClick={() => onNavigate("calendar")}
            className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            {strings.nav.calendar}
          </button>
        </div>
      </Card>
      <YouTubeGrowth onNavigate={onNavigate} />
      <Card title={strings.dashboard.recentActivity}>
        {loading ? (
          <p className="mt-2 text-sm text-slate-500 dark:text-slate-400">
            {strings.common.loading}
          </p>
        ) : recent.length === 0 ? (
          <p className="mt-2 text-sm text-slate-500 dark:text-slate-400">
            {strings.dashboard.noActivity}
            {mode === "demo" ? ` (${strings.demoDataLabel})` : ""}
          </p>
        ) : (
          <ul className="mt-2 space-y-2 text-sm">
            {recent.map((p) => (
              <li key={p.id} className="flex items-center justify-between gap-2">
                <span className="truncate text-slate-700 dark:text-slate-200">{p.body.split("\n")[0]}</span>
                <span className="shrink-0 text-xs text-slate-500 dark:text-slate-400">
                  {strings.postStatus[p.status]}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>
      {!loading && posts.length === 0 && (
        <EmptyState
          title={strings.empty.title}
          description={strings.empty.dashboard}
          actionLabel={strings.empty.cta}
          onAction={() => onNavigate("composer")}
          icon="📭"
        />
      )}
    </div>
  );
}
