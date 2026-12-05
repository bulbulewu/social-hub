// Client-facing shareable dashboards — Phase 11.
//
// A workspace owner creates a tokenized link (/share/<token>) that
// shows ONLY that workspace's analytics summary + scheduled posts,
// with no login. The token itself is NEVER stored anywhere: the app
// stores only its SHA-256 hash (same pattern as the MCP token in
// lib/mcpToken.ts), and the public page resolves a token ONLY
// through the SECURITY DEFINER function get_shared_dashboard()
// (backend/supabase/migrations/0019_share_links.sql), which looks
// the link up by hash, refuses disabled / revoked links, and
// returns a whitelisted JSON payload server-side. The browser never
// filters data — it only renders what that function returns.
//
// Live mode (Supabase configured): links live in the `share_links`
// table; resolution is the RPC. Demo mode (no Supabase): links live
// in this browser's localStorage and resolve against the demo
// analytics rows + demo scheduled posts — a demo link therefore
// only works in the browser that created it, and is labelled demo.
//
// Revocation is a single UPDATE (revoked_at = now()); resolution
// re-checks the row on every call, so revocation takes effect
// immediately — there is no cached grant to expire.
import type { SupabaseClient } from "@supabase/supabase-js";
import { engagementOf } from "@social-hub/ai";
import { getAnalyticsRows } from "./analytics";
import { browserStorage, type StorageLike } from "./competitors";
import { loadDemoPosts } from "./demo";

export const SHARE_PATH_PREFIX = "/share/";
const SHARE_LINKS_KEY = "sh_share_links_v1";
const TOKEN_PREFIX = "sh_share_";
const TOKEN_PATTERN = /^sh_share_[A-Za-z0-9_-]{32,}$/;

/** A share link as the app works with it. `tokenHash` is the only
 *  credential material ever stored — the token itself is shown once
 *  at creation and then unrecoverable by design. */
export interface ShareLink {
  id: string;
  workspaceId: string;
  name: string;
  tokenHash: string;
  enabled: boolean;
  revokedAt: string | null;
  createdAt: string;
}

export interface PublicPerPlatform {
  platform: string;
  posts: number;
  reach: number;
  engagement: number;
}

export interface PublicAnalyticsSummary {
  publishedPosts: number;
  reach: number;
  engagement: number;
  avgEngagementRate: number;
  perPlatform: PublicPerPlatform[];
}

export interface PublicScheduledPost {
  id: string;
  body: string;
  scheduledAt: string | null;
  platforms: string[];
}

/** Everything a shared dashboard may ever show — and nothing else.
 *  No member emails, no tokens or hashes, no drafts, no inbox, no
 *  API keys, no media URLs. */
export interface PublicDashboard {
  workspaceName: string;
  linkName: string;
  summary: PublicAnalyticsSummary;
  scheduledPosts: PublicScheduledPost[];
}

// ---------------------------------------------------------------------------
// Token generation + hashing
// ---------------------------------------------------------------------------

export function generateShareToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return `${TOKEN_PREFIX}${btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}`;
}

export async function hashShareToken(token: string): Promise<string> {
  if (!crypto.subtle) {
    // Same fallback rule as lib/mcpToken.ts: never store a fake hash
    // that could pass — the UI tells the user to upgrade.
    throw new Error("WebCrypto is unavailable in this browser");
  }
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** Extract the token from a path like /share/<token>; null when the
 *  path is not a share link at all. An invalid-looking token is
 *  returned as-is so the page can show "link unavailable" instead
 *  of silently falling through to the login screen. */
export function parseSharePath(pathname: string): string | null {
  if (!pathname.startsWith(SHARE_PATH_PREFIX)) return null;
  const token = pathname.slice(SHARE_PATH_PREFIX.length).split("/")[0] ?? "";
  return decodeURIComponent(token);
}

export function isShareTokenFormat(token: string): boolean {
  return TOKEN_PATTERN.test(token);
}

export function buildShareUrl(origin: string, token: string): string {
  return `${origin.replace(/\/$/, "")}${SHARE_PATH_PREFIX}${token}`;
}

// ---------------------------------------------------------------------------
// Pure helpers (unit-tested without any storage or network)
// ---------------------------------------------------------------------------

/** A link is usable only while enabled and never revoked. */
export function isShareLinkUsable(link: ShareLink): boolean {
  return link.enabled && link.revokedAt === null;
}

/** Find the usable link for a token hash, or null. Revoked,
 *  disabled and unknown hashes are all refused the same way —
 *  the caller must not learn which case it was. */
export function findShareLinkByHash<T extends ShareLink>(
  links: T[],
  tokenHash: string,
): T | null {
  const link = links.find((l) => l.tokenHash === tokenHash) ?? null;
  return link && isShareLinkUsable(link) ? link : null;
}

function asNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

/**
 * Whitelist a raw RPC payload into a PublicDashboard — and nothing
 * else. Any extra keys the server (or a mocked row) returns are
 * dropped here, so the public page can never render data outside
 * the intended read-only set, even if the payload grows later.
 * Returns null when the payload is not a dashboard-shaped object.
 */
export function shapePublicDashboard(raw: unknown): PublicDashboard | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.workspaceName !== "string" || typeof obj.linkName !== "string") return null;
  const summary = obj.summary as Record<string, unknown> | undefined;
  const scheduled = Array.isArray(obj.scheduledPosts) ? obj.scheduledPosts : [];
  return {
    workspaceName: obj.workspaceName,
    linkName: obj.linkName,
    summary: {
      publishedPosts: asNumber(summary?.publishedPosts),
      reach: asNumber(summary?.reach),
      engagement: asNumber(summary?.engagement),
      avgEngagementRate: asNumber(summary?.avgEngagementRate),
      perPlatform: Array.isArray(summary?.perPlatform)
        ? (summary.perPlatform as unknown[]).map((p) => {
            const row = (p ?? {}) as Record<string, unknown>;
            return {
              platform: asString(row.platform),
              posts: asNumber(row.posts),
              reach: asNumber(row.reach),
              engagement: asNumber(row.engagement),
            };
          })
        : [],
    },
    scheduledPosts: scheduled.map((p) => {
      const row = (p ?? {}) as Record<string, unknown>;
      return {
        id: asString(row.id),
        body: asString(row.body),
        scheduledAt: typeof row.scheduledAt === "string" ? row.scheduledAt : null,
        platforms: asStringArray(row.platforms),
      };
    }),
  };
}

// ---------------------------------------------------------------------------
// Database adapter — narrow interface, faked in tests (same pattern
// as WorkspaceDb in lib/workspaces.ts)
// ---------------------------------------------------------------------------

export interface ShareLinkRow {
  id: string;
  workspace_id: string;
  token_hash: string;
  name: string;
  enabled: boolean;
  revoked_at: string | null;
  created_at: string;
}

export interface ShareDb {
  insertShareLink(row: ShareLinkRow & { created_by: string }): Promise<{
    error: { message: string } | null;
  }>;
  listShareLinks(workspaceId: string): Promise<{
    data: ShareLinkRow[] | null;
    error: { message: string } | null;
  }>;
  revokeShareLink(id: string, revokedAt: string): Promise<{
    error: { message: string } | null;
  }>;
  /** Calls get_shared_dashboard(p_token_hash) — the server-side
   *  verification. Returns the whitelisted payload, or null when
   *  the token is invalid / disabled / revoked. */
  resolveShare(tokenHash: string): Promise<{
    data: unknown | null;
    error: { message: string } | null;
  }>;
}

/** Wrap a real Supabase client into the narrow ShareDb interface. */
export function supabaseShareDb(client: SupabaseClient): ShareDb {
  return {
    async insertShareLink(row) {
      const { error } = await client.from("share_links").insert(row);
      return { error: error ? { message: error.message } : null };
    },
    async listShareLinks(workspaceId) {
      const { data, error } = await client
        .from("share_links")
        .select("id, workspace_id, token_hash, name, enabled, revoked_at, created_at")
        .eq("workspace_id", workspaceId)
        .order("created_at", { ascending: false });
      return {
        data: (data ?? null) as ShareLinkRow[] | null,
        error: error ? { message: error.message } : null,
      };
    },
    async revokeShareLink(id, revokedAt) {
      const { error } = await client
        .from("share_links")
        .update({ revoked_at: revokedAt })
        .eq("id", id);
      return { error: error ? { message: error.message } : null };
    },
    async resolveShare(tokenHash) {
      const { data, error } = await client.rpc("get_shared_dashboard", {
        p_token_hash: tokenHash,
      });
      return { data: data ?? null, error: error ? { message: error.message } : null };
    },
  };
}

function fromRow(row: ShareLinkRow): ShareLink {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    name: row.name,
    tokenHash: row.token_hash,
    enabled: row.enabled,
    revokedAt: row.revoked_at,
    createdAt: row.created_at,
  };
}

// ---------------------------------------------------------------------------
// Demo-mode storage (localStorage). A stored demo link also keeps the
// workspace name, because there is no database join to read it from.
// ---------------------------------------------------------------------------

interface StoredDemoLink extends ShareLink {
  workspaceName: string;
}

function loadDemoLinks(storage: StorageLike): StoredDemoLink[] {
  try {
    const raw = storage.getItem(SHARE_LINKS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as StoredDemoLink[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveDemoLinks(storage: StorageLike, links: StoredDemoLink[]): void {
  try {
    storage.setItem(SHARE_LINKS_KEY, JSON.stringify(links));
  } catch {
    // Storage blocked — the link simply won't persist.
  }
}

/** Demo dashboard: demo analytics rows + demo scheduled posts, both
 *  clearly labelled demo by the page. Live data never flows here.
 *  `workspaceId` scopes the scheduled posts to that workspace —
 *  without it, a demo link for workspace A would list workspace B's
 *  scheduled posts too. */
export function buildDemoPublicDashboard(
  workspaceName: string,
  linkName: string,
  workspaceId?: string,
): PublicDashboard {
  const rows = getAnalyticsRows();
  const reach = rows.reduce((s, r) => s + r.reach, 0);
  const engagement = rows.reduce((s, r) => s + engagementOf(r), 0);
  const perPlatformMap = new Map<string, PublicPerPlatform>();
  for (const r of rows) {
    const row = perPlatformMap.get(r.platform) ?? {
      platform: r.platform,
      posts: 0,
      reach: 0,
      engagement: 0,
    };
    row.posts += 1;
    row.reach += r.reach;
    row.engagement += engagementOf(r);
    perPlatformMap.set(r.platform, row);
  }
  const scheduledPosts: PublicScheduledPost[] = loadDemoPosts()
    .filter(
      (p) =>
        p.status === "scheduled" &&
        (workspaceId === undefined || p.workspaceId === workspaceId),
    )
    .sort((a, b) => (a.scheduledAt ?? "").localeCompare(b.scheduledAt ?? ""))
    .slice(0, 50)
    .map((p) => ({
      id: p.id,
      body: p.body,
      scheduledAt: p.scheduledAt,
      platforms: p.targets.map((t) => t.platform),
    }));
  return {
    workspaceName,
    linkName,
    summary: {
      publishedPosts: rows.length,
      reach,
      engagement,
      avgEngagementRate: reach > 0 ? engagement / reach : 0,
      perPlatform: [...perPlatformMap.values()],
    },
    scheduledPosts,
  };
}

// ---------------------------------------------------------------------------
// Operations — `db: null` means demo mode (localStorage)
// ---------------------------------------------------------------------------

export type CreateShareLinkResult =
  | { ok: true; link: ShareLink; token: string }
  | { ok: false; error: "name_required" | "insert_failed" };

export async function createShareLink(
  db: ShareDb | null,
  storage: StorageLike,
  input: { workspaceId: string; workspaceName: string; userId: string; name: string },
): Promise<CreateShareLinkResult> {
  const name = input.name.trim();
  if (!name) return { ok: false, error: "name_required" };
  const token = generateShareToken();
  const tokenHash = await hashShareToken(token);
  const now = new Date().toISOString();
  const link: ShareLink = {
    id: crypto.randomUUID(),
    workspaceId: input.workspaceId,
    name,
    tokenHash,
    enabled: true,
    revokedAt: null,
    createdAt: now,
  };
  if (db) {
    const { error } = await db.insertShareLink({
      id: link.id,
      workspace_id: link.workspaceId,
      token_hash: link.tokenHash,
      name: link.name,
      enabled: true,
      revoked_at: null,
      created_at: link.createdAt,
      created_by: input.userId,
    });
    if (error) return { ok: false, error: "insert_failed" };
  } else {
    const stored: StoredDemoLink[] = [
      ...loadDemoLinks(storage),
      { ...link, workspaceName: input.workspaceName },
    ];
    saveDemoLinks(storage, stored);
  }
  // The token is returned here and shown ONCE by the UI; it is never
  // stored, so this is the only chance to copy the link.
  return { ok: true, link, token };
}

export async function listShareLinks(
  db: ShareDb | null,
  storage: StorageLike,
  workspaceId: string,
): Promise<ShareLink[]> {
  if (db) {
    const { data, error } = await db.listShareLinks(workspaceId);
    if (error || !data) return [];
    return data
      .map(fromRow)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  return loadDemoLinks(storage)
    .filter((l) => l.workspaceId === workspaceId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** Revoke a link. Takes effect immediately: the next resolution
 *  re-checks the row and refuses it. Returns false on failure.
 *  In demo mode `workspaceId` scopes the revoke to that workspace's
 *  links (live mode is guarded by the RLS update policy). */
export async function revokeShareLink(
  db: ShareDb | null,
  storage: StorageLike,
  id: string,
  workspaceId?: string,
): Promise<boolean> {
  const revokedAt = new Date().toISOString();
  if (db) {
    const { error } = await db.revokeShareLink(id, revokedAt);
    return !error;
  }
  const links = loadDemoLinks(storage);
  const link = links.find(
    (l) => l.id === id && (workspaceId === undefined || l.workspaceId === workspaceId),
  );
  if (!link) return false;
  link.revokedAt = revokedAt;
  saveDemoLinks(storage, links);
  return true;
}

export type ResolveShareResult =
  | { ok: true; dashboard: PublicDashboard; demo: boolean }
  | { ok: false; error: "unavailable" };

/**
 * Resolve a token to its read-only dashboard. Live mode asks the
 * server (get_shared_dashboard); demo mode checks the local link
 * list. Invalid, disabled and revoked tokens are all refused with
 * the same "unavailable" — the caller must not distinguish them.
 */
export async function resolveShareToken(
  db: ShareDb | null,
  storage: StorageLike,
  token: string,
): Promise<ResolveShareResult> {
  if (!isShareTokenFormat(token)) return { ok: false, error: "unavailable" };
  const tokenHash = await hashShareToken(token);
  if (db) {
    const { data, error } = await db.resolveShare(tokenHash);
    if (error || !data) return { ok: false, error: "unavailable" };
    const dashboard = shapePublicDashboard(data);
    if (!dashboard) return { ok: false, error: "unavailable" };
    return { ok: true, dashboard, demo: false };
  }
  const link = findShareLinkByHash(loadDemoLinks(storage), tokenHash);
  if (!link) return { ok: false, error: "unavailable" };
  return {
    ok: true,
    dashboard: buildDemoPublicDashboard(link.workspaceName, link.name, link.workspaceId),
    demo: true,
  };
}
