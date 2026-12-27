/**
 * Shared window/surface visibility helpers used to gate background polling
 * timers and focus listeners while the window or view is hidden/minimized.
 */

export function isWindowVisiblyActive(): boolean {
  if (typeof document === 'undefined') return true;
  if (document.visibilityState === 'hidden') return false;
  if (document.documentElement?.getAttribute('data-window-state') === 'minimized') {
    return false;
  }
  return true;
}

export function isElementVisiblyMounted(el: HTMLElement | null): boolean {
  if (!el) return false;
  if (el.closest('.mode-layer--hidden')) return false;
  if (el.closest('.mode-layer:not(.mode-layer--visible)')) return false;
  if (el.closest('[aria-hidden="true"]')) return false;
  if (el.closest('[data-retained-active="false"]')) return false;
  if (el.closest('[hidden]')) return false;
  return true;
}

export function subscribeWindowResume(onResume: () => void): () => void {
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    return () => {};
  }
  let wasHidden = !isWindowVisiblyActive();
  const check = () => {
    const active = isWindowVisiblyActive();
    if (active && wasHidden) {
      onResume();
    }
    wasHidden = !active;
  };
  document.addEventListener('visibilitychange', check);
  window.addEventListener('focus', check);
  let attrObserver: MutationObserver | null = null;
  if (typeof MutationObserver !== 'undefined' && document.documentElement) {
    attrObserver = new MutationObserver(check);
    attrObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-window-state'],
    });
  }
  return () => {
    document.removeEventListener('visibilitychange', check);
    window.removeEventListener('focus', check);
    attrObserver?.disconnect();
  };
}
