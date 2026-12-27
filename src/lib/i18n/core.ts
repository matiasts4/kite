import { kitePrefKey, readKitePref, resetAgentActivityIndicatorCacheForTest, writeKitePref } from '../kitePrefs';

function isTauriRuntime(): boolean {
  if (typeof window === 'undefined') return false;
  const win = window as unknown as Record<string, unknown>;
  return Boolean(win.__TAURI_INTERNALS__ || win.__TAURI__);
}

export const SUPPORTED_LOCALES = ['es', 'en'] as const;
export type AppLocale = (typeof SUPPORTED_LOCALES)[number];

export const LOCALE_CHANGED_EVENT = 'kite:locale-changed';

export type MessageParams = Record<string, string | number | boolean | null | undefined>;

export type MessageDictionary<T extends Record<string, string> = Record<string, string>> = {
  readonly en: T;
  readonly es: { readonly [K in keyof T]: string };
};

let fallbackMemoryLocale: AppLocale | null = null;
let storageAvailable = true;
const listeners = new Set<() => void>();

export function isAppLocale(value: unknown): value is AppLocale {
  return value === 'es' || value === 'en';
}

export function detectSystemLocale(): AppLocale {
  if (typeof navigator !== 'undefined' && typeof navigator.language === 'string') {
    return /^es\b/i.test(navigator.language) ? 'es' : 'en';
  }
  return 'en';
}

function getSafeLocalStorage(): Storage | null {
  try {
    if (typeof globalThis !== 'undefined' && globalThis.localStorage) {
      storageAvailable = true;
      return globalThis.localStorage;
    }
  } catch {
    storageAvailable = false;
  }
  return null;
}

function readDirectLocaleStorage(): string | null {
  const storage = getSafeLocalStorage();
  if (!storage) return null;
  try {
    const val = storage.getItem(kitePrefKey('locale'));
    storageAvailable = true;
    return val;
  } catch {
    storageAvailable = false;
    return null;
  }
}

export function readStoredOrSystemLocale(): AppLocale {
  const saved = readKitePref('locale');
  if (isAppLocale(saved)) {
    return saved;
  }
  return detectSystemLocale();
}

export function getAppLocale(): AppLocale {
  const saved = readKitePref('locale');
  if (isAppLocale(saved)) {
    fallbackMemoryLocale = saved;
    return saved;
  }
  if (!storageAvailable && fallbackMemoryLocale !== null) {
    return fallbackMemoryLocale;
  }
  return detectSystemLocale();
}

function applyDocumentLang(locale: AppLocale): void {
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.setAttribute('lang', locale);
  }
}

function notifyLocaleListeners(locale: AppLocale): void {
  for (const listener of Array.from(listeners)) {
    listener();
  }
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent(LOCALE_CHANGED_EVENT, { detail: { locale } }));
  }
}

function mirrorLocaleToRemote(locale: AppLocale): void {
  if (!isTauriRuntime()) return;
  void import('../ipc/remote')
    .then(({ setRemoteAppLocale }) => setRemoteAppLocale(locale))
    .catch((err) => {
      console.warn('[i18n] Failed to mirror app locale to remote gateway:', err);
    });
}

function applyLocaleState(locale: AppLocale, mirror: boolean): void {
  if (!isAppLocale(locale)) return;
  fallbackMemoryLocale = locale;
  writeKitePref('locale', locale);
  applyDocumentLang(locale);
  notifyLocaleListeners(locale);
  if (mirror) {
    mirrorLocaleToRemote(locale);
  }
}

export function setAppLocale(locale: AppLocale): void {
  applyLocaleState(locale, true);
}

/**
 * Applies a locale change pushed from a remote mobile client without echoing back to Rust.
 */
export function applyAppLocaleFromRemote(locale: AppLocale): void {
  applyLocaleState(locale, false);
}

export function preseedLocaleOnBoot(): AppLocale {
  const initial = readStoredOrSystemLocale();
  fallbackMemoryLocale = initial;
  applyDocumentLang(initial);
  mirrorLocaleToRemote(initial);
  return initial;
}

export function resetAppLocaleForTests(explicitLocale?: AppLocale): void {
  resetAgentActivityIndicatorCacheForTest();
  if (isAppLocale(explicitLocale)) {
    setAppLocale(explicitLocale);
    return;
  }
  fallbackMemoryLocale = null;
  const storage = getSafeLocalStorage();
  if (storage) {
    try {
      storage.removeItem(kitePrefKey('locale'));
      storageAvailable = true;
    } catch {
      storageAvailable = false;
    }
  }
  const resolved = detectSystemLocale();
  applyDocumentLang(resolved);
  notifyLocaleListeners(resolved);
}

export function subscribeLocale(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function defineMessages<const T extends Record<string, string>>(dict: {
  readonly en: T;
  readonly es: { readonly [K in keyof T]: string };
}): {
  readonly en: T;
  readonly es: { readonly [K in keyof T]: string };
} {
  return dict;
}

const PLACEHOLDER_RE = /\{([a-zA-Z0-9_.-]+)\}/g;

export function interpolate(template: string, params?: MessageParams): string {
  if (!params) return template;
  return template.replace(PLACEHOLDER_RE, (match, token: string) => {
    if (!Object.prototype.hasOwnProperty.call(params, token)) {
      return match;
    }
    const value = params[token];
    if (value === undefined || value === null) {
      return match;
    }
    return String(value);
  });
}

export function translate<T extends Record<string, string>>(
  dict: MessageDictionary<T>,
  key: keyof T,
  params?: MessageParams,
  locale: AppLocale = getAppLocale()
): string {
  const table = locale === 'es' ? dict.es : dict.en;
  const fallbackTable = dict.en;
  const raw = table[key] ?? fallbackTable[key] ?? String(key);
  return interpolate(raw, params);
}

export function pickLocale<T>(
  variants: { readonly en: T; readonly es: T },
  locale: AppLocale = getAppLocale()
): T {
  return locale === 'es' ? variants.es : variants.en;
}
