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

/**
 * Stored shape: one bio page per workspace, keyed by workspace id.
 * The old shape stored a SINGLE page under this key, so saving in
 * workspace B overwrote (destroyed) workspace A's page. Loading
 * migrates the legacy single page into the record under its own
 * workspace id; a legacy page with no workspace id is claimed by
 * the first workspace that loads it (its workspaceId is rewritten
 * on load, so the next save stores it under that workspace).
 */
type StoredBioPages = Record<string, BioPage>;

function loadStoredPages(): StoredBioPages {
  try {
    const raw = localStorage.getItem(BIO_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as BioPage | StoredBioPages;
    if (parsed && Array.isArray((parsed as BioPage).links)) {
      // Legacy single-page shape.
      const legacy = parsed as BioPage;
      return legacy.workspaceId ? { [legacy.workspaceId]: legacy } : { "": legacy };
    }
    if (parsed && typeof parsed === "object") return parsed as StoredBioPages;
  } catch {
    // Corrupt storage — start fresh.
  }
  return {};
}

function saveStoredPages(pages: StoredBioPages): void {
  try {
    localStorage.setItem(BIO_KEY, JSON.stringify(pages));
  } catch {
    // Storage full/blocked — the page is lost, the HTML download remains.
  }
}

export function loadBioPage(workspaceId: string): BioPage {
  const stored = loadStoredPages();
  const mine = stored[workspaceId];
  if (mine) return mine;
  // Claim a legacy page that predates workspaces (workspaceId "").
  const legacy = stored[""];
  if (legacy) {
    const claimed: BioPage = { ...legacy, workspaceId };
    const next = { ...stored, [workspaceId]: claimed };
    delete next[""];
    saveStoredPages(next);
    return claimed;
  }
  return createBioPage(workspaceId, "");
}

export function saveBioPage(page: BioPage): void {
  const stored = loadStoredPages();
  // Saving a claimed legacy page drops the "" entry; other
  // workspaces' pages are preserved untouched.
  if (page.workspaceId) delete stored[""];
  stored[page.workspaceId] = page;
  saveStoredPages(stored);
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
