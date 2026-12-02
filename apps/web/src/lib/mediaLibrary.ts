// Media library — web app (AI image generation).
//
// Generated images can be saved here (per workspace, localStorage —
// the same demo/live pattern as the competitors store) instead of
// only going straight into a design. A saved image can be added to
// a design, attached to the Composer (via the existing Studio
// handoff in lib/studio.ts, so the Composer's 2 MB demo budget and
// "too big" message apply unchanged), downloaded, or deleted.
//
// No Supabase `media_library` table exists yet — when one lands, the
// stored shape (same fields, workspace-scoped) can move there
// without changing the UI. Nothing here calls a server.
import type { ImageAspectRatio } from "@social-hub/ai";
import { newId } from "./demo";

export interface LibraryImage {
  id: string;
  name: string;
  prompt: string;
  aspectRatio: ImageAspectRatio;
  mimeType: string;
  dataUrl: string;
  createdAt: string;
  source: "gemini";
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const LIBRARY_KEY = "sh_media_library_v1";
/** LocalStorage is ~5 MB per origin and one generated PNG is often
 *  0.5–1.5 MB, so the library is capped — the oldest image is dropped
 *  when a new save would exceed the cap. */
export const MAX_LIBRARY_IMAGES = 10;

export interface NewLibraryImage {
  name: string;
  prompt: string;
  aspectRatio: ImageAspectRatio;
  mimeType: string;
  dataUrl: string;
}

/** Approximate decoded byte size of a base64 data URL (no decoding). */
export function dataUrlByteSize(dataUrl: string): number {
  const comma = dataUrl.indexOf(",");
  const b64 = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
  const clean = b64.replace(/\s/g, "");
  const padding = clean.endsWith("==") ? 2 : clean.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((clean.length * 3) / 4) - padding);
}

function isLibraryImage(value: unknown): value is LibraryImage {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.id === "string" &&
    typeof v.name === "string" &&
    typeof v.prompt === "string" &&
    typeof v.dataUrl === "string" &&
    v.dataUrl.startsWith("data:image/") &&
    typeof v.createdAt === "string"
  );
}

export function loadLibraryImages(storage: StorageLike, workspaceId: string): LibraryImage[] {
  try {
    const raw = storage.getItem(LIBRARY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is LibraryImage & { workspaceId: string } =>
        isLibraryImage(item) && (item as { workspaceId?: unknown }).workspaceId === workspaceId,
    );
  } catch {
    return [];
  }
}

function saveAll(storage: StorageLike, workspaceId: string, mine: LibraryImage[]): void {
  try {
    const raw = storage.getItem(LIBRARY_KEY);
    let all: unknown[] = [];
    try {
      const parsed = raw ? (JSON.parse(raw) as unknown) : [];
      if (Array.isArray(parsed)) all = parsed;
    } catch {
      all = [];
    }
    const others = all.filter(
      (item) => !isLibraryImage(item) || (item as { workspaceId?: unknown }).workspaceId !== workspaceId,
    );
    storage.setItem(LIBRARY_KEY, JSON.stringify([...others, ...mine]));
  } catch {
    // Storage full/blocked — the save is lost; the image itself is
    // still on screen (preview/download) so nothing is faked.
  }
}

/** Save a generated image; returns the updated list (oldest dropped past the cap). */
export function saveLibraryImage(
  storage: StorageLike,
  workspaceId: string,
  image: NewLibraryImage,
): LibraryImage[] {
  const current = loadLibraryImages(storage, workspaceId);
  const item: LibraryImage & { workspaceId: string } = {
    ...image,
    id: newId("libimg"),
    createdAt: new Date().toISOString(),
    source: "gemini",
    workspaceId,
  };
  const next = [...current, item].slice(-MAX_LIBRARY_IMAGES);
  saveAll(storage, workspaceId, next);
  return next;
}

export function removeLibraryImage(
  storage: StorageLike,
  workspaceId: string,
  id: string,
): LibraryImage[] {
  const next = loadLibraryImages(storage, workspaceId).filter((item) => item.id !== id);
  saveAll(storage, workspaceId, next);
  return next;
}
