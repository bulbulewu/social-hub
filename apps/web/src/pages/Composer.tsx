// Composer — Phase 2, Prompt 2.2.
// Rich text box, per-platform preview cards with character limits,
// media upload (Supabase Storage live / labelled demo storage in demo
// mode), platform checkboxes, Save draft / Schedule with timezone picker
// (default Asia/Dhaka), and the approval step (editors submit, approvers
// approve — default ON, nothing publishes without approval).
import { useEffect, useMemo, useRef, useState } from "react";
import { useAuth } from "../lib/auth";
import { useSettings } from "../lib/settings";
import { usePosts } from "../lib/posts";
import { takeStudioExport, studioExportToMedia } from "../lib/studio";
import { appMode, supabase } from "../lib/supabase";
import { DEMO_PLATFORMS, DEMO_PLATFORM_LABELS, newId, type DemoPlatform, type Post, type PostMediaItem, type PostStatus } from "../lib/demo";
import { COMMON_TIMEZONES, formatInZone, timezoneLabel, utcToZonedParts, zonedWallToUtc } from "../lib/timezone";
import { EVERGREEN_INTERVAL_OPTIONS, nextRecycleAtForPost } from "../lib/evergreen";
import { DEFAULT_CAPABILITIES, PLATFORM_LIMITS, supportsFirstComment, type YouTubePrivacy } from "@social-hub/providers";
import { buildScheduleConfirmSummary, resolveScheduleAction } from "../lib/scheduleConfirm";
import { metaEffectiveLive, useMetaStatus, type MetaPlatform } from "../lib/metaStatus";
import { publishedUrlForTarget } from "../lib/publishedUrl";
import { CANCELLED_LABEL, statusAfterMove } from "../lib/calendarPosts";
import { EmptyState, Modal } from "../components/ui";
import { BulkBar } from "../components/BulkBar";
import { PausedBanner } from "../components/PausedBanner";
import { AiStudioSection } from "../components/AiStudio";
import { BanglaCaptionHelper } from "../components/BanglaCaptionHelper";
import { ComposerLibrarySection } from "../components/ComposerLibrary";
import { FailedPostsAlert } from "../components/FailedPostsAlert";
import {
  clearComposerAutosave,
  loadComposerAutosave,
  saveComposerAutosave,
} from "../lib/composerAutosave";
import {
  buildUtmUrl,
  campaignTags,
  findIdenticalDuplicates,
  rateLimitWarnings,
} from "@social-hub/core";
import { PlannerSection } from "../components/Planner";
import type { PageId } from "../lib/pages";

const DEMO_MEDIA_BUDGET_BYTES = 2 * 1024 * 1024;

const STATUS_STYLES: Record<PostStatus, string> = {
  draft: "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300",
  pending_approval: "bg-amber-100 text-amber-800 dark:bg-amber-900 dark:text-amber-200",
  scheduled: "bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-200",
  published: "bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200",
  failed: "bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200",
};

/** Tiny markdown render for the preview: **bold**, *italic*, • lists. */
function renderPreview(text: string): React.ReactNode {
  return text.split("\n").map((line, i) => {
    const parts = line.split(/(\*\*[^*]+\*\*|\*[^*]+\*)/g).map((seg, j) => {
      if (seg.startsWith("**") && seg.endsWith("**")) {
        return <strong key={j}>{seg.slice(2, -2)}</strong>;
      }
      if (seg.startsWith("*") && seg.endsWith("*") && seg.length > 2) {
        return <em key={j}>{seg.slice(1, -1)}</em>;
      }
      return seg;
    });
    return (
      <p key={i} className="min-h-4">
        {parts}
      </p>
    );
  });
}

function wrapSelection(
  textarea: HTMLTextAreaElement | null,
  setBody: (v: string) => void,
  before: string,
  after: string,
  placeholder: string,
): void {
  if (!textarea) return;
  const { selectionStart: start, selectionEnd: end, value } = textarea;
  const selected = value.slice(start, end) || placeholder;
  const next = value.slice(0, start) + before + selected + after + value.slice(end);
  setBody(next);
  requestAnimationFrame(() => {
    textarea.focus();
    textarea.setSelectionRange(start + before.length, start + before.length + selected.length);
  });
}

export function ComposerPage({ onNavigate }: { onNavigate?: (p: PageId) => void }) {
  const { strings, lang } = useSettings();
  const { mode, currentWorkspace } = useAuth();
  // Meta (Facebook + Instagram) live state for the per-platform
  // Live/Demo note below. In demo mode the status stays null, so Meta
  // platforms always show Demo here until the Worker secrets exist.
  const { status: metaStatus } = useMetaStatus(currentWorkspace?.id ?? null);
  const {
    posts,
    approvalRequired,
    setApprovalRequired,
    timezone,
    setTimezone,
    editingPostId,
    setEditingPostId,
    canApprove,
    canEdit,
    createPost,
    updatePost,
    deletePost,
    submitForApproval,
    approvePost,
    rejectPost,
  } = usePosts();

  const [body, setBody] = useState("");
  const [selected, setSelected] = useState<DemoPlatform[]>(["facebook"]);
  const [media, setMedia] = useState<PostMediaItem[]>([]);
  // YouTube privacy for this post — Private by default, so a test or
  // first upload never goes public by accident. Shown only when
  // YouTube is selected; stored on the post (posts.youtube_privacy)
  // and honoured by the scheduler Worker.
  const [youtubePrivacy, setYoutubePrivacy] = useState<YouTubePrivacy>("private");
  // Phase 11 evergreen: re-post every N days after publishing.
  const [isEvergreen, setIsEvergreen] = useState(false);
  // Phase C: first comment posted right after publish (supported
  // platforms only — see supportsFirstComment).
  const [firstComment, setFirstComment] = useState("");
  // Phase C: UTM builder + campaign tag (posts.campaign).
  const [utmLink, setUtmLink] = useState("");
  const [utmSource, setUtmSource] = useState("");
  const [utmMedium, setUtmMedium] = useState("social");
  const [campaign, setCampaign] = useState("");
  const [campaignFilter, setCampaignFilter] = useState("");
  const [autosaveRestored, setAutosaveRestored] = useState(false);
  const autosaveReadyRef = useRef(false);
  const [recycleIntervalDays, setRecycleIntervalDays] = useState(30);
  const [date, setDate] = useState("");
  const [time, setTime] = useState("");
  const [notice, setNotice] = useState("");
  // B5: final confirmation step — Schedule/Submit only opens the dialog;
  // nothing is created or updated until Confirm is clicked.
  const [confirmOpen, setConfirmOpen] = useState(false);
  // Phase 3 safety confirmations inside the schedule dialog.
  const [duplicateOverride, setDuplicateOverride] = useState(false);
  const [rateConfirmed, setRateConfirmed] = useState(false);
  // Phase 11 bulk operations: selected post ids for the BulkBar.
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const selectedPosts = useMemo(
    () => posts.filter((p) => selectedIds.includes(p.id)),
    [posts, selectedIds],
  );
  const toggleSelect = (id: string) =>
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const editingPost = useMemo(
    () => posts.find((p) => p.id === editingPostId) ?? null,
    [posts, editingPostId],
  );

  // Phase C autosave: restore unfinished text for this workspace
  // once, then keep saving (debounced) while typing. Editing an
  // existing post never autosaves over the draft recovery copy.
  useEffect(() => {
    autosaveReadyRef.current = false;
    const wsId = currentWorkspace?.id;
    if (!wsId) return;
    const saved = loadComposerAutosave(wsId);
    if (saved && !editingPostId) {
      setBody(saved.body);
      setSelected(saved.selected.length > 0 ? saved.selected : ["facebook"]);
      setFirstComment(saved.firstComment);
      setCampaign(saved.campaign);
      setDate(saved.date);
      setTime(saved.time);
      setAutosaveRestored(true);
    }
    const timer = setTimeout(() => {
      autosaveReadyRef.current = true;
    }, 600);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentWorkspace?.id]);

  useEffect(() => {
    const wsId = currentWorkspace?.id;
    if (!wsId || !autosaveReadyRef.current || editingPostId) return;
    const timer = setTimeout(() => {
      saveComposerAutosave(wsId, {
        body,
        selected,
        firstComment,
        campaign,
        date,
        time,
      });
    }, 800);
    return () => clearTimeout(timer);
  }, [body, selected, firstComment, campaign, date, time, currentWorkspace?.id, editingPostId]);

  // Pick up an export from the Creative Studio (Phase 6): an image the
  // user designed and attached. Taken once, then cleared — it can
  // never attach twice.
  useEffect(() => {
    const pending = takeStudioExport();
    if (!pending) return;
    if (totalMediaBytes + pending.size > DEMO_MEDIA_BUDGET_BYTES) {
      setNotice(strings.composer.studioTooBig);
      return;
    }
    setMedia((prev) => [...prev, studioExportToMedia(pending)]);
    setNotice(pending.kind === "video" ? strings.composer.studioVideoAttached : strings.composer.studioAttached);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Load a post into the form when the Calendar asks to edit it.
  useEffect(() => {
    if (!editingPost) return;
    setBody(editingPost.body);
    setSelected(editingPost.targets.map((t) => t.platform));
    setMedia(editingPost.media);
    setYoutubePrivacy(editingPost.youtubePrivacy ?? "private");
    setIsEvergreen(editingPost.isEvergreen ?? false);
    setFirstComment(editingPost.firstComment ?? "");
    setCampaign(editingPost.campaign ?? "");
    setRecycleIntervalDays(editingPost.recycleIntervalDays ?? 30);
    if (editingPost.scheduledAt) {
      const parts = utcToZonedParts(editingPost.scheduledAt, timezone);
      setDate(parts.date);
      setTime(parts.time);
    } else {
      setDate("");
      setTime("");
    }
    setNotice("");
  }, [editingPost, timezone]);

  const cancelEdit = () => {
    setEditingPostId(null);
    setBody("");
    setSelected(["facebook"]);
    setMedia([]);
    setYoutubePrivacy("private");
    setIsEvergreen(false);
    setFirstComment("");
    setCampaign("");
    setCampaign("");
    setRecycleIntervalDays(30);
    setDate("");
    setTime("");
    setNotice("");
  };

  const togglePlatform = (p: DemoPlatform) =>
    setSelected((prev) => (prev.includes(p) ? prev.filter((x) => x !== p) : [...prev, p]));

  const scheduledAt = useMemo(() => {
    if (!date || !time) return null;
    try {
      return zonedWallToUtc(date, time, timezone);
    } catch {
      return null;
    }
  }, [date, time, timezone]);

  const utmPreview = useMemo(
    () =>
      utmLink.trim()
        ? buildUtmUrl(utmLink, {
            source: utmSource,
            medium: utmMedium,
            campaign,
          })
        : null,
    [utmLink, utmSource, utmMedium, campaign],
  );
  const allCampaigns = useMemo(() => campaignTags(posts), [posts]);
  const visiblePosts = useMemo(
    () =>
      campaignFilter
        ? posts.filter((post) => (post.campaign ?? "") === campaignFilter)
        : posts,
    [posts, campaignFilter],
  );

  // B5: what the confirmation dialog shows — post text (truncated),
  // platforms, and the scheduled time in the chosen timezone (or the
  // no-schedule text when no date/time is set — then it saves as draft).
  // Phase 3: identical-post (24h) + rate (>5/day/platform) checks
  // for the post being scheduled, in this workspace only.
  const safetyChecks = useMemo(() => {
    const workspaceId = currentWorkspace?.id;
    if (!workspaceId || !scheduledAt || !body.trim()) {
      return { duplicates: [], rateWarnings: [] };
    }
    const duplicates = selected.flatMap((platform) =>
      findIdenticalDuplicates(
        {
          body: body.trim(),
          platform,
          at: scheduledAt,
          excludePostId: editingPost?.id,
        },
        posts,
        workspaceId,
      ),
    );
    const rateWarnings = rateLimitWarnings(
      selected.map((platform) => ({
        platform,
        at: scheduledAt,
        excludePostId: editingPost?.id,
      })),
      posts,
      workspaceId,
      timezone,
    );
    return { duplicates, rateWarnings };
  }, [currentWorkspace, scheduledAt, body, selected, posts, editingPost, timezone]);

  const confirmSummary = useMemo(
    () =>
      buildScheduleConfirmSummary({
        body,
        platformLabels: selected.map((p) => DEMO_PLATFORM_LABELS[p]),
        scheduledText: scheduledAt
          ? `${formatInZone(scheduledAt, timezone, lang)} (${timezone})`
          : null,
        noScheduleText: strings.composer.noScheduleTime,
      }),
    [body, selected, scheduledAt, timezone, lang, strings],
  );

  const totalMediaBytes = media.reduce((sum, m) => sum + m.size, 0);

  const onFiles = async (files: FileList | null) => {
    if (!files) return;
    const next: PostMediaItem[] = [];
    for (const file of Array.from(files)) {
      const kind = file.type.startsWith("video/") ? "video" : "image";
      if (appMode === "live" && supabase) {
        // Live mode: Supabase Storage bucket "media" (public).
        const path = `${newId("media")}_${file.name.replace(/[^\w.\-]/g, "_")}`;
        const { error } = await supabase.storage.from("media").upload(path, file);
        if (error) {
          setNotice(error.message);
          continue;
        }
        // Store the public URL with the item: the scheduler Worker
        // fetches the video bytes from this URL — `storagePath` alone
        // is not fetchable (bug 2026-12-01).
        const { data } = supabase.storage.from("media").getPublicUrl(path);
        next.push({ id: newId("media"), name: file.name, kind, size: file.size, storagePath: path, url: data.publicUrl });
      } else {
        // Demo mode: keep the file in this browser only (data URL).
        if (totalMediaBytes + file.size > DEMO_MEDIA_BUDGET_BYTES) {
          setNotice(strings.composer.mediaTooBig);
          continue;
        }
        const dataUrl = await new Promise<string>((resolve) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result ?? ""));
          reader.readAsDataURL(file);
        });
        next.push({ id: newId("media"), name: file.name, kind, size: file.size, dataUrl });
      }
    }
    if (next.length > 0) setMedia((prev) => [...prev, ...next]);
  };

  const valid = (): string | null => {
    if (!body.trim()) return strings.composer.draftEmpty;
    if (selected.length === 0) return strings.composer.needsPlatform;
    return null;
  };

  const saveDraft = async () => {
    const err = valid();
    if (err) return setNotice(err);
    if (editingPost) {
      await updatePost(editingPost.id, { body: body.trim(), media, youtubePrivacy, isEvergreen, recycleIntervalDays, firstComment: firstComment.trim() || null, campaign: campaign.trim() || null }, selected);
      setNotice(strings.composer.postUpdated);
      cancelEdit();
      return;
    }
    await createPost({ body: body.trim(), platforms: selected, media, scheduledAt: null, youtubePrivacy, isEvergreen, recycleIntervalDays, firstComment: firstComment.trim() || null, campaign: campaign.trim() || null }, false);
    setBody("");
    setMedia([]);
    setYoutubePrivacy("private");
    setIsEvergreen(false);
    setFirstComment("");
    setCampaign("");
    setCampaign("");
    setRecycleIntervalDays(30);
    setNotice(strings.composer.draftSaved);
  };

  // B5: Schedule/Submit only OPENS the confirmation dialog — it creates
  // nothing. Only Confirm (confirmSchedule) runs the save logic.
  const requestSchedule = () => {
    const err = valid();
    if (err) return setNotice(err);
    setDuplicateOverride(false);
    setRateConfirmed(false);
    setConfirmOpen(true);
  };

  const confirmSchedule = async () => {
    const err = valid();
    if (err) return setNotice(err);
    // Duplicate guard blocks until explicitly overridden; the
    // rate guard warns and needs its confirmation ticked.
    if (safetyChecks.duplicates.length > 0 && !duplicateOverride) {
      return setNotice(strings.phase3.safetyBlockedDuplicate);
    }
    if (safetyChecks.rateWarnings.length > 0 && !rateConfirmed) {
      return setNotice(strings.phase3.safetyRateTitle);
    }
    setConfirmOpen(false);
    // Cancel never reaches here; Confirm creates exactly one post, or
    // updates the post being edited — never a duplicate.
    const action = resolveScheduleAction(editingPost?.id ?? null, true);
    if (action === "update" && editingPost) {
      // Re-scheduling a draft / failed / cancelled post must move it
      // out of draft (and clear the cancelled label), or the
      // scheduler would never publish it. Published history keeps
      // its status.
      const nextStatus =
        editingPost.status === "published"
          ? editingPost.status
          : scheduledAt
            ? statusAfterMove(editingPost, { approvalRequired, canApprove })
            : "draft";
      await updatePost(
        editingPost.id,
        {
          body: body.trim(),
          media,
          scheduledAt,
          status: nextStatus,
          duplicateOverride,
          // Re-scheduling into `scheduled` by an approver (or with
          // approval off) refreshes the approval stamp; an editor
          // edit of a pending post clears it.
          ...(nextStatus === "scheduled" && (canApprove || !approvalRequired)
            ? { approvedAt: new Date().toISOString() }
            : nextStatus === "pending_approval"
              ? { approvedBy: null, approvedAt: null }
              : {}),
          labels: (editingPost.labels ?? []).filter((l) => l !== CANCELLED_LABEL),
          youtubePrivacy,
          isEvergreen,
          recycleIntervalDays,
          firstComment: firstComment.trim() || null,
          campaign: campaign.trim() || null,
        },
        selected,
      );
      setNotice(strings.composer.postUpdated);
      cancelEdit();
      return;
    }
    const needsApproval = approvalRequired && !canApprove;
    await createPost(
      {
        body: body.trim(),
        platforms: selected,
        media,
        scheduledAt,
        youtubePrivacy,
        isEvergreen,
        recycleIntervalDays,
        firstComment: firstComment.trim() || null,
        campaign: campaign.trim() || null,
        duplicateOverride,
        rateOverride: rateConfirmed && safetyChecks.rateWarnings.length > 0,
      },
      true,
    );
    setBody("");
    setMedia([]);
    setYoutubePrivacy("private");
    setIsEvergreen(false);
    setFirstComment("");
    setCampaign("");
    setCampaign("");
    setRecycleIntervalDays(30);
    setDate("");
    setTime("");
    if (currentWorkspace?.id) clearComposerAutosave(currentWorkspace.id);
    setAutosaveRestored(false);
    setNotice(
      needsApproval
        ? strings.composer.submitted
        : scheduledAt
          ? strings.composer.scheduledSaved
          : strings.composer.draftSaved,
    );
  };

  const scheduleLabel =
    approvalRequired && !canApprove ? strings.composer.submitForApproval : strings.composer.schedule;

  return (
    <div className="space-y-6">
      <PausedBanner onNavigate={onNavigate} />
      <FailedPostsAlert onNavigate={onNavigate} />
      <div>
        <h1 className="text-2xl font-bold text-slate-900 dark:text-slate-100">{strings.composer.title}</h1>
        <p className="text-sm text-slate-500 dark:text-slate-400">{strings.composer.subtitle}</p>
        <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">
          {approvalRequired ? strings.composer.approvalOn : strings.composer.approvalOff}
        </p>
      </div>

      {editingPost && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-blue-300 bg-blue-50 px-4 py-2 text-sm text-blue-900 dark:border-blue-800 dark:bg-blue-950 dark:text-blue-100">
          <span>
            {strings.composer.editingPost}: “{editingPost.body.slice(0, 60)}”
          </span>
          <button type="button" onClick={cancelEdit} className="font-medium underline">
            {strings.composer.cancelEdit}
          </button>
        </div>
      )}

      {autosaveRestored && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-300 bg-amber-50 px-4 py-2 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100">
          <span>{strings.phaseC.autosaveRestored}</span>
          <button
            type="button"
            className="font-medium underline"
            onClick={() => {
              if (currentWorkspace?.id) clearComposerAutosave(currentWorkspace.id);
              setBody("");
              setFirstComment("");
              setCampaign("");
              setDate("");
              setTime("");
              setAutosaveRestored(false);
            }}
          >
            {strings.phaseC.autosaveDiscard}
          </button>
        </div>
      )}

      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <label htmlFor="composer-body" className="mb-2 block text-sm font-medium text-slate-700 dark:text-slate-200">
          {strings.composer.writePost}
        </label>
        <div className="mb-2 flex gap-1" role="toolbar" aria-label={strings.composer.writePost}>
          <button
            type="button"
            onClick={() => wrapSelection(textareaRef.current, setBody, "**", "**", "মোটা লেখা")}
            className="rounded-md border border-slate-300 px-2 py-1 text-xs font-bold dark:border-slate-600"
            title={strings.composer.bold}
          >
            B
          </button>
          <button
            type="button"
            onClick={() => wrapSelection(textareaRef.current, setBody, "*", "*", "বাঁকা লেখা")}
            className="rounded-md border border-slate-300 px-2 py-1 text-xs italic dark:border-slate-600"
            title={strings.composer.italic}
          >
            I
          </button>
          <button
            type="button"
            onClick={() => wrapSelection(textareaRef.current, setBody, "• ", "", "তালিকার আইটেম")}
            className="rounded-md border border-slate-300 px-2 py-1 text-xs dark:border-slate-600"
            title={strings.composer.bulletList}
          >
            • {strings.composer.bulletList}
          </button>
        </div>
        <textarea
          id="composer-body"
          ref={textareaRef}
          value={body}
          onChange={(e) => setBody(e.target.value)}
          placeholder={strings.composer.placeholder}
          rows={5}
          className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
        />
        <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
          {body.length} {strings.composer.charCount}
        </p>

        <fieldset className="mt-4">
          <legend className="mb-2 text-sm font-medium text-slate-700 dark:text-slate-200">
            {strings.composer.platforms}
          </legend>
          <div className="flex flex-wrap gap-2">
            {DEMO_PLATFORMS.map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => togglePlatform(p)}
                aria-pressed={selected.includes(p)}
                className={`rounded-full border px-3 py-1.5 text-sm ${
                  selected.includes(p)
                    ? "border-blue-600 bg-blue-600 text-white"
                    : "border-slate-300 text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-800"
                }`}
              >
                {DEMO_PLATFORM_LABELS[p]}
              </button>
            ))}
          </div>
        </fieldset>

        {selected.some((p) => p === "facebook" || p === "instagram") && (
          <div className="mt-3 space-y-1">
            {selected
              .filter((p): p is MetaPlatform => p === "facebook" || p === "instagram")
              .map((p) => {
                const live = metaEffectiveLive(p, metaStatus);
                return (
                  <p
                    key={p}
                    className={
                      live
                        ? "text-xs font-medium text-green-700 dark:text-green-300"
                        : "text-xs text-amber-700 dark:text-amber-300"
                    }
                  >
                    {(live ? strings.composer.metaLive : strings.composer.metaDemo).replace(
                      "{platform}",
                      DEMO_PLATFORM_LABELS[p],
                    )}
                  </p>
                );
              })}
            {selected.includes("instagram") && (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {strings.composer.instagramLinkNote}
              </p>
            )}
            {selected.includes("blogger") && (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {strings.composer.bloggerTitleHint}
              </p>
            )}
          </div>
        )}

        {selected.includes("youtube") && (
          <div className="mt-4">
            <label
              htmlFor="youtube-privacy"
              className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-200"
            >
              {strings.composer.youtubePrivacy}
            </label>
            <select
              id="youtube-privacy"
              value={youtubePrivacy}
              onChange={(e) => setYoutubePrivacy(e.target.value as YouTubePrivacy)}
              className="w-full max-w-xs rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
            >
              <option value="private">{strings.composer.youtubePrivacyPrivate}</option>
              <option value="unlisted">{strings.composer.youtubePrivacyUnlisted}</option>
              <option value="public">{strings.composer.youtubePrivacyPublic}</option>
            </select>
          </div>
        )}

        {selected.length > 0 && (
          <div className="mt-4">
            <h3 className="mb-2 text-sm font-medium text-slate-700 dark:text-slate-200">
              {strings.composer.previewTitle}
            </h3>
            <div className="grid gap-3 sm:grid-cols-2">
              {selected.map((p) => {
                const limit = PLATFORM_LIMITS[p].text;
                const over = body.length > limit;
                const caps = DEFAULT_CAPABILITIES[p];
                const needsMedia = media.length === 0 && !caps.text;
                return (
                  <article
                    key={p}
                    className={`rounded-xl border p-3 text-sm ${
                      over
                        ? "border-red-300 bg-red-50 dark:border-red-800 dark:bg-red-950"
                        : "border-slate-200 dark:border-slate-700"
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <strong className="text-slate-800 dark:text-slate-100">
                        {DEMO_PLATFORM_LABELS[p]}
                      </strong>
                      <span className={over ? "font-medium text-red-700 dark:text-red-300" : "text-slate-500 dark:text-slate-400"}>
                        {body.length}/{limit} {strings.composer.charCount}
                      </span>
                    </div>
                    <div className="mt-2 max-h-28 overflow-y-auto whitespace-pre-wrap text-slate-700 dark:text-slate-200">
                      {body ? renderPreview(body) : <span className="text-slate-400">…</span>}
                    </div>
                    {media.length > 0 && (
                      <p className="mt-1 text-xs text-slate-500">
                        📎 {media.length} {strings.composer.media}
                      </p>
                    )}
                    {over && (
                      <p className="mt-1 text-xs font-medium text-red-700 dark:text-red-300">
                        {strings.composer.overLimit} ({strings.composer.limitLabel}: {limit})
                      </p>
                    )}
                    {needsMedia && (
                      <p className="mt-1 text-xs font-medium text-amber-700 dark:text-amber-300">
                        {strings.composer.needsMedia}
                      </p>
                    )}
                  </article>
                );
              })}
            </div>
          </div>
        )}

        <div className="mt-4">
          <h3 className="mb-2 text-sm font-medium text-slate-700 dark:text-slate-200">
            {strings.composer.media}
          </h3>
          <input
            ref={fileRef}
            type="file"
            accept="image/*,video/*"
            multiple
            className="hidden"
            onChange={(e) => {
              void onFiles(e.target.files);
              e.target.value = "";
            }}
          />
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            {strings.composer.mediaUpload}
          </button>
          <button
            type="button"
            onClick={() => onNavigate?.("media")}
            className="ml-2 rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            🎨 {strings.composer.openStudio}
          </button>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            {mode === "demo" ? strings.composer.mediaDemoNote : strings.composer.mediaLiveNote}
          </p>
          {media.length > 0 && (
            <ul className="mt-2 flex flex-wrap gap-2">
              {media.map((m) => (
                <li
                  key={m.id}
                  className="flex items-center gap-2 rounded-lg border border-slate-200 px-2 py-1 text-xs dark:border-slate-700"
                >
                  {m.dataUrl && m.kind === "image" ? (
                    <img src={m.dataUrl} alt={m.name} className="h-10 w-10 rounded object-cover" />
                  ) : (
                    <span aria-hidden="true">{m.kind === "video" ? "🎬" : "🖼️"}</span>
                  )}
                  <span className="max-w-32 truncate">{m.name}</span>
                  <button
                    type="button"
                    onClick={() => setMedia((prev) => prev.filter((x) => x.id !== m.id))}
                    className="text-red-600 hover:underline dark:text-red-400"
                  >
                    {strings.composer.mediaRemove}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="mt-4 grid gap-3 sm:grid-cols-3">
          <div>
            <label htmlFor="schedule-date" className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-200">
              {strings.composer.scheduleDate}
            </label>
            <input
              id="schedule-date"
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
            />
          </div>
          <div>
            <label htmlFor="schedule-time" className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-200">
              {strings.composer.scheduleTime}
            </label>
            <input
              id="schedule-time"
              type="time"
              value={time}
              onChange={(e) => setTime(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
            />
          </div>
          <div>
            <label htmlFor="schedule-tz" className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-200">
              {strings.composer.timezone}
            </label>
            <select
              id="schedule-tz"
              value={timezone}
              onChange={(e) => setTimezone(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
            >
              {COMMON_TIMEZONES.map((tz) => (
                <option key={tz.id} value={tz.id}>
                  {timezoneLabel(tz.id)}
                </option>
              ))}
            </select>
          </div>
        </div>
        <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
          {strings.composer.noScheduleTime}
          {scheduledAt ? ` · ${formatInZone(scheduledAt, timezone, lang)}` : ""}
        </p>

        {/* Phase 11 evergreen: re-post every N days after publishing. */}
        <fieldset className="mt-4 rounded-xl border border-slate-200 p-3 dark:border-slate-700">
          <label className="flex cursor-pointer items-center gap-2 text-sm text-slate-700 dark:text-slate-200">
            <input
              type="checkbox"
              checked={isEvergreen}
              onChange={(e) => setIsEvergreen(e.target.checked)}
            />
            {strings.evergreen.label}
          </label>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            {strings.evergreen.hint}
          </p>
          {isEvergreen && (
            <div className="mt-2 flex items-center gap-2">
              <label htmlFor="evergreen-interval" className="text-sm text-slate-700 dark:text-slate-200">
                {strings.evergreen.intervalLabel}
              </label>
              <select
                id="evergreen-interval"
                value={recycleIntervalDays}
                onChange={(e) => setRecycleIntervalDays(Number(e.target.value))}
                className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
              >
                {EVERGREEN_INTERVAL_OPTIONS.map((days) => (
                  <option key={days} value={days}>
                    {days} {strings.evergreen.intervalDays}
                  </option>
                ))}
              </select>
            </div>
          )}
        </fieldset>

        {/* Phase C: first comment. Supported/unsupported platforms
            are named honestly from the selected set. */}
        <div className="mt-4">
          <label htmlFor="first-comment" className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-200">
            {strings.phaseC.firstCommentTitle}
          </label>
          <textarea
            id="first-comment"
            value={firstComment}
            onChange={(e) => setFirstComment(e.target.value)}
            placeholder={strings.phaseC.firstCommentPlaceholder}
            rows={2}
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
          />
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            {strings.phaseC.firstCommentHint}
          </p>
          {firstComment.trim() && selected.some((pl) => supportsFirstComment(pl)) && (
            <p className="mt-1 text-xs font-medium text-green-700 dark:text-green-300">
              {strings.phaseC.firstCommentSupported.replace(
                "{platforms}",
                selected.filter((pl) => supportsFirstComment(pl)).map((pl) => DEMO_PLATFORM_LABELS[pl]).join(", "),
              )}
            </p>
          )}
          {firstComment.trim() && selected.some((pl) => !supportsFirstComment(pl)) && (
            <p className="mt-1 text-xs font-medium text-amber-700 dark:text-amber-300">
              {strings.phaseC.firstCommentUnsupported.replace(
                "{platforms}",
                selected.filter((pl) => !supportsFirstComment(pl)).map((pl) => DEMO_PLATFORM_LABELS[pl]).join(", "),
              )}
            </p>
          )}
          {firstComment.trim() && (
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              {strings.phaseC.firstCommentPermissionNote}
            </p>
          )}
        </div>

        {/* Phase C: UTM builder + campaign tag. */}
        <fieldset className="mt-4 rounded-xl border border-slate-200 p-3 dark:border-slate-700">
          <legend className="px-1 text-sm font-medium text-slate-700 dark:text-slate-200">
            {strings.phaseC.utmTitle}
          </legend>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {strings.phaseC.utmHint}
          </p>
          <div className="mt-2 grid gap-2 sm:grid-cols-2">
            <input
              aria-label={strings.phaseC.utmLink}
              placeholder={strings.phaseC.utmLink}
              value={utmLink}
              onChange={(e) => setUtmLink(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
            />
            <input
              aria-label={strings.phaseC.campaignTag}
              placeholder={strings.phaseC.utmCampaign}
              value={campaign}
              onChange={(e) => setCampaign(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
            />
            <input
              aria-label={strings.phaseC.utmSource}
              placeholder={strings.phaseC.utmSource}
              value={utmSource}
              onChange={(e) => setUtmSource(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
            />
            <input
              aria-label={strings.phaseC.utmMedium}
              placeholder={strings.phaseC.utmMedium}
              value={utmMedium}
              onChange={(e) => setUtmMedium(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
            />
          </div>
          {utmLink.trim() && (
            <p className="mt-2 break-all text-xs text-slate-500 dark:text-slate-400">
              {strings.phaseC.utmPreview}: {utmPreview ?? strings.phaseC.utmInvalidLink}
            </p>
          )}
          <button
            type="button"
            className="mt-2 rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-800"
            onClick={() => {
              if (!utmPreview) return setNotice(strings.phaseC.utmInvalidLink);
              setBody((prev) => (prev.trim() ? `${prev.trimEnd()}\n\n${utmPreview}` : utmPreview));
              setNotice(strings.phaseC.utmInserted);
            }}
          >
            {strings.phaseC.utmInsertLink}
          </button>
        </fieldset>

        {canApprove && (
          <label className="mt-4 flex cursor-pointer items-center gap-2 text-sm text-slate-700 dark:text-slate-200">
            <input
              type="checkbox"
              checked={approvalRequired}
              onChange={(e) => setApprovalRequired(e.target.checked)}
            />
            {strings.composer.approvalToggle}
          </label>
        )}

        <div className="mt-5 flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void saveDraft()}
            className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            {strings.composer.saveDraft}
          </button>
          <button
            type="button"
            onClick={requestSchedule}
            className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
          >
            {scheduleLabel}
          </button>
          <span className="text-xs text-slate-500 dark:text-slate-400">
            {strings.composer.scheduleDemoNote}
          </span>
        </div>
        {notice && (
          <p role="status" className="mt-3 text-sm text-green-700 dark:text-green-300">
            {notice}
          </p>
        )}
      </section>

      {/* B5: final confirmation step. Cancel (or backdrop / ✕) closes the
          dialog, creates nothing, and leaves the form exactly as it was. */}
      {confirmOpen && (
        <Modal title={strings.composer.confirmTitle} onClose={() => setConfirmOpen(false)}>
          <dl className="space-y-3 text-sm">
            <div>
              <dt className="font-medium text-slate-700 dark:text-slate-200">
                {strings.composer.confirmPost}
              </dt>
              <dd className="mt-1 max-h-40 overflow-y-auto whitespace-pre-wrap text-slate-600 dark:text-slate-300">
                {confirmSummary.bodyPreview}
              </dd>
            </div>
            <div>
              <dt className="font-medium text-slate-700 dark:text-slate-200">
                {strings.composer.confirmPlatforms}
              </dt>
              <dd className="mt-1 text-slate-600 dark:text-slate-300">{confirmSummary.platformsText}</dd>
            </div>
            <div>
              <dt className="font-medium text-slate-700 dark:text-slate-200">
                {strings.composer.scheduleWhen}
              </dt>
              <dd className="mt-1 text-slate-600 dark:text-slate-300">{confirmSummary.scheduleText}</dd>
            </div>
          </dl>
          {editingPost && (
            <p className="mt-3 text-xs text-amber-700 dark:text-amber-300">
              {strings.composer.confirmUpdateNote}
            </p>
          )}
          {safetyChecks.duplicates.length > 0 && (
            <div className="mt-3 rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-900 dark:border-red-800 dark:bg-red-950 dark:text-red-100">
              <p className="font-medium">{strings.phase3.safetyDuplicateTitle}</p>
              {safetyChecks.duplicates.map((d, i) => (
                <p key={i}>
                  {strings.phase3.safetyDuplicateBody
                    .replace("{platform}", DEMO_PLATFORM_LABELS[d.platform as DemoPlatform] ?? d.platform)
                    .replace("{status}", strings.postStatus[d.existingStatus as PostStatus] ?? d.existingStatus)}
                </p>
              ))}
              <label className="mt-2 flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={duplicateOverride}
                  onChange={(e) => setDuplicateOverride(e.target.checked)}
                />
                {strings.phase3.safetyDuplicateOverride}
              </label>
            </div>
          )}
          {safetyChecks.rateWarnings.length > 0 && (
            <div className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100">
              <p className="font-medium">{strings.phase3.safetyRateTitle}</p>
              {safetyChecks.rateWarnings.map((w) => (
                <p key={`${w.platform}-${w.day}`}>
                  {strings.phase3.safetyRateBody
                    .replace("{platform}", DEMO_PLATFORM_LABELS[w.platform as DemoPlatform] ?? w.platform)
                    .replace("{total}", String(w.totalCount))
                    .replace("{day}", w.day)
                    .replace("{existing}", String(w.existingCount))
                    .replace("{added}", String(w.addedCount))
                    .replace("{limit}", String(w.limit))}
                </p>
              ))}
              <label className="mt-2 flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={rateConfirmed}
                  onChange={(e) => setRateConfirmed(e.target.checked)}
                />
                {strings.phase3.safetyRateConfirm}
              </label>
            </div>
          )}
          <div className="mt-5 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setConfirmOpen(false)}
              className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              {strings.composer.confirmCancel}
            </button>
            <button
              type="button"
              disabled={
                (safetyChecks.duplicates.length > 0 && !duplicateOverride) ||
                (safetyChecks.rateWarnings.length > 0 && !rateConfirmed)
              }
              onClick={() => void confirmSchedule()}
              className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {strings.composer.confirmConfirm}
            </button>
          </div>
        </Modal>
      )}

      <BanglaCaptionHelper
        body={body}
        platform={selected[0]}
        onInsert={(text) => {
          setBody(text);
          setNotice(strings.phase3.captionInserted);
        }}
      />

      <ComposerLibrarySection body={body} onInsert={setBody} />

      <AiStudioSection
        body={body}
        onUseText={(text) => {
          setBody((prev) => (prev.trim() ? `${prev}\n\n${text}` : text));
          setNotice("");
        }}
        onNavigateSettings={() => onNavigate?.("settings")}
      />

      <PlannerSection />

      <section>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
            {strings.composer.yourPosts} <span className="text-xs font-normal text-slate-500">({strings.demoDataLabel})</span>
          </h2>
          {canEdit && posts.length > 0 && (
            <button
              type="button"
              onClick={() =>
                setSelectedIds((prev) => (prev.length === posts.length ? [] : posts.map((p) => p.id)))
              }
              className="rounded-lg border border-slate-300 px-3 py-1 text-xs font-medium dark:border-slate-600"
            >
              {strings.bulkOps.selectAll}
            </button>
          )}
        </div>
        {allCampaigns.length > 0 && (
          <div className="mb-3 flex items-center gap-2">
            <label htmlFor="campaign-filter" className="text-sm text-slate-600 dark:text-slate-300">
              {strings.phaseC.campaignFilterLabel}
            </label>
            <select
              id="campaign-filter"
              value={campaignFilter}
              onChange={(e) => setCampaignFilter(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
            >
              <option value="">{strings.phaseC.campaignFilterAll}</option>
              {allCampaigns.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>
        )}
        <div className="mb-3">
          <BulkBar selected={selectedPosts} onClear={() => setSelectedIds([])} />
        </div>
        {posts.length === 0 ? (
          <EmptyState title={strings.empty.title} description={strings.composer.noPosts} icon="✍️" />
        ) : (
          <ul className="space-y-3">
            {visiblePosts.map((post) => (
              <PostRow
                key={post.id}
                post={post}
                selected={selectedIds.includes(post.id)}
                onToggleSelect={() => toggleSelect(post.id)}
                onEdit={() => {
                  setEditingPostId(post.id);
                  window.scrollTo({ top: 0, behavior: "smooth" });
                }}
                onDelete={() => void deletePost(post.id).then(() => setNotice(strings.composer.postDeleted))}
                onSubmit={() => void submitForApproval(post.id).then(() => setNotice(strings.composer.submitted))}
                onApprove={() =>
                  void approvePost(post.id).then(() =>
                    setNotice(post.scheduledAt ? strings.composer.approved : strings.composer.approvedNoTime),
                  )
                }
                onReject={() => void rejectPost(post.id).then(() => setNotice(strings.composer.rejected))}
              />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function PostRow({
  post,
  selected,
  onToggleSelect,
  onEdit,
  onDelete,
  onSubmit,
  onApprove,
  onReject,
}: {
  post: Post;
  selected: boolean;
  onToggleSelect: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onSubmit: () => void;
  onApprove: () => void;
  onReject: () => void;
}) {
  const { strings, lang } = useSettings();
  const { canApprove, canEdit, timezone } = usePosts();
  // Phase 11: next recycle date for evergreen posts.
  const nextRecycle = post.isEvergreen ? nextRecycleAtForPost(post) : null;
  return (
    <li className="rounded-2xl border border-slate-200 bg-white p-4 text-sm dark:border-slate-800 dark:bg-slate-900">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-start gap-2">
          {canEdit && (
            <input
              type="checkbox"
              checked={selected}
              onChange={onToggleSelect}
              aria-label={`${strings.bulkOps.title}: ${post.body.slice(0, 40)}`}
              className="mt-1 shrink-0"
            />
          )}
          <p className="max-w-full whitespace-pre-wrap text-slate-800 dark:text-slate-100">{post.body}</p>
        </div>
        <span className={`shrink-0 rounded-full px-2.5 py-0.5 text-xs font-medium ${STATUS_STYLES[post.status]}`}>
          {strings.postStatus[post.status]}
        </span>
      </div>
      <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
        {post.targets.map((t) => DEMO_PLATFORM_LABELS[t.platform]).join(", ")}
        {post.scheduledAt ? ` · ${strings.composer.scheduledAt}: ${formatInZone(post.scheduledAt, timezone, lang)} (${timezone})` : ""}
        {post.media.length > 0 ? ` · 📎 ${post.media.length}` : ""}
        {post.campaign ? ` · 🏷 ${post.campaign}` : ""}
        {" · "}
        {new Date(post.createdAt).toLocaleString(lang === "bn" ? "bn-BD" : "en-US")}
      </p>
      {post.targets.length > 0 && (
        <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
          {post.targets
            .map((t) => `${DEMO_PLATFORM_LABELS[t.platform]}: ${strings.targetStatus[t.status]}`)
            .join(" · ")}
        </p>
      )}
      {post.firstComment && post.targets.some((t) => t.firstCommentStatus) && (
        <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
          {post.targets
            .filter((t) => t.firstCommentStatus)
            .map((t) => {
              const label =
                t.firstCommentStatus === "published"
                  ? strings.phaseC.firstCommentStatusPublished
                  : t.firstCommentStatus === "failed"
                    ? strings.phaseC.firstCommentStatusFailed
                    : t.firstCommentStatus === "unsupported"
                      ? strings.phaseC.firstCommentStatusUnsupported
                      : t.firstCommentStatus === "publishing"
                        ? strings.phaseC.firstCommentStatusPublishing
                        : strings.phaseC.firstCommentStatusPending;
              return `${DEMO_PLATFORM_LABELS[t.platform]}: ${label}${t.firstCommentError ? ` (${t.firstCommentError})` : ""}`;
            })
            .join(" · ")}
        </p>
      )}
      {post.targets.some(
        (t) => t.status === "published" && publishedUrlForTarget(t.platform, t.externalId, t.externalUrl),
      ) && (
        <p className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs">
          {post.targets
            .filter((t) => t.status === "published" && publishedUrlForTarget(t.platform, t.externalId, t.externalUrl))
            .map((t) => {
              const url = publishedUrlForTarget(t.platform, t.externalId, t.externalUrl) as string;
              return (
                <a
                  key={t.id}
                  href={url}
                  target="_blank"
                  rel="noreferrer"
                  className="font-medium text-blue-600 hover:underline dark:text-blue-400"
                >
                  🔗 {DEMO_PLATFORM_LABELS[t.platform]}: {strings.composer.viewLive}
                </a>
              );
            })}
        </p>
      )}
      {post.isEvergreen && (
        <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
          ♻ {strings.evergreen.title} · {(post.recycleIntervalDays ?? 30)}{" "}
          {strings.evergreen.intervalDays}
          {post.evergreenPaused ? ` · ${strings.evergreen.paused}` : ""}
          {nextRecycle
            ? ` · ${strings.evergreen.nextRecycle}: ${formatInZone(nextRecycle.toISOString(), timezone, lang)}`
            : ` · ${strings.evergreen.neverPublished}`}
        </p>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        {canEdit && (
          <button type="button" onClick={onEdit} className="rounded-lg border border-slate-300 px-3 py-1 text-xs font-medium dark:border-slate-600">
            {strings.composer.edit}
          </button>
        )}
        {canEdit && post.status === "draft" && (
          <button type="button" onClick={onSubmit} className="rounded-lg bg-amber-600 px-3 py-1 text-xs font-medium text-white">
            {strings.composer.submit}
          </button>
        )}
        {canApprove && post.status === "pending_approval" && (
          <>
            <button type="button" onClick={onApprove} className="rounded-lg bg-green-600 px-3 py-1 text-xs font-medium text-white">
              {strings.composer.approve}
            </button>
            <button type="button" onClick={onReject} className="rounded-lg border border-red-300 px-3 py-1 text-xs font-medium text-red-700 dark:border-red-800 dark:text-red-300">
              {strings.composer.reject}
            </button>
          </>
        )}
        {canEdit && (
          <button type="button" onClick={onDelete} className="rounded-lg px-3 py-1 text-xs font-medium text-red-600 hover:underline dark:text-red-400">
            {strings.composer.delete}
          </button>
        )}
      </div>
    </li>
  );
}
