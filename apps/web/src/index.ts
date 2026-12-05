// Social Hub web app — Phase 1. Entry point is src/main.tsx (Vite);
// this module keeps the package's public exports working.
export const PACKAGE_NAME = "@social-hub/web";
export const APP_VERSION = "0.2.8";
export { STRINGS, bn, en } from "./i18n";
export type { Language, Strings } from "./i18n";
export { appMode, isSupabaseConfigured } from "./lib/supabase";
export default PACKAGE_NAME;
