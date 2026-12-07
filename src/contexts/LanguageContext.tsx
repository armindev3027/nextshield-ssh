import React, { createContext, useContext, useEffect, useState } from 'react';
import { translations } from '../translations';
import { useApp } from './AppContext';

type Language = 'en' | 'fa';

interface LanguageContextType {
  lang: Language;
  setLang: (lang: Language) => void;
  t: (key: string) => string;
  isRtl: boolean;
}

const LanguageContext = createContext<LanguageContextType | undefined>(undefined);

export function LanguageProvider({ children }: { children: React.ReactNode }) {
  const { settings } = useApp();
  const [lang, setLangState] = useState<Language>(() => {
    try {
      const saved = localStorage.getItem('nexus_lang');
      if (saved === 'en' || saved === 'fa') return saved;
    } catch {
      // ignore
    }
    return settings.defaultLanguage || 'fa';
  });

  const setLang = (next: Language) => {
    setLangState(next);
    try {
      localStorage.setItem('nexus_lang', next);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    document.documentElement.dir = lang === 'fa' ? 'rtl' : 'ltr';
    document.documentElement.lang = lang;
  }, [lang]);

  const t = (key: string) => translations[lang][key] || key;

  return (
    <LanguageContext.Provider value={{ lang, setLang, t, isRtl: lang === 'fa' }}>
      {children}
    </LanguageContext.Provider>
  );
}

export function useLanguage() {
  const ctx = useContext(LanguageContext);
  if (!ctx) throw new Error('useLanguage must be used within LanguageProvider');
  return ctx;
}
