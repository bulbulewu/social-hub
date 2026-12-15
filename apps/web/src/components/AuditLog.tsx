// Audit log section (v0.4.0 Phase 3, spec item 9) — recent
// entries for the CURRENT workspace only, with an action filter.
// Honest empty / setup-pending (pre-migration 0024) / demo states.
import { useCallback, useEffect, useState } from "react";
import { AUDIT_ACTIONS } from "@social-hub/core";
import { useSettings } from "../lib/settings";
import { useAuth } from "../lib/auth";
import { usePosts } from "../lib/posts";
import { appMode } from "../lib/supabase";
import { loadAuditLog, type AuditEntry } from "../lib/audit";
import { formatInZone } from "../lib/timezone";

export function AuditLogSection() {
  const { strings, lang } = useSettings();
  const t = strings.phase3;
  const { currentWorkspace } = useAuth();
  const { timezone } = usePosts();
  const workspaceId = currentWorkspace?.id ?? null;
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [setupPending, setSetupPending] = useState(false);
  const [actionFilter, setActionFilter] = useState("");

  const load = useCallback(async () => {
    if (!workspaceId) {
      setEntries([]);
      return;
    }
    const result = await loadAuditLog(workspaceId, {
      action: actionFilter || undefined,
      limit: 50,
    });
    setSetupPending(result.setupPending);
    setEntries(result.entries);
  }, [workspaceId, actionFilter]);

  useEffect(() => {
    setEntries([]);
    void load();
  }, [workspaceId, load]);

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
      <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
        {t.auditTitle}
        {currentWorkspace ? ` — ${currentWorkspace.name}` : ""}
      </h2>
      <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
        {t.auditSubtitle}
      </p>
      {appMode !== "live" && (
        <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">
          {t.auditDemoNote}
        </p>
      )}
      <label className="mt-3 block max-w-xs text-sm font-medium text-slate-700 dark:text-slate-200">
        {t.auditAction}
        <select
          value={actionFilter}
          onChange={(e) => setActionFilter(e.target.value)}
          className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
        >
          <option value="">{t.auditFilterAll}</option>
          {AUDIT_ACTIONS.map((action) => (
            <option key={action} value={action}>
              {action}
            </option>
          ))}
        </select>
      </label>
      {setupPending ? (
        <p className="mt-3 text-sm text-amber-700 dark:text-amber-300">
          {t.auditSetupPending}
        </p>
      ) : entries.length === 0 ? (
        <p className="mt-3 text-sm text-slate-500 dark:text-slate-400">
          {t.auditEmpty}
        </p>
      ) : (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-700">
                <th className="px-2 py-1">{t.auditWhen}</th>
                <th className="px-2 py-1">{t.auditWho}</th>
                <th className="px-2 py-1">{t.auditAction}</th>
                <th className="px-2 py-1">{t.auditWhat}</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((entry) => (
                <tr key={entry.id} className="border-b border-slate-100 align-top dark:border-slate-800">
                  <td className="whitespace-nowrap px-2 py-1">
                    {formatInZone(entry.createdAt, timezone, lang)}
                  </td>
                  <td className="px-2 py-1">
                    {entry.actorDisplay ??
                      (entry.actorUserId ? entry.actorUserId : t.auditSystem)}
                  </td>
                  <td className="px-2 py-1 font-mono text-xs">{entry.action}</td>
                  <td className="px-2 py-1">
                    {[entry.platform, entry.accountName, entry.accountId]
                      .filter(Boolean)
                      .join(" · ")}
                    {typeof entry.metadata.preview === "string" && (
                      <span className="block max-w-72 truncate text-xs text-slate-500 dark:text-slate-400">
                        {entry.metadata.preview}
                      </span>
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
