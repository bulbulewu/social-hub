// @social-hub/update-client — Phase 4, Prompt 4.1.
//
// Fetches release/version.json (GitHub raw URL with ETag caching, or a
// local/dev source), compares semver with the installed version, and
// returns { updateAvailable, severity, releases[] since current,
// allReleases[] (every release, newest first) }.
//
// SOURCE: the GitHub repo bulbulewu/social-hub exists and is live —
// pass { kind: "github", repo: "bulbulewu/social-hub" } (or set
// VITE_GITHUB_REPO in the web app) to read the raw-GitHub URL; pass
// { kind: "local" } to read /release/version.json served by the web app
// in local/dev. Never invent a repo URL — the default source is "local".

export type ReleaseType = "app" | "platform-change";
export type ReleaseSeverity = "optional" | "required";

export interface ReleaseDownload {
  windows?: string;
  macos?: string;
  linux?: string;
  /** Linux AppImage asset (key used in release/*.json). */
  appImage?: string;
  android?: string;
  extension?: string;
  web?: string;
  [key: string]: string | undefined;
}

export interface ReleaseEntry {
  version: string;
  date?: string;
  type?: ReleaseType;
  severity?: ReleaseSeverity;
  /** Platform this release/change is about, e.g. "youtube". */
  platform?: string;
  title_bn?: string;
  title_en?: string;
  what_changed_bn?: string;
  what_changed_en?: string;
  what_to_do_bn?: string[];
  what_to_do_en?: string[];
  /** Platforms affected, e.g. ["youtube"]. Empty/missing = all platforms. */
  affects?: string[];
  download?: ReleaseDownload;
}

export interface VersionFile {
  latest?: string;
  minSupported?: string;
  releases?: ReleaseEntry[];
}

export type UpdateSource =
  | { kind: "local"; path?: string }
  | { kind: "github"; repo: string; branch?: string; path?: string }
  | { kind: "url"; url: string };

export const LOCAL_SOURCE: UpdateSource = { kind: "local", path: "/release/version.json" };

/** Raw-GitHub URL pattern for a real repo — only usable once repo exists. */
export function githubVersionUrl(repo: string, branch = "main", path = "release/version.json"): string {
  return `https://raw.githubusercontent.com/${repo}/${branch}/${path}`;
}

export function sourceUrl(source: UpdateSource): string {
  switch (source.kind) {
    case "local":
      return source.path ?? "/release/version.json";
    case "github":
      return githubVersionUrl(source.repo, source.branch ?? "main", source.path ?? "release/version.json");
    case "url":
      return source.url;
  }
}

export function sourceLabel(source: UpdateSource): string {
  switch (source.kind) {
    case "local":
      return "local-dev";
    case "github":
      return `github:${source.repo}`;
    case "url":
      return "custom-url";
  }
}

// ---------------------------------------------------------------- semver ---

export interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: (string | number)[];
}

/**
 * Parse "1.2.3", "v1.2", "1.2.3-alpha.1+build" etc.
 * Returns null for anything that is not semver-shaped (never throws).
 * Missing minor/patch default to 0; build metadata is ignored.
 */
export function parseSemver(input: string | null | undefined): ParsedSemver | null {
  if (typeof input !== "string") return null;
  const trimmed = input.trim().replace(/^[vV=]/, "");
  if (!trimmed) return null;
  const [coreAndPre] = trimmed.split("+", 1);
  if (!coreAndPre) return null;
  const dashParts = coreAndPre.split("-", 2);
  const core = dashParts[0] ?? "";
  const pre = dashParts[1];
  if (!core) return null;
  const parts = core.split(".");
  if (parts.length > 3) return null;
  if (parts.some((p) => p === "" || !/^\d+$/.test(p))) return null;
  const nums = parts.map((p) => Number(p));
  if (nums.some((n) => !Number.isSafeInteger(n))) return null;
  const prerelease: (string | number)[] = [];
  if (pre !== undefined) {
    if (pre === "") return null;
    for (const ident of pre.split(".")) {
      if (ident === "" || !/^[0-9A-Za-z-]+$/.test(ident)) return null;
      // Numeric prerelease identifiers must not have leading zeroes.
      if (/^\d+$/.test(ident) && ident.length > 1 && ident.startsWith("0")) return null;
      prerelease.push(/^\d+$/.test(ident) ? Number(ident) : ident);
    }
  }
  return {
    major: nums[0] ?? 0,
    minor: nums[1] ?? 0,
    patch: nums[2] ?? 0,
    prerelease,
  };
}

/** -1 | 0 | 1. Unparseable versions sort as equal to each other (0) and
 *  are treated as "not newer" by callers — never crash on bad input. */
export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return 0;
  for (const key of ["major", "minor", "patch"] as const) {
    if (pa[key] !== pb[key]) return pa[key] < pb[key] ? -1 : 1;
  }
  if (pa.prerelease.length === 0 && pb.prerelease.length === 0) return 0;
  if (pa.prerelease.length === 0) return 1; // release > prerelease
  if (pb.prerelease.length === 0) return -1;
  const len = Math.max(pa.prerelease.length, pb.prerelease.length);
  for (let i = 0; i < len; i++) {
    const x = pa.prerelease[i];
    const y = pb.prerelease[i];
    if (x === undefined) return -1; // shorter prerelease < longer
    if (y === undefined) return 1;
    if (x === y) continue;
    if (typeof x === "number" && typeof y === "number") return x < y ? -1 : 1;
    if (typeof x === "number") return -1; // numeric < alphanumeric
    if (typeof y === "number") return 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

export function isNewerVersion(candidate: string, current: string): boolean {
  return compareSemver(candidate, current) > 0;
}

/** Localised text for a release: "bn" prefers *_bn, "en" prefers *_en. */
export function localised(
  entry: ReleaseEntry,
  field: "title" | "what_changed",
  lang: "bn" | "en",
): string {
  const bnVal = field === "title" ? entry.title_bn : entry.what_changed_bn;
  const enVal = field === "title" ? entry.title_en : entry.what_changed_en;
  if (lang === "bn") return bnVal ?? enVal ?? entry.version;
  return enVal ?? bnVal ?? entry.version;
}

export function localisedList(
  entry: ReleaseEntry,
  field: "what_to_do",
  lang: "bn" | "en",
): string[] {
  const bnVal = entry.what_to_do_bn;
  const enVal = entry.what_to_do_en;
  if (lang === "bn") return bnVal ?? enVal ?? [];
  return enVal ?? bnVal ?? [];
}

// ------------------------------------------------------------- evaluation ---

export interface UpdateCheckResult {
  currentVersion: string;
  latest: string | null;
  minSupported: string | null;
  /** True when any release is newer than the installed version. */
  updateAvailable: boolean;
  /** Highest severity among the newer releases (null when none). */
  severity: ReleaseSeverity | null;
  /** Newer releases, newest first. */
  releases: ReleaseEntry[];
  /** ALL valid releases, newest first — including the installed version
   *  and older ones. The Updates page renders cards from this list so
   *  the latest release always shows its download buttons even when
   *  the app is up to date (releases is empty then). Bell/badge logic
   *  must keep using `releases` (newer-only). */
  allReleases: ReleaseEntry[];
  /** True when the installed version is below minSupported: the app must
   *  show the Update screen instead of normal use. */
  blocked: boolean;
  /** True when the payload itself was unparseable/missing fields. */
  invalidPayload: boolean;
}

export function evaluateUpdates(currentVersion: string, payload: unknown): UpdateCheckResult {
  const base: UpdateCheckResult = {
    currentVersion,
    latest: null,
    minSupported: null,
    updateAvailable: false,
    severity: null,
    releases: [],
    allReleases: [],
    blocked: false,
    invalidPayload: false,
  };
  if (!payload || typeof payload !== "object") return { ...base, invalidPayload: true };
  const file = payload as Partial<VersionFile>;
  const latest = typeof file.latest === "string" ? file.latest : null;
  const minSupported = typeof file.minSupported === "string" ? file.minSupported : null;
  const releases = Array.isArray(file.releases) ? file.releases : [];
  const valid = releases.filter(
    (r): r is ReleaseEntry =>
      !!r && typeof r === "object" && typeof (r as ReleaseEntry).version === "string",
  );
  const allReleases = [...valid].sort((a, b) => compareSemver(b.version, a.version));
  const newer = valid
    .filter((r) => isNewerVersion(r.version, currentVersion))
    .sort((a, b) => compareSemver(b.version, a.version));
  const severity: ReleaseSeverity | null = newer.some((r) => r.severity === "required")
    ? "required"
    : newer.length > 0
      ? "optional"
      : null;
  const blocked =
    minSupported !== null &&
    parseSemver(currentVersion) !== null &&
    parseSemver(minSupported) !== null &&
    compareSemver(currentVersion, minSupported) < 0;
  return {
    currentVersion,
    latest,
    minSupported,
    updateAvailable: newer.length > 0,
    severity,
    releases: newer,
    allReleases,
    blocked,
    invalidPayload: latest === null && valid.length === 0,
  };
}

/**
 * 'required' releases that must show a blocking banner — only for the
 * platform accounts the user actually has connected. A release with an
 * empty/missing `affects` list applies to every platform.
 */
export function requiredReleasesFor(
  result: UpdateCheckResult,
  connectedPlatforms: string[],
): ReleaseEntry[] {
  return result.releases.filter(
    (r) =>
      r.severity === "required" &&
      (!r.affects || r.affects.length === 0 ||
        r.affects.some((p) => connectedPlatforms.includes(p))),
  );
}

// ----------------------------------------------------------------- client ---

export type FetchFn = (url: string, init?: { headers?: Record<string, string> }) => Promise<{
  status: number;
  headers?: { get: (name: string) => string | null };
  text: () => Promise<string>;
}>;

export interface UpdateClientOptions {
  currentVersion: string;
  source?: UpdateSource;
  /** Poll interval in ms; default 6 hours (GUIDE-BN.md §5 / Prompt 4.1). */
  pollIntervalMs?: number;
  fetchImpl?: FetchFn;
  /** Optional persistence for the ETag + last good payload (localStorage
   *  in the browser; an in-memory map in tests/Node). */
  store?: {
    getItem: (key: string) => string | null;
    setItem: (key: string, value: string) => void;
  };
  onUpdate?: (result: CheckedUpdate) => void;
}

export type CheckStatus = "ok" | "cached" | "offline" | "error" | "not-modified";

export interface CheckedUpdate extends UpdateCheckResult {
  status: CheckStatus;
  source: string;
  /** True when the payload came from the cache because the network failed. */
  fromCache: boolean;
  error?: string;
}

const ETAG_KEY = "sh_update_etag_v1";
const PAYLOAD_KEY = "sh_update_payload_v1";
export const POLL_INTERVAL_MS = 6 * 60 * 60 * 1000; // 6 hours

function defaultFetch(): FetchFn | null {
  const f = (globalThis as { fetch?: typeof fetch }).fetch;
  if (!f) return null;
  return async (url, init) => {
    const res = await f(url, { headers: init?.headers });
    return { status: res.status, headers: { get: (n: string) => res.headers.get(n) }, text: () => res.text() };
  };
}

export class UpdateClient {
  readonly currentVersion: string;
  readonly source: UpdateSource;
  readonly pollIntervalMs: number;
  private fetchImpl: FetchFn | null;
  private store: UpdateClientOptions["store"] | null;
  private onUpdate: UpdateClientOptions["onUpdate"] | undefined;
  private etag: string | null = null;
  private cached: VersionFile | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(opts: UpdateClientOptions) {
    this.currentVersion = opts.currentVersion;
    this.source = opts.source ?? LOCAL_SOURCE;
    this.pollIntervalMs = opts.pollIntervalMs ?? POLL_INTERVAL_MS;
    this.fetchImpl = opts.fetchImpl ?? defaultFetch();
    this.store = opts.store ?? null;
    this.onUpdate = opts.onUpdate;
    try {
      this.etag = this.store?.getItem(ETAG_KEY) ?? null;
      const raw = this.store?.getItem(PAYLOAD_KEY);
      this.cached = raw ? (JSON.parse(raw) as VersionFile) : null;
    } catch {
      this.etag = null;
      this.cached = null;
    }
  }

  /** One check. Offline / failed fetch falls back to the cached payload
   *  (status "offline"/"error", fromCache true) instead of throwing. */
  async check(): Promise<CheckedUpdate> {
    const url = sourceUrl(this.source);
    const source = sourceLabel(this.source);
    const offline =
      typeof navigator !== "undefined" && typeof navigator.onLine === "boolean" && !navigator.onLine;
    const fail = (status: CheckStatus, error: string): CheckedUpdate => {
      if (this.cached) {
        const result = evaluateUpdates(this.currentVersion, this.cached);
        return { ...result, status, source, fromCache: true, error };
      }
      const result = evaluateUpdates(this.currentVersion, null);
      return { ...result, status, source, fromCache: false, error };
    };
    if (offline) return fail("offline", "offline");
    if (!this.fetchImpl) return fail("error", "no fetch available in this environment");
    let res: Awaited<ReturnType<FetchFn>>;
    try {
      res = await this.fetchImpl(url, this.etag ? { headers: { "If-None-Match": this.etag } } : {});
    } catch (err) {
      return fail("offline", err instanceof Error ? err.message : "fetch failed");
    }
    if (res.status === 304) {
      if (this.cached) {
        const result = evaluateUpdates(this.currentVersion, this.cached);
        return { ...result, status: "not-modified", source, fromCache: true };
      }
      return fail("error", "server returned 304 but no cached payload exists");
    }
    if (res.status < 200 || res.status >= 300) {
      return fail("error", `HTTP ${res.status} from ${url}`);
    }
    let payload: unknown;
    try {
      payload = JSON.parse(await res.text()) as unknown;
    } catch {
      return fail("error", "update payload is not valid JSON");
    }
    if (payload && typeof payload === "object") {
      this.cached = payload as VersionFile;
      const etag = res.headers?.get("etag") ?? res.headers?.get("ETag") ?? null;
      if (etag) {
        this.etag = etag;
        try {
          this.store?.setItem(ETAG_KEY, etag);
        } catch {
          // ignore
        }
      }
      try {
        this.store?.setItem(PAYLOAD_KEY, JSON.stringify(payload));
      } catch {
        // Storage failures must not break the check.
      }
    }
    const result = evaluateUpdates(this.currentVersion, payload);
    const checked: CheckedUpdate = { ...result, status: "ok", source, fromCache: false };
    this.onUpdate?.(checked);
    return checked;
  }

  /** Check now, then every pollIntervalMs. Returns a stop function. */
  start(): () => void {
    void this.check();
    this.timer = setInterval(() => void this.check(), this.pollIntervalMs);
    return () => this.stop();
  }

  stop(): void {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /** For tests / UI: the last good payload, if any. */
  get cachedPayload(): VersionFile | null {
    return this.cached;
  }
}

export const PACKAGE_NAME = "@social-hub/update-client";
export default PACKAGE_NAME;
