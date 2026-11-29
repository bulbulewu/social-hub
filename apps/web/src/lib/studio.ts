// Studio → Composer handoff (Phase 6). The Studio exports an image;
// the Composer picks it up when it next mounts and attaches it to
// the post being written. One pending export at a time, stored in
// this browser only (localStorage) — the same demo/live pattern as
// the posts store. The item is removed as soon as it is taken, so an
// export can never attach twice.
import type { PostMediaItem } from "./demo";

export interface StudioExportItem {
  id: string;
  name: string;
  kind: "image" | "video";
  size: number;
  dataUrl: string;
  createdAt: string;
}

const STUDIO_EXPORT_KEY = "sh_studio_export_v1";

export function saveStudioExport(item: StudioExportItem): void {
  try {
    localStorage.setItem(STUDIO_EXPORT_KEY, JSON.stringify(item));
  } catch {
    // Storage full/blocked — the export is lost, the download remains.
  }
}

/** Read and clear the pending Studio export, if any. */
export function takeStudioExport(): StudioExportItem | null {
  try {
    const raw = localStorage.getItem(STUDIO_EXPORT_KEY);
    if (!raw) return null;
    localStorage.removeItem(STUDIO_EXPORT_KEY);
    const parsed = JSON.parse(raw) as StudioExportItem;
    if (typeof parsed.dataUrl !== "string") return null;
    if (parsed.kind === "video") {
      if (!parsed.dataUrl.startsWith("data:video/")) return null;
    } else if (!parsed.dataUrl.startsWith("data:image/")) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function studioExportToMedia(item: StudioExportItem): PostMediaItem {
  return { id: item.id, name: item.name, kind: item.kind, size: item.size, dataUrl: item.dataUrl };
}
