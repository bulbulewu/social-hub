// Browser extension — Phase 4, Prompt 4.4 (WXT, Manifest V3).
// Entry points live in entrypoints/ (popup, sidepanel, background,
// content script); shared helpers in src/lib/ (drafts, auth, update-check).
export const PACKAGE_NAME = "@social-hub/extension";
export const EXTENSION_VERSION = "0.3.0";
export { loadDrafts, saveDraft, deleteDraft, loadSettings, saveSettings } from "./lib/drafts";
export type { SharedDraft, ExtensionSettings } from "./lib/drafts";
export { appMode, isSupabaseConfigured } from "./lib/auth";
export default PACKAGE_NAME;
