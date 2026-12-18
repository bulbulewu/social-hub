// Workspace backup export/import (Phase C, v0.5.0).
//
// One JSON file with the workspace's own content: posts (drafts and
// history), hashtag groups, saved captions/signatures and the
// non-secret settings (timezone, approval toggle, language).
// NEVER included, by construction (whitelist fields only): tokens,
// API keys, passwords, encrypted refs, connection credentials, demo
// media data URLs (counted in `mediaOmitted` instead). Import
// re-validates the shape and refuses any file carrying secret-like
// keys anywhere, so a hand-edited file cannot smuggle credentials
// in. Imported posts always land as DRAFTS — importing never
// schedules or publishes anything.
import type { Post } from "./demo";
import type { HashtagGroup, SavedCaption } from "./composerLibrary";

export const BACKUP_VERSION = 1;

export interface BackupPost {
  body: string;
  status: string;
  scheduledAt: string | null;
  firstComment: string | null;
  campaign: string | null;
  labels: string[];
  platforms: string[];
  media: { name: string; kind: string; size: number; url?: string }[];
  createdAt: string;
}

export interface WorkspaceBackup {
  app: "social-hub";
  version: number;
  exportedAt: string;
  workspaceName: string;
  settings: {
    timezone: string;
    approvalRequired: boolean;
    language: string;
  };
  posts: BackupPost[];
  hashtagGroups: { name: string; hashtags: string }[];
  savedCaptions: { name: string; body: string; kind: string }[];
  /** Media items whose bytes were not embedded (data URLs). */
  mediaOmitted: number;
}

export function buildBackup(input: {
  workspaceName: string;
  posts: Post[];
  groups: HashtagGroup[];
  captions: SavedCaption[];
  timezone: string;
  approvalRequired: boolean;
  language: string;
  exportedAt?: string;
}): WorkspaceBackup {
  let mediaOmitted = 0;
  const posts: BackupPost[] = input.posts.map((post) => ({
    body: post.body,
    status: post.status,
    scheduledAt: post.scheduledAt,
    firstComment: post.firstComment ?? null,
    campaign: post.campaign ?? null,
    labels: post.labels ?? [],
    platforms: [...new Set(post.targets.map((t) => t.platform))],
    media: post.media.flatMap((m) => {
      if (m.dataUrl && !m.url) {
        mediaOmitted += 1;
        return [];
      }
      return [
        {
          name: m.name,
          kind: m.kind,
          size: m.size,
          ...(m.url ? { url: m.url } : {}),
        },
      ];
    }),
    createdAt: post.createdAt,
  }));
  return {
    app: "social-hub",
    version: BACKUP_VERSION,
    exportedAt: input.exportedAt ?? new Date().toISOString(),
    workspaceName: input.workspaceName,
    settings: {
      timezone: input.timezone,
      approvalRequired: input.approvalRequired,
      language: input.language,
    },
    posts,
    hashtagGroups: input.groups.map((g) => ({
      name: g.name,
      hashtags: g.hashtags,
    })),
    savedCaptions: input.captions.map((c) => ({
      name: c.name,
      body: c.body,
      kind: c.kind,
    })),
    mediaOmitted,
  };
}

const SECRET_KEY_PATTERN =
  /(token|secret|password|api[_-]?key|credential|private[_-]?key|encrypted|authorization)/i;

/** Deep-scan for secret-like keys. Returns the first offending key. */
export function findSecretKey(value: unknown, path = ""): string | null {
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const hit = findSecretKey(value[i], `${path}[${i}]`);
      if (hit) return hit;
    }
    return null;
  }
  if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (SECRET_KEY_PATTERN.test(key)) return path ? `${path}.${key}` : key;
      const hit = findSecretKey(child, path ? `${path}.${key}` : key);
      if (hit) return hit;
    }
  }
  return null;
}

export type ParseBackupResult =
  | { ok: true; backup: WorkspaceBackup }
  | { ok: false; error: "invalid_json" | "not_a_backup" | "secret_keys" | "bad_shape" };

/** Parse + validate a backup file's text. Pure — unit-tested. */
export function parseBackup(text: string): ParseBackupResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, error: "invalid_json" };
  }
  if (!parsed || typeof parsed !== "object") {
    return { ok: false, error: "not_a_backup" };
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.app !== "social-hub" || typeof obj.version !== "number") {
    return { ok: false, error: "not_a_backup" };
  }
  if (findSecretKey(parsed)) return { ok: false, error: "secret_keys" };
  if (
    !Array.isArray(obj.posts) ||
    !Array.isArray(obj.hashtagGroups) ||
    !Array.isArray(obj.savedCaptions) ||
    !obj.settings ||
    typeof obj.settings !== "object"
  ) {
    return { ok: false, error: "bad_shape" };
  }
  const posts: BackupPost[] = [];
  for (const raw of obj.posts as unknown[]) {
    if (!raw || typeof raw !== "object") return { ok: false, error: "bad_shape" };
    const p = raw as Record<string, unknown>;
    if (typeof p.body !== "string") return { ok: false, error: "bad_shape" };
    posts.push({
      body: p.body,
      status: typeof p.status === "string" ? p.status : "draft",
      scheduledAt: typeof p.scheduledAt === "string" ? p.scheduledAt : null,
      firstComment: typeof p.firstComment === "string" ? p.firstComment : null,
      campaign: typeof p.campaign === "string" ? p.campaign : null,
      labels: Array.isArray(p.labels)
        ? p.labels.filter((l): l is string => typeof l === "string")
        : [],
      platforms: Array.isArray(p.platforms)
        ? p.platforms.filter((l): l is string => typeof l === "string")
        : [],
      media: Array.isArray(p.media)
        ? (p.media as Record<string, unknown>[]).flatMap((m) =>
            m && typeof m.name === "string"
              ? [
                  {
                    name: m.name,
                    kind: typeof m.kind === "string" ? m.kind : "image",
                    size: typeof m.size === "number" ? m.size : 0,
                    ...(typeof m.url === "string" ? { url: m.url } : {}),
                  },
                ]
              : [],
          )
        : [],
      createdAt: typeof p.createdAt === "string" ? p.createdAt : "",
    });
  }
  const settings = obj.settings as Record<string, unknown>;
  return {
    ok: true,
    backup: {
      app: "social-hub",
      version: obj.version,
      exportedAt: typeof obj.exportedAt === "string" ? obj.exportedAt : "",
      workspaceName:
        typeof obj.workspaceName === "string" ? obj.workspaceName : "",
      settings: {
        timezone:
          typeof settings.timezone === "string" ? settings.timezone : "Asia/Dhaka",
        approvalRequired: settings.approvalRequired !== false,
        language: typeof settings.language === "string" ? settings.language : "bn",
      },
      posts,
      hashtagGroups: (obj.hashtagGroups as Record<string, unknown>[]).flatMap(
        (g) =>
          g && typeof g.name === "string" && typeof g.hashtags === "string"
            ? [{ name: g.name, hashtags: g.hashtags }]
            : [],
      ),
      savedCaptions: (obj.savedCaptions as Record<string, unknown>[]).flatMap(
        (c) =>
          c && typeof c.name === "string" && typeof c.body === "string"
            ? [
                {
                  name: c.name,
                  body: c.body,
                  kind: c.kind === "signature" ? "signature" : "caption",
                },
              ]
            : [],
      ),
      mediaOmitted: typeof obj.mediaOmitted === "number" ? obj.mediaOmitted : 0,
    },
  };
}
