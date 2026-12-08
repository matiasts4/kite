import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  ArchiveRestore,
  ArrowDown,
  CheckCheck,
  Plus,
  Search,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { resolvePackCharacter } from '../../../lib/packCharacters';
import { useMessages } from '../../../lib/i18n';
import { subagentsCampaignsMessages } from '../../../lib/i18n/messages/subagentsCampaigns';
import { useTranscriptLiveEdge } from '../../../motion/useTranscriptMotion';
import type { SwarmBoardPost, SwarmChannel, SwarmMember } from '../../../types';
import { PackCharacterAvatar } from '../../ui/PackCharacterAvatar';
import { SelectMenu, type SelectMenuRow } from '../../ui/SelectMenu';
import {
  authorToneIndex,
  formatPostTime,
  hasDoneMarker,
  hasSeqReference,
  isStallPost,
  TOKEN_SPLIT_RE,
} from './swarmBoardHelpers';
import './swarm-overview-board.css';

const ALL_FILTER = '__all__';
const GROUP_WINDOW_MS = 10 * 60 * 1000;
const COLLAPSE_CHAR_LIMIT = 420;
const COLLAPSE_LINE_LIMIT = 8;
const PAGE_STEP = 50;

export interface SwarmBoardFeedProps {
  channels: string[];
  selectedChannel: string;
  onSelectChannel: (channel: string) => void;
  filteredPosts: SwarmBoardPost[];
  highlightedSeq: number | null;
  postRefs: React.MutableRefObject<Map<number, HTMLElement>>;
  memberByName: Map<string, SwarmMember>;
  onInspectWorker: (member: SwarmMember) => void;
  onInsertTarget: (rawTarget: string) => void;
  onScrollToPost: (seq: number) => void;
  allPosts?: SwarmBoardPost[];
  swarmChannels?: SwarmChannel[];
  members?: SwarmMember[];
  humanLastReadSeq?: number;
  onMarkRead?: (seq: number) => Promise<void> | void;
  onCreateChannel?: (name: string, topic?: string) => Promise<void> | void;
  onToggleArchiveChannel?: (name: string, archived: boolean) => Promise<void> | void;
}

function postMentionsTarget(post: SwarmBoardPost, targetLower: string): boolean {
  if ((post.mentions ?? []).some((m) => m.replace(/^@#?/, '').toLowerCase() === targetLower)) return true;
  const matches = post.text.match(/@#?[A-Za-z0-9_.-]+/g) ?? [];
  return matches.some((m) => m.replace(/^@#?/, '').toLowerCase() === targetLower);
}

function isLongPost(text: string): boolean {
  return text.length > COLLAPSE_CHAR_LIMIT || text.split('\n').length > COLLAPSE_LINE_LIMIT;
}

function canGroupWithPrevious(prev: SwarmBoardPost | null, post: SwarmBoardPost, isUnreadBoundary: boolean): boolean {
  if (!prev || isUnreadBoundary || isStallPost(post.text) || isStallPost(prev.text)) return false;
  const authorA = (prev.author || 'coordinator').toLowerCase();
  const authorB = (post.author || 'coordinator').toLowerCase();
  const chanA = (prev.channel || 'main').replace(/^#/, '').toLowerCase();
  const chanB = (post.channel || 'main').replace(/^#/, '').toLowerCase();
  const delta = post.createdAtUnixMs - prev.createdAtUnixMs;
  return authorA === authorB && chanA === chanB && delta >= 0 && delta < GROUP_WINDOW_MS;
}

export const SwarmBoardFeed: React.FC<SwarmBoardFeedProps> = ({
  channels,
  selectedChannel,
  onSelectChannel,
  filteredPosts,
  highlightedSeq,
  postRefs,
  memberByName,
  onInspectWorker,
  onInsertTarget,
  onScrollToPost,
  allPosts,
  swarmChannels,
  members,
  humanLastReadSeq,
  onMarkRead,
  onCreateChannel,
  onToggleArchiveChannel,
}) => {
  const { t } = useMessages(subagentsCampaignsMessages);
  const [searchQuery, setSearchQuery] = useState('');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [fromFilter, setFromFilter] = useState(ALL_FILTER);
  const [toFilter, setToFilter] = useState(ALL_FILTER);
  const [hiddenMembers, setHiddenMembers] = useState<Set<string>>(() => new Set());
  const [followLive, setFollowLive] = useState(true);
  const [atBottom, setAtBottom] = useState(true);
  const [visibleLimit, setVisibleLimit] = useState(PAGE_STEP);
  const [expandedSeqs, setExpandedSeqs] = useState<Set<number>>(() => new Set());
  const [showArchivedChannels, setShowArchivedChannels] = useState(false);
  const [creatingChannel, setCreatingChannel] = useState(false);
  const [newChannelName, setNewChannelName] = useState('');
  const [newChannelTopic, setNewChannelTopic] = useState('');
  const [channelBusy, setChannelBusy] = useState(false);
  const [channelError, setChannelError] = useState<string | null>(null);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const atBottomRef = useRef(true);

  const basePosts = useMemo(() => {
    const source = allPosts ?? filteredPosts;
    if (!allPosts || selectedChannel === 'all') return source;
    return source.filter((p) => (p.channel ?? 'main').replace(/^#/, '') === selectedChannel);
  }, [allPosts, filteredPosts, selectedChannel]);

  const matchingPosts = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return basePosts.filter((post) => {
      const authorKey = (post.author || 'coordinator').toLowerCase();
      if (hiddenMembers.has(authorKey)) return false;
      if (fromFilter !== ALL_FILTER && authorKey !== fromFilter) return false;
      if (toFilter !== ALL_FILTER && !postMentionsTarget(post, toFilter)) return false;
      if (query) {
        const hay = `#${post.seq} @${authorKey} #${(post.channel ?? 'main').toLowerCase()} ${post.text.toLowerCase()}`;
        if (!hay.includes(query)) return false;
      }
      return true;
    });
  }, [basePosts, hiddenMembers, fromFilter, toFilter, searchQuery]);

  useEffect(() => {
    if (highlightedSeq === null) return;
    const idx = matchingPosts.findIndex((p) => p.seq === highlightedSeq);
    if (idx === -1) return;
    const needed = matchingPosts.length - idx;
    setVisibleLimit((prev) => (needed > prev ? needed + 10 : prev));
  }, [highlightedSeq, matchingPosts]);

  const hiddenEarlierCount = Math.max(0, matchingPosts.length - visibleLimit);
  const visiblePosts = useMemo(
    () => (hiddenEarlierCount > 0 ? matchingPosts.slice(hiddenEarlierCount) : matchingPosts),
    [matchingPosts, hiddenEarlierCount],
  );

  const feedContentKey = useMemo(() => {
    if (!followLive) return 'paused';
    const last = visiblePosts[visiblePosts.length - 1];
    return `${selectedChannel}:${visiblePosts.length}:${last?.seq ?? 0}:${last?.text.length ?? 0}`;
  }, [followLive, selectedChannel, visiblePosts]);

  const {
    handleScroll: handleLiveEdgeScroll,
    scrollToBottom: jumpFeedToBottom,
  } = useTranscriptLiveEdge(
    scrollRef,
    selectedChannel,
    atBottomRef,
    {
      contentKey: feedContentKey,
      columnSelector: ':self',
      edgeThresholdPx: 28,
      overflowPauseMinPx: 28,
      onPauseChange: (paused) => {
        setAtBottom(!paused);
      },
    },
  );

  const handleFeedScroll = (e: React.UIEvent<HTMLDivElement>) => {
    handleLiveEdgeScroll(e);
    if (!followLive) {
      atBottomRef.current = false;
    }
  };

  const scrollToLatest = () => {
    setFollowLive(true);
    setAtBottom(true);
    jumpFeedToBottom();
  };

  const participantNames = useMemo(() => {
    const seen = new Set<string>(['coordinator']);
    for (const m of members ?? Array.from(memberByName.values())) seen.add(m.name.toLowerCase());
    for (const p of allPosts ?? filteredPosts) if (p.author) seen.add(p.author.toLowerCase());
    return Array.from(seen);
  }, [members, memberByName, allPosts, filteredPosts]);

  const fromRows: SelectMenuRow[] = useMemo(
    () => [
      { id: ALL_FILTER, title: t('allPostersOption') },
      ...participantNames.map((n) => ({ id: n, title: `@${n}` })),
    ],
    [participantNames, t],
  );
  const toRows: SelectMenuRow[] = useMemo(
    () => [
      { id: ALL_FILTER, title: t('allRecipientsOption') },
      { id: 'all', title: '@all' },
      ...participantNames.map((n) => ({ id: n, title: `@${n}` })),
    ],
    [participantNames, t],
  );
  const channelRows: SelectMenuRow[] = useMemo(
    () => [
      { id: 'all', title: t('allChannelsOption') },
      ...channels.map((ch) => ({ id: ch, title: `#${ch}` })),
    ],
    [channels, t],
  );

  const archivedSet = useMemo(() => {
    const set = new Set<string>();
    for (const ch of swarmChannels ?? []) if (ch.archived) set.add(ch.name.replace(/^#/, ''));
    return set;
  }, [swarmChannels]);

  const activeChannels = useMemo(() => channels.filter((ch) => !archivedSet.has(ch)), [channels, archivedSet]);
  const archivedChannels = useMemo(() => channels.filter((ch) => archivedSet.has(ch)), [channels, archivedSet]);
  const activeFilterCount = (fromFilter !== ALL_FILTER ? 1 : 0) + (toFilter !== ALL_FILTER ? 1 : 0) + hiddenMembers.size;

  const maxSeq = useMemo(
    () => (allPosts ?? filteredPosts).reduce((max, p) => (p.seq > max ? p.seq : max), 0),
    [allPosts, filteredPosts],
  );
  const hasUnread = typeof humanLastReadSeq === 'number' && humanLastReadSeq >= 0 && maxSeq > humanLastReadSeq;
  const firstUnreadSeq = useMemo(() => {
    if (typeof humanLastReadSeq !== 'number' || humanLastReadSeq <= 0) return null;
    return visiblePosts.find((p) => p.seq > humanLastReadSeq)?.seq ?? null;
  }, [visiblePosts, humanLastReadSeq]);

  const handleToggleHideMember = (name: string) => {
    setHiddenMembers((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  };

  const handleCreateChannelSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onCreateChannel || channelBusy) return;
    const clean = newChannelName.trim().replace(/^#/, '');
    if (!clean) return;
    setChannelBusy(true);
    setChannelError(null);
    try {
      await onCreateChannel(clean, newChannelTopic.trim() || undefined);
      setNewChannelName('');
      setNewChannelTopic('');
      setCreatingChannel(false);
    } catch (err) {
      console.warn('[SwarmBoardFeed] Failed to create channel:', err);
      setChannelError(err instanceof Error ? err.message : t('errCreateChannel'));
    } finally {
      setChannelBusy(false);
    }
  };

  const handleToggleArchive = async (name: string, archived: boolean) => {
    if (!onToggleArchiveChannel || channelBusy) return;
    setChannelBusy(true);
    setChannelError(null);
    try {
      await onToggleArchiveChannel(name, archived);
      if (archived && selectedChannel === name) onSelectChannel('all');
    } catch (err) {
      console.warn('[SwarmBoardFeed] Failed to update channel archive state:', err);
      setChannelError(err instanceof Error ? err.message : t('errUpdateChannel'));
    } finally {
      setChannelBusy(false);
    }
  };

  const renderPostBody = (post: SwarmBoardPost) =>
    post.text.split(TOKEN_SPLIT_RE).map((part, idx) => {
      if (part.startsWith('@')) {
        const cleanName = part.replace(/^@#?/, '').toLowerCase();
        const targetMember = memberByName.get(cleanName);
        return (
          <button
            key={`${post.seq}-m-${idx}`}
            type="button"
            className="swarm-mention-pill"
            onClick={() => {
              if (targetMember) onInspectWorker(targetMember);
              else if (cleanName === 'coordinator' || cleanName === 'all') onInsertTarget(`@${cleanName}`);
              else onInsertTarget(part);
            }}
          >
            {part}
          </button>
        );
      }
      if (/^#\d+$/.test(part)) {
        const seqNum = Number(part.slice(1));
        return (
          <button key={`${post.seq}-s-${idx}`} type="button" className="swarm-seq-pill" onClick={() => onScrollToPost(seqNum)}>
            {part}
          </button>
        );
      }
      return <React.Fragment key={`${post.seq}-t-${idx}`}>{part}</React.Fragment>;
    });

  return (
    <div className="swarm-feed">
      <div className="swarm-feed__sticky-top">
        <div className="swarm-feed__toolbar" data-testid="swarm-board-toolbar">
          <div className="swarm-feed__search-wrap">
            <Search size={12} strokeWidth={1.8} className="swarm-feed__search-icon" aria-hidden="true" />
            <input
              type="text"
              data-testid="swarm-board-search"
              aria-label={t('searchBoardPostsAria')}
              className="swarm-feed__search-input"
              placeholder={t('searchBoardPlaceholder')}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
            {searchQuery && (
              <button
                type="button"
                className="swarm-feed__search-clear"
                aria-label={t('clearSearchAria')}
                onClick={() => setSearchQuery('')}
              >
                <X size={11} strokeWidth={2} aria-hidden="true" />
              </button>
            )}
          </div>
          <button
            type="button"
            data-testid="swarm-board-filters-toggle"
            aria-expanded={filtersOpen}
            className={`swarm-feed__tool-btn${filtersOpen || activeFilterCount > 0 ? ' swarm-feed__tool-btn--active' : ''}`}
            onClick={() => setFiltersOpen((prev) => !prev)}
          >
            <SlidersHorizontal size={11} strokeWidth={1.8} aria-hidden="true" />
            <span>
              {activeFilterCount > 0
                ? t('filtersCount', { count: activeFilterCount })
                : t('filtersLabel')}
            </span>
          </button>
          <button
            type="button"
            data-testid="swarm-board-follow-toggle"
            aria-pressed={followLive}
            className={`swarm-feed__tool-btn${followLive ? ' swarm-feed__tool-btn--active' : ''}`}
            onClick={() => {
              const next = !followLive;
              setFollowLive(next);
              atBottomRef.current = next;
              if (next) scrollToLatest();
            }}
          >
            <span>{t('followLabel')}</span>
          </button>
          {onMarkRead && hasUnread && (
            <button type="button" data-testid="swarm-board-mark-read" className="swarm-feed__tool-btn" onClick={() => void onMarkRead(maxSeq)}>
              <CheckCheck size={11} strokeWidth={1.8} aria-hidden="true" />
              <span>{t('markReadLabel')}</span>
            </button>
          )}
        </div>

        {filtersOpen && (
          <div className="swarm-feed__filters" data-testid="swarm-board-filters-panel">
            <div className="swarm-feed__filter-grid">
              <SelectMenu
                label={t('filterByPosterLabel')}
                variant="field"
                className="swarm-feed__filter-select"
                value={fromFilter}
                triggerLabel={
                  fromFilter === ALL_FILTER
                    ? t('fromAll')
                    : t('fromTarget', { target: fromFilter })
                }
                rows={fromRows}
                onSelect={setFromFilter}
              />
              <SelectMenu
                label={t('filterByRecipientLabel')}
                variant="field"
                className="swarm-feed__filter-select"
                value={toFilter}
                triggerLabel={
                  toFilter === ALL_FILTER ? t('toAll') : t('toTarget', { target: toFilter })
                }
                rows={toRows}
                onSelect={setToFilter}
              />
              <SelectMenu
                label={t('filterByChannelLabel')}
                variant="field"
                className="swarm-feed__filter-select"
                value={selectedChannel}
                triggerLabel={selectedChannel === 'all' ? t('channelAll') : `#${selectedChannel}`}
                rows={channelRows}
                onSelect={onSelectChannel}
              />
              {activeFilterCount > 0 && (
                <button
                  type="button"
                  className="swarm-feed__tool-btn"
                  onClick={() => {
                    setFromFilter(ALL_FILTER);
                    setToFilter(ALL_FILTER);
                    setHiddenMembers(new Set());
                  }}
                >
                  {t('resetLabel')}
                </button>
              )}
            </div>
            <div className="swarm-feed__hide-row" data-testid="swarm-board-hide-chips">
              <span className="swarm-feed__hide-label">{t('hideLabelPrefix')}</span>
              {participantNames.map((name) => {
                const isHidden = hiddenMembers.has(name);
                const chipMember = memberByName.get(name);
                return (
                  <button key={name} type="button" aria-pressed={isHidden} className={`swarm-feed__hide-chip${isHidden ? ' swarm-feed__hide-chip--hidden' : ''}`} onClick={() => handleToggleHideMember(name)}>
                    <PackCharacterAvatar
                      isCoordinator={name === 'coordinator'}
                      name={name}
                      role={chipMember?.role}
                      systemRole={chipMember?.systemRole}
                      state={chipMember?.state}
                      size="xs"
                    />
                    <span>@{name}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <div className="swarm-board__channels" aria-label={t('swarmChannelsAria')}>
          <button type="button" className={`swarm-channel-pill${selectedChannel === 'all' ? ' swarm-channel-pill--active' : ''}`} onClick={() => onSelectChannel('all')}>
            {t('allLabel')}
          </button>
          {activeChannels.map((ch) => (
            <span key={ch} className="swarm-feed__channel-group">
              <button type="button" className={`swarm-channel-pill${selectedChannel === ch ? ' swarm-channel-pill--active' : ''}`} onClick={() => onSelectChannel(ch)}>
                #{ch}
              </button>
              {onToggleArchiveChannel && ch !== 'main' && selectedChannel === ch && (
                <button
                  type="button"
                  className="swarm-feed__channel-action"
                  aria-label={t('archiveChannelAria', { channel: ch })}
                  disabled={channelBusy}
                  onClick={() => void handleToggleArchive(ch, true)}
                >
                  <Archive size={11} strokeWidth={1.75} aria-hidden="true" />
                </button>
              )}
            </span>
          ))}
          {archivedChannels.length > 0 && (
            <button type="button" className={`swarm-channel-pill${showArchivedChannels ? ' swarm-channel-pill--active' : ''}`} onClick={() => setShowArchivedChannels((prev) => !prev)}>
              {t('archivedCount', { count: archivedChannels.length })}
            </button>
          )}
          {showArchivedChannels && archivedChannels.map((ch) => (
            <span key={`arch-${ch}`} className="swarm-feed__channel-group">
              <button type="button" className={`swarm-channel-pill${selectedChannel === ch ? ' swarm-channel-pill--active' : ''}`} onClick={() => onSelectChannel(ch)}>
                #{ch}
              </button>
              {onToggleArchiveChannel && (
                <button
                  type="button"
                  className="swarm-feed__channel-action"
                  aria-label={t('unarchiveChannelAria', { channel: ch })}
                  disabled={channelBusy}
                  onClick={() => void handleToggleArchive(ch, false)}
                >
                  <ArchiveRestore size={11} strokeWidth={1.75} aria-hidden="true" />
                </button>
              )}
            </span>
          ))}
          {onCreateChannel && (
            <button type="button" data-testid="swarm-board-new-channel-btn" className="swarm-channel-pill" onClick={() => setCreatingChannel((prev) => !prev)}>
              <Plus size={10} strokeWidth={2} aria-hidden="true" /> {t('newChannelBtn')}
            </button>
          )}
        </div>

        {creatingChannel && onCreateChannel && (
          <form className="swarm-feed__new-channel-form" data-testid="swarm-board-new-channel-form" onSubmit={(e) => void handleCreateChannelSubmit(e)}>
            <input
              type="text"
              aria-label={t('newChannelNameAria')}
              className="swarm-feed__new-channel-input"
              placeholder={t('newChannelNamePlaceholder')}
              value={newChannelName}
              disabled={channelBusy}
              onChange={(e) => setNewChannelName(e.target.value)}
            />
            <input
              type="text"
              aria-label={t('newChannelTopicAria')}
              className="swarm-feed__new-channel-input"
              placeholder={t('newChannelTopicPlaceholder')}
              value={newChannelTopic}
              disabled={channelBusy}
              onChange={(e) => setNewChannelTopic(e.target.value)}
            />
            <button type="submit" className="swarm-feed__tool-btn swarm-feed__tool-btn--active" disabled={channelBusy || !newChannelName.trim()}>
              {t('createLabel')}
            </button>
            <button type="button" className="swarm-feed__tool-btn" onClick={() => { setCreatingChannel(false); setChannelError(null); }}>
              {t('cancelLabel')}
            </button>
          </form>
        )}
        {channelError && <div className="subagent-inspector__error" role="alert">{channelError}</div>}
      </div>

      <div className="swarm-board__scroll" ref={scrollRef} onScroll={handleFeedScroll}>
        {hiddenEarlierCount > 0 && (
          <button type="button" data-testid="swarm-board-show-earlier" className="swarm-feed__earlier-btn" onClick={() => setVisibleLimit((prev) => prev + PAGE_STEP)}>
            {t('showEarlierPosts', { count: hiddenEarlierCount })}
          </button>
        )}

        {visiblePosts.length === 0 ? (
          <div className="subagent-inspector__empty">
            <strong>{t('emptyBoardTitle')}</strong>
            <span>{basePosts.length > 0 ? t('emptyBoardFiltered') : t('emptyBoardDefault')}</span>
          </div>
        ) : (
          visiblePosts.map((post, idx) => {
            const prev = idx > 0 ? visiblePosts[idx - 1] : null;
            const authorKey = (post.author || 'coordinator').toLowerCase();
            const channelKey = (post.channel || 'main').replace(/^#/, '').toLowerCase();
            const stallFlagged = isStallPost(post.text);
            const doneFlagged = !stallFlagged && hasDoneMarker(post.text);
            const isUnreadBoundary = firstUnreadSeq === post.seq;
            const isGrouped = canGroupWithPrevious(prev, post, isUnreadBoundary);

            const isCoordinator = authorKey === 'coordinator';
            const authorMember = memberByName.get(authorKey);
            const packChar = resolvePackCharacter({
              isCoordinator,
              name: post.author,
              role: authorMember?.role,
              systemRole: authorMember?.systemRole,
            });
            const longPost = isLongPost(post.text);
            const isExpanded = !longPost || expandedSeqs.has(post.seq) || highlightedSeq === post.seq || Boolean(searchQuery.trim());
            const cardClass = [
              'swarm-post-card',
              `swarm-author-tone--${authorToneIndex(authorKey)}`,
              packChar.toneClass,
              isGrouped ? 'swarm-post-card--grouped' : '',
              highlightedSeq === post.seq ? 'swarm-post-card--highlighted' : '',
              stallFlagged
                ? 'swarm-post-card--stall'
                : doneFlagged
                  ? 'swarm-post-card--done'
                  : hasSeqReference(post.text)
                    ? 'swarm-post-card--reply'
                    : '',
            ].filter(Boolean).join(' ');

            return (
              <React.Fragment key={post.seq}>
                {isUnreadBoundary && (
                  <div className="swarm-feed__unread-divider" data-testid="swarm-board-unread-divider">
                    <span>{t('unreadDividerNew')}</span>
                  </div>
                )}
                <article
                  data-testid={`swarm-post-${post.seq}`}
                  data-swarm-seq={post.seq}
                  ref={(el) => {
                    if (el) postRefs.current.set(post.seq, el);
                    else postRefs.current.delete(post.seq);
                  }}
                  className={cardClass}
                >
                  <div className="swarm-post-card__meta">
                    <div className="swarm-post-card__author-group">
                      <span className="swarm-post-card__seq">#{post.seq}</span>
                      {!isGrouped && (
                        <>
                          <PackCharacterAvatar
                            isCoordinator={isCoordinator}
                            name={post.author}
                            role={authorMember?.role}
                            systemRole={authorMember?.systemRole}
                            state={authorMember?.state}
                            failureKind={authorMember?.failureKind}
                            size="sm"
                            showStateDot
                          />
                          <span className="swarm-post-card__author">@{post.author}</span>
                          {post.channel && <span className="subagent-badge">#{channelKey}</span>}
                        </>
                      )}
                      {doneFlagged && (
                        <span className="swarm-post-badge swarm-post-badge--done" data-testid={`swarm-post-done-${post.seq}`}>
                          {t('badgeDone')}
                        </span>
                      )}
                      {stallFlagged && (
                        <span className="swarm-post-badge swarm-post-badge--stall" data-testid={`swarm-post-stall-${post.seq}`}>
                          {t('badgeStall')}
                        </span>
                      )}
                    </div>
                    <span className="swarm-post-card__time">{formatPostTime(post.createdAtUnixMs)}</span>
                  </div>
                  <div className={`swarm-post-card__body${!isExpanded ? ' swarm-post-card__body--collapsed' : ''}`}>
                    {renderPostBody(post)}
                  </div>
                  {longPost && (
                    <button
                      type="button"
                      data-testid={`swarm-post-expand-${post.seq}`}
                      className="swarm-post-card__expand-btn"
                      onClick={() => {
                        setExpandedSeqs((prevSet) => {
                          const next = new Set(prevSet);
                          if (next.has(post.seq)) next.delete(post.seq);
                          else next.add(post.seq);
                          return next;
                        });
                      }}
                    >
                      {isExpanded ? t('showLess') : t('showMore')}
                    </button>
                  )}
                </article>
              </React.Fragment>
            );
          })
        )}
      </div>

      {visiblePosts.length > 0 && !atBottom && (
        <button type="button" data-testid="swarm-board-latest" className="swarm-feed__latest-btn" onClick={scrollToLatest}>
          <ArrowDown size={11} strokeWidth={2} aria-hidden="true" />
          <span>{t('latestBtn')}</span>
        </button>
      )}
    </div>
  );
};
