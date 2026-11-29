// Update state for the web app — Phase 4, Prompt 4.1.
//
// Wires @social-hub/update-client into React: checks on app start and
// every 6 hours, exposes the result to the TopBar bell, the Updates page
// and the blocking Update screen (below minSupported).
//
// SOURCE: local/dev by default — /release/version.json served by this web
// app (a copy of the repo-root release/*.json). There is NO GitHub repo
// yet, so the GitHub source is not live; set VITE_GITHUB_REPO to
// "owner/social-hub" once a real repo exists and the client switches to
// the raw-GitHub URL. The changelog (release/changelog.json) is merged in
// as a second source for platform-change entries.
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  evaluateUpdates,
  LOCAL_SOURCE,
  POLL_INTERVAL_MS,
  UpdateClient,
  type CheckedUpdate,
  type ReleaseEntry,
  type UpdateSource,
  type VersionFile,
} from "@social-hub/update-client";
import { APP_VERSION } from "../index";

export type { CheckedUpdate };

const STORAGE = {
  getItem: (key: string) => {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  setItem: (key: string, value: string) => {
    try {
      localStorage.setItem(key, value);
    } catch {
      // Ignore.
    }
  },
};

function resolveSource(): UpdateSource {
  const repo = (import.meta.env.VITE_GITHUB_REPO as string | undefined)?.trim();
  if (repo) return { kind: "github", repo };
  return LOCAL_SOURCE;
}

/** Merge changelog releases into the version payload, deduped by version. */
export function mergeChangelog(version: VersionFile, changelog: VersionFile): VersionFile {
  const seen = new Map<string, ReleaseEntry>();
  for (const r of version.releases ?? []) seen.set(r.version, r);
  for (const r of changelog.releases ?? []) {
    if (!seen.has(r.version)) seen.set(r.version, r);
  }
  return {
    latest: version.latest ?? changelog.latest,
    minSupported: version.minSupported ?? changelog.minSupported,
    releases: [...seen.values()],
  };
}

interface UpdateState {
  result: CheckedUpdate | null;
  checking: boolean;
  lastChecked: Date | null;
  source: string;
  checkNow: () => Promise<void>;
}

const UpdateContext = createContext<UpdateState | null>(null);

export function UpdateProvider({ children }: { children: ReactNode }) {
  const [result, setResult] = useState<CheckedUpdate | null>(null);
  const [checking, setChecking] = useState(false);
  const [lastChecked, setLastChecked] = useState<Date | null>(null);
  const clientRef = useRef<UpdateClient | null>(null);
  const source = useMemo(resolveSource, []);
  const sourceLabel = source.kind === "github" ? `github:${source.repo}` : "local-dev";

  const checkNow = useCallback(async () => {
    const client = clientRef.current;
    if (!client) return;
    setChecking(true);
    try {
      const checked = await client.check();
      // Merge changelog.json (same release shape) so platform-change
      // entries published there also appear as update cards.
      let merged = checked;
      try {
        const res = await fetch("/release/changelog.json");
        if (res.ok) {
          const changelog = (await res.json()) as VersionFile;
          const base = client.cachedPayload ?? { releases: [] };
          const evaluated = evaluateUpdates(APP_VERSION, mergeChangelog(base, changelog));
          merged = { ...evaluated, status: checked.status, source: checked.source, fromCache: checked.fromCache };
        }
      } catch {
        // Changelog merge is best-effort; the version.json result stands.
      }
      setResult(merged);
      setLastChecked(new Date());
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    const client = new UpdateClient({
      currentVersion: APP_VERSION,
      source,
      pollIntervalMs: POLL_INTERVAL_MS,
      store: STORAGE,
      onUpdate: (checked) => {
        setResult(checked);
        setLastChecked(new Date());
      },
    });
    clientRef.current = client;
    const stop = client.start();
    return () => {
      stop();
      clientRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source]);

  const value = useMemo<UpdateState>(
    () => ({ result, checking, lastChecked, source: sourceLabel, checkNow }),
    [result, checking, lastChecked, sourceLabel, checkNow],
  );
  return <UpdateContext.Provider value={value}>{children}</UpdateContext.Provider>;
}

export function useUpdates(): UpdateState {
  const ctx = useContext(UpdateContext);
  if (!ctx) throw new Error("useUpdates must be used inside UpdateProvider");
  return ctx;
}
