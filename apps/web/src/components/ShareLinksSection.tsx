// Share-link management in Settings — Phase 11.
//
// The workspace owner creates share links for the current
// workspace, copies the link (shown ONCE — the token is never
// stored, so a link cannot be re-copied later; create a new one
// instead), and revokes links. Revocation takes effect
// immediately. The list shows each link's name, created date and
// status; the token hash is never displayed.
import { useCallback, useEffect, useMemo, useState } from "react";
import { useAuth } from "../lib/auth";
import { useSettings } from "../lib/settings";
import { browserStorage } from "../lib/competitors";
import { supabase } from "../lib/supabase";
import { copyTextToClipboard } from "../lib/clipboard";
import {
  buildShareUrl,
  createShareLink,
  listShareLinks,
  revokeShareLink,
  supabaseShareDb,
  type ShareLink,
} from "../lib/shareLinks";
import { Card } from "./ui";

export function ShareLinksSection() {
  const { strings } = useSettings();
  const t = strings.shareDashboards;
  const { user, currentWorkspace } = useAuth();
  const [links, setLinks] = useState<ShareLink[]>([]);
  const [name, setName] = useState("");
  const [createdUrl, setCreatedUrl] = useState<string | null>(null);
  const [msg, setMsg] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  // Memoized: a fresh adapter object every render would re-trigger
  // the refresh effect below on every render (render loop).
  const db = useMemo(() => (supabase ? supabaseShareDb(supabase) : null), []);
  const isOwner = currentWorkspace?.role === "owner";

  const refresh = useCallback(async () => {
    if (!currentWorkspace) {
      setLinks([]);
      return;
    }
    setLinks(await listShareLinks(db, browserStorage(), currentWorkspace.id));
  }, [currentWorkspace, db]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  if (!currentWorkspace) return null;

  const create = async () => {
    if (!user || busy) return;
    const trimmed = name.trim();
    if (!trimmed) {
      setError(t.nameRequired);
      return;
    }
    setBusy(true);
    setError("");
    setMsg("");
    const res = await createShareLink(db, browserStorage(), {
      workspaceId: currentWorkspace.id,
      workspaceName: currentWorkspace.name,
      userId: user.id,
      name: trimmed,
    });
    setBusy(false);
    if (!res.ok) {
      setError(t.createFailed);
      return;
    }
    setCreatedUrl(buildShareUrl(window.location.origin, res.token));
    setName("");
    setMsg(t.created);
    void refresh();
  };

  const copyLink = async (url: string) => {
    const ok = await copyTextToClipboard(url);
    setMsg(ok ? t.copied : "");
    if (!ok) setError("");
  };

  const revoke = async (id: string) => {
    setError("");
    setMsg("");
    const ok = await revokeShareLink(db, browserStorage(), id, currentWorkspace.id);
    if (!ok) {
      setError(t.revokeFailed);
      return;
    }
    setMsg(t.revoked);
    void refresh();
  };

  return (
    <Card title={t.title} subtitle={t.subtitle}>
      {!isOwner ? (
        <p className="mt-2 text-sm text-slate-500 dark:text-slate-400">{t.ownerOnly}</p>
      ) : (
        <>
          {!supabase && (
            <p className="mt-2 text-xs text-amber-700 dark:text-amber-300">{t.demoNote}</p>
          )}
          <div className="mt-3">
            <label
              htmlFor="share-link-name"
              className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-200"
            >
              {t.nameLabel}
            </label>
            <div className="flex flex-wrap gap-2">
              <input
                id="share-link-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t.namePlaceholder}
                maxLength={100}
                className="min-w-52 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
              />
              <button
                type="button"
                onClick={() => void create()}
                disabled={busy}
                className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
              >
                {t.create}
              </button>
            </div>
          </div>

          {createdUrl && (
            <div className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-3 dark:border-amber-700 dark:bg-amber-950">
              <p className="text-xs font-medium text-amber-800 dark:text-amber-200">
                {t.tokenShownOnce}
              </p>
              <p className="mt-2 break-all font-mono text-sm text-slate-900 dark:text-slate-100">
                {createdUrl}
              </p>
              <button
                type="button"
                onClick={() => void copyLink(createdUrl)}
                className="mt-2 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700"
              >
                {t.copyLink}
              </button>
            </div>
          )}

          {error && (
            <p role="alert" className="mt-2 text-sm font-medium text-red-700 dark:text-red-300">
              {error}
            </p>
          )}
          {msg && (
            <p role="status" className="mt-2 text-sm text-green-700 dark:text-green-300">
              {msg}
            </p>
          )}

          <h3 className="mt-4 text-sm font-medium text-slate-700 dark:text-slate-200">
            {t.links} ({links.length})
          </h3>
          {links.length === 0 ? (
            <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">{t.noLinks}</p>
          ) : (
            <ul className="mt-2 space-y-2 text-sm">
              {links.map((l) => {
                const revoked = l.revokedAt !== null || !l.enabled;
                return (
                  <li
                    key={l.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 p-3 dark:border-slate-700"
                  >
                    <span className="text-slate-800 dark:text-slate-100">
                      <strong>{l.name}</strong>
                      <span className="block text-xs text-slate-500 dark:text-slate-400">
                        {t.createdOn}: {new Date(l.createdAt).toLocaleDateString()} ·{" "}
                        {revoked ? t.statusRevoked : t.statusActive}
                      </span>
                    </span>
                    {!revoked && (
                      <button
                        type="button"
                        onClick={() => void revoke(l.id)}
                        className="rounded-lg px-3 py-1.5 text-xs font-medium text-red-600 hover:underline dark:text-red-400"
                      >
                        {t.revoke}
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
    </Card>
  );
}
