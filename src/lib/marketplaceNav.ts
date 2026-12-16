/**
 * Lightweight navigation event bus for Kite's full-stage Layouts & Mods Marketplace.
 * Any surface (Sidebar, DockNewTabMenu, SidebarModStrip, Settings, Command Palette)
 * can open the Marketplace focused on a specific pillar, sub-tab, or item without
 * prop-drilling through App.
 */
export const OPEN_MARKETPLACE_EVENT = 'kite:open-marketplace';
export const CLOSE_MARKETPLACE_EVENT = 'kite:close-marketplace';

export type MarketplacePillar = 'plugins' | 'mods' | 'layouts' | 'characters' | 'wallpapers';
export type MarketplaceSubTab = 'gallery' | 'installed';

export interface OpenMarketplaceDetail {
  pillar?: MarketplacePillar;
  subTab?: MarketplaceSubTab;
  itemId?: string;
  query?: string;
}

const MARKETPLACE_HINT_KEY = 'kite.marketplaceNavHint.v1';

export function openMarketplace(detail: OpenMarketplaceDetail = {}): void {
  try {
    sessionStorage.setItem(MARKETPLACE_HINT_KEY, JSON.stringify(detail));
  } catch {
    // sessionStorage unavailable; event detail still delivers navigation hints.
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent<OpenMarketplaceDetail>(OPEN_MARKETPLACE_EVENT, { detail }));
  }
}

export function closeMarketplace(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(CLOSE_MARKETPLACE_EVENT));
  }
}

export function consumeMarketplaceHint(): OpenMarketplaceDetail | null {
  try {
    const raw = sessionStorage.getItem(MARKETPLACE_HINT_KEY);
    if (!raw) return null;
    sessionStorage.removeItem(MARKETPLACE_HINT_KEY);
    const parsed = JSON.parse(raw) as OpenMarketplaceDetail;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}
