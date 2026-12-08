import React, {
  useState,
  useRef,
  useMemo,
  useEffect,
  useCallback,
  useLayoutEffect,
} from 'react';
import { createPortal } from 'react-dom';
import { composerMenuStyle } from './composerMenu';
import {
  ChatProvider,
  AUTOMATIC_MODEL_ID,
  DEFAULT_EFFORT_CHOICES,
  EFFORT_DETAILS,
  EFFORT_LABELS,
  PROVIDER_CATALOG,
  type OrchestratorSelection,
} from '../types';
import {
  getLiveChatProviderDescriptors,
  getMergedProviderCatalog,
  isAntigravityOrchestratorModel,
  reconcileEffortForModel,
  refreshLiveChatProviders,
  resolveEffectiveOrchestratorRole,
  resolveEffortChoicesForModel,
  subscribeLiveChatProviders,
} from '../driverDeclaration';
import {
  type CatalogEmptyKind,
  type CatalogEmptyVersionContext,
} from '../catalogEmptyState';
import { type ChatProviderDescriptor } from '../../../../lib/ipc/chat';
import type { MessageParams } from '../../../../lib/i18n/core';
import { useMessages } from '../../../../lib/i18n/react';
import {
  chatComposerToolsMessages,
  type ChatComposerToolsKey,
} from '../../../../lib/i18n/messages/chatComposerTools';
import { DriverDeclaration, DriverChoice, DriverModelChoice } from '../../../../lib/session/types';
import { BrandLogo } from '../../agents/engineMetadata';
import { SearchIcon, CheckIcon, PlusIcon } from '../ChatIcons';
import { resolveEffortGlyph } from '../effortGlyph';
import { ComposerControl, ComposerControlChevron } from './ComposerControl';
import {
  anchoredPopoverPositionStyle,
  getAnchoredPopoverCoords,
  PopoverCoords,
} from './anchoredPosition';
import { QUOTA_PREFS_CHANGED_EVENT, subscriptionQuotaManager } from '../../../../lib/quota/quotaManager';
import { openSettingsTab } from '../../../../lib/settingsNav';
import { type ProviderQuotaStatus } from '../../../../lib/quota/types';
import {
  canonicalQuotaProviderId,
  getWindowRemainingPercent,
  isWindowExhausted,
  isWindowLow,
  resolveModelQuotaWindow,
} from '../../../../lib/quota/modelQuota';

// AUTOMATIC_MODEL_ID is imported from ../types

const StarSvg: React.FC<{ filled?: boolean; className?: string; size?: number }> = ({
  filled = false,
  className = '',
  size = 14,
}) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill={filled ? 'currentColor' : 'none'}
    stroke="currentColor"
    strokeWidth={2}
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
    aria-hidden="true"
  >
    <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
  </svg>
);

const EffortBarsSvg: React.FC<{
  heights: readonly number[];
  filledUntil: number;
  height?: number;
  className?: string;
}> = ({ heights, filledUntil, height = 12, className = '' }) => {
  const width = Math.max(heights.length * 4 - 2, 0);
  const scale = height / 14;
  return (
    <svg
      className={`effort-glyph shrink-0 ${className}`.trim()}
      width={width}
      height={height}
      aria-hidden="true"
    >
      {heights.map((barHeight, index) => {
        const scaledHeight = Math.max(2, Math.round(barHeight * scale));
        return (
          <rect
            key={index}
            x={index * 4}
            y={height - scaledHeight}
            width={2}
            height={scaledHeight}
            rx={1}
            fill="currentColor"
            opacity={index <= filledUntil ? 1 : 0.28}
          />
        );
      })}
    </svg>
  );
};

interface FavoriteModelEntry {
  provider: ChatProvider;
  modelId: string;
  label?: string;
  detail?: string;
}

interface DisplayedModelItem extends DriverModelChoice {
  itemProvider?: ChatProvider;
}

const STORAGE_KEY = 'kite_favorite_models_v1';

function loadFavorites(): FavoriteModelEntry[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function saveFavorites(favs: FavoriteModelEntry[]) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(favs));
  } catch {
    // Ignore storage errors
  }
}

const EFFORT_LABEL_KEYS: Record<string, ChatComposerToolsKey> = {
  none: 'effortOff',
  minimal: 'effortMinimal',
  low: 'effortLow',
  medium: 'effortMedium',
  high: 'effortHigh',
  xhigh: 'effortVeryHigh',
  'extra-high': 'effortVeryHigh',
  'very-high': 'effortVeryHigh',
  max: 'effortMax',
  ultra: 'effortUltra',
};

const EFFORT_DETAIL_KEYS: Record<string, ChatComposerToolsKey> = {
  none: 'effortDetailOff',
  minimal: 'effortDetailMinimal',
  low: 'effortDetailLow',
  medium: 'effortDetailMedium',
  high: 'effortDetailHigh',
  xhigh: 'effortDetailVeryHigh',
  'extra-high': 'effortDetailVeryHigh',
  'very-high': 'effortDetailVeryHigh',
  max: 'effortDetailMax',
  ultra: 'effortDetailUltra',
};

function localizeCatalogEmpty(
  kind: CatalogEmptyKind,
  provider: string,
  t: (key: ChatComposerToolsKey, params?: MessageParams) => string,
  version?: CatalogEmptyVersionContext | null
): string {
  if (kind === 'missing-binary') return t('catalogMissingBinaryMsg');
  if (kind === 'too-old') {
    const label = provider.trim() || t('catalogTooOldDefaultProvider');
    const min = version?.minVersion?.trim() || '';
    const detected = version?.detectedVersion?.trim() || '';
    if (detected && min) return t('catalogTooOldBoth', { provider: label, detected, min });
    if (min) return t('catalogTooOldMin', { provider: label, min });
    if (detected) return t('catalogTooOldDetected', { provider: label, detected });
    return t('catalogTooOldGeneric', { provider: label });
  }
  if (kind === 'signed-out') return t('catalogSignedOutMsg');
  if (kind === 'loading') return t('catalogLoadingMsg');
  return t('catalogEmptyMsg');
}

function localizeProviderStatusBadge(
  status: 'ready' | 'missing-binary' | 'too-old' | 'signed-out' | null | undefined,
  t: (key: ChatComposerToolsKey) => string
): string | null {
  if (status === 'missing-binary') return t('providerStatusMissingBinary');
  if (status === 'too-old') return t('providerStatusTooOld');
  if (status === 'signed-out') return t('providerStatusSignedOut');
  return null;
}

function getModelBadge(
  model: DriverChoice,
  t: (key: ChatComposerToolsKey) => string
): string | null {
  if (model.id === AUTOMATIC_MODEL_ID) return t('modelBadgeDefault');
  const label = model.label.toLowerCase();
  const id = model.id.toLowerCase();
  if (
    label.includes('flash') ||
    label.includes('haiku') ||
    /\bmini\b/.test(label) ||
    label.includes('speed')
  ) {
    return t('modelBadgeFast');
  }
  if (label.includes('opus') || label.includes('max') || id.includes('opus') || id.includes('deepseek-r1')) {
    return t('modelBadgeMax');
  }
  return null;
}

/**
 * Filters the model picker rail to providers whose live status is `ready`,
 * always keeping the active thread's current provider visible so unready
 * threads retain their status badge and recovery hint.
 */
export function filterConnectedRailProviders(
  allProviders: readonly DriverChoice[],
  liveProviders: readonly ChatProviderDescriptor[],
  activeProvider: ChatProvider
): DriverChoice[] {
  const activeId = activeProvider.trim().toLowerCase();
  if (liveProviders.length === 0) {
    return allProviders.filter((row) => row.id.trim().toLowerCase() === activeId);
  }
  const readyIds = new Set(
    liveProviders
      .filter((desc) => desc.status === 'ready')
      .map((desc) => desc.id.trim().toLowerCase())
  );
  return allProviders.filter((row) => {
    const id = row.id.trim().toLowerCase();
    return id === activeId || readyIds.has(id);
  });
}

function formatShortModelTag(label: string): string {
  return label
    .replace(/^Gemini\s+\d+(?:\.\d+)?\s+/i, '')
    .replace(/^Claude\s+/i, '')
    .trim();
}

export interface ModelPickerPopoverProps {
  provider: ChatProvider;
  model: string | null;
  effort?: string | null;
  effortDeclared?: boolean;
  effortReason?: string | null;
  orchestrator?: OrchestratorSelection | null;
  declaration: DriverDeclaration;
  disabled?: boolean;
  modelReason?: string | null;
  catalogState?: CatalogEmptyKind | null;
  liveProviders?: readonly ChatProviderDescriptor[];
  ensureDynamicModels?: (provider: ChatProvider) => void;
  onAddProvider?: () => void;
  onSelectModel: (modelId: string | null, targetProvider?: ChatProvider) => void;
  onSelectProvider: (provider: ChatProvider) => void;
  onChangeEffort?: (effortId: string) => void;
  onChangeOrchestrator?: (patch: OrchestratorSelection) => void;
}

const PANEL_WIDTH = 416;
const PANEL_HEIGHT = 436;

export const ModelPickerPopover: React.FC<ModelPickerPopoverProps> = ({
  provider,
  model,
  effort = null,
  effortDeclared = true,
  effortReason = null,
  orchestrator = null,
  declaration,
  disabled = false,
  modelReason,
  catalogState = null,
  liveProviders: liveProvidersProp,
  ensureDynamicModels,
  onAddProvider,
  onSelectModel,
  onSelectProvider,
  onChangeEffort,
  onChangeOrchestrator,
}) => {
  const { locale, t } = useMessages(chatComposerToolsMessages);
  const localizeEffortLabel = useCallback(
    (effortId: string, fallback?: string) => {
      const lower = effortId.toLowerCase();
      const key = EFFORT_LABEL_KEYS[lower];
      return key ? t(key) : EFFORT_LABELS[lower] || fallback || effortId;
    },
    [t]
  );
  const localizeEffortDetail = useCallback(
    (effortId: string, fallback?: string) => {
      const lower = effortId.toLowerCase();
      const key = EFFORT_DETAIL_KEYS[lower];
      return key ? t(key) : EFFORT_DETAILS[lower] || fallback || '';
    },
    [t]
  );
  const [isOpen, setIsOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeRailTab, setActiveRailTab] = useState<'favorites' | ChatProvider>(provider);
  const [activeOrchestratorRole, setActiveOrchestratorRole] = useState<'planner' | 'executor'>('planner');
  const [favorites, setFavorites] = useState<FavoriteModelEntry[]>(() => loadFavorites());
  const [coords, setCoords] = useState<PopoverCoords | null>(null);
  const [quotas, setQuotas] = useState<Record<string, ProviderQuotaStatus>>({});
  const [liveRegistryEntries, setLiveRegistryEntries] = useState<readonly ChatProviderDescriptor[]>(
    () => getLiveChatProviderDescriptors()
  );

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    return subscriptionQuotaManager.subscribe((data) => {
      setQuotas(data);
    });
  }, []);

  useEffect(() => {
    return subscribeLiveChatProviders(() => {
      setLiveRegistryEntries(getLiveChatProviderDescriptors());
    });
  }, []);

  useEffect(() => {
    if (liveProvidersProp) return;
    void refreshLiveChatProviders();
  }, [liveProvidersProp]);

  useEffect(() => {
    if (!isOpen || liveProvidersProp) return;
    void refreshLiveChatProviders(true);
  }, [isOpen, liveProvidersProp]);

  useEffect(() => {
    if (liveProvidersProp) return;
    const handleProviderChange = () => {
      void refreshLiveChatProviders(true);
    };
    window.addEventListener('kite:accounts-changed', handleProviderChange);
    window.addEventListener(QUOTA_PREFS_CHANGED_EVENT, handleProviderChange);
    return () => {
      window.removeEventListener('kite:accounts-changed', handleProviderChange);
      window.removeEventListener(QUOTA_PREFS_CHANGED_EVENT, handleProviderChange);
    };
  }, [liveProvidersProp]);

  useEffect(() => {
    setActiveRailTab(provider);
  }, [provider]);

  const showOrchestratorRoles = Boolean(
    provider === 'antigravity' &&
      isAntigravityOrchestratorModel(model) &&
      declaration.orchestrator &&
      onChangeOrchestrator
  );
  const effortSteps = useMemo(
    () => (declaration.effort && declaration.effort.length > 0 ? declaration.effort : []),
    [declaration.effort]
  );
  const showStandardEffort = Boolean(
    !showOrchestratorRoles && effortDeclared && effortSteps.length > 0 && onChangeEffort
  );
  const showEffortReason = Boolean(
    !showOrchestratorRoles && !effortDeclared && Boolean(effortReason)
  );

  const updatePosition = useCallback(() => {
    if (!triggerRef.current) return;
    const measuredWidth = panelRef.current?.offsetWidth || PANEL_WIDTH;
    const measuredHeight = panelRef.current?.offsetHeight || PANEL_HEIGHT;
    setCoords(
      getAnchoredPopoverCoords(triggerRef.current, measuredWidth, measuredHeight, 8, 'top')
    );
  }, []);

  useLayoutEffect(() => {
    if (isOpen) {
      updatePosition();
    } else {
      setCoords(null);
    }
  }, [isOpen, updatePosition, showOrchestratorRoles, showStandardEffort, activeOrchestratorRole]);

  useEffect(() => {
    if (isOpen) {
      setSearchQuery('');
      setActiveOrchestratorRole('planner');
      requestAnimationFrame(() => {
        searchInputRef.current?.focus();
      });
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    if (activeRailTab === 'favorites') {
      const unique = new Set([provider, ...favorites.map((f) => f.provider)]);
      unique.forEach((p) => ensureDynamicModels?.(p));
    } else {
      ensureDynamicModels?.(activeRailTab as ChatProvider);
    }
  }, [isOpen, provider, activeRailTab, favorites, ensureDynamicModels]);

  // Close on outside click or escape
  useEffect(() => {
    if (!isOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        triggerRef.current &&
        !triggerRef.current.contains(target) &&
        panelRef.current &&
        !panelRef.current.contains(target)
      ) {
        setIsOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', updatePosition);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('resize', updatePosition);
    };
  }, [isOpen, updatePosition]);

  const resolvedLiveProviders = liveProvidersProp ?? liveRegistryEntries;

  const mergedCatalog = useMemo(
    () => getMergedProviderCatalog(resolvedLiveProviders),
    [resolvedLiveProviders]
  );

  const providers = useMemo<DriverChoice[]>(() => {
    const mapChoice = (id: string, existing?: DriverChoice): DriverChoice => {
      const meta = mergedCatalog[id];
      return {
        id,
        label: meta?.label ?? existing?.label ?? id,
        detail: meta?.vendor ?? existing?.detail ?? '',
        engine: meta?.engineId ?? existing?.engine ?? id,
      };
    };

    if (declaration.providers && declaration.providers.length > 0) {
      const byId = new Map<string, DriverChoice>();
      for (const row of declaration.providers) {
        byId.set(row.id, mapChoice(row.id, row));
      }
      for (const desc of resolvedLiveProviders) {
        const id = desc.id.trim().toLowerCase();
        if (id && !byId.has(id)) {
          byId.set(id, mapChoice(id));
        }
      }
      return Array.from(byId.values());
    }

    return Object.keys(mergedCatalog).map((id) => mapChoice(id));
  }, [declaration.providers, mergedCatalog, resolvedLiveProviders]);

  const activeProviderRow = useMemo<DriverChoice>(
    () =>
      providers.find((row: DriverChoice) => row.id === provider) ?? {
        id: provider,
        label:
          mergedCatalog[provider]?.label ??
          PROVIDER_CATALOG[provider]?.label ??
          declaration.driver,
        engine: mergedCatalog[provider]?.engineId ?? declaration.driver,
      },
    [providers, provider, mergedCatalog, declaration.driver]
  );

  const visibleProviders = useMemo<DriverChoice[]>(() => {
    const filtered = filterConnectedRailProviders(providers, resolvedLiveProviders, provider);
    const activeId = provider.trim().toLowerCase();
    if (filtered.some((row) => row.id.trim().toLowerCase() === activeId)) {
      return filtered;
    }
    return [activeProviderRow, ...filtered];
  }, [providers, resolvedLiveProviders, provider, activeProviderRow]);

  const models = declaration.models ?? [];
  const currentModelId = model || AUTOMATIC_MODEL_ID;
  const currentModelOption = models.find((m: DriverChoice) => m.id === currentModelId);
  const currentModelName =
    !model || model === AUTOMATIC_MODEL_ID
      ? t('automatic')
      : currentModelOption?.label || model;
  const modelTriggerLabel = currentModelName.replace(/^Claude /u, '');

  const effectiveEffortId =
    effort ||
    declaration.defaultEffort ||
    effortSteps.find((s) => s.id === 'medium')?.id ||
    effortSteps[0]?.id ||
    'medium';
  const effectiveEffortStep =
    effortSteps.find((s) => s.id.toLowerCase() === effectiveEffortId.toLowerCase()) ||
    effortSteps[0];
  const effectiveEffortLabel = localizeEffortLabel(
    effectiveEffortId,
    effectiveEffortStep?.label
  );
  const standardEffortGlyph = resolveEffortGlyph(
    effortSteps.map((s) => s.id),
    effectiveEffortId,
    locale
  );

  const orchestratorConfig = declaration.orchestrator ?? null;
  const plannerSelection = useMemo(
    () =>
      showOrchestratorRoles && orchestratorConfig
        ? resolveEffectiveOrchestratorRole('planner', orchestrator, orchestratorConfig)
        : null,
    [showOrchestratorRoles, orchestrator, orchestratorConfig]
  );
  const executorSelection = useMemo(
    () =>
      showOrchestratorRoles && orchestratorConfig
        ? resolveEffectiveOrchestratorRole('executor', orchestrator, orchestratorConfig)
        : null,
    [showOrchestratorRoles, orchestrator, orchestratorConfig]
  );
  const plannerModelChoice = useMemo(
    () =>
      plannerSelection && orchestratorConfig
        ? orchestratorConfig.planners.find(
            (c) => c.id.toLowerCase() === plannerSelection.modelId.toLowerCase()
          ) ?? orchestratorConfig.planners[0]
        : undefined,
    [plannerSelection, orchestratorConfig]
  );
  const executorModelChoice = useMemo(
    () =>
      executorSelection && orchestratorConfig
        ? orchestratorConfig.executors.find(
            (c) => c.id.toLowerCase() === executorSelection.modelId.toLowerCase()
          ) ?? orchestratorConfig.executors[0]
        : undefined,
    [executorSelection, orchestratorConfig]
  );
  const plannerEffortLabel = plannerSelection
    ? localizeEffortLabel(plannerSelection.effort)
    : '';
  const executorEffortLabel = executorSelection
    ? localizeEffortLabel(executorSelection.effort)
    : '';
  const plannerEffortResolved = resolveEffortChoicesForModel(plannerModelChoice);
  const plannerEffortSteps =
    plannerEffortResolved?.choices && plannerEffortResolved.choices.length > 0
      ? plannerEffortResolved.choices
      : DEFAULT_EFFORT_CHOICES;
  const plannerEffortGlyph = resolveEffortGlyph(
    plannerEffortSteps.map((s) => s.id),
    plannerSelection?.effort ?? plannerEffortResolved?.defaultEffort ?? 'medium',
    locale
  );
  const executorEffortResolved = resolveEffortChoicesForModel(executorModelChoice);
  const executorEffortSteps =
    executorEffortResolved?.choices && executorEffortResolved.choices.length > 0
      ? executorEffortResolved.choices
      : DEFAULT_EFFORT_CHOICES;
  const executorEffortGlyph = resolveEffortGlyph(
    executorEffortSteps.map((s) => s.id),
    executorSelection?.effort ?? executorEffortResolved?.defaultEffort ?? 'medium',
    locale
  );

  const activeRoleChoices =
    activeOrchestratorRole === 'planner'
      ? orchestratorConfig?.planners ?? []
      : orchestratorConfig?.executors ?? [];
  const activeRoleSelection =
    activeOrchestratorRole === 'planner' ? plannerSelection : executorSelection;
  const activeRoleModelChoice =
    (activeRoleSelection &&
      activeRoleChoices.find(
        (c) => c.id.toLowerCase() === activeRoleSelection.modelId.toLowerCase()
      )) ||
    activeRoleChoices[0];
  const activeRoleEffortResolved = resolveEffortChoicesForModel(activeRoleModelChoice);
  const activeRoleEffortSteps =
    activeRoleEffortResolved?.choices && activeRoleEffortResolved.choices.length > 0
      ? activeRoleEffortResolved.choices
      : DEFAULT_EFFORT_CHOICES;
  const activeRoleEffortId =
    reconcileEffortForModel(activeRoleModelChoice, activeRoleSelection?.effort) ||
    activeRoleEffortResolved?.defaultEffort ||
    activeRoleEffortSteps[0]?.id ||
    'medium';
  const activeRoleEffortLabel = localizeEffortLabel(activeRoleEffortId);
  const activeRoleEffortGlyph = resolveEffortGlyph(
    activeRoleEffortSteps.map((s) => s.id),
    activeRoleEffortId,
    locale
  );
  const effectiveEffortDetail = localizeEffortDetail(
    effectiveEffortId,
    effectiveEffortStep?.detail
  );
  const activeRoleEffortStep = activeRoleEffortSteps.find(
    (s) => s.id.toLowerCase() === activeRoleEffortId.toLowerCase()
  );
  const activeRoleEffortDetail = localizeEffortDetail(
    activeRoleEffortId,
    activeRoleEffortStep?.detail
  );

  const selectOrchestratorRoleModel = (choice: DriverModelChoice) => {
    if (!onChangeOrchestrator) return;
    const nextResolved = resolveEffortChoicesForModel(choice);
    const nextEffort =
      reconcileEffortForModel(choice, activeRoleSelection?.effort) ||
      nextResolved?.defaultEffort ||
      'medium';
    onChangeOrchestrator({
      [activeOrchestratorRole]: {
        modelId: choice.id,
        effort: nextEffort,
      },
    });
  };

  const selectOrchestratorRoleEffort = (effortId: string) => {
    if (!onChangeOrchestrator || !activeRoleModelChoice) return;
    onChangeOrchestrator({
      [activeOrchestratorRole]: {
        modelId: activeRoleModelChoice.id,
        effort: effortId,
      },
    });
  };
  const selectedQuotaStatus = quotas[canonicalQuotaProviderId(provider)];
  const selectedQuotaWindow = resolveModelQuotaWindow(
    provider,
    model,
    selectedQuotaStatus,
    currentModelName
  );
  const selectedQuotaExhausted = isWindowExhausted(selectedQuotaWindow);
  const selectedQuotaLow = isWindowLow(selectedQuotaWindow);
  const selectedQuotaPct = selectedQuotaWindow
    ? getWindowRemainingPercent(selectedQuotaWindow)
    : null;

  const isFavorite = useCallback(
    (prov: ChatProvider, modelId: string) => {
      return favorites.some((f) => f.provider === prov && f.modelId === modelId);
    },
    [favorites]
  );

  const toggleFavorite = useCallback(
    (
      e: React.MouseEvent,
      prov: ChatProvider,
      modelId: string,
      modelLabel?: string,
      modelDetail?: string
    ) => {
      e.stopPropagation();
      setFavorites((prev) => {
        const exists = prev.some((f) => f.provider === prov && f.modelId === modelId);
        const next = exists
          ? prev.filter((f) => !(f.provider === prov && f.modelId === modelId))
          : [...prev, { provider: prov, modelId, label: modelLabel, detail: modelDetail }];
        saveFavorites(next);
        return next;
      });
    },
    []
  );

  const displayedModels = useMemo<DisplayedModelItem[]>(() => {
    let list: DisplayedModelItem[] = [];
    if (activeRailTab === 'favorites') {
      list = favorites.map((fav) => {
        const match = fav.provider === provider ? models.find((m) => m.id === fav.modelId) : undefined;
        const favMeta = mergedCatalog[fav.provider] ?? PROVIDER_CATALOG[fav.provider];
        return {
          id: fav.modelId,
          label: match?.label ?? fav.label ?? fav.modelId,
          detail: match?.detail ?? fav.detail ?? favMeta?.label ?? fav.provider,
          engine: favMeta?.engineId ?? fav.provider,
          itemProvider: fav.provider,
        };
      });
    } else if (activeRailTab === provider) {
      const activeMetaModels = mergedCatalog[provider]?.models ?? [];
      if (models.length > 1 || activeMetaModels.length === 0) {
        list = models.map((m) => ({
          ...m,
          label: m.id === AUTOMATIC_MODEL_ID && m.label === 'Automatic' ? t('automatic') : m.label,
          detail:
            m.id === AUTOMATIC_MODEL_ID && m.detail === 'The connected program chooses.'
              ? t('automaticDetail')
              : m.detail,
          itemProvider: provider,
        }));
      } else {
        const autoRow = models.find((m) => m.id === AUTOMATIC_MODEL_ID);
        const mappedLive = activeMetaModels
          .filter((m) => m.id !== AUTOMATIC_MODEL_ID)
          .map((m) => ({
            id: m.id,
            label: m.name,
            detail: m.description,
            supportsEffort: m.supportsEffort,
            effortLevels: m.effortLevels,
            defaultEffort: m.defaultEffort,
            itemProvider: provider,
          }));
        list = [
          ...(autoRow
            ? [
                {
                  ...autoRow,
                  label: autoRow.label === 'Automatic' ? t('automatic') : autoRow.label,
                  detail:
                    autoRow.detail === 'The connected program chooses.'
                      ? t('automaticDetail')
                      : autoRow.detail,
                  itemProvider: provider,
                },
              ]
            : []),
          ...mappedLive,
        ];
      }
    } else {
      const tabMetaModels = mergedCatalog[activeRailTab]?.models ?? [];
      list = [
        {
          id: AUTOMATIC_MODEL_ID,
          label: t('automatic'),
          detail: t('automaticDetail'),
          supportsEffort: false,
          itemProvider: activeRailTab,
        },
        ...tabMetaModels
          .filter((m) => m.id !== AUTOMATIC_MODEL_ID)
          .map((m) => ({
            id: m.id,
            label: m.name,
            detail: m.description,
            supportsEffort: m.supportsEffort,
            effortLevels: m.effortLevels,
            defaultEffort: m.defaultEffort,
            itemProvider: activeRailTab,
          })),
      ];
    }

    if (!searchQuery.trim()) {
      return list;
    }

    const q = searchQuery.toLowerCase().trim();
    return list.filter(
      (m: DisplayedModelItem) =>
        m.label.toLowerCase().includes(q) ||
        m.id.toLowerCase().includes(q) ||
        (m.detail && m.detail.toLowerCase().includes(q))
    );
  }, [activeRailTab, favorites, mergedCatalog, models, provider, searchQuery, t]);

  const handleSelectModelRow = (item: DisplayedModelItem) => {
    const targetProv = item.itemProvider || provider;
    const nextModelId = item.id === AUTOMATIC_MODEL_ID ? null : item.id;
    const selectingOrchestrator =
      targetProv === 'antigravity' && isAntigravityOrchestratorModel(nextModelId);
    const sameSelection = targetProv === provider && nextModelId === model;
    if (targetProv !== provider) {
      onSelectProvider(targetProv);
    }
    onSelectModel(nextModelId, targetProv);
    if (!selectingOrchestrator || sameSelection) {
      setIsOpen(false);
    }
  };

  const activeTabProviderRow =
    providers.find((row) => row.id === activeRailTab) ?? activeProviderRow;
  const activeTabEntry =
    activeRailTab !== 'favorites' ? mergedCatalog[activeRailTab] : undefined;
  const activeTabStatus = activeTabEntry?.status ?? null;
  const effectiveStatusKind: CatalogEmptyKind | null =
    activeRailTab === 'favorites'
      ? null
      : activeTabStatus === 'missing-binary' ||
          activeTabStatus === 'too-old' ||
          activeTabStatus === 'signed-out'
        ? activeTabStatus
        : activeRailTab === provider &&
            (catalogState === 'missing-binary' ||
              catalogState === 'too-old' ||
              catalogState === 'signed-out')
          ? catalogState
          : null;
  const activeTabStatusBadge = localizeProviderStatusBadge(
    effectiveStatusKind === 'missing-binary' ||
      effectiveStatusKind === 'too-old' ||
      effectiveStatusKind === 'signed-out'
      ? effectiveStatusKind
      : null,
    t
  );

  return (
    <>
      {/* Unified Trigger Pill */}
      <ComposerControl
        ref={triggerRef}
        role="combobox"
        aria-label={t('modelAria')}
        aria-expanded={isOpen}
        className="kite-composer-model-trigger"
        title={
          showOrchestratorRoles && plannerModelChoice && executorModelChoice
            ? t('modelOrchestratorSummaryTitle', {
                model: currentModelName,
                planner: plannerModelChoice.label,
                plannerEffort: plannerEffortLabel,
                executor: executorModelChoice.label,
                executorEffort: executorEffortLabel,
              })
            : selectedQuotaExhausted
            ? t('modelQuotaExhaustedTitle', {
                model: currentModelName,
                window: selectedQuotaWindow?.name || t('quotaLimitFallback'),
              })
            : selectedQuotaLow && selectedQuotaPct !== null
            ? t('modelQuotaLowTitle', {
                model: currentModelName,
                pct: selectedQuotaPct,
                window: selectedQuotaWindow?.name || t('quotaLimitFallback'),
              })
            : showStandardEffort && model && model !== AUTOMATIC_MODEL_ID
            ? `${currentModelName} (${effectiveEffortLabel})`
            : modelReason || t('modelTitlePrefix', { model: currentModelName })
        }
        disabled={disabled}
        data-state={isOpen ? 'open' : 'closed'}
        onClick={() => {
          if (!disabled) {
            setIsOpen((prev) => !prev);
          }
        }}
      >
        <span className="shrink-0 inline-flex items-center">
          <BrandLogo
            engine={activeProviderRow.engine ?? activeProviderRow.id}
            label={activeProviderRow.label}
            size={14}
          />
        </span>
        <span className="kite-composer-control-label kite-composer-model-label" title={modelTriggerLabel}>
          {modelTriggerLabel}
        </span>
        {showOrchestratorRoles && plannerModelChoice && executorModelChoice ? (
          <span
            className="kite-composer-model-meta"
            data-testid="orchestrator-summary-badge"
          >
            <span className="kite-composer-model-divider" aria-hidden="true" />
            <EffortBarsSvg
              heights={plannerEffortGlyph.heights}
              filledUntil={plannerEffortGlyph.filledUntil}
              height={11}
              className="kite-composer-model-effort-glyph"
            />
            <span className="kite-composer-model-effort-text">
              {formatShortModelTag(plannerModelChoice.label)} · {formatShortModelTag(executorModelChoice.label)}
            </span>
          </span>
        ) : showStandardEffort && model && model !== AUTOMATIC_MODEL_ID ? (
          <span
            className="kite-composer-model-meta"
            data-testid="model-effort-badge"
          >
            <span className="kite-composer-model-divider" aria-hidden="true" />
            <EffortBarsSvg
              heights={standardEffortGlyph.heights}
              filledUntil={standardEffortGlyph.filledUntil}
              height={11}
              className="kite-composer-model-effort-glyph"
            />
            <span className="kite-composer-model-effort-text">
              {effectiveEffortLabel}
            </span>
          </span>
        ) : null}
        {(selectedQuotaExhausted || selectedQuotaLow) && (
          <span
            className={`kite-composer-model-quota ${
              selectedQuotaExhausted
                ? 'kite-composer-model-quota--exhausted'
                : 'kite-composer-model-quota--low'
            }`}
          >
            {selectedQuotaExhausted ? '0%' : `${selectedQuotaPct}%`}
          </span>
        )}
        <ComposerControlChevron />
      </ComposerControl>

      {/* Floating Two-Column Popover Card via Portal */}
      {isOpen &&
        coords &&
        createPortal(
          <div
            ref={panelRef}
            role="dialog"
            aria-label={t('selectModelAndProviderAria')}
            className={`kite-floating-card kite-model-picker-card${showOrchestratorRoles ? ' kite-model-picker-card--orchestrator' : ''}`}
            style={composerMenuStyle(anchoredPopoverPositionStyle(coords))}
          >
            {/* Left Rail: Favorites + Providers */}
            <div className="kite-model-rail">
              {/* Favorites Star Tab */}
              <button
                type="button"
                title={t('favoriteModels')}
                aria-label={t('favoriteModels')}
                onClick={() => setActiveRailTab('favorites')}
                className={`kite-model-rail-btn ${
                  activeRailTab === 'favorites' ? 'kite-model-rail-btn--active' : ''
                }`}
                style={{ color: activeRailTab === 'favorites' ? '#eab308' : undefined }}
              >
                {activeRailTab === 'favorites' && <span className="kite-model-rail-indicator" />}
                <StarSvg filled={activeRailTab === 'favorites'} size={15} />
              </button>

              <span className="kite-model-rail-divider" aria-hidden="true" />

              {/* Provider Buttons */}
              <div className="kite-model-rail-list">
                {visibleProviders.map((p) => {
                  const isTabActive = activeRailTab === p.id;
                  const railStatus =
                    mergedCatalog[p.id]?.status ??
                    (p.id === provider &&
                    (catalogState === 'missing-binary' ||
                      catalogState === 'too-old' ||
                      catalogState === 'signed-out')
                      ? catalogState
                      : undefined);
                  const railBadge = localizeProviderStatusBadge(railStatus, t);
                  return (
                    <button
                      key={p.id}
                      type="button"
                      title={railBadge ? `${p.label} — ${railBadge}` : p.label}
                      aria-label={p.label}
                      data-provider-id={p.id}
                      data-provider-status={railStatus ?? 'ready'}
                      onClick={() => {
                        setActiveRailTab(p.id as ChatProvider);
                        ensureDynamicModels?.(p.id as ChatProvider);
                        if (p.id !== provider) {
                          onSelectProvider(p.id as ChatProvider);
                        }
                      }}
                      className={`kite-model-rail-btn shrink-0 ${
                        isTabActive ? 'kite-model-rail-btn--active' : ''
                      }`}
                    >
                      {isTabActive && <span className="kite-model-rail-indicator" />}
                      <span className="shrink-0 inline-flex items-center">
                        <BrandLogo
                          engine={p.engine ?? p.id}
                          label={p.label}
                          size={15}
                        />
                      </span>
                      {railBadge && (
                        <span
                          aria-hidden="true"
                          className="w-1.5 h-1.5 rounded-full absolute bottom-1 right-1"
                          style={{
                            backgroundColor:
                              railStatus === 'missing-binary'
                                ? 'var(--status-failed)'
                                : 'var(--warning-text)',
                          }}
                        />
                      )}
                    </button>
                  );
                })}
              </div>

              <span className="kite-model-rail-divider" aria-hidden="true" />
              <button
                type="button"
                title={t('addOrConnectProvider')}
                aria-label={t('addProvider')}
                data-testid="model-picker-add-provider"
                onClick={() => {
                  setIsOpen(false);
                  if (onAddProvider) {
                    onAddProvider();
                  } else {
                    openSettingsTab('quotas');
                  }
                }}
                className="kite-model-rail-btn kite-model-rail-add-btn shrink-0"
              >
                <PlusIcon size={15} />
              </button>
            </div>

            {/* Right Panel: Search Bar + Model Options */}
            <div className="kite-model-content">
              {/* Search Bar */}
              <div className="kite-model-search-wrap">
                <SearchIcon size={14} className="kite-model-search-icon shrink-0" />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={t('searchModelsPlaceholder')}
                  aria-label={t('searchModelsAria')}
                  className="kite-model-search-input"
                />
              </div>

              {/* Category Header */}
              <div className="kite-model-section-header">
                <span>
                  {activeRailTab === 'favorites'
                    ? t('favoriteModels')
                    : t('providerModelsTitle', { provider: activeTabProviderRow.label })}
                </span>
                {activeRailTab !== 'favorites' &&
                  (activeTabProviderRow.detail || activeTabStatusBadge) && (
                    <span className="inline-flex items-center gap-1.5">
                      {activeTabStatusBadge && (
                        <span
                          data-provider-status={effectiveStatusKind ?? undefined}
                          className={`kite-model-item-badge ${
                            effectiveStatusKind === 'missing-binary'
                              ? 'kite-model-item-badge--exhausted'
                              : 'kite-model-item-badge--low'
                          }`}
                        >
                          {activeTabStatusBadge}
                        </span>
                      )}
                      {activeTabProviderRow.detail && (
                        <span className="kite-model-section-vendor">
                          {activeTabProviderRow.detail}
                        </span>
                      )}
                    </span>
                  )}
              </div>

              {activeRailTab !== 'favorites' && effectiveStatusKind && (
                <div
                  role="status"
                  data-provider-status={effectiveStatusKind}
                  className="mx-2 mb-1 px-2.5 py-1.5 rounded-control text-xs leading-snug"
                  style={{
                    backgroundColor: 'var(--chip-fill)',
                    color:
                      effectiveStatusKind === 'missing-binary'
                        ? 'var(--status-failed)'
                        : 'var(--warning-text)',
                  }}
                >
                  {localizeCatalogEmpty(effectiveStatusKind, activeTabProviderRow.label, t, {
                    minVersion: activeTabEntry?.minVersion,
                    detectedVersion: activeTabEntry?.detectedVersion,
                  })}
                </div>
              )}

              {/* Model Options List */}
              <div
                role="listbox"
                aria-label={t('providerModelsTitle', { provider: activeTabProviderRow.label })}
                className="kite-model-list"
              >
                {displayedModels.length > 0 ? (
                  displayedModels.map((item: DisplayedModelItem) => {
                    const itemProv = item.itemProvider || provider;
                    const isSelected = itemProv === provider && item.id === currentModelId;
                    const favored = isFavorite(itemProv, item.id);
                    const badge = getModelBadge(item, t);
                    const itemProviderEntry = mergedCatalog[itemProv] ?? PROVIDER_CATALOG[itemProv];
                    const itemProviderRow =
                      providers.find((row) => row.id === itemProv) ?? {
                        id: itemProv,
                        label: itemProviderEntry?.label ?? itemProv,
                        engine: itemProviderEntry?.engineId ?? itemProv,
                      };
                    const rowQuotaWindow = resolveModelQuotaWindow(
                      itemProv,
                      item.id,
                      quotas[canonicalQuotaProviderId(itemProv)],
                      item.label
                    );
                    const rowExhausted = isWindowExhausted(rowQuotaWindow);
                    const rowLow = isWindowLow(rowQuotaWindow);
                    const rowPct = rowQuotaWindow
                      ? getWindowRemainingPercent(rowQuotaWindow)
                      : null;

                    return (
                      <div
                        key={`${itemProv}:${item.id}`}
                        role="option"
                        aria-selected={isSelected}
                        tabIndex={0}
                        onClick={() => handleSelectModelRow(item)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            handleSelectModelRow(item);
                          }
                        }}
                        className={`kite-model-item ${
                          isSelected ? 'kite-model-item--selected' : ''
                        }`}
                      >
                        <div className="kite-model-item-left">
                          <span className="shrink-0 inline-flex items-center">
                            <BrandLogo
                              engine={itemProviderRow.engine ?? itemProviderRow.id}
                              label={itemProviderRow.label}
                              size={15}
                            />
                          </span>
                          <span className="kite-model-item-label">{item.label}</span>
                          {badge && <span className="kite-model-item-badge">{badge}</span>}
                          {(rowExhausted || rowLow) && (
                            <span
                              title={rowQuotaWindow?.name || undefined}
                              className={`kite-model-item-badge ${
                                rowExhausted
                                  ? 'kite-model-item-badge--exhausted'
                                  : 'kite-model-item-badge--low'
                              }`}
                            >
                              {rowExhausted ? '0%' : `${rowPct}%`}
                            </span>
                          )}
                          {activeRailTab === 'favorites' && (
                            <span className="kite-model-item-badge kite-model-item-provider-badge">
                              {itemProviderRow.label}
                            </span>
                          )}
                        </div>

                        <div className="kite-model-item-right">
                          {isSelected && (
                            <CheckIcon
                              size={14}
                              className="kite-model-item-check shrink-0"
                            />
                          )}
                          {item.id !== AUTOMATIC_MODEL_ID && (
                            <button
                              type="button"
                              aria-label={
                                favored
                                  ? t('unfavoriteModelAria', { label: item.label })
                                  : t('favoriteModelAria', { label: item.label })
                              }
                              onClick={(e) =>
                                toggleFavorite(e, itemProv, item.id, item.label, item.detail)
                              }
                              className={`kite-model-star-btn ${
                                favored ? 'kite-model-star-btn--fav' : ''
                              }`}
                            >
                              <StarSvg filled={favored} size={16} />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })
                ) : (
                  <div className="kite-model-empty-state">
                    {searchQuery.trim()
                      ? t('noModelsMatch', { query: searchQuery })
                      : activeRailTab === 'favorites'
                      ? t('noFavoritesYet')
                      : localizeCatalogEmpty(
                          effectiveStatusKind ?? catalogState ?? 'empty',
                          activeTabProviderRow.label,
                          t,
                          {
                            minVersion: activeTabEntry?.minVersion,
                            detectedVersion: activeTabEntry?.detectedVersion,
                          }
                        )}
                  </div>
                )}
              </div>

              {showOrchestratorRoles && orchestratorConfig && plannerModelChoice && executorModelChoice ? (
                <div
                  className="kite-model-thinking-panel"
                  data-testid="model-picker-orchestrator-section"
                >
                  <div className="kite-model-thinking-header">
                    <span className="kite-model-thinking-title">{t('orchestratorRoles')}</span>
                    <span className="kite-model-thinking-subtitle">{t('planToExecute')}</span>
                  </div>

                  <div
                    className="kite-model-orch-tabs"
                    role="tablist"
                    aria-label={t('orchestratorRoleAria')}
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={activeOrchestratorRole === 'planner'}
                      data-testid="orchestrator-planner-tab"
                      className={`kite-model-orch-tab${
                        activeOrchestratorRole === 'planner' ? ' kite-model-orch-tab--active' : ''
                      }`}
                      onClick={() => setActiveOrchestratorRole('planner')}
                    >
                      <span className="kite-model-orch-tab-head">
                        <span className="kite-model-orch-tab-role">{t('plannerRole')}</span>
                        <EffortBarsSvg
                          heights={plannerEffortGlyph.heights}
                          filledUntil={plannerEffortGlyph.filledUntil}
                          height={11}
                          className="kite-model-orch-tab-glyph"
                        />
                      </span>
                      <span className="kite-model-orch-tab-meta">
                        {formatShortModelTag(plannerModelChoice.label)} · {plannerEffortLabel}
                      </span>
                    </button>

                    <button
                      type="button"
                      role="tab"
                      aria-selected={activeOrchestratorRole === 'executor'}
                      data-testid="orchestrator-executor-tab"
                      className={`kite-model-orch-tab${
                        activeOrchestratorRole === 'executor' ? ' kite-model-orch-tab--active' : ''
                      }`}
                      onClick={() => setActiveOrchestratorRole('executor')}
                    >
                      <span className="kite-model-orch-tab-head">
                        <span className="kite-model-orch-tab-role">{t('executorRole')}</span>
                        <EffortBarsSvg
                          heights={executorEffortGlyph.heights}
                          filledUntil={executorEffortGlyph.filledUntil}
                          height={11}
                          className="kite-model-orch-tab-glyph"
                        />
                      </span>
                      <span className="kite-model-orch-tab-meta">
                        {formatShortModelTag(executorModelChoice.label)} · {executorEffortLabel}
                      </span>
                    </button>
                  </div>

                  <div
                    className="kite-model-orch-models"
                    role="listbox"
                    aria-label={
                      activeOrchestratorRole === 'planner'
                        ? t('plannerModelsAria')
                        : t('executorModelsAria')
                    }
                  >
                    {activeRoleChoices.map((choice) => {
                      const selected =
                        choice.id.toLowerCase() === activeRoleModelChoice?.id.toLowerCase();
                      return (
                        <button
                          key={choice.id}
                          type="button"
                          role="option"
                          aria-selected={selected}
                          className={`kite-model-orch-model-chip${
                            selected ? ' kite-model-orch-model-chip--selected' : ''
                          }`}
                          onClick={() => selectOrchestratorRoleModel(choice)}
                        >
                          <span className="kite-model-orch-model-label">{choice.label}</span>
                          {selected && <CheckIcon size={13} className="kite-model-item-check shrink-0" />}
                        </button>
                      );
                    })}
                  </div>

                  <div className="kite-model-thinking-header kite-model-thinking-header--sub">
                    <span className="kite-model-thinking-title-wrap">
                      <EffortBarsSvg
                        heights={activeRoleEffortGlyph.heights}
                        filledUntil={activeRoleEffortGlyph.filledUntil}
                        height={12}
                      />
                      <span className="kite-model-thinking-sublabel">{t('thinking')}</span>
                    </span>
                    <span className="kite-model-thinking-value">{activeRoleEffortLabel}</span>
                  </div>

                  <div
                    className="kite-model-effort-tiers"
                    role="radiogroup"
                    aria-label={
                      activeOrchestratorRole === 'planner'
                        ? t('plannerEffortAria')
                        : t('executorEffortAria')
                    }
                    onKeyDown={(e) => {
                      const currentIdx = activeRoleEffortSteps.findIndex(
                        (s) => s.id.toLowerCase() === activeRoleEffortId.toLowerCase()
                      );
                      if (currentIdx < 0) return;
                      if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
                        e.preventDefault();
                        const next =
                          activeRoleEffortSteps[
                            Math.min(activeRoleEffortSteps.length - 1, currentIdx + 1)
                          ];
                        if (next) selectOrchestratorRoleEffort(next.id);
                      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
                        e.preventDefault();
                        const prev = activeRoleEffortSteps[Math.max(0, currentIdx - 1)];
                        if (prev) selectOrchestratorRoleEffort(prev.id);
                      }
                    }}
                  >
                    {activeRoleEffortSteps.map((step) => {
                      const active = step.id.toLowerCase() === activeRoleEffortId.toLowerCase();
                      const label = localizeEffortLabel(step.id, step.label);
                      return (
                        <button
                          key={step.id}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          className={`kite-model-effort-tier${
                            active ? ' kite-model-effort-tier--active' : ''
                          }`}
                          onClick={() => selectOrchestratorRoleEffort(step.id)}
                        >
                          {label}
                        </button>
                      );
                    })}
                  </div>

                  {activeRoleEffortDetail && (
                    <p className="kite-model-thinking-detail">{activeRoleEffortDetail}</p>
                  )}
                </div>
              ) : showStandardEffort ? (
                <div
                  className="kite-model-thinking-panel"
                  data-testid="model-picker-effort-section"
                >
                  <div className="kite-model-thinking-header">
                    <span className="kite-model-thinking-title-wrap">
                      <EffortBarsSvg
                        heights={standardEffortGlyph.heights}
                        filledUntil={standardEffortGlyph.filledUntil}
                        height={13}
                      />
                      <span className="kite-model-thinking-title">{t('thinking')}</span>
                    </span>
                    <span className="kite-model-thinking-value">{effectiveEffortLabel}</span>
                  </div>

                  <div
                    className="kite-model-effort-tiers"
                    role="radiogroup"
                    aria-label={t('reasoningEffort')}
                    onKeyDown={(e) => {
                      const currentIdx = effortSteps.findIndex(
                        (s) => s.id.toLowerCase() === effectiveEffortId.toLowerCase()
                      );
                      if (currentIdx < 0) return;
                      if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
                        e.preventDefault();
                        const next =
                          effortSteps[Math.min(effortSteps.length - 1, currentIdx + 1)];
                        if (next) onChangeEffort?.(next.id);
                      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
                        e.preventDefault();
                        const prev = effortSteps[Math.max(0, currentIdx - 1)];
                        if (prev) onChangeEffort?.(prev.id);
                      }
                    }}
                  >
                    {effortSteps.map((step) => {
                      const active = step.id.toLowerCase() === effectiveEffortId.toLowerCase();
                      const label = localizeEffortLabel(step.id, step.label);
                      return (
                        <button
                          key={step.id}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          className={`kite-model-effort-tier${
                            active ? ' kite-model-effort-tier--active' : ''
                          }`}
                          onClick={() => onChangeEffort?.(step.id)}
                        >
                          {label}
                        </button>
                      );
                    })}
                  </div>

                  {effectiveEffortDetail && (
                    <p className="kite-model-thinking-detail">{effectiveEffortDetail}</p>
                  )}
                </div>
              ) : showEffortReason && effortReason ? (
                <div
                  className="kite-model-thinking-panel kite-model-thinking-note"
                  data-testid="model-picker-effort-reason"
                  role="status"
                >
                  {effortReason}
                </div>
              ) : null}
            </div>
          </div>,
          document.body
        )}
    </>
  );
};
