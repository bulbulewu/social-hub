// Workspace backup export/import section (Phase C) — Settings.
import { useRef, useState } from "react";
import { useAuth } from "../lib/auth";
import { useSettings } from "../lib/settings";
import { usePosts } from "../lib/posts";
import { DEMO_PLATFORMS, type DemoPlatform } from "../lib/demo";
import {
  importComposerLibrary,
  loadComposerLibrary,
} from "../lib/composerLibrary";
import { buildBackup, parseBackup } from "../lib/workspaceBackup";
import { Card } from "./ui";

export function WorkspaceBackupSection() {
  const { strings, lang, setLang } = useSettings();
  const { user, currentWorkspace } = useAuth();
  const {
    posts,
    timezone,
    setTimezone,
    approvalRequired,
    setApprovalRequired,
    createPost,
  } = usePosts();
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const t = strings.phaseC;
  const workspaceId = currentWorkspace?.id ?? null;

  const exportBackup = async () => {
    if (!workspaceId || !currentWorkspace) return;
    setBusy(true);
    try {
      const library = await loadComposerLibrary(workspaceId);
      const backup = buildBackup({
        workspaceName: currentWorkspace.name,
        posts,
        groups: library.groups,
        captions: library.captions,
        timezone,
        approvalRequired,
        language: lang,
      });
      const blob = new Blob([JSON.stringify(backup, null, 2)], {
        type: "application/json",
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `social-hub-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      setNotice(
        t.backupExported
          .replace("{posts}", String(backup.posts.length))
          .replace("{groups}", String(backup.hashtagGroups.length))
          .replace("{captions}", String(backup.savedCaptions.length)) +
          (backup.mediaOmitted > 0
            ? ` ${t.backupMediaOmitted.replace("{count}", String(backup.mediaOmitted))}`
            : ""),
      );
    } finally {
      setBusy(false);
    }
  };

  const importBackup = async (file: File) => {
    if (!workspaceId) return;
    setBusy(true);
    try {
      const result = parseBackup(await file.text());
      if (!result.ok) {
        setNotice(
          result.error === "secret_keys"
            ? t.backupErrorSecret
            : t.backupErrorInvalid,
        );
        return;
      }
      const { backup } = result;
      // Posts land as drafts only — import never schedules/publishes.
      let importedPosts = 0;
      for (const post of backup.posts) {
        if (!post.body.trim()) continue;
        const platforms = post.platforms.filter((p): p is DemoPlatform =>
          (DEMO_PLATFORMS as readonly string[]).includes(p),
        );
        const created = await createPost(
          {
            body: post.body,
            platforms: platforms.length > 0 ? platforms : ["facebook"],
            media: post.media
              .filter((m) => m.url)
              .map((m, i) => ({
                id: `backup_media_${i}_${m.name}`,
                name: m.name,
                kind: m.kind === "video" ? ("video" as const) : ("image" as const),
                size: m.size,
                url: m.url,
              })),
            scheduledAt: null,
            firstComment: post.firstComment,
            campaign: post.campaign,
          },
          false,
        );
        if (created) importedPosts += 1;
      }
      const library = await loadComposerLibrary(workspaceId);
      await importComposerLibrary(
        workspaceId,
        user?.id ?? null,
        {
          groups: backup.hashtagGroups.map((g, i) => ({
            id: `imported_group_${i}`,
            ...g,
          })),
          captions: backup.savedCaptions.map((c, i) => ({
            id: `imported_caption_${i}`,
            name: c.name,
            body: c.body,
            kind: c.kind === "signature" ? ("signature" as const) : ("caption" as const),
          })),
        },
        library,
      );
      setTimezone(backup.settings.timezone);
      setApprovalRequired(backup.settings.approvalRequired);
      if (backup.settings.language === "bn" || backup.settings.language === "en") {
        setLang(backup.settings.language);
      }
      setNotice(
        t.backupImported
          .replace("{posts}", String(importedPosts))
          .replace("{groups}", String(backup.hashtagGroups.length))
          .replace("{captions}", String(backup.savedCaptions.length)),
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card title={t.backupTitle}>
      <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">{t.backupHint}</p>
      <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
        {t.backupImportHint}
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          disabled={busy || !workspaceId}
          onClick={() => void exportBackup()}
          className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
        >
          {t.backupExport}
        </button>
        <input
          ref={fileRef}
          type="file"
          accept="application/json,.json"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void importBackup(file);
          }}
        />
        <button
          type="button"
          disabled={busy || !workspaceId}
          onClick={() => fileRef.current?.click()}
          className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-800"
        >
          {t.backupImport}
        </button>
      </div>
      {notice && (
        <p role="status" className="mt-3 text-sm text-green-700 dark:text-green-300">
          {notice}
        </p>
      )}
    </Card>
  );
}
