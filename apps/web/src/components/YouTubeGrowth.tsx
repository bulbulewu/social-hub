// YouTube Growth section (v0.2.7, Workstream C) — a GENERIC
// tracked-channels list the user can grow, rendered on the Dashboard.
// Stats come from nightly snapshots (youtube_growth_snapshots);
// watch hours need the channel owner's OAuth with the
// yt-analytics.readonly scope, so a missing value is shown as a
// "connect owner account" state — NEVER a fake number.
import { useCallback, useEffect, useState } from "react";
import { useAuth } from "../lib/auth";
import { useSettings } from "../lib/settings";
import { isSupabaseConfigured, supabase } from "../lib/supabase";
import type { PageId } from "../lib/pages";
import { writeAuditLog } from "../lib/audit";
import {
  fillConfirmation,
  metaCardState,
  type MetaStatus,
} from "../lib/metaStatus";
import {
  SUBS_GOAL,
  WATCH_HOURS_GOAL,
  addTrackedChannel,
  demoGrowthFixtures,
  findDuplicateChannel,
  loadLatestSnapshots,
  loadTrackedChannels,
  parseChannelInput,
  previewChannel,
  removeTrackedChannel,
  stuckVideosForSnapshot,
  topVideo,
  trendDelta,
  type ChannelPreview,
  type ChannelSnapshots,
  type TrackedChannel,
  type YouTubeGrowthDb,
} from "../lib/youtubeGrowth";

function formatNumber(value: number): string {
  return value.toLocaleString("en-US");
}

function formatDelta(value: number | null): string {
  if (value === null) return "—";
  return `${value >= 0 ? "+" : "−"}${formatNumber(Math.abs(value))}`;
}

function progressPercent(value: number, goal: number): number {
  return Math.max(0, Math.min(100, (value / goal) * 100));
}

function ProgressBar({
  label,
  value,
  goal,
  display,
}: {
  label: string;
  value: number;
  goal: number;
  display: string;
}) {
  const pct = progressPercent(value, goal);
  return (
    <div>
      <div className="flex items-baseline justify-between gap-2 text-xs">
        <span className="text-slate-600 dark:text-slate-300">{label}</span>
        <span className="font-medium text-slate-700 dark:text-slate-200">{display}</span>
      </div>
      <div
        className="mt-1 h-2 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-700"
        role="progressbar"
        aria-valuenow={Math.round(pct)}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <div className="h-full bg-blue-600" style={{ width: `${Math.max(2, pct)}%` }} />
      </div>
    </div>
  );
}

export function YouTubeGrowth({
  onNavigate,
  metaStatus,
  metaLoading,
}: {
  onNavigate: (p: PageId) => void;
  /** This workspace's real Meta status (from Dashboard's
   *  useMetaStatus) so the Facebook Page card below reflects the
   *  actual per-workspace connection, never a hardcoded reason. */
  metaStatus: MetaStatus | null;
  metaLoading: boolean;
}) {
  const { strings } = useSettings();
  const t = strings.growth;
  const { mode, currentWorkspace, user } = useAuth();
  const isDemo = mode === "demo";

  const [loading, setLoading] = useState(!isDemo);
  const [setupPending, setSetupPending] = useState(false);
  const [channels, setChannels] = useState<TrackedChannel[]>([]);
  const [snapshots, setSnapshots] = useState<Record<string, ChannelSnapshots>>({});

  const [input, setInput] = useState("");
  const [resolving, setResolving] = useState(false);
  const [preview, setPreview] = useState<ChannelPreview | null>(null);
  const [notice, setNotice] = useState("");
  const [removingId, setRemovingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (isDemo) {
      const fixtures = demoGrowthFixtures();
      setChannels(fixtures.channels);
      setSnapshots(fixtures.snapshots);
      setSetupPending(false);
      setLoading(false);
      return;
    }
    if (!isSupabaseConfigured || !supabase || !currentWorkspace) {
      setChannels([]);
      setSnapshots({});
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const db = supabase as unknown as YouTubeGrowthDb;
      const tracked = await loadTrackedChannels(db, currentWorkspace.id);
      if (tracked.setupPending) {
        setSetupPending(true);
        setChannels([]);
        setSnapshots({});
        return;
      }
      setSetupPending(false);
      setChannels(tracked.channels);
      const snaps = await loadLatestSnapshots(
        db,
        tracked.channels.map((c) => c.id),
      );
      if (snaps.setupPending) setSetupPending(true);
      else setSnapshots(snaps.byChannel);
    } catch {
      // A failed load leaves the section empty rather than crashing
      // the Dashboard; the add form below still works.
      setChannels([]);
      setSnapshots({});
    } finally {
      setLoading(false);
    }
  }, [isDemo, currentWorkspace]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleAdd = async () => {
    const parsed = parseChannelInput(input);
    if (!parsed) {
      setNotice(t.invalidInput);
      return;
    }
    setNotice("");
    setPreview(null);
    // Duplicate handle/channel in THIS workspace: say so, add nothing.
    const duplicate = findDuplicateChannel(channels, {
      channelId: parsed.kind === "channelId" ? parsed.value : null,
      handle: parsed.kind === "handle" ? parsed.value : null,
    });
    if (duplicate) {
      setNotice(strings.phase3.growthAlreadyAdded);
      return;
    }
    if (isDemo || !currentWorkspace) {
      // Demo mode (or no workspace): no live endpoint or database —
      // add locally from what the user typed.
      const demoChannel: TrackedChannel = {
        id: `demo-added-${Date.now()}`,
        workspaceId: currentWorkspace?.id ?? "demo",
        channelId: parsed.kind === "channelId" ? parsed.value : parsed.value,
        handle: parsed.kind === "handle" ? parsed.value : null,
        title: parsed.kind === "handle" ? `@${parsed.value}` : parsed.value,
        thumbnailUrl: null,
        ownerAccountEmail: null,
        socialAccountId: null,
        source: "tracked",
      };
      setChannels((prev) => [...prev, demoChannel]);
      setInput("");
      setNotice(t.previewFailedNote);
      return;
    }
    setResolving(true);
    try {
      const result = await previewChannel(currentWorkspace.id, input.trim());
      if (result.ok) {
        if (
          findDuplicateChannel(channels, {
            channelId: result.preview.channelId,
            handle: result.preview.handle,
          })
        ) {
          setNotice(strings.phase3.growthAlreadyAdded);
          return;
        }
        // Show the resolved title/stats before confirming.
        setPreview(result.preview);
        return;
      }
      // Endpoint not deployed (or unreachable): fall back to the
      // typed input — the nightly metrics run resolves/fills
      // title + stats later. Never crash on endpoint failure.
      const fallback = await addTrackedChannel(
        supabase as unknown as YouTubeGrowthDb,
        currentWorkspace.id,
        {
          channelId:
            parsed.kind === "channelId" ? parsed.value : parsed.value,
          handle: parsed.kind === "handle" ? parsed.value : null,
        },
      );
      if (fallback.ok) {
        setInput("");
        setNotice(t.previewFailedNote);
        await load();
      } else if (fallback.setupPending) {
        setSetupPending(true);
      } else if (fallback.duplicate) {
        setNotice(strings.phase3.growthAlreadyAdded);
      } else {
        setNotice(t.addFailed);
      }
    } finally {
      setResolving(false);
    }
  };

  const handleConfirmPreview = async () => {
    if (!preview || !currentWorkspace || !supabase) return;
    setResolving(true);
    try {
      const result = await addTrackedChannel(
        supabase as unknown as YouTubeGrowthDb,
        currentWorkspace.id,
        {
          channelId: preview.channelId,
          handle: preview.handle,
          title: preview.title,
          thumbnailUrl: preview.thumbnailUrl,
        },
      );
      if (result.ok) {
        if (user) {
          void writeAuditLog({
            workspaceId: currentWorkspace.id,
            actorUserId: user.id,
            actorDisplay: user.displayName || user.email,
            action: "youtube.channel_added",
            entityType: "youtube_channel",
            entityId: preview.channelId,
            platform: "youtube",
            accountName: preview.title,
            accountId: preview.channelId,
          });
        }
        setPreview(null);
        setInput("");
        setNotice("");
        await load();
      } else if (result.setupPending) {
        setSetupPending(true);
      } else if (result.duplicate) {
        setNotice(strings.phase3.growthAlreadyAdded);
      } else {
        setNotice(t.addFailed);
      }
    } finally {
      setResolving(false);
    }
  };

  const handleRemove = async (channel: TrackedChannel) => {
    if (!window.confirm(t.removeConfirm)) return;
    if (isDemo) {
      setChannels((prev) => prev.filter((c) => c.id !== channel.id));
      setSnapshots((prev) => {
        const next = { ...prev };
        delete next[channel.id];
        return next;
      });
      return;
    }
    if (!supabase) return;
    setRemovingId(channel.id);
    try {
      const result = await removeTrackedChannel(
        supabase as unknown as YouTubeGrowthDb,
        channel.id,
      );
      if (result.ok) {
        if (user && currentWorkspace) {
          void writeAuditLog({
            workspaceId: currentWorkspace.id,
            actorUserId: user.id,
            actorDisplay: user.displayName || user.email,
            action: "youtube.channel_removed",
            entityType: "youtube_channel",
            entityId: channel.channelId,
            platform: "youtube",
            accountName: channel.title,
            accountId: channel.channelId,
          });
        }
        await load();
      }
      else setNotice(t.removeFailed);
    } finally {
      setRemovingId(null);
    }
  };

  /** Owner-connect hint for a channel whose watch hours are unknown
   *  (null): re-connect wording for an already-connected channel
   *  whose token predates the Analytics scope, the named owner
   *  account when known, else a generic hint. */
  const ownerHint = (channel: TrackedChannel): string => {
    if (channel.source === "connected" || channel.socialAccountId) {
      return t.reconnectAnalytics;
    }
    if (channel.ownerAccountEmail) {
      return t.connectOwnerNamed.replace("{email}", channel.ownerAccountEmail);
    }
    return t.connectOwnerGeneric;
  };

  return (
    <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
      <div>
        <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
          {t.title}
          {isDemo && (
            <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800 dark:bg-amber-900 dark:text-amber-200">
              {strings.demoDataLabel}
            </span>
          )}
        </h2>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">{t.subtitle}</p>
      </div>

      {setupPending ? (
        <div className="rounded-lg border border-amber-300 bg-amber-50 p-4 dark:border-amber-800 dark:bg-amber-950">
          <p className="text-sm font-medium text-amber-900 dark:text-amber-100">
            {t.setupPendingTitle}
          </p>
          <p className="mt-1 text-sm text-amber-800 dark:text-amber-200">
            {t.setupPendingBody}
          </p>
        </div>
      ) : (
        <>
          {loading ? (
            <p className="text-sm text-slate-500 dark:text-slate-400">{t.loading}</p>
          ) : channels.length === 0 ? (
            <p className="text-sm text-slate-500 dark:text-slate-400">{t.noChannels}</p>
          ) : (
            <ul className="space-y-4">
              {channels.map((channel) => {
                const snap = snapshots[channel.id] ?? null;
                const latest = snap?.latest ?? null;
                const delta = latest ? trendDelta(latest, snap?.previous ?? null) : null;
                const top = latest ? topVideo(latest) : null;
                const stuck = latest ? stuckVideosForSnapshot(latest) : [];
                const hasPromo = (latest?.promoDrafts.length ?? 0) > 0;
                return (
                  <li
                    key={channel.id}
                    className="rounded-xl border border-slate-200 p-4 dark:border-slate-700"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-3">
                        {channel.thumbnailUrl ? (
                          <img
                            src={channel.thumbnailUrl}
                            alt=""
                            className="h-10 w-10 shrink-0 rounded-full object-cover"
                          />
                        ) : (
                          <span
                            aria-hidden="true"
                            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-red-100 text-lg dark:bg-red-950"
                          >
                            ▶
                          </span>
                        )}
                        <div className="min-w-0">
                          <p className="truncate font-semibold text-slate-900 dark:text-slate-100">
                            {channel.title ?? channel.channelId}
                          </p>
                          {channel.handle && (
                            <p className="truncate text-xs text-slate-500 dark:text-slate-400">
                              @{channel.handle}
                            </p>
                          )}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleRemove(channel)}
                        disabled={removingId === channel.id}
                        className="shrink-0 rounded-lg border border-slate-300 px-3 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-600 dark:text-slate-300 dark:hover:bg-slate-800"
                      >
                        {t.removeButton}
                      </button>
                    </div>

                    {latest ? (
                      <div className="mt-3 space-y-3">
                        <div className="grid grid-cols-3 gap-2 text-center">
                          <div>
                            <p className="text-lg font-bold text-slate-900 dark:text-slate-100">
                              {formatNumber(latest.subscribers)}
                            </p>
                            <p className="text-xs text-slate-500 dark:text-slate-400">
                              {t.subscribers}
                            </p>
                          </div>
                          <div>
                            <p className="text-lg font-bold text-slate-900 dark:text-slate-100">
                              {formatNumber(latest.totalViews)}
                            </p>
                            <p className="text-xs text-slate-500 dark:text-slate-400">
                              {t.totalViews}
                            </p>
                          </div>
                          <div>
                            <p className="text-lg font-bold text-slate-900 dark:text-slate-100">
                              {formatNumber(latest.videoCount)}
                            </p>
                            <p className="text-xs text-slate-500 dark:text-slate-400">
                              {t.videoCount}
                            </p>
                          </div>
                        </div>
                        <ProgressBar
                          label={t.subsGoalLabel}
                          value={latest.subscribers}
                          goal={SUBS_GOAL}
                          display={`${formatNumber(latest.subscribers)} / ${formatNumber(SUBS_GOAL)}`}
                        />
                        {latest.watchHours12m !== null ? (
                          <ProgressBar
                            label={t.hoursGoalLabel}
                            value={latest.watchHours12m}
                            goal={WATCH_HOURS_GOAL}
                            display={`${formatNumber(latest.watchHours12m)} / ${formatNumber(WATCH_HOURS_GOAL)}`}
                          />
                        ) : (
                          <p className="text-xs text-slate-500 dark:text-slate-400">
                            {t.watchHours}: — · {ownerHint(channel)} {strings.phase3.growthWatchHoursScope}
                          </p>
                        )}

                        {latest.videos.length > 0 && (
                          <ul className="space-y-1 text-sm">
                            {latest.videos.map((video) => (
                              <li
                                key={video.videoId}
                                className="flex items-baseline justify-between gap-2"
                              >
                                <a
                                  href={video.url}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="min-w-0 truncate text-slate-700 hover:underline dark:text-slate-200"
                                >
                                  {video.title}
                                </a>
                                <span className="shrink-0 text-xs text-slate-500 dark:text-slate-400">
                                  {formatNumber(video.views)} · {t.views28d}{" "}
                                  {video.views28d !== null
                                    ? formatNumber(video.views28d)
                                    : "—"}{" "}
                                  · {t.subsGained28d}{" "}
                                  {video.subsGained28d !== null
                                    ? formatNumber(video.subsGained28d)
                                    : "—"}
                                </span>
                              </li>
                            ))}
                          </ul>
                        )}

                        <div className="rounded-lg bg-slate-50 p-3 dark:bg-slate-800">
                          <p className="text-xs font-medium text-slate-700 dark:text-slate-200">
                            {t.weeklyReport}
                          </p>
                          <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">
                            {t.topVideo}: {top ? top.title : "—"}
                          </p>
                          <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">
                            {t.trendSubs}: {formatDelta(delta?.subsDelta ?? null)} ·{" "}
                            {t.trendViews}: {formatDelta(delta?.viewsDelta ?? null)}
                          </p>
                          <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">
                            {t.stuckVideos}:{" "}
                            {stuck.length > 0
                              ? stuck.map((v) => v.title).join(", ")
                              : t.noStuckVideos}
                          </p>
                          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                            {t.stuckNote}
                          </p>
                          {hasPromo && (
                            <p className="mt-2 text-xs">
                              <span className="text-slate-600 dark:text-slate-300">
                                {t.promoDrafts} ·{" "}
                              </span>
                              <button
                                type="button"
                                onClick={() => onNavigate("composer")}
                                className="font-medium text-blue-600 hover:underline dark:text-blue-400"
                              >
                                {t.viewDrafts}
                              </button>
                            </p>
                          )}
                        </div>
                      </div>
                    ) : (
                      <div className="mt-3 space-y-2">
                        <p className="text-sm text-slate-500 dark:text-slate-400">
                          {t.noSnapshot}
                        </p>
                        <p className="text-xs text-slate-500 dark:text-slate-400">
                          {ownerHint(channel)} {strings.phase3.growthWatchHoursScope}
                        </p>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}

          {/* Add-channel form */}
          <div className="flex flex-col gap-2 sm:flex-row">
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder={t.addPlaceholder}
              aria-label={t.addPlaceholder}
              className="min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
            />
            <button
              type="button"
              onClick={() => void handleAdd()}
              disabled={resolving || !input.trim()}
              className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-slate-300 dark:disabled:bg-slate-700"
            >
              {t.addButton}
            </button>
          </div>

          {preview && (
            <div className="rounded-lg border border-blue-300 bg-blue-50 p-4 dark:border-blue-800 dark:bg-blue-950">
              <p className="font-semibold text-slate-900 dark:text-slate-100">
                {preview.title}
              </p>
              {preview.handle && (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {preview.handle.startsWith("@") ? preview.handle : `@${preview.handle}`}
                </p>
              )}
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {strings.phase3.growthChannelId}: {preview.channelId}
              </p>
              <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
                {t.subscribers}: {formatNumber(preview.subscribers)} · {t.totalViews}:{" "}
                {formatNumber(preview.totalViews)} · {t.videoCount}:{" "}
                {formatNumber(preview.videoCount)}
              </p>
              <div className="mt-3 flex gap-2">
                <button
                  type="button"
                  onClick={() => void handleConfirmPreview()}
                  disabled={resolving}
                  className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                >
                  {t.confirmAdd}
                </button>
                <button
                  type="button"
                  onClick={() => setPreview(null)}
                  className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  {t.cancel}
                </button>
              </div>
            </div>
          )}

          {notice && (
            <p className="text-sm text-slate-600 dark:text-slate-300">{notice}</p>
          )}

          {/* Facebook Page — real per-workspace connection state. */}
          <div className="rounded-xl border border-slate-200 p-4 dark:border-slate-700">
            <p className="font-semibold text-slate-900 dark:text-slate-100">
              {t.facebookTitle}
            </p>
            <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
              {(() => {
                const fb = metaCardState("facebook", metaStatus);
                if (fb.kind === "connected") {
                  return fillConfirmation(
                    fb.live ? t.facebookConnectedLive : t.facebookConnected,
                    {
                      name: fb.displayName ?? t.facebookTitle,
                      id: fb.externalAccountId ?? "—",
                    },
                  );
                }
                if (fb.kind === "legacy") {
                  return fillConfirmation(t.facebookLegacy, {
                    name: fb.displayName ?? t.facebookTitle,
                    id: fb.externalAccountId ?? "—",
                  });
                }
                if (fb.kind === "unknown" && metaLoading) return t.loading;
                return t.facebookNotConnected;
              })()}
            </p>
          </div>
        </>
      )}
    </section>
  );
}
