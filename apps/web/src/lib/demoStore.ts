// Per-workspace demo storage — web app (Phase A, Workstream 3).
//
// Demo-mode (localStorage) data must be scoped to one workspace, the
// same way live-mode rows are scoped by `workspace_id`. Before this
// module, several stores kept ONE global key (inbox threads/rules,
// bio page, approval/timezone, RSS feeds, keyword monitors), so
// switching workspaces showed — and overwrote — another workspace's
// data.
//
// Pattern (same as the live stores, which filter by workspace_id and
// preserve other workspaces' rows on save):
//   - every demo key is stored as `<base>:<workspaceId>`;
//   - a pre-workspace legacy value under the bare `<base>` key is
//     migrated ONCE into the owning workspace's scoped key (the
//     workspace open at upgrade time, or the first demo workspace
//     when one exists) and the bare key is removed, so legacy data
//     is preserved exactly once instead of leaking into every
//     workspace;
//   - reads are strictly scoped: a workspace never sees another
//     workspace's rows, and a missing scoped key returns the
//     caller's fallback (never the legacy value).
//
// Pure + injectable (StorageLike), so tests can pass an in-memory
// store. The browser adapter is `browserDemoStorage()`.

export interface DemoStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** The browser's localStorage, or a no-op in-memory store when unavailable. */
export function browserDemoStorage(): DemoStorageLike {
  try {
    if (typeof localStorage !== "undefined") return localStorage;
  } catch {
    // Fall through to the in-memory store.
  }
  const mem = new Map<string, string>();
  return {
    getItem: (key) => mem.get(key) ?? null,
    setItem: (key, value) => {
      mem.set(key, value);
    },
    removeItem: (key) => {
      mem.delete(key);
    },
  };
}

/** Scoped demo key for one workspace. */
export function scopedDemoKey(base: string, workspaceId: string): string {
  return `${base}:${workspaceId}`;
}

function parseStored<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw) as T;
    return parsed === undefined ? fallback : parsed;
  } catch {
    return fallback;
  }
}

/**
 * One-time migration of a pre-workspace legacy value: when the bare
 * key holds data and the owning workspace has no scoped value yet,
 * copy it into the scoped key and remove the bare key. No-op when
 * there is nothing to migrate, or the scoped key already exists
 * (the scoped value always wins). `ownerWorkspaceId` is the
 * workspace the legacy data belongs to — the first demo workspace
 * when one exists, else the workspace open at upgrade time.
 */
export function migrateLegacyDemoKey(
  storage: DemoStorageLike,
  base: string,
  ownerWorkspaceId: string | null,
): void {
  if (!ownerWorkspaceId) return;
  try {
    const legacy = storage.getItem(base);
    if (legacy === null) return;
    const scoped = scopedDemoKey(base, ownerWorkspaceId);
    if (storage.getItem(scoped) === null) storage.setItem(scoped, legacy);
    storage.removeItem(base);
  } catch {
    // Ignore storage failures — the data stays where it was.
  }
}

/** Read one workspace's demo value (strictly scoped; legacy is never read here). */
export function readScopedDemo<T>(
  storage: DemoStorageLike,
  base: string,
  workspaceId: string,
  fallback: T,
): T {
  try {
    return parseStored(storage.getItem(scopedDemoKey(base, workspaceId)), fallback);
  } catch {
    return fallback;
  }
}

/** Write one workspace's demo value, leaving other workspaces' scoped keys untouched. */
export function writeScopedDemo(
  storage: DemoStorageLike,
  base: string,
  workspaceId: string,
  value: unknown,
): void {
  try {
    storage.setItem(scopedDemoKey(base, workspaceId), JSON.stringify(value));
  } catch {
    // Ignore storage failures.
  }
}

/**
 * Plain-string variants of the scoped read/write, for settings
 * stored as raw strings (not JSON) — e.g. approval "on"/"off" and
 * the timezone id. The legacy values for these were stored raw too,
 * so the migration copies them verbatim and the read compares raw
 * strings (JSON.parse would throw on `off`).
 */
export function readScopedRawDemo(
  storage: DemoStorageLike,
  base: string,
  workspaceId: string,
): string | null {
  try {
    return storage.getItem(scopedDemoKey(base, workspaceId));
  } catch {
    return null;
  }
}

export function writeScopedRawDemo(
  storage: DemoStorageLike,
  base: string,
  workspaceId: string,
  value: string,
): void {
  try {
    storage.setItem(scopedDemoKey(base, workspaceId), value);
  } catch {
    // Ignore storage failures.
  }
}

/** Read the bare legacy key (pre-workspace data), or the fallback when absent/corrupt. */
export function readLegacyDemo<T>(
  storage: DemoStorageLike,
  base: string,
  fallback: T,
): T {
  try {
    return parseStored(storage.getItem(base), fallback);
  } catch {
    return fallback;
  }
}
