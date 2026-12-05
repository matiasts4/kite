import React from 'react';
import {
  DEFAULT_PANEL_TABS,
  type DockTabItem,
  type McpAppTabSpec,
  type RightDockTabKind,
  type TabResolvedDef,
} from '../../lib/panels/panelRegistry';
import { builtInPanelRegistry } from '../../lib/panels/builtInPanels';

export type {
  RightDockTabKind,
  McpAppTabSpec,
  DockTabItem,
  TabResolvedDef,
};

export const STORAGE_KEY_TABS = 'kite-code.side-panel.tabs.v1';
export const STORAGE_KEY_BROWSER = 'kite-code.app-browser.v1';

export const DEFAULT_TABS: DockTabItem[] = DEFAULT_PANEL_TABS;

export interface StoredTabsPayload {
  schemaVersion: number;
  tabs: DockTabItem[];
  selectedId?: string;
}

export const VALID_TAB_KINDS: ReadonlySet<string> = builtInPanelRegistry.getValidTabKinds();

export function sanitizeDockTabs(
  rawTabs: unknown,
  selectedId?: unknown
): { tabs: DockTabItem[]; activeTabId: string } {
  return builtInPanelRegistry.sanitizeStoredTabs(rawTabs, selectedId);
}

export function loadInitialTabs(): { tabs: DockTabItem[]; activeTabId: string } {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_TABS);
    if (raw) {
      const parsed: StoredTabsPayload = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.tabs) && parsed.tabs.length > 0) {
        return sanitizeDockTabs(parsed.tabs, parsed.selectedId);
      }
    }
  } catch {}
  return { tabs: DEFAULT_TABS, activeTabId: DEFAULT_TABS[0].id };
}

export function persistTabs(tabs: DockTabItem[], selectedId: string) {
  try {
    const payload: StoredTabsPayload = {
      schemaVersion: 5,
      tabs: tabs.map((t) => {
        const base: DockTabItem = {
          id: t.id,
          kind: t.kind,
          url: t.url ?? null,
        };
        if (t.kind === 'sidecar') {
          base.sidecarId = t.sidecarId ?? null;
          base.viewPath = t.viewPath ?? null;
          base.title = t.title ?? null;
        } else if (t.kind === 'mcp-app') {
          base.title = t.title ?? null;
          base.mcpAppSpec = t.mcpAppSpec ?? null;
        } else if (t.kind === 'mod') {
          base.title = t.title ?? null;
          base.modId = t.modId ?? null;
        } else if (t.kind === 'terminal') {
          base.title = t.title ?? null;
          base.terminalSessionId = t.terminalSessionId ?? null;
          base.terminalEngine = t.terminalEngine ?? 'powershell';
        }
        return base;
      }),
      selectedId,
    };
    localStorage.setItem(STORAGE_KEY_TABS, JSON.stringify(payload));
  } catch {}
}

export function computeResponsiveDockWidth(preferredWidth: number, viewportWidth: number): number {
  const safePreferred = Number.isFinite(preferredWidth) ? preferredWidth : 440;
  if (!Number.isFinite(viewportWidth) || viewportWidth <= 0) {
    return Math.round(Math.max(280, Math.min(safePreferred, 720)));
  }
  const minWidth = viewportWidth < 900 ? 260 : 320;
  const maxByRatio = Math.round(viewportWidth * 0.72);
  // Reserve space for Sidebar (~232px) + usable center thread pane (>=320px).
  const maxLeavingCenter = Math.max(minWidth, viewportWidth - 580);
  const maxWidth = Math.max(minWidth, Math.min(maxByRatio, maxLeavingCenter));
  return Math.round(Math.max(minWidth, Math.min(safePreferred, maxWidth)));
}

export function loadInitialWidth(): number {
  const viewportWidth = typeof window !== 'undefined' ? window.innerWidth : 1366;
  try {
    const raw = localStorage.getItem(STORAGE_KEY_BROWSER);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (typeof parsed?.width === 'number' && Number.isFinite(parsed.width)) {
        return computeResponsiveDockWidth(parsed.width, viewportWidth);
      }
    }
  } catch {}
  return computeResponsiveDockWidth(440, viewportWidth);
}

export function persistWidth(width: number) {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_BROWSER);
    const parsed = raw ? JSON.parse(raw) : {};
    localStorage.setItem(STORAGE_KEY_BROWSER, JSON.stringify({ ...parsed, width }));
  } catch {}
}

export const TAB_CONFIGS: Record<string, TabResolvedDef> = builtInPanelRegistry
  .list()
  .reduce<Record<string, TabResolvedDef>>((acc, def) => {
    if (def.category === 'extension') return acc;
    acc[def.id] = builtInPanelRegistry.resolveTabDef({
      id: def.id,
      kind: def.kind,
    });
    return acc;
  }, {});

export function resolveTabDef(tab: DockTabItem): TabResolvedDef {
  return builtInPanelRegistry.resolveTabDef(tab);
}

export function nextSequentialTerminalTitle(existingTabs: readonly DockTabItem[]): string {
  const used = new Set(
    existingTabs
      .filter((t) => t.kind === 'terminal')
      .map((t) => (t.title?.trim() || 'Terminal').toLowerCase())
  );
  if (!used.has('terminal')) return 'Terminal';
  let idx = 2;
  while (used.has(`terminal ${idx}`)) {
    idx += 1;
  }
  return `Terminal ${idx}`;
}

export function createTerminalDockTab(
  existingTabs: readonly DockTabItem[],
  options?: {
    sessionId?: string;
    engine?: string;
    title?: string;
  }
): DockTabItem {
  const sessionId =
    options?.sessionId?.trim() ||
    `dock-term-${
      typeof globalThis.crypto?.randomUUID === 'function'
        ? globalThis.crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    }`;
  const title = options?.title?.trim() || nextSequentialTerminalTitle(existingTabs);
  const engine = options?.engine?.trim() || 'powershell';
  return {
    id: `terminal:${sessionId}`,
    kind: 'terminal',
    url: null,
    title,
    terminalSessionId: sessionId,
    terminalEngine: engine,
  };
}

export function collectTerminalSessionIds(tabs: readonly DockTabItem[]): string[] {
  const out: string[] = [];
  for (const tab of tabs) {
    if (tab.kind === 'terminal' && typeof tab.terminalSessionId === 'string') {
      const trimmed = tab.terminalSessionId.trim();
      if (trimmed) out.push(trimmed);
    }
  }
  return out;
}

export type StandardMenuTabKind = Exclude<
  RightDockTabKind,
  'agents' | 'sidecar' | 'mcp-app' | 'mod'
>;

export const STANDARD_MENU_TABS: Array<{
  kind: StandardMenuTabKind;
  label: string;
  icon: React.ReactElement;
  shortcut?: string;
}> = builtInPanelRegistry.getStandardMenuPanels().map((def) => ({
  kind: def.kind as StandardMenuTabKind,
  label: def.menuLabel ?? def.title,
  icon: builtInPanelRegistry.resolveTabDef({ id: def.id, kind: def.kind }).renderIcon(),
  ...(def.shortcut !== undefined ? { shortcut: def.shortcut } : {}),
}));
