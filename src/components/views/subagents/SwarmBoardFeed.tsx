import React, { useMemo, useRef } from 'react';
import { Waypoints } from 'lucide-react';
import { useTranscriptLiveEdge } from '../../../motion/useTranscriptMotion';
import type { SwarmBoardPost, SwarmMember } from '../../../types';
import { SubagentRoleIcon } from '../../ui/SubagentRoleIcon';
import {
  authorToneIndex,
  formatPostTime,
  hasSeqReference,
  isStallPost,
  TOKEN_SPLIT_RE,
} from './swarmBoardHelpers';

interface SwarmBoardFeedProps {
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
}) => {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const atBottomRef = useRef(true);
  const feedContentKey = useMemo(() => {
    const last = filteredPosts[filteredPosts.length - 1];
    return `${selectedChannel}:${filteredPosts.length}:${last?.seq ?? 0}:${last?.text.length ?? 0}`;
  }, [selectedChannel, filteredPosts]);
  const { handleScroll } = useTranscriptLiveEdge(scrollRef, selectedChannel, atBottomRef, {
    contentKey: feedContentKey,
    columnSelector: ':self',
    edgeThresholdPx: 28,
  });

  const renderPostBody = (post: SwarmBoardPost) => {
    const parts = post.text.split(TOKEN_SPLIT_RE);
    return parts.map((part, idx) => {
      if (part.startsWith('@')) {
        const cleanName = part.replace(/^@#?/, '').toLowerCase();
        const targetMember = memberByName.get(cleanName);
        return (
          <button
            key={`${post.seq}-m-${idx}`}
            type="button"
            className="swarm-mention-pill"
            onClick={() => {
              if (targetMember) {
                onInspectWorker(targetMember);
              } else if (cleanName === 'coordinator' || cleanName === 'all') {
                onInsertTarget(`@${cleanName}`);
              } else {
                onInsertTarget(part);
              }
            }}
          >
            {part}
          </button>
        );
      }
      if (/^#\d+$/.test(part)) {
        const seqNum = Number(part.slice(1));
        return (
          <button
            key={`${post.seq}-s-${idx}`}
            type="button"
            className="swarm-seq-pill"
            onClick={() => onScrollToPost(seqNum)}
          >
            {part}
          </button>
        );
      }
      return <React.Fragment key={`${post.seq}-t-${idx}`}>{part}</React.Fragment>;
    });
  };

  return (
    <>
      <div className="swarm-board__channels" aria-label="Swarm channels">
        <button
          type="button"
          className={`swarm-channel-pill${selectedChannel === 'all' ? ' swarm-channel-pill--active' : ''}`}
          onClick={() => onSelectChannel('all')}
        >
          All
        </button>
        {channels.map((ch) => (
          <button
            key={ch}
            type="button"
            className={`swarm-channel-pill${selectedChannel === ch ? ' swarm-channel-pill--active' : ''}`}
            onClick={() => onSelectChannel(ch)}
          >
            #{ch}
          </button>
        ))}
      </div>

      <div className="swarm-board__scroll" ref={scrollRef} onScroll={handleScroll}>
        {filteredPosts.length === 0 ? (
          <div className="subagent-inspector__empty">
            <strong>No board posts yet</strong>
            <span>Posts matching this channel will stream here chronologically.</span>
          </div>
        ) : (
          filteredPosts.map((post) => {
            const authorKey = (post.author || 'coordinator').toLowerCase();
            const isCoordinator = authorKey === 'coordinator';
            const authorMember = memberByName.get(authorKey);
            const toneClass = `swarm-author-tone--${authorToneIndex(authorKey)}`;
            const stallFlagged = isStallPost(post.text);
            const replyLinked = hasSeqReference(post.text);
            const roleStatus =
              authorMember?.state === 'working'
                ? 'running'
                : authorMember?.state === 'killed'
                  ? 'killed'
                  : authorMember?.state;

            const cardClass = [
              'swarm-post-card',
              toneClass,
              highlightedSeq === post.seq ? 'swarm-post-card--highlighted' : '',
              stallFlagged
                ? 'swarm-post-card--stall'
                : replyLinked
                  ? 'swarm-post-card--reply'
                  : '',
            ]
              .filter(Boolean)
              .join(' ');

            return (
              <article
                key={post.seq}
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
                    {isCoordinator ? (
                      <span className="swarm-post-card__author-icon" aria-hidden="true">
                        <Waypoints size={12} strokeWidth={1.7} />
                      </span>
                    ) : (
                      <SubagentRoleIcon
                        role={authorMember?.role}
                        name={post.author}
                        status={roleStatus}
                        size={12}
                      />
                    )}
                    <span className="swarm-post-card__author">@{post.author}</span>
                    {post.channel && (
                      <span className="subagent-badge">
                        #{post.channel.replace(/^#/, '')}
                      </span>
                    )}
                  </div>
                  <span className="swarm-post-card__time">
                    {formatPostTime(post.createdAtUnixMs)}
                  </span>
                </div>
                <div className="swarm-post-card__body">{renderPostBody(post)}</div>
              </article>
            );
          })
        )}
      </div>
    </>
  );
};
