"use client";

import { Moon, Sun } from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { applyAppearance, validAccent, type Theme } from "@/lib/appearance";
import { interfaceLanguages, interfaceText, type InterfaceLabel, type InterfaceLanguage } from "@/lib/interface-language";

type InterfaceSettings = { theme: Theme; accent: string | null; lowData: boolean; language: InterfaceLanguage };
type ThemeContextValue = InterfaceSettings & {
  toggleTheme: () => void;
  setTheme: (theme: Theme) => void;
  setAccent: (accent: string | null) => void;
  setLowData: (lowData: boolean) => void;
  setLanguage: (language: InterfaceLanguage) => void;
  t: (label: InterfaceLabel, values?: Record<string, string | number>) => string;
};

const ThemeContext = createContext<ThemeContextValue | null>(null);
const preferenceKey = "chatty_interface";
const defaults: InterfaceSettings = { theme: "dark", accent: null, lowData: false, language: "en" };

function loadSettings(): InterfaceSettings {
  try {
    const state = JSON.parse(localStorage.getItem(preferenceKey) || "{}");
    const theme = state?.theme ?? localStorage.getItem("chatty_theme");
    const language = state?.language;
    return {
      theme: theme === "light" || theme === "amoled" ? theme : "dark",
      language: language === "si" || language === "ta" ? language : "en",
      accent: validAccent(state?.accent) ? state.accent : null,
      lowData: state?.lowData === true
    };
  } catch { return defaults; }
}

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [preferences, setPreferences] = useState(defaults);
  const [loaded, setLoaded] = useState(false);
  const { theme, accent, lowData, language } = preferences;

  useEffect(() => {
    setPreferences(loadSettings());
    setLoaded(true);
    function sync(event: StorageEvent) {
      if (event.key === preferenceKey) setPreferences(loadSettings());
    }
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, []);

  useEffect(() => {
    if (!loaded) return;
    applyAppearance(theme, accent, lowData);
    document.documentElement.lang = language;
    try { localStorage.setItem(preferenceKey, JSON.stringify(preferences)); } catch {}
  }, [preferences, loaded, theme, accent, lowData, language]);

  const setTheme = useCallback((theme: Theme) => setPreferences((state) => ({ ...state, theme })), []);
  const setAccent = useCallback((accent: string | null) => {
    if (accent === null || validAccent(accent)) setPreferences((state) => ({ ...state, accent }));
  }, []);
  const setLowData = useCallback((lowData: boolean) => setPreferences((state) => ({ ...state, lowData })), []);
  const setLanguage = useCallback((language: InterfaceLanguage) => setPreferences((state) => ({ ...state, language })), []);
  const toggleTheme = useCallback(() => setTheme(theme === "light" ? "dark" : "light"), [theme, setTheme]);
  const t = useCallback((label: InterfaceLabel, values?: Record<string, string | number>) => interfaceText(language, label, values), [language]);
  const value = useMemo(() => ({ ...preferences, toggleTheme, setTheme, setAccent, setLowData, setLanguage, t }),
    [preferences, toggleTheme, setTheme, setAccent, setLowData, setLanguage, t]);

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme() {
  const value = useContext(ThemeContext);
  if (!value) throw new Error("useTheme must be used inside ThemeProvider");
  return value;
}

export function ThemeToggle() {
  const { theme, toggleTheme, t } = useTheme();
  const isDark = theme !== "light";
  return (
    <button
      onClick={toggleTheme}
      type="button"
      className="icon-button"
      aria-label={t(isDark ? "Switch to light theme" : "Switch to dark theme")}
      title={t(isDark ? "Light theme" : "Dark theme")}
    >
      {isDark ? <Sun size={18} /> : <Moon size={18} />}
    </button>
  );
}

export function InterfaceLanguageSelect({ showLabel = true }: { showLabel?: boolean }) {
  const { language, setLanguage, t } = useTheme();
  return <label className="field-label language-select">
    <span className={showLabel ? undefined : "sr-only"}>{t("Language")}</span>
    <select className="form-input" value={language} onChange={(event) => setLanguage(event.target.value as InterfaceLanguage)}>
      {Object.entries(interfaceLanguages).map(([id, label]) => <option key={id} value={id} lang={id}>{label}</option>)}
    </select>
  </label>;
}
