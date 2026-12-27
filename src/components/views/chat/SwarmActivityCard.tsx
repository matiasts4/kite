import React, { useEffect, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import type { ChatItem, SwarmState } from '../../../types';
import { AgentStatusIndicator } from '../../ui/AgentStatusIndicator';
import { BrandLogo } from '../../ui/BrandLogo';
import { PackCharacterAvatar, usePackPixelPreset } from '../../ui/PackCharacterAvatar';
import { SubagentRoleIcon } from '../../ui/SubagentRoleIcon';
import { plainPreviewLine, subscribeInspectionStore } from './SubagentActivityCard';
import { prefersReducedMotion } from '../../../motion/contract';
import {
  getActiveSubagentInspection,
  getActiveSwarmCardItemId,
  openSubagentInRightDock,
  setActiveSwarmCardItemId,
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

const RAW_SWARM_PROTOCOL_RE =
  /^(?:Swarm\s+(?:title\s+set\s+to|created|initialized|closed|stopped)\b|Named\s+swarm\b|\{\s*"|\[done\]\s*$)/i;

export function cleanSwarmPreviewLine(raw: string): string {
  const cleaned = plainPreviewLine(raw);
  if (!cleaned || RAW_SWARM_PROTOCOL_RE.test(cleaned)) {
    return '';
  }
  return cleaned;
}

const SwarmActivityCardInner: React.FC<SwarmActivityCardProps> = ({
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
  const computeIsInspected = (
    detail: OpenRightDockSubagentDetail | null,
    cardItemId: string | null,
  ): boolean =>
    Boolean(
      !isNative &&
        isInspectable &&
        detail &&
        detail.mode === 'swarm' &&
        detail.threadId === threadId &&
        (!detail.swarmId || detail.swarmId === swarmId) &&
        (!cardItemId || cardItemId === item.id),
    );

  const [isInspected, setIsInspected] = useState<boolean>(() =>
    computeIsInspected(getActiveSubagentInspection(), getActiveSwarmCardItemId()),
  );
  useEffect(() => {
    const sync = (detail: OpenRightDockSubagentDetail | null) => {
      const next = computeIsInspected(detail, getActiveSwarmCardItemId());
      setIsInspected((prev) => (prev === next ? prev : next));
    };
    sync(getActiveSubagentInspection());
    return subscribeInspectionStore(sync);
  }, [isNative, isInspectable, threadId, swarmId, item.id]);

  const postSeq = latestPost?.seq ?? meta?.seq ?? null;
  const postAuthor = latestPost?.author || meta?.memberName || null;
  const postChannel = latestPost?.channel || meta?.channel || 'main';
  const postBody = cleanSwarmPreviewLine(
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
      workspaceId,
      mode: 'swarm',
    });
  };

  const cardClass = [
    'chat-subagent-card',
    'chat-swarm-card',
    'chat-swarm-card--calm',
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
              variant="plain"
              size={15}
              status={isRunning ? 'running' : isFailed ? 'failed' : 'completed'}
            />
          </span>
        ) : (
          <PackCharacterAvatar
            isCoordinator
            state={isRunning ? 'working' : isFailed ? 'error' : 'waiting'}
            size="xs"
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
          {isRunning ? <AgentStatusIndicator status="running" size={10} /> : null}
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
            <p className="chat-subagent-card__preview">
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

function areSwarmStatesVisuallyEqual(a?: SwarmState | null, b?: SwarmState | null): boolean {
  if (a === b) return true;
  if (!a || !b) return !a && !b;
  if (
    a.swarmId !== b.swarmId ||
    a.title !== b.title ||
    a.engine !== b.engine ||
    (a.channels?.length ?? 0) !== (b.channels?.length ?? 0)
  ) {
    return false;
  }
  const aMembers = a.members ?? [];
  const bMembers = b.members ?? [];
  if (aMembers.length !== bMembers.length) return false;
  const aShown = Math.min(4, aMembers.length);
  for (let i = 0; i < aShown; i += 1) {
    const ma = aMembers[i]!;
    const mb = bMembers[i]!;
    if (
      ma.name !== mb.name ||
      ma.state !== mb.state ||
      ma.role !== mb.role ||
      ma.systemRole !== mb.systemRole ||
      ma.provider !== mb.provider
    ) {
      return false;
    }
  }
  let aWorking = 0;
  let bWorking = 0;
  for (let i = 0; i < aMembers.length; i += 1) {
    if (aMembers[i]?.state === 'working') aWorking += 1;
    if (bMembers[i]?.state === 'working') bWorking += 1;
  }
  if (aWorking !== bWorking) return false;
  const aPosts = a.posts ?? [];
  const bPosts = b.posts ?? [];
  if (aPosts.length !== bPosts.length) return false;
  if (aPosts.length > 0) {
    const lastA = aPosts[aPosts.length - 1]!;
    const lastB = bPosts[bPosts.length - 1]!;
    if (
      lastA.seq !== lastB.seq ||
      lastA.author !== lastB.author ||
      lastA.channel !== lastB.channel ||
      lastA.text !== lastB.text
    ) {
      return false;
    }
  }
  return true;
}

export const SwarmActivityCard = React.memo(
  SwarmActivityCardInner,
  (prev, next) =>
    prev.threadId === next.threadId &&
    prev.workspaceId === next.workspaceId &&
    prev.enter === next.enter &&
    prev.item.id === next.item.id &&
    prev.item.title === next.item.title &&
    prev.item.detail === next.item.detail &&
    prev.item.text === next.item.text &&
    prev.item.status === next.item.status &&
    Boolean(prev.item.streaming) === Boolean(next.item.streaming) &&
    prev.item.exitCode === next.item.exitCode &&
    prev.item.swarmMeta === next.item.swarmMeta &&
    areSwarmStatesVisuallyEqual(prev.swarmState, next.swarmState),
);
SwarmActivityCard.displayName = 'SwarmActivityCard';
