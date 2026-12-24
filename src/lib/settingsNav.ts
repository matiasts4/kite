import { openMarketplace, type MarketplacePillar, type MarketplaceSubTab } from './marketplaceNav';

/**
 * Lightweight settings navigation hub so any component (title-bar badge, quota
 * popover, notifications…) can send the user straight to a Settings tab
 * without prop-drilling through App.
 */
export const OPEN_SETTINGS_EVENT = 'kite:open-settings';
export const SETTINGS_TAB_STORAGE_KEY = 'kite.settingsTab';
export const SETTINGS_PROVIDER_STORAGE_KEY = 'kite.settingsProvider';

export interface OpenSettingsDetail {
  tab: string;
  /** Optional provider id to pre-select inside the tab (e.g. "antigravity"). */
  provider?: string;
}

const VALID_PILLARS: ReadonlySet<string> = new Set([
  'plugins',
  'mods',
  'layouts',
  'characters',
  'wallpapers',
]);

export function resolveGalleryRedirectForSettingsTab(
  tab: string | null | undefined
): { pillar: MarketplacePillar; subTab: MarketplaceSubTab } | null {
  if (!tab) return null;
  if (tab === 'plugins' || tab === 'integrations') {
    return { pillar: 'plugins', subTab: 'installed' };
  }
  if (tab === 'layouts-mods') {
    let pillar: MarketplacePillar = 'layouts';
    let subTab: MarketplaceSubTab = 'gallery';
    try {
      const rawPillar =
        sessionStorage.getItem('kite.gallery.initialPillar') ??
        localStorage.getItem('kite.gallery.initialPillar');
      if (rawPillar && VALID_PILLARS.has(rawPillar)) {
        pillar = rawPillar as MarketplacePillar;
      }
      const rawSubTab =
        sessionStorage.getItem('kite.gallery.initialSubTab') ??
        localStorage.getItem('kite.gallery.initialSubTab');
      if (rawSubTab === 'gallery' || rawSubTab === 'installed') {
        subTab = rawSubTab;
      }
      sessionStorage.removeItem('kite.gallery.initialPillar');
      sessionStorage.removeItem('kite.gallery.initialSubTab');
      localStorage.removeItem('kite.gallery.initialPillar');
      localStorage.removeItem('kite.gallery.initialSubTab');
    } catch {
      // Storage may be unavailable; defaults still route to Gallery cleanly.
    }
    return { pillar, subTab };
  }
  return null;
}

export function openSettingsTab(tab: string, provider?: string): void {
  const galleryRedirect = resolveGalleryRedirectForSettingsTab(tab);
  if (galleryRedirect) {
    openMarketplace(galleryRedirect);
    return;
  }
  try {
    localStorage.setItem(SETTINGS_TAB_STORAGE_KEY, tab);
    if (provider) localStorage.setItem(SETTINGS_PROVIDER_STORAGE_KEY, provider);
    else localStorage.removeItem(SETTINGS_PROVIDER_STORAGE_KEY);
  } catch {
    // localStorage may be unavailable; the event still carries the detail.
  }
  window.dispatchEvent(
    new CustomEvent<OpenSettingsDetail>(OPEN_SETTINGS_EVENT, { detail: { tab, provider } })
  );
}
