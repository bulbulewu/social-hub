// Bio page persistence — Phase 9, Prompt 9.2.
// Demo mode: the bio page + local click counters live in
// localStorage in this browser only. The static HTML export has no
// tracking, so clicks on a deployed page are NOT counted here —
// the counter only counts clicks on links inside the app's preview.
import {
  addBioLink,
  createBioPage,
  moveBioLink,
  recordBioClick,
  removeBioLink,
  renderBioHtml,
  toggleBioLink,
  type BioPage,
} from "@social-hub/core";

const BIO_KEY = "sh_bio_page_v1";

export function loadBioPage(workspaceId: string): BioPage {
  try {
    const raw = localStorage.getItem(BIO_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as BioPage;
      if (parsed && Array.isArray(parsed.links) && parsed.workspaceId === workspaceId) {
        return parsed;
      }
    }
  } catch {
    // Corrupt storage — start fresh.
  }
  return createBioPage(workspaceId, "");
}

export function saveBioPage(page: BioPage): void {
  try {
    localStorage.setItem(BIO_KEY, JSON.stringify(page));
  } catch {
    // Storage full/blocked — the page is lost, the HTML download remains.
  }
}

export function downloadTextFile(filename: string, text: string, mime: string): void {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export { addBioLink, createBioPage, moveBioLink, recordBioClick, removeBioLink, renderBioHtml, toggleBioLink };
export type { BioPage };
