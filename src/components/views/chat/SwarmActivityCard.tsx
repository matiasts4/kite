import React, { useEffect, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import type { ChatItem, SwarmState } from '../../../types';
import { AgentStatusIndicator } from '../../ui/AgentStatusIndicator';
import { BrandLogo } from '../../ui/BrandLogo';
import { PackCharacterAvatar, usePackPixelPreset } from '../../ui/PackCharacterAvatar';
import { SubagentRoleIcon } from '../../ui/SubagentRoleIcon';
import { plainPreviewLine } from './SubagentActivityCard';
import { prefersReducedMotion } from '../../../motion/contract';
import {
  getActiveSubagentInspection,
  getActiveSwarmCardItemId,
  openSubagentInRightDock,
  setActiveSwarmCardItemId,
  SUBAGENT_INSPECTION_CHANGE_EVENT,
  type OpenRightDockSubagentDetail,
} from '../../../lib/subagentNav';
import { NATIVE_SWARM_SIDECAR_ID } from '../../../lib/ipc/nativeSwarm';
import { openSidecarInRightDock } from '../../../lib/sidecarNav';
import { useMessages } from '../../../lib/i18n/react';
import { chatComposerToolsMessages } from '../../../lib/i18n/messages/chatComposerTools';

export interface SwarmActivityCardProps {
  item: ChatItem;
  threadId?: string;
  workspaceId?: string | null;
  swarmState?: SwarmState | null;
  enter?: boolean;
}

export const SwarmActivityCard: React.FC<SwarmActivityCardProps> = ({
  item,
  threadId,
  workspaceId = null,
  swarmState = null,
  enter = false,
}) => {
  const { t } = useMessages(chatComposerToolsMessages);
  const [pixelPreset] = usePackPixelPreset();
  const meta = item.swarmMeta;
  const isNative = swarmState?.engine === 'native' || meta?.engine === 'native';
  const swarmId = swarmState?.swarmId || meta?.swarmId || item.id;
  const title = swarmState?.title || meta?.swarmTitle || item.title || 'Swarm';
  const members = swarmState?.members ?? [];
  const latestPost = swarmState?.posts?.[swarmState.posts.length - 1] ?? null;
  const workingCount = members.filter((m) => m.state === 'working').length;
  const isFailed =
    item.status === 'failed' || (typeof item.exitCode === 'number' && item.exitCode !== 0);
  const isRunning =
    workingCount > 0 ||
    Boolean(item.streaming) ||
    item.status === 'running' ||
    item.status === 'inProgress';

  const isInspectable =
    Boolean(threadId) &&
    (isNative ||
      members.length > 0 ||
      (swarmState?.posts?.length ?? 0) > 0 ||
      (swarmState?.channels?.length ?? 0) > 0);
  const [activeInspection, setActiveInspection] = useState<OpenRightDockSubagentDetail | null>(() =>
    getActiveSubagentInspection(),
  );
  const [activeCardItemId, setActiveCardItemId] = useState<string | null>(() =>
    getActiveSwarmCardItemId(),
  );
  useEffect(() => {
    const handler = (ev: Event) => {
      setActiveInspection((ev as CustomEvent<OpenRightDockSubagentDetail | null>).detail ?? null);
      setActiveCardItemId(getActiveSwarmCardItemId());
    };
    window.addEventListener(SUBAGENT_INSPECTION_CHANGE_EVENT, handler);
    return () => window.removeEventListener(SUBAGENT_INSPECTION_CHANGE_EVENT, handler);
  }, []);

  const isInspected = Boolean(
    !isNative &&
      isInspectable &&
      activeInspection &&
      activeInspection.mode === 'swarm' &&
      activeInspection.threadId === threadId &&
      (!activeInspection.swarmId || activeInspection.swarmId === swarmId) &&
      (!activeCardItemId || activeCardItemId === item.id),
  );

  const postSeq = latestPost?.seq ?? meta?.seq ?? null;
  const postAuthor = latestPost?.author || meta?.memberName || null;
  const postChannel = latestPost?.channel || meta?.channel || 'main';
  const postBody = plainPreviewLine(
    latestPost?.text || meta?.postText || meta?.brief || item.detail || item.text || '',
  );
  const shownMembers = members.slice(0, 4);
  const extraMembers = Math.max(0, members.length - shownMembers.length);

  const handleOpen = () => {
    if (!isInspectable || !threadId) return;
    if (isNative) {
      openSidecarInRightDock({
        sidecarId: NATIVE_SWARM_SIDECAR_ID,
        title: title || 'Swarm',
        workspaceId,
      });
      return;
    }
    setActiveSwarmCardItemId(item.id);
    openSubagentInRightDock({
      threadId,
      swarmId,
      mode: 'swarm',
      workspaceId,
    });
  };

  const cardClass = [
    'chat-subagent-card',
    'chat-swarm-card',
    isRunning ? 'chat-subagent-card--running' : isFailed ? 'chat-subagent-card--failed' : 'chat-subagent-card--completed',
    isInspected ? 'chat-subagent-card--active' : '',
    !isInspectable ? 'chat-subagent-card--static' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const content = (
    <>
      <div className="chat-subagent-card__header">
        {isNative ? (
          <span aria-hidden="true" className="chat-subagent-card__icon">
            <SubagentRoleIcon
              scope="swarm"
              typeName="orchestrator"
              variant="badge"
              size={20}
              status={isRunning ? 'running' : isFailed ? 'failed' : 'completed'}
            />
          </span>
        ) : (
          <PackCharacterAvatar
            isCoordinator
            state={isRunning ? 'working' : isFailed ? 'error' : 'waiting'}
            size="md"
            pixelPreset={pixelPreset}
            className="chat-swarm-card__alpha-avatar"
          />
        )}
        <span className="chat-subagent-card__title">{title}</span>
        {isNative ? (
          <span className="chat-subagent-card__pill chat-subagent-card__pill--native">
            <span className="chat-subagent-card__pill-text">{t('nativeBadge')}</span>
          </span>
        ) : null}
        {members.length > 0 ? (
          <span className="chat-subagent-card__pill chat-subagent-card__pill--count">
            <span className="chat-subagent-card__pill-text">
              {workingCount > 0
                ? t('swarmWorkingCount', { working: workingCount, total: members.length })
                : t('swarmWorkersCount', { count: members.length })}
            </span>
          </span>
        ) : null}
        {postSeq ? (
          <span className="chat-subagent-card__pill chat-subagent-card__pill--seq">
            <span className="chat-subagent-card__pill-text">#{postSeq}</span>
          </span>
        ) : null}
        <span className="chat-subagent-card__spacer" />
        <span className="chat-subagent-card__telemetry">
          {isRunning ? <AgentStatusIndicator status="running" size={12} /> : null}
          {isInspectable ? (
            <>
              <span className="chat-subagent-card__inspect-label">
                {isNative ? t('openSwarm') : t('inspectBoard')}
              </span>
              <span className="chat-subagent-card__chevron" aria-hidden="true">
                <ChevronRight size={12} strokeWidth={1.75} aria-hidden="true" />
              </span>
            </>
          ) : null}
        </span>
      </div>

      {(shownMembers.length > 0 || postBody) && (
        <div className="chat-subagent-card__body">
          {shownMembers.length > 0 ? (
            <div className="chat-swarm-card__roster">
              {shownMembers.map((member) => (
                <span key={member.name} className="chat-swarm-member-chip">
                  <PackCharacterAvatar
                    name={member.name}
                    role={member.role}
                    systemRole={member.systemRole}
                    state={member.state}
                    size="xs"
                    pixelPreset={pixelPreset}
                    showStateDot
                  />
                  <span>@{member.name}</span>
                  {member.provider ? <BrandLogo engine={member.provider} size={10} /> : null}
                </span>
              ))}
              {extraMembers > 0 ? (
                <span className="chat-subagent-card__steps">+{extraMembers}</span>
              ) : null}
            </div>
          ) : null}
          {postBody ? (
            <p className={`chat-subagent-card__preview ${isRunning ? 'live-tool-shine' : ''}`}>
              {postAuthor ? `@${postAuthor} · #${postChannel}: ` : ''}
              {postBody}
            </p>
          ) : null}
        </div>
      )}
    </>
  );

  const shouldAnimateEnter = enter && !prefersReducedMotion();

  return (
    <div
      className={
        shouldAnimateEnter
          ? 'chat-subagent-card-wrap chat-subagent-card-wrap--enter'
          : 'chat-subagent-card-wrap'
      }
    >
      {isInspectable ? (
        <button
          type="button"
          className={cardClass}
          data-swarm-id={swarmId}
          onClick={handleOpen}
          aria-label={t('inspectSwarmAria', { title })}
        >
          {content}
        </button>
      ) : (
        <div className={cardClass} data-swarm-id={swarmId}>
          {content}
        </div>
      )}
    </div>
  );
};
