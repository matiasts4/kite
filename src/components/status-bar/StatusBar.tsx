import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Bell, LayoutGrid } from 'lucide-react';
import type { ModWidgetAction } from '../../lib/mods/modTypes';
import type { ModRuntimeDataContext } from '../mods/DeclarativeModRenderer';
import { SidebarFooter } from '../sidebar/SidebarFooter';
import { SystemResourceBadge } from '../telemetry/SystemResourceBadge';
import { AgentUpdatesBadge } from '../updates/AgentUpdatesBadge';
import { StatusBarContextRing, type StatusBarContextRingProps } from './StatusBarContextRing';
import { StatusBarHostSegment } from './StatusBarHostSegment';
import { StatusBarModsStrip } from './StatusBarModsStrip';
import { StatusBarQuotaStrip } from './StatusBarQuotaStrip';
import { StatusBarVisibilityMenu } from './StatusBarVisibilityMenu';
import { useStatusBarPrefs, type StatusBarPrefs } from './statusBarPrefs';
import '../zedFloat.css';
import './status-bar.css';

export interface StatusBarAccountControls {
  accountName?: string;
  appearance: 'dark' | 'light';
  onToggleAppearance: () => void;
  onOpenSettings: () => void;
  onOpenCommandPalette?: () => void;
  runningAgentsCount?: number;
}

export interface StatusBarProps {
  platform?: 'windows' | 'macos' | 'linux';
  accountControls?: StatusBarAccountControls;
  operatorVisible?: boolean;
  onToggleOperator?: () => void;
  unreadCount?: number;
  onOpenNotifications?: (anchorRect?: DOMRect) => void;
  activeSessionTitle?: string | null;
  activeEngine?: string | null;
  workspaceId?: string | null;
  threadId?: string | null;
  effectiveMode?: 'code' | 'chat';
  activeLayoutId?: string;
  activeLayoutName?: string;
  modRuntimeData?: ModRuntimeDataContext;
  contextUsage?: StatusBarContextRingProps['breakdown'];
  onCompactContext?: () => void;
  onModAction?: (action: ModWidgetAction) => void;
  onOpenFile?: (relativePath: string, line?: number) => void;
  onOpenUsage?: () => void;
  onOpenHosts?: () => void;
  onOpenRemoteNodes?: () => void;
  onOpenLayoutSettings?: () => void;
  /** Optional explicit left-sidebar offset (px) for aligning the mods cluster with the center column. */
  sidebarOffsetPx?: number;
  className?: string;
}

function resolveSidebarOffsetFromDom(root: HTMLElement | null): number {
  if (typeof document === 'undefined') return 0;
  const shell =
    root?.parentElement?.querySelector(':scope > .workspace-shell') ??
    document.querySelector('.workspace-shell');
  if (!shell || shell.classList.contains('workspace-shell--sidebar-hidden')) {
    return 0;
  }
  const sidebar = shell.querySelector(':scope > .sidebar') as HTMLElement | null;
  if (!sidebar || sidebar.dataset.sidebarPosition === 'right') {
    return 0;
  }
  const rectWidth = Math.round(sidebar.getBoundingClientRect().width);
  if (sidebar.dataset.sidebarMode === 'icon-rail') {
    return rectWidth > 0 ? rectWidth : 52;
  }
  if (rectWidth > 0) return rectWidth;
  const inlineWidth = Number.parseFloat(
    sidebar.style.getPropertyValue('--sidebar-width') || sidebar.style.width || ''
  );
  return Number.isFinite(inlineWidth) && inlineWidth > 0 ? Math.round(inlineWidth) : 252;
}

export const StatusBar: React.FC<StatusBarProps> = React.memo(({
  platform = 'windows',
  accountControls,
  operatorVisible = false,
  onToggleOperator,
  unreadCount = 0,
  onOpenNotifications,
  activeSessionTitle = null,
  activeEngine = null,
  workspaceId = null,
  threadId = null,
  effectiveMode = 'chat',
  activeLayoutId = 'default',
  activeLayoutName = 'Default',
  modRuntimeData,
  contextUsage,
  onCompactContext,
  onModAction,
  onOpenFile,
  onOpenUsage,
  onOpenHosts,
  onOpenRemoteNodes,
  onOpenLayoutSettings,
  sidebarOffsetPx,
  className = '',
}) => {
  const [prefs, updatePrefs] = useStatusBarPrefs();
  const [menuPosition, setMenuPosition] = useState<{ x: number; y: number } | null>(null);
  const footerRef = useRef<HTMLElement | null>(null);
  const [observedSidebarOffsetPx, setObservedSidebarOffsetPx] = useState<number>(0);
  const lastAppliedOffsetRef = useRef<number>(-1);

  useEffect(() => {
    if (typeof sidebarOffsetPx === 'number') {
      const clamped = Math.max(0, Math.round(sidebarOffsetPx));
      lastAppliedOffsetRef.current = clamped;
      setObservedSidebarOffsetPx(clamped);
      return undefined;
    }
    if (typeof document === 'undefined') return undefined;

    const footerEl = footerRef.current;
    const shellEl =
      footerEl?.parentElement?.querySelector(':scope > .workspace-shell') ??
      document.querySelector('.workspace-shell');

    let resizeObserver: ResizeObserver | null = null;
    let sidebarAttrObserver: MutationObserver | null = null;
    let observedSidebar: HTMLElement | null = null;

    const applyOffset = (nextOffset: number) => {
      if (lastAppliedOffsetRef.current === nextOffset) return;
      lastAppliedOffsetRef.current = nextOffset;
      setObservedSidebarOffsetPx(nextOffset);
    };

    const syncSidebarOffset = () => {
      const currentSidebar =
        (shellEl?.querySelector(':scope > .sidebar') as HTMLElement | null) ?? null;
      if (currentSidebar !== observedSidebar) {
        resizeObserver?.disconnect();
        resizeObserver = null;
        sidebarAttrObserver?.disconnect();
        sidebarAttrObserver = null;
        observedSidebar = currentSidebar;
        if (observedSidebar) {
          if (typeof ResizeObserver !== 'undefined') {
            resizeObserver = new ResizeObserver(() => {
              applyOffset(resolveSidebarOffsetFromDom(footerEl));
            });
            resizeObserver.observe(observedSidebar);
          }
          if (typeof MutationObserver !== 'undefined') {
            sidebarAttrObserver = new MutationObserver(() => {
              applyOffset(resolveSidebarOffsetFromDom(footerEl));
            });
            sidebarAttrObserver.observe(observedSidebar, {
              subtree: false,
              childList: false,
              attributes: true,
              attributeFilter: ['class', 'style', 'data-sidebar-position', 'data-sidebar-mode'],
            });
          }
        }
      }
      applyOffset(resolveSidebarOffsetFromDom(footerEl));
    };

    syncSidebarOffset();

    const shellMutationObserver =
      shellEl && typeof MutationObserver !== 'undefined'
        ? new MutationObserver(syncSidebarOffset)
        : null;
    if (shellEl && shellMutationObserver) {
      shellMutationObserver.observe(shellEl, {
        childList: false,
        subtree: false,
        attributes: true,
        attributeFilter: ['class'],
      });
    }

    return () => {
      shellMutationObserver?.disconnect();
      sidebarAttrObserver?.disconnect();
      resizeObserver?.disconnect();
    };
  }, [sidebarOffsetPx]);

  const resolvedSidebarOffsetPx =
    typeof sidebarOffsetPx === 'number'
      ? Math.max(0, Math.round(sidebarOffsetPx))
      : observedSidebarOffsetPx;

  useEffect(() => {
    if (typeof document === 'undefined') return undefined;
    document.documentElement.dataset.statusbarVisible = prefs.visible ? 'true' : 'false';
    return () => {
      document.documentElement.dataset.statusbarVisible = 'false';
    };
  }, [prefs.visible]);

  const handleContextMenu = useCallback((event: React.MouseEvent<HTMLElement>) => {
    event.preventDefault();
    if (event.clientX === 0 && event.clientY === 0) {
      const rect = event.currentTarget.getBoundingClientRect();
      setMenuPosition({ x: rect.left + 12, y: rect.top });
      return;
    }
    setMenuPosition({ x: event.clientX, y: event.clientY });
  }, []);

  const handleTogglePref = useCallback(
    (key: Exclude<keyof StatusBarPrefs, 'visible'>) => {
      updatePrefs({ [key]: !prefs[key] });
    },
    [prefs, updatePrefs]
  );

  const handleHideBar = useCallback(() => {
    updatePrefs({ visible: false });
  }, [updatePrefs]);

  if (!prefs.visible) {
    return null;
  }

  const operatorShortcut = platform === 'macos' ? 'Cmd+Shift+K' : 'Ctrl+Shift+K';
  const operatorKeyShortcut = platform === 'macos' ? 'Meta+Shift+K' : 'Control+Shift+K';
  const hasRightUtilities = Boolean(onToggleOperator || onOpenNotifications);

  const showLayoutChip = Boolean(activeLayoutId && activeLayoutId !== 'default');
  const showContextRingItem = Boolean(prefs.showContextRing && contextUsage);
  const contextUsedTokens =
    contextUsage?.totalUsedTokens ??
    (contextUsage
      ? contextUsage.messages + contextUsage.tools + contextUsage.memory + contextUsage.files
      : 0);
  const contextWindowTokens = contextUsage?.windowTokens ?? 0;

  const hasBeforeHosts = showContextRingItem;
  const hasBeforeResources = hasBeforeHosts || prefs.showHosts;
  const hasBeforeLayout = hasBeforeResources || prefs.showResources;
  const hasTelemetryItems = hasBeforeLayout || showLayoutChip;
  const hasRightAfterQuotas = hasTelemetryItems || hasRightUtilities;

  const hasRightAfterMods = prefs.showQuotas || hasRightAfterQuotas;

  return (
    <footer
      ref={footerRef}
      data-testid="workspace-status-bar"
      data-active-layout={activeLayoutId}
      data-sidebar-offset={resolvedSidebarOffsetPx}
      style={
        {
          '--statusbar-sidebar-offset': `${resolvedSidebarOffsetPx}px`,
        } as React.CSSProperties
      }
      className={`kite-statusbar ${className}`.trim()}
      aria-label="Workspace status bar"
      onContextMenu={handleContextMenu}
    >
      <div className="kite-statusbar__left-cluster">
        {accountControls && (
          <SidebarFooter
            variant="status-bar"
            accountName={accountControls.accountName}
            appearance={accountControls.appearance}
            onToggleAppearance={accountControls.onToggleAppearance}
            onOpenSettings={accountControls.onOpenSettings}
            onOpenCommandPalette={accountControls.onOpenCommandPalette}
            runningAgentsCount={accountControls.runningAgentsCount}
            workspaceId={workspaceId}
            effectiveMode={effectiveMode}
            onModAction={onModAction}
          />
        )}
      </div>

      <div className="kite-statusbar__right-cluster">
        {prefs.showMods && (
          <div className="kite-statusbar__zone kite-statusbar__zone--mods" data-zone="mods">
            <StatusBarModsStrip
              workspaceId={workspaceId}
              threadId={threadId}
              effectiveMode={effectiveMode}
              data={modRuntimeData}
              onAction={onModAction}
              onOpenFile={onOpenFile}
            />
          </div>
        )}

        {prefs.showMods && hasRightAfterMods && (
          <span className="kite-statusbar__sep" aria-hidden="true" />
        )}

        {prefs.showQuotas && (
          <div className="kite-statusbar__zone kite-statusbar__zone--quotas" data-zone="quotas">
            <StatusBarQuotaStrip
              activeSessionTitle={activeSessionTitle}
              activeEngine={activeEngine}
              onOpenUsage={onOpenUsage}
            />
          </div>
        )}

        {prefs.showQuotas && hasRightAfterQuotas && (
          <span className="kite-statusbar__sep" aria-hidden="true" />
        )}

        {hasTelemetryItems && (
          <div
            className="kite-statusbar__zone kite-statusbar__zone--telemetry"
            data-zone="telemetry"
          >
            {showContextRingItem && contextUsage && (
              <StatusBarContextRing
                usedTokens={contextUsedTokens}
                contextWindowTokens={contextWindowTokens}
                breakdown={contextUsage}
                autoCompactAtTokens={contextUsage.autoCompactAtTokens}
                savedTokens={contextUsage.sessionSavedTokens}
                foldCount={contextUsage.foldCount}
                placement="top"
                onCompact={onCompactContext}
              />
            )}

            {prefs.showHosts && (
              <>
                {hasBeforeHosts && <span className="kite-statusbar__sep" aria-hidden="true" />}
                <StatusBarHostSegment
                  onOpenHosts={onOpenHosts}
                  onOpenRemoteNodes={onOpenRemoteNodes}
                />
              </>
            )}

            {prefs.showResources && (
              <>
                {hasBeforeResources && <span className="kite-statusbar__sep" aria-hidden="true" />}
                <SystemResourceBadge placement="top" surface="status-bar" />
              </>
            )}

            {showLayoutChip && (
              <>
                {hasBeforeLayout && <span className="kite-statusbar__sep" aria-hidden="true" />}
                <button
                  type="button"
                  className="kite-statusbar-btn kite-statusbar-layout-chip"
                  data-testid="workspace-status-bar-layout-pill"
                  title={`Active layout: ${activeLayoutName}`}
                  aria-label={`Active layout: ${activeLayoutName}`}
                  onClick={() => {
                    if (onOpenLayoutSettings) {
                      onOpenLayoutSettings();
                    } else {
                      onModAction?.('settings.open:customizations');
                    }
                  }}
                >
                  <LayoutGrid size={11} aria-hidden="true" />
                  <span>{activeLayoutName}</span>
                </button>
              </>
            )}
          </div>
        )}

        {hasTelemetryItems && hasRightUtilities && (
          <span className="kite-statusbar__sep" aria-hidden="true" />
        )}

        {hasRightUtilities && (
          <div
            className="kite-statusbar__zone kite-statusbar__zone--utilities"
            data-zone="utilities"
          >
            {onToggleOperator && (
              <button
                type="button"
                className={`kite-statusbar-btn kite-statusbar-operator-btn zed-toggle-button${
                  operatorVisible ? ' kite-statusbar-btn--active zed-toggle-button--active' : ''
                }`}
                data-testid="operator-toggle"
                aria-label="Voice & Operations Assistant"
                aria-pressed={operatorVisible}
                aria-keyshortcuts={operatorKeyShortcut}
                title={`Voice & Operations Assistant (${operatorShortcut})`}
                onClick={onToggleOperator}
              >
                <span
                  className="zed-mini-orb"
                  data-active={operatorVisible ? 'true' : 'false'}
                  aria-hidden="true"
                />
                <span className="kite-statusbar-operator-btn__label" aria-hidden="true">
                  Argos
                </span>
              </button>
            )}

            {onOpenNotifications && (
              <button
                type="button"
                className={`kite-statusbar-btn kite-statusbar-notif-btn notification-bell${
                  unreadCount > 0 ? ' kite-statusbar-btn--active notification-bell--active' : ''
                }`}
                data-testid="notification-bell"
                onClick={(e) => {
                  onOpenNotifications(e.currentTarget.getBoundingClientRect());
                }}
                title={unreadCount > 0 ? `${unreadCount} unread notifications` : 'Notifications'}
                aria-label={
                  unreadCount > 0 ? `Notifications, ${unreadCount} unread` : 'Notifications'
                }
                aria-haspopup="dialog"
              >
                <Bell
                  size={12}
                  strokeWidth={1.8}
                  fill={unreadCount > 0 ? 'currentColor' : 'none'}
                  aria-hidden="true"
                />
                {unreadCount > 0 && (
                  <span
                    className="kite-statusbar-notif-badge notification-bell__badge"
                    data-testid="notification-bell-badge"
                    aria-hidden="true"
                  >
                    {unreadCount > 9 ? '9+' : unreadCount}
                  </span>
                )}
              </button>
            )}
          </div>
        )}

        {prefs.showUpdates && (
          <div className="kite-statusbar__zone kite-statusbar__zone--updates" data-zone="updates">
            <AgentUpdatesBadge placement="top" surface="status-bar" />
          </div>
        )}
      </div>

      <StatusBarVisibilityMenu
        position={menuPosition}
        prefs={prefs}
        onTogglePref={handleTogglePref}
        onHideBar={handleHideBar}
        onClose={() => setMenuPosition(null)}
      />
    </footer>
  );
});
StatusBar.displayName = 'StatusBar';
