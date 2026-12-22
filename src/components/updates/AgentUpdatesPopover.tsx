import React, { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { motion, AnimatePresence } from 'motion/react';
import {
  ArrowRightIcon,
  ArrowUpRightIcon,
  DownloadIcon,
  ShieldCheckIcon,
} from '@canto-ui/icons';
import { Check, ChevronRight, RefreshCw, X } from 'lucide-react';
import { Icon } from '../ui/Icon';
import { BrandLogo } from '../views/agents/engineMetadata';
import { openSettingsTab } from '../../lib/settingsNav';
import type { AgentUpdatesSummary, ToolJobProgress } from '../../types/agentUpdates';
import { triggerAgentToolJob } from '../../lib/agentUpdates';
import { useBrowserOverlayOcclusion } from '../../lib/browserOcclusion';
import { useMessages } from '../../lib/i18n';
import { rightDockChromeMessages } from '../../lib/i18n/messages/rightDockChrome';
import '../titlebar/topbar-popovers.css';
import './agent-updates-popover.css';

export interface AgentUpdatesPopoverProps {
  summary: AgentUpdatesSummary;
  activeJobs: Record<string, ToolJobProgress>;
  isChecking?: boolean;
  autoUpdate?: boolean;
  onToggleAutoUpdate?: (enabled: boolean) => void;
  onRefresh: () => void;
  onClose: () => void;
  anchorRect?: DOMRect | null;
  placement?: 'top' | 'bottom';
  align?: 'left' | 'right' | 'auto';
}

const UPDATES_POPOVER_WIDTH = 376;

export const AgentUpdatesPopover: React.FC<AgentUpdatesPopoverProps> = ({
  summary,
  activeJobs,
  isChecking = false,
  autoUpdate = false,
  onToggleAutoUpdate,
  onRefresh,
  onClose,
  anchorRect,
  placement = 'bottom',
  align = 'right',
}) => {
  const { t } = useMessages(rightDockChromeMessages);
  const popoverRef = useRef<HTMLDivElement>(null);
  const [updatingEngines, setUpdatingEngines] = useState<Record<string, boolean>>({});
  const [startErrors, setStartErrors] = useState<Record<string, string>>({});
  useBrowserOverlayOcclusion(true, 'agent-updates', {
    elementRef: popoverRef,
    radius: 14,
  });

  // Compute fixed position anchored to trigger with viewport clamping
  const [, setViewportTick] = useState(0);

  useEffect(() => {
    const onResize = () => setViewportTick((v) => v + 1);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const vw = typeof window !== 'undefined' ? window.innerWidth : 1366;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 840;
  const useLeftAlign =
    align === 'left' || (align === 'auto' && anchorRect != null && anchorRect.left < vw / 2);
  const maxHorizontalOffset = Math.max(12, vw - UPDATES_POPOVER_WIDTH - 12);
  const horizontalStyle: React.CSSProperties = anchorRect
    ? useLeftAlign
      ? { left: `${Math.max(12, Math.min(Math.round(anchorRect.left), maxHorizontalOffset))}px` }
      : { right: `${Math.max(12, Math.min(Math.round(vw - anchorRect.right), maxHorizontalOffset))}px` }
    : useLeftAlign
      ? { left: '16px' }
      : { right: '16px' };
  const popoverPositionStyle: React.CSSProperties =
    placement === 'top'
      ? {
          ...horizontalStyle,
          bottom: `${anchorRect ? Math.max(32, Math.round(vh - anchorRect.top + 6)) : 32}px`,
          maxHeight: 'calc(100vh - 72px)',
          transformOrigin: useLeftAlign ? 'bottom left' : 'bottom right',
        }
      : {
          ...horizontalStyle,
          top: `${anchorRect ? Math.round(anchorRect.bottom + 6) : 44}px`,
          transformOrigin: useLeftAlign ? 'top left' : 'top right',
        };

  // Click outside and escape handler
  useEffect(() => {
    const handlePointerDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      if (popoverRef.current && !popoverRef.current.contains(target)) {
        if (!target.closest('[data-agent-updates-badge]')) {
          onClose();
        }
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };

    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [onClose]);

  const outdatedList = Object.values(summary.advisories).filter((a) => {
    if (a.state === 'outdated') return true;
    const job = activeJobs[a.engine];
    return job?.action === 'update' && (job.status === 'running' || job.status === 'failed');
  });

  const handleUpdate = async (engine: string) => {
    setStartErrors((prev) => {
      if (!(engine in prev)) return prev;
      const next = { ...prev };
      delete next[engine];
      return next;
    });
    setUpdatingEngines((prev) => ({ ...prev, [engine]: true }));
    try {
      const started = await triggerAgentToolJob(engine, 'update');
      if (started?.status === 'failed' && started.error) {
        setStartErrors((prev) => ({ ...prev, [engine]: started.error! }));
      }
    } catch (err) {
      const message =
        err instanceof Error ? err.message : String(err || t('couldNotStartUpdate'));
      setStartErrors((prev) => ({ ...prev, [engine]: message }));
    } finally {
      setUpdatingEngines((prev) => ({ ...prev, [engine]: false }));
    }
  };

  const handleOpenSettings = (providerId?: string) => {
    onClose();
    openSettingsTab('quotas', providerId);
  };

  const motionYOffset = placement === 'top' ? 6 : -6;

  const popoverNode = (
    <motion.div
      ref={popoverRef}
      role="dialog"
      aria-label={t('agentUpdatesDialogLabel')}
      data-runtime="desktop"
      data-placement={placement}
      className="tp-popover agent-updates-popover canto-kite-scope"
      initial={{ opacity: 0, scale: 0.97, y: motionYOffset }}
      animate={{ opacity: 1, scale: 1, y: 0 }}
      exit={{ opacity: 0, scale: 0.97, y: motionYOffset }}
      transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
      style={popoverPositionStyle}
    >
      {/* Header */}
      <div className="tp-popover__header">
        <div className="tp-popover__identity">
          <div className="tp-popover__emblem" aria-hidden="true">
            <ArrowUpRightIcon size={15} />
          </div>
          <div className="tp-popover__title-group">
            <div className="tp-popover__title-row">
              <h3 className="tp-popover__title">{t('updatesAvailableTitle')}</h3>
              {outdatedList.length > 0 && (
                <span className="tp-pill tp-pill--accent canto-tabular">{outdatedList.length}</span>
              )}
            </div>
            <span className="tp-popover__subtitle">
              {outdatedList.length === 0
                ? t('allInstalledEnginesUpToDate')
                : outdatedList.length === 1
                  ? t('oneAgentNewVersion')
                  : t('manyAgentsNewVersion', { count: outdatedList.length })}
            </span>
          </div>
        </div>

        <div className="tp-popover__actions">
          <button
            type="button"
            className="tp-icon-btn canto-focus"
            aria-label={t('checkForUpdates')}
            title={t('checkForUpdates')}
            onClick={onRefresh}
            disabled={isChecking}
          >
            <Icon icon={RefreshCw} size={14} className={isChecking ? 'tp-spin' : undefined} />
          </button>
          <button
            type="button"
            className="tp-icon-btn canto-focus"
            aria-label={t('close')}
            title={t('close')}
            onClick={onClose}
          >
            <Icon icon={X} size={14} />
          </button>
        </div>
      </div>

      {/* Auto-update toggle */}
      <div className="au-autoupdate-bar">
        <div className="au-autoupdate-bar__copy">
          <span className="au-autoupdate-bar__title">{t('autoUpdateTitle')}</span>
          <span className="au-autoupdate-bar__desc">{t('autoUpdateDesc')}</span>
        </div>
        <button
          type="button"
          role="switch"
          className="ui-switch"
          aria-checked={autoUpdate}
          aria-label={t('autoUpdateToggleAria')}
          data-testid="agent-updates-auto-switch"
          onClick={() => onToggleAutoUpdate?.(!autoUpdate)}
        >
          <span aria-hidden="true" className="ui-switch__knob" />
        </button>
      </div>

      {/* Outdated list */}
      <div className="au-list scroll-quiet">
        {outdatedList.length === 0 ? (
          <div className="tp-empty">
            <span className="tp-empty__halo" aria-hidden="true">
              <ShieldCheckIcon size={18} />
            </span>
            <strong className="tp-empty__title">
              {t('allInstalledAgentsUpToDateTitle')}
            </strong>
            <p className="tp-empty__desc">
              {t('allInstalledAgentsUpToDateDesc')}
            </p>
          </div>
        ) : (
          outdatedList.map((adv) => {
            const job = activeJobs[adv.engine];
            const startError = startErrors[adv.engine];
            const isRunning = Boolean(updatingEngines[adv.engine]) || job?.status === 'running';
            const isSucceeded = !isRunning && job?.status === 'succeeded';
            const isFailed = !isRunning && (job?.status === 'failed' || Boolean(startError));
            const failureMessage =
              startError ||
              (job?.status === 'failed'
                ? job.error || t('couldNotCompleteUpdate')
                : undefined);

            return (
              <div key={adv.engine} className="au-row">
                <div className="au-row__top">
                  {/* Brand & Versions */}
                  <div className="au-row__main">
                    <div className="au-row__pedestal">
                      <BrandLogo engine={adv.engine} size={20} />
                    </div>
                    <div className="au-row__meta">
                      <div className="au-row__name" title={adv.displayName}>
                        {adv.displayName}
                      </div>
                      <div className="au-version-track canto-tabular">
                        <span className="au-version-chip au-version-chip--from">
                          v{adv.currentVersion || '—'}
                        </span>
                        <ArrowRightIcon size={11} className="au-version-arrow" />
                        <span className="au-version-chip au-version-chip--to">
                          v{adv.latestVersion}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Action button / status */}
                  <div className="au-row__action">
                    {isRunning ? (
                      <div className="au-status-pill au-status-pill--running" role="status">
                        <Icon icon={RefreshCw} size={12} className="tp-spin" />
                        <span>{t('updatingEllipsis')}</span>
                      </div>
                    ) : isSucceeded ? (
                      <div className="au-status-pill au-status-pill--done" role="status">
                        <Icon icon={Check} size={12} />
                        <span>{t('upToDate')}</span>
                      </div>
                    ) : isFailed ? (
                      <button
                        type="button"
                        className="tp-btn tp-btn--sm tp-btn--danger canto-focus"
                        onClick={() => handleUpdate(adv.engine)}
                      >
                        <Icon icon={RefreshCw} size={12} />
                        <span>{t('retry')}</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="tp-btn tp-btn--sm tp-btn--primary canto-focus"
                        onClick={() => handleUpdate(adv.engine)}
                      >
                        <DownloadIcon size={12} />
                        <span>{t('updateAction')}</span>
                      </button>
                    )}
                  </div>
                </div>

                {isFailed && failureMessage && (
                  <div className="au-row__error" role="alert">
                    {failureMessage}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Footer link to existing settings */}
      <div className="tp-footer">
        <button
          type="button"
          className="tp-footer-link canto-focus"
          onClick={() => handleOpenSettings(outdatedList[0]?.engine)}
        >
          <span>{t('providerAndAgentSettings')}</span>
          <Icon icon={ChevronRight} size={12} />
        </button>

        <span className="tp-footer-meta canto-tabular">
          {t('installedCountLabel', { count: summary.installedCount })}
        </span>
      </div>
    </motion.div>
  );

  return createPortal(
    <AnimatePresence>{popoverNode}</AnimatePresence>,
    document.body
  );
};
