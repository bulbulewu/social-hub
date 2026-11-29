import { useSettings } from "../lib/settings";
import { useAuth } from "../lib/auth";
import { usePosts } from "../lib/posts";
import { Card, EmptyState } from "../components/ui";
import type { PageId } from "../lib/pages";

export function DashboardPage({ onNavigate }: { onNavigate: (p: PageId) => void }) {
  const { strings } = useSettings();
  const { mode } = useAuth();
  const { posts } = usePosts();
  const scheduled = posts.filter((p) => p.status === "scheduled").length;
  const pending = posts.filter((p) => p.status === "pending_approval").length;
  const published = posts.filter((p) => p.status === "published").length;
  const recent = [...posts]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, 3);
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900 dark:text-slate-100">
          {strings.dashboard.title}
        </h1>
        <p className="text-sm text-slate-500 dark:text-slate-400">{strings.dashboard.subtitle}</p>
      </div>
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Card title={strings.dashboard.scheduledPosts} value={String(scheduled)} subtitle={strings.demoDataLabel} />
        <Card title={strings.dashboard.pendingApproval} value={String(pending)} subtitle={strings.demoDataLabel} />
        <Card title={strings.dashboard.published} value={String(published)} subtitle={strings.demoDataLabel} />
        <Card title={strings.dashboard.connectedAccounts} value="0" subtitle={strings.demoDataLabel} />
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
      <Card title={strings.dashboard.recentActivity}>
        {recent.length === 0 ? (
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
      {posts.length === 0 && (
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
