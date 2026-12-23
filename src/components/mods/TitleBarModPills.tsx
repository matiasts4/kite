import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ExternalLink, X } from 'lucide-react';
import { useMessages, type AppLocale } from '../../lib/i18n';
import { rightDockChromeMessages } from '../../lib/i18n/messages/rightDockChrome';
import { dispatchModIntent } from '../../lib/mods/modIntentDispatcher';
import { getLocalizedModName } from '../../lib/mods/modLocalization';
import { MOD_REGISTRY_CHANGED_EVENT, modAllowsDock } from '../../lib/mods/modRegistry';
import {
  MOD_RENDERER_REGISTRY_CHANGED_EVENT,
  resolveModRendererComponent,
} from '../../lib/mods/modRendererRegistry';
import {
  REGION_MODS_CHANGED_EVENT,
  getActiveModsForSlot,
  getModConfig,
} from '../../lib/mods/modRuntime';
import type { ActiveRegionMod, ModIntent, ModTone, ModWidgetAction } from '../../lib/mods/modTypes';
import { useLegacyModRuntimeData, useModHostSlice } from '../../lib/mods/useModHostSlice';
import {
  deriveRemainingSeconds,
  deriveSprintRemainingSeconds,
  deriveStopwatchElapsedSeconds,
  formatTimerClock,
  useFocusTimerStore,
} from './apps/focusTimerModStore';
import { DeclarativeModRenderer, getModIconComponent } from './DeclarativeModRenderer';
import { openInstalledModInDock } from './RegionModHost';
import { refreshContextRadarTelemetry } from './widgets/ContextRadarMiniMod';
import {
  refreshKiteSpaceBridgeTelemetry,
  useKiteSpaceBridgeSnapshot,
} from './widgets/KiteSpaceBridgeMiniMod';
import {
  refreshKiteSpaceSlotsTelemetry,
  useKiteSpaceSlotsSnapshot,
} from './widgets/KiteSpaceSlotsMiniMod';
import { refreshMcpHubSlice } from './widgets/McpHubMiniMod';
import {
  refreshPeerRadarMiniTelemetry,
  usePeerRadarMiniSnapshot,
} from './widgets/PeerRadarMiniMod';
import { refreshQuickNotes, useQuickNotesStore } from './widgets/quickNotesStore';
import './titlebar-mod-pills.css';

export interface TitleBarModPillsProps {
  workspaceId?: string | null;
  threadId?: string | null;
  onAction?: (action: ModWidgetAction) => void;
  onOpenFile?: (relativePath: string, line?: number) => void;
  placement?: 'top' | 'bottom';
  surface?: 'default' | 'status-bar';
}

interface PillSummary {
  label: string;
  value: string;
  suffix?: string;
  tooltip?: string;
  tone: ModTone;
}

function getMaxVisiblePills(viewportWidth: number): number {
  return viewportWidth <= 1040 ? 2 : 3;
}

const TitleBarPillButton: React.FC<{
  mod: ActiveRegionMod;
  locale: AppLocale;
  expanded: boolean;
  surface: 'default' | 'status-bar';
  onToggle: (modId: string, rect: DOMRect) => void;
}> = ({ mod, locale, expanded, surface, onToggle }) => {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const mcp = useModHostSlice('mcp');
  const context = useModHostSlice('context');
  const threads = useModHostSlice('threads');
  const session = useModHostSlice('session');
  const asks = useModHostSlice('asks');
  const ports = useModHostSlice('ports');
  const git = useModHostSlice('git');
  const timerState = useFocusTimerStore();
  const quickNotes = useQuickNotesStore();
  const kiteSpaceSlots = useKiteSpaceSlotsSnapshot();
  const peerRadarMini = usePeerRadarMiniSnapshot();
  const kiteSpaceBridge = useKiteSpaceBridgeSnapshot();

  const activeThread = useMemo(
    () =>
      threads.find((t) => t.id === session.activeThreadId) ?? threads.find((t) => t.isActive) ?? null,
    [session.activeThreadId, threads]
  );
  const activeThreadId = activeThread?.id ?? session.activeThreadId ?? null;
  const activeWorkspacePath = useMemo(
    () => git.worktrees.find((w) => w.isMain)?.path ?? git.worktrees[0]?.path ?? null,
    [git.worktrees]
  );
  const activeThreadContextPct =
    typeof activeThread?.contextPct === 'number' && Number.isFinite(activeThread.contextPct)
      ? Math.max(0, Math.min(100, Math.round(activeThread.contextPct)))
      : null;

  // Lazy background telemetry hydration ONLY when the matching mini-mod is active in TitleBar.
  useEffect(() => {
    if (mod.manifest.id === 'mcp-hub') {
      void refreshMcpHubSlice();
      const onPluginsUpdated = () => {
        void refreshMcpHubSlice();
      };
      window.addEventListener('kite:plugins-updated', onPluginsUpdated);
      return () => window.removeEventListener('kite:plugins-updated', onPluginsUpdated);
    }
    if (mod.manifest.id === 'context-radar') {
      void refreshContextRadarTelemetry({
        forceRefresh: false,
        threadContextPct: activeThreadContextPct,
        activeThreadId,
      });
    }
    if (mod.manifest.id === 'kitespace-slots') {
      void refreshKiteSpaceSlotsTelemetry(activeWorkspacePath);
    }
    if (mod.manifest.id === 'peer-radar-mini') {
      void refreshPeerRadarMiniTelemetry({
        workspacePath: activeWorkspacePath,
        threadId: activeThreadId,
      });
    }
    if (mod.manifest.id === 'kitespace-bridge') {
      void refreshKiteSpaceBridgeTelemetry({
        forceRefresh: false,
        workspacePath: activeWorkspacePath,
      });
    }
    if (mod.manifest.id === 'quick-notes') {
      void refreshQuickNotes();
    }
    return undefined;
  }, [mod.manifest.id, activeThreadId, activeThreadContextPct, activeWorkspacePath]);

  const localizedTitle = getLocalizedModName(mod.manifest.id, mod.manifest.name, locale);
  const Icon = getModIconComponent(mod.manifest.iconName);

  const summary = useMemo<PillSummary>(() => {
    switch (mod.manifest.id) {
      case 'mcp-hub': {
        const tone: ModTone =
          mcp.errorCount > 0
            ? 'danger'
            : mcp.needsConfigCount > 0
              ? 'warn'
              : mcp.readyCount > 0
                ? 'ok'
                : 'neutral';
        const totalTools = mcp.servers.reduce(
          (acc, srv) => acc + (srv.toolCount > 0 ? srv.toolCount : 0),
          0
        );
        const tooltip =
          locale === 'es'
            ? `${localizedTitle} · ${mcp.readyCount}/${mcp.totalCount} servidores MCP listos${totalTools > 0 ? ` (${totalTools} herramientas)` : ''}`
            : `${localizedTitle} · ${mcp.readyCount}/${mcp.totalCount} MCP servers ready${totalTools > 0 ? ` (${totalTools} tools)` : ''}`;
        return {
          label: 'MCP',
          value: `${mcp.readyCount}/${mcp.totalCount}`,
          tooltip,
          tone,
        };
      }
      case 'context-radar': {
        const activeThread =
          threads.find((t) => t.id === session.activeThreadId) ?? threads.find((t) => t.isActive);
        const pct =
          typeof activeThread?.contextPct === 'number' && Number.isFinite(activeThread.contextPct)
            ? Math.max(0, Math.min(100, Math.round(activeThread.contextPct)))
            : Math.max(0, Math.min(100, Math.round(context.occupancyPct)));
        const cfg = getModConfig('context-radar', mod.manifest);
        const warnAt = typeof cfg.warnThresholdPct === 'number' ? cfg.warnThresholdPct : 70;
        const showSavings = cfg.showSavingsBadge !== false;
        const tone: ModTone = pct >= 85 ? 'danger' : pct >= warnAt ? 'warn' : 'ok';
        return {
          label: 'CTX',
          value: `${pct}%`,
          ...(showSavings && context.savedPct > 0 ? { suffix: `-${context.savedPct}%` } : {}),
          tone,
        };
      }
      case 'focus-timer': {
        const seconds =
          timerState.mode === 'sprint'
            ? deriveSprintRemainingSeconds(timerState)
            : timerState.mode === 'stopwatch'
              ? deriveStopwatchElapsedSeconds(timerState)
              : deriveRemainingSeconds(timerState);
        const tone: ModTone =
          timerState.mode === 'sprint' && seconds <= 30 && timerState.isRunning
            ? 'danger'
            : timerState.isRunning
              ? 'accent'
              : 'neutral';
        return {
          label: timerState.mode === 'sprint' ? 'Sprint' : 'Focus',
          value: formatTimerClock(seconds),
          tone,
        };
      }
      case 'local-ports-watcher': {
        const first = ports[0];
        return {
          label: locale === 'es' ? 'Puertos' : 'Ports',
          value: first ? `:${first.port}` : '0',
          ...(ports.length > 1 ? { suffix: `+${ports.length - 1}` } : {}),
          tone: ports.length > 0 ? 'ok' : 'neutral',
        };
      }
      case 'approvals-triage': {
        const count = asks.length;
        const urgent = asks.some((a) => a.kind === 'error' || a.urgent) || count >= 3;
        return {
          label: locale === 'es' ? 'Aprob.' : 'Asks',
          value: String(count),
          tone: urgent ? 'danger' : count > 0 ? 'warn' : 'ok',
        };
      }
      case 'git-timeline': {
        const shortBranch = (git.branch || 'main').split('/').pop() || 'main';
        const trimmed = shortBranch.length > 10 ? `${shortBranch.slice(0, 9)}…` : shortBranch;
        return {
          label: 'Git',
          value: trimmed,
          ...(git.changedCount > 0 ? { suffix: `*${git.changedCount}` } : {}),
          tone: git.changedCount > 0 ? 'warn' : git.ahead > 0 ? 'accent' : 'ok',
        };
      }
      case 'quick-notes': {
        const openCount = quickNotes.counts.open;
        const activeCount = quickNotes.counts.investigating;
        const suggestedCount = quickNotes.counts.suggested;
        const tone: ModTone =
          activeCount > 0 ? 'warn' : suggestedCount > 0 ? 'ok' : openCount > 0 ? 'accent' : 'neutral';
        const tooltip =
          locale === 'es'
            ? `${localizedTitle} · ${openCount} pendientes · ${suggestedCount} sugeridas`
            : `${localizedTitle} · ${openCount} open · ${suggestedCount} suggested`;
        return {
          label: locale === 'es' ? 'Notas' : 'Ideas',
          value: String(openCount),
          ...(suggestedCount > 0 ? { suffix: `✦${suggestedCount}` } : {}),
          tooltip,
          tone,
        };
      }
      case 'kitespace-slots': {
        const status = kiteSpaceSlots.status;
        const isKiteSpace = status?.activeBackend === 'kite_space';
        const warm = status?.poolStatus?.warm ?? status?.probe?.warmSlots ?? 0;
        const leased = status?.poolStatus?.leased ?? 0;
        const dirty = status?.poolStatus?.dirty ?? 0;
        const tone: ModTone = kiteSpaceSlots.error
          ? 'danger'
          : dirty > 0
            ? 'warn'
            : isKiteSpace
              ? 'ok'
              : 'neutral';
        const backendLabel = isKiteSpace ? 'KiteSpace' : 'Native Git';
        const tooltip =
          locale === 'es'
            ? `${localizedTitle} · ${backendLabel} · ${warm} warm / ${leased} en uso / ${dirty} sucios`
            : `${localizedTitle} · ${backendLabel} · ${warm} warm / ${leased} leased / ${dirty} dirty`;
        return {
          label: isKiteSpace ? 'Space' : 'Git',
          value: `${warm}w/${leased}l`,
          ...(dirty > 0 ? { suffix: `${dirty}d` } : {}),
          tooltip,
          tone,
        };
      }
      case 'peer-radar-mini': {
        const radar = peerRadarMini.radar;
        const peerCount = radar?.peers.length ?? 0;
        const overlapCount = radar?.overlaps.length ?? 0;
        const hasConflictLikely = Boolean(
          radar?.overlaps.some(
            (alert) => alert.severity === 'conflict_likely' || alert.symbolConflicts.length > 0
          )
        );
        const hasAdvisory = Boolean(
          radar?.overlaps.some((alert) => alert.severity === 'advisory') ||
            radar?.peers.some((peer) => peer.overlapWarning)
        );
        const tone: ModTone = hasConflictLikely
          ? 'danger'
          : hasAdvisory
            ? 'warn'
            : peerCount > 0 || radar?.activeBackend === 'kite_space'
              ? 'ok'
              : 'neutral';
        const estimatedTokens = radar?.estimatedTokens ?? 0;
        const tooltip =
          locale === 'es'
            ? `${localizedTitle} · ${peerCount} txs · ${overlapCount} solapamientos${estimatedTokens > 0 ? ` (~${estimatedTokens} tok)` : ''}`
            : `${localizedTitle} · ${peerCount} txs · ${overlapCount} overlaps${estimatedTokens > 0 ? ` (~${estimatedTokens} tok)` : ''}`;
        return {
          label: locale === 'es' ? 'Pares' : 'Peers',
          value: `${peerCount}tx`,
          ...(overlapCount > 0
            ? { suffix: `${overlapCount}!` }
            : estimatedTokens > 0
              ? { suffix: `~${estimatedTokens}t` }
              : {}),
          tooltip,
          tone,
        };
      }
      case 'kitespace-bridge': {
        const backend = kiteSpaceBridge.backendStatus;
        const isKiteSpace = backend?.activeBackend === 'kite_space';
        const warm = backend?.poolStatus?.warm ?? backend?.probe?.warmSlots ?? 0;
        const leased = backend?.poolStatus?.leased ?? 0;
        const dirty = backend?.poolStatus?.dirty ?? 0;
        const broken = backend?.poolStatus?.broken ?? 0;
        const ctxOnline = kiteSpaceBridge.ctxOnline;
        const totals =
          kiteSpaceBridge.contextView?.session && kiteSpaceBridge.contextView.session.requests > 0
            ? kiteSpaceBridge.contextView.session
            : kiteSpaceBridge.contextView?.lifetime ?? kiteSpaceBridge.contextView?.session ?? null;
        const savedPct = Math.round(totals?.savingsPercent ?? 0);
        const cacheHitPct = Math.round(
          totals?.cacheHitRate ?? kiteSpaceBridge.contextView?.cacheLedger?.cacheHitPct ?? 0
        );
        const tone: ModTone =
          broken > 0
            ? 'danger'
            : !ctxOnline || dirty > 0
              ? 'warn'
              : isKiteSpace
                ? 'ok'
                : 'accent';
        const tooltip =
          locale === 'es'
            ? `${localizedTitle} · ${warm}w/${leased}l · kite-ctx ${ctxOnline ? `en línea (-${savedPct}%, caché ${cacheHitPct}%)` : 'desconectado'}`
            : `${localizedTitle} · ${warm}w/${leased}l · kite-ctx ${ctxOnline ? `online (-${savedPct}%, cache ${cacheHitPct}%)` : 'offline'}`;
        return {
          label: locale === 'es' ? 'Pulso' : 'Pulse',
          value: `${warm}w/${leased}l`,
          suffix: ctxOnline ? (savedPct > 0 ? `-${savedPct}%` : `${cacheHitPct}%`) : 'off',
          tooltip,
          tone,
        };
      }
      default:
        return {
          label: localizedTitle,
          value: '',
          tone: 'accent',
        };
    }
  }, [
    asks,
    context.occupancyPct,
    context.savedPct,
    git.ahead,
    git.branch,
    git.changedCount,
    kiteSpaceBridge.backendStatus,
    kiteSpaceBridge.contextView,
    kiteSpaceBridge.ctxOnline,
    kiteSpaceSlots.error,
    kiteSpaceSlots.status,
    locale,
    localizedTitle,
    mcp.errorCount,
    mcp.needsConfigCount,
    mcp.readyCount,
    mcp.servers,
    mcp.totalCount,
    mod.manifest,
    peerRadarMini.radar,
    ports,
    quickNotes.counts.investigating,
    quickNotes.counts.open,
    quickNotes.counts.suggested,
    session.activeThreadId,
    threads,
    timerState,
  ]);

  const statusBarStyle: React.CSSProperties | undefined =
    surface === 'status-bar'
      ? {
          height: '20px',
          minHeight: '20px',
          padding: '0 6px',
          borderRadius: 'var(--vl-radius-xs, 4px)',
          border: 'none',
          background: expanded ? 'var(--hover-fill)' : 'transparent',
          boxShadow: 'none',
        }
      : undefined;

  return (
    <button
      ref={buttonRef}
      type="button"
      className="titlebar-mod-pill"
      data-testid={`titlebar-mod-pill-${mod.manifest.id}`}
      data-tone={summary.tone}
      data-surface={surface}
      aria-expanded={expanded}
      aria-haspopup="dialog"
      title={summary.tooltip ?? `${localizedTitle}${summary.value ? ` · ${summary.value}` : ''}`}
      style={statusBarStyle}
      onClick={() => {
        const rect = buttonRef.current?.getBoundingClientRect();
        if (rect) onToggle(mod.manifest.id, rect);
      }}
    >
      <span className="titlebar-mod-pill__dot" aria-hidden="true" />
      <span className="titlebar-mod-pill__icon" aria-hidden="true">
        <Icon size={12} />
      </span>
      <span className="titlebar-mod-pill__label">{summary.label}</span>
      {summary.value && <span className="titlebar-mod-pill__value">{summary.value}</span>}
      {summary.suffix && <span className="titlebar-mod-pill__suffix">{summary.suffix}</span>}
    </button>
  );
};

export const TitleBarModPills: React.FC<TitleBarModPillsProps> = ({
  workspaceId = null,
  threadId = null,
  onAction,
  onOpenFile,
  placement = 'bottom',
  surface = 'default',
}) => {
  const { locale } = useMessages(rightDockChromeMessages);
  const [mods, setMods] = useState<ActiveRegionMod[]>(() => getActiveModsForSlot('titlebar.pill'));
  const [, setRendererTick] = useState(0);
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1366
  );
  const [activePopover, setActivePopover] = useState<
    | { kind: 'mod'; modId: string; rect: DOMRect }
    | { kind: 'overflow'; rect: DOMRect }
    | null
  >(null);

  const popoverRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const overflowBtnRef = useRef<HTMLButtonElement>(null);
  const runtimeData = useLegacyModRuntimeData();

  const refreshActivePills = useCallback(() => {
    setMods(getActiveModsForSlot('titlebar.pill'));
  }, []);

  useEffect(() => {
    refreshActivePills();
    if (typeof window === 'undefined') return undefined;
    const onRuntimeChange = () => refreshActivePills();
    const onRendererChange = () => setRendererTick((v) => v + 1);
    const onResize = () => setViewportWidth(window.innerWidth);

    window.addEventListener(REGION_MODS_CHANGED_EVENT, onRuntimeChange);
    window.addEventListener(MOD_REGISTRY_CHANGED_EVENT, onRuntimeChange);
    window.addEventListener(MOD_RENDERER_REGISTRY_CHANGED_EVENT, onRendererChange);
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener(REGION_MODS_CHANGED_EVENT, onRuntimeChange);
      window.removeEventListener(MOD_REGISTRY_CHANGED_EVENT, onRuntimeChange);
      window.removeEventListener(MOD_RENDERER_REGISTRY_CHANGED_EVENT, onRendererChange);
      window.removeEventListener('resize', onResize);
    };
  }, [refreshActivePills]);

  // Close popover if active mod was disabled/uninstalled
  useEffect(() => {
    if (activePopover?.kind === 'mod') {
      const stillPresent = mods.some((m) => m.manifest.id === activePopover.modId);
      if (!stillPresent) setActivePopover(null);
    }
  }, [activePopover, mods]);

  // Escape & outside-click dismissal
  useEffect(() => {
    if (!activePopover) return undefined;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setActivePopover(null);
      }
    };
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (popoverRef.current?.contains(target)) return;
      if (containerRef.current?.contains(target)) return;
      // Preserve popover if user is interacting with a nested modal dialog (e.g. AddCustomMcpModal).
      if (target.closest('[data-testid="add-custom-mcp-modal"], [data-testid="plugin-setup-modal"]')) {
        return;
      }
      setActivePopover(null);
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('mousedown', onMouseDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mousedown', onMouseDown);
    };
  }, [activePopover]);

  const maxVisible = getMaxVisiblePills(viewportWidth);
  const visibleMods = mods.slice(0, maxVisible);
  const overflowMods = mods.slice(maxVisible);

  const handleToggleMod = useCallback((modId: string, rect: DOMRect) => {
    setActivePopover((prev) =>
      prev?.kind === 'mod' && prev.modId === modId ? null : { kind: 'mod', modId, rect }
    );
  }, []);

  const handleToggleOverflow = useCallback(() => {
    const rect = overflowBtnRef.current?.getBoundingClientRect();
    if (!rect) return;
    setActivePopover((prev) => (prev?.kind === 'overflow' ? null : { kind: 'overflow', rect }));
  }, []);

  const handleLegacyAction = useCallback(
    (action: ModWidgetAction) => {
      if (onAction) {
        onAction(action);
        return;
      }
      dispatchModIntent(action, { explicitUserGesture: true });
    },
    [onAction]
  );

  const handleIntent = useCallback(
    (intent: ModIntent, opts?: { explicitUserGesture?: boolean }) => {
      dispatchModIntent(intent, {
        explicitUserGesture: opts?.explicitUserGesture ?? true,
        onLegacyAction: handleLegacyAction,
      });
    },
    [handleLegacyAction]
  );

  if (mods.length === 0) return null;

  const activeModEntry =
    activePopover?.kind === 'mod'
      ? mods.find((m) => m.manifest.id === activePopover.modId) ?? null
      : null;

  const computePopoverStyle = (rect: DOMRect, widthPx: number): React.CSSProperties => {
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1366;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 840;
    const maxHorizontal = Math.max(12, vw - widthPx - 12);
    const useLeft = placement === 'top' && rect.left < vw / 2;
    const horizontalStyle: React.CSSProperties = useLeft
      ? { left: `${Math.max(12, Math.min(Math.round(rect.left), maxHorizontal))}px` }
      : { right: `${Math.max(12, Math.min(Math.round(vw - rect.right), maxHorizontal))}px` };

    if (placement === 'top') {
      return {
        ...horizontalStyle,
        bottom: `${Math.max(32, Math.round(vh - rect.top + 6))}px`,
        maxHeight: 'calc(100vh - 72px)',
        transformOrigin: useLeft ? 'bottom left' : 'bottom right',
      };
    }

    return {
      ...horizontalStyle,
      top: `${Math.round(rect.bottom + 6)}px`,
      transformOrigin: 'top right',
    };
  };

  const renderPopoverPortal = () => {
    if (!activePopover || typeof document === 'undefined') return null;

    if (activePopover.kind === 'overflow') {
      return createPortal(
        <div
          ref={popoverRef}
          role="dialog"
          aria-label={locale === 'es' ? 'Más mini mods' : 'More mini mods'}
          className="titlebar-mod-popover titlebar-mod-popover--overflow"
          data-testid="titlebar-mod-overflow-popover"
          data-placement={placement}
          style={computePopoverStyle(activePopover.rect, 240)}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="titlebar-mod-overflow-list">
            {overflowMods.map((mod) => {
              const Icon = getModIconComponent(mod.manifest.iconName);
              const title = getLocalizedModName(mod.manifest.id, mod.manifest.name, locale);
              return (
                <button
                  key={mod.manifest.id}
                  type="button"
                  className="titlebar-mod-overflow-row"
                  data-testid={`titlebar-mod-overflow-item-${mod.manifest.id}`}
                  onClick={() =>
                    setActivePopover({ kind: 'mod', modId: mod.manifest.id, rect: activePopover.rect })
                  }
                >
                  <span className="titlebar-mod-overflow-row__left">
                    <Icon size={13} aria-hidden="true" />
                    <span>{title}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </div>,
        document.body
      );
    }

    if (!activeModEntry) return null;
    const { manifest } = activeModEntry;
    const localizedName = getLocalizedModName(manifest.id, manifest.name, locale);
    const Icon = getModIconComponent(manifest.iconName);
    const RegisteredRenderer = resolveModRendererComponent(manifest.id);
    const config = getModConfig(manifest.id, manifest, workspaceId);
    const canOpenInDock = modAllowsDock(manifest);

    return createPortal(
      <div
        ref={popoverRef}
        role="dialog"
        aria-label={localizedName}
        className="titlebar-mod-popover"
        data-testid={`titlebar-mod-popover-${manifest.id}`}
        data-placement={placement}
        style={computePopoverStyle(activePopover.rect, 332)}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="titlebar-mod-popover__header">
          <div className="titlebar-mod-popover__identity">
            <span className="titlebar-mod-popover__emblem" aria-hidden="true">
              <Icon size={14} />
            </span>
            <h3 className="titlebar-mod-popover__title">{localizedName}</h3>
          </div>
          <div className="titlebar-mod-popover__actions">
            {canOpenInDock && (
              <button
                type="button"
                className="titlebar-mod-popover__icon-btn"
                title={locale === 'es' ? 'Abrir en el Dock' : 'Open in Dock'}
                aria-label={locale === 'es' ? 'Abrir en el Dock' : 'Open in Dock'}
                onClick={() => {
                  setActivePopover(null);
                  openInstalledModInDock(manifest.id);
                }}
              >
                <ExternalLink size={13} aria-hidden="true" />
              </button>
            )}
            <button
              type="button"
              className="titlebar-mod-popover__icon-btn"
              title={locale === 'es' ? 'Cerrar' : 'Close'}
              aria-label={locale === 'es' ? 'Cerrar' : 'Close'}
              data-testid="titlebar-mod-popover-close"
              onClick={() => setActivePopover(null)}
            >
              <X size={13} aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className="titlebar-mod-popover__body scroll-quiet">
          {RegisteredRenderer ? (
            <Suspense fallback={null}>
              <RegisteredRenderer
                manifest={manifest}
                region="right-dock"
                slot="titlebar.pill"
                data={runtimeData}
                config={config}
                workspaceId={workspaceId}
                threadId={threadId}
                onAction={handleLegacyAction}
                onIntent={handleIntent}
                onOpenFile={onOpenFile}
                onOpenInDock={
                  canOpenInDock
                    ? () => {
                        setActivePopover(null);
                        openInstalledModInDock(manifest.id);
                      }
                    : undefined
                }
              />
            </Suspense>
          ) : (
            <DeclarativeModRenderer
              manifest={manifest}
              region="right-dock"
              slot="titlebar.pill"
              data={runtimeData}
              config={config}
              onAction={handleLegacyAction}
            />
          )}
        </div>
      </div>,
      document.body
    );
  };

  const overflowStatusBarStyle: React.CSSProperties | undefined =
    surface === 'status-bar'
      ? {
          height: '20px',
          minHeight: '20px',
          padding: '0 6px',
          borderRadius: 'var(--vl-radius-xs, 4px)',
          border: 'none',
          background: activePopover?.kind === 'overflow' ? 'var(--hover-fill)' : 'transparent',
          boxShadow: 'none',
        }
      : undefined;

  return (
    <div
      ref={containerRef}
      className="titlebar-mod-pills"
      data-testid="titlebar-mod-pills"
      data-surface={surface}
      role="group"
      aria-label={locale === 'es' ? 'Mini mods en barra superior' : 'TitleBar mini mods'}
    >
      {visibleMods.map((mod) => (
        <TitleBarPillButton
          key={mod.manifest.id}
          mod={mod}
          locale={locale}
          expanded={activePopover?.kind === 'mod' && activePopover.modId === mod.manifest.id}
          surface={surface}
          onToggle={handleToggleMod}
        />
      ))}

      {overflowMods.length > 0 && (
        <button
          ref={overflowBtnRef}
          type="button"
          className="titlebar-mod-pill titlebar-mod-pill--overflow"
          data-testid="titlebar-mod-pills-overflow"
          data-surface={surface}
          aria-expanded={activePopover?.kind === 'overflow'}
          aria-haspopup="dialog"
          title={locale === 'es' ? `${overflowMods.length} mini mods más` : `${overflowMods.length} more mini mods`}
          style={overflowStatusBarStyle}
          onClick={handleToggleOverflow}
        >
          +{overflowMods.length}
        </button>
      )}

      {renderPopoverPortal()}
    </div>
  );
};
