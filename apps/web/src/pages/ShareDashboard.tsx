// Public shared dashboard — Phase 11.
//
// Rendered at /share/:token with NO login, NO sidebar, NO TopBar
// and NO navigation into the rest of the app. It shows ONLY what
// the server function get_shared_dashboard() returns for the token:
// the workspace name, the link name, an analytics summary and the
// scheduled-posts list. There are no write actions here, no token
// is ever displayed, and an invalid / disabled / revoked token
// shows the same plain "link unavailable" page.
import { useEffect, useState } from "react";
import { useSettings } from "../lib/settings";
import { browserStorage } from "../lib/competitors";
import { supabase } from "../lib/supabase";
import {
  resolveShareToken,
  supabaseShareDb,
  type PublicDashboard,
} from "../lib/shareLinks";
import { Card } from "../components/ui";

type LoadState =
  | { status: "loading" }
  | { status: "unavailable" }
  | { status: "ready"; dashboard: PublicDashboard; demo: boolean };

export function ShareDashboardPage({ token }: { token: string }) {
  const { strings } = useSettings();
  const t = strings.shareDashboards;
  const [state, setState] = useState<LoadState>({ status: "loading" });

  useEffect(() => {
    let cancelled = false;
    void resolveShareToken(
      supabase ? supabaseShareDb(supabase) : null,
      browserStorage(),
      token,
    ).then((res) => {
      if (cancelled) return;
      if (!res.ok) {
        setState({ status: "unavailable" });
        return;
      }
      setState({ status: "ready", dashboard: res.dashboard, demo: res.demo });
    });
    return () => {
      cancelled = true;
    };
  }, [token]);

  return (
    <div className="min-h-full bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <main className="mx-auto max-w-5xl space-y-6 p-4 sm:p-6">
        {state.status === "loading" && (
          <p className="text-sm text-slate-500 dark:text-slate-400">{strings.common.loading}</p>
        )}

        {state.status === "unavailable" && (
          <div className="space-y-2 pt-10 text-center">
            <h1 className="text-2xl font-bold">{t.unavailableTitle}</h1>
            <p className="mx-auto max-w-md text-sm text-slate-500 dark:text-slate-400">
              {t.unavailableBody}
            </p>
          </div>
        )}

        {state.status === "ready" && (
          <div className="space-y-6">
            <div>
              <p className="inline-flex items-center rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-700 dark:bg-slate-800 dark:text-slate-200">
                {t.readOnlyBadge}
              </p>
              <h1 className="mt-2 text-2xl font-bold">{state.dashboard.workspaceName}</h1>
              <p className="text-sm text-slate-500 dark:text-slate-400">{state.dashboard.linkName}</p>
              {state.demo && (
                <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">{t.demoDataNote}</p>
              )}
            </div>

            <div className="grid gap-3 sm:grid-cols-4">
              <Card title={t.publishedPosts} value={String(state.dashboard.summary.publishedPosts)} />
              <Card title={t.reach} value={state.dashboard.summary.reach.toLocaleString()} />
              <Card
                title={t.engagement}
                value={state.dashboard.summary.engagement.toLocaleString()}
              />
              <Card
                title={t.avgEngagementRate}
                value={`${(state.dashboard.summary.avgEngagementRate * 100).toFixed(1)}%`}
              />
            </div>

            {state.dashboard.summary.perPlatform.length > 0 && (
              <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
                <h2 className="text-lg font-semibold">{t.perPlatform}</h2>
                <div className="mt-3 overflow-x-auto">
                  <table className="w-full min-w-96 text-sm">
                    <thead>
                      <tr className="text-left text-slate-500 dark:text-slate-400">
                        <th className="py-1 pr-2">{t.platform}</th>
                        <th className="py-1 pr-2">{t.posts}</th>
                        <th className="py-1 pr-2">{t.reach}</th>
                        <th className="py-1">{t.engagement}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {state.dashboard.summary.perPlatform.map((p) => (
                        <tr key={p.platform} className="border-t border-slate-100 dark:border-slate-800">
                          <td className="py-2 pr-2 font-medium">{p.platform}</td>
                          <td className="py-2 pr-2">{p.posts}</td>
                          <td className="py-2 pr-2">{p.reach.toLocaleString()}</td>
                          <td className="py-2">{p.engagement.toLocaleString()}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            )}

            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
              <h2 className="text-lg font-semibold">{t.scheduledTitle}</h2>
              {state.dashboard.scheduledPosts.length === 0 ? (
                <p className="mt-2 text-sm text-slate-500 dark:text-slate-400">{t.noScheduled}</p>
              ) : (
                <ul className="mt-3 space-y-2 text-sm">
                  {state.dashboard.scheduledPosts.map((p) => (
                    <li
                      key={p.id}
                      className="rounded-lg border border-slate-200 p-3 dark:border-slate-700"
                    >
                      <p className="whitespace-pre-wrap text-slate-800 dark:text-slate-100">{p.body}</p>
                      <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                        {t.scheduledAt}:{" "}
                        {p.scheduledAt ? new Date(p.scheduledAt).toLocaleString() : "—"}
                        {p.platforms.length > 0 ? ` · ${p.platforms.join(", ")}` : ""}
                      </p>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        )}
      </main>
    </div>
  );
}
