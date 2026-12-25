"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { en, vi, type MessageKey } from "./messages";
import type { Lang } from "@/lib/status";

type Ctx = { lang: Lang; setLang: (l: Lang) => void; t: (key: MessageKey) => string };

const LanguageContext = createContext<Ctx | null>(null);
const STORAGE_KEY = "pf.lang";

// Interim approach for the UI phase: the language is a browser-side preference. The page always
// renders Vietnamese first so server and browser output match, then switches after loading.
// Locale-based URLs (/vi, /en) can replace this when the routing is finalised.
export function LanguageProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>("vi");

  useEffect(() => {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reading a browser-only preference after hydration
    if (saved === "en" || saved === "vi") setLangState(saved);
  }, []);

  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);

  useEffect(() => {
    // A marker the end-to-end tests wait for: effects only run after the page has hydrated.
    document.documentElement.dataset.hydrated = "true";
  }, []);

  const setLang = useCallback((l: Lang) => {
    setLangState(l);
    window.localStorage.setItem(STORAGE_KEY, l);
  }, []);

  const value = useMemo<Ctx>(
    () => ({ lang, setLang, t: (key) => (lang === "en" ? en[key] : vi[key]) }),
    [lang, setLang],
  );

  return <LanguageContext.Provider value={value}>{children}</LanguageContext.Provider>;
}

export function useLang(): Ctx {
  const ctx = useContext(LanguageContext);
  if (!ctx) throw new Error("useLang must be used inside LanguageProvider");
  return ctx;
}
