import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { getInitialLanguage, saveLanguage, STRINGS, type Language, type Strings } from "../i18n";

export type Theme = "light" | "dark";

interface AppSettings {
  lang: Language;
  strings: Strings;
  setLang: (lang: Language) => void;
  theme: Theme;
  toggleTheme: () => void;
}

const SettingsContext = createContext<AppSettings | null>(null);

const THEME_KEY = "sh_theme_v1";

function getInitialTheme(): Theme {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === "light" || saved === "dark") return saved;
    if (window.matchMedia?.("(prefers-color-scheme: dark)").matches) return "dark";
  } catch {
    // Ignore.
  }
  return "light";
}

export function SettingsProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Language>(getInitialLanguage);
  const [theme, setTheme] = useState<Theme>(getInitialTheme);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
    document.documentElement.lang = lang;
    try {
      localStorage.setItem(THEME_KEY, theme);
    } catch {
      // Ignore.
    }
  }, [theme, lang]);

  const setLang = useCallback((next: Language) => {
    setLangState(next);
    saveLanguage(next);
  }, []);

  const toggleTheme = useCallback(() => {
    setTheme((prev) => (prev === "dark" ? "light" : "dark"));
  }, []);

  const value = useMemo<AppSettings>(
    () => ({ lang, strings: STRINGS[lang], setLang, theme, toggleTheme }),
    [lang, theme, setLang, toggleTheme],
  );

  return <SettingsContext.Provider value={value}>{children}</SettingsContext.Provider>;
}

export function useSettings(): AppSettings {
  const ctx = useContext(SettingsContext);
  if (!ctx) throw new Error("useSettings must be used inside SettingsProvider");
  return ctx;
}
