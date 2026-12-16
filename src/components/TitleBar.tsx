import React, { useState, useEffect, useRef } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { Bell, Copy, Minus, PanelBottom, PanelLeft, PanelRight, Square, X } from 'lucide-react';
import { springs, scale, eases } from '../motion/standard/tokens';
import { windowControls } from '../lib/ipc';
import { useEffectiveLayoutStructure } from '../lib/templates/useSurfaceSlot';
import { SubscriptionQuotaBadge } from './quota/SubscriptionQuotaBadge';
import { SystemResourceBadge } from './telemetry/SystemResourceBadge';
import { AgentUpdatesBadge } from './updates/AgentUpdatesBadge';
import { TitleBarModPills } from './mods/TitleBarModPills';
import { readQuotaPreferences, QUOTA_PREFS_CHANGED_EVENT } from '../lib/quota/quotaManager';
import { Icon } from './ui/Icon';
import './zedFloat.css';

export type TitleBarMode = 'agent' | 'code' | 'chat';

export interface TitleBarProps {
  title?: string;
  activeMode?: TitleBarMode;
  onModeChange?: (mode: TitleBarMode) => void;
  sidebarVisible?: boolean;
  onToggleSidebar?: () => void;
  sidebarPosition?: 'left' | 'right';
  browserVisible?: boolean;
  onToggleBrowser?: () => void;
  dockPosition?: 'right' | 'bottom';
  operatorVisible?: boolean;
  onToggleOperator?: () => void;
  settingsOpen?: boolean;
  unreadCount?: number;
  onOpenNotifications?: (anchorRect?: DOMRect) => void;
  onOpenUsage?: () => void;
  platform?: 'windows' | 'macos' | 'linux';
  activeSessionTitle?: string | null;
  activeEngine?: string | null;
}

const VISIBLE_MODES = ['code', 'chat'] as const;
type VisibleTitleBarMode = (typeof VISIBLE_MODES)[number];

const MODE_PILL_SPRING = {
  type: 'spring' as const,
  stiffness: 420,
  damping: 28,
  mass: 0.72,
};

interface ModeIconProps {
  active: boolean;
  reducedMotion: boolean;
  transitionTick: number;
}

const CodeModeIcon: React.FC<ModeIconProps> = ({ active, reducedMotion, transitionTick }) => (
  <svg
    width={14}
    height={14}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={1.95}
    strokeLinecap="round"
    strokeLinejoin="round"
    className="mode-toggle__svg mode-toggle__svg--code"
    data-icon="code"
    aria-hidden="true"
    focusable="false"
  >
    <motion.polyline
      key={active ? `code-chev-${transitionTick}` : 'code-chev-idle'}
      points="4 17 10 11 4 5"
      initial={active && !reducedMotion && transitionTick > 0 ? { x: -1.4, opacity: 0.7 } : false}
      animate={{ x: 0, opacity: 1 }}
      transition={{ duration: 0.28, ease: eases.out }}
    />
    <motion.line
      key={active ? `code-bar-${transitionTick}` : 'code-bar-idle'}
      x1="12"
      x2="20"
      y1="19"
      y2="19"
      initial={active && !reducedMotion && transitionTick > 0 ? { opacity: 0.25 } : false}
      animate={
        active && !reducedMotion && transitionTick > 0
          ? { opacity: [0.25, 1, 0.7, 1] }
          : { opacity: 1 }
      }
      transition={{ duration: 0.34, ease: eases.out }}
    />
  </svg>
);

const THREAD_MATRIX_CELLS = [
  { id: 'tl', x: 2.5, y: 2.5 },
  { id: 'tr', x: 9, y: 2.5 },
  { id: 'br', x: 9, y: 9 },
  { id: 'bl', x: 2.5, y: 9 },
] as const;

const ThreadModeIcon: React.FC<ModeIconProps> = ({ active, reducedMotion, transitionTick }) => (
  <svg
    width={13}
    height={13}
    viewBox="0 0 16 16"
    fill="currentColor"
    className="mode-toggle__svg mode-toggle__svg--thread"
    data-icon="thread"
    aria-hidden="true"
    focusable="false"
  >
    {THREAD_MATRIX_CELLS.map((cell, idx) => (
      <motion.rect
        key={active ? `thread-dot-${cell.id}-${transitionTick}` : `thread-dot-${cell.id}-idle`}
        className="mode-toggle__matrix-dot"
        x={cell.x}
        y={cell.y}
        width={4.5}
        height={4.5}
        rx={1.35}
        initial={active && !reducedMotion && transitionTick > 0 ? { opacity: 0.28, scale: 0.72 } : false}
        animate={
          active && !reducedMotion && transitionTick > 0
            ? { opacity: [0.28, 1, 0.9, 1], scale: [0.72, 1.12, 1] }
            : { opacity: 1, scale: 1 }
        }
        transition={{ duration: 0.34, delay: idx * 0.045, ease: eases.out }}
      />
    ))}
  </svg>
);

const MODE_DESCRIPTIONS: Record<VisibleTitleBarMode, { label: string; title: string }> = {
  code: {
    label: 'Code',
    title: 'Code mode — work in a folder, open panes, ship',
  },
  chat: {
    label: 'Thread',
    title: 'Thread mode — conversations, agents, rooms, and routines',
  },
};

export const TitleBar: React.FC<TitleBarProps> = ({
  title = 'Kite',
  activeMode = 'chat',
  onModeChange,
  sidebarVisible = true,
  onToggleSidebar,
  sidebarPosition,
  browserVisible = false,
  onToggleBrowser,
  dockPosition,
  operatorVisible = false,
  onToggleOperator,
  settingsOpen = false,
  unreadCount = 0,
  onOpenNotifications,
  onOpenUsage,
  platform = 'windows',
  activeSessionTitle = null,
  activeEngine = null,
}) => {
  const reducedMotion = Boolean(useReducedMotion());
  const layoutStructure = useEffectiveLayoutStructure();
  const resolvedSidebarPosition = sidebarPosition ?? layoutStructure.sidebarPosition;
  const resolvedDockPosition = dockPosition ?? layoutStructure.dockPosition;
  const SidebarToggleIcon = resolvedSidebarPosition === 'right' ? PanelRight : PanelLeft;
  const DockToggleIcon = resolvedDockPosition === 'bottom' ? PanelBottom : PanelRight;
  const displayMode: VisibleTitleBarMode = activeMode === 'code' ? 'code' : 'chat';
  const [transitionMeta, setTransitionMeta] = useState<{
    mode: VisibleTitleBarMode;
    dir: 'idle' | 'forward' | 'backward';
    tick: number;
  }>({
    mode: displayMode,
    dir: 'idle',
    tick: 0,
  });

  if (transitionMeta.mode !== displayMode) {
    setTransitionMeta({
      mode: displayMode,
      dir: displayMode === 'chat' ? 'forward' : 'backward',
      tick: transitionMeta.tick + 1,
    });
  }

  const [isMax, setIsMax] = useState(false);
  const [thumbReady, setThumbReady] = useState(false);
  const trackRef = useRef<HTMLFieldSetElement>(null);
  const [quotaEnabled, setQuotaEnabled] = useState(() => {
    try {
      return readQuotaPreferences().enabled;
    } catch {
      return true;
    }
  });

  useEffect(() => {
    const handler = (e: any) => {
      if (e?.detail && typeof e.detail.enabled === 'boolean') {
        setQuotaEnabled(e.detail.enabled);
      }
    };
    window.addEventListener(QUOTA_PREFS_CHANGED_EVENT, handler);
    return () => window.removeEventListener(QUOTA_PREFS_CHANGED_EVENT, handler);
  }, []);

  // Sync window maximized state across native Tauri and browser fallback
  useEffect(() => {
    let mounted = true;
    let timer: any = null;
    const checkMax = async () => {
      try {
        const val = await windowControls.isMaximized();
        if (mounted) setIsMax(val);
      } catch (_) {}
    };
    checkMax();

    const debouncedCheck = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(checkMax, 120);
    };

    window.addEventListener('resize', debouncedCheck);
    return () => {
      mounted = false;
      if (timer) clearTimeout(timer);
      window.removeEventListener('resize', debouncedCheck);
    };
  }, []);

  useEffect(() => {
    setThumbReady(true);
  }, []);

  const handleToggleMaximize = async () => {
    try {
      await windowControls.toggleMaximize();
      const val = await windowControls.isMaximized();
      setIsMax(val);
    } catch (e) {
      console.error(e);
    }
  };

  const handleMinimize = async () => {
    try {
      await windowControls.minimize();
    } catch (e) {
      console.error(e);
    }
  };

  const handleClose = async () => {
    try {
      await windowControls.close();
    } catch (e) {
      console.error(e);
    }
  };

  return (
    <header
      className={`titlebar titlebar--${platform}`}
      data-platform={platform}
      data-tauri-drag-region
      style={{ height: 'var(--chrome-band-height, 40px)', minHeight: 'var(--chrome-band-height, 40px)' }}
      onMouseDown={(e) => {
        const target = e.target as HTMLElement;
        if (
          e.buttons === 1 &&
          target.closest('[data-tauri-drag-region]') &&
          !target.closest('button, input, select, textarea, [data-no-drag], fieldset')
        ) {
          windowControls.startDragging().catch(() => {});
        }
      }}
      onDoubleClick={(e) => {
        const target = e.target as HTMLElement;
        if (
          target.closest('[data-tauri-drag-region]') &&
          !target.closest('button, input, select, textarea, [data-no-drag], fieldset')
        ) {
          handleToggleMaximize();
        }
      }}
    >
      {/* Brand & Leading Area */}
      <div
        className="titlebar__leading"
        data-tauri-drag-region
      >
        <div className="brand-lockup" data-tauri-drag-region>
          <img
            className="brand-lockup__mark"
            src="/assets/kite-symbol.svg"
            alt=""
            aria-hidden="true"
            width={18}
            height={18}
            style={{ borderRadius: 4, display: 'block' }}
          />
          <span data-tauri-drag-region>
            {title}
          </span>
        </div>

        {!settingsOpen && onToggleSidebar && (
          <button
            aria-pressed={sidebarVisible}
            data-rail-toggle
            data-sidebar-position={resolvedSidebarPosition}
            className={`chrome-button${sidebarVisible ? ' chrome-button--selected' : ''}`}
            onClick={onToggleSidebar}
            title={sidebarVisible ? 'Hide sidebar' : 'Show sidebar'}
            aria-label={sidebarVisible ? 'Hide sidebar' : 'Show sidebar'}
            type="button"
          >
            <Icon icon={SidebarToggleIcon} size={14} strokeWidth={1.75} />
          </button>
        )}
      </div>

      {/* Mode Toggle (Code | Thread) — Dual Stadium Pill & Animated UI standard */}
      {!settingsOpen && (
        <fieldset
          aria-label="Work mode"
          className="mode-toggle mode-toggle--stadium mode-toggle--dual"
          data-mode={displayMode}
          data-direction={transitionMeta.dir}
          data-thumb-ready={thumbReady ? '' : undefined}
          ref={trackRef}
          onKeyDown={(e) => {
            if (e.key === 'ArrowLeft') {
              e.preventDefault();
              if (displayMode !== 'code') onModeChange?.('code');
            } else if (e.key === 'ArrowRight') {
              e.preventDefault();
              if (displayMode !== 'chat') onModeChange?.('chat');
            }
          }}
        >
          <span className="mode-toggle__track-ambient" aria-hidden="true">
            <span className="mode-toggle__track-glow" />
          </span>
          {VISIBLE_MODES.map((m) => {
            const { label, title: modeTitle } = MODE_DESCRIPTIONS[m];
            const isActive = displayMode === m;
            return (
              <motion.button
                key={m}
                type="button"
                aria-pressed={isActive}
                whileTap={reducedMotion ? undefined : { scale: scale.press }}
                className={`mode-toggle__item${isActive ? ' mode-toggle__item--active' : ''}`}
                data-label={label}
                onClick={() => onModeChange?.(m)}
                title={modeTitle}
              >
                {isActive && (
                  <motion.div
                    layoutId="titlebar-mode-toggle-indicator"
                    className="mode-toggle__stadium-indicator"
                    transition={reducedMotion ? { duration: 0 } : MODE_PILL_SPRING}
                    initial={false}
                    aria-hidden="true"
                    data-mode={m}
                  >
                    <div className="mode-toggle__stadium-backdrop">
                      <span className="mode-toggle__stadium-aura" aria-hidden="true" />
                      {!reducedMotion && transitionMeta.tick > 0 ? (
                        <motion.span
                          key={`edge-${transitionMeta.tick}`}
                          className="mode-toggle__stadium-edge"
                          aria-hidden="true"
                          initial={{ opacity: 0.4, scaleX: 0.62 }}
                          animate={{ opacity: [0.4, 1, 0.85], scaleX: [0.62, 1.06, 1] }}
                          transition={{ duration: 0.36, ease: eases.out }}
                        />
                      ) : (
                        <span className="mode-toggle__stadium-edge" aria-hidden="true" />
                      )}
                      {!reducedMotion && transitionMeta.tick > 0 && (
                        <motion.span
                          key={transitionMeta.tick}
                          className="mode-toggle__stadium-sheen"
                          aria-hidden="true"
                          initial={{
                            x: transitionMeta.dir === 'forward' ? '-125%' : '125%',
                            opacity: 0,
                          }}
                          animate={{
                            x: transitionMeta.dir === 'forward' ? '135%' : '-135%',
                            opacity: [0, 0.95, 0],
                          }}
                          transition={{ duration: 0.46, ease: eases.out }}
                        />
                      )}
                    </div>
                  </motion.div>
                )}
                <motion.span
                  className="mode-toggle__icon"
                  aria-hidden="true"
                  animate={
                    reducedMotion
                      ? undefined
                      : {
                          scale: isActive ? 1.04 : 0.92,
                          y: 0,
                          opacity: isActive ? 1 : 0.66,
                        }
                  }
                  transition={springs.pop}
                >
                  {m === 'code' ? (
                    <CodeModeIcon
                      active={isActive}
                      reducedMotion={reducedMotion}
                      transitionTick={transitionMeta.tick}
                    />
                  ) : (
                    <ThreadModeIcon
                      active={isActive}
                      reducedMotion={reducedMotion}
                      transitionTick={transitionMeta.tick}
                    />
                  )}
                </motion.span>
                <span className="mode-toggle__label-text">{label}</span>
              </motion.button>
            );
          })}
        </fieldset>
      )}

      {/* Trailing Area / Status & Window Controls */}
      <div className="titlebar__trailing" data-tauri-drag-region>
        {/* Voice & Operations Assistant Button */}
        <button
          type="button"
          className={`chrome-button zed-toggle-button${
            operatorVisible ? ' chrome-button--selected zed-toggle-button--active' : ''
          }`}
          data-testid="operator-toggle"
          aria-label="Voice & Operations Assistant"
          aria-pressed={operatorVisible}
          aria-keyshortcuts={platform === 'macos' ? 'Meta+Shift+K' : 'Control+Shift+K'}
          title={`Voice & Operations Assistant (${platform === 'macos' ? 'Cmd+Shift+K' : 'Ctrl+Shift+K'})`}
          onClick={onToggleOperator}
        >
          <span
            className="zed-mini-orb"
            data-active={operatorVisible ? 'true' : 'false'}
            aria-hidden="true"
          />
        </button>

        {/* Usage slot per production markup */}
        <span
          data-usage-meter-slot=""
          style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', flexShrink: 0 }}
        >
          <TitleBarModPills />
          <AgentUpdatesBadge />
          <SystemResourceBadge />

          {quotaEnabled ? (
            <SubscriptionQuotaBadge
              activeSessionTitle={activeSessionTitle}
              activeEngine={activeEngine}
              onOpenTokenUsage={onOpenUsage}
            />
          ) : null}

          {!quotaEnabled && onOpenUsage ? (
            <button
              type="button"
              className="usage-meter-button"
              onClick={onOpenUsage}
              title="Open usage & credits dashboard"
              aria-label="Open usage & credits dashboard"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                padding: '0 8px',
                height: '24px',
                width: 'auto',
                borderRadius: '6px',
                border: '1px solid var(--block-stroke)',
                fontSize: '11px',
                color: 'var(--text-secondary)',
                cursor: 'pointer',
                whiteSpace: 'nowrap',
                flexShrink: 0,
              }}
            >
              Tokens
            </button>
          ) : null}
        </span>

        {/* Notification Bell */}
        <button
          type="button"
          className={`chrome-button notification-bell${
            unreadCount > 0 ? ' notification-bell--active' : ''
          }`}
          onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            onOpenNotifications?.(rect);
          }}
          title={unreadCount > 0 ? `${unreadCount} unread notifications` : 'Notifications'}
          aria-label={unreadCount > 0 ? `Notifications, ${unreadCount} unread` : 'Notifications'}
          aria-haspopup="dialog"
        >
          <Icon
            icon={Bell}
            size={14}
            strokeWidth={1.75}
            fill={unreadCount > 0 ? 'currentColor' : 'none'}
          />
          {unreadCount > 0 && (
            <span className="notification-bell__badge" aria-hidden="true">
              {unreadCount > 9 ? '9+' : unreadCount}
            </span>
          )}
        </button>

        {/* App Browser / Side Panel Toggle Button */}
        {onToggleBrowser && (
          <button
            aria-label={resolvedDockPosition === 'bottom' ? 'Bottom panel' : 'Side panel'}
            aria-pressed={browserVisible}
            aria-keyshortcuts={platform === 'macos' ? 'Meta+Shift+B' : 'Control+Shift+B'}
            className={`chrome-button${browserVisible ? ' chrome-button--selected' : ''}`}
            data-testid="side-panel-toggle"
            data-dock-position={resolvedDockPosition}
            onClick={onToggleBrowser}
            title={`${resolvedDockPosition === 'bottom' ? 'Bottom panel' : 'Side panel'} (${platform === 'macos' ? 'Cmd+Shift+B' : 'Ctrl+Shift+B'})`}
            type="button"
          >
            <Icon icon={DockToggleIcon} size={14} strokeWidth={1.75} />
          </button>
        )}

        {/* Window Caption Controls (Windows 11 native) */}
        {platform !== 'macos' && (
          <fieldset
            aria-label="Window controls"
            className="window-controls"
            data-tauri-drag-region="false"
          >
            <button
              aria-label="Minimize"
              title="Minimize"
              onClick={handleMinimize}
              type="button"
            >
              <Icon icon={Minus} size={12} strokeWidth={1.75} />
            </button>
            <button
              aria-label={isMax ? 'Restore' : 'Maximize'}
              title={isMax ? 'Restore' : 'Maximize'}
              onClick={handleToggleMaximize}
              type="button"
            >
              {isMax ? (
                <Icon icon={Copy} size={11} strokeWidth={1.75} />
              ) : (
                <Icon icon={Square} size={10} strokeWidth={1.75} />
              )}
            </button>
            <button
              aria-label="Close"
              className="window-controls__close"
              title="Close"
              onClick={handleClose}
              type="button"
            >
              <Icon icon={X} size={12} strokeWidth={1.75} />
            </button>
          </fieldset>
        )}
      </div>
    </header>
  );
};
