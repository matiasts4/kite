import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { translate, useMessages, type AppLocale } from '../../lib/i18n';
import { routinesPluginsNotificationsMessages } from '../../lib/i18n/messages/routinesPluginsNotifications';
import type {
  NotificationsSnapshot,
  NotificationRecord,
} from '../../types';
import * as ipc from '../../lib/ipc';
import { invokeCommand } from '../../lib/ipc';
import { accountVaultStore } from '../../lib/accounts/accountVaultStore';
import { openSettingsTab } from '../../lib/settingsNav';
import {
  getNotificationActor,
  getNotificationDetail,
  resolveNotificationModule,
} from '../../lib/notifications/presentation';
import { CheckCheckIcon, ChevronRightIcon } from '../titlebar/TopbarPopoverIcons';
import { SelectMenu } from '../ui/SelectMenu';
import '../titlebar/topbar-popovers.css';
import './notifications.css';

export type { NotificationRecord };

export interface NotificationsViewProps {
  onUnreadCountChange?: (count: number) => void;
  onNavigateAgent?: (agentId: string) => void;
  onNavigateThread?: (threadId: string, agentId?: string | null) => void;
  onNavigateTerminal?: (sessionId: string, workspaceId?: string | null) => void;
  onNavigateMode?: (mode: 'agent' | 'code' | 'chat') => void;
  onOpenCampaigns?: () => void;
  onClose?: () => void;
  onOpenSettings?: () => void;
  externalSnapshot?: NotificationsSnapshot | null;
  embedded?: boolean;
  agents?: Array<{ id: string; name: string }>;
  threads?: Array<{ id: string; title?: string | null }>;
}

const DISMISSED_STORAGE_KEY = 'kite_dismissed_notifications';

function getDismissedSet(): Set<string> {
  try {
    const raw = localStorage.getItem(DISMISSED_STORAGE_KEY);
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) return new Set(arr);
    }
  } catch (err) {
    console.warn('[NotificationsView] Failed to read dismissed notifications:', err);
  }
  return new Set();
}

// Relative time formatting
function formatRelativeTime(timestampMs: number, nowMs = Date.now(), locale?: AppLocale): string {
  const diffSec = Math.max(0, Math.floor((nowMs - timestampMs) / 1000));
  if (diffSec < 1) {
    return translate(routinesPluginsNotificationsMessages, 'notifTimeNow', undefined, locale);
  }
  if (diffSec < 60) {
    return translate(routinesPluginsNotificationsMessages, 'notifTimeSec', { count: diffSec }, locale);
  }
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) {
    return translate(routinesPluginsNotificationsMessages, 'notifTimeMin', { count: diffMin }, locale);
  }
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) {
    const remMin = diffMin % 60;
    return remMin > 0
      ? translate(routinesPluginsNotificationsMessages, 'notifTimeHrMin', { hr: diffHr, min: remMin }, locale)
      : translate(routinesPluginsNotificationsMessages, 'notifTimeHr', { hr: diffHr }, locale);
  }
  const diffDays = Math.floor(diffHr / 24);
  const remHr = diffHr % 24;
  const daysStr =
    diffDays === 1
      ? translate(routinesPluginsNotificationsMessages, 'notifTimeDayOne', { count: diffDays }, locale)
      : translate(routinesPluginsNotificationsMessages, 'notifTimeDayMany', { count: diffDays }, locale);
  return remHr > 0
    ? translate(routinesPluginsNotificationsMessages, 'notifTimeDaysHr', { days: daysStr, hr: remHr }, locale)
    : daysStr;
}

function isWaitingForInput(rec: NotificationRecord): boolean {
  if (rec.resolution) return false;
  if (rec.isWaitingForInput === true) return true;
  return (
    (rec.kind?.kind === 'needsInput' || rec.kind?.kind === 'autoSwitchConfirm') &&
    !rec.isRead
  );
}

// SVG icon definitions
const HandIcon: React.FC<{ size?: number; strokeWidth?: number }> = ({ size = 15, strokeWidth = 1.8 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={strokeWidth}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M18 11V6a2 2 0 0 0-2-2v0a2 2 0 0 0-2 2v0" />
    <path d="M14 10V4a2 2 0 0 0-2-2v0a2 2 0 0 0-2 2v2" />
    <path d="M10 10.5V6a2 2 0 0 0-2-2v0a2 2 0 0 0-2 2v8" />
    <path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15" />
  </svg>
);

const CircleAlertIcon: React.FC<{ size?: number; strokeWidth?: number }> = ({ size = 15, strokeWidth = 1.8 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={strokeWidth}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <circle cx="12" cy="12" r="10" />
    <line x1="12" x2="12" y1="8" y2="12" />
    <line x1="12" x2="12.01" y1="16" y2="16" />
  </svg>
);

const CircleCheckIcon: React.FC<{ size?: number; strokeWidth?: number }> = ({ size = 15, strokeWidth = 1.8 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={strokeWidth}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <circle cx="12" cy="12" r="10" />
    <path d="m9 12 2 2 4-4" />
  </svg>
);

const BellIcon: React.FC<{ size?: number; strokeWidth?: number }> = ({ size = 24, strokeWidth = 1.4 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={strokeWidth}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
    <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
  </svg>
);

const SettingsIcon: React.FC<{ size?: number; strokeWidth?: number }> = ({ size = 14, strokeWidth = 1.8 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={strokeWidth}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <circle cx="12" cy="12" r="3" />
    <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
  </svg>
);

type NotificationFilter = 'all' | 'unread' | 'needsYou';

export const NotificationsView: React.FC<NotificationsViewProps> = ({
  onUnreadCountChange,
  onNavigateAgent,
  onNavigateThread,
  onNavigateTerminal,
  onNavigateMode,
  onOpenCampaigns,
  onClose,
  onOpenSettings,
  externalSnapshot,
  embedded = false,
  agents,
  threads,
}) => {
  const { locale, t } = useMessages(routinesPluginsNotificationsMessages);
  const [snapshot, setSnapshot] = useState<NotificationsSnapshot | null>(null);
  const [dismissedIds] = useState<Set<string>>(() => getDismissedSet());
  const [activeFilter, setActiveFilter] = useState<NotificationFilter>('all');
  const lookups = useMemo(() => ({ agents, threads }), [agents, threads]);

  const syncSnapshot = useCallback(
    (snap: NotificationsSnapshot) => {
      const dismissed = getDismissedSet();
      const filteredRecords = (snap.records || []).filter(
        (r: NotificationRecord) => !dismissed.has(r.id)
      );
      const unreadCount = filteredRecords.filter((r: NotificationRecord) => !r.isRead).length;
      const waitingCount = filteredRecords.filter(isWaitingForInput).length;

      const cleanSnapshot: NotificationsSnapshot = {
        ...snap,
        records: filteredRecords,
        unreadCount,
        openInputRequestCount: waitingCount,
      };

      setSnapshot(cleanSnapshot);
      if (onUnreadCountChange) {
        onUnreadCountChange(unreadCount);
      }
    },
    [onUnreadCountChange]
  );

  const loadSnapshot = useCallback(async () => {
    try {
      const res = await invokeCommand<NotificationsSnapshot>('notifications_snapshot');
      if (res) syncSnapshot(res);
    } catch (err) {
      console.warn('[NotificationsView] Error loading snapshot:', err);
    }
  }, [syncSnapshot]);

  useEffect(() => {
    if (externalSnapshot !== undefined) {
      if (externalSnapshot) {
        syncSnapshot(externalSnapshot);
      }
      return;
    }

    void loadSnapshot();
    const interval = setInterval(() => {
      void invokeCommand<NotificationsSnapshot>('notifications_poll')
        .then((res) => {
          if (res) syncSnapshot(res);
        })
        .catch((err) => {
          console.warn('[NotificationsView] Poll error:', err);
        });
    }, 15000);
    const handleExternalRefresh = () => {
      void loadSnapshot();
    };
    window.addEventListener('kite:notifications-refresh', handleExternalRefresh);
    return () => {
      clearInterval(interval);
      window.removeEventListener('kite:notifications-refresh', handleExternalRefresh);
    };
  }, [externalSnapshot, loadSnapshot, syncSnapshot]);

  const handleMarkRead = async (recordId: string) => {
    try {
      const res = await invokeCommand<NotificationsSnapshot>('notifications_mark_read', { recordId });
      if (res) syncSnapshot(res);
      if (externalSnapshot !== undefined) {
        window.dispatchEvent(new CustomEvent('kite:notifications-refresh'));
      }
    } catch (err) {
      console.warn('[NotificationsView] Failed to mark notification read:', err);
      // Optimistic fallback
      setSnapshot((prev) => {
        if (!prev) return null;
        const updated = (prev.records || []).map((r: NotificationRecord) =>
          r.id === recordId ? { ...r, isRead: true } : r
        );
        const unread = updated.filter((r: NotificationRecord) => !r.isRead).length;
        if (onUnreadCountChange) onUnreadCountChange(unread);
        return { ...prev, records: updated, unreadCount: unread };
      });
    }
  };

  const handleMarkAllRead = async () => {
    try {
      const res = await invokeCommand<NotificationsSnapshot>('notifications_mark_all_read');
      if (res) syncSnapshot(res);
      if (externalSnapshot !== undefined) {
        window.dispatchEvent(new CustomEvent('kite:notifications-refresh'));
      }
    } catch (err) {
      console.warn('[NotificationsView] Failed to mark all notifications read:', err);
      // Optimistic fallback
      setSnapshot((prev) => {
        if (!prev) return null;
        const updated = (prev.records || []).map((r: NotificationRecord) => ({ ...r, isRead: true }));
        if (onUnreadCountChange) onUnreadCountChange(0);
        return { ...prev, records: updated, unreadCount: 0 };
      });
    }
  };

  const handleRowClick = (rec: NotificationRecord) => {
    if (!rec.isRead) {
      void handleMarkRead(rec.id);
    }
    if (rec.kind?.kind === 'modelQuotaExhausted' || rec.target?.source === 'accountVault') {
      openSettingsTab('quotas', rec.target?.id || undefined);
      onClose?.();
      return;
    }
    if (
      rec.kind?.kind === 'campaignQuotaWarning' ||
      rec.kind?.kind === 'campaignQuotaPaused' ||
      rec.target?.source === 'campaigns'
    ) {
      onOpenCampaigns?.();
      onClose?.();
      return;
    }
    const source = rec.target?.source;
    const targetId = rec.target?.id;
    if (source === 'terminal' || source === 'codeTerminal') {
      if (onNavigateTerminal && targetId) {
        onNavigateTerminal(targetId, rec.workspaceId);
      } else if (onNavigateMode) {
        onNavigateMode('code');
      }
      return;
    }
    if (onNavigateThread && targetId) {
      onNavigateThread(targetId, rec.profileId);
    } else if (source === 'agentChat' && rec.profileId && onNavigateAgent) {
      onNavigateAgent(rec.profileId);
    } else if (source === 'codeThread' && onNavigateMode) {
      onNavigateMode('code');
    } else if (onNavigateMode) {
      const mod = resolveNotificationModule(rec);
      if (mod) {
        onNavigateMode(mod);
      }
    }
  };

  const handleSettingsClick = () => {
    if (onOpenSettings) {
      onOpenSettings();
    }
  };

  const allRecords = useMemo(
    () => ((snapshot?.records || []) as NotificationRecord[]).filter((r) => !dismissedIds.has(r.id)),
    [snapshot, dismissedIds]
  );

  const unreadCount = snapshot?.unreadCount ?? allRecords.filter((r) => !r.isRead).length;
  const needsYouCount = useMemo(
    () => allRecords.filter(isWaitingForInput).length,
    [allRecords]
  );

  const filteredRecords = useMemo(() => {
    if (activeFilter === 'unread') {
      return allRecords.filter((r) => !r.isRead);
    }
    if (activeFilter === 'needsYou') {
      return allRecords.filter(isWaitingForInput);
    }
    return allRecords;
  }, [allRecords, activeFilter]);

  // Grouping into 'Needs you', 'Today', and 'Earlier'
  const groupedSections = useMemo(() => {
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    const startOfTodayMs = startOfToday.getTime();

    const needsYou = filteredRecords.filter(isWaitingForInput);
    const notWaiting = filteredRecords.filter((r) => !isWaitingForInput(r));
    const today = notWaiting.filter((r) => r.createdAtUnixMs >= startOfTodayMs);
    const earlier = notWaiting.filter((r) => r.createdAtUnixMs < startOfTodayMs);

    return [
      { id: 'needsYou', title: t('notifSectionNeedsYou'), isNeedsYou: true, records: needsYou },
      { id: 'today', title: t('notifSectionToday'), isNeedsYou: false, records: today },
      { id: 'earlier', title: t('notifSectionEarlier'), isNeedsYou: false, records: earlier },
    ].filter((g) => g.records.length > 0);
  }, [filteredRecords, t]);

  const filterTabs: Array<{ id: NotificationFilter; label: string; count: number }> = useMemo(
    () => [
      { id: 'all', label: locale === 'es' ? 'Todas' : 'All', count: allRecords.length },
      { id: 'unread', label: locale === 'es' ? 'Sin leer' : 'Unread', count: unreadCount },
      { id: 'needsYou', label: t('notifSectionNeedsYou'), count: needsYouCount },
    ],
    [locale, allRecords.length, unreadCount, needsYouCount, t]
  );

  const emptyStateCopy = useMemo(() => {
    if (allRecords.length > 0 && activeFilter === 'unread') {
      return {
        title: locale === 'es' ? 'No hay notificaciones sin leer' : 'No unread notifications',
        desc:
          locale === 'es'
            ? 'Estás al día con toda tu actividad reciente.'
            : "You're caught up on all recent activity.",
      };
    }
    if (allRecords.length > 0 && activeFilter === 'needsYou') {
      return {
        title: locale === 'es' ? 'Nada esperando tu respuesta' : 'Nothing waiting for you',
        desc:
          locale === 'es'
            ? 'Ningún agente requiere confirmación o respuesta ahora.'
            : 'No agents are waiting for input or confirmation.',
      };
    }
    return {
      title: t('notifEmptyTitle'),
      desc: t('notifEmptyDesc'),
    };
  }, [allRecords.length, activeFilter, locale, t]);

  const AutoSwitchConfirmCard: React.FC<{ rec: NotificationRecord }> = ({ rec }) => {
    const confirm = rec.autoSwitchConfirm!;
    const models = confirm.availableTargetModels || [];
    const defaultModel = confirm.suggestedFallbackModel || models[0] || '';
    const [selectedModel, setSelectedModel] = useState<string>(defaultModel);
    const [autoResumeTurn, setAutoResumeTurn] = useState<boolean>(
      Boolean(confirm.threadId)
    );
    const [submitting, setSubmitting] = useState(false);
    const [closingProcesses, setClosingProcesses] = useState(false);
    const [cardError, setCardError] = useState<string | null>(null);
    const [canCloseProcesses, setCanCloseProcesses] = useState(false);
    const [baseAppTitles, setBaseAppTitles] = useState<string[]>([]);

    useEffect(() => {
      if (defaultModel && !models.includes(selectedModel)) {
        setSelectedModel(defaultModel);
      } else if (!selectedModel && defaultModel) {
        setSelectedModel(defaultModel);
      }
    }, [defaultModel, models, selectedModel]);

    const stopBubble = (e: React.SyntheticEvent) => {
      e.stopPropagation();
    };

    const handleConfirm = async (e?: React.SyntheticEvent) => {
      e?.stopPropagation();
      setSubmitting(true);
      setCardError(null);
      setCanCloseProcesses(false);
      setBaseAppTitles([]);

      const chosenModel = selectedModel || defaultModel || undefined;
      const res = await accountVaultStore.confirmPendingAutoSwitch(
        {
          confirmationId: confirm.confirmationId,
          ...(chosenModel ? { selectedModelId: chosenModel } : {}),
          ...(confirm.reason === 'busy_terminals_ask' ? { forceBusy: true } : {}),
          ...(confirm.threadId ? { autoResumeTurn } : {}),
        },
        confirm.provider
      );

      setSubmitting(false);

      if (res.success || res.expired) {
        await loadSnapshot();
        window.dispatchEvent(new CustomEvent('kite:notifications-refresh'));
        return;
      }

      if (res.freshCatalogModels?.length) {
        setSelectedModel(res.freshCatalogModels[0] || '');
      }
      setCardError(res.error || t('notifAutoSwitchConfirmError'));
      setCanCloseProcesses(Boolean(res.canCloseProcesses));
      setBaseAppTitles(res.baseAppTitles || []);
    };

    const handleDismiss = async (e: React.SyntheticEvent) => {
      e.stopPropagation();
      setSubmitting(true);
      setCardError(null);
      const res = await accountVaultStore.dismissPendingAutoSwitch(
        confirm.confirmationId,
        confirm.provider
      );
      setSubmitting(false);
      if (res.success) {
        await loadSnapshot();
        window.dispatchEvent(new CustomEvent('kite:notifications-refresh'));
      } else if (res.error) {
        setCardError(res.error);
      }
    };

    const handleCloseResidualProcesses = async (e: React.SyntheticEvent) => {
      e.stopPropagation();
      setClosingProcesses(true);
      setCardError(null);
      try {
        const closeFn =
          typeof (ipc as Record<string, unknown>).closeResidualProviderProcesses ===
          'function'
            ? ipc.closeResidualProviderProcesses
            : null;
        const res = closeFn
          ? await closeFn(confirm.provider || 'antigravity')
          : await invokeCommand<{ success?: boolean; error?: string }>(
              'close_residual_provider_processes',
              { provider: confirm.provider || 'antigravity' }
            );
        setClosingProcesses(false);
        if (res?.success) {
          setCanCloseProcesses(false);
          await handleConfirm();
        } else {
          setCardError(
            res?.error || t('notifCloseProcessesError')
          );
        }
      } catch (err: any) {
        setClosingProcesses(false);
        setCardError(
          err?.message || t('notifCloseProcessesException')
        );
      }
    };

    const title = getNotificationActor(rec, lookups);
    const detail = getNotificationDetail(rec, lookups);

    return (
      <div
        className="notification-row notification-confirm-card"
        onClick={stopBubble}
        role="group"
        aria-label={title}
      >
        <span className="notification-row__icon notification-row__icon--waiting">
          <HandIcon size={14} strokeWidth={1.8} />
        </span>

        <div className="notification-row__copy">
          <div className="notification-row__topline">
            <span className="notification-row__actor notification-row__actor--unread">
              {title}
            </span>
            <time dateTime={new Date(rec.createdAtUnixMs).toISOString()}>
              {formatRelativeTime(rec.createdAtUnixMs, undefined, locale)}
            </time>
          </div>

          <p className="notification-confirm-card__detail">{detail}</p>

          {confirm.reason === 'busy_terminals_ask' || confirm.busySessions.length > 0 ? (
            <div className="notification-confirm-card__busy">
              {confirm.busySessions.length > 0
                ? `${
                    confirm.busySessions.length === 1
                      ? t('notifBusyTerminalOne', { count: confirm.busySessions.length })
                      : t('notifBusyTerminalMany', { count: confirm.busySessions.length })
                  }${confirm.busySessions[0]?.cwd ? ` · ${confirm.busySessions[0].cwd}` : ''}`
                : t('notifBusyTerminalsRequireConfirm')}
            </div>
          ) : null}

          <div className="notification-confirm-card__controls">
            {models.length > 0 ? (
              <div className="notification-confirm-card__field" onClick={stopBubble}>
                <span>{t('notifTargetModelLabel')}</span>
                <SelectMenu
                  label={t('notifTargetModelLabel')}
                  value={selectedModel}
                  rows={models.map((modelId) => ({
                    id: modelId,
                    title: `${modelId}${confirm.suggestedFallbackModel === modelId ? t('notifSuggestedSuffix') : ''}`,
                  }))}
                  onSelect={(id) => setSelectedModel(id)}
                  disabled={submitting || closingProcesses}
                  className="notification-confirm-card__select-menu"
                />
              </div>
            ) : null}

            {confirm.threadId ? (
              <label className="notification-confirm-card__checkbox" onClick={stopBubble}>
                <input
                  type="checkbox"
                  checked={autoResumeTurn}
                  disabled={submitting || closingProcesses}
                  onClick={stopBubble}
                  onChange={(e) => {
                    e.stopPropagation();
                    setAutoResumeTurn(e.target.checked);
                  }}
                />
                <span>{t('notifAutoResumeTurn')}</span>
              </label>
            ) : null}
          </div>

          {cardError ? (
            <div className="notification-confirm-card__error" role="alert">
              <span>
                {cardError}
                {baseAppTitles.length > 0 ? ` (${baseAppTitles.join(', ')})` : ''}
              </span>
              {canCloseProcesses ? (
                <button
                  type="button"
                  className="notification-confirm-card__btn notification-confirm-card__btn--danger"
                  disabled={closingProcesses || submitting}
                  onClick={handleCloseResidualProcesses}
                >
                  {closingProcesses ? t('notifClosingProcesses') : t('notifCloseProcessesBtn')}
                </button>
              ) : null}
            </div>
          ) : null}

          <div className="notification-confirm-card__actions">
            <button
              type="button"
              className="notification-confirm-card__btn notification-confirm-card__btn--primary"
              disabled={submitting || closingProcesses}
              onClick={handleConfirm}
            >
              {submitting ? t('notifConfirmingSwitch') : t('notifConfirmSwitchBtn')}
            </button>
            <button
              type="button"
              className="notification-confirm-card__btn"
              disabled={submitting || closingProcesses}
              onClick={handleDismiss}
            >
              {t('commonDismiss')}
            </button>
          </div>
        </div>

        {!rec.isRead && (
          <span aria-hidden="true" className="notification-row__unread" />
        )}
      </div>
    );
  };

  const renderIcon = (rec: NotificationRecord) => {
    if (
      rec.kind?.kind === 'needsInput' ||
      (rec.kind?.kind === 'autoSwitchConfirm' && isWaitingForInput(rec))
    ) {
      return <HandIcon size={14} strokeWidth={1.8} />;
    }
    if (
      (rec.kind?.kind === 'settled' && rec.kind.outcome === 'failed') ||
      (rec.kind?.kind === 'autoSwitchConfirm' && rec.resolution === 'abandoned') ||
      rec.kind?.kind === 'modelQuotaExhausted' ||
      rec.kind?.kind === 'campaignQuotaPaused'
    ) {
      return <CircleAlertIcon size={14} strokeWidth={1.8} />;
    }
    return <CircleCheckIcon size={14} strokeWidth={1.8} />;
  };

  const getIconClass = (rec: NotificationRecord) => {
    if (rec.kind?.kind === 'needsInput' || rec.kind?.kind === 'autoSwitchConfirm') {
      if (isWaitingForInput(rec)) return 'notification-row__icon--waiting';
      if (rec.resolution === 'attended') return 'notification-row__icon--done';
      return 'notification-row__icon--quiet';
    }
    if (
      (rec.kind?.kind === 'settled' && rec.kind.outcome === 'failed') ||
      rec.kind?.kind === 'modelQuotaExhausted' ||
      rec.kind?.kind === 'campaignQuotaPaused'
    ) {
      return 'notification-row__icon--failed';
    }
    if (rec.kind?.kind === 'campaignQuotaWarning') {
      return 'notification-row__icon--waiting';
    }
    return 'notification-row__icon--done';
  };

  const content = (
    <>
      {/* Notifications Header */}
      <header className="notification-center__header">
        <div className="notification-center__header-title">
          <span className="notification-center__icon-badge" aria-hidden="true">
            <BellIcon size={13} strokeWidth={1.9} />
          </span>
          <strong>{t('notifTitle')}</strong>
          {unreadCount > 0 && (
            <span className="notification-center__unread-pill">{unreadCount}</span>
          )}
        </div>
        {unreadCount > 0 && (
          <button
            type="button"
            onClick={handleMarkAllRead}
            className="notification-center__mark-read"
          >
            <CheckCheckIcon size={12} strokeWidth={2} />
            <span>{t('notifMarkAllRead')}</span>
          </button>
        )}
      </header>

      {/* Compact Filter Tabs Strip */}
      {allRecords.length > 0 && (
        <div
          className="notification-center__tabs"
          role="tablist"
          aria-label={locale === 'es' ? 'Filtros de notificaciones' : 'Notification filters'}
        >
          {filterTabs.map((tab) => {
            const isActive = activeFilter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={isActive}
                className={`notification-center__tab${isActive ? ' notification-center__tab--active' : ''}`}
                onClick={() => setActiveFilter(tab.id)}
              >
                <span className="notification-center__tab-label">{tab.label}</span>
                <span className="notification-center__tab-count">{tab.count}</span>
              </button>
            );
          })}
        </div>
      )}

      {/* Notifications List or Empty State */}
      {filteredRecords.length === 0 ? (
        <div className="notification-center__body">
          <div className="notification-center__empty">
            <span className="notification-center__empty-icon" aria-hidden="true">
              <BellIcon size={18} strokeWidth={1.6} />
            </span>
            <strong>{emptyStateCopy.title}</strong>
            <p>{emptyStateCopy.desc}</p>
          </div>
        </div>
      ) : (
        <div className="notification-center__list scroll-quiet">
          {groupedSections.map((group) => (
            <section key={group.id} className="notification-center__group">
              <h2
                className={`ui-eyebrow notification-center__section${
                  group.isNeedsYou ? ' notification-center__section--needs-you' : ''
                }`}
              >
                {group.isNeedsYou && (
                  <span className="notification-center__section-dot" aria-hidden="true" />
                )}
                <span>{group.title}</span>
              </h2>

              {group.records.map((rec) => {
                if (
                  rec.kind?.kind === 'autoSwitchConfirm' &&
                  !rec.resolution &&
                  rec.autoSwitchConfirm
                ) {
                  return <AutoSwitchConfirmCard key={rec.id} rec={rec} />;
                }

                const actor = getNotificationActor(rec, lookups);
                const detail = getNotificationDetail(rec, lookups);
                const statusStr = isWaitingForInput(rec)
                  ? t('notifStatusUnanswered')
                  : rec.isRead
                    ? t('notifStatusRead')
                    : t('notifStatusUnread');

                return (
                  <button
                    key={rec.id}
                    aria-label={`${actor}, ${detail}, ${statusStr}`}
                    className={`notification-row${rec.isRead ? '' : ' notification-row--unread'}`}
                    onClick={() => handleRowClick(rec)}
                    type="button"
                  >
                    <span className={`notification-row__icon ${getIconClass(rec)}`}>
                      {renderIcon(rec)}
                    </span>

                    <span className="notification-row__copy">
                      <span className="notification-row__topline">
                        <span
                          className={
                            rec.isRead
                              ? 'notification-row__actor'
                              : 'notification-row__actor notification-row__actor--unread'
                          }
                        >
                          {actor}
                        </span>
                        <time dateTime={new Date(rec.createdAtUnixMs).toISOString()}>
                          {formatRelativeTime(rec.createdAtUnixMs, undefined, locale)}
                        </time>
                      </span>
                      <span className="notification-row__detail">{detail}</span>
                    </span>

                    {!rec.isRead && (
                      <span aria-hidden="true" className="notification-row__unread" />
                    )}
                  </button>
                );
              })}
            </section>
          ))}
        </div>
      )}

      {/* Footer Settings Button */}
      <div className="notification-center__footer">
        <button
          className="notification-center__settings"
          onClick={handleSettingsClick}
          type="button"
        >
          <span className="notification-center__settings-main">
            <SettingsIcon aria-hidden="true" size={13} strokeWidth={1.8} />
            <span>{t('notifSettingsLink')}</span>
          </span>
          <ChevronRightIcon size={12} className="notification-center__settings-chevron" />
        </button>
      </div>
    </>
  );

  if (embedded) {
    return <div className="notification-center__content">{content}</div>;
  }

  return <div className="notification-center">{content}</div>;
};
