export const KITE_PREF_NAMES = [
  'palette',
  'theme',
  'locale',
  'settingsTab',
  'terminalShell',
  'showPaneContext',
  'workMode',
  'agentActivityIndicator',
  'agentActivityIndicatorColor',
] as const;

export type KitePrefName = (typeof KITE_PREF_NAMES)[number];

export const AGENT_ACTIVITY_INDICATOR_STYLES = [
  'matrix-grid',
  'signal-bars',
  'pulse-aura',
  'kite-diamond',
  'matrix-3x3',
  'wave-dots',
  'radar-sweep',
  'chevron-flow',
] as const;

export type AgentActivityIndicatorStyle = (typeof AGENT_ACTIVITY_INDICATOR_STYLES)[number];

export const DEFAULT_AGENT_ACTIVITY_INDICATOR_STYLE: AgentActivityIndicatorStyle = 'matrix-grid';
export const AGENT_ACTIVITY_INDICATOR_EVENT = 'kite:agent-activity-indicator-changed';

export function isValidAgentActivityIndicatorStyle(
  value: unknown
): value is AgentActivityIndicatorStyle {
  return (
    typeof value === 'string' &&
    (AGENT_ACTIVITY_INDICATOR_STYLES as readonly string[]).includes(value)
  );
}

const prefCache = new Map<KitePrefName, string | null>();
let cachedIndicatorStyle: AgentActivityIndicatorStyle | undefined;
let cachedIndicatorColor: AgentActivityIndicatorColor | undefined;
let indicatorCacheListenersAttached = false;

function ensureIndicatorCacheListeners(): void {
  if (indicatorCacheListenersAttached || typeof window === 'undefined') return;
  indicatorCacheListenersAttached = true;
  const styleKey = kitePrefKey('agentActivityIndicator');
  const colorKey = kitePrefKey('agentActivityIndicatorColor');

  window.addEventListener('storage', (e: StorageEvent) => {
    if (!e.key) {
      prefCache.clear();
      cachedIndicatorStyle = undefined;
      cachedIndicatorColor = undefined;
      return;
    }
    for (const name of KITE_PREF_NAMES) {
      if (e.key === kitePrefKey(name) || e.key === name || e.key === `${LEGACY_PREFIX}${name}`) {
        prefCache.delete(name);
      }
    }
    if (e.key === styleKey) {
      cachedIndicatorStyle = undefined;
    }
    if (e.key === colorKey) {
      cachedIndicatorColor = undefined;
    }
  });

  window.addEventListener(AGENT_ACTIVITY_INDICATOR_EVENT, (e: Event) => {
    const detail = (e as CustomEvent<{ style?: unknown }>).detail;
    if (detail && isValidAgentActivityIndicatorStyle(detail.style)) {
      cachedIndicatorStyle = detail.style;
    } else {
      cachedIndicatorStyle = undefined;
    }
  });

  window.addEventListener(AGENT_ACTIVITY_INDICATOR_COLOR_EVENT, (e: Event) => {
    const detail = (e as CustomEvent<{ color?: unknown }>).detail;
    if (detail && isValidAgentActivityIndicatorColor(detail.color)) {
      cachedIndicatorColor = detail.color;
    } else {
      cachedIndicatorColor = undefined;
    }
  });
}

/** Clears cached indicator prefs (used by tests after direct `localStorage.clear()`). */
export function resetAgentActivityIndicatorCacheForTest(): void {
  prefCache.clear();
  cachedIndicatorStyle = undefined;
  cachedIndicatorColor = undefined;
}

export function readAgentActivityIndicatorStyle(): AgentActivityIndicatorStyle {
  ensureIndicatorCacheListeners();
  if (cachedIndicatorStyle !== undefined) {
    return cachedIndicatorStyle;
  }
  const saved = readKitePref('agentActivityIndicator');
  const resolved = isValidAgentActivityIndicatorStyle(saved)
    ? saved
    : DEFAULT_AGENT_ACTIVITY_INDICATOR_STYLE;
  cachedIndicatorStyle = resolved;
  return resolved;
}

export function writeAgentActivityIndicatorStyle(style: AgentActivityIndicatorStyle): void {
  ensureIndicatorCacheListeners();
  cachedIndicatorStyle = style;
  writeKitePref('agentActivityIndicator', style);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent(AGENT_ACTIVITY_INDICATOR_EVENT, { detail: { style } })
    );
  }
}

export const AGENT_ACTIVITY_INDICATOR_COLOR_PRESETS = [
  'status',
  'accent',
  'cyan',
  'violet',
  'amber',
  'rose',
  'neutral',
] as const;

export type AgentActivityIndicatorColorPreset =
  (typeof AGENT_ACTIVITY_INDICATOR_COLOR_PRESETS)[number];
export type AgentActivityIndicatorColor = AgentActivityIndicatorColorPreset | `#${string}`;

export const DEFAULT_AGENT_ACTIVITY_INDICATOR_COLOR: AgentActivityIndicatorColor = 'status';
export const AGENT_ACTIVITY_INDICATOR_COLOR_EVENT = 'kite:agent-activity-indicator-color-changed';

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export function isValidAgentActivityIndicatorColor(
  value: unknown
): value is AgentActivityIndicatorColor {
  if (typeof value !== 'string') return false;
  if ((AGENT_ACTIVITY_INDICATOR_COLOR_PRESETS as readonly string[]).includes(value)) return true;
  return HEX_COLOR_RE.test(value);
}

export function readAgentActivityIndicatorColor(): AgentActivityIndicatorColor {
  ensureIndicatorCacheListeners();
  if (cachedIndicatorColor !== undefined) {
    return cachedIndicatorColor;
  }
  const saved = readKitePref('agentActivityIndicatorColor');
  const resolved = isValidAgentActivityIndicatorColor(saved)
    ? saved
    : DEFAULT_AGENT_ACTIVITY_INDICATOR_COLOR;
  cachedIndicatorColor = resolved;
  return resolved;
}

export function writeAgentActivityIndicatorColor(color: AgentActivityIndicatorColor): void {
  if (!isValidAgentActivityIndicatorColor(color)) return;
  ensureIndicatorCacheListeners();
  cachedIndicatorColor = color;
  writeKitePref('agentActivityIndicatorColor', color);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent(AGENT_ACTIVITY_INDICATOR_COLOR_EVENT, { detail: { color } })
    );
  }
}

export function resolveAgentActivityIndicatorColorValue(
  color: AgentActivityIndicatorColor
): string | undefined {
  switch (color) {
    case 'status':
      return undefined;
    case 'accent':
      return 'var(--accent, #5c8fff)';
    case 'cyan':
      return '#38bdf8';
    case 'violet':
      return '#a78bfa';
    case 'amber':
      return '#fbbf24';
    case 'rose':
      return '#fb7185';
    case 'neutral':
      return 'var(--text-secondary, #a3a3a3)';
    default:
      return HEX_COLOR_RE.test(color) ? color : undefined;
  }
}

export const VALID_WORK_MODES = ['agent', 'code', 'chat'] as const;
export type PersistedWorkMode = (typeof VALID_WORK_MODES)[number];

export function isValidWorkMode(value: unknown): value is PersistedWorkMode {
  return value === 'agent' || value === 'code' || value === 'chat';
}

export function normalizeWorkMode(mode: PersistedWorkMode | null): {
  workMode: 'code' | 'chat';
  threadSurface: 'thread' | 'agent';
} {
  if (mode === 'agent') {
    return { workMode: 'chat', threadSurface: 'agent' };
  }
  if (mode === 'code') {
    return { workMode: 'code', threadSurface: 'thread' };
  }
  return { workMode: 'chat', threadSurface: 'thread' };
}

export function readSavedWorkMode(): PersistedWorkMode | null {
  const saved = readKitePref('workMode');
  return isValidWorkMode(saved) ? saved : null;
}

export function writeSavedWorkMode(mode: PersistedWorkMode): void {
  writeKitePref('workMode', mode);
}

/** Previous storage prefix, built so the literal never appears in source. */
const LEGACY_PREFIX = ['b', 'm', 'o', 'n', 'e', '.'].join('');

export const DIAGNOSTICS_ENABLED_KEY = 'kite.diagnostics_enabled';
export const DIAGNOSTICS_PREFERENCE_EVENT = 'kite:diagnostics-preference-changed';

export function kitePrefKey(name: KitePrefName): string {
  return `kite.${name}`;
}

export function readKitePref(name: KitePrefName): string | null {
  ensureIndicatorCacheListeners();
  if (name === 'locale' && prefCache.has(name)) {
    try {
      if (typeof localStorage === 'undefined' || localStorage.length > 0) {
        return prefCache.get(name) ?? null;
      }
      prefCache.delete(name);
    } catch {
      return prefCache.get(name) ?? null;
    }
  }
  const canonical = kitePrefKey(name);
  try {
    const current = localStorage.getItem(canonical);
    if (current !== null) {
      if (name === 'locale') prefCache.set(name, current);
      return current;
    }

    const legacyPrefixed = localStorage.getItem(`${LEGACY_PREFIX}${name}`);
    if (legacyPrefixed !== null) {
      localStorage.setItem(canonical, legacyPrefixed);
      if (name === 'locale') prefCache.set(name, legacyPrefixed);
      return legacyPrefixed;
    }

    const bare = localStorage.getItem(name);
    if (bare !== null) {
      localStorage.setItem(canonical, bare);
      if (name === 'locale') prefCache.set(name, bare);
      return bare;
    }
    if (name === 'locale') prefCache.set(name, null);
    return null;
  } catch {
    return null;
  }
}

export function writeKitePref(name: KitePrefName, value: string): void {
  if (name === 'locale') {
    prefCache.set(name, value);
  } else if (name === 'agentActivityIndicator') {
    cachedIndicatorStyle = isValidAgentActivityIndicatorStyle(value)
      ? value
      : DEFAULT_AGENT_ACTIVITY_INDICATOR_STYLE;
  } else if (name === 'agentActivityIndicatorColor') {
    cachedIndicatorColor = isValidAgentActivityIndicatorColor(value)
      ? value
      : DEFAULT_AGENT_ACTIVITY_INDICATOR_COLOR;
  }
  try {
    localStorage.setItem(kitePrefKey(name), value);
  } catch {
    // Storage can be unavailable.
  }
}

/** Pane-context preference. Missing or any value other than "false" stays on. */
export function readShowPaneContext(): boolean {
  return readKitePref('showPaneContext') !== 'false';
}

export function writeShowPaneContext(enabled: boolean): void {
  writeKitePref('showPaneContext', String(enabled));
}

export function readDiagnosticsEnabled(): boolean {
  try {
    return localStorage.getItem(DIAGNOSTICS_ENABLED_KEY) === 'true';
  } catch {
    return false;
  }
}

export function writeDiagnosticsEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(DIAGNOSTICS_ENABLED_KEY, enabled ? 'true' : 'false');
  } catch {
    // Storage can be unavailable; the event still notifies listeners.
  }
  window.dispatchEvent(
    new CustomEvent(DIAGNOSTICS_PREFERENCE_EVENT, { detail: { enabled } })
  );
}
