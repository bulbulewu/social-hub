// White-label branding — web app wiring.
//
// SINGLE-INSTANCE branding: one install = one brand. The instance
// brand (name/logo/color + hide toggle) lives in localStorage in
// demo mode, and per-workspace client branding lives per workspace
// in localStorage too — the same shapes a future Supabase
// `instance_branding` / `workspace_branding` table will hold, so
// they can move to Supabase without changing the UI (same demo/live
// pattern as the Brand Kit and the competitors store). No server
// call happens here; no migration is added in this step.
//
// The pure validation lives in @social-hub/media (branding.ts);
// this file only wires it to browser storage + React state.
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import {
  InstanceBrandingStore,
  MAX_LOGO_BYTES,
  WorkspaceBrandingStore,
  dataUrlByteSize,
  defaultInstanceBranding,
  defaultWorkspaceBranding,
  effectiveBrand,
  validateInstanceBranding,
  type EffectiveBrand,
  type InstanceBranding,
  type WorkspaceBranding,
} from "@social-hub/media";

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** The browser's localStorage, or a no-op in-memory store when unavailable. */
export function browserBrandingStorage(): StorageLike {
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

export function loadInstanceBranding(storage: StorageLike = browserBrandingStorage()): InstanceBranding {
  return new InstanceBrandingStore(storage).load();
}

export function saveInstanceBranding(
  branding: InstanceBranding,
  storage: StorageLike = browserBrandingStorage(),
): void {
  new InstanceBrandingStore(storage).save(branding);
}

export function loadWorkspaceBranding(
  workspaceId: string,
  storage: StorageLike = browserBrandingStorage(),
): WorkspaceBranding {
  return new WorkspaceBrandingStore(storage).load(workspaceId);
}

export function saveWorkspaceBranding(
  branding: WorkspaceBranding,
  storage: StorageLike = browserBrandingStorage(),
): void {
  new WorkspaceBrandingStore(storage).save(branding);
}

export function clearWorkspaceBranding(
  workspaceId: string,
  storage: StorageLike = browserBrandingStorage(),
): void {
  new WorkspaceBrandingStore(storage).clear(workspaceId);
}

export type LogoFileError = "too-big" | "not-image";

/**
 * Read an uploaded logo file as a data URL. Refuses non-images and
 * anything over the 200 KB limit BEFORE reading it into memory as a
 * string, and re-checks the decoded size afterwards. Uses
 * `arrayBuffer()` (not FileReader) so it is testable in Node.
 */
export async function readLogoFile(
  file: File,
): Promise<{ ok: true; dataUrl: string } | { ok: false; error: LogoFileError }> {
  if (!file.type.startsWith("image/")) return { ok: false, error: "not-image" };
  if (file.size > MAX_LOGO_BYTES) return { ok: false, error: "too-big" };
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  const dataUrl = `data:${file.type};base64,${btoa(binary)}`;
  if (dataUrlByteSize(dataUrl) > MAX_LOGO_BYTES) return { ok: false, error: "too-big" };
  return { ok: true, dataUrl };
}

// ---------------------------------------------------------------------------
// React context — the header, sidebar and login screen read the
// effective brand from here so a save in Settings updates them live.
// ---------------------------------------------------------------------------

interface BrandingContextValue {
  branding: InstanceBranding;
  effective: EffectiveBrand;
  /** Save; returns false (and keeps the old brand) when invalid. */
  saveBranding: (next: InstanceBranding) => boolean;
  resetBranding: () => void;
  /** Bumped whenever any workspace branding is saved/cleared, so
   *  the dashboard re-reads the current workspace's branding. */
  workspaceVersion: number;
  bumpWorkspaceVersion: () => void;
}

const BrandingContext = createContext<BrandingContextValue | null>(null);

export function BrandingProvider({ children }: { children: ReactNode }) {
  const [branding, setBranding] = useState<InstanceBranding>(() => loadInstanceBranding());
  const [workspaceVersion, setWorkspaceVersion] = useState(0);

  // Another tab could change the stored brand — re-read on focus.
  useEffect(() => {
    const onFocus = () => setBranding(loadInstanceBranding());
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, []);

  const saveBranding = useCallback((next: InstanceBranding) => {
    if (!validateInstanceBranding(next).ok) return false;
    try {
      saveInstanceBranding(next);
    } catch {
      return false;
    }
    setBranding(next);
    return true;
  }, []);

  const resetBranding = useCallback(() => {
    const next = defaultInstanceBranding();
    try {
      saveInstanceBranding(next);
    } catch {
      // Ignore storage failures; still show the default in-memory.
    }
    setBranding(next);
  }, []);

  const bumpWorkspaceVersion = useCallback(() => {
    setWorkspaceVersion((v) => v + 1);
  }, []);

  const value = useMemo<BrandingContextValue>(
    () => ({
      branding,
      effective: effectiveBrand(branding),
      saveBranding,
      resetBranding,
      workspaceVersion,
      bumpWorkspaceVersion,
    }),
    [branding, saveBranding, resetBranding, workspaceVersion, bumpWorkspaceVersion],
  );

  return <BrandingContext.Provider value={value}>{children}</BrandingContext.Provider>;
}

export function useBranding(): BrandingContextValue {
  const ctx = useContext(BrandingContext);
  if (!ctx) throw new Error("useBranding must be used inside BrandingProvider");
  return ctx;
}
