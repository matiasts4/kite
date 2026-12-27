import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  applyAppLocaleFromRemote,
  LOCALE_CHANGED_EVENT,
  commonGlossary,
  defineMessages,
  detectSystemLocale,
  getAppLocale,
  interpolate,
  pickLocale,
  preseedLocaleOnBoot,
  resetAppLocaleForTests,
  setAppLocale,
  translate,
  useLocale,
  useMessages,
} from './index';

const messageModules = import.meta.glob('./messages/*.ts', { eager: true }) as Record<
  string,
  Record<string, unknown>
>;

function extractPlaceholders(text: string): string[] {
  const matches = Array.from(text.matchAll(/\{([a-zA-Z0-9_.-]+)\}/g)).map((m) => m[1]);
  return Array.from(new Set(matches)).sort();
}

function isMessageDictCandidate(
  value: unknown
): value is { en: Record<string, string>; es: Record<string, string> } {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  return (
    !!candidate.en &&
    typeof candidate.en === 'object' &&
    !Array.isArray(candidate.en) &&
    !!candidate.es &&
    typeof candidate.es === 'object' &&
    !Array.isArray(candidate.es)
  );
}

const sampleDict = defineMessages({
  en: {
    greeting: 'Hello {name}',
    count: '{count} items',
  },
  es: {
    greeting: 'Hola {name}',
    count: '{count} elementos',
  },
});

const ReactiveSample: React.FC = () => {
  const [locale, setLocale] = useLocale();
  const { t } = useMessages(sampleDict);
  return React.createElement(
    'div',
    null,
    React.createElement('span', { 'data-testid': 'active-locale' }, locale),
    React.createElement('span', { 'data-testid': 'greeting' }, t('greeting', { name: 'Kite' })),
    React.createElement('span', { 'data-testid': 'count' }, t('count', { count: 0 })),
    React.createElement(
      'button',
      { onClick: () => setLocale(locale === 'en' ? 'es' : 'en'), type: 'button' },
      'Toggle'
    )
  );
};

describe('i18n core engine and message parity', () => {
  beforeEach(() => {
    localStorage.clear();
    resetAppLocaleForTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetAppLocaleForTests();
  });

  it('detects system locale from navigator.language cleanly', () => {
    const langSpy = vi.spyOn(window.navigator, 'language', 'get');
    langSpy.mockReturnValue('es-AR');
    expect(detectSystemLocale()).toBe('es');

    langSpy.mockReturnValue('en-US');
    expect(detectSystemLocale()).toBe('en');

    langSpy.mockReturnValue('fr-FR');
    expect(detectSystemLocale()).toBe('en');
  });

  it('persists locale in localStorage, updates html lang, and dispatches change event', () => {
    const listener = vi.fn();
    window.addEventListener(LOCALE_CHANGED_EVENT, listener);
    try {
      setAppLocale('es');
      expect(getAppLocale()).toBe('es');
      expect(localStorage.getItem('kite.locale')).toBe('es');
      expect(document.documentElement.getAttribute('lang')).toBe('es');
      expect(listener).toHaveBeenCalledTimes(1);

      const bootLocale = preseedLocaleOnBoot();
      expect(bootLocale).toBe('es');
      expect(document.documentElement.getAttribute('lang')).toBe('es');
    } finally {
      window.removeEventListener(LOCALE_CHANGED_EVENT, listener);
    }
  });

  it('supports interpolate, translate, and pickLocale including numeric zero', () => {
    expect(interpolate('Total: {n}', { n: 0 })).toBe('Total: 0');
    expect(translate(sampleDict, 'greeting', { name: 'Ada' }, 'es')).toBe('Hola Ada');
    expect(translate(sampleDict, 'greeting', { name: 'Ada' }, 'en')).toBe('Hello Ada');
    expect(pickLocale({ en: 'English', es: 'Español' }, 'es')).toBe('Español');
  });

  it('re-renders useLocale and useMessages consumers live without a React context provider', async () => {
    const user = userEvent.setup();
    render(React.createElement(ReactiveSample));

    expect(screen.getByTestId('active-locale')).toHaveTextContent('en');
    expect(screen.getByTestId('greeting')).toHaveTextContent('Hello Kite');
    expect(screen.getByTestId('count')).toHaveTextContent('0 items');

    await user.click(screen.getByRole('button', { name: 'Toggle' }));
    expect(screen.getByTestId('active-locale')).toHaveTextContent('es');
    expect(screen.getByTestId('greeting')).toHaveTextContent('Hola Kite');
    expect(screen.getByTestId('count')).toHaveTextContent('0 elementos');

    act(() => {
      setAppLocale('en');
    });
    expect(screen.getByTestId('active-locale')).toHaveTextContent('en');
  });

  it('enforces 100% key, non-empty string, and placeholder parity across glossary and all namespace dictionaries', () => {
    const dictionaries: Array<{ name: string; dict: { en: Record<string, string>; es: Record<string, string> } }> = [
      { name: 'commonGlossary', dict: commonGlossary },
    ];

    for (const [filePath, exportsObj] of Object.entries(messageModules)) {
      for (const [exportName, exportVal] of Object.entries(exportsObj)) {
        if (isMessageDictCandidate(exportVal)) {
          dictionaries.push({ name: `${filePath}#${exportName}`, dict: exportVal });
        }
      }
    }

    expect(dictionaries.length).toBeGreaterThanOrEqual(1);

    for (const { name, dict } of dictionaries) {
      const enKeys = Object.keys(dict.en).sort();
      const esKeys = Object.keys(dict.es).sort();
      expect(esKeys, `${name} es keys mismatch`).toEqual(enKeys);

      for (const key of enKeys) {
        const enVal = dict.en[key];
        const esVal = dict.es[key];
        expect(typeof enVal, `${name}.${key} en type`).toBe('string');
        expect(typeof esVal, `${name}.${key} es type`).toBe('string');
        expect(enVal.trim().length, `${name}.${key} en non-empty`).toBeGreaterThan(0);
        expect(esVal.trim().length, `${name}.${key} es non-empty`).toBeGreaterThan(0);
        expect(
          extractPlaceholders(esVal),
          `${name}.${key} placeholder mismatch (en="${enVal}" vs es="${esVal}")`
        ).toEqual(extractPlaceholders(enVal));
      }
    }
  });

  it('applyAppLocaleFromRemote updates locale state without throwing outside Tauri', () => {
    setAppLocale('en');
    expect(getAppLocale()).toBe('en');
    applyAppLocaleFromRemote('es');
    expect(getAppLocale()).toBe('es');
    expect(document.documentElement.getAttribute('lang')).toBe('es');
  });

  it('mirrors locale lazily to ipc/remote only when running inside Tauri', async () => {
    const remoteMod = await import('../ipc/remote');
    const spy = vi.spyOn(remoteMod, 'setRemoteAppLocale').mockResolvedValue('en');
    const win = window as unknown as Record<string, unknown>;
    const prevTauri = win.__TAURI_INTERNALS__;
    try {
      delete win.__TAURI_INTERNALS__;
      setAppLocale('es');
      await Promise.resolve();
      expect(spy).not.toHaveBeenCalled();

      win.__TAURI_INTERNALS__ = {};
      setAppLocale('en');
      await vi.waitFor(() => {
        expect(spy).toHaveBeenCalledWith('en');
      });
    } finally {
      if (prevTauri === undefined) {
        delete win.__TAURI_INTERNALS__;
      } else {
        win.__TAURI_INTERNALS__ = prevTauri;
      }
      spy.mockRestore();
    }
  });
});
