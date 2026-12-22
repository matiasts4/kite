import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowUpRight,
  Inbox,
  MessagesSquare,
  MoreHorizontal,
  Settings,
  Sparkles,
} from 'lucide-react';
import { invokeCommand } from '../../../../lib/ipc';
import { useMessages } from '../../../../lib/i18n';
import { agentShellHubMessages } from '../../../../lib/i18n/messages/agentShellHub';
import { AgentAvatar } from '../../../AgentAvatar';
import { ArchiveIcon, PlusIcon } from '../../chat/ChatIcons';
import { getThreadPrefetchHandlers } from '../../chat/session/threadPrefetch';
import type { ChatProvider, ExtendedChatThread } from '../../chat/types';
import { AgentAutoPilot } from '../AgentAutoPilot';
import { AgentChatSwitcher, type AgentChatTab } from '../AgentChatSwitcher';
import type { AgentUnifiedHeaderConfig } from './agentChatShellHelpers';

export interface AgentChatHeaderProps {
  agentId: string;
  agentName: string;
  agentAvatar?: string | null;
  effectiveProvider: ChatProvider;
  effectiveWsId?: string | null;
  activeThread: ExtendedChatThread | null;
  timelineItems: ExtendedChatThread['items'];
  tabs: AgentChatTab[];
  selectedId: string | null;
  running: boolean;
  unifiedHeader?: AgentUnifiedHeaderConfig;
  onSelect: (id: string) => void;
  onNew: () => void | Promise<string | null | void>;
  onRename: (id: string, title: string) => void;
  onArchive: (id: string) => void;
  onTogglePin?: (id: string, pinned: boolean) => void;
  onOpenArchived?: () => void;
  onOpenArchivedFallback: () => void;
  onChangePrompt: (val: string) => void;
  onSend: (overridePrompt?: string) => void;
  onSendInitial?: (text: string) => void;
  capturePreSendGeometry: () => void;
}

export const AgentChatHeader: React.FC<AgentChatHeaderProps> = ({
  agentId,
  agentName,
  agentAvatar = null,
  effectiveProvider,
  effectiveWsId,
  activeThread,
  timelineItems,
  tabs,
  selectedId,
  running,
  unifiedHeader,
  onSelect,
  onNew,
  onRename,
  onArchive,
  onTogglePin,
  onOpenArchived,
  onOpenArchivedFallback,
  onChangePrompt,
  onSend,
  onSendInitial,
  capturePreSendGeometry,
}) => {
  const { t } = useMessages(agentShellHubMessages);
  const [moreOpen, setMoreOpen] = useState(false);
  const moreBtnRef = useRef<HTMLButtonElement>(null);
  const moreMenuRef = useRef<HTMLDivElement>(null);
  const autoSlotRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!moreOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMoreOpen(false);
      }
    };
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (moreMenuRef.current?.contains(target) || moreBtnRef.current?.contains(target)) {
        return;
      }
      setMoreOpen(false);
    };
    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('pointerdown', handlePointerDown, true);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('pointerdown', handlePointerDown, true);
    };
  }, [moreOpen]);

  const isHeaderWorking = Boolean(running || (unifiedHeader && unifiedHeader.currentRunningCount > 0));

  return (
    <header className="agent-pane__header agent-pane__header--unified">
      <div className="agent-chat-header__left">
        <AgentAvatar
          id={agentId}
          name={agentName}
          avatar={agentAvatar}
          size={32}
          state={isHeaderWorking ? 'running' : 'idle'}
          variant="avatar"
          label={agentName}
        />
        {unifiedHeader ? (
          <>
            <span className="agent-pane__identity agent-chat-header__identity">
              <h1>{agentName}</h1>
            </span>
            <span className="agent-chat-header__sep" aria-hidden="true">
              ·
            </span>
          </>
        ) : null}

        <AgentChatSwitcher
          agentName={agentName}
          tabs={tabs}
          selectedId={selectedId}
          onSelect={onSelect}
          getTabPrefetchHandlers={(tabId) => getThreadPrefetchHandlers(tabId, agentId)}
          onNew={onNew}
          onRename={onRename}
          onArchive={onArchive}
          onTogglePin={onTogglePin}
          onOpenArchived={() => {
            if (onOpenArchived) onOpenArchived();
            else onOpenArchivedFallback();
          }}
        />

        <button
          type="button"
          className="agent-chat-header__new-btn"
          data-testid="agent-new-chat-btn"
          aria-label={t('newChatWithAgent', { name: agentName })}
          title={t('newChatWithAgent', { name: agentName })}
          onClick={onNew}
        >
          <PlusIcon size={13} strokeWidth={2.5} />
        </button>
      </div>

      <div className="agent-chat-header__right">
        {unifiedHeader && unifiedHeader.currentRunningCount > 0 ? (
          <span className="running-pill running-pill--live">
            <i />
            {t('workingCount', { count: unifiedHeader.currentRunningCount })}
          </span>
        ) : null}

        <div className="agent-chat-header__more-wrap">
          <div ref={autoSlotRef} className="agent-chat-header__auto-slot">
            <AgentAutoPilot
              surface="thread"
              profile={{ id: agentId, name: agentName, engine: effectiveProvider }}
              threadId={activeThread?.id ?? null}
              workspaceId={effectiveWsId ?? null}
              threadRunning={running}
              threadItems={timelineItems}
              onSubmitThreadPrompt={async (nextPrompt) => {
                capturePreSendGeometry();
                if (activeThread?.id) {
                  try {
                    await invokeCommand('start_agent_chat_turn', {
                      threadId: activeThread.id,
                      agentId,
                      prompt: nextPrompt,
                      attachments: [],
                    });
                  } catch {
                    onChangePrompt(nextPrompt);
                    onSend();
                  }
                } else if (onSendInitial) {
                  onSendInitial(nextPrompt);
                } else {
                  onChangePrompt(nextPrompt);
                  onSend();
                }
              }}
            />
          </div>

          <button
            ref={moreBtnRef}
            type="button"
            className={`agent-chat-header__icon-btn${
              moreOpen ? ' agent-chat-header__icon-btn--active' : ''
            }`}
            data-testid="agent-chat-more-btn"
            aria-label={t('moreActionsAria')}
            title={t('moreActionsAria')}
            aria-haspopup="menu"
            aria-expanded={moreOpen}
            onClick={() => setMoreOpen((prev) => !prev)}
          >
            <MoreHorizontal size={15} aria-hidden="true" />
          </button>

          {moreOpen ? (
            <div
              ref={moreMenuRef}
              role="menu"
              className="agent-chat-more__menu"
              data-testid="agent-chat-more-menu"
              aria-label={t('moreActionsAria')}
            >
              {activeThread?.id ? (
                <button
                  type="button"
                  role="menuitem"
                  className="agent-chat-more__item"
                  data-testid="agent-chat-more-open-thread"
                  title={t('openInThreadTitle')}
                  aria-label={t('openInThreadAria')}
                  onClick={() => {
                    setMoreOpen(false);
                    window.dispatchEvent(
                      new CustomEvent('kite:select-thread', {
                        detail: { threadId: activeThread.id, mode: 'chat' },
                      }),
                    );
                  }}
                >
                  <ArrowUpRight size={13} aria-hidden="true" />
                  <span>{t('openInThreadLabel')}</span>
                </button>
              ) : null}

              <button
                type="button"
                role="menuitem"
                className="agent-chat-more__item"
                data-testid="agent-chat-more-archived"
                aria-label={t('archivedChatsWithAgent', { name: agentName })}
                title={t('archivedChatsTitle')}
                onClick={() => {
                  setMoreOpen(false);
                  if (onOpenArchived) onOpenArchived();
                  else onOpenArchivedFallback();
                }}
              >
                <ArchiveIcon size={13} />
                <span>{t('archivedChatsTitle')}</span>
              </button>

              {unifiedHeader?.onOpenRooms ? (
                <button
                  type="button"
                  role="menuitem"
                  className="agent-chat-more__item"
                  data-testid="agent-chat-more-rooms"
                  aria-label={t('openAgentRoomsAria')}
                  title={t('openAgentRoomsTitle')}
                  onClick={() => {
                    setMoreOpen(false);
                    unifiedHeader.onOpenRooms?.();
                  }}
                >
                  <MessagesSquare size={13} aria-hidden="true" />
                  <span>{t('rooms')}</span>
                </button>
              ) : null}

              <button
                type="button"
                role="menuitem"
                className="agent-chat-more__item"
                data-testid="agent-chat-more-auto"
                onClick={() => {
                  setMoreOpen(false);
                  const trigger = autoSlotRef.current?.querySelector<HTMLButtonElement>(
                    '.agent-auto__trigger, .agent-auto__capsule',
                  );
                  trigger?.click();
                }}
              >
                <Sparkles size={13} aria-hidden="true" />
                <span>{t('autoModeItemLabel')}</span>
              </button>
            </div>
          ) : null}
        </div>

        {unifiedHeader ? (
          <>
            <button
              type="button"
              className={`agent-header-btn${
                unifiedHeader.inspectorVisible ? ' agent-header-btn--active' : ''
              } agent-pane__inspector-toggle`}
              aria-label={t('toggleInspectorAria')}
              aria-pressed={unifiedHeader.inspectorVisible}
              title={
                unifiedHeader.inspectorVisible
                  ? t('hideControlPanelTitle')
                  : t('showControlPanelTitle')
              }
              onClick={unifiedHeader.onToggleInspector}
            >
              <Inbox size={13} aria-hidden="true" />
              <span>{t('inspectorLabel')}</span>
              {unifiedHeader.needsYouCount > 0 || unifiedHeader.sensitiveApprovalCount > 0 ? (
                <span
                  className={`agent-header-btn__count${
                    unifiedHeader.sensitiveApprovalCount > 0
                      ? ' agent-header-btn__count--sensitive'
                      : ''
                  }`}
                  data-testid="agent-inspector-approval-count"
                  aria-label={
                    unifiedHeader.sensitiveApprovalCount > 0
                      ? unifiedHeader.sensitiveModules.length > 0
                        ? t(
                            unifiedHeader.sensitiveApprovalCount === 1
                              ? 'sensitiveApprovalOneWithModules'
                              : 'sensitiveApprovalManyWithModules',
                            {
                              count: unifiedHeader.sensitiveApprovalCount,
                              modules: unifiedHeader.sensitiveModules.join(', '),
                            },
                          )
                        : t(
                            unifiedHeader.sensitiveApprovalCount === 1
                              ? 'sensitiveApprovalOne'
                              : 'sensitiveApprovalMany',
                            { count: unifiedHeader.sensitiveApprovalCount },
                          )
                      : t(
                          unifiedHeader.needsYouCount === 1
                            ? 'itemsNeedYouOne'
                            : 'itemsNeedYouMany',
                          { count: unifiedHeader.needsYouCount },
                        )
                  }
                >
                  <span
                    className={`agent-header-btn__dot${
                      unifiedHeader.sensitiveApprovalCount > 0
                        ? ' agent-header-btn__dot--sensitive'
                        : ''
                    }`}
                    aria-hidden="true"
                  />
                  <span>
                    {unifiedHeader.sensitiveApprovalCount > 0
                      ? unifiedHeader.sensitiveApprovalCount
                      : unifiedHeader.needsYouCount}
                  </span>
                </span>
              ) : unifiedHeader.pendingSuggestionsCount > 0 ? (
                <span
                  className="agent-header-btn__dot"
                  aria-label={t(
                    unifiedHeader.pendingSuggestionsCount === 1
                      ? 'pendingProposalOne'
                      : 'pendingProposalMany',
                    { count: unifiedHeader.pendingSuggestionsCount },
                  )}
                />
              ) : null}
            </button>

            <button
              type="button"
              className="agent-edit-toggle agent-pane__edit"
              onClick={unifiedHeader.onToggleEdit}
              aria-label={t('editAgentAria')}
              aria-pressed={false}
              title={t('editAgentTitle')}
            >
              <Settings size={13} aria-hidden="true" />
              <span>{t('configureLabel')}</span>
            </button>
          </>
        ) : null}
      </div>
    </header>
  );
};
