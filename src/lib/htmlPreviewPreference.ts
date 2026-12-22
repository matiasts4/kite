export type HtmlOpenTarget = 'preview' | 'browser' | 'code';

export const HTML_OPEN_TARGET_STORAGE_KEY = 'kite.htmlOpenTarget';
export const HTML_OPEN_TARGET_CHANGED_EVENT = 'kite:html-open-target-changed';

export const HTML_FILE_EXT_RE = /\.(?:html?|xhtml)$/i;

export function isHtmlFilePath(path: string | null | undefined): boolean {
  if (!path) return false;
  const clean = path.trim().split(/[?#]/, 1)[0] ?? '';
  return HTML_FILE_EXT_RE.test(clean);
}

export function getHtmlOpenTarget(): HtmlOpenTarget {
  try {
    const val = localStorage.getItem(HTML_OPEN_TARGET_STORAGE_KEY);
    if (val === 'preview' || val === 'browser' || val === 'code') {
      return val;
    }
  } catch {
    // Fallback to preview when storage is unavailable.
  }
  return 'preview';
}

export function setHtmlOpenTarget(target: HtmlOpenTarget): void {
  try {
    localStorage.setItem(HTML_OPEN_TARGET_STORAGE_KEY, target);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent<HtmlOpenTarget>(HTML_OPEN_TARGET_CHANGED_EVENT, { detail: target })
      );
    }
  } catch {
    // Ignore storage write errors in restricted webviews.
  }
}
