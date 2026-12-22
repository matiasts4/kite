import React, { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import { Columns, FileDiff, FolderKanban, Radar, Search } from 'lucide-react';
import { usePresence } from '../../motion/usePresence';
import { MOTION_EXIT_MS } from '../../motion/contract';
import { surfaceMotion } from '../../motion/standard/surfaces';
import { SunIcon, MoonIcon, SettingsIcon } from './sidebarIcons';
import type { ContextMenuState } from './types';
import { UpdateDetailCard, UpdateCircularButton } from './UpdatePill';
import { useAppUpdater } from '../../hooks/useAppUpdater';
import { useMessages } from '../../lib/i18n/react';
import { sidebarNavigationMessages } from '../../lib/i18n/messages/sidebarNavigation';
import { useEffectiveLayoutStructure } from '../../lib/templates/useSurfaceSlot';
import type { ModWidgetAction } from '../../lib/mods/modTypes';
import { SidebarFooterSlot } from '../mods/SidebarFooterSlot';
import {
  OPEN_WORKSPACE_STAGE_EVENT,
  getWorkspaceStageDefinition,
  isCustomWorkspaceStageId,
  openWorkspaceStage,
  type CustomWorkspaceStageId,
  type OpenWorkspaceStageEventDetail,
  type WorkspaceStageId,
} from '../../lib/stages/stageRegistry';
import './sidebar-pro.css';
import './sidebar-layout-modes.css';

export const WORKSPACE_STAGE_SYNCED_EVENT = 'kite:workspace-stage-synced';

function readDocumentSyncedWorkspaceStage(fallback: WorkspaceStageId): WorkspaceStageId {
  if (typeof document === 'undefined') return fallback;
  const raw = document.documentElement.getAttribute('data-active-workspace-stage');
  if (raw === 'default' || isCustomWorkspaceStageId(raw)) {
    return raw;
  }
  return fallback;
}

export interface SidebarFooterProps {
  accountName?: string;
  /** @deprecated Plans and credits are no longer displayed in the sidebar */
  accountTier?: string;
  /** @deprecated Plans and credits are no longer displayed in the sidebar */
  accountTierPaid?: boolean;
  /** @deprecated Plans and credits are no longer displayed in the sidebar */
  creditsLabel?: string;
  appearance: 'dark' | 'light';
  onToggleAppearance: () => void;
  onOpenSettings: () => void;
  onOpenRemoteSettings?: () => void;
  onOpenCommandPalette?: () => void;
  runningAgentsCount?: number;
  workspaceId?: string | null;
  effectiveMode?: 'code' | 'chat';
  onModAction?: (action: ModWidgetAction) => void;
  activeWorkspaceStage?: WorkspaceStageId;
  onReturnToStageHome?: (stageId: CustomWorkspaceStageId) => void;
  variant?: 'sidebar' | 'status-bar';
}

function useDocumentStatusBarVisible(): boolean {
  const read = () =>
    typeof document !== 'undefined' &&
    document.documentElement.dataset.statusbarVisible === 'true';
  const [visible, setVisible] = useState<boolean>(read);

  useEffect(() => {
    if (typeof document === 'undefined') return undefined;
    const sync = () => setVisible(read());
    sync();
    if (typeof MutationObserver === 'undefined') return undefined;
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-statusbar-visible'],
    });
    return () => observer.disconnect();
  }, []);

  return visible;
}

export const SidebarFooter: React.FC<SidebarFooterProps> = ({
  accountName,
  appearance,
  onToggleAppearance,
  onOpenSettings,
  onOpenCommandPalette,
  runningAgentsCount = 0,
  workspaceId,
  effectiveMode,
  onModAction,
  activeWorkspaceStage,
  onReturnToStageHome,
  variant = 'sidebar',
}) => {
  const { t } = useMessages(sidebarNavigationMessages);
  const { state } = useAppUpdater();
  const [showUpdateDetails, setShowUpdateDetails] = useState(false);
  const statusBarVisible = useDocumentStatusBarVisible();
  const { stagePreset } = useEffectiveLayoutStructure();
  const [syncedStage, setSyncedStage] = useState<WorkspaceStageId>(() =>
    readDocumentSyncedWorkspaceStage(stagePreset)
  );

  useEffect(() => {
    if (activeWorkspaceStage !== undefined || typeof window === 'undefined') return;
    const syncFromDetail = (event: Event) => {
      const next = (event as CustomEvent<OpenWorkspaceStageEventDetail | undefined>).detail?.stageId;
      if (next === 'default' || isCustomWorkspaceStageId(next)) {
        setSyncedStage(next);
      }
    };
    setSyncedStage(readDocumentSyncedWorkspaceStage(stagePreset));
    window.addEventListener(OPEN_WORKSPACE_STAGE_EVENT, syncFromDetail);
    window.addEventListener(WORKSPACE_STAGE_SYNCED_EVENT, syncFromDetail);
    return () => {
      window.removeEventListener(OPEN_WORKSPACE_STAGE_EVENT, syncFromDetail);
      window.removeEventListener(WORKSPACE_STAGE_SYNCED_EVENT, syncFromDetail);
    };
  }, [activeWorkspaceStage, stagePreset]);

  // Auto-expand details card when an update is available or ready, collapse on idle/uptodate
  useEffect(() => {
    if (state.status === 'available' || state.status === 'ready') {
      setShowUpdateDetails(true);
    } else if (state.status === 'idle' || state.status === 'uptodate' || state.status === 'error') {
      setShowUpdateDetails(false);
    }
  }, [state.status]);

  const effectiveActiveStage = activeWorkspaceStage ?? syncedStage;
  const stageHomeDef =
    isCustomWorkspaceStageId(stagePreset) && effectiveActiveStage !== stagePreset
      ? getWorkspaceStageDefinition(stagePreset)
      : null;

  const commandShortcut =
    typeof navigator !== 'undefined' && /Mac OS X|Macintosh/i.test(navigator.userAgent)
      ? '⌘K'
      : 'Ctrl+K';

  const isStatusBarVariant = variant === 'status-bar';
  const showAccountRow = isStatusBarVariant || !statusBarVisible;

  if (!isStatusBarVariant && !showAccountRow && !stageHomeDef) {
    return null;
  }

  const updateCard = (
    <UpdateDetailCard
      isOpen={showUpdateDetails}
      onClose={() => setShowUpdateDetails(false)}
    />
  );

  const accountRow = showAccountRow ? (
    <div className="account-row">
      <button
        aria-label={t('accountAria')}
        className="account-row__identity"
        onClick={onOpenSettings}
        title={
          accountName
            ? t('accountSettingsNamedTitle', { name: accountName })
            : t('accountSettingsTitle')
        }
        type="button"
      >
        <span className="account-row__avatar-wrap">
          <span aria-hidden="true" className="account-row__avatar">
            {accountName ? accountName.trim().charAt(0).toUpperCase() : 'K'}
          </span>
          <span
            aria-hidden="true"
            className="account-row__online-dot"
            data-testid="sidebar-online-dot"
          />
        </span>
        <span className="account-row__copy">
          <span className="account-row__name">
            {accountName || 'Kite'}
          </span>
        </span>
      </button>

      <div className="sidebar-footer__actions">
        {runningAgentsCount > 0 && (
          <span
            className="sidebar-footer__running-pill"
            data-testid="sidebar-footer-running"
            title={t('runningCountLabel', { count: runningAgentsCount })}
          >
            <span aria-hidden="true" className="sidebar-footer__running-dot" />
            <span>{runningAgentsCount}</span>
          </span>
        )}

        <SidebarFooterSlot
          workspaceId={workspaceId}
          effectiveMode={effectiveMode}
          onAction={onModAction}
        />

        {onOpenCommandPalette && (
          <button
            aria-label={t('commandPalette')}
            className="chrome-button sidebar-footer__icon-btn"
            onClick={onOpenCommandPalette}
            title={t('commandPaletteShortcut', { shortcut: commandShortcut })}
            type="button"
          >
            <Search size={13} aria-hidden="true" />
          </button>
        )}

        {/* Circular update button */}
        <UpdateCircularButton
          onToggleDetails={() => setShowUpdateDetails((prev) => !prev)}
          isDetailsOpen={showUpdateDetails}
        />

        <button
          aria-label={appearance === 'dark' ? t('useLightTheme') : t('useDarkTheme')}
          className="chrome-button sidebar-footer__icon-btn"
          onClick={onToggleAppearance}
          title={appearance === 'dark' ? t('useLightTheme') : t('useDarkTheme')}
          type="button"
        >
          {appearance === 'dark' ? <SunIcon /> : <MoonIcon />}
        </button>

        <button
          aria-label={t('settings')}
          className="chrome-button sidebar-footer__icon-btn"
          onClick={onOpenSettings}
          title={t('settings')}
          type="button"
        >
          <SettingsIcon />
        </button>
      </div>
    </div>
  ) : null;

  if (isStatusBarVariant) {
    return (
      <div className="sidebar__footer sidebar-footer sidebar-footer--status-bar">
        {showUpdateDetails && typeof document !== 'undefined'
          ? createPortal(
              <div className="sidebar-footer__update-portal">{updateCard}</div>,
              document.body
            )
          : null}
        {accountRow}
      </div>
    );
  }

  return (
    <footer className="sidebar__footer sidebar-footer">
      {updateCard}
      {stageHomeDef && (
        <button
          type="button"
          className="sidebar-footer__stage-home-pill"
          data-testid="sidebar-stage-home-pill"
          aria-label={t('returnToStageHomeAria', { title: stageHomeDef.title })}
          title={t('returnToStageHomeTitle', { title: stageHomeDef.title })}
          onClick={() => {
            if (onReturnToStageHome) {
              onReturnToStageHome(stageHomeDef.id);
            } else {
              openWorkspaceStage(stageHomeDef.id);
            }
          }}
        >
          <span className="sidebar-footer__stage-home-left">
            {stageHomeDef.id === 'agent-board' ? (
              <Columns size={13} aria-hidden="true" />
            ) : stageHomeDef.id === 'review-studio' ? (
              <FileDiff size={13} aria-hidden="true" />
            ) : stageHomeDef.iconName === 'radar' ? (
              <Radar size={13} aria-hidden="true" />
            ) : (
              <FolderKanban size={13} aria-hidden="true" />
            )}
            <span className="sidebar-footer__stage-home-label">{stageHomeDef.title}</span>
          </span>
          <span className="sidebar-footer__stage-home-tag">{t('stageHomeTag')}</span>
        </button>
      )}
      {accountRow}
    </footer>
  );
};

export interface SidebarContextMenuProps {
  contextMenu: ContextMenuState | null;
  onClose: () => void;
}

export const SidebarContextMenu: React.FC<SidebarContextMenuProps> = ({ contextMenu, onClose }) => {
  const [heldMenu, setHeldMenu] = useState<ContextMenuState | null>(null);
  const menuPresence = usePresence(Boolean(contextMenu));

  useEffect(() => {
    if (contextMenu) setHeldMenu(contextMenu);
  }, [contextMenu]);

  if (!menuPresence.mounted || !heldMenu) return null;

  const menuWidth = 220;
  const menuEstimatedHeight = 280;
  const x = Math.min(Math.max(heldMenu.x, 8), window.innerWidth - menuWidth - 8);
  const y = Math.min(Math.max(heldMenu.y, 8), window.innerHeight - menuEstimatedHeight - 8);
  // Grow from the trigger corner even when the menu is clamped into the viewport.
  const originX = Math.max(0, heldMenu.x - x);
  const originY = Math.max(0, heldMenu.y - y);

  const menuElement = (
    <motion.div
      {...surfaceMotion('menu', { exitMs: MOTION_EXIT_MS })}
      className="ui-menu sidebar-context-menu scroll-quiet"
      role="menu"
      style={
        {
          position: 'fixed',
          left: x,
          top: y,
          zIndex: 99999,
          transformOrigin: `${originX}px ${originY}px`,
          animation: 'none',
        } as React.CSSProperties
      }
    >
      {heldMenu.header && (
        <>
          <div className="ui-menu__header" role="presentation">
            <span className="ui-menu__title">{heldMenu.header.title}</span>
            {heldMenu.header.subtitle && (
              <span className="ui-menu__subtitle">{heldMenu.header.subtitle}</span>
            )}
          </div>
          <div aria-hidden="true" className="ui-menu__rule" />
        </>
      )}

      {heldMenu.sections.map((section, secIdx) => (
        <React.Fragment key={secIdx}>
          {secIdx > 0 && <div aria-hidden="true" className="ui-menu__rule" />}
          {section.map((item) => (
            <div
              key={item.id}
              aria-disabled={item.disabled ? true : undefined}
              className={`ui-menu__row${
                item.role === 'destructive' ? ' ui-menu__row--destructive' : ''
              }${item.detail ? ' ui-menu__row--detail' : ''}`}
              onClick={() => {
                if (item.disabled) return;
                onClose();
                item.action();
              }}
              role="menuitem"
              tabIndex={-1}
            >
              {item.icon && (
                <span aria-hidden="true" className="ui-menu__icon">
                  {item.icon}
                </span>
              )}
              <span className="ui-menu__label">
                <span className="ui-menu__row-title">{item.title}</span>
                {item.detail && <span className="ui-menu__row-detail">{item.detail}</span>}
              </span>
              {item.shortcut && (
                <span aria-hidden="true" className="ui-menu__shortcut">
                  {item.shortcut}
                </span>
              )}
            </div>
          ))}
        </React.Fragment>
      ))}
    </motion.div>
  );

  return typeof document !== 'undefined' ? (
    createPortal(
      <AnimatePresence>{menuPresence.phase === 'in' && menuElement}</AnimatePresence>,
      document.body
    )
  ) : (
    menuElement
  );
};
