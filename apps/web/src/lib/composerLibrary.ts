// Composer library (Phase C, v0.5.0): hashtag groups + saved
// captions/signatures, per workspace.
//
// Live mode stores them in Supabase (hashtag_groups / saved_captions,
// migration 0025, RLS workspace-scoped). Before that migration is
// applied — and in demo mode — they live in this browser's
// localStorage, scoped by workspace id, and the UI says so honestly
// (`source: "local"`). Nothing here ever holds a token or secret:
// names + plain text only, which is also why the workspace backup
// (lib/workspaceBackup.ts) may include them.
import { appMode, supabase } from "./supabase";

export interface HashtagGroup {
  id: string;
  name: string;
  hashtags: string;
}

export type SavedCaptionKind = "caption" | "signature";

export interface SavedCaption {
  id: string;
  name: string;
  body: string;
  kind: SavedCaptionKind;
}

export interface ComposerLibrary {
  groups: HashtagGroup[];
  captions: SavedCaption[];
  /** "db" = Supabase tables; "local" = this browser only. */
  source: "db" | "local";
}

const LOCAL_KEY = "sh_composer_library_v1";

interface LocalShape {
  [workspaceId: string]: { groups: HashtagGroup[]; captions: SavedCaption[] };
}

function loadLocalAll(): LocalShape {
  try {
    const raw = localStorage.getItem(LOCAL_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as LocalShape;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function saveLocalAll(all: LocalShape): void {
  try {
    localStorage.setItem(LOCAL_KEY, JSON.stringify(all));
  } catch {
    // Storage full/blocked — the in-memory list still works this session.
  }
}

function loadLocal(workspaceId: string): ComposerLibrary {
  const entry = loadLocalAll()[workspaceId];
  return {
    groups: entry?.groups ?? [],
    captions: entry?.captions ?? [],
    source: "local",
  };
}

function saveLocal(workspaceId: string, lib: ComposerLibrary): void {
  const all = loadLocalAll();
  all[workspaceId] = { groups: lib.groups, captions: lib.captions };
  saveLocalAll(all);
}

/** Normalize hashtag text: ensure each tag starts with #, collapse
 *  whitespace. Pure — unit-tested. */
export function normalizeHashtags(text: string): string {
  return text
    .split(/[\s,]+/)
    .map((t) => t.trim())
    .filter(Boolean)
    .map((t) => (t.startsWith("#") ? t : `#${t}`))
    .join(" ");
}

/** Append a block of text (hashtags / caption / signature) to the
 *  post body with a blank line between, never duplicating an
 *  identical trailing block. Pure — unit-tested. */
export function appendToBody(body: string, block: string): string {
  const clean = block.trim();
  if (!clean) return body;
  if (!body.trim()) return clean;
  if (body.trimEnd().endsWith(clean)) return body;
  return `${body.trimEnd()}\n\n${clean}`;
}

function newLocalId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;
}

const useDb = (): boolean => appMode === "live" && supabase !== null;

export async function loadComposerLibrary(
  workspaceId: string,
): Promise<ComposerLibrary> {
  if (useDb() && supabase) {
    const [groupsRes, captionsRes] = await Promise.all([
      supabase
        .from("hashtag_groups")
        .select("id, name, hashtags")
        .eq("workspace_id", workspaceId)
        .order("created_at", { ascending: true }),
      supabase
        .from("saved_captions")
        .select("id, name, body, kind")
        .eq("workspace_id", workspaceId)
        .order("created_at", { ascending: true }),
    ]);
    if (!groupsRes.error && !captionsRes.error) {
      return {
        groups: (groupsRes.data ?? []) as HashtagGroup[],
        captions: ((captionsRes.data ?? []) as SavedCaption[]).map((c) => ({
          ...c,
          kind: c.kind === "signature" ? "signature" : "caption",
        })),
        source: "db",
      };
    }
    // Pre-migration 0025 (tables missing): browser fallback.
  }
  return loadLocal(workspaceId);
}

export async function addHashtagGroup(
  workspaceId: string,
  userId: string | null,
  name: string,
  hashtags: string,
  current: ComposerLibrary,
): Promise<ComposerLibrary> {
  const cleanName = name.trim();
  const cleanTags = normalizeHashtags(hashtags);
  if (current.source === "db" && useDb() && supabase && userId) {
    const { data, error } = await supabase
      .from("hashtag_groups")
      .insert({
        workspace_id: workspaceId,
        name: cleanName,
        hashtags: cleanTags,
        created_by: userId,
      })
      .select("id, name, hashtags")
      .single();
    if (!error && data) {
      return { ...current, groups: [...current.groups, data as HashtagGroup] };
    }
  }
  const next: ComposerLibrary = {
    ...current,
    source: current.source === "db" ? "local" : current.source,
    groups: [
      ...current.groups,
      { id: newLocalId("hg"), name: cleanName, hashtags: cleanTags },
    ],
  };
  saveLocal(workspaceId, next);
  return next;
}

export async function deleteHashtagGroup(
  workspaceId: string,
  id: string,
  current: ComposerLibrary,
): Promise<ComposerLibrary> {
  if (current.source === "db" && useDb() && supabase) {
    await supabase
      .from("hashtag_groups")
      .delete()
      .eq("id", id)
      .eq("workspace_id", workspaceId);
  }
  const next = { ...current, groups: current.groups.filter((g) => g.id !== id) };
  if (next.source === "local") saveLocal(workspaceId, next);
  return next;
}

export async function addSavedCaption(
  workspaceId: string,
  userId: string | null,
  name: string,
  body: string,
  kind: SavedCaptionKind,
  current: ComposerLibrary,
): Promise<ComposerLibrary> {
  const cleanName = name.trim();
  const cleanBody = body.trim();
  if (current.source === "db" && useDb() && supabase && userId) {
    const { data, error } = await supabase
      .from("saved_captions")
      .insert({
        workspace_id: workspaceId,
        name: cleanName,
        body: cleanBody,
        kind,
        created_by: userId,
      })
      .select("id, name, body, kind")
      .single();
    if (!error && data) {
      return { ...current, captions: [...current.captions, data as SavedCaption] };
    }
  }
  const next: ComposerLibrary = {
    ...current,
    source: current.source === "db" ? "local" : current.source,
    captions: [
      ...current.captions,
      { id: newLocalId("sc"), name: cleanName, body: cleanBody, kind },
    ],
  };
  saveLocal(workspaceId, next);
  return next;
}

export async function deleteSavedCaption(
  workspaceId: string,
  id: string,
  current: ComposerLibrary,
): Promise<ComposerLibrary> {
  if (current.source === "db" && useDb() && supabase) {
    await supabase
      .from("saved_captions")
      .delete()
      .eq("id", id)
      .eq("workspace_id", workspaceId);
  }
  const next = {
    ...current,
    captions: current.captions.filter((c) => c.id !== id),
  };
  if (next.source === "local") saveLocal(workspaceId, next);
  return next;
}

/** Replace the whole library (workspace backup import). DB mode
 *  inserts rows; local mode overwrites this workspace's entry. */
export async function importComposerLibrary(
  workspaceId: string,
  userId: string | null,
  incoming: { groups: HashtagGroup[]; captions: SavedCaption[] },
  current: ComposerLibrary,
): Promise<ComposerLibrary> {
  let lib = current;
  for (const g of incoming.groups) {
    if (!lib.groups.some((x) => x.name === g.name && x.hashtags === g.hashtags)) {
      lib = await addHashtagGroup(workspaceId, userId, g.name, g.hashtags, lib);
    }
  }
  for (const c of incoming.captions) {
    if (!lib.captions.some((x) => x.name === c.name && x.body === c.body)) {
      lib = await addSavedCaption(workspaceId, userId, c.name, c.body, c.kind, lib);
    }
  }
  return lib;
}
