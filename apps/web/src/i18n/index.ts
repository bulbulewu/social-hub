import { bn, type Language, type Strings } from "./bn";
import { en } from "./en";

export const STRINGS: Record<Language, Strings> = { bn, en };
export type { Language, Strings };
export { bn, en };

const LANG_KEY = "sh_lang_v1";

export function getInitialLanguage(): Language {
  try {
    const saved = localStorage.getItem(LANG_KEY);
    if (saved === "bn" || saved === "en") return saved;
  } catch {
    // localStorage unavailable — fall back to default.
  }
  return "bn"; // Default Bangla (PRD).
}

export function saveLanguage(lang: Language): void {
  try {
    localStorage.setItem(LANG_KEY, lang);
  } catch {
    // Ignore storage failures.
  }
}
