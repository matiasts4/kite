import React from 'react';
import type { AgentProfile } from '../../../types';
import type { RoutineItem } from './types';
import {
  matchWorkspaceForPlace,
  workspaceLabel,
  type WorkspaceLike,
} from '../agents/agentWorkspace';
import { translate, useMessages, type AppLocale } from '../../../lib/i18n';
import { routinesPluginsNotificationsMessages } from '../../../lib/i18n/messages/routinesPluginsNotifications';
import { useRemoteNodes } from '../../../hooks/useRemoteNodes';
import type { RemoteNodeInfo } from '../../../lib/ipc/remote';
import {
  Calendar,
  Play,
  Pencil,
  Trash2,
  Bot,
  ExternalLink,
  Loader2,
  Webhook,
  Zap,
} from './routineIcons';
import { formatCadence, formatCompactFutureTime } from '../RoutinesView';

export interface RoutineCardProps {
  routine: RoutineItem & { nodeId?: string | null };
  agent?: AgentProfile;
  workspaces?: WorkspaceLike[];
  remoteNodes?: RemoteNodeInfo[];
  busy: boolean;
  readOnly: boolean;
  isRunning: boolean;
  isRunNowAvailable: boolean;
  runNowUnavailableReason?: string;
  onRunNow: (routine: RoutineItem) => void;
  onToggle: (routine: RoutineItem, e?: React.MouseEvent) => void;
  onEdit: (routine: RoutineItem) => void;
  onDelete: (routine: RoutineItem) => void;
  onViewHistory?: (routine: RoutineItem) => void;
  onOpenThread?: (routine: RoutineItem, e?: React.MouseEvent) => void;
  onOpenApprovalDot?: (routine: RoutineItem, e?: React.MouseEvent) => void;
}

function formatRelativeTime(timestampMs?: number | null, locale?: AppLocale): string {
  if (!timestampMs) {
    return translate(routinesPluginsNotificationsMessages, 'routineRelativeNever', undefined, locale);
  }
  const diffSec = Math.max(0, Math.floor((Date.now() - timestampMs) / 1000));
  if (diffSec < 10) {
    return translate(routinesPluginsNotificationsMessages, 'routineRelativeJustNow', undefined, locale);
  }
  if (diffSec < 60) {
    return translate(
      routinesPluginsNotificationsMessages,
      'routineRelativeSecondsAgo',
      { count: diffSec },
      locale,
    );
  }
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) {
    return translate(
      routinesPluginsNotificationsMessages,
      'routineRelativeMinutesAgo',
      { count: diffMin },
      locale,
    );
  }
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) {
    return translate(
      routinesPluginsNotificationsMessages,
      'routineRelativeHoursAgo',
      { count: diffHr },
      locale,
    );
  }
  const diffDays = Math.floor(diffHr / 24);
  if (diffDays < 7) {
    return translate(
      routinesPluginsNotificationsMessages,
      'routineRelativeDaysAgo',
      { count: diffDays },
      locale,
    );
  }
  return new Date(timestampMs).toLocaleDateString(locale === 'es' ? 'es' : undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export const RoutineCard: React.FC<RoutineCardProps> = ({
  routine,
  agent,
  workspaces = [],
  remoteNodes,
  busy,
  readOnly,
  isRunning,
  isRunNowAvailable,
  runNowUnavailableReason,
  onRunNow,
  onToggle,
  onEdit,
  onDelete,
  onViewHistory,
  onOpenThread,
  onOpenApprovalDot,
}) => {
  const { locale, t } = useMessages(routinesPluginsNotificationsMessages);
  const { nodes: hookRemoteNodes } = useRemoteNodes();
  const effectiveRemoteNodes = remoteNodes ?? hookRemoteNodes;
  const routineNodeId = routine.nodeId?.trim() || null;
  const matchedRemoteNode = routineNodeId
    ? effectiveRemoteNodes.find((node) => node.id === routineNodeId)
    : undefined;
  const remoteNodeLabel = matchedRemoteNode?.name?.trim() || routineNodeId;
  const agentName = agent?.name || t('routineDefaultAgentName');
  const isAgentAuthor =
    routine.author === 'agent' ||
    (typeof routine.author === 'object' && routine.author?.kind === 'agent');
  const triggerKind = routine.triggerType || 'schedule';
  const isWaitingApproval =
    routine.lastRunStatus === 'waiting_approval' || Boolean(routine.pendingApprovalItemId);
  const linkedSkillsCount = Array.isArray(routine.linkedSkillRefs)
    ? routine.linkedSkillRefs.length
    : 0;

  const runDisabled = busy || readOnly || isRunning || !isRunNowAvailable;
  const runTitle = isRunning
    ? t('routineRunTitleRunning')
    : !isRunNowAvailable
    ? runNowUnavailableReason || t('routineRunTitleUnavailable')
    : t('routineRunTitleReady');

  const statusLabel = routine.lastError
    ? routine.lastError
    : isWaitingApproval
    ? t('routineStatusWaitingApproval')
    : routine.enabled
    ? t('routineStatusNext', { time: formatCompactFutureTime(routine.nextRunAtUnixMs, locale) })
    : t('routineStatusPaused');

  return (
    <li
      className="ui-card__row routine-row"
      style={{
        borderBottom: '1px solid var(--glass-inner-border, var(--block-stroke))',
        padding: '14px 16px',
        display: 'flex',
        flexDirection: 'column',
        gap: '8px',
      }}
    >
      {/* Heading row */}
      <div className="routine-row__heading" style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
        <strong
          title={routine.name}
          style={{
            fontSize: '14px',
            fontWeight: 600,
            color: 'var(--text-primary)',
            flex: 1,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {routine.name}
        </strong>

        {/* Trigger badge */}
        <span
          className="routine-row__badge"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '4px',
            padding: '2px 8px',
            borderRadius: 'var(--pill-radius)',
            fontSize: '11px',
            backgroundColor: 'var(--glass-field-bg, var(--block-fill))',
            border: '1px solid var(--glass-inner-border, var(--block-stroke))',
            color: 'var(--text-secondary)',
          }}
        >
          {triggerKind === 'webhook' ? (
            <>
              <Webhook size={11} />
              <span>{t('routinesTriggerWebhook')}</span>
            </>
          ) : triggerKind === 'on_session_open' ||
            routine.cadence?.kind === 'on_session_open' ||
            (routine.cadence?.kind === 'event' &&
              routine.cadence.eventKind === 'on_session_open') ? (
            <>
              <Zap size={11} />
              <span>{t('routineBadgeSessionOpen')}</span>
            </>
          ) : triggerKind === 'event' ? (
            <>
              <Zap size={11} />
              <span>{t('routinesTriggerEvent')}</span>
            </>
          ) : triggerKind === 'manual' ? (
            <>
              <Play size={11} />
              <span>{t('routinesTriggerManual')}</span>
            </>
          ) : (
            <>
              <Calendar size={11} />
              <span>{formatCadence(routine, locale)}</span>
            </>
          )}
        </span>

        {/* Mode & Gate badges */}
        {routine.routineMode === 'look_around' && (
          <span className="routine-cadence-badge" title={t('routineBadgeLookAroundTitle')}>
            {t('routineBadgeLookAround')}
          </span>
        )}
        {routine.routineMode === 'watch_pr' && (
          <span className="routine-cadence-badge" title={t('routineBadgeWatchPrTitle')}>
            {t('routineBadgeWatchPr')}
          </span>
        )}
        {routine.routineMode === 'safe_background' && (
          <span className="routine-cadence-badge" title={t('routineBadgeSafeBgTitle')}>
            {t('routineBadgeSafeBg')}
          </span>
        )}
        {routine.isolationMode === 'worktree' && (
          <span
            className="routine-row__badge"
            title={t('routineBadgeWorktreeTitle')}
            style={{
              padding: 'var(--space-0, 2px) var(--space-2, 8px)',
              borderRadius: 'var(--pill-radius)',
              fontSize: 'var(--text-badge)',
              backgroundColor: 'var(--glass-field-bg)',
              border: '1px solid var(--glass-inner-border)',
              color: 'var(--text-secondary)',
            }}
          >
            {t('routineBadgeWorktree')}
          </span>
        )}
        {linkedSkillsCount > 0 && (
          <span
            className="routine-row__badge"
            title={t('routineBadgeLinkedSkillsTitle', {
              skills: routine.linkedSkillRefs?.join(', ') ?? '',
            })}
            style={{
              padding: 'var(--space-0, 2px) var(--space-2, 8px)',
              borderRadius: 'var(--pill-radius)',
              fontSize: 'var(--text-badge)',
              backgroundColor: 'var(--glass-field-bg)',
              border: '1px solid var(--glass-inner-border)',
              color: 'var(--text-secondary)',
            }}
          >
            {linkedSkillsCount === 1
              ? t('routineBadgeSkillOne', { count: linkedSkillsCount })
              : t('routineBadgeSkillMany', { count: linkedSkillsCount })}
          </span>
        )}
        {isWaitingApproval && (
          <span
            className="routine-row__badge"
            title={t('routineBadgeWaitingApprovalTitle')}
            style={{
              padding: 'var(--space-0, 2px) var(--space-2, 8px)',
              borderRadius: 'var(--pill-radius)',
              fontSize: 'var(--text-badge)',
              fontWeight: 600,
              backgroundColor: 'var(--warning-tint)',
              border: '1px solid var(--glass-inner-border)',
              color: 'var(--warning-text)',
            }}
          >
            {t('routineBadgeWaitingApproval')}
          </span>
        )}
        {routine.precheckCommand && (
          <span
            className="routine-row__badge"
            title={t('routineBadgePrecheckTitle', {
              expect:
                routine.precheckExpect === 'nonzero'
                  ? t('routinePrecheckExpectNonzeroDesc')
                  : t('routinePrecheckExpectZeroDesc'),
              command: routine.precheckCommand,
            })}
          >
            {routine.precheckExpect === 'nonzero'
              ? t('routineBadgePrecheckNonzero')
              : t('routineBadgePrecheckZero')}
          </span>
        )}
        {routine.oneShot && (
          <span className="routine-row__badge" title={t('routineBadgeOneShotTitle')}>
            {t('routineBadgeOneShot')}
          </span>
        )}
        {routine.deadlineUnixMs && (
          <span
            className="routine-row__badge"
            title={t('routineBadgeDeadlineTitle', {
              date: new Date(routine.deadlineUnixMs).toLocaleString(locale === 'es' ? 'es' : undefined),
            })}
          >
            {routine.deadlineUnixMs <= Date.now()
              ? t('routineBadgeDeadlineExpired')
              : t('routineBadgeDeadline')}
          </span>
        )}

        {routineNodeId && remoteNodeLabel && (
          <span
            className="routine-row__badge"
            data-testid="routine-card-node-badge"
            title={t('routineBadgeRemoteNodeTitle', { node: remoteNodeLabel })}
            aria-label={t('routineBadgeRemoteNodeAria', { node: remoteNodeLabel })}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '5px',
              padding: 'var(--space-0, 2px) var(--space-2, 8px)',
              borderRadius: 'var(--pill-radius)',
              fontSize: 'var(--text-badge, 11px)',
              backgroundColor: 'var(--glass-field-bg, var(--block-fill))',
              border: '1px solid var(--glass-inner-border, var(--block-stroke))',
              color: 'var(--text-secondary)',
            }}
          >
            <span
              aria-hidden="true"
              style={{
                width: '6px',
                height: '6px',
                borderRadius: 'var(--pill-radius)',
                backgroundColor:
                  matchedRemoteNode?.status === 'connected'
                    ? 'var(--status-running)'
                    : matchedRemoteNode?.status === 'error'
                      ? 'var(--status-failed)'
                      : 'var(--text-secondary)',
                flexShrink: 0,
              }}
            />
            <span>{remoteNodeLabel}</span>
          </span>
        )}

        {/* Agent Author badge */}
        {isAgentAuthor && (
          <span
            className="routine-row__badge"
            title={t('routineBadgeAgentCreatedTitle')}
            style={{
              padding: '2px 8px',
              borderRadius: 'var(--pill-radius)',
              fontSize: '11px',
              backgroundColor: 'var(--accent-tint)',
              border: '1px solid var(--accent-tint-strong)',
              color: 'var(--accent)',
            }}
          >
            {t('routineBadgeAgentCreated')}
          </span>
        )}

        {/* Enabled Toggle Switch */}
        <button
          type="button"
          role="switch"
          aria-label={
            routine.enabled
              ? t('routineSwitchPauseAria', { name: routine.name })
              : t('routineSwitchResumeAria', { name: routine.name })
          }
          aria-checked={routine.enabled}
          disabled={busy || readOnly}
          onClick={(e) => onToggle(routine, e)}
          className="ui-switch"
          title={routine.enabled ? t('routineSwitchPauseTitle') : t('routineSwitchResumeTitle')}
        >
          <span className="ui-switch__knob" />
        </button>
      </div>

      {/* Detail row */}
      <div
        className="routine-row__detail"
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: '6px',
          fontSize: '12px',
          color: 'var(--text-secondary)',
        }}
      >
        <Bot size={13} />
        <strong style={{ color: 'var(--text-primary)', fontWeight: 500 }}>
          {agentName}
        </strong>
        {agent?.engine && (
          <span style={{ opacity: 0.7, fontSize: '11px' }}>({agent.engine})</span>
        )}
        <span>·</span>
        <span>{formatCadence(routine, locale)}</span>
        {(() => {
          const boundWs = routine.workspaceId
            ? workspaces.find((w) => w.id === routine.workspaceId)
            : undefined;
          const fallbackPlace = !routine.workspaceId && agent?.placeDisplayNames?.[0]
            ? matchWorkspaceForPlace(agent.placeDisplayNames[0], workspaces)
            : undefined;
          const wsLabel =
            workspaceLabel(boundWs) ||
            workspaceLabel(fallbackPlace) ||
            (routine.workspaceId ? t('routineWorkspaceBound') : null);
          if (!wsLabel) return null;
          return (
            <>
              <span>·</span>
              <span
                title={boundWs?.path || fallbackPlace?.path || routine.workspaceId || undefined}
                style={{ fontFamily: 'var(--font-mono, monospace)', fontSize: '11px' }}
              >
                {wsLabel}
              </span>
            </>
          );
        })()}
      </div>

      {/* Prompt Preview */}
      {routine.prompt && (
        <div
          style={{
            fontSize: '12px',
            lineHeight: '1.4',
            color: 'var(--text-secondary)',
            backgroundColor: 'var(--glass-field-bg, var(--block-fill))',
            padding: '6px 10px',
            borderRadius: 'var(--control-radius)',
            border: '1px solid var(--glass-inner-border, var(--block-stroke))',
          }}
        >
          <div
            style={{
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              display: '-webkit-box',
              WebkitLineClamp: 2,
              WebkitBoxOrient: 'vertical',
            }}
          >
            {routine.prompt}
          </div>
        </div>
      )}

      {/* Footer Row */}
      <div
        className="routine-row__footer"
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          marginTop: '2px',
          fontSize: '11px',
          color: 'var(--text-secondary)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <span
            className={routine.lastError ? 'routine-row__status--error' : undefined}
            style={{
              color: routine.lastError ? 'var(--status-failed)' : 'inherit',
            }}
          >
            {statusLabel}
          </span>

          <span>
            {t('routineLastRun', { time: formatRelativeTime(routine.lastRunAtUnixMs, locale) })}
          </span>
        </div>

        {/* Action buttons */}
        <div className="routine-row__actions" style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
          {isWaitingApproval && onOpenApprovalDot && (
            <button
              type="button"
              onClick={(e) => onOpenApprovalDot(routine, e)}
              className="secondary-button"
              style={{
                padding: 'var(--space-0, 0) var(--space-2, 8px)',
                height: 'var(--vl-control-sm)',
                borderRadius: 'var(--control-radius)',
                fontSize: 'var(--text-caption)',
                fontWeight: 600,
                backgroundColor: 'var(--warning-tint)',
                color: 'var(--warning-text)',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '4px',
                cursor: 'pointer',
              }}
              title={t('routineOpenApprovalDotTitle')}
              aria-label={t('routineOpenApprovalDotAria', { name: routine.name })}
            >
              <span>{t('routineOpenApprovalDot')}</span>
            </button>
          )}
          {onViewHistory && (
            <button
              type="button"
              onClick={() => onViewHistory(routine)}
              className="secondary-button"
              style={{
                padding: '0 8px',
                height: 'var(--vl-control-sm)',
                borderRadius: 'var(--control-radius)',
                fontSize: '11px',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '4px',
                cursor: 'pointer',
              }}
              title={t('routineHistoryBtnTitle')}
              aria-label={t('routineHistoryBtnAria', { name: routine.name })}
            >
              <span>{t('routineHistoryBtn')}</span>
            </button>
          )}
          {routine.lastRunThreadId && onOpenThread && (
            <button
              type="button"
              onClick={(e) => onOpenThread(routine, e)}
              className="secondary-button"
              style={{
                padding: '0 8px',
                height: 'var(--vl-control-sm)',
                borderRadius: 'var(--control-radius)',
                fontSize: '11px',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '4px',
                cursor: 'pointer',
              }}
              title={t('routineOpenLastRunTitle', { threadId: routine.lastRunThreadId })}
            >
              <ExternalLink size={11} />
              <span>{t('routineOpenLastRun')}</span>
            </button>
          )}

          {/* Run Now Button */}
          <button
            type="button"
            disabled={runDisabled}
            onClick={() => onRunNow(routine)}
            className="chrome-button"
            style={{
              width: 'var(--vl-control-sm)',
              height: 'var(--vl-control-sm)',
              borderRadius: 'var(--control-radius)',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: runDisabled ? 'default' : 'pointer',
              color: isRunning ? 'var(--accent)' : 'var(--text-secondary)',
            }}
            title={runTitle}
            aria-label={
              isRunning
                ? t('routineRunNowAriaRunning', { name: routine.name })
                : t('routineRunNowAriaReady', { name: routine.name })
            }
          >
            {isRunning ? (
              <Loader2 size={13} className="routine-row__spinner animate-spin" />
            ) : (
              <Play size={13} />
            )}
          </button>

          {/* Edit Button */}
          <button
            type="button"
            disabled={busy || readOnly}
            onClick={() => onEdit(routine)}
            className="chrome-button"
            style={{
              width: 'var(--vl-control-sm)',
              height: 'var(--vl-control-sm)',
              borderRadius: 'var(--control-radius)',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
              color: 'var(--text-secondary)',
            }}
            title={t('routineEditTitle')}
            aria-label={t('routineEditAria', { name: routine.name })}
          >
            <Pencil size={13} />
          </button>

          {/* Delete Button */}
          <button
            type="button"
            disabled={busy || readOnly}
            onClick={() => onDelete(routine)}
            className="chrome-button routine-row__delete"
            style={{
              width: 'var(--vl-control-sm)',
              height: 'var(--vl-control-sm)',
              borderRadius: 'var(--control-radius)',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'pointer',
              color: 'var(--text-secondary)',
            }}
            title={t('routineDeleteTitle')}
            aria-label={t('routineDeleteAria', { name: routine.name })}
          >
            <Trash2 size={13} />
          </button>
        </div>
      </div>
    </li>
  );
};
