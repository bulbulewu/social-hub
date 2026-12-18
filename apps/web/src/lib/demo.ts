// Demo data — used ONLY when Supabase is not configured (demo mode).
// Everything here is clearly labelled "demo" in the UI and lives only in
// this browser's localStorage. Nothing here is a real account, post or user.

export interface DemoUser {
  id: string;
  email: string;
  displayName: string;
}

export interface DemoWorkspace {
  id: string;
  name: string;
  role: "owner" | "editor" | "approver" | "viewer";
  /**
   * Phase 11 evergreen master toggle (workspaces.evergreen_paused,
   * migration 0011): when true, no evergreen post in this workspace
   * is recycled, whatever the per-post setting says.
   */
  evergreenPaused?: boolean;
  /** Phase 11 kill switch: true = all scheduled publishing paused. */
  publishingPaused?: boolean;
}

export interface DemoMember {
  id: string;
  email: string;
  role: "owner" | "editor" | "approver" | "viewer";
  status: "active" | "invited";
}

import type { YouTubePrivacy } from "@social-hub/providers";

export interface PostMediaItem {
  id: string;
  name: string;
  kind: "image" | "video";
  size: number;
  /** Demo mode: data URL stored in localStorage. Live mode: unused. */
  dataUrl?: string;
  /** Live mode: Supabase Storage path (bucket "media"). */
  storagePath?: string;
  /**
   * Live mode: public URL of the file in the "media" bucket
   * (`${SUPABASE_URL}/storage/v1/object/public/media/${storagePath}`).
   * The scheduler Worker fetches the video bytes from this URL, so it
   * must be stored with the item — a `storagePath` alone is not
   * fetchable (bug 2026-12-01: every real publish died with
   * "could not fetch video bytes from media URL").
   */
  url?: string;
}

export type PostStatus =
  | "draft"
  | "pending_approval"
  | "scheduled"
  | "published"
  | "failed";

export type PostTargetStatus = "pending" | "published" | "failed";

/**
 * One (post, platform) row — the local shape of the `post_targets` table
 * (backend/supabase/migrations/0001_init.sql). In demo mode there are no
 * connected social accounts, so the target carries the platform id
 * directly; live mode also stores the social_account_id.
 */
export interface PostTarget {
  id: string;
  postId: string;
  platform: DemoPlatform;
  socialAccountId?: string;
  status: PostTargetStatus;
  error?: string | null;
  publishedAt?: string | null;
  /**
   * Scheduler-stored platform id of the published item, e.g. the
   * YouTube video id (post_targets.external_id, migration 0002).
   * The UI builds the live URL from it (see ./publishedUrl).
   */
  externalId?: string | null;
  /**
   * Scheduler-stored public link for the published item, e.g. the
   * Instagram permalink (post_targets.external_url, migration 0022).
   * The UI links out from it (see ./publishedUrl); it is never
   * fabricated from the media id.
   */
  externalUrl?: string | null;
  /**
   * Scheduler claim (post_targets.locked_at, migration 0002): set
   * while the Worker is publishing this target. Phase 11 bulk ops
   * refuse to touch a post with a fresh lock. Null = not locked.
   */
  lockedAt?: string | null;
  /** Phase C first-comment outcome (post_targets.first_comment_*,
   *  migration 0025). Null/absent = no first comment attempted. */
  firstCommentStatus?:
    | "pending"
    | "publishing"
    | "published"
    | "failed"
    | "unsupported"
    | null;
  firstCommentId?: string | null;
  firstCommentError?: string | null;
}

/**
 * Local shape of the `posts` table (migration 0001): body, media[],
 * status, scheduled_at. Extra client-only fields are marked as such.
 */
export interface Post {
  id: string;
  workspaceId: string;
  body: string;
  media: PostMediaItem[];
  status: PostStatus;
  /** ISO UTC timestamp, or null for unscheduled drafts. */
  scheduledAt: string | null;
  /**
   * Per-post YouTube privacy choice from the Composer
   * (`posts.youtube_privacy`, migration 0008). Null = no choice:
   * the provider falls back to its legacy rule.
   */
  youtubePrivacy?: YouTubePrivacy | null;
  /**
   * Phase 11 evergreen (`posts.is_evergreen`,
   * `posts.recycle_interval_days`, `posts.evergreen_paused`,
   * `posts.last_published_at`, migration 0011). An evergreen post is
   * re-posted every `recycleIntervalDays` days after it last
   * published; a paused post is skipped. Null/undefined = not
   * evergreen (or no publish yet, for lastPublishedAt).
   */
  isEvergreen?: boolean;
  recycleIntervalDays?: number | null;
  evergreenPaused?: boolean | null;
  lastPublishedAt?: string | null;
  /**
   * posts.labels (migration 0022). A cancelled schedule keeps its
   * history as a draft with the "cancelled" label, so the calendar
   * can refuse to drag it back (v0.4.0 Phase 2). Absent on rows
   * loaded before 0022 was applied.
   */
  labels?: string[];
  /** Approval stamp (migration 0024): who approved + when. */
  approvedBy?: string | null;
  approvedAt?: string | null;
  /** User explicitly overrode the duplicate guard (0024). */
  duplicateOverride?: boolean;
  /** Phase C (migration 0025): first-comment text posted right after
   *  publish where the platform API allows; null = none. */
  firstComment?: string | null;
  /** Phase C (migration 0025): campaign tag for grouping/filtering. */
  campaign?: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  targets: PostTarget[];
}

export const POST_STATUSES: PostStatus[] = [
  "draft",
  "pending_approval",
  "scheduled",
  "published",
  "failed",
];

export const DEMO_PLATFORMS = [
  "facebook",
  "instagram",
  "youtube",
  "tiktok",
  "x",
  "linkedin",
  "pinterest",
  "threads",
  "bluesky",
  "reddit",
  "google_business",
  "telegram",
  "tumblr",
  "vk",
  "mastodon",
  "vimeo",
  "woocommerce",
  "blogger",
] as const;

export type DemoPlatform = (typeof DEMO_PLATFORMS)[number];

export const DEMO_PLATFORM_LABELS: Record<DemoPlatform, string> = {
  facebook: "Facebook",
  instagram: "Instagram",
  youtube: "YouTube",
  tiktok: "TikTok",
  x: "X",
  linkedin: "LinkedIn",
  pinterest: "Pinterest",
  threads: "Threads",
  bluesky: "Bluesky",
  reddit: "Reddit",
  google_business: "Google Business",
  telegram: "Telegram",
  tumblr: "Tumblr",
  vk: "VK",
  mastodon: "Mastodon",
  vimeo: "Vimeo",
  woocommerce: "WooCommerce",
  blogger: "Blogger",
};

const SESSION_KEY = "sh_demo_session_v1";
const WORKSPACES_KEY = "sh_demo_workspaces_v1";
const MEMBERS_KEY = "sh_demo_members_v1";
const POSTS_KEY = "sh_demo_posts_v1";
// Phase 1 drafts (sh_demo_drafts_v1) are migrated into posts on first load.

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function write(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage full/blocked — demo state simply won't persist.
  }
}

export function loadDemoSession(): DemoUser | null {
  return read<DemoUser | null>(SESSION_KEY, null);
}

export function saveDemoSession(user: DemoUser | null): void {
  if (user) write(SESSION_KEY, user);
  else {
    try {
      localStorage.removeItem(SESSION_KEY);
    } catch {
      // Ignore.
    }
  }
}

export function loadDemoWorkspaces(): DemoWorkspace[] {
  return read<DemoWorkspace[]>(WORKSPACES_KEY, []);
}

export function saveDemoWorkspaces(list: DemoWorkspace[]): void {
  write(WORKSPACES_KEY, list);
}

// Demo members are stored PER WORKSPACE: Record<workspaceId, DemoMember[]>.
// A legacy flat DemoMember[] (pre-multi-workspace shape) is claimed once
// by the first workspace that loads it — the same one-time-claim pattern
// as demo posts / bio pages — and then re-saved in the scoped shape.
export function loadDemoMembers(workspaceId: string): DemoMember[] {
  if (!workspaceId) return [];
  const raw = read<DemoMember[] | Record<string, DemoMember[]>>(MEMBERS_KEY, []);
  if (Array.isArray(raw)) {
    if (raw.length > 0) write(MEMBERS_KEY, { [workspaceId]: raw });
    return raw;
  }
  return raw?.[workspaceId] ?? [];
}

export function saveDemoMembers(list: DemoMember[], workspaceId: string): void {
  if (!workspaceId) return;
  const raw = read<DemoMember[] | Record<string, DemoMember[]>>(MEMBERS_KEY, []);
  // A legacy flat list is dropped here only if it was never claimed by a
  // load first; in practice demo init loads members for the current
  // (first) workspace before any save can happen, so the claim has
  // already run. A save is authoritative for its own workspace.
  const store: Record<string, DemoMember[]> = Array.isArray(raw) ? {} : (raw ?? {});
  store[workspaceId] = list;
  write(MEMBERS_KEY, store);
}

export function loadDemoPosts(): Post[] {
  const posts = read<Post[]>(POSTS_KEY, []);
  if (posts.length > 0) return posts;
  // One-time migration of Phase 1 drafts (plain body + platforms).
  try {
    const raw = localStorage.getItem("sh_demo_drafts_v1");
    if (!raw) return [];
    const drafts = JSON.parse(raw) as { id: string; body: string; platforms: string[]; createdAt: string }[];
    if (!Array.isArray(drafts) || drafts.length === 0) return [];
    const migrated: Post[] = drafts.map((d) => ({
      id: d.id,
      workspaceId: "",
      body: d.body,
      media: [],
      status: "draft" as PostStatus,
      scheduledAt: null,
      createdBy: "",
      createdAt: d.createdAt,
      updatedAt: d.createdAt,
      targets: (d.platforms ?? []).map((p) => ({
        id: newId("target"),
        postId: d.id,
        platform: p as DemoPlatform,
        status: "pending" as PostTargetStatus,
      })),
    }));
    saveDemoPosts(migrated);
    return migrated;
  } catch {
    return [];
  }
}

export function saveDemoPosts(list: Post[]): void {
  write(POSTS_KEY, list);
}

export function newId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random()
    .toString(36)
    .slice(2, 8)}`;
}
