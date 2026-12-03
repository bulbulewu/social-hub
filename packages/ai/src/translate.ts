// AI translation — Phase 11.
// Target languages for `translateCaption()` (Gemini BYOK). The app UI
// itself stays Bangla + English; this list only feeds the translate
// target picker. Display names are data (native name + English name),
// not UI strings, so they live here rather than in the i18n files.

export const SUPPORTED_TRANSLATION_LANGUAGES = [
  { code: "en", name: "English", nativeName: "English" },
  { code: "bn", name: "Bengali", nativeName: "বাংলা" },
  { code: "hi", name: "Hindi", nativeName: "हिन्दी" },
  { code: "ur", name: "Urdu", nativeName: "اردو" },
  { code: "ar", name: "Arabic", nativeName: "العربية" },
  { code: "es", name: "Spanish", nativeName: "Español" },
  { code: "fr", name: "French", nativeName: "Français" },
  { code: "pt", name: "Portuguese", nativeName: "Português" },
  { code: "id", name: "Indonesian", nativeName: "Bahasa Indonesia" },
  { code: "ms", name: "Malay", nativeName: "Bahasa Melayu" },
  { code: "tr", name: "Turkish", nativeName: "Türkçe" },
  { code: "ja", name: "Japanese", nativeName: "日本語" },
  { code: "ko", name: "Korean", nativeName: "한국어" },
  { code: "zh", name: "Chinese", nativeName: "中文" },
  { code: "de", name: "German", nativeName: "Deutsch" },
  { code: "it", name: "Italian", nativeName: "Italiano" },
  { code: "ru", name: "Russian", nativeName: "Русский" },
  { code: "th", name: "Thai", nativeName: "ไทย" },
  { code: "vi", name: "Vietnamese", nativeName: "Tiếng Việt" },
  { code: "ta", name: "Tamil", nativeName: "தமிழ்" },
  { code: "te", name: "Telugu", nativeName: "తెలుగు" },
  { code: "mr", name: "Marathi", nativeName: "मराठी" },
  { code: "pa", name: "Punjabi", nativeName: "ਪੰਜਾਬੀ" },
  { code: "ne", name: "Nepali", nativeName: "नेपाली" },
  { code: "si", name: "Sinhala", nativeName: "සිංහල" },
  { code: "nl", name: "Dutch", nativeName: "Nederlands" },
  { code: "pl", name: "Polish", nativeName: "Polski" },
  { code: "uk", name: "Ukrainian", nativeName: "Українська" },
  { code: "fa", name: "Persian", nativeName: "فارسی" },
  { code: "sw", name: "Swahili", nativeName: "Kiswahili" },
] as const;

export type TranslationLanguage =
  (typeof SUPPORTED_TRANSLATION_LANGUAGES)[number]["code"];

export type TranslationLanguageEntry =
  (typeof SUPPORTED_TRANSLATION_LANGUAGES)[number];

export function translationLanguage(code: string): TranslationLanguageEntry | undefined {
  return SUPPORTED_TRANSLATION_LANGUAGES.find((l) => l.code === code);
}

export function isSupportedTranslationLanguage(code: string): code is TranslationLanguage {
  return translationLanguage(code) !== undefined;
}

/** English name of a supported target language (for Gemini prompts). */
export function translationLanguageName(code: TranslationLanguage): string {
  return translationLanguage(code)?.name ?? code;
}

/** Picker label: native name first, English name in brackets. */
export function translationLanguageLabel(code: TranslationLanguage): string {
  const entry = translationLanguage(code);
  if (!entry) return code;
  return entry.nativeName === entry.name
    ? entry.name
    : `${entry.nativeName} (${entry.name})`;
}
