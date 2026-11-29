// Shared extension helpers: drafts + settings in chrome.storage.local.
import { browser } from "wxt/browser";

export interface SharedDraft {
  id: string;
  text: string;
  title?: string;
  url?: string;
  imageUrl?: string;
  platforms: string[];
  createdAt: string;
  source: "popup" | "content-script" | "context-menu";
}

const DRAFTS_KEY = "sh_drafts_v1";
const SETTINGS_KEY = "sh_ext_settings_v1";

export interface ExtensionSettings {
  /** Deployed web app URL (none exists yet — set it once the web app is hosted). */
  webAppUrl: string;
  /** Optional override for the version.json URL (defaults to the GitHub raw URL). */
  updateUrl: string;
}

export const DEFAULT_SETTINGS: ExtensionSettings = { webAppUrl: "", updateUrl: "" };

export async function loadDrafts(): Promise<SharedDraft[]> {
  const data = await browser.storage.local.get(DRAFTS_KEY);
  const drafts = data[DRAFTS_KEY];
  return Array.isArray(drafts) ? (drafts as SharedDraft[]) : [];
}

export async function saveDraft(
  draft: Omit<SharedDraft, "id" | "createdAt">,
): Promise<SharedDraft> {
  const full: SharedDraft = {
    ...draft,
    id: `draft_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
    createdAt: new Date().toISOString(),
  };
  const drafts = await loadDrafts();
  await browser.storage.local.set({ [DRAFTS_KEY]: [full, ...drafts].slice(0, 100) });
  return full;
}

export async function deleteDraft(id: string): Promise<void> {
  const drafts = await loadDrafts();
  await browser.storage.local.set({ [DRAFTS_KEY]: drafts.filter((d) => d.id !== id) });
}

export async function loadSettings(): Promise<ExtensionSettings> {
  const data = await browser.storage.local.get(SETTINGS_KEY);
  const saved = data[SETTINGS_KEY];
  return { ...DEFAULT_SETTINGS, ...(saved as Partial<ExtensionSettings> | undefined) };
}

export async function saveSettings(patch: Partial<ExtensionSettings>): Promise<ExtensionSettings> {
  const next = { ...(await loadSettings()), ...patch };
  await browser.storage.local.set({ [SETTINGS_KEY]: next });
  return next;
}
