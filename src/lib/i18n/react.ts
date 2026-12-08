import { useCallback, useSyncExternalStore } from 'react';
import {
  getAppLocale,
  setAppLocale,
  subscribeLocale,
  translate,
  type AppLocale,
  type MessageDictionary,
  type MessageParams,
} from './core';

export function useLocale(): readonly [AppLocale, (next: AppLocale) => void] {
  const locale = useSyncExternalStore(subscribeLocale, getAppLocale, getAppLocale);
  const updateLocale = useCallback((next: AppLocale) => {
    setAppLocale(next);
  }, []);
  return [locale, updateLocale] as const;
}

export function useMessages<T extends Record<string, string>>(dict: MessageDictionary<T>): {
  locale: AppLocale;
  setLocale: (next: AppLocale) => void;
  t: (key: keyof T, params?: MessageParams) => string;
} {
  const [locale, setLocale] = useLocale();
  const t = useCallback(
    (key: keyof T, params?: MessageParams) => translate(dict, key, params, locale),
    [dict, locale]
  );
  return { locale, setLocale, t };
}
