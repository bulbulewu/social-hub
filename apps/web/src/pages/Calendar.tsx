// Calendar — Phase 2, Prompt 2.2.
// Week and month views, posts as colored chips by status, drag-and-drop
// to reschedule (keeps the post's time of day), click a chip to edit it
// in the Composer. Posts persist in localStorage (demo) / Supabase
// (live) through the posts store, so they survive a reload.
import { useEffect, useMemo, useState } from "react";
import { useSettings } from "../lib/settings";
import { usePosts } from "../lib/posts";
import { BulkBar } from "../components/BulkBar";
import { EmptyState } from "../components/ui";
import { DEMO_PLATFORM_LABELS, type Post, type PostStatus } from "../lib/demo";
import { evergreenPosts, nextRecycleAtForPost } from "../lib/evergreen";
import {
  canCancelPost,
  canMovePost,
  groupPostsByDay,
  isCancelledPost,
  postLinkPreview,
  type MoveRefusal,
} from "../lib/calendarPosts";
import { useAuth } from "../lib/auth";
import { Modal } from "../components/ui";
import { formatInZone, utcToZonedParts, zonedWallToUtc } from "../lib/timezone";
import type { PageId } from "../lib/pages";
import {
  findIdenticalDuplicates,
  rateLimitWarnings,
  type RateWarning,
} from "@social-hub/core";

const CHIP_STYLES: Record<PostStatus, string> = {
  draft: "bg-slate-200 text-slate-800 dark:bg-slate-700 dark:text-slate-100",
  pending_approval: "bg-amber-200 text-amber-900 dark:bg-amber-800 dark:text-amber-100",
  scheduled: "bg-blue-200 text-blue-900 dark:bg-blue-800 dark:text-blue-100",
  published: "bg-green-200 text-green-900 dark:bg-green-800 dark:text-green-100",
  failed: "bg-red-200 text-red-900 dark:bg-red-800 dark:text-red-100",
};

function startOfWeek(d: Date): Date {
  const copy = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  copy.setDate(copy.getDate() - copy.getDay());
  return copy;
}

function addDays(d: Date, n: number): Date {
  const copy = new Date(d);
  copy.setDate(copy.getDate() + n);
  return copy;
}

function dayKey(d: Date, tz: string): string {
  // Local date key in the chosen timezone: build from zoned parts.
  const parts = utcToZonedParts(
    new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), 12)).toISOString(),
    tz,
  );
  return parts.date;
}

function Chip({
  post,
  selected,
  onToggleSelect,
  onOpen,
}: {
  post: Post;
  selected: boolean;
  onToggleSelect: () => void;
  onOpen: () => void;
}) {
  const { strings } = useSettings();
  const { timezone, canEdit } = usePosts();
  const time = post.scheduledAt ? utcToZonedParts(post.scheduledAt, timezone).time : null;
  const movable = canEdit && canMovePost(post).ok;
  const link = postLinkPreview(post);
  const cancelled = isCancelledPost(post);
  return (
    <div className="flex items-start gap-1">
      {canEdit && (
        <input
          type="checkbox"
          checked={selected}
          onChange={onToggleSelect}
          aria-label={`${strings.bulkOps.title}: ${post.body.split("\n")[0]?.slice(0, 40) ?? ""}`}
          className="mt-1.5 shrink-0"
        />
      )}
      <button
        type="button"
        draggable={movable}
        onDragStart={(e) => {
          if (!movable) {
            e.preventDefault();
            return;
          }
          e.dataTransfer.setData("text/plain", post.id);
          e.dataTransfer.effectAllowed = "move";
        }}
        onClick={onOpen}
        title={`${strings.calendar.clickToEdit} — ${strings.postStatus[post.status]}`}
        className={`w-full rounded-md px-1.5 py-1 text-left text-xs ${
          movable ? "cursor-grab active:cursor-grabbing" : "cursor-pointer"
        } ${CHIP_STYLES[post.status]}`}
      >
        <span className="block truncate font-medium">
          {time ? `${time} ` : ""}
          {post.body.split("\n")[0]}
        </span>
        <span className="block truncate opacity-75">
          {post.targets.map((t) => DEMO_PLATFORM_LABELS[t.platform]).join(", ")}
          {" · "}
          {cancelled ? strings.calendar.cancelledBadge : strings.postStatus[post.status]}
        </span>
        {link && <span className="block truncate opacity-75">🔗 {link}</span>}
      </button>
    </div>
  );
}

export function CalendarPage({ onNavigate }: { onNavigate: (p: PageId) => void }) {
  const { strings, lang } = useSettings();
  const { currentWorkspace } = useAuth();
  const workspaceId = currentWorkspace?.id ?? null;
  const {
    posts,
    timezone,
    setEditingPostId,
    reschedulePost,
    cancelScheduledPost,
    canEdit,
    workspaceEvergreenPaused,
    setWorkspaceEvergreenPaused,
    setEvergreenPaused,
  } = usePosts();
  const [view, setView] = useState<"week" | "month">("month");
  const [cursor, setCursor] = useState(() => new Date());
  const [notice, setNotice] = useState("");
  const [noticeIsError, setNoticeIsError] = useState(false);
  // Phase 11 bulk operations: selected post ids for the BulkBar.
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  // v0.4.0 Phase 2: click a chip -> detail panel (edit time by
  // keyboard, edit in Composer, or cancel with confirmation).
  const [detailId, setDetailId] = useState<string | null>(null);
  const [detailDate, setDetailDate] = useState("");
  const [detailTime, setDetailTime] = useState("");
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [busy, setBusy] = useState(false);
  // Phase 3 rate guard: a move that would exceed 5 posts/day/
  // platform waits here for an explicit confirm (warn, not block).
  const [pendingMove, setPendingMove] = useState<{
    postId: string;
    at: string;
    warnings: RateWarning[];
  } | null>(null);

  // Workspace switch: clear selection/detail/notice so nothing from
  // the previous workspace can be acted on in the new one.
  useEffect(() => {
    setSelectedIds([]);
    setDetailId(null);
    setConfirmCancel(false);
    setPendingMove(null);
    setNotice("");
    setNoticeIsError(false);
  }, [workspaceId]);

  const selectedPosts = useMemo(
    () => posts.filter((p) => selectedIds.includes(p.id)),
    [posts, selectedIds],
  );
  const toggleSelect = (id: string) =>
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  const today = useMemo(() => new Date(), []);

  const byDay = useMemo(
    () => groupPostsByDay(posts, workspaceId, timezone),
    [posts, workspaceId, timezone],
  );

  const unscheduled = useMemo(
    () => posts.filter((p) => !p.scheduledAt),
    [posts],
  );
  const scheduledCount = useMemo(
    () => posts.filter((p) => p.scheduledAt).length,
    [posts],
  );

  // Phase 11 evergreen: published posts that recycle every N days.
  const evergreen = useMemo(() => evergreenPosts(posts), [posts]);

  const detailPost = useMemo(
    () => posts.find((p) => p.id === detailId) ?? null,
    [posts, detailId],
  );

  const refusalText = (reason?: MoveRefusal): string => {
    switch (reason) {
      case "published":
        return strings.calendar.cannotMovePublished;
      case "publishing":
        return strings.calendar.cannotMovePublishing;
      case "cancelled":
        return strings.calendar.cannotMoveCancelled;
      case "past":
        return strings.calendar.cannotMovePast;
      default:
        return strings.calendar.moveFailed;
    }
  };

  const showNotice = (text: string, isError = false) => {
    setNotice(text);
    setNoticeIsError(isError);
  };

  const editPost = (post: Post) => {
    setDetailId(null);
    setEditingPostId(post.id);
    onNavigate("composer");
  };

  const openDetail = (post: Post) => {
    setDetailId(post.id);
    setConfirmCancel(false);
    if (post.scheduledAt) {
      const parts = utcToZonedParts(post.scheduledAt, timezone);
      setDetailDate(parts.date);
      setDetailTime(parts.time);
    } else {
      setDetailDate("");
      setDetailTime("09:00");
    }
  };

  // Phase 3 safety for calendar moves: identical-post duplicate
  // within 24h blocks the move (override lives in the Composer);
  // >5/day/platform warns and needs the confirm bar below.
  const moveWithSafety = async (post: Post, at: string): Promise<void> => {
    if (!workspaceId) return;
    const duplicates = post.targets.flatMap((t) =>
      findIdenticalDuplicates(
        {
          body: post.body,
          platform: t.platform,
          accountId: t.socialAccountId ?? null,
          at,
          excludePostId: post.id,
        },
        posts,
        workspaceId,
      ),
    );
    if (duplicates.length > 0 && !post.duplicateOverride) {
      showNotice(strings.phase3.safetyBlockedDuplicate, true);
      return;
    }
    const warnings = rateLimitWarnings(
      post.targets.map((t) => ({ platform: t.platform, at, excludePostId: post.id })),
      posts,
      workspaceId,
      timezone,
    );
    if (warnings.length > 0) {
      setPendingMove({ postId: post.id, at, warnings });
      return;
    }
    const result = await reschedulePost(post.id, at);
    if (result.ok) showNotice(strings.calendar.rescheduled);
    else showNotice(refusalText(result.reason), true);
  };

  const dropOnDay = async (e: React.DragEvent, day: Date) => {
    e.preventDefault();
    const postId = e.dataTransfer.getData("text/plain");
    const post = posts.find((p) => p.id === postId);
    if (!post) return;
    const guard = canMovePost(post);
    if (!guard.ok) {
      showNotice(refusalText(guard.reason), true);
      return;
    }
    const time = post.scheduledAt
      ? utcToZonedParts(post.scheduledAt, timezone).time
      : "09:00";
    const dateStr = dayKey(day, timezone);
    await moveWithSafety(post, zonedWallToUtc(dateStr, time, timezone));
  };

  const saveDetailTime = async () => {
    if (!detailPost || !detailDate || !detailTime) return;
    setBusy(true);
    try {
      await moveWithSafety(
        detailPost,
        zonedWallToUtc(detailDate, detailTime, timezone),
      );
      setDetailId(null);
    } finally {
      setBusy(false);
    }
  };

  const doCancel = async () => {
    if (!detailPost) return;
    setBusy(true);
    try {
      const result = await cancelScheduledPost(detailPost.id);
      setConfirmCancel(false);
      if (result.ok) {
        showNotice(strings.calendar.cancelled);
        setDetailId(null);
      } else {
        showNotice(
          result.reason === "error"
            ? strings.calendar.cancelFailed
            : refusalText(result.reason),
          true,
        );
      }
    } finally {
      setBusy(false);
    }
  };

  const weekDays =
    lang === "bn"
      ? ["রবি", "সোম", "মঙ্গল", "বুধ", "বৃহ", "শুক্র", "শনি"]
      : ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

  const monthName = cursor.toLocaleDateString(lang === "bn" ? "bn-BD" : "en-US", {
    month: "long",
    year: "numeric",
  });

  const weekStart = startOfWeek(cursor);
  const weekDaysList = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));

  const year = cursor.getFullYear();
  const month = cursor.getMonth();
  const firstDay = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const monthCells: (Date | null)[] = [
    ...Array.from({ length: firstDay }, () => null),
    ...Array.from({ length: daysInMonth }, (_, i) => new Date(year, month, i + 1)),
  ];

  const shift = (n: number) => {
    setCursor((prev) => {
      const copy = new Date(prev);
      if (view === "week") copy.setDate(copy.getDate() + n * 7);
      else copy.setMonth(copy.getMonth() + n);
      return copy;
    });
  };

  const isToday = (d: Date) =>
    d.getFullYear() === today.getFullYear() &&
    d.getMonth() === today.getMonth() &&
    d.getDate() === today.getDate();

  const dayCell = (d: Date, minHeight: string) => {
    const key = dayKey(d, timezone);
    const dayPosts = byDay.get(key) ?? [];
    return (
      <div
        key={key}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => void dropOnDay(e, d)}
        className={`rounded-lg border p-1.5 text-sm ${minHeight} ${
          isToday(d)
            ? "border-blue-600 bg-blue-50 dark:bg-blue-950"
            : "border-slate-100 dark:border-slate-800"
        } text-slate-700 dark:text-slate-200`}
      >
        <span className={`inline-block rounded-full px-1.5 text-xs font-medium ${isToday(d) ? "bg-blue-600 text-white" : ""}`}>
          {d.getDate()}
        </span>
        <div className="mt-1 space-y-1">
          {dayPosts.map((p) => (
            <Chip
              key={p.id}
              post={p}
              selected={selectedIds.includes(p.id)}
              onToggleSelect={() => toggleSelect(p.id)}
              onOpen={() => openDetail(p)}
            />
          ))}
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-slate-100">{strings.calendar.title}</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">{strings.calendar.subtitle}</p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{strings.calendar.dragHint}</p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            {strings.calendar.timezone}: {timezone}
            {currentWorkspace ? ` · ${currentWorkspace.name}` : ""}
          </p>
        </div>
        <div className="flex overflow-hidden rounded-lg border border-slate-200 dark:border-slate-700" role="group">
          {(["week", "month"] as const).map((v) => (
            <button
              key={v}
              type="button"
              onClick={() => setView(v)}
              aria-pressed={view === v}
              className={`px-3 py-1.5 text-sm font-medium ${
                view === v
                  ? "bg-blue-600 text-white"
                  : "bg-white text-slate-600 hover:bg-slate-50 dark:bg-slate-900 dark:text-slate-300"
              }`}
            >
              {v === "week" ? strings.calendar.week : strings.calendar.month}
            </button>
          ))}
        </div>
      </div>

      <BulkBar selected={selectedPosts} onClear={() => setSelectedIds([])} />

      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => shift(-1)}
              aria-label={strings.calendar.prev}
              className="rounded-lg border border-slate-300 px-2 py-1 text-sm dark:border-slate-600"
            >
              ←
            </button>
            <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
              {view === "week"
                ? `${weekDaysList[0]?.toLocaleDateString(lang === "bn" ? "bn-BD" : "en-US", { day: "numeric", month: "short" })} – ${weekDaysList[6]?.toLocaleDateString(lang === "bn" ? "bn-BD" : "en-US", { day: "numeric", month: "short", year: "numeric" })}`
                : monthName}
            </h2>
            <button
              type="button"
              onClick={() => shift(1)}
              aria-label={strings.calendar.next}
              className="rounded-lg border border-slate-300 px-2 py-1 text-sm dark:border-slate-600"
            >
              →
            </button>
          </div>
          <div className="flex items-center gap-2">
            <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs text-slate-500 dark:bg-slate-800 dark:text-slate-400">
              {strings.calendar.today}: {today.getDate()}
            </span>
            <button
              type="button"
              onClick={() => setCursor(new Date())}
              className="rounded-lg border border-slate-300 px-2 py-1 text-xs dark:border-slate-600"
            >
              {strings.calendar.today}
            </button>
          </div>
        </div>

        {view === "month" ? (
          <>
            <div className="grid grid-cols-7 gap-1 text-center text-xs font-medium text-slate-500 dark:text-slate-400">
              {weekDays.map((d) => (
                <div key={d} className="py-1">{d}</div>
              ))}
            </div>
            <div className="grid grid-cols-7 gap-1">
              {monthCells.map((day, i) =>
                day ? dayCell(day, "min-h-24") : <div key={`blank-${i}`} />,
              )}
            </div>
          </>
        ) : (
          <>
            <div className="grid grid-cols-7 gap-1 text-center text-xs font-medium text-slate-500 dark:text-slate-400">
              {weekDaysList.map((d) => (
                <div key={d.toISOString()} className="py-1">
                  {weekDays[d.getDay()]} {d.getDate()}
                </div>
              ))}
            </div>
            <div className="grid grid-cols-7 gap-1">
              {weekDaysList.map((d) => dayCell(d, "min-h-40"))}
            </div>
          </>
        )}
        {pendingMove && (
          <div className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100">
            <p className="font-medium">{strings.phase3.safetyRateTitle}</p>
            {pendingMove.warnings.map((w) => (
              <p key={`${w.platform}-${w.day}`}>
                {strings.phase3.safetyRateBody
                  .replace("{platform}", w.platform)
                  .replace("{total}", String(w.totalCount))
                  .replace("{day}", w.day)
                  .replace("{existing}", String(w.existingCount))
                  .replace("{added}", String(w.addedCount))
                  .replace("{limit}", String(w.limit))}
              </p>
            ))}
            <div className="mt-2 flex gap-2">
              <button
                type="button"
                className="rounded-lg bg-amber-600 px-3 py-1.5 font-medium text-white hover:bg-amber-700"
                onClick={() => {
                  const move = pendingMove;
                  setPendingMove(null);
                  void reschedulePost(move.postId, move.at).then((result) => {
                    if (result.ok) showNotice(strings.calendar.rescheduled);
                    else showNotice(refusalText(result.reason), true);
                  });
                }}
              >
                {strings.phase3.safetyRateConfirm}
              </button>
              <button
                type="button"
                className="rounded-lg border border-amber-400 px-3 py-1.5 font-medium"
                onClick={() => setPendingMove(null)}
              >
                {strings.calendar.cancelConfirmNo}
              </button>
            </div>
          </div>
        )}
        {notice && (
          <p
            role={noticeIsError ? "alert" : "status"}
            className={`mt-3 text-sm ${
              noticeIsError
                ? "text-red-700 dark:text-red-300"
                : "text-green-700 dark:text-green-300"
            }`}
          >
            {notice}
          </p>
        )}
        {scheduledCount === 0 && posts.length > 0 && (
          <p className="mt-3 text-sm text-slate-500 dark:text-slate-400">
            {strings.calendar.noScheduled}
          </p>
        )}
      </section>

      {unscheduled.length > 0 && (
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <h2 className="mb-1 text-sm font-medium text-slate-700 dark:text-slate-200">
            {strings.calendar.unscheduled}
          </h2>
          <p className="mb-3 text-xs text-slate-500 dark:text-slate-400">
            {strings.calendar.dragToSchedule}
          </p>
          <div className="flex flex-wrap gap-2">
            {unscheduled.map((p) => (
              <div key={p.id} className="w-56">
                <Chip
                  post={p}
                  selected={selectedIds.includes(p.id)}
                  onToggleSelect={() => toggleSelect(p.id)}
                  onOpen={() => openDetail(p)}
                />
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Phase 11 evergreen: list + next recycle date + pause controls. */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <h2 className="text-sm font-medium text-slate-700 dark:text-slate-200">
          ♻ {strings.evergreen.title}
        </h2>
        <p className="mb-3 text-xs text-slate-500 dark:text-slate-400">
          {strings.evergreen.subtitle}
        </p>
        {canEdit && (
          <label className="mb-3 flex cursor-pointer items-center gap-2 text-sm text-slate-700 dark:text-slate-200">
            <input
              type="checkbox"
              checked={workspaceEvergreenPaused}
              onChange={(e) => void setWorkspaceEvergreenPaused(e.target.checked)}
            />
            {strings.evergreen.masterLabel}
          </label>
        )}
        {workspaceEvergreenPaused && (
          <p role="status" className="mb-3 text-xs text-amber-700 dark:text-amber-300">
            {strings.evergreen.masterOn}
          </p>
        )}
        {!workspaceEvergreenPaused && evergreen.length > 0 && (
          <p className="mb-3 text-xs text-slate-500 dark:text-slate-400">
            {strings.evergreen.masterOff}
          </p>
        )}
        {evergreen.length === 0 ? (
          <p className="text-sm text-slate-500 dark:text-slate-400">{strings.evergreen.empty}</p>
        ) : (
          <ul className="space-y-2">
            {evergreen.map((p) => {
              const next = nextRecycleAtForPost(p);
              const due = next !== null && next.getTime() <= Date.now();
              return (
                <li
                  key={p.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 px-3 py-2 text-sm dark:border-slate-700"
                >
                  <button
                    type="button"
                    onClick={() => editPost(p)}
                    className="min-w-0 flex-1 text-left"
                    title={strings.calendar.clickToEdit}
                  >
                    <span className="block truncate font-medium text-slate-800 dark:text-slate-100">
                      {p.body.split("\n")[0]}
                    </span>
                    <span className="block text-xs text-slate-500 dark:text-slate-400">
                      {(p.recycleIntervalDays ?? 30)} {strings.evergreen.intervalDays}
                      {" · "}
                      {next
                        ? `${strings.evergreen.nextRecycle}: ${formatInZone(next.toISOString(), timezone, lang)}${due ? ` (${strings.evergreen.dueNow})` : ""}`
                        : strings.evergreen.neverPublished}
                      {p.evergreenPaused ? ` · ${strings.evergreen.paused}` : ""}
                    </span>
                  </button>
                  {canEdit && (
                    <button
                      type="button"
                      onClick={() => void setEvergreenPaused(p.id, !(p.evergreenPaused ?? false))}
                      className="shrink-0 rounded-lg border border-slate-300 px-3 py-1 text-xs font-medium dark:border-slate-600"
                    >
                      {p.evergreenPaused ? strings.evergreen.resume : strings.evergreen.pause}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>


      {detailPost && (
        <Modal
          title={strings.calendar.detailTitle}
          onClose={() => {
            setDetailId(null);
            setConfirmCancel(false);
          }}
        >
          <div className="space-y-3 text-sm text-slate-700 dark:text-slate-200">
            <p className="whitespace-pre-wrap break-words">{detailPost.body}</p>
            {postLinkPreview(detailPost) && (
              <p className="break-all">
                {strings.calendar.link}:{" "}
                <a
                  href={postLinkPreview(detailPost) ?? undefined}
                  target="_blank"
                  rel="noreferrer"
                  className="text-blue-700 underline dark:text-blue-300"
                >
                  {postLinkPreview(detailPost)}
                </a>
              </p>
            )}
            <p>
              {strings.calendar.platforms}:{" "}
              {detailPost.targets
                .map((t) => DEMO_PLATFORM_LABELS[t.platform])
                .join(", ") || "—"}
            </p>
            <p>
              {strings.calendar.status}:{" "}
              {isCancelledPost(detailPost)
                ? strings.calendar.cancelledBadge
                : strings.postStatus[detailPost.status]}
              {detailPost.scheduledAt
                ? ` · ${formatInZone(detailPost.scheduledAt, timezone, lang)} (${timezone})`
                : ""}
            </p>

            {!canMovePost(detailPost).ok && (
              <p role="alert" className="text-amber-700 dark:text-amber-300">
                {refusalText(canMovePost(detailPost).reason)}
              </p>
            )}

            {canEdit && canMovePost(detailPost).ok && !confirmCancel && (
              <div>
                <p className="mb-1 font-medium">{strings.calendar.changeTime}</p>
                <div className="flex flex-wrap gap-2">
                  <input
                    type="date"
                    value={detailDate}
                    onChange={(e) => setDetailDate(e.target.value)}
                    aria-label={strings.calendar.changeTime}
                    className="rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
                  />
                  <input
                    type="time"
                    value={detailTime}
                    onChange={(e) => setDetailTime(e.target.value)}
                    aria-label={strings.calendar.changeTime}
                    className="rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
                  />
                  <button
                    type="button"
                    onClick={() => void saveDetailTime()}
                    disabled={busy || !detailDate || !detailTime}
                    className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                  >
                    {strings.calendar.saveTime}
                  </button>
                </div>
              </div>
            )}

            {confirmCancel ? (
              <div className="rounded-lg border border-red-300 bg-red-50 p-3 dark:border-red-700 dark:bg-red-950">
                <p className="font-medium text-red-900 dark:text-red-100">
                  {strings.calendar.cancelConfirmTitle}
                </p>
                <p className="mt-1 text-red-800 dark:text-red-200">
                  {strings.calendar.cancelConfirmBody}
                </p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => void doCancel()}
                    disabled={busy}
                    className="rounded-lg bg-red-600 px-4 py-2 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-50"
                  >
                    {strings.calendar.cancelConfirmYes}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmCancel(false)}
                    disabled={busy}
                    className="rounded-lg border border-slate-300 px-4 py-2 text-sm dark:border-slate-600 disabled:opacity-50"
                  >
                    {strings.calendar.cancelConfirmNo}
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => editPost(detailPost)}
                  className="rounded-lg border border-slate-300 px-4 py-2 text-sm dark:border-slate-600"
                >
                  {strings.calendar.editInComposer}
                </button>
                {canEdit && canCancelPost(detailPost).ok && (
                  <button
                    type="button"
                    onClick={() => setConfirmCancel(true)}
                    className="rounded-lg border border-red-300 px-4 py-2 text-sm text-red-700 dark:border-red-700 dark:text-red-300"
                  >
                    {strings.calendar.cancelSchedule}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setDetailId(null)}
                  className="rounded-lg border border-slate-300 px-4 py-2 text-sm dark:border-slate-600"
                >
                  {strings.calendar.close}
                </button>
              </div>
            )}
          </div>
        </Modal>
      )}

      {posts.length === 0 && (
        <EmptyState
          title={strings.empty.title}
          description={strings.empty.calendar}
          actionLabel={strings.empty.goToComposer}
          onAction={() => onNavigate("composer")}
          icon="📅"
        />
      )}
    </div>
  );
}

export function SimpleEmptyPage({
  page,
  title,
  subtitle,
  emptyText,
  icon,
  onNavigate,
  extra,
}: {
  page: PageId;
  title: string;
  subtitle: string;
  emptyText: string;
  icon: string;
  onNavigate: (p: PageId) => void;
  extra?: React.ReactNode;
}) {
  const { strings } = useSettings();
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900 dark:text-slate-100">{title}</h1>
        <p className="text-sm text-slate-500 dark:text-slate-400">{subtitle}</p>
      </div>
      {extra}
      <EmptyState
        title={strings.empty.title}
        description={emptyText}
        actionLabel={page === "inbox" || page === "media" ? undefined : strings.empty.goToComposer}
        onAction={page === "inbox" || page === "media" ? undefined : () => onNavigate("composer")}
        icon={icon}
      />
    </div>
  );
}
