import { useState } from "react";
import { useAuth } from "../lib/auth";
import { useBranding } from "../lib/branding";
import { useSettings } from "../lib/settings";
import { useUpdates } from "../lib/updates";
import type { PageId } from "../lib/pages";
import { MAX_WORKSPACES, validateWorkspaceName } from "../lib/workspaces";
import type { Strings } from "../i18n";
import {
  formatCountLabel,
  typedConfirmMatches,
} from "../lib/workspaceManage";
import { Modal } from "./ui";

/** Which workspace the manage (rename / delete) modal is open for. */
type ManageTarget = { kind: "rename" | "delete"; id: string; name: string };

export function TopBar({
  onMenu,
  onCreateWorkspace,
  onNavigate,
}: {
  onMenu: () => void;
  onCreateWorkspace: () => void;
  onNavigate?: (page: PageId) => void;
}) {
  const { strings, lang, setLang, theme, toggleTheme } = useSettings();
  const { effective } = useBranding();
  const {
    user,
    workspaces,
    currentWorkspace,
    switchWorkspace,
    signOut,
    mode,
  } = useAuth();
  const { result } = useUpdates();
  const newCount = result?.updateAvailable ? result.releases.length : 0;
  const [bellOpen, setBellOpen] = useState(false);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [manage, setManage] = useState<ManageTarget | null>(null);
  // The server trigger (migration 0021) enforces the limit; the UI
  // disables "+ New workspace" at the limit so a 102nd create can
  // never be started from here. MAX_WORKSPACES is imported, never
  // hardcoded — it is the single source of truth (lib/workspaces.ts).
  const atLimit = workspaces.length >= MAX_WORKSPACES;

  return (
    <header className="flex items-center gap-2 border-b border-slate-200 bg-white px-4 py-3 dark:border-slate-800 dark:bg-slate-900">
      <button
        type="button"
        onClick={onMenu}
        aria-label={strings.topbar.menu}
        className="shrink-0 rounded-lg p-2 text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800 lg:hidden"
      >
        ☰
      </button>

      {/* Brand — shown here on small screens, where the sidebar (which
          also shows the brand) is hidden. Custom name + logo when
          white-label branding is on, else the default Social Hub. */}
      <div className="flex min-w-0 items-center gap-2 lg:hidden">
        {effective.logoDataUrl && (
          <img src={effective.logoDataUrl} alt="" className="h-8 w-8 shrink-0 rounded-lg object-contain" />
        )}
        <span className="truncate text-sm font-bold text-slate-900 dark:text-slate-100">
          {effective.appName}
        </span>
      </div>

      {/* Workspace switcher — min-w-0 on the container, the button and the
          name span so a long workspace name truncates with an ellipsis
          instead of forcing the header (and the whole document) wider
          than a phone viewport. The badge and chevron never shrink. */}
      <div className="relative min-w-0">
        <button
          type="button"
          onClick={() => setSwitcherOpen((v) => !v)}
          aria-haspopup="listbox"
          aria-expanded={switcherOpen}
          className="flex min-w-0 items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-100 dark:hover:bg-slate-800"
        >
          <span aria-hidden="true" className="shrink-0">🏢</span>
          <span className="min-w-0 max-w-40 truncate">
            {currentWorkspace?.name ?? strings.topbar.workspace}
          </span>
          <span className="shrink-0 rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-500 dark:bg-slate-800 dark:text-slate-400">
            {mode === "demo" ? strings.common.demo : strings.common.live}
          </span>
          {/* Workspace count — always visible, on every page. */}
          <span className="shrink-0 text-xs text-slate-400 dark:text-slate-500">
            {workspaces.length} / {MAX_WORKSPACES}
          </span>
          <span aria-hidden="true" className="shrink-0">▾</span>
        </button>
        {switcherOpen && (
          <div
            role="listbox"
            aria-label={strings.topbar.switchWorkspace}
            className="absolute left-0 z-50 mt-2 w-72 max-w-[calc(100vw-2rem)] rounded-xl border border-slate-200 bg-white p-2 shadow-lg dark:border-slate-700 dark:bg-slate-900"
          >
            <p className="px-3 pb-1 pt-1 text-xs text-slate-500 dark:text-slate-400">
              {formatCountLabel(
                strings.workspace.countLabel,
                workspaces.length,
                MAX_WORKSPACES,
              )}
            </p>
            {workspaces.map((w) => (
              <div
                key={w.id}
                className="flex items-center gap-1 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <button
                  type="button"
                  role="option"
                  aria-selected={currentWorkspace?.id === w.id}
                  onClick={() => {
                    switchWorkspace(w.id);
                    setSwitcherOpen(false);
                  }}
                  className="flex min-w-0 flex-1 items-center justify-between rounded-lg px-3 py-2 text-left text-sm"
                >
                  <span className="min-w-0 truncate text-slate-800 dark:text-slate-100">{w.name}</span>
                  {currentWorkspace?.id === w.id && (
                    <span className="shrink-0 pl-2 text-xs text-blue-600">{strings.workspace.current}</span>
                  )}
                </button>
                {/* Manage actions — owner only. Renaming/deleting is an
                    owner operation (RLS workspaces_update_owner /
                    workspaces_delete_owner); other roles see no buttons
                    here, so they can never start a flow the server
                    would refuse. The buttons stop propagation so they
                    never also switch to the workspace. */}
                {w.role === "owner" && (
                  <>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setSwitcherOpen(false);
                        setManage({ kind: "rename", id: w.id, name: w.name });
                      }}
                      aria-label={`${strings.workspace.rename}: ${w.name}`}
                      title={strings.workspace.rename}
                      className="shrink-0 rounded-lg px-2 py-1 text-sm text-slate-500 hover:bg-slate-200 dark:text-slate-400 dark:hover:bg-slate-700"
                    >
                      ✏️
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setSwitcherOpen(false);
                        setManage({ kind: "delete", id: w.id, name: w.name });
                      }}
                      aria-label={`${strings.workspace.manageDelete}: ${w.name}`}
                      title={strings.workspace.manageDelete}
                      className="shrink-0 rounded-lg px-2 py-1 text-sm text-slate-500 hover:bg-slate-200 dark:text-slate-400 dark:hover:bg-slate-700"
                    >
                      🗑️
                    </button>
                  </>
                )}
              </div>
            ))}
            <button
              type="button"
              disabled={atLimit}
              title={
                atLimit
                  ? formatCountLabel(
                      strings.workspace.limitReached,
                      workspaces.length,
                      MAX_WORKSPACES,
                    )
                  : undefined
              }
              onClick={() => {
                setSwitcherOpen(false);
                onCreateWorkspace();
              }}
              className="mt-1 w-full rounded-lg bg-blue-600 px-3 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              + {strings.topbar.createWorkspace}
            </button>
            {atLimit && (
              <p role="status" className="mt-2 px-3 text-xs text-amber-700 dark:text-amber-300">
                {formatCountLabel(
                  strings.workspace.limitReached,
                  workspaces.length,
                  MAX_WORKSPACES,
                )}
              </p>
            )}
          </div>
        )}
      </div>

      <div className="flex-1" />

      {/* Language toggle — hidden on phones (below sm): the header has
          no room for it at 360px and it was being squeezed to ~2px wide
          (invisible, with its buttons spilling past the viewport edge).
          The Settings page's "চেহারা ও ভাষা" card carries the same
          control, one tap away. shrink-0 so it can never be crushed
          at sm and up. */}
      <div className="hidden shrink-0 overflow-hidden rounded-lg border border-slate-200 dark:border-slate-700 sm:flex" role="group" aria-label={strings.language.label}>
        {(["bn", "en"] as const).map((l) => (
          <button
            key={l}
            type="button"
            onClick={() => setLang(l)}
            aria-pressed={lang === l}
            className={`px-2.5 py-1.5 text-xs font-medium ${
              lang === l
                ? "bg-blue-600 text-white"
                : "bg-white text-slate-600 hover:bg-slate-50 dark:bg-slate-900 dark:text-slate-300"
            }`}
          >
            {l === "bn" ? strings.language.bangla : strings.language.english}
          </button>
        ))}
      </div>

      {/* Theme toggle */}
      <button
        type="button"
        onClick={toggleTheme}
        aria-label={strings.theme.toggle}
        title={theme === "dark" ? strings.theme.light : strings.theme.dark}
        className="shrink-0 rounded-lg p-2 text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
      >
        {theme === "dark" ? "☀️" : "🌙"}
      </button>

      {/* Bell — update badge (Phase 4.1): count = new releases since current. */}
      <div className="relative">
        <button
          type="button"
          onClick={() => setBellOpen((v) => !v)}
          aria-label={strings.topbar.notifications}
          aria-expanded={bellOpen}
          className="relative shrink-0 rounded-lg p-2 text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
        >
          🔔
          {newCount > 0 && (
            <span className="absolute -right-0.5 -top-0.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-red-600 px-1 text-[11px] font-bold text-white">
              {newCount}
            </span>
          )}
        </button>
        {bellOpen && (
          <div className="absolute right-0 z-50 mt-2 w-72 max-w-[calc(100vw-2rem)] rounded-xl border border-slate-200 bg-white p-4 shadow-lg dark:border-slate-700 dark:bg-slate-900">
            {result?.updateAvailable ? (
              <>
                <p className="text-sm font-medium text-slate-800 dark:text-slate-100">
                  {result.releases.length} {strings.updates.newUpdates} — {strings.updates.updateAvailable}
                </p>
                <ul className="mt-2 space-y-1 text-sm text-slate-600 dark:text-slate-300">
                  {result.releases.slice(0, 3).map((r) => (
                    <li key={r.version}>
                      {r.version} — {r.type === "platform-change" ? strings.updates.typePlatformChange : strings.updates.typeApp}
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <p className="text-sm text-slate-500 dark:text-slate-400">
                {strings.topbar.noNotifications}
              </p>
            )}
            <button
              type="button"
              onClick={() => {
                setBellOpen(false);
                onNavigate?.("updates");
              }}
              className="mt-3 w-full rounded-lg bg-blue-600 px-3 py-2 text-sm font-medium text-white hover:bg-blue-700"
            >
              {strings.updates.openUpdates}
            </button>
          </div>
        )}
      </div>

      {/* User */}
      {user && (
        <div className="hidden items-center gap-2 sm:flex">
          <span className="flex h-8 w-8 items-center justify-center rounded-full bg-blue-600 text-sm font-bold text-white" aria-hidden="true">
            {(user.displayName || user.email || "?").slice(0, 1).toUpperCase()}
          </span>
          <span className="max-w-32 truncate text-sm text-slate-700 dark:text-slate-200">
            {user.displayName || user.email}
          </span>
          <button
            type="button"
            onClick={() => void signOut()}
            className="rounded-lg px-2 py-1 text-xs text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            {strings.topbar.signOut}
          </button>
        </div>
      )}

      {manage?.kind === "rename" && (
        <RenameWorkspaceModal
          workspaceId={manage.id}
          currentName={manage.name}
          onClose={() => setManage(null)}
        />
      )}
      {manage?.kind === "delete" && (
        <DeleteWorkspaceModal
          workspaceId={manage.id}
          name={manage.name}
          onClose={() => setManage(null)}
        />
      )}
    </header>
  );
}

/** Map a create/rename/delete error code to the message the UI shows. */
function workspaceErrorMessage(strings: Strings, code: string): string {
  if (code === "duplicate-name") return strings.workspace.duplicateName;
  if (code === "limit-reached")
    return formatCountLabel(
      strings.workspace.limitReached,
      MAX_WORKSPACES,
      MAX_WORKSPACES,
    );
  if (code === "last-workspace") return strings.workspace.lastWorkspace;
  if (code === "empty") return strings.workspace.errorEmpty;
  if (code === "too-long") return strings.workspace.errorTooLong;
  return strings.workspace.createFailed;
}

export function CreateWorkspaceModal({ onClose }: { onClose: () => void }) {
  const { strings } = useSettings();
  const { createWorkspace, workspaces } = useAuth();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Belt-and-braces with the disabled "+ New workspace" button: the
  // modal can never create a 102nd workspace either.
  const atLimit = workspaces.length >= MAX_WORKSPACES;
  return (
    <Modal title={strings.workspace.createTitle} onClose={onClose}>
      {done ? (
        <p className="text-sm text-green-700 dark:text-green-300">{strings.workspace.created}</p>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (busy || atLimit) return;
            // Client-side validation first (lib/workspaces.ts) so an
            // empty or >100-char name never reaches the server.
            const validated = validateWorkspaceName(name);
            if (!validated.ok) {
              setError(validated.error);
              return;
            }
            setBusy(true);
            setError(null);
            // try/finally (not a bare `.then()`): if the call ever
            // rejects, the button must re-enable and show the error —
            // the 2026-12-05 rename/delete hang was exactly a
            // rejection that skipped setBusy(false) forever.
            void (async () => {
              try {
                const err = await createWorkspace(
                  validated.name,
                  description.trim() || undefined,
                );
                if (err) {
                  // Live write failed — say so and stay open. Never show
                  // "created" for a workspace that was not saved.
                  setError(err);
                  return;
                }
                setDone(true);
                window.setTimeout(onClose, 900);
              } catch {
                setError("workspace-insert-failed");
              } finally {
                setBusy(false);
              }
            })();
          }}
        >
          <p className="mb-3 text-sm text-slate-500 dark:text-slate-400">
            {strings.workspace.createSubtitle}
          </p>
          {atLimit && (
            <p role="alert" className="mb-3 text-sm font-medium text-amber-700 dark:text-amber-300">
              {formatCountLabel(
                strings.workspace.limitReached,
                workspaces.length,
                MAX_WORKSPACES,
              )}
            </p>
          )}
          {error && (
            <p role="alert" className="mb-3 text-sm font-medium text-red-700 dark:text-red-300">
              {workspaceErrorMessage(strings, error)}
            </p>
          )}
          <label htmlFor="ws-name" className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-200">
            {strings.workspace.name}
          </label>
          <input
            id="ws-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={strings.workspace.namePlaceholder}
            autoFocus
            maxLength={101}
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
          />
          <label htmlFor="ws-description" className="mb-1 mt-3 block text-sm font-medium text-slate-700 dark:text-slate-200">
            {strings.workspace.description}
          </label>
          <textarea
            id="ws-description"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder={strings.workspace.descriptionPlaceholder}
            rows={2}
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
          />
          <div className="mt-4 flex justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg px-3 py-2 text-sm text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              {strings.common.cancel}
            </button>
            <button
              type="submit"
              disabled={busy || atLimit}
              className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {strings.workspace.create}
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}

export function RenameWorkspaceModal({
  workspaceId,
  currentName,
  onClose,
}: {
  workspaceId: string;
  currentName: string;
  onClose: () => void;
}) {
  const { strings } = useSettings();
  const { renameWorkspace } = useAuth();
  const [name, setName] = useState(currentName);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <Modal title={strings.workspace.renameTitle} onClose={onClose}>
      {done ? (
        <p className="text-sm text-green-700 dark:text-green-300">{strings.workspace.renamed}</p>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (busy) return;
            // Same validation + duplicate handling as create.
            const validated = validateWorkspaceName(name);
            if (!validated.ok) {
              setError(validated.error);
              return;
            }
            setBusy(true);
            setError(null);
            // try/finally (not a bare `.then()`): a rejection must
            // re-enable the button and show the error — the 2026-12-05
            // live hang was a rejected rename promise that skipped
            // setBusy(false) forever.
            void (async () => {
              try {
                const err = await renameWorkspace(workspaceId, validated.name);
                if (err) {
                  setError(err);
                  return;
                }
                setDone(true);
                window.setTimeout(onClose, 900);
              } catch {
                setError("rename-failed");
              } finally {
                setBusy(false);
              }
            })();
          }}
        >
          {error && (
            <p role="alert" className="mb-3 text-sm font-medium text-red-700 dark:text-red-300">
              {error === "duplicate-name"
                ? strings.workspace.duplicateName
                : error === "empty"
                  ? strings.workspace.errorEmpty
                  : error === "too-long"
                    ? strings.workspace.errorTooLong
                    : strings.workspace.renameFailed}
            </p>
          )}
          <label htmlFor="ws-rename" className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-200">
            {strings.workspace.name}
          </label>
          <input
            id="ws-rename"
            value={name}
            onChange={(e) => setName(e.target.value)}
            autoFocus
            maxLength={101}
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
          />
          <div className="mt-4 flex justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg px-3 py-2 text-sm text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              {strings.common.cancel}
            </button>
            <button
              type="submit"
              disabled={busy || !name.trim()}
              className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {strings.workspace.rename}
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}

export function DeleteWorkspaceModal({
  workspaceId,
  name,
  onClose,
}: {
  workspaceId: string;
  name: string;
  onClose: () => void;
}) {
  const { strings } = useSettings();
  const { deleteWorkspace } = useAuth();
  const [typed, setTyped] = useState("");
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // The confirm button stays disabled until the exact name is typed —
  // a mismatch blocks the delete before any server call is made.
  const confirmed = typedConfirmMatches(typed, name);
  return (
    <Modal title={strings.workspace.deleteTitle} onClose={onClose}>
      {done ? (
        <p className="text-sm text-green-700 dark:text-green-300">{strings.workspace.deleted}</p>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (busy || !confirmed) return;
            setBusy(true);
            setError(null);
            // try/finally (not a bare `.then()`): a rejection must
            // re-enable the button and show the error — the 2026-12-05
            // live hang was a rejected delete promise that skipped
            // setBusy(false) forever.
            void (async () => {
              try {
                const err = await deleteWorkspace(workspaceId);
                if (err) {
                  setError(err);
                  return;
                }
                setDone(true);
                window.setTimeout(onClose, 900);
              } catch {
                setError("delete-failed");
              } finally {
                setBusy(false);
              }
            })();
          }}
        >
          <p className="mb-3 text-sm text-slate-500 dark:text-slate-400">
            {strings.workspace.deleteWarning}
          </p>
          {error && (
            <p role="alert" className="mb-3 text-sm font-medium text-red-700 dark:text-red-300">
              {error === "last-workspace"
                ? strings.workspace.lastWorkspace
                : strings.workspace.deleteFailed}
            </p>
          )}
          <label htmlFor="ws-delete-confirm" className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-200">
            {strings.workspace.deleteTypeLabel}
          </label>
          <p className="mb-1 text-sm font-semibold text-slate-800 dark:text-slate-100">{name}</p>
          <input
            id="ws-delete-confirm"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            placeholder={strings.workspace.deleteTypePlaceholder}
            autoFocus
            autoComplete="off"
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
          />
          <div className="mt-4 flex justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg px-3 py-2 text-sm text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              {strings.common.cancel}
            </button>
            <button
              type="submit"
              disabled={busy || !confirmed}
              className="rounded-lg bg-red-600 px-4 py-2 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-50"
            >
              {strings.workspace.deleteConfirm}
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}
