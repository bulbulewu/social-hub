// Composer library section (Phase C, v0.5.0): hashtag groups +
// saved captions/signatures. Insert appends to the post body; saving
// stores per workspace (Supabase after migration 0025, this browser
// before that — labelled honestly).
import { useEffect, useState } from "react";
import { useAuth } from "../lib/auth";
import { useSettings } from "../lib/settings";
import {
  addHashtagGroup,
  addSavedCaption,
  appendToBody,
  deleteHashtagGroup,
  deleteSavedCaption,
  loadComposerLibrary,
  type ComposerLibrary as Library,
  type SavedCaptionKind,
} from "../lib/composerLibrary";

export function ComposerLibrarySection({
  body,
  onInsert,
}: {
  body: string;
  onInsert: (nextBody: string) => void;
}) {
  const { strings } = useSettings();
  const { user, currentWorkspace } = useAuth();
  const workspaceId = currentWorkspace?.id ?? null;
  const [library, setLibrary] = useState<Library>({
    groups: [],
    captions: [],
    source: "local",
  });
  const [groupName, setGroupName] = useState("");
  const [groupTags, setGroupTags] = useState("");
  const [captionName, setCaptionName] = useState("");
  const [captionBody, setCaptionBody] = useState("");
  const [captionKind, setCaptionKind] = useState<SavedCaptionKind>("caption");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    if (!workspaceId) return;
    let alive = true;
    void loadComposerLibrary(workspaceId).then((lib) => {
      if (alive) setLibrary(lib);
    });
    return () => {
      alive = false;
    };
  }, [workspaceId]);

  if (!workspaceId) return null;
  const t = strings.phaseC;
  const inputCls =
    "w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100";
  const btnCls =
    "rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-800";

  const saveGroup = async () => {
    if (!groupName.trim()) return setNotice(t.libraryNeedName);
    if (!groupTags.trim()) return setNotice(t.libraryNeedText);
    setLibrary(
      await addHashtagGroup(workspaceId, user?.id ?? null, groupName, groupTags, library),
    );
    setGroupName("");
    setGroupTags("");
    setNotice(t.librarySaved);
  };

  const saveCaption = async (text: string) => {
    if (!captionName.trim()) return setNotice(t.libraryNeedName);
    if (!text.trim()) return setNotice(t.libraryNeedText);
    setLibrary(
      await addSavedCaption(
        workspaceId,
        user?.id ?? null,
        captionName,
        text,
        captionKind,
        library,
      ),
    );
    setCaptionName("");
    setCaptionBody("");
    setNotice(t.librarySaved);
  };

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
      <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
        {t.libraryTitle}
      </h2>
      <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">{t.libraryHint}</p>
      {library.source === "local" && (
        <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">
          {t.libraryLocalNote}
        </p>
      )}

      <h3 className="mt-4 text-sm font-medium text-slate-700 dark:text-slate-200">
        {t.hashtagGroups}
      </h3>
      {library.groups.length === 0 ? (
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">{t.libraryEmpty}</p>
      ) : (
        <ul className="mt-2 space-y-2">
          {library.groups.map((g) => (
            <li
              key={g.id}
              className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm dark:border-slate-700"
            >
              <strong className="text-slate-800 dark:text-slate-100">{g.name}</strong>
              <span className="min-w-0 flex-1 truncate text-slate-500 dark:text-slate-400">
                {g.hashtags}
              </span>
              <button
                type="button"
                className={btnCls}
                onClick={() => {
                  onInsert(appendToBody(body, g.hashtags));
                  setNotice(t.libraryInserted);
                }}
              >
                {t.insert}
              </button>
              <button
                type="button"
                className="text-sm font-medium text-red-600 hover:underline dark:text-red-400"
                onClick={() =>
                  void deleteHashtagGroup(workspaceId, g.id, library).then(setLibrary)
                }
              >
                {t.deleteItem}
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="mt-3 grid gap-2 sm:grid-cols-3">
        <input
          aria-label={t.groupName}
          placeholder={t.groupName}
          value={groupName}
          onChange={(e) => setGroupName(e.target.value)}
          className={inputCls}
        />
        <input
          aria-label={t.groupHashtags}
          placeholder={t.groupHashtags}
          value={groupTags}
          onChange={(e) => setGroupTags(e.target.value)}
          className={inputCls}
        />
        <button type="button" className={btnCls} onClick={() => void saveGroup()}>
          {t.saveGroup}
        </button>
      </div>

      <h3 className="mt-5 text-sm font-medium text-slate-700 dark:text-slate-200">
        {t.savedCaptions}
      </h3>
      {library.captions.length === 0 ? (
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">{t.libraryEmpty}</p>
      ) : (
        <ul className="mt-2 space-y-2">
          {library.captions.map((c) => (
            <li
              key={c.id}
              className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm dark:border-slate-700"
            >
              <strong className="text-slate-800 dark:text-slate-100">{c.name}</strong>
              <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                {c.kind === "signature" ? t.captionKindSignature : t.captionKindCaption}
              </span>
              <span className="min-w-0 flex-1 truncate text-slate-500 dark:text-slate-400">
                {c.body}
              </span>
              <button
                type="button"
                className={btnCls}
                onClick={() => {
                  onInsert(appendToBody(body, c.body));
                  setNotice(t.libraryInserted);
                }}
              >
                {t.insert}
              </button>
              <button
                type="button"
                className="text-sm font-medium text-red-600 hover:underline dark:text-red-400"
                onClick={() =>
                  void deleteSavedCaption(workspaceId, c.id, library).then(setLibrary)
                }
              >
                {t.deleteItem}
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        <input
          aria-label={t.captionName}
          placeholder={t.captionName}
          value={captionName}
          onChange={(e) => setCaptionName(e.target.value)}
          className={inputCls}
        />
        <select
          aria-label={t.savedCaptions}
          value={captionKind}
          onChange={(e) => setCaptionKind(e.target.value as SavedCaptionKind)}
          className={inputCls}
        >
          <option value="caption">{t.captionKindCaption}</option>
          <option value="signature">{t.captionKindSignature}</option>
        </select>
      </div>
      <textarea
        aria-label={t.captionBody}
        placeholder={t.captionBody}
        value={captionBody}
        onChange={(e) => setCaptionBody(e.target.value)}
        rows={2}
        className={`${inputCls} mt-2`}
      />
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" className={btnCls} onClick={() => void saveCaption(captionBody)}>
          {t.saveCaption}
        </button>
        <button type="button" className={btnCls} onClick={() => void saveCaption(body)}>
          {t.saveCurrentAsCaption}
        </button>
      </div>
      {notice && (
        <p role="status" className="mt-3 text-sm text-green-700 dark:text-green-300">
          {notice}
        </p>
      )}
    </section>
  );
}
