import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Layers } from 'lucide-react';
import {
  swarmChannelActionFromUi,
  swarmKillWorkerFromUi,
  swarmMarkReadFromUi,
  swarmPostFromUi,
  swarmSwitchWorkerModel,
} from '../../../lib/ipc/chat';
import { getWorkspacePeerRadar } from '../../../lib/ipc/workspaceBackend';
import { openFileInCenterWorkbench } from '../../../lib/filePreviewNav';
import { useMessages } from '../../../lib/i18n';
import { subagentsCampaignsMessages } from '../../../lib/i18n/messages/subagentsCampaigns';
import type { SubagentRun, SwarmMember, SwarmState } from '../../../types';
import { SelectMenu } from '../../ui/SelectMenu';
import { SwarmActivityGraph } from './SwarmActivityGraph';
import { SwarmBoardFeed } from './SwarmBoardFeed';
import {
  buildSwarmChannels,
  buildSwarmGraphData,
  formatInspectorModelName,
  type SwarmTab,
} from './swarmBoardHelpers';
import { SwarmOverviewTab } from './SwarmOverviewTab';
import { SwarmPeerRadarPanel } from './SwarmPeerRadarPanel';
import { SwarmRawTab } from './SwarmRawTab';
import { SwarmRosterTab } from './SwarmRosterTab';
import './swarm-board.css';
import './swarm-overview-board.css';
import './swarm-layout-polish.css';

export { formatInspectorModelName };

export interface SwarmBoardInspectorProps {
  threadId?: string | null;
  swarmState: SwarmState;
  parentModelLabel: string;
  parentProvider?: string | null;
  subagentRuns?: SubagentRun[] | null;
  onInspectWorker: (member: SwarmMember) => void;
  onSwarmUpdated?: (nextSwarm: SwarmState) => void;
  onPostMessage?: (message: string, channel: string) => Promise<void> | void;
  onSwitchModel?: (
    name: string,
    model: string,
    provider?: string | null,
    effort?: string | null,
  ) => Promise<void> | void;
  onKillWorker?: (name: string) => Promise<void> | void;
  onMarkRead?: (seq: number) => Promise<void> | void;
  onCreateChannel?: (name: string, topic?: string) => Promise<void> | void;
  onToggleArchiveChannel?: (name: string, archived: boolean) => Promise<void> | void;
}

const SWARM_TAB_ORDER: SwarmTab[] = ['overview', 'feed', 'roster', 'graph', 'raw'];

function findWorkerThreadId(
  member: SwarmMember,
  subagentRuns?: SubagentRun[] | null,
): string | null {
  const matchedRun = (subagentRuns ?? []).find(
    (r) =>
      (member.subagentId && r.subagentId === member.subagentId) ||
      (member.childThreadId && r.childThreadId === member.childThreadId) ||
      r.swarmMemberName?.toLowerCase() === member.name.toLowerCase(),
  );
  return member.childThreadId || matchedRun?.childThreadId || null;
}

export const SwarmBoardInspector: React.FC<SwarmBoardInspectorProps> = ({
  threadId = null,
  swarmState,
  parentModelLabel,
  parentProvider = null,
  subagentRuns = null,
  onInspectWorker,
  onSwarmUpdated,
  onPostMessage,
  onSwitchModel,
  onKillWorker,
  onMarkRead,
  onCreateChannel,
  onToggleArchiveChannel,
}) => {
  const { t } = useMessages(subagentsCampaignsMessages);
  const [activeTab, setActiveTab] = useState<SwarmTab>('graph');
  const [selectedChannel, setSelectedChannel] = useState<string>('all');
  const [highlightedSeq, setHighlightedSeq] = useState<number | null>(null);
  const [composerChannel, setComposerChannel] = useState<string>('main');
  const [composerText, setComposerText] = useState('');
  const [posting, setPosting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [editingWorker, setEditingWorker] = useState<string | null>(null);
  const [switchProvider, setSwitchProvider] = useState('');
  const [switchModel, setSwitchModel] = useState('');
  const [switchingWorker, setSwitchingWorker] = useState(false);
  const [killingWorker, setKillingWorker] = useState<string | null>(null);
  const [peerRadarOpen, setPeerRadarOpen] = useState(false);
  const [peerRadarMeta, setPeerRadarMeta] = useState<{
    available: boolean;
    overlapCount: number;
  }>({ available: false, overlapCount: 0 });
  const postRefs = useRef<Map<number, HTMLElement>>(new Map());
  const composerInputRef = useRef<HTMLInputElement>(null);
  const pendingComposerFocusRef = useRef(false);

  useEffect(() => {
    setSelectedChannel('all');
    setEditingWorker(null);
    setActionError(null);
  }, [threadId, swarmState.swarmId]);

  useEffect(() => {
    if (activeTab !== 'feed' || !pendingComposerFocusRef.current) return;
    pendingComposerFocusRef.current = false;
    composerInputRef.current?.focus();
  }, [activeTab]);

  const members = swarmState.members ?? [];
  const posts = swarmState.posts ?? [];
  const overviewBadgeCount =
    (Array.isArray(swarmState.systemAttention) ? swarmState.systemAttention.length : 0) +
    (Array.isArray(swarmState.viewJson?.attention) ? swarmState.viewJson.attention.length : 0);

  const handleOpenWorkerThread = (member: SwarmMember) => {
    const targetThreadId = findWorkerThreadId(member, subagentRuns);
    if (!targetThreadId) return;
    window.dispatchEvent(
      new CustomEvent('kite:select-thread', {
        detail: { threadId: targetThreadId, mode: 'chat' },
      }),
    );
  };

  const handleMarkRead = async (seq: number) => {
    setActionError(null);
    try {
      if (onMarkRead) {
        await onMarkRead(seq);
      } else if (threadId) {
        const res = await swarmMarkReadFromUi(threadId, seq);
        if (res.swarmState && onSwarmUpdated) {
          onSwarmUpdated(res.swarmState);
        }
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : t('errMarkSwarmRead'));
    }
  };

  const handleCreateChannel = async (name: string, topic?: string) => {
    const clean = name.trim().replace(/^#/, '').toLowerCase();
    if (!clean) return;
    setActionError(null);
    try {
      if (onCreateChannel) {
        await onCreateChannel(clean, topic);
      } else if (threadId) {
        const res = await swarmChannelActionFromUi(threadId, {
          action: 'create',
          channel: clean,
          topic: topic?.trim() || null,
        });
        if (res.swarmState && onSwarmUpdated) {
          onSwarmUpdated(res.swarmState);
        }
      }
      setSelectedChannel(clean);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : t('errCreateSwarmChannel'));
    }
  };

  const handleToggleArchiveChannel = async (name: string, archived: boolean) => {
    const clean = name.trim().replace(/^#/, '').toLowerCase();
    if (!clean || clean === 'main') return;
    setActionError(null);
    try {
      if (onToggleArchiveChannel) {
        await onToggleArchiveChannel(clean, archived);
      } else if (threadId) {
        const res = await swarmChannelActionFromUi(threadId, {
          action: archived ? 'archive' : 'create',
          channel: clean,
        });
        if (res.swarmState && onSwarmUpdated) {
          onSwarmUpdated(res.swarmState);
        }
      }
      if (archived && selectedChannel === clean) {
        setSelectedChannel('all');
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : t('errUpdateSwarmChannel'));
    }
  };

  const handleTabKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const idx = SWARM_TAB_ORDER.indexOf(activeTab);
    if (idx < 0) return;
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      setActiveTab(SWARM_TAB_ORDER[(idx + 1) % SWARM_TAB_ORDER.length]);
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      setActiveTab(SWARM_TAB_ORDER[(idx - 1 + SWARM_TAB_ORDER.length) % SWARM_TAB_ORDER.length]);
    } else if (event.key === 'Home') {
      event.preventDefault();
      setActiveTab(SWARM_TAB_ORDER[0]);
    } else if (event.key === 'End') {
      event.preventDefault();
      setActiveTab(SWARM_TAB_ORDER[SWARM_TAB_ORDER.length - 1]);
    }
  };

  const handleSubmitPost = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = composerText.trim();
    if (!trimmed || posting) return;
    const channel = composerChannel.trim().replace(/^#/, '') || 'main';
    setPosting(true);
    setActionError(null);
    try {
      if (onPostMessage) {
        await onPostMessage(trimmed, channel);
      } else if (threadId) {
        const res = await swarmPostFromUi(threadId, trimmed, channel);
        if (res.swarmState && onSwarmUpdated) {
          onSwarmUpdated(res.swarmState);
        }
      }
      setComposerText('');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : t('errPostSwarmMessage'));
    } finally {
      setPosting(false);
    }
  };

  const handleApplySwitch = async (member: SwarmMember) => {
    const nextModel = switchModel.trim();
    if (!nextModel || switchingWorker) return;
    const nextProvider = switchProvider.trim() || member.provider || null;
    setSwitchingWorker(true);
    setActionError(null);
    try {
      if (onSwitchModel) {
        await onSwitchModel(member.name, nextModel, nextProvider);
      } else if (threadId) {
        const res = await swarmSwitchWorkerModel(threadId, {
          name: member.name,
          model: nextModel,
          provider: nextProvider,
        });
        if (res.swarmState && onSwarmUpdated) {
          onSwarmUpdated(res.swarmState);
        }
      }
      setEditingWorker(null);
      setSwitchModel('');
      setSwitchProvider('');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : t('errSwitchWorkerModel'));
    } finally {
      setSwitchingWorker(false);
    }
  };

  const handleKillWorker = async (member: SwarmMember) => {
    if (killingWorker) return;
    setKillingWorker(member.name);
    setActionError(null);
    try {
      if (onKillWorker) {
        await onKillWorker(member.name);
      } else if (threadId) {
        const res = await swarmKillWorkerFromUi(threadId, member.name);
        if (res.swarmState && onSwarmUpdated) {
          onSwarmUpdated(res.swarmState);
        }
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : t('errKillSwarmWorker'));
    } finally {
      setKillingWorker(null);
    }
  };

  const channels = useMemo(
    () => buildSwarmChannels(swarmState.channels, posts),
    [swarmState.channels, posts],
  );

  const filteredPosts = useMemo(() => {
    if (selectedChannel === 'all') return posts;
    return posts.filter(
      (p) => (p.channel ?? 'main').replace(/^#/, '') === selectedChannel,
    );
  }, [posts, selectedChannel]);

  const memberByName = useMemo(() => {
    const map = new Map<string, SwarmMember>();
    for (const member of members) {
      map.set(member.name.toLowerCase(), member);
    }
    return map;
  }, [members]);

  const scrollToPost = (seq: number) => {
    setSelectedChannel('all');
    setHighlightedSeq(seq);
    const existing = postRefs.current.get(seq);
    if (existing && typeof existing.scrollIntoView === 'function') {
      existing.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    requestAnimationFrame(() => {
      const el = postRefs.current.get(seq);
      if (el && typeof el.scrollIntoView === 'function') {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    });
  };

  const insertComposerTarget = (rawTarget: string) => {
    const normalized = rawTarget.startsWith('@') ? rawTarget : `@${rawTarget}`;
    const clean = normalized.toLowerCase();
    pendingComposerFocusRef.current = true;
    setActiveTab('feed');
    if (clean === '@all') {
      setSelectedChannel('all');
    }
    setComposerText((prev) => {
      const trimmed = prev.trimStart();
      if (!trimmed) return `${normalized} `;
      if (trimmed.toLowerCase().startsWith(clean)) return prev;
      return `${normalized} ${trimmed}`;
    });
    composerInputRef.current?.focus();
    requestAnimationFrame(() => {
      composerInputRef.current?.focus();
    });
  };

  const graphData = useMemo(
    () => buildSwarmGraphData(posts, members),
    [posts, members],
  );

  const workingCount = useMemo(
    () => members.filter((m) => (m.state ?? '').toLowerCase() === 'working').length,
    [members],
  );
  const totalMemberCount = members.length;
  const activeMemberCount = useMemo(
    () => members.filter((m) => (m.state ?? '').toLowerCase() !== 'killed').length,
    [members],
  );
  const memberBadgeLabel =
    activeMemberCount > 0 && activeMemberCount < totalMemberCount
      ? `${activeMemberCount}/${totalMemberCount}`
      : `${totalMemberCount}`;

  useEffect(() => {
    if (!threadId) {
      setPeerRadarMeta({ available: false, overlapCount: 0 });
      return undefined;
    }
    let cancelled = false;
    const poll = async () => {
      try {
        const snapshot = await getWorkspacePeerRadar({
          threadId,
          workspacePath: null,
          maxTokens: 250,
        });
        if (cancelled || !snapshot) return;
        const available =
          snapshot.activeBackend === 'kite_space' ||
          snapshot.peers.length > 0 ||
          snapshot.overlaps.length > 0;
        setPeerRadarMeta({ available, overlapCount: snapshot.overlaps.length });
      } catch (err) {
        console.warn('[SwarmBoardInspector] peer radar probe failed:', err);
      }
    };
    void poll();
    if (workingCount <= 0) return () => { cancelled = true; };
    const timer = window.setInterval(() => {
      void poll();
    }, 6000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [threadId, workingCount, posts.length]);

  const boardTitle = swarmState.title || t('swarmBoardTitleFallback');
  const showPeerRadarToggle = peerRadarMeta.available || peerRadarOpen;
  const showPeerRadarPanel = peerRadarOpen || activeTab === 'overview';
  const hasOverlaps = peerRadarMeta.overlapCount > 0;

  const tabDefs: Array<{
    id: SwarmTab;
    testId: string;
    label: string;
    badge?: string | number;
    badgeTestId?: string;
  }> = [
    {
      id: 'overview',
      testId: 'swarm-tab-overview',
      label: t('swarmTabOverview'),
      badge: overviewBadgeCount > 0 ? overviewBadgeCount : undefined,
      badgeTestId: 'swarm-tab-badge-overview',
    },
    { id: 'feed', testId: 'swarm-tab-feed', label: t('swarmTabBoard'), badge: posts.length },
    {
      id: 'roster',
      testId: 'swarm-tab-members',
      label: t('swarmTabMembers'),
      badge: memberBadgeLabel,
      badgeTestId: 'swarm-tab-badge-members',
    },
    { id: 'graph', testId: 'swarm-tab-graph', label: t('swarmTabGraph') },
    { id: 'raw', testId: 'swarm-tab-raw', label: t('swarmTabRaw') },
  ];

  return (
    <div className="swarm-board" data-testid="swarm-board-inspector">
      <div className="swarm-board__overview">
        <div className="swarm-board__title-row">
          <span className="swarm-board__title" title={boardTitle}>
            {boardTitle}
          </span>
          <div className="swarm-board__header-right" data-testid="swarm-board-status">
            <span
              className={`swarm-board__live-indicator${workingCount > 0 ? ' swarm-board__live-indicator--working' : ''}`}
            >
              <span className="swarm-board__live-dot" aria-hidden="true" />
              <span>{t('liveLabel')}</span>
            </span>
            {workingCount > 0 && (
              <span className="swarm-board__active-count">
                {t('activeCountLabel', { count: workingCount })}
              </span>
            )}
            {showPeerRadarToggle && (
              <button
                type="button"
                data-testid="swarm-peer-radar-header-toggle"
                aria-pressed={peerRadarOpen}
                className={`swarm-board__radar-pill${peerRadarOpen ? ' swarm-board__radar-pill--active' : ''}${hasOverlaps ? ' swarm-board__radar-pill--alert' : ''}`}
                onClick={() => setPeerRadarOpen((open) => !open)}
                title="Toggle KiteSpace Peer Radar"
              >
                <Layers size={11} strokeWidth={1.8} aria-hidden="true" />
                <span>Peer Radar</span>
                {hasOverlaps && (
                  <span
                    className="swarm-board__radar-alert"
                    data-testid="swarm-peer-radar-header-overlaps"
                  >
                    <AlertTriangle size={10} strokeWidth={2} aria-hidden="true" />
                    <span>{peerRadarMeta.overlapCount}</span>
                  </span>
                )}
              </button>
            )}
          </div>
        </div>
      </div>

      <div
        className="swarm-board__subtabs"
        role="tablist"
        aria-label={t('swarmViewsAria')}
        onKeyDown={handleTabKeyDown}
      >
        {tabDefs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            data-testid={tab.testId}
            aria-selected={activeTab === tab.id}
            className={`swarm-board__tab${activeTab === tab.id ? ' swarm-board__tab--active' : ''}`}
            onClick={() => setActiveTab(tab.id)}
          >
            <span>{tab.label}</span>
            {tab.badge !== undefined && (
              <span className="swarm-board__tab-count" data-testid={tab.badgeTestId}>
                {tab.badge}
              </span>
            )}
          </button>
        ))}
      </div>

      {showPeerRadarPanel && (
        <SwarmPeerRadarPanel
          threadId={threadId}
          workingCount={workingCount}
          postCount={posts.length}
          members={members}
          onInspectWorker={onInspectWorker}
        />
      )}

      {activeTab === 'overview' && (
        <SwarmOverviewTab
          swarmState={swarmState}
          members={members}
          posts={posts}
          subagentRuns={subagentRuns}
          onJumpToPost={(seq) => {
            setActiveTab('feed');
            scrollToPost(seq);
          }}
          onInspectWorker={onInspectWorker}
          onOpenWorkerThread={handleOpenWorkerThread}
          onSwitchWorkerModel={(member) => {
            setActiveTab('roster');
            setEditingWorker(member.name);
            setSwitchProvider(member.provider ?? '');
            setSwitchModel(member.model ?? '');
          }}
          onOpenFilePath={(filePath) => openFileInCenterWorkbench({ path: filePath, preview: true })}
          onSendFeedback={(prefill) => {
            pendingComposerFocusRef.current = true;
            setActiveTab('feed');
            setComposerText(prefill);
            composerInputRef.current?.focus();
            requestAnimationFrame(() => composerInputRef.current?.focus());
          }}
        />
      )}

      {activeTab === 'feed' && (
        <SwarmBoardFeed
          channels={channels}
          selectedChannel={selectedChannel}
          onSelectChannel={setSelectedChannel}
          filteredPosts={filteredPosts}
          highlightedSeq={highlightedSeq}
          postRefs={postRefs}
          memberByName={memberByName}
          onInspectWorker={onInspectWorker}
          onInsertTarget={insertComposerTarget}
          onScrollToPost={scrollToPost}
          allPosts={posts}
          swarmChannels={swarmState.channels}
          members={members}
          humanLastReadSeq={swarmState.humanLastReadSeq ?? 0}
          onMarkRead={(seq) => void handleMarkRead(seq)}
          onCreateChannel={(name, topic) => void handleCreateChannel(name, topic)}
          onToggleArchiveChannel={(name, archived) => void handleToggleArchiveChannel(name, archived)}
        />
      )}

      {activeTab === 'roster' && (
        <SwarmRosterTab
          members={members}
          subagentRuns={subagentRuns}
          posts={posts}
          parentProvider={parentProvider}
          parentModelLabel={parentModelLabel}
          editingWorker={editingWorker}
          switchProvider={switchProvider}
          switchModel={switchModel}
          switchingWorker={switchingWorker}
          killingWorker={killingWorker}
          onToggleEditWorker={(member) => {
            setEditingWorker((prev) => (prev === member.name ? null : member.name));
            setSwitchProvider(member.provider ?? '');
            setSwitchModel(member.model ?? '');
          }}
          onChangeSwitchProvider={setSwitchProvider}
          onChangeSwitchModel={setSwitchModel}
          onApplySwitch={(member) => void handleApplySwitch(member)}
          onKillWorker={(member) => void handleKillWorker(member)}
          onInspectWorker={onInspectWorker}
          onOpenWorkerThread={handleOpenWorkerThread}
        />
      )}

      {activeTab === 'graph' && (
        <SwarmActivityGraph
          swarmState={swarmState}
          members={members}
          parentModelLabel={parentModelLabel}
          parentProvider={parentProvider}
          subagentRuns={subagentRuns}
          graphData={graphData}
          posts={posts}
          onInspectWorker={onInspectWorker}
        />
      )}

      {activeTab === 'raw' && <SwarmRawTab swarmState={swarmState} />}

      {actionError && (
        <div className="subagent-inspector__error" role="alert">
          {actionError}
        </div>
      )}

      {activeTab === 'feed' && (
        <form
          className="swarm-board__composer"
          data-testid="swarm-board-composer"
          onSubmit={(e) => void handleSubmitPost(e)}
        >
          <div
            className="swarm-board__quick-targets"
            role="group"
            aria-label={t('quickMentionTargetsAria')}
          >
            <span className="swarm-board__quick-label">{t('targetPrefix')}</span>
            <button
              type="button"
              className="swarm-mention-pill"
              onClick={() => insertComposerTarget('@coordinator')}
            >
              @coordinator
            </button>
            <button
              type="button"
              className="swarm-mention-pill"
              onClick={() => insertComposerTarget('@all')}
            >
              @all
            </button>
          </div>
          <div className="swarm-board__composer-row">
            <SelectMenu
              label={t('targetSwarmChannelLabel')}
              variant="field"
              className="swarm-board__channel-select"
              value={composerChannel}
              triggerLabel={`#${composerChannel}`}
              rows={(channels.length > 0 ? channels : ['main']).map((ch) => ({
                id: ch,
                title: `#${ch}`,
              }))}
              onSelect={(id) => setComposerChannel(id)}
            />
            <input
              ref={composerInputRef}
              type="text"
              className="swarm-board__composer-input"
              value={composerText}
              placeholder={t('composerPlaceholder')}
              disabled={posting}
              onChange={(e) => setComposerText(e.target.value)}
            />
            <button
              type="submit"
              className="swarm-board__composer-submit"
              disabled={posting || !composerText.trim()}
            >
              {t('postButton')}
            </button>
          </div>
        </form>
      )}
    </div>
  );
};
