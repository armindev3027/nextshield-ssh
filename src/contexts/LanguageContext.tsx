import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { translations } from '../translations';
import { useApp } from './AppContext';

type Language = 'en' | 'fa';

interface LanguageContextType {
  lang: Language;
  setLang: (lang: Language) => void;
  toggleLanguage: () => void;
  t: (key: string) => string;
  isRtl: boolean;
}

const LanguageContext = createContext<LanguageContextType | undefined>(undefined);

function getSavedLanguage(): Language | null {
  try {
    const saved = localStorage.getItem('nextshield_lang') ?? localStorage.getItem('nexus_lang');
    if (saved === 'en' || saved === 'fa') return saved;
  } catch {
    // ignore
  }
  return null;
}

export function LanguageProvider({ children }: { children: React.ReactNode }) {
  const { settings } = useApp();
  const [hasExplicitPref, setHasExplicitPref] = useState<boolean>(() => getSavedLanguage() !== null);
  const [lang, setLangState] = useState<Language>(() => {
    return getSavedLanguage() ?? settings.defaultLanguage ?? 'fa';
  });

  useEffect(() => {
    if (!hasExplicitPref && (settings.defaultLanguage === 'en' || settings.defaultLanguage === 'fa')) {
      setLangState(settings.defaultLanguage);
    }
  }, [hasExplicitPref, settings.defaultLanguage]);

  const setLang = useCallback((next: Language) => {
    setHasExplicitPref(true);
    setLangState(next);
    try {
      localStorage.setItem('nextshield_lang', next);
    } catch {
      // ignore
    }
  }, []);

  const toggleLanguage = useCallback(() => {
    setLang(lang === 'fa' ? 'en' : 'fa');
  }, [lang, setLang]);

  useEffect(() => {
    document.documentElement.dir = lang === 'fa' ? 'rtl' : 'ltr';
    document.documentElement.lang = lang;
  }, [lang]);

  const t = useCallback((key: string) => translations[lang][key] || key, [lang]);

  const value = useMemo(
    () => ({ lang, setLang, toggleLanguage, t, isRtl: lang === 'fa' }),
    [lang, setLang, toggleLanguage, t]
  );

  return <LanguageContext.Provider value={value}>{children}</LanguageContext.Provider>;
}

export function useLanguage() {
  const ctx = useContext(LanguageContext);
  if (!ctx) throw new Error('useLanguage must be used within LanguageProvider');
  return ctx;
}
