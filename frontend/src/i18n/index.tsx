import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';

export type Locale = 'zh' | 'en';

export interface LocaleContextValue {
  locale: Locale;
  setLocale: (locale: Locale) => void;
  toggleLocale: () => void;
  t: (zh: string, en: string) => string;
  spotLabel: (rawName: string) => string;
}

const STORAGE_KEY = 'sentinel-locale';
const CJK_REGEX = /[\u4e00-\u9fff]/;

function readInitialLocale(): Locale {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved === 'zh' || saved === 'en') {
      return saved;
    }
  } catch {
    // Ignore storage failures in restricted contexts
  }
  return 'zh';
}

function formatSpotLabel(rawName: string, locale: Locale): string {
  const trimmed = rawName.trim();
  if (!trimmed) {
    return rawName;
  }
  if (!trimmed.includes('/')) {
    return trimmed;
  }
  const parts = trimmed
    .split('/')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (parts.length < 2) {
    return parts[0] ?? trimmed;
  }

  if (locale === 'zh') {
    const zhPart = parts.find((part) => CJK_REGEX.test(part));
    return zhPart ?? parts[parts.length - 1] ?? trimmed;
  }

  const enPart = parts.find((part) => !CJK_REGEX.test(part));
  return enPart ?? parts[0] ?? trimmed;
}

const defaultContextValue: LocaleContextValue = {
  locale: 'zh',
  setLocale: () => {},
  toggleLocale: () => {},
  t: (zh: string) => zh,
  spotLabel: (rawName: string) => formatSpotLabel(rawName, 'zh'),
};

const LocaleContext = createContext<LocaleContextValue>(defaultContextValue);

export function LocaleProvider({
  children,
}: {
  children: React.ReactNode;
}): React.JSX.Element {
  const [locale, setLocaleState] = useState<Locale>(readInitialLocale);

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.lang = locale === 'zh' ? 'zh-CN' : 'en';
    }
    try {
      window.localStorage.setItem(STORAGE_KEY, locale);
    } catch {
      // Ignore storage write errors
    }
  }, [locale]);

  const setLocale = useCallback((next: Locale) => {
    setLocaleState(next);
  }, []);

  const toggleLocale = useCallback(() => {
    setLocaleState((prev) => (prev === 'zh' ? 'en' : 'zh'));
  }, []);

  const t = useCallback(
    (zh: string, en: string) => (locale === 'zh' ? zh : en),
    [locale]
  );

  const spotLabel = useCallback(
    (rawName: string) => formatSpotLabel(rawName, locale),
    [locale]
  );

  const value = useMemo<LocaleContextValue>(
    () => ({
      locale,
      setLocale,
      toggleLocale,
      t,
      spotLabel,
    }),
    [locale, setLocale, toggleLocale, t, spotLabel]
  );

  return <LocaleContext.Provider value={value}>{children}</LocaleContext.Provider>;
}

export function useLocale(): LocaleContextValue {
  return useContext(LocaleContext);
}
