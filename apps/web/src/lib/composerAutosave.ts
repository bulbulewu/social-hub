// Composer autosave draft recovery (Phase C, v0.5.0).
//
// While typing, the composer form (text, platforms, first comment,
// campaign, schedule fields — never media bytes) is saved to this
// browser, scoped per workspace. Reopening the Composer restores it
// with a notice + discard button, so a closed tab / crashed browser
// never eats a half-written post. Saving or scheduling clears it.
import type { DemoPlatform } from "./demo";

export interface ComposerAutosave {
  body: string;
  selected: DemoPlatform[];
  firstComment: string;
  campaign: string;
  date: string;
  time: string;
  savedAt: string;
}

const KEY = "sh_composer_autosave_v1";

interface Shape {
  [workspaceId: string]: ComposerAutosave;
}

function loadAll(): Shape {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Shape;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function saveAll(all: Shape): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(all));
  } catch {
    // Ignore storage failures.
  }
}

/** True when there is anything worth restoring. Pure. */
export function hasAutosaveContent(save: ComposerAutosave | null): boolean {
  return Boolean(
    save && (save.body.trim() || save.firstComment.trim() || save.campaign.trim()),
  );
}

export function saveComposerAutosave(
  workspaceId: string,
  save: Omit<ComposerAutosave, "savedAt">,
): void {
  const all = loadAll();
  if (!hasAutosaveContent({ ...save, savedAt: "" })) {
    delete all[workspaceId];
  } else {
    all[workspaceId] = { ...save, savedAt: new Date().toISOString() };
  }
  saveAll(all);
}

export function loadComposerAutosave(
  workspaceId: string,
): ComposerAutosave | null {
  const save = loadAll()[workspaceId] ?? null;
  return hasAutosaveContent(save) ? save : null;
}

export function clearComposerAutosave(workspaceId: string): void {
  const all = loadAll();
  delete all[workspaceId];
  saveAll(all);
}
