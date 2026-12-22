import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { AgentProfile } from '../../../types';
import { AgentAvatar } from '../../AgentAvatar';
import { SelectMenu, type SelectMenuRow } from '../../ui/SelectMenu';
import { translate, useMessages } from '../../../lib/i18n';
import { agentShellHubMessages } from '../../../lib/i18n/messages/agentShellHub';
import {
  deleteAgentGroup,
  loadAgentGroupMessages,
  postAgentGroupMessage,
  type AgentGroupMessage,
  type AgentGroupRoom,
} from '../../../lib/ipc/agentGroups';
import { stopAgentGroupCascade } from '../../../lib/ipc/agentItems';
import { AgentGroupCreateModal } from './AgentGroupCreateModal';
import './agent-groups.css';

export interface AgentGroupChatViewProps {
  room: AgentGroupRoom;
  agents: AgentProfile[];
  onRoomUpdated?: (room: AgentGroupRoom) => void;
  onRoomDeleted?: (groupId: string) => void;
  onEditRoom?: () => void;
}

interface AgentGroupUpdatedDetail {
  groupId?: string;
  activeAgentIds?: string[];
  latestMessage?: AgentGroupMessage | null;
  error?: string | null;
}

const AUDIENCE_ALL = '__all__';

function slugifyName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function formatMentionToken(name: string): string {
  const trimmed = name.trim();
  return /\s/.test(trimmed) ? `@"${trimmed}"` : `@${trimmed}`;
}

function formatMessageTime(unixMs: number): string {
  if (!Number.isFinite(unixMs) || unixMs <= 0) return '';
  try {
    return new Date(unixMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

function extractBodyMentions(body: string, members: AgentProfile[]): AgentProfile[] {
  const matched: AgentProfile[] = [];
  const seen = new Set<string>();
  const lowerBody = body.toLowerCase();

  for (const member of members) {
    const nameLower = member.name.trim().toLowerCase();
    const slug = slugifyName(member.name);
    const quoted = `@"${nameLower}"`;
    const direct = `@${nameLower}`;
    const slugToken = slug ? `@${slug}` : '';

    if (
      lowerBody.includes(quoted) ||
      (nameLower && new RegExp(`(^|[^a-z0-9_-])${direct.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=$|[^a-z0-9_-])`, 'i').test(body)) ||
      (slugToken && new RegExp(`(^|[^a-z0-9_-])${slugToken.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=$|[^a-z0-9_-])`, 'i').test(body))
    ) {
      if (!seen.has(member.id)) {
        seen.add(member.id);
        matched.push(member);
      }
    }
  }
  return matched;
}

function renderMessageBodyWithMentions(
  body: string,
  members: AgentProfile[]
): React.ReactNode {
  if (members.length === 0) return body;
  const escapedTokens: string[] = [];
  for (const member of members) {
    const name = member.name.trim();
    const slug = slugifyName(name);
    if (name) {
      escapedTokens.push(`@"${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`);
      escapedTokens.push(`@${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`);
    }
    if (slug && slug !== name.toLowerCase()) {
      escapedTokens.push(`@${slug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`);
    }
  }
  if (escapedTokens.length === 0) return body;

  // Match longer tokens first so `@"Ship Guard"` beats `@Ship`.
  escapedTokens.sort((a, b) => b.length - a.length);
  const pattern = new RegExp(`(${escapedTokens.join('|')})`, 'gi');
  const parts = body.split(pattern);

  return parts.map((part, idx) => {
    if (idx % 2 === 1) {
      return (
        <span key={`${part}-${idx}`} className="agent-group__mention-badge">
          {part}
        </span>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

export const AgentGroupChatView: React.FC<AgentGroupChatViewProps> = ({
  room,
  agents,
  onRoomUpdated,
  onRoomDeleted,
  onEditRoom,
}) => {
  const { t } = useMessages(agentShellHubMessages);
  const [messages, setMessages] = useState<AgentGroupMessage[]>([]);
  const [draft, setDraft] = useState('');
  const [replyAudience, setReplyAudience] = useState<string>(AUDIENCE_ALL);
  const [loading, setLoading] = useState(false);
  const [posting, setPosting] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [stoppingCascade, setStoppingCascade] = useState(false);
  const [cascadeStopped, setCascadeStopped] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [respondingAgentIds, setRespondingAgentIds] = useState<string[]>([]);
  const [editOpen, setEditOpen] = useState(false);
  const feedEndRef = useRef<HTMLDivElement | null>(null);

  const memberAgents = useMemo(() => {
    const byId = new Map(agents.map((a) => [a.id, a]));
    return room.memberAgentIds
      .map((id) => byId.get(id))
      .filter((a): a is AgentProfile => Boolean(a));
  }, [agents, room.memberAgentIds]);

  const agentById = useMemo(() => new Map(agents.map((a) => [a.id, a])), [agents]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setRespondingAgentIds([]);
    setReplyAudience(AUDIENCE_ALL);
    void loadAgentGroupMessages(room.id)
      .then((rows) => {
        if (!cancelled) {
          setMessages(Array.isArray(rows) ? rows : []);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(
            err instanceof Error
              ? err.message
              : translate(agentShellHubMessages, 'groupLoadMessagesError')
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [room.id]);

  useEffect(() => {
    let cancelled = false;
    const onGroupUpdated = (event: Event) => {
      const detail = (event as CustomEvent<AgentGroupUpdatedDetail>).detail;
      if (!detail || detail.groupId !== room.id) return;

      if (Array.isArray(detail.activeAgentIds)) {
        setRespondingAgentIds(detail.activeAgentIds);
      }

      if (detail.latestMessage && detail.latestMessage.id) {
        const incoming = detail.latestMessage;
        setMessages((prev) =>
          prev.some((msg) => msg.id === incoming.id) ? prev : [...prev, incoming]
        );
      } else if (!detail.error) {
        void loadAgentGroupMessages(room.id)
          .then((rows) => {
            if (!cancelled && Array.isArray(rows)) {
              setMessages(rows);
            }
          })
          .catch((err) => {
            console.warn('[AgentGroupChatView] Failed to refresh room messages:', err);
          });
      }

      if (typeof detail.error === 'string' && detail.error.trim().length > 0) {
        setError(detail.error);
      }
    };

    window.addEventListener('kite:agent-group-updated', onGroupUpdated);
    return () => {
      cancelled = true;
      window.removeEventListener('kite:agent-group-updated', onGroupUpdated);
    };
  }, [room.id]);

  useEffect(() => {
    if (respondingAgentIds.length === 0) return;
    let cancelled = false;
    const timer = window.setInterval(() => {
      void loadAgentGroupMessages(room.id)
        .then((rows) => {
          if (!cancelled && Array.isArray(rows)) {
            setMessages(rows);
          }
        })
        .catch(() => undefined);
    }, 4000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [room.id, respondingAgentIds.length]);

  useEffect(() => {
    feedEndRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'end' });
  }, [messages.length]);

  const draftMentions = useMemo(
    () => extractBodyMentions(draft, memberAgents),
    [draft, memberAgents]
  );

  const activeAudienceLabel = useMemo(() => {
    if (draftMentions.length > 0) {
      return t('groupAudienceMentions', {
        mentions: draftMentions.map((m) => `@${m.name}`).join(', '),
      });
    }
    if (replyAudience !== AUDIENCE_ALL) {
      const target = agentById.get(replyAudience);
      if (target) return t('groupAudienceSingle', { name: target.name });
    }
    return t('groupAudienceAll', { count: memberAgents.length });
  }, [draftMentions, replyAudience, agentById, memberAgents.length, t]);

  const audienceRows: SelectMenuRow[] = useMemo(
    () => [
      {
        id: AUDIENCE_ALL,
        title: t('groupAudienceAllOptionTitle', { count: memberAgents.length }),
        detail: t('groupAudienceAllOptionDetail'),
      },
      ...memberAgents.map((member) => ({
        id: member.id,
        title: member.name,
        detail: member.engine,
        engine: member.engine,
      })),
    ],
    [memberAgents, t]
  );

  const handleInsertMention = (member: AgentProfile) => {
    const token = formatMentionToken(member.name);
    setDraft((prev) => {
      if (!prev.trim()) return `${token} `;
      const separator = /\s$/.test(prev) ? '' : ' ';
      return `${prev}${separator}${token} `;
    });
  };

  const handleSend = async () => {
    const body = draft.trim();
    if (!body || posting) return;
    setPosting(true);
    setError(null);
    try {
      const result = await postAgentGroupMessage({
        groupId: room.id,
        body,
        senderKind: 'builder',
        replyAudience: replyAudience === AUDIENCE_ALL ? [] : [replyAudience],
      });
      setMessages((prev) =>
        prev.some((msg) => msg.id === result.message.id) ? prev : [...prev, result.message]
      );
      if (Array.isArray(result.routedAgentIds) && result.routedAgentIds.length > 0) {
        setRespondingAgentIds(result.routedAgentIds);
      }
      setDraft('');
    } catch (err: unknown) {
      setError(
        err instanceof Error
          ? err.message
          : translate(agentShellHubMessages, 'groupSendMessageError')
      );
    } finally {
      setPosting(false);
    }
  };

  const roomReplyMode =
    ((room as AgentGroupRoom & { replyMode?: 'mentions' | 'all' | 'lead' }).replyMode ?? 'mentions');

  const handleStopCascade = async () => {
    if (stoppingCascade) return;
    setStoppingCascade(true);
    setCascadeStopped(false);
    setError(null);
    try {
      await stopAgentGroupCascade(room.id);
      setRespondingAgentIds([]);
      setCascadeStopped(true);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to stop group cascade.');
    } finally {
      setStoppingCascade(false);
    }
  };

  const handleDeleteRoom = async () => {
    if (deleting) return;
    setDeleting(true);
    setError(null);
    try {
      await deleteAgentGroup(room.id);
      onRoomDeleted?.(room.id);
    } catch (err: unknown) {
      setError(
        err instanceof Error
          ? err.message
          : translate(agentShellHubMessages, 'groupDeleteRoomError')
      );
    } finally {
      setDeleting(false);
    }
  };

  return (
    <section className="agent-group" aria-label={t('groupRoomAria', { name: room.name })}>
      <header className="agent-group__header">
        <div className="agent-group__title-block">
          <div className="agent-group__title-row">
            <h2 className="agent-group__title">{room.name}</h2>
            <span className="agent-group__audience-pill" data-testid="group-reply-mode-badge">
              {roomReplyMode}
            </span>
            <span className="agent-group__audience-pill" data-testid="group-audience-pill">
              {activeAudienceLabel}
            </span>
          </div>
          {room.description ? (
            <p className="agent-group__description">{room.description}</p>
          ) : null}
        </div>

        <div className="agent-group__header-meta">
          <div className="agent-group__avatar-stack" aria-label={t('groupRoomMembersAria')}>
            {memberAgents.map((member) => (
              <span
                key={member.id}
                className="agent-group__avatar-item"
                title={member.name}
              >
                <AgentAvatar
                  id={member.id}
                  name={member.name}
                  avatar={member.avatar}
                  size={30}
                  label={member.name}
                />
              </span>
            ))}
          </div>

          <div className="agent-group__header-actions">
            <button
              type="button"
              className="chrome-button"
              data-testid="group-stop-cascade-btn"
              disabled={stoppingCascade}
              onClick={() => void handleStopCascade()}
            >
              {stoppingCascade ? 'Stopping…' : 'Stop cascade'}
            </button>
            <button
              type="button"
              className="chrome-button"
              onClick={() => {
                if (onEditRoom) {
                  onEditRoom();
                } else {
                  setEditOpen(true);
                }
              }}
            >
              {t('groupEditRoom')}
            </button>
            <button
              type="button"
              className="danger-button"
              disabled={deleting}
              onClick={() => void handleDeleteRoom()}
            >
              {deleting ? t('groupDeletingRoom') : t('groupDeleteRoom')}
            </button>
          </div>
        </div>
      </header>

      {cascadeStopped ? (
        <div className="agent-group__banner" role="status" data-testid="group-cascade-stopped-banner">
          Cascade stopped. Further chained agent replies are paused.
        </div>
      ) : null}

      {error ? (
        <div className="agent-group__banner" role="alert">
          {error}
        </div>
      ) : null}

      <div className="agent-group__feed" role="log" aria-label={t('groupMessagesAria')}>
        {loading && messages.length === 0 ? (
          <div className="agent-group__empty">{t('groupLoadingHistory')}</div>
        ) : messages.length === 0 ? (
          <div className="agent-group__empty">{t('groupEmptyMessages')}</div>
        ) : (
          messages.map((msg) => {
            const senderAgent =
              msg.senderKind === 'agent' ? agentById.get(msg.senderId) : undefined;
            const routedIds = msg.audience.length > 0 ? msg.audience : msg.mentionedAgentIds;
            const haltedByGuard = msg.turnDepth >= 3 && routedIds.length === 0;
            const senderKindLabel =
              msg.senderKind === 'agent'
                ? t('groupSenderKindAgent')
                : msg.senderKind === 'builder'
                  ? t('groupSenderKindBuilder')
                  : msg.senderKind;

            return (
              <article
                key={msg.id}
                className={`agent-group__message${
                  msg.senderKind === 'builder' ? ' agent-group__message--builder' : ''
                }`}
              >
                {msg.senderKind === 'agent' ? (
                  <AgentAvatar
                    id={msg.senderId}
                    name={msg.senderName}
                    avatar={senderAgent?.avatar}
                    size={30}
                    label={msg.senderName}
                  />
                ) : (
                  <span className="agent-group__sender-badge-avatar" aria-hidden="true">
                    {msg.senderName.slice(0, 1).toUpperCase()}
                  </span>
                )}

                <div className="agent-group__message-content">
                  <div className="agent-group__message-meta">
                    <span className="agent-group__sender-name">{msg.senderName}</span>
                    <span className="agent-group__role-pill">{senderKindLabel}</span>
                    {msg.turnDepth > 0 ? (
                      <span className="agent-group__role-pill">
                        {t('groupTurnDepth', { depth: msg.turnDepth })}
                      </span>
                    ) : null}
                    <span className="agent-group__timestamp">
                      {formatMessageTime(msg.createdAtUnixMs)}
                    </span>
                  </div>

                  <p className="agent-group__message-body">
                    {renderMessageBodyWithMentions(msg.body, memberAgents)}
                  </p>

                  {routedIds.length > 0 || haltedByGuard ? (
                    <div className="agent-group__routing-row">
                      <span className="agent-group__routing-label">{t('groupRoutedTo')}</span>
                      {haltedByGuard ? (
                        <span className="agent-group__route-chip agent-group__route-chip--halted">
                          {t('groupLoopGuardHalted', { depth: msg.turnDepth })}
                        </span>
                      ) : (
                        routedIds.map((targetId) => {
                          const target = agentById.get(targetId);
                          return (
                            <span key={targetId} className="agent-group__route-chip">
                              @{target?.name ?? targetId}
                            </span>
                          );
                        })
                      )}
                    </div>
                  ) : null}
                </div>
              </article>
            );
          })
        )}
        <div ref={feedEndRef} />
      </div>

      {respondingAgentIds.length > 0 ? (
        <div
          className="agent-group__responding-bar"
          data-testid="group-responding-bar"
          role="status"
          aria-live="polite"
        >
          <span className="agent-group__responding-dot" aria-hidden="true" />
          <span className="agent-group__responding-label">
            {t('groupRespondingLabel', {
              names: respondingAgentIds
                .map((id) => `@${agentById.get(id)?.name ?? id}`)
                .join(', '),
            })}
          </span>
        </div>
      ) : null}

      <footer className="agent-group__composer">
        <div className="agent-group__composer-tools">
          <div className="agent-group__mention-chips" aria-label={t('groupQuickMentionsAria')}>
            {memberAgents.map((member) => (
              <button
                key={member.id}
                type="button"
                className="agent-group__mention-chip-btn"
                onClick={() => handleInsertMention(member)}
              >
                +{formatMentionToken(member.name)}
              </button>
            ))}
          </div>

          <SelectMenu
            label={t('groupReplyAudienceLabel')}
            variant="toolbar"
            value={replyAudience}
            rows={audienceRows}
            onSelect={(id) => setReplyAudience(id)}
          />
        </div>

        <div className="agent-group__composer-row">
          <textarea
            aria-label={t('groupComposerAria')}
            className="agent-group__composer-input"
            placeholder={t('groupComposerPlaceholder')}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void handleSend();
              }
            }}
          />
          <button
            type="button"
            className="primary-button agent-group__send-btn"
            disabled={posting || !draft.trim()}
            onClick={() => void handleSend()}
          >
            {posting ? t('groupSending') : t('groupSend')}
          </button>
        </div>
      </footer>

      <AgentGroupCreateModal
        isOpen={editOpen}
        agents={agents}
        workspaceId={room.workspaceId}
        initialRoom={room}
        onClose={() => setEditOpen(false)}
        onSaved={(updated) => onRoomUpdated?.(updated)}
      />
    </section>
  );
};
