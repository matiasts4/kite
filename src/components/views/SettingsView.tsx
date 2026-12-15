import React, { Suspense, lazy, useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import { motion, useReducedMotion } from 'motion/react';
import { springs, tweens } from '../../motion/standard/tokens';
import { translate, useMessages } from '../../lib/i18n';
import {
  settingsCoreMessages,
  type SettingsCoreMessageKey,
} from '../../lib/i18n/messages/settingsCore';
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  SettingsIcon,
  PaletteIcon,
  LayoutTemplateIcon,
  SquareTerminalIcon,
  GlobeIcon,
  BellIcon,
  MessageSquareIcon,
  MicIcon,
  AudioWaveformIcon,
  UsersIcon,
  PuzzleIcon,
  ScrollTextIcon,
  GaugeIcon,
  SmartphoneIcon,
} from './settings/icons';
import { invokeCommand } from '../../lib/ipc';
import { OPEN_SETTINGS_EVENT, type OpenSettingsDetail } from '../../lib/settingsNav';
import { normalizeLegacySettingsTabId } from '../../lib/kiteLegacyIds';
import {
  readDiagnosticsEnabled,
  readKitePref,
  readShowPaneContext,
  writeDiagnosticsEnabled,
  writeKitePref,
} from '../../lib/kitePrefs';
import {
  SettingsTabId,
  SettingsTabConfig,
  TelemetryPrefs,
  UpdateCheckResult,
  DictationAvailability,
  DictationDeviceList,
  DictationInputDevice,
  DictationSettings,
} from './settings/types';
import { listAudioInputDevices } from '../../lib/operator/voice/zedVoice';
import { useFilesAutoSavePreference } from '../../lib/filesAutoSavePreference';
import { useAppUpdater } from '../../hooks/useAppUpdater';
import {
  DEFAULT_THEME_CUSTOMIZATIONS,
  applyThemeCustomizationsToDocument,
  isDarkThemeId,
  isLightThemeId,
  readThemeCustomizations,
  sanitizeThemeCustomizations,
  writeThemeCustomizations,
  type AppearanceMode,
  type KiteThemeCustomizations,
} from '../../lib/themeCustomizations';
import {
  LayoutPreviewHud,
  SETTINGS_PREVIEW_HUD_EVENT,
  type SettingsPreviewHudDetail,
} from './settings/LayoutPreviewHud';
import {
  SettingsNavigationContext,
  type SettingsHeaderMeta,
  type SettingsHistoryEntry,
  type SettingsNavigationContextValue,
} from './settings/settingsNavigation';
import './settings.css';

const tabLoaders = {
  general: () => import('./settings/GeneralTab').then((m) => ({ default: m.GeneralTab })),
  chat: () => import('./settings/ChatSettingsTab').then((m) => ({ default: m.ChatSettingsTab })),
  subagents: () => import('./settings/SubagentsTab').then((m) => ({ default: m.SubagentsTab })),
  appearance: () => import('./settings/AppearanceTab').then((m) => ({ default: m.AppearanceTab })),
  'layouts-mods': () => import('./settings/LayoutsModsTab').then((m) => ({ default: m.LayoutsModsTab })),
  voice: () => import('./settings/VoiceTab').then((m) => ({ default: m.VoiceTab })),
  keybindings: () => import('./settings/KeybindingsTab').then((m) => ({ default: m.KeybindingsTab })),
  changelog: () => import('./settings/ChangelogTab').then((m) => ({ default: m.ChangelogTab })),
  quotas: () => import('./settings/QuotasTab').then((m) => ({ default: m.QuotasTab })),
  zed: () => import('./settings/ArgosTab').then((m) => ({ default: m.ArgosTab })),
  terminal: () => import('./settings/TerminalTab').then((m) => ({ default: m.TerminalTab })),
  browser: () => import('./settings/BrowserTab').then((m) => ({ default: m.BrowserTab })),
  notifications: () => import('./settings/NotificationsTab').then((m) => ({ default: m.NotificationsTab })),
  remote: () => import('./settings/RemoteTab').then((m) => ({ default: m.RemoteTab })),
  plugins: () => import('./PluginsView').then((m) => ({ default: m.PluginsView })),
  routines: () => import('./RoutinesView').then((m) => ({ default: m.RoutinesView })),
} as const;

type TabLoaderKey = keyof typeof tabLoaders;

const GeneralTab = lazy(tabLoaders.general);
const ChatSettingsTab = lazy(tabLoaders.chat);
const SubagentsTab = lazy(tabLoaders.subagents);
const AppearanceTab = lazy(tabLoaders.appearance);
const LayoutsModsTab = lazy(tabLoaders['layouts-mods']);
const VoiceTab = lazy(tabLoaders.voice);
const KeybindingsTab = lazy(tabLoaders.keybindings);
const ChangelogTab = lazy(tabLoaders.changelog);
const QuotasTab = lazy(tabLoaders.quotas);
const ZedTab = lazy(tabLoaders.zed);
const TerminalTab = lazy(tabLoaders.terminal);
const BrowserTab = lazy(tabLoaders.browser);
const NotificationsTab = lazy(tabLoaders.notifications);
const RemoteTab = lazy(tabLoaders.remote);
const PluginsView = lazy(tabLoaders.plugins);
const RoutinesView = lazy(tabLoaders.routines);

const prefetchedTabs = new Set<TabLoaderKey>();

function resolveTabLoaderKey(tabId: SettingsTabId | string): TabLoaderKey | null {
  if (tabId === 'customizations') return 'appearance';
  if (tabId === 'dictation') return 'voice';
  if (tabId === 'integrations') return 'plugins';
  return tabId in tabLoaders ? (tabId as TabLoaderKey) : null;
}

function prefetchTab(tabId: SettingsTabId): void {
  const key = resolveTabLoaderKey(tabId);
  if (!key || prefetchedTabs.has(key)) return;
  prefetchedTabs.add(key);
  void tabLoaders[key]().catch(() => {
    prefetchedTabs.delete(key);
  });
}

const DEFAULT_DICTATION_AVAILABILITY: DictationAvailability = {
  state: 'unavailable',
  canRequestPermission: false,
  canStart: false,
  guidance: translate(settingsCoreMessages, 'voiceNoLocalEngineGuidance'),
  localEngines: [],
};

const DEFAULT_DICTATION_SETTINGS: DictationSettings = {
  schemaVersion: 1,
  mode: 'local',
  localEngine: null,
  language: 'auto',
  deviceId: null,
  cuesEnabled: true,
  shortcut: { kind: 'standard' },
};

interface DictationCacheState {
  loaded: boolean;
  availability: DictationAvailability;
  settings: DictationSettings;
  devices: DictationInputDevice[];
}

let dictationCache: DictationCacheState = {
  loaded: false,
  availability: DEFAULT_DICTATION_AVAILABILITY,
  settings: DEFAULT_DICTATION_SETTINGS,
  devices: [],
};

let dictationLoadInFlight: Promise<DictationCacheState> | null = null;

/** Clears cached dictation state so tests or callers can force fresh Voice IPC discovery. */
export function resetSettingsDictationCache(): void {
  dictationCache = {
    loaded: false,
    availability: DEFAULT_DICTATION_AVAILABILITY,
    settings: DEFAULT_DICTATION_SETTINGS,
    devices: [],
  };
  dictationLoadInFlight = null;
}

async function loadDictationSnapshot(): Promise<DictationCacheState> {
  if (dictationCache.loaded) return dictationCache;
  if (dictationLoadInFlight) return dictationLoadInFlight;

  dictationLoadInFlight = (async () => {
    let nextAvailability = dictationCache.availability;
    let nextSettings = dictationCache.settings;
    let nextDevices = dictationCache.devices;

    const [availRes, settingsRes, devicesRes] = await Promise.allSettled([
      invokeCommand<DictationAvailability>('read_dictation_availability', {
        supportedSchemaVersion: 1,
      }),
      invokeCommand<DictationSettings>('read_dictation_settings', {
        supportedSchemaVersion: 1,
      }),
      invokeCommand<DictationDeviceList>('list_dictation_input_devices', {
        supportedSchemaVersion: 1,
      }),
    ]);

    if (availRes.status === 'fulfilled' && availRes.value) {
      nextAvailability = availRes.value;
    } else if (availRes.status === 'rejected') {
      console.warn('[SettingsView] Error reading dictation availability:', availRes.reason);
    }

    if (settingsRes.status === 'fulfilled' && settingsRes.value) {
      nextSettings = settingsRes.value;
    } else if (settingsRes.status === 'rejected') {
      console.warn('[SettingsView] Error reading dictation settings:', settingsRes.reason);
    }

    if (
      devicesRes.status === 'fulfilled' &&
      devicesRes.value &&
      devicesRes.value.devices &&
      devicesRes.value.devices.length > 0
    ) {
      nextDevices = devicesRes.value.devices;
      if (devicesRes.value.selectedId) {
        nextSettings = { ...nextSettings, deviceId: devicesRes.value.selectedId };
      }
    } else if (devicesRes.status === 'rejected') {
      console.warn('[SettingsView] Error listing dictation devices:', devicesRes.reason);
    } else {
      try {
        const browserDevices = await listAudioInputDevices();
        if (browserDevices.length > 0) {
          nextDevices = browserDevices.map((d) => ({
            id: d.deviceId,
            name: d.label,
            isBluetooth: /bluetooth/i.test(d.label),
          }));
          const savedMic = localStorage.getItem('kite_selected_mic_device_id');
          if (savedMic && savedMic !== 'automatic') {
            nextSettings = { ...nextSettings, deviceId: savedMic };
          }
        }
      } catch (err) {
        console.warn('[SettingsView] Error listing dictation devices:', err);
      }
    }

    dictationCache = {
      loaded: true,
      availability: nextAvailability,
      settings: nextSettings,
      devices: nextDevices,
    };
    return dictationCache;
  })().finally(() => {
    dictationLoadInFlight = null;
  });

  return dictationLoadInFlight;
}

const SettingsTabFallback: React.FC = () => {
  const { t } = useMessages(settingsCoreMessages);
  return (
    <div
      className="settings-tab-fallback"
      role="status"
      aria-busy="true"
      aria-label={t('loadingSectionAria')}
    >
      <div className="settings-tab-fallback__card" aria-hidden="true">
        <span className="settings-tab-fallback__line settings-tab-fallback__line--title" />
        <span className="settings-tab-fallback__line" />
        <span className="settings-tab-fallback__line settings-tab-fallback__line--short" />
      </div>
    </div>
  );
};

interface SettingsTabDef {
  id: SettingsTabId;
  labelKey: SettingsCoreMessageKey;
  blurbKey: SettingsCoreMessageKey;
  icon: SettingsTabConfig['icon'];
  hasDividerBefore?: boolean;
}

const SETTINGS_TAB_DEFS: SettingsTabDef[] = [
  { id: 'general', labelKey: 'tabGeneralLabel', blurbKey: 'tabGeneralBlurb', icon: SettingsIcon },
  {
    id: 'customizations',
    labelKey: 'tabCustomizationsLabel',
    blurbKey: 'tabCustomizationsBlurb',
    icon: PaletteIcon,
  },
  {
    id: 'layouts-mods',
    labelKey: 'tabLayoutsModsLabel',
    blurbKey: 'tabLayoutsModsBlurb',
    icon: LayoutTemplateIcon,
  },
  { id: 'terminal', labelKey: 'tabTerminalLabel', blurbKey: 'tabTerminalBlurb', icon: SquareTerminalIcon },
  { id: 'browser', labelKey: 'tabBrowserLabel', blurbKey: 'tabBrowserBlurb', icon: GlobeIcon },
  { id: 'notifications', labelKey: 'tabNotificationsLabel', blurbKey: 'tabNotificationsBlurb', icon: BellIcon },
  { id: 'chat', labelKey: 'tabChatLabel', blurbKey: 'tabChatBlurb', icon: MessageSquareIcon },
  {
    id: 'subagents',
    labelKey: 'tabSubagentsLabel',
    blurbKey: 'tabSubagentsBlurb',
    icon: UsersIcon,
  },
  { id: 'voice', labelKey: 'tabVoiceLabel', blurbKey: 'tabVoiceBlurb', icon: MicIcon, hasDividerBefore: true },
  { id: 'zed', labelKey: 'tabZedLabel', blurbKey: 'tabZedBlurb', icon: AudioWaveformIcon },
  { id: 'quotas', labelKey: 'tabQuotasLabel', blurbKey: 'tabQuotasBlurb', icon: GaugeIcon },
  { id: 'plugins', labelKey: 'tabPluginsLabel', blurbKey: 'tabPluginsBlurb', icon: PuzzleIcon },
  {
    id: 'remote',
    labelKey: 'tabRemoteLabel',
    blurbKey: 'tabRemoteBlurb',
    icon: SmartphoneIcon,
  },
  { id: 'keybindings', labelKey: 'tabKeybindingsLabel', blurbKey: 'tabKeybindingsBlurb', icon: SquareTerminalIcon },
  { id: 'changelog', labelKey: 'tabChangelogLabel', blurbKey: 'tabChangelogBlurb', icon: ScrollTextIcon, hasDividerBefore: true },
];

export interface SettingsViewProps {
  isOpen?: boolean;
  onClose?: () => void;
  onBack?: () => void;
  onOpenWhatsNew?: () => void;
  accountName?: string;
  accountEmail?: string;
  accountTier?: string;
  accountTierPaid?: boolean;
  creditsLabel?: string | null;
  mode?: 'dark' | 'light';
  appearanceMode?: AppearanceMode;
  palette?: string;
  customizations?: KiteThemeCustomizations;
  onToggleMode?: (newMode: AppearanceMode) => void;
  onSelectTheme?: (paletteId: string, themeMode?: 'dark' | 'light') => void;
  onUpdateCustomizations?: (patch: Partial<KiteThemeCustomizations>) => void;
  onResetThemeOverrides?: () => void;
  onResetAllCustomizations?: () => void;
  embedded?: boolean;
  initialTab?: SettingsTabId | null;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  isOpen,
  onClose,
  onBack,
  mode: propMode,
  appearanceMode: propAppearanceMode,
  palette: propPalette,
  customizations: propCustomizations,
  onToggleMode: propOnToggleMode,
  onSelectTheme: propOnSelectTheme,
  onUpdateCustomizations: propOnUpdateCustomizations,
  onResetThemeOverrides: propOnResetThemeOverrides,
  onResetAllCustomizations: propOnResetAllCustomizations,
  embedded = false,
  initialTab,
}) => {
  const { t } = useMessages(settingsCoreMessages);
  const settingsTabs = useMemo<SettingsTabConfig[]>(
    () =>
      SETTINGS_TAB_DEFS.map((tab) => ({
        id: tab.id,
        label: t(tab.labelKey),
        blurb: t(tab.blurbKey),
        icon: tab.icon,
        hasDividerBefore: tab.hasDividerBefore,
      })),
    [t]
  );

  const [historyState, setHistoryState] = useState<{
    entries: SettingsHistoryEntry[];
    index: number;
  }>(() => {
    const resolvedTab: SettingsTabId = (() => {
      if (initialTab) return initialTab;
      try {
        const savedTabRaw = readKitePref('settingsTab');
        const savedTab = normalizeLegacySettingsTabId(savedTabRaw);
        if (savedTab && SETTINGS_TAB_DEFS.some((t) => t.id === savedTab)) {
          return savedTab as SettingsTabId;
        }
      } catch {
        // Ignore
      }
      return 'general';
    })();
    return {
      entries: [{ tab: resolvedTab, subviewKey: null }],
      index: 0,
    };
  });
  const [headerMeta, setHeaderMeta] = useState<SettingsHeaderMeta | null>(null);
  const [subviewHost, setSubviewHost] = useState<HTMLDivElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);

  const currentEntry = historyState.entries[historyState.index] ?? {
    tab: 'general' as SettingsTabId,
    subviewKey: null,
  };
  const activeTab = currentEntry.tab;
  const activeSubviewKey = currentEntry.subviewKey;
  const canGoBack = historyState.index > 0;
  const canGoForward = historyState.index < historyState.entries.length - 1;
  const previousEntry = canGoBack ? historyState.entries[historyState.index - 1] ?? null : null;
  const nextEntry = canGoForward ? historyState.entries[historyState.index + 1] ?? null : null;
  const reduceMotion = useReducedMotion();
  const [localCustomizations, setLocalCustomizations] = useState<KiteThemeCustomizations>(() =>
    readThemeCustomizations()
  );
  const [localMode, setLocalMode] = useState<'dark' | 'light'>('dark');
  const [localPalette, setLocalPalette] = useState<string>('kite-dark');
  const [previewHud, setPreviewHud] = useState<SettingsPreviewHudDetail | null>(null);
  const [previewHudBusy, setPreviewHudBusy] = useState<boolean>(false);

  const currentCustomizations = propCustomizations ?? localCustomizations;
  const currentAppearanceMode = propAppearanceMode ?? currentCustomizations.appearanceMode;
  const currentMode = propMode ?? localMode;
  const currentPalette = propPalette ?? localPalette;

  useEffect(() => {
    if (propCustomizations) setLocalCustomizations(propCustomizations);
  }, [propCustomizations]);

  useEffect(() => {
    if (propMode) setLocalMode(propMode);
  }, [propMode]);

  useEffect(() => {
    if (propPalette) setLocalPalette(propPalette);
  }, [propPalette]);

  useEffect(() => {
    const handleThemeEvent = (e: Event) => {
      const detail = (
        e as CustomEvent<{
          theme?: 'dark' | 'light';
          palette?: string;
          customizations?: KiteThemeCustomizations;
        }>
      ).detail;
      if (detail?.theme) setLocalMode(detail.theme);
      if (detail?.palette) setLocalPalette(detail.palette);
      if (detail?.customizations) setLocalCustomizations(detail.customizations);
    };
    window.addEventListener('kite:theme-changed', handleThemeEvent);
    return () => window.removeEventListener('kite:theme-changed', handleThemeEvent);
  }, []);
  // General settings state
  const [autoSaveFiles, setAutoSaveFiles] = useFilesAutoSavePreference();
  const [automaticUpdates, setAutomaticUpdates] = useState<boolean>(true);

  // Telemetry local offline state (Zero external network calls)
  const [telemetryPrefs, setTelemetryPrefs] = useState<TelemetryPrefs>(() => ({
    diagnostics: readDiagnosticsEnabled(),
    analytics: false,
  }));

  // Unified Update Hook (synchronized with Sidebar and Tauri event bus)
  const {
    state: updaterState,
    currentVersion: appVersion,
    check: checkUpdate,
    updateAndRestart,
  } = useAppUpdater();

  const isCheckingUpdate = updaterState.status === 'checking';
  const updateInfo: UpdateCheckResult | null =
    updaterState.status === 'available'
      ? {
          available: true,
          current_version: appVersion,
          version: updaterState.version,
          notes: updaterState.notes ?? null,
        }
      : updaterState.status === 'uptodate'
      ? {
          available: false,
          current_version: appVersion,
          version: null,
          notes: null,
        }
      : null;
  const updateChecked =
    updaterState.status === 'uptodate' ||
    updaterState.status === 'available' ||
    updaterState.status === 'ready' ||
    updaterState.status === 'error';
  const updateError = updaterState.status === 'error' ? updaterState.error.message : null;

  // Voice & Dictation IPC state (initialized from module cache when previously loaded)
  const [dictationAvailability, setDictationAvailability] = useState<DictationAvailability>(
    () => dictationCache.availability
  );
  const [dictationSettings, setDictationSettings] = useState<DictationSettings>(
    () => dictationCache.settings
  );
  const [dictationDevices, setDictationDevices] = useState<DictationInputDevice[]>(
    () => dictationCache.devices
  );

  const handleSelectTab = useCallback((tabId: SettingsTabId) => {
    setHeaderMeta(null);
    setHistoryState((prev) => {
      const cur = prev.entries[prev.index];
      if (cur && cur.tab === tabId && cur.subviewKey === null) {
        return prev;
      }
      const truncated = prev.entries.slice(0, prev.index + 1);
      return {
        entries: [...truncated, { tab: tabId, subviewKey: null }],
        index: truncated.length,
      };
    });
    try {
      writeKitePref('settingsTab', tabId);
    } catch {
      // Ignore
    }
  }, []);

  const pushSubview = useCallback((subviewKey: string, label?: string) => {
    setHistoryState((prev) => {
      const cur = prev.entries[prev.index];
      const tab = cur?.tab ?? 'general';
      if (cur && cur.subviewKey === subviewKey) {
        return prev;
      }
      const truncated = prev.entries.slice(0, prev.index + 1);
      return {
        entries: [...truncated, { tab, subviewKey, label }],
        index: truncated.length,
      };
    });
  }, []);

  const exitSubview = useCallback((opts?: { replace?: boolean }) => {
    setHeaderMeta(null);
    setHistoryState((prev) => {
      const cur = prev.entries[prev.index];
      if (!cur || cur.subviewKey === null) return prev;
      if (opts?.replace) {
        const prefix = prev.entries.slice(0, prev.index);
        const before = prefix[prefix.length - 1];
        if (before && before.tab === cur.tab && before.subviewKey === null) {
          return { entries: prefix, index: prefix.length - 1 };
        }
        const replaced = [...prefix, { tab: cur.tab, subviewKey: null }];
        return { entries: replaced, index: replaced.length - 1 };
      }
      const prevEntry = prev.index > 0 ? prev.entries[prev.index - 1] : null;
      if (prevEntry && prevEntry.tab === cur.tab && prevEntry.subviewKey === null) {
        return { ...prev, index: prev.index - 1 };
      }
      const truncated = prev.entries.slice(0, prev.index + 1);
      return {
        entries: [...truncated, { tab: cur.tab, subviewKey: null }],
        index: truncated.length,
      };
    });
  }, []);

  const goBack = useCallback(() => {
    setHeaderMeta(null);
    setHistoryState((prev) => {
      if (prev.index <= 0) return prev;
      const nextIndex = prev.index - 1;
      const target = prev.entries[nextIndex];
      if (target) {
        try {
          writeKitePref('settingsTab', target.tab);
        } catch {
          // Ignore
        }
      }
      return { ...prev, index: nextIndex };
    });
  }, []);

  const goForward = useCallback(() => {
    setHeaderMeta(null);
    setHistoryState((prev) => {
      if (prev.index >= prev.entries.length - 1) return prev;
      const nextIndex = prev.index + 1;
      const target = prev.entries[nextIndex];
      if (target) {
        try {
          writeKitePref('settingsTab', target.tab);
        } catch {
          // Ignore
        }
      }
      return { ...prev, index: nextIndex };
    });
  }, []);

  useEffect(() => {
    if (initialTab) {
      setHeaderMeta(null);
      setHistoryState({
        entries: [{ tab: initialTab, subviewKey: null }],
        index: 0,
      });
    }
  }, [initialTab]);

  // Load preferences from localStorage and register navigation listener on mount
  useEffect(() => {
    try {
      const savedPalette = readKitePref('palette');
      if (savedPalette) setLocalPalette(savedPalette);

      const savedTheme = readKitePref('theme') as 'dark' | 'light' | null;
      if (savedTheme === 'dark' || savedTheme === 'light') setLocalMode(savedTheme);

      readShowPaneContext();
      if (!initialTab) {
        const savedTabRaw = readKitePref('settingsTab');
        const savedTab = normalizeLegacySettingsTabId(savedTabRaw);
        if (savedTab && savedTab !== savedTabRaw) writeKitePref('settingsTab', savedTab);
        if (savedTab && SETTINGS_TAB_DEFS.some((t) => t.id === savedTab)) {
          setHistoryState((prev) => {
            if (prev.entries.length === 1 && prev.entries[0]?.tab === savedTab) return prev;
            return {
              entries: [{ tab: savedTab as SettingsTabId, subviewKey: null }],
              index: 0,
            };
          });
        }
      }
    } catch {
      // Ignore localStorage errors
    }

    const onOpenTab = (e: Event) => {
      const requested = (e as CustomEvent<OpenSettingsDetail>).detail?.tab ?? null;
      const tab = normalizeLegacySettingsTabId(requested);
      if (tab) handleSelectTab(tab as SettingsTabId);
    };
    window.addEventListener(OPEN_SETTINGS_EVENT, onOpenTab);

    return () => {
      window.removeEventListener(OPEN_SETTINGS_EVENT, onOpenTab);
    };
  }, [initialTab, handleSelectTab]);

  // Reset navigation stack cleanly when modal closes
  useEffect(() => {
    if (isOpen === false) {
      setHeaderMeta(null);
      setHistoryState((prev) => {
        const rootTab = initialTab ?? prev.entries[prev.index]?.tab ?? 'general';
        if (prev.entries.length === 1 && prev.index === 0 && prev.entries[0]?.subviewKey === null) {
          return prev;
        }
        return {
          entries: [{ tab: rootTab, subviewKey: null }],
          index: 0,
        };
      });
    }
  }, [isOpen, initialTab]);

  // Reset pane scroll position when navigating between tabs or inline subviews
  useEffect(() => {
    if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollTop = 0;
    }
  }, [activeTab, activeSubviewKey]);

  // Defer Voice/Dictation IPC discovery strictly until the modal is open on the Voice tab
  const isVoiceTab = activeTab === 'voice' || (activeTab as string) === 'dictation';
  useEffect(() => {
    if (isOpen === false || !isVoiceTab) return;

    if (dictationCache.loaded) {
      setDictationAvailability(dictationCache.availability);
      setDictationSettings(dictationCache.settings);
      setDictationDevices(dictationCache.devices);
      return;
    }

    let isMounted = true;
    void loadDictationSnapshot().then((snapshot) => {
      if (!isMounted) return;
      setDictationAvailability(snapshot.availability);
      setDictationSettings(snapshot.settings);
      setDictationDevices(snapshot.devices);
    });

    return () => {
      isMounted = false;
    };
  }, [isOpen, isVoiceTab]);

  const settingsNavigationValue = useMemo<SettingsNavigationContextValue>(
    () => ({
      isInSettings: true,
      activeTab,
      activeSubviewKey,
      canGoBack,
      canGoForward,
      previousEntry,
      nextEntry,
      subviewHost,
      navigateTab: handleSelectTab,
      pushSubview,
      exitSubview,
      goBack,
      goForward,
      setHeaderMeta,
    }),
    [
      activeTab,
      activeSubviewKey,
      canGoBack,
      canGoForward,
      previousEntry,
      nextEntry,
      subviewHost,
      handleSelectTab,
      pushSubview,
      exitSubview,
      goBack,
      goForward,
    ]
  );

  const handleClose = useCallback(() => {
    if (onClose) {
      onClose();
    } else if (onBack) {
      onBack();
    } else {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    }
  }, [onClose, onBack]);

  useEffect(() => {
    if (isOpen === false) {
      setPreviewHud(null);
      setPreviewHudBusy(false);
      return;
    }
    const handlePreviewHudEvent = (e: Event) => {
      const detail = (e as CustomEvent<SettingsPreviewHudDetail>).detail;
      if (!detail || !detail.active) {
        setPreviewHud(null);
        setPreviewHudBusy(false);
        return;
      }
      setPreviewHud(detail);
    };
    window.addEventListener(SETTINGS_PREVIEW_HUD_EVENT, handlePreviewHudEvent);
    return () => window.removeEventListener(SETTINGS_PREVIEW_HUD_EVENT, handlePreviewHudEvent);
  }, [isOpen]);

  const handlePreviewHudReturn = useCallback(() => {
    setPreviewHud(null);
    handleSelectTab('layouts-mods');
  }, [handleSelectTab]);

  const handlePreviewHudRevert = useCallback(() => {
    const revert = previewHud?.onRevert;
    setPreviewHud(null);
    handleSelectTab('layouts-mods');
    revert?.();
  }, [previewHud, handleSelectTab]);

  const handlePreviewHudConfirm = useCallback(async () => {
    if (previewHudBusy) return;
    const confirm = previewHud?.onConfirm;
    setPreviewHudBusy(true);
    try {
      await confirm?.();
    } catch (err) {
      console.warn('[SettingsView] Failed confirming layout preview:', err);
    } finally {
      setPreviewHudBusy(false);
      setPreviewHud(null);
      handleClose();
    }
  }, [previewHud, previewHudBusy, handleClose]);

  useEffect(() => {
    if (isOpen === false) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
        if (e.key === 'ArrowLeft' && canGoBack) {
          e.preventDefault();
          e.stopPropagation();
          goBack();
          return;
        }
        if (e.key === 'ArrowRight' && canGoForward) {
          e.preventDefault();
          e.stopPropagation();
          goForward();
          return;
        }
      }
      if (e.key === 'Escape') {
        if (previewHud?.active) {
          e.preventDefault();
          e.stopPropagation();
          handlePreviewHudRevert();
          return;
        }
        // Let nested modals/drawers (native `<dialog open>` Sheets or custom `[role="dialog"]`) consume Escape first.
        if (document.querySelector('dialog[open]') || document.querySelectorAll('[role="dialog"]').length > 1) {
          return;
        }
        if (activeSubviewKey !== null) {
          e.preventDefault();
          e.stopPropagation();
          exitSubview();
          return;
        }
        e.stopPropagation();
        handleClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    activeSubviewKey,
    canGoBack,
    canGoForward,
    exitSubview,
    goBack,
    goForward,
    handleClose,
    handlePreviewHudRevert,
    isOpen,
    previewHud,
  ]);

  const handleBackdropClick = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if (e.target === e.currentTarget) {
      handleClose();
    }
  }, [handleClose]);

  const commitLocalCustomizations = useCallback((nextRaw: KiteThemeCustomizations) => {
    const sanitized = sanitizeThemeCustomizations(nextRaw);
    setLocalCustomizations(sanitized);
    writeThemeCustomizations(sanitized);
    const applied = applyThemeCustomizationsToDocument(sanitized);
    setLocalMode(applied.resolvedMode);
    setLocalPalette(applied.activePalette);
    window.dispatchEvent(
      new CustomEvent('kite:theme-changed', {
        detail: {
          theme: applied.resolvedMode,
          palette: applied.activePalette,
          appearanceMode: sanitized.appearanceMode,
          customizations: sanitized,
        },
      })
    );
  }, []);

  const handleSelectTheme = (paletteId: string, themeMode?: 'dark' | 'light') => {
    if (propOnSelectTheme) {
      propOnSelectTheme(paletteId, themeMode);
    } else {
      const inferredMode =
        themeMode ??
        (isLightThemeId(paletteId)
          ? 'light'
          : isDarkThemeId(paletteId)
            ? 'dark'
            : currentMode);
      commitLocalCustomizations({
        ...currentCustomizations,
        appearanceMode: inferredMode,
        darkThemeId: inferredMode === 'dark' ? paletteId : currentCustomizations.darkThemeId,
        lightThemeId: inferredMode === 'light' ? paletteId : currentCustomizations.lightThemeId,
      });
    }
  };

  const handleToggleMode = (newMode: AppearanceMode) => {
    if (propOnToggleMode) {
      propOnToggleMode(newMode);
    } else {
      commitLocalCustomizations({
        ...currentCustomizations,
        appearanceMode: newMode,
      });
    }
  };

  const handleUpdateCustomizations = (patch: Partial<KiteThemeCustomizations>) => {
    if (propOnUpdateCustomizations) {
      propOnUpdateCustomizations(patch);
    } else {
      commitLocalCustomizations({
        ...currentCustomizations,
        ...patch,
        backdrop: patch.backdrop
          ? { ...currentCustomizations.backdrop, ...patch.backdrop }
          : currentCustomizations.backdrop,
        figure: patch.figure
          ? { ...currentCustomizations.figure, ...patch.figure }
          : currentCustomizations.figure,
        surface: patch.surface
          ? { ...currentCustomizations.surface, ...patch.surface }
          : currentCustomizations.surface,
        overrides: patch.overrides
          ? { ...currentCustomizations.overrides, ...patch.overrides }
          : currentCustomizations.overrides,
      });
    }
  };

  const handleResetThemeOverrides = () => {
    if (propOnResetThemeOverrides) {
      propOnResetThemeOverrides();
    } else {
      commitLocalCustomizations({
        ...currentCustomizations,
        overrides: { ...DEFAULT_THEME_CUSTOMIZATIONS.overrides },
      });
    }
  };

  const handleResetAllCustomizations = () => {
    if (propOnResetAllCustomizations) {
      propOnResetAllCustomizations();
    } else {
      commitLocalCustomizations({ ...DEFAULT_THEME_CUSTOMIZATIONS });
    }
  };

  const handleToggleTelemetry = (key: 'analytics' | 'diagnostics') => {
    setTelemetryPrefs((prev) => {
      const enabled = !prev[key];
      if (key === 'diagnostics') writeDiagnosticsEnabled(enabled);
      return { ...prev, [key]: enabled };
    });
  };

  const handleCheckUpdate = async () => {
    try {
      await checkUpdate();
    } catch (err) {
      console.warn('[SettingsView] Update check failed:', err);
    }
  };

  const handleUpdateAndRestart = async () => {
    try {
      await updateAndRestart();
    } catch (err) {
      console.error('[SettingsView] Update and restart failed:', err);
    }
  };

  const saveDictationSettings = async (next: DictationSettings) => {
    setDictationSettings(next);
    dictationCache = { ...dictationCache, settings: next };
    try {
      const updated = await invokeCommand<DictationSettings>('update_dictation_settings', {
        supportedSchemaVersion: 1,
        settings: next,
      });
      if (updated) {
        setDictationSettings(updated);
        dictationCache = { ...dictationCache, settings: updated };
      }
    } catch (err) {
      console.warn('[SettingsView] Failed to update dictation settings:', err);
    }
  };

  const handleUpdateDictationMode = async (newMode: 'cloud' | 'local') => {
    await saveDictationSettings({ ...dictationSettings, mode: newMode });
  };

  const handleToggleCues = async () => {
    await saveDictationSettings({
      ...dictationSettings,
      cuesEnabled: !dictationSettings.cuesEnabled,
    });
  };

  const handleResetDictationShortcut = async () => {
    await saveDictationSettings({ ...dictationSettings, shortcut: { kind: 'standard' } });
  };

  const handleSelectDictationDevice = async (deviceId: string | null) => {
    try {
      localStorage.setItem('kite_selected_mic_device_id', deviceId || 'automatic');
    } catch {}
    await saveDictationSettings({ ...dictationSettings, deviceId });
    try {
      const devices = await invokeCommand<DictationDeviceList>('list_dictation_input_devices', {
        supportedSchemaVersion: 1,
      });
      if (devices && devices.devices && devices.devices.length > 0) {
        setDictationDevices(devices.devices);
        dictationCache = { ...dictationCache, devices: devices.devices };
      }
    } catch (err) {
      console.warn('[SettingsView] Failed to refresh dictation devices:', err);
    }
  };

  const handleChooseWhisperModel = async () => {
    try {
      const avail = await invokeCommand<DictationAvailability>('select_dictation_whisper_model', {
        supportedSchemaVersion: 1,
      });
      if (avail) {
        setDictationAvailability(avail);
        dictationCache = { ...dictationCache, availability: avail };
      }
    } catch (err) {
      console.warn('[SettingsView] Failed to choose a Whisper model:', err);
    }
  };

  const handleRequestMicrophone = async () => {
    try {
      const avail = await invokeCommand<DictationAvailability>('request_dictation_permission', {
        supportedSchemaVersion: 1,
        requestId: crypto.randomUUID(),
      });
      if (avail) {
        setDictationAvailability(avail);
        dictationCache = { ...dictationCache, availability: avail };
      }
    } catch (err) {
      console.warn('[SettingsView] Failed to request microphone permission:', err);
    }
  };

  if (isOpen === false) {
    return null;
  }

  // Determine current display tab and metadata
  const currentTab =
    settingsTabs.find((tab) => tab.id === activeTab) || {
      id: activeTab,
      label: activeTab.charAt(0).toUpperCase() + activeTab.slice(1),
      blurb: t('fallbackBlurb'),
      icon: SettingsIcon,
    };

  const resolvedDictationAvailability =
    dictationAvailability === DEFAULT_DICTATION_AVAILABILITY
      ? { ...dictationAvailability, guidance: t('voiceNoLocalEngineGuidance') }
      : dictationAvailability;

  const ActiveIcon = currentTab.icon;
  const activeHeadingTitle = activeSubviewKey && headerMeta ? headerMeta.title : currentTab.label;
  const activeHeadingSubtitle =
    activeSubviewKey && headerMeta
      ? headerMeta.subtitle ?? currentTab.blurb
      : currentTab.blurb;
  const activeParentLabel =
    activeSubviewKey && headerMeta
      ? headerMeta.parentLabel ?? currentTab.label
      : null;

  const dialogContent = (
    <SettingsNavigationContext.Provider value={settingsNavigationValue}>
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-heading"
      className={`settings-view${embedded ? '' : ' settings-modal-window'}`}
      data-palette={currentPalette}
      data-theme={currentMode}
      onClick={(e) => e.stopPropagation()}
    >
      {/* Settings Rail Sidebar */}
      <aside className="SettingsSidebar sidebar--settings" data-testid="settings-sidebar">
        <section aria-labelledby="settings-heading" className="sidebar__primary">
          <div className="sidebar__section-heading">
            <h1 className="settings-rail__title" id="settings-heading">
              {t('settingsTitle')}
            </h1>
            <button
              className="settings-rail__back"
              onClick={handleClose}
              title={t('closeTitle')}
              type="button"
              aria-label={t('closeSettingsAria')}
            >
              <ChevronLeftIcon aria-hidden="true" size={12} strokeWidth={2.2} />
              {t('close')}
            </button>
          </div>

          <nav aria-label={t('settingsSectionsAria')} className="sidebar__list settings-rail">
            {settingsTabs.map((tab) => {
              const isSelected = activeTab === tab.id;
              const TabIcon = tab.icon;
              return (
                <React.Fragment key={tab.id}>
                  {tab.hasDividerBefore ? (
                    <span aria-hidden="true" className="settings-rail__divider" />
                  ) : null}
                  <button
                    aria-current={isSelected ? 'page' : undefined}
                    aria-description={tab.blurb}
                    data-settings-nav={tab.id}
                    className={`sidebar-row settings-rail__row${isSelected ? ' sidebar-row--selected' : ''}`}
                    onClick={() => handleSelectTab(tab.id)}
                    onMouseEnter={() => prefetchTab(tab.id)}
                    onFocus={() => prefetchTab(tab.id)}
                    onKeyDown={(event) => {
                      if (
                        event.key !== 'ArrowDown' &&
                        event.key !== 'ArrowUp' &&
                        event.key !== 'Home' &&
                        event.key !== 'End'
                      ) {
                        return;
                      }
                      event.preventDefault();
                      const index = settingsTabs.findIndex((item) => item.id === tab.id);
                      const nextIndex =
                        event.key === 'Home'
                          ? 0
                          : event.key === 'End'
                            ? settingsTabs.length - 1
                            : event.key === 'ArrowDown'
                              ? Math.min(index + 1, settingsTabs.length - 1)
                              : Math.max(index - 1, 0);
                      const next = settingsTabs[nextIndex];
                      if (!next || next.id === tab.id) return;
                      handleSelectTab(next.id);
                      const rail = event.currentTarget.closest('.settings-rail');
                      queueMicrotask(() => {
                        rail
                          ?.querySelector<HTMLButtonElement>(`[data-settings-nav="${next.id}"]`)
                          ?.focus();
                      });
                    }}
                    type="button"
                  >
                    {isSelected && (
                      <motion.span
                        layoutId="settings-rail-indicator"
                        className="settings-rail__indicator"
                        transition={springs.selection}
                        initial={false}
                        aria-hidden="true"
                      />
                    )}
                    <span className="settings-rail__glyph">
                      <TabIcon aria-hidden="true" size={14} strokeWidth={1.75} />
                    </span>
                    <span className="settings-rail__label">{tab.label}</span>
                  </button>
                </React.Fragment>
              );
            })}
          </nav>

          <footer className="settings-rail__footer">
            <span className="settings-rail__version">Kite {appVersion ? `v${appVersion}` : ''}</span>
          </footer>
        </section>
      </aside>

      {/* Main Settings Content Pane */}
      <section
        className="application-settings-pane"
        data-settings-tab={activeTab}
        data-settings-subview={activeSubviewKey ?? undefined}
      >
        <div ref={scrollContainerRef} className="application-settings scroll-quiet">
          <div
            className={`application-settings__column${
              activeSubviewKey ||
              activeTab === 'plugins' ||
              activeTab === 'quotas' ||
              activeTab === 'zed' ||
              activeTab === 'customizations' ||
              activeTab === 'layouts-mods' ||
              activeTab === 'appearance'
                ? ' application-settings__column--wide'
                : ''
            }`}
          >
            {/* Header stays synchronous across tab switches & inline subviews */}
            <header className="application-settings__heading">
              <span aria-hidden="true" className="application-settings__mark">
                <ActiveIcon size={18} strokeWidth={1.75} />
              </span>
              <div className="application-settings__heading-copy">
                {activeParentLabel ? (
                  <div className="settings-breadcrumb">
                    <button
                      type="button"
                      className="settings-breadcrumb__parent"
                      data-testid="settings-breadcrumb-parent"
                      aria-label={t('navBreadcrumbBackAria', { section: activeParentLabel })}
                      onClick={() => exitSubview()}
                    >
                      <ChevronLeftIcon size={11} strokeWidth={2.2} />
                      <span>{activeParentLabel}</span>
                    </button>
                  </div>
                ) : null}
                <h2>{activeHeadingTitle}</h2>
                {activeHeadingSubtitle ? <p>{activeHeadingSubtitle}</p> : null}
              </div>
              <div className="settings-modal-header-actions">
                <div
                  className="settings-modal-nav"
                  role="group"
                  aria-label={t('navHistoryGroupAria')}
                >
                  <button
                    type="button"
                    className="settings-modal-nav__btn"
                    data-testid="settings-nav-back"
                    disabled={!canGoBack}
                    onClick={goBack}
                    aria-label={t('navBackAria')}
                    title={t('navBackTitle')}
                  >
                    <ChevronLeftIcon size={13} strokeWidth={2.2} />
                  </button>
                  <button
                    type="button"
                    className="settings-modal-nav__btn"
                    data-testid="settings-nav-forward"
                    disabled={!canGoForward}
                    onClick={goForward}
                    aria-label={t('navForwardAria')}
                    title={t('navForwardTitle')}
                  >
                    <ChevronRightIcon size={13} strokeWidth={2.2} />
                  </button>
                </div>
                <button
                  type="button"
                  className="settings-modal-close"
                  onClick={handleClose}
                  aria-label={t('closeModalAria')}
                  title={t('closeTitle')}
                >
                  <svg
                    width="14"
                    height="14"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <line x1="18" y1="6" x2="6" y2="18" />
                    <line x1="6" y1="6" x2="18" y2="18" />
                  </svg>
                  <kbd className="settings-modal-close__kbd">Esc</kbd>
                </button>
              </div>
            </header>

            <div
              ref={setSubviewHost}
              className="settings-subview-host"
              hidden={!activeSubviewKey}
            />

            <Suspense fallback={<SettingsTabFallback />}>
              <motion.div
                key={activeTab}
                className={`application-settings__tab-body${
                  activeSubviewKey ? ' application-settings__tab-body--subview-active' : ''
                }`}
                aria-hidden={activeSubviewKey ? 'true' : undefined}
                hidden={Boolean(activeSubviewKey)}
                initial={reduceMotion ? false : { opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={reduceMotion ? tweens.instant : tweens.fade}
              >
                {activeTab === 'chat' && <ChatSettingsTab />}

                {activeTab === 'browser' && <BrowserTab />}

                {activeTab === 'subagents' && <SubagentsTab />}

                {activeTab === 'general' && (
                  <GeneralTab
                    autoSaveFiles={autoSaveFiles}
                    automaticUpdates={automaticUpdates}
                    currentVersion={appVersion}
                    isCheckingUpdate={isCheckingUpdate}
                    mode={currentMode}
                    onCheckUpdate={handleCheckUpdate}
                    onUpdateAndRestart={handleUpdateAndRestart}
                    onToggleAutoSave={() => setAutoSaveFiles(!autoSaveFiles)}
                    onToggleAutomaticUpdates={() => setAutomaticUpdates((v) => !v)}
                    onToggleMode={handleToggleMode}
                    onToggleTelemetry={handleToggleTelemetry}
                    telemetryPrefs={telemetryPrefs}
                    updateChecked={updateChecked}
                    updateInfo={updateInfo}
                  />
                )}

                {(activeTab === 'appearance' || activeTab === 'customizations') && (
                  <AppearanceTab
                    appearanceMode={currentAppearanceMode}
                    customizations={currentCustomizations}
                    mode={currentMode}
                    onResetAllCustomizations={handleResetAllCustomizations}
                    onResetThemeOverrides={handleResetThemeOverrides}
                    onSelectTheme={handleSelectTheme}
                    onToggleMode={handleToggleMode}
                    onUpdateCustomizations={handleUpdateCustomizations}
                    palette={currentPalette}
                  />
                )}

                {activeTab === 'layouts-mods' && <LayoutsModsTab />}

                {(activeTab === 'voice' || (activeTab as string) === 'dictation') && (
                  <VoiceTab
                    dictationAvailability={resolvedDictationAvailability}
                    dictationDevices={dictationDevices}
                    dictationSettings={dictationSettings}
                    onChooseWhisperModel={handleChooseWhisperModel}
                    onRequestMicrophone={handleRequestMicrophone}
                    onResetShortcut={handleResetDictationShortcut}
                    onSelectDevice={handleSelectDictationDevice}
                    onToggleCues={handleToggleCues}
                    onUpdateDictationMode={handleUpdateDictationMode}
                  />
                )}

                {activeTab === 'quotas' && <QuotasTab />}

                {activeTab === 'keybindings' && <KeybindingsTab />}

                {activeTab === 'changelog' && (
                  <ChangelogTab
                    currentVersion={appVersion}
                    isCheckingUpdate={isCheckingUpdate}
                    onCheckUpdate={handleCheckUpdate}
                    onUpdateAndRestart={handleUpdateAndRestart}
                    updateChecked={updateChecked}
                    updateError={updateError}
                    updateInfo={updateInfo}
                  />
                )}

                {activeTab === 'terminal' && <TerminalTab />}

                {activeTab === 'notifications' && <NotificationsTab />}

                {activeTab === 'remote' && <RemoteTab />}

                {activeTab === 'zed' && <ZedTab />}

                {(activeTab === 'plugins' || (activeTab as string) === 'integrations') && (
                  <section className="settings-group">
                    <PluginsView embedded />
                  </section>
                )}

                {activeTab === 'routines' && (
                  <section className="settings-group">
                    <RoutinesView embedded workspaceId={null} />
                  </section>
                )}
              </motion.div>
            </Suspense>
          </div>
        </div>
      </section>
    </div>
    </SettingsNavigationContext.Provider>
  );

  if (embedded) {
    return dialogContent;
  }

  const isPreviewHudActive = Boolean(previewHud?.active);

  const modalNode = (
    <>
      <div
        aria-hidden={isPreviewHudActive ? 'true' : undefined}
        className={`settings-modal-backdrop${isPreviewHudActive ? ' settings-modal-backdrop--preview-hidden' : ''}`}
        data-palette={currentPalette}
        data-theme={currentMode}
        data-testid="settings-modal-backdrop"
        hidden={isPreviewHudActive}
        onClick={handleBackdropClick}
      >
        {dialogContent}
      </div>
      <LayoutPreviewHud
        active={isPreviewHudActive}
        busy={previewHudBusy}
        layoutId={previewHud?.layoutId}
        layoutName={previewHud?.layoutName}
        onConfirm={() => void handlePreviewHudConfirm()}
        onReturnToGallery={handlePreviewHudReturn}
        onRevert={handlePreviewHudRevert}
      />
    </>
  );

  if (typeof document !== 'undefined') {
    const portalTarget = document.querySelector('.app-frame--scaled') ?? document.body;
    return createPortal(modalNode, portalTarget);
  }

  return modalNode;
};

export const SettingsModal = SettingsView;
