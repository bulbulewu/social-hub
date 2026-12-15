// YouTube Growth — tracked-channels list (v0.2.7, Workstream C).
//
// Generic list the user can grow: NOT hardcoded to any channel. The
// first two rows are seed data only (migration 0020). Public stats
// come from the YouTube Data API key (server-side); watch hours +
// per-video subscribers gained need the channel owner's OAuth with
// the yt-analytics.readonly scope.
//
// Tables (migration 0020 — exact names, do not rename):
//   tracked_youtube_channels, youtube_growth_snapshots,
//   youtube_growth_seen_videos.
// The metrics worker fills snapshots nightly; the scheduler worker
// serves POST /growth/youtube/preview (see previewChannel).
//
// Graceful degradation: if the 0020 tables do not exist yet
// (migration not applied), loaders return { setupPending: true }
// instead of throwing, so the UI can show setup instructions.
import { supabase } from "./supabase";
import { SCHEDULER_WORKER_URL } from "./youtubeConnect";

export interface GrowthVideo {
  videoId: string;
  title: string;
  publishedAt: string;
  thumbnailUrl: string;
  url: string;
  views: number;
  views28d: number | null;
  subsGained28d: number | null;
  promoDraftPostId: string | null;
}

export interface PromoDraft {
  videoId: string;
  postId: string;
  createdAt: string;
  targets: string[];
}

export interface GrowthSnapshot {
  id: string;
  trackedChannelId: string;
  snapshotDate: string;
  subscribers: number;
  totalViews: number;
  videoCount: number;
  watchHours12m: number | null;
  subsGained28d: number | null;
  videos: GrowthVideo[];
  topVideoId: string | null;
  stuckVideoIds: string[];
  promoDrafts: PromoDraft[];
}

export interface TrackedChannel {
  id: string;
  workspaceId: string;
  channelId: string;
  handle: string | null;
  title: string | null;
  thumbnailUrl: string | null;
  ownerAccountEmail: string | null;
  socialAccountId: string | null;
  source: "connected" | "tracked";
}

/** Monetisation thresholds shown as progress bars. */
export const SUBS_GOAL = 1000;
export const WATCH_HOURS_GOAL = 4000;

/** Minimal shape of the Supabase queries used here, so tests can pass
 *  a fake client (the real client is cast with `as unknown as`,
 *  the same pattern connectedAccounts.ts uses). */
export interface GrowthDbError {
  message: string;
  code?: string;
}

export interface YouTubeGrowthDb {
  from(table: string): {
    select(columns: string): {
      eq(
        column: string,
        value: string,
      ): Promise<{ data: Record<string, unknown>[] | null; error: GrowthDbError | null }>;
      in(
        column: string,
        values: string[],
      ): Promise<{ data: Record<string, unknown>[] | null; error: GrowthDbError | null }>;
    };
    insert(
      row: Record<string, unknown>,
    ): Promise<{ data: unknown; error: GrowthDbError | null }>;
    delete(): {
      eq(column: string, value: string): Promise<{ error: GrowthDbError | null }>;
    };
  };
}

export type TrackedChannelsResult =
  | { setupPending: true; channels: [] }
  | { setupPending: false; channels: TrackedChannel[] };

export interface ChannelSnapshots {
  latest: GrowthSnapshot;
  previous: GrowthSnapshot | null;
}

export type SnapshotsResult =
  | { setupPending: true; byChannel: Record<string, ChannelSnapshots> }
  | { setupPending: false; byChannel: Record<string, ChannelSnapshots> };

/** Supabase error for a table that does not exist yet (migration
 *  0020 not applied): PostgREST "Could not find the table" (PGRST205)
 *  or Postgres "relation ... does not exist" (42P01). */
export function isMissingTableError(error: GrowthDbError | null | undefined): boolean {
  if (!error) return false;
  if (error.code === "PGRST205" || error.code === "42P01") return true;
  return /could not find the table|does not exist/i.test(error.message ?? "");
}

function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function asNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function asNullableNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function asJsonArray(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (typeof value === "string") {
    try {
      const parsed: unknown = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

export function mapTrackedChannel(row: Record<string, unknown>): TrackedChannel {
  return {
    id: asString(row.id) ?? "",
    workspaceId: asString(row.workspace_id) ?? "",
    channelId: asString(row.channel_id) ?? "",
    handle: asString(row.handle),
    title: asString(row.title),
    thumbnailUrl: asString(row.thumbnail_url),
    ownerAccountEmail: asString(row.owner_account_email),
    socialAccountId: asString(row.social_account_id),
    source: row.source === "connected" ? "connected" : "tracked",
  };
}

export function mapGrowthSnapshot(row: Record<string, unknown>): GrowthSnapshot {
  const videos = asJsonArray(row.videos).map((v) => {
    const video = (v ?? {}) as Record<string, unknown>;
    return {
      videoId: asString(video.videoId) ?? "",
      title: asString(video.title) ?? "",
      publishedAt: asString(video.publishedAt) ?? "",
      thumbnailUrl: asString(video.thumbnailUrl) ?? "",
      url: asString(video.url) ?? "",
      views: asNumber(video.views),
      views28d: asNullableNumber(video.views28d),
      subsGained28d: asNullableNumber(video.subsGained28d),
      promoDraftPostId: asString(video.promoDraftPostId),
    } satisfies GrowthVideo;
  });
  const promoDrafts = asJsonArray(row.promo_drafts).map((d) => {
    const draft = (d ?? {}) as Record<string, unknown>;
    return {
      videoId: asString(draft.videoId) ?? "",
      postId: asString(draft.postId) ?? "",
      createdAt: asString(draft.createdAt) ?? "",
      targets: asJsonArray(draft.targets).filter(
        (t): t is string => typeof t === "string",
      ),
    } satisfies PromoDraft;
  });
  return {
    id: asString(row.id) ?? "",
    trackedChannelId: asString(row.tracked_channel_id) ?? "",
    snapshotDate: asString(row.snapshot_date) ?? "",
    subscribers: asNumber(row.subscribers),
    totalViews: asNumber(row.total_views),
    videoCount: asNumber(row.video_count),
    watchHours12m: asNullableNumber(row.watch_hours_12m),
    subsGained28d: asNullableNumber(row.subs_gained_28d),
    videos,
    topVideoId: asString(row.top_video_id),
    stuckVideoIds: asJsonArray(row.stuck_video_ids).filter(
      (v): v is string => typeof v === "string",
    ),
    promoDrafts,
  };
}

/** Load the tracked channels for one workspace. Returns
 *  { setupPending: true } when the 0020 tables do not exist yet. */
export async function loadTrackedChannels(
  db: YouTubeGrowthDb,
  workspaceId: string,
): Promise<TrackedChannelsResult> {
  const { data, error } = await db
    .from("tracked_youtube_channels")
    .select("*")
    .eq("workspace_id", workspaceId);
  if (error) {
    if (isMissingTableError(error)) return { setupPending: true, channels: [] };
    throw new Error(error.message);
  }
  return {
    setupPending: false,
    channels: (data ?? []).map(mapTrackedChannel),
  };
}

/** Load the latest snapshot + the previous one per channel (for trend
 *  deltas). Rows arrive newest-first by snapshot_date; grouping is
 *  done here so the query needs no per-channel round trip. */
export async function loadLatestSnapshots(
  db: YouTubeGrowthDb,
  channelIds: string[],
): Promise<SnapshotsResult> {
  if (channelIds.length === 0) return { setupPending: false, byChannel: {} };
  const { data, error } = await db
    .from("youtube_growth_snapshots")
    .select("*")
    .in("tracked_channel_id", channelIds);
  if (error) {
    if (isMissingTableError(error)) return { setupPending: true, byChannel: {} };
    throw new Error(error.message);
  }
  const rows = (data ?? []).map(mapGrowthSnapshot);
  rows.sort((a, b) => b.snapshotDate.localeCompare(a.snapshotDate));
  const byChannel: Record<string, ChannelSnapshots> = {};
  for (const row of rows) {
    const existing = byChannel[row.trackedChannelId];
    if (!existing) byChannel[row.trackedChannelId] = { latest: row, previous: null };
    else if (!existing.previous) existing.previous = row;
  }
  return { setupPending: false, byChannel };
}

// ---------------------------------------------------------------------------
// Add-channel input parsing
// ---------------------------------------------------------------------------

export type ParsedChannelInput =
  | { kind: "handle"; value: string }
  | { kind: "channelId"; value: string };

const CHANNEL_ID_RE = /^UC[A-Za-z0-9_-]{22}$/;
const HANDLE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{2,29}$/;

/** Accept @handle, a bare handle, youtube.com/@handle,
 *  youtube.com/channel/UC..., or a raw UC... id. Returns null for
 *  anything else (empty text, other sites, /c/ or /user/ paths). */
export function parseChannelInput(input: string): ParsedChannelInput | null {
  const raw = input.trim();
  if (!raw) return null;
  const withoutQuery = raw.split(/[?#]/)[0].replace(/\/+$/, "");
  const channelUrl = withoutQuery.match(
    /^(?:https?:\/\/)?(?:www\.|m\.)?youtube\.com\/channel\/(UC[A-Za-z0-9_-]{22})$/,
  );
  if (channelUrl) return { kind: "channelId", value: channelUrl[1] };
  const handleUrl = withoutQuery.match(
    /^(?:https?:\/\/)?(?:www\.|m\.)?youtube\.com\/@([A-Za-z0-9._-]{2,30})$/,
  );
  if (handleUrl) return { kind: "handle", value: handleUrl[1] };
  if (CHANNEL_ID_RE.test(withoutQuery))
    return { kind: "channelId", value: withoutQuery };
  const bare = withoutQuery.startsWith("@") ? withoutQuery.slice(1) : withoutQuery;
  if (!withoutQuery.includes("/") && !withoutQuery.includes(" ") && HANDLE_RE.test(bare))
    return { kind: "handle", value: bare };
  return null;
}

// ---------------------------------------------------------------------------
// Preview endpoint (scheduler worker)
// ---------------------------------------------------------------------------

export interface ChannelPreview {
  channelId: string;
  handle: string | null;
  title: string;
  thumbnailUrl: string | null;
  subscribers: number;
  totalViews: number;
  videoCount: number;
}

export type PreviewResult =
  | { ok: true; preview: ChannelPreview }
  | { ok: false; error: string };

export interface PreviewDeps {
  fetchFn?: typeof fetch;
  getAccessToken?: () => Promise<string | null>;
}

async function defaultGetAccessToken(): Promise<string | null> {
  if (!supabase) return null;
  const { data } = await supabase.auth.getSession();
  return data.session?.access_token ?? null;
}

/** POST /growth/youtube/preview — same JWT pattern as POST
 *  /oauth/youtube/callback. The endpoint may not be deployed yet;
 *  callers must fall back to the typed input, never crash. */
export async function previewChannel(
  workspaceId: string,
  input: string,
  deps: PreviewDeps = {},
): Promise<PreviewResult> {
  const fetchFn = deps.fetchFn ?? globalThis.fetch;
  const getAccessToken = deps.getAccessToken ?? defaultGetAccessToken;
  const accessToken = await getAccessToken();
  if (!accessToken) return { ok: false, error: "signin" };
  let res: Response;
  try {
    res = await fetchFn(`${SCHEDULER_WORKER_URL}/growth/youtube/preview`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({ workspaceId, input }),
    });
  } catch {
    return { ok: false, error: "network" };
  }
  const body = (await res.json().catch(() => ({}))) as {
    channelId?: string;
    handle?: string;
    title?: string;
    thumbnailUrl?: string;
    subscribers?: number;
    totalViews?: number;
    videoCount?: number;
    error?: string;
  };
  if (!res.ok) return { ok: false, error: body.error ?? `http-${res.status}` };
  if (!body.channelId || !body.title) return { ok: false, error: "invalid" };
  return {
    ok: true,
    preview: {
      channelId: body.channelId,
      handle: body.handle ?? null,
      title: body.title,
      thumbnailUrl: body.thumbnailUrl ?? null,
      subscribers: typeof body.subscribers === "number" ? body.subscribers : 0,
      totalViews: typeof body.totalViews === "number" ? body.totalViews : 0,
      videoCount: typeof body.videoCount === "number" ? body.videoCount : 0,
    },
  };
}

// ---------------------------------------------------------------------------
// Add / remove
// ---------------------------------------------------------------------------

export type AddChannelResult =
  | { ok: true }
  | { ok: false; error: string; setupPending?: boolean; duplicate?: boolean };

/** Normalize a handle for duplicate comparison (@Handle == handle). */
export function normalizeChannelHandle(handle: string | null | undefined): string {
  return (handle ?? "").trim().replace(/^@/, "").toLowerCase();
}

/**
 * Is this channel already tracked in the workspace? Matches by
 * channel id OR normalized handle, so adding @handle after the
 * channel id (or the reverse) is caught before any insert.
 */
export function findDuplicateChannel(
  channels: TrackedChannel[],
  candidate: { channelId?: string | null; handle?: string | null },
): TrackedChannel | null {
  const handle = normalizeChannelHandle(candidate.handle);
  return (
    channels.find(
      (c) =>
        (candidate.channelId && c.channelId === candidate.channelId) ||
        (handle && normalizeChannelHandle(c.handle) === handle) ||
        (handle && normalizeChannelHandle(c.channelId) === handle),
    ) ?? null
  );
}

/** Insert a tracked-channel row (source 'tracked'). Callers pass the
 *  preview when the endpoint resolved, or the parsed typed input when
 *  it did not — for a handle-only fallback the channel_id holds the
 *  handle itself and the nightly metrics run resolves it. */
export async function addTrackedChannel(
  db: YouTubeGrowthDb,
  workspaceId: string,
  channel: { channelId: string; handle: string | null; title?: string | null; thumbnailUrl?: string | null },
): Promise<AddChannelResult> {
  const { error } = await db.from("tracked_youtube_channels").insert({
    workspace_id: workspaceId,
    channel_id: channel.channelId,
    handle: channel.handle,
    title: channel.title ?? null,
    thumbnail_url: channel.thumbnailUrl ?? null,
    owner_account_email: null,
    social_account_id: null,
    source: "tracked",
  });
  if (error) {
    if (isMissingTableError(error))
      return { ok: false, error: error.message, setupPending: true };
    // Unique (workspace_id, channel_id) violation: already tracked.
    if (error.code === "23505" || /duplicate key|unique/i.test(error.message)) {
      return { ok: false, error: error.message, duplicate: true };
    }
    return { ok: false, error: error.message };
  }
  return { ok: true };
}

export async function removeTrackedChannel(
  db: YouTubeGrowthDb,
  id: string,
): Promise<{ ok: boolean; error?: string }> {
  const { error } = await db.from("tracked_youtube_channels").delete().eq("id", id);
  if (error) return { ok: false, error: error.message };
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Snapshot math (pure — shared by the component and its tests)
// ---------------------------------------------------------------------------

/** Subs/views delta vs the previous snapshot (null when there is no
 *  previous snapshot to compare with). */
export function trendDelta(
  latest: GrowthSnapshot,
  previous: GrowthSnapshot | null,
): { subsDelta: number | null; viewsDelta: number | null } {
  if (!previous) return { subsDelta: null, viewsDelta: null };
  return {
    subsDelta: latest.subscribers - previous.subscribers,
    viewsDelta: latest.totalViews - previous.totalViews,
  };
}

/** Top video: most subscribers gained in 28 days when that data
 *  exists, else most lifetime views. */
export function topVideo(snapshot: GrowthSnapshot): GrowthVideo | null {
  if (snapshot.videos.length === 0) return null;
  const withSubs = snapshot.videos.filter((v) => v.subsGained28d !== null);
  const pool = withSubs.length > 0 ? withSubs : snapshot.videos;
  return pool.reduce((best, v) => {
    const bestScore = best.subsGained28d ?? best.views;
    const score = v.subsGained28d ?? v.views;
    return score > bestScore ? v : best;
  });
}

/** "Stuck" (contract): among videos published in the last 90 days
 *  (min 3), lifetime views < 50% of their median. */
export function computeStuckVideos(
  videos: GrowthVideo[],
  now: Date = new Date(),
): GrowthVideo[] {
  const cutoff = now.getTime() - 90 * 24 * 60 * 60 * 1000;
  const recent = videos.filter(
    (v) => v.publishedAt && new Date(v.publishedAt).getTime() >= cutoff,
  );
  if (recent.length < 3) return [];
  const sorted = [...recent].sort((a, b) => a.views - b.views);
  const mid = Math.floor(sorted.length / 2);
  const median =
    sorted.length % 2 === 1
      ? sorted[mid].views
      : (sorted[mid - 1].views + sorted[mid].views) / 2;
  return recent.filter((v) => v.views < median / 2);
}

/** Stuck videos for a snapshot: the stored stuck_video_ids when the
 *  metrics run filled them, else computed from the video list. */
export function stuckVideosForSnapshot(
  snapshot: GrowthSnapshot,
  now: Date = new Date(),
): GrowthVideo[] {
  if (snapshot.stuckVideoIds.length > 0) {
    const byId = new Map(snapshot.videos.map((v) => [v.videoId, v]));
    return snapshot.stuckVideoIds
      .map((id) => byId.get(id))
      .filter((v): v is GrowthVideo => v !== undefined);
  }
  return computeStuckVideos(snapshot.videos, now);
}

// ---------------------------------------------------------------------------
// Demo fixtures (demo mode only — clearly labelled "demo" in the UI)
// ---------------------------------------------------------------------------

export interface DemoGrowthData {
  channels: TrackedChannel[];
  snapshots: Record<string, ChannelSnapshots>;
}

function demoVideo(
  videoId: string,
  title: string,
  publishedAt: string,
  views: number,
  views28d: number | null,
  subsGained28d: number | null,
): GrowthVideo {
  return {
    videoId,
    title,
    publishedAt,
    thumbnailUrl: "",
    url: `https://www.youtube.com/watch?v=${videoId}`,
    views,
    views28d,
    subsGained28d,
    promoDraftPostId: null,
  };
}

export function demoGrowthFixtures(): DemoGrowthData {
  const mojar: TrackedChannel = {
    id: "demo-mojar-dhamaka",
    workspaceId: "demo",
    channelId: "UCGkuJE7TbPfMEsiwfAQOTuQ",
    handle: "mojar_dhamaka",
    title: "মজার ধামাকা",
    thumbnailUrl: null,
    ownerAccountEmail: "vo3bulbul03@gmail.com",
    socialAccountId: "demo-youtube-account",
    source: "connected",
  };
  const deen: TrackedChannel = {
    id: "demo-voiceofdeen",
    workspaceId: "demo",
    channelId: "UC0yNmCu6sbwCTj2LHKD_WMA",
    handle: "VoiceofDeenDastaan",
    title: "VoiceofDeenDastaan",
    thumbnailUrl: null,
    ownerAccountEmail: "rafiytauto@gmail.com",
    socialAccountId: null,
    source: "tracked",
  };
  const mojarVideos = [
    demoVideo("demo-v1", "শীতের গোসল যুদ্ধ", "2026-12-05T10:00:00Z", 1200, 1100, 18),
    demoVideo("demo-v2", "চার্জার যুদ্ধ", "2026-12-03T10:00:00Z", 950, 800, 11),
    demoVideo("demo-v3", "রফিকের 'আমি সব পারি'", "2026-12-01T10:00:00Z", 300, 250, 2),
    demoVideo("demo-v4", "টিভি ঠিক করতে গিয়ে কাণ্ড", "2026-11-28T10:00:00Z", 2100, 150, 1),
  ];
  const deenVideos = [
    demoVideo("demo-v5", "দাস্তান: প্রথম পর্ব", "2026-12-04T10:00:00Z", 420, 380, 6),
    demoVideo("demo-v6", "দাস্তান: দ্বিতীয় পর্ব", "2026-12-02T10:00:00Z", 180, 150, 1),
    demoVideo("demo-v7", "দাস্তান: তৃতীয় পর্ব", "2026-11-29T10:00:00Z", 640, 90, 0),
  ];
  const mojarLatest: GrowthSnapshot = {
    id: "demo-snap-mojar-2",
    trackedChannelId: mojar.id,
    snapshotDate: "2026-12-05",
    subscribers: 312,
    totalViews: 5400,
    videoCount: 12,
    watchHours12m: 2350,
    subsGained28d: 42,
    videos: mojarVideos,
    topVideoId: "demo-v1",
    stuckVideoIds: ["demo-v3"],
    promoDrafts: [
      {
        videoId: "demo-v1",
        postId: "demo-post-1",
        createdAt: "2026-12-05T11:00:00Z",
        targets: ["facebook", "youtube"],
      },
    ],
  };
  const mojarPrevious: GrowthSnapshot = {
    ...mojarLatest,
    id: "demo-snap-mojar-1",
    snapshotDate: "2026-11-28",
    subscribers: 270,
    totalViews: 4300,
    watchHours12m: 2100,
    subsGained28d: 30,
  };
  const deenLatest: GrowthSnapshot = {
    id: "demo-snap-deen-2",
    trackedChannelId: deen.id,
    snapshotDate: "2026-12-05",
    subscribers: 148,
    totalViews: 1900,
    videoCount: 7,
    watchHours12m: null,
    subsGained28d: null,
    videos: deenVideos,
    topVideoId: "demo-v5",
    stuckVideoIds: [],
    promoDrafts: [],
  };
  const deenPrevious: GrowthSnapshot = {
    ...deenLatest,
    id: "demo-snap-deen-1",
    snapshotDate: "2026-11-28",
    subscribers: 141,
    totalViews: 1500,
    subsGained28d: null,
  };
  return {
    channels: [mojar, deen],
    snapshots: {
      [mojar.id]: { latest: mojarLatest, previous: mojarPrevious },
      [deen.id]: { latest: deenLatest, previous: deenPrevious },
    },
  };
}
