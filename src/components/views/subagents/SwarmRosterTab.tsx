import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowUpRight,
  ChevronDown,
  ExternalLink,
  Eye,
  EyeOff,
  Search,
  X,
  XCircle,
} from 'lucide-react';
import {
  listChatProviderModels,
  type ChatProviderModelOption,
} from '../../../lib/ipc/chat';
import { PACK_CHARACTERS, resolvePackCharacter } from '../../../lib/packCharacters';
import type { SubagentRun, SwarmBoardPost, SwarmMember } from '../../../types';
import { BrandLogo } from '../../ui/BrandLogo';
import { PackPoseFigure } from '../../ui/PackCharacterAvatar';
import { SelectMenu } from '../../ui/SelectMenu';
import {
  formatInspectorModelName,
  KEEP_PROVIDER_VALUE,
  memberStateDescription,
  SWARM_PROVIDER_OPTIONS,
} from './swarmBoardHelpers';
import './swarm-members-graph-raw.css';
import './swarm-overview-board.css';

const LONG_FILE_PATH_RE = /(^|[^:/\w])((?:[A-Za-z]:[\\/]|\/)(?:[^\s"'`<>|]+[\\/]){2,}[^\s"'`<>|]+)/g;

/**
 * Flattens multiline activity strings and shortens long Windows/POSIX file paths
 * so live shimmer lines never overflow narrow RightDock member cards.
 */
export function formatCompactSwarmActivity(raw: string): string {
  const normalized = raw.replace(/\r?\n+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!normalized) return '';
  return normalized.replace(LONG_FILE_PATH_RE, (_full, prefix: string, pathPart: string) => {
    const segments = pathPart.split(/[\\/]/).filter(Boolean);
    if (segments.length <= 2) return `${prefix}${pathPart}`;
    return `${prefix}…/${segments.slice(-2).join('/')}`;
  });
}

export interface SwarmRosterTabProps {
  members: SwarmMember[];
  subagentRuns?: SubagentRun[] | null;
  posts?: SwarmBoardPost[];
  parentProvider?: string | null;
  parentModelLabel?: string | null;
  editingWorker: string | null;
  switchProvider: string;
  switchModel: string;
  switchingWorker: boolean;
  killingWorker: string | null;
  onToggleEditWorker: (member: SwarmMember) => void;
  onChangeSwitchProvider: (provider: string) => void;
  onChangeSwitchModel: (model: string) => void;
  onApplySwitch: (member: SwarmMember) => void;
  onKillWorker: (member: SwarmMember) => void;
  onInspectWorker: (member: SwarmMember) => void;
  onOpenWorkerThread?: (member: SwarmMember) => void;
}

type RosterBucketKey = 'active' | 'standby' | 'killed';

const ROSTER_GROUPS: Array<{ key: RosterBucketKey; label: string }> = [
  { key: 'active', label: 'Active' },
  { key: 'standby', label: 'Standing by' },
  { key: 'killed', label: 'Killed / Retired' },
];

function resolveRosterBucket(member: SwarmMember): RosterBucketKey {
  const normalized = (member.state ?? 'waiting').trim().toLowerCase();
  if (normalized === 'killed') return 'killed';
  if (normalized === 'working' || Boolean(member.failureKind || member.failureMessage)) {
    return 'active';
  }
  return 'standby';
}

function countMemberUnread(member: SwarmMember, posts: SwarmBoardPost[]): number {
  if (typeof member.lastReadSeq !== 'number' || posts.length === 0) return 0;
  const selfName = member.name.trim().toLowerCase();
  const memberChannels = new Set(
    (member.channels ?? ['main']).map((ch) => ch.replace(/^#/, '').trim().toLowerCase()),
  );
  let unread = 0;
  for (const post of posts) {
    if (post.seq <= member.lastReadSeq) continue;
    if ((post.author ?? '').trim().toLowerCase() === selfName) continue;
    const ch = (post.channel ?? 'main').replace(/^#/, '').trim().toLowerCase();
    const mentions = (post.mentions ?? []).map((m) => m.replace(/^@#?/, '').trim().toLowerCase());
    if (
      memberChannels.has(ch) ||
      mentions.includes(selfName) ||
      mentions.includes('all') ||
      post.text.toLowerCase().includes(`@${selfName}`) ||
      post.text.toLowerCase().includes('@all')
    ) {
      unread += 1;
    }
  }
  return unread;
}

export const SwarmRosterTab: React.FC<SwarmRosterTabProps> = ({
  members,
  subagentRuns = null,
  posts,
  parentProvider = null,
  parentModelLabel = null,
  editingWorker,
  switchProvider,
  switchModel,
  switchingWorker,
  killingWorker,
  onToggleEditWorker,
  onChangeSwitchProvider,
  onChangeSwitchModel,
  onApplySwitch,
  onKillWorker,
  onInspectWorker,
  onOpenWorkerThread,
}) => {
  const [modelCatalogByProvider, setModelCatalogByProvider] = useState<
    Record<string, ChatProviderModelOption[]>
  >({});
  const [loadingCatalogProvider, setLoadingCatalogProvider] = useState<string | null>(null);
  const [showKilled, setShowKilled] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  const editedMember = editingWorker
    ? members.find((m) => m.name === editingWorker) ?? null
    : null;
  const effectiveProvider = (switchProvider.trim() || editedMember?.provider || '').trim();

  useEffect(() => {
    if (!editingWorker || !effectiveProvider) return;
    if (Object.prototype.hasOwnProperty.call(modelCatalogByProvider, effectiveProvider)) return;
    if (typeof listChatProviderModels !== 'function') return;

    let cancelled = false;
    setLoadingCatalogProvider(effectiveProvider);
    void Promise.resolve(listChatProviderModels(effectiveProvider))
      .catch((err) => {
        console.warn(
          `[SwarmRosterTab] Failed to load provider models for '${effectiveProvider}':`,
          err,
        );
        return { models: [] as ChatProviderModelOption[] };
      })
      .then((res) => {
        if (cancelled) return;
        const models = Array.isArray(res?.models) ? res.models : [];
        setModelCatalogByProvider((prev) => ({
          ...prev,
          [effectiveProvider]: models,
        }));
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingCatalogProvider((prev) => (prev === effectiveProvider ? null : prev));
        }
      });

    return () => {
      cancelled = true;
    };
  }, [editingWorker, effectiveProvider, modelCatalogByProvider]);

  const { postCountsByAuthor, lastSeqByAuthor } = useMemo(() => {
    const counts = new Map<string, number>();
    const lastSeq = new Map<string, number>();
    for (const post of posts ?? []) {
      const key = (post.author ?? '').trim().toLowerCase();
      if (!key) continue;
      counts.set(key, (counts.get(key) ?? 0) + 1);
      lastSeq.set(key, Math.max(lastSeq.get(key) ?? 0, post.seq));
    }
    return { postCountsByAuthor: counts, lastSeqByAuthor: lastSeq };
  }, [posts]);

  const normalizedQuery = searchQuery.trim().toLowerCase();

  const matchesCoordinator = useMemo(() => {
    if (!normalizedQuery) return true;
    return '@coordinator alpha lobo alfa coordinator orchestrator'.includes(normalizedQuery);
  }, [normalizedQuery]);

  const filteredMembers = useMemo(() => {
    if (!normalizedQuery) return members;
    return members.filter((member) => {
      const packChar = resolvePackCharacter({
        name: member.name,
        role: member.role,
        systemRole: member.systemRole,
      });
      const haystack = [
        `@${member.name}`,
        member.name,
        member.role ?? '',
        member.brief ?? '',
        packChar.name,
        packChar.spanishName,
        packChar.roleTitle,
        member.model ?? '',
        member.provider ?? '',
        member.workspaceMode ?? '',
        member.currentActivity ?? '',
        member.state ?? '',
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(normalizedQuery);
    });
  }, [members, normalizedQuery]);

  const { groupedMembers, killedCount, allKilled } = useMemo(() => {
    const buckets: Record<RosterBucketKey, SwarmMember[]> = {
      active: [],
      standby: [],
      killed: [],
    };
    for (const member of filteredMembers) {
      buckets[resolveRosterBucket(member)].push(member);
    }
    for (const key of Object.keys(buckets) as RosterBucketKey[]) {
      buckets[key].sort((a, b) =>
        a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }),
      );
    }
    const kCount = buckets.killed.length;
    const onlyKilled = filteredMembers.length > 0 && kCount === filteredMembers.length;
    const includeKilled = onlyKilled || showKilled;
    const groups = ROSTER_GROUPS.filter(
      (g) => (g.key !== 'killed' || includeKilled) && buckets[g.key].length > 0,
    ).map((g) => ({
      ...g,
      items: buckets[g.key],
    }));
    return {
      groupedMembers: groups,
      killedCount: kCount,
      allKilled: onlyKilled,
    };
  }, [filteredMembers, showKilled]);

  const anyWorking = useMemo(
    () => members.some((m) => (m.state ?? '').toLowerCase() === 'working'),
    [members],
  );

  const catalogModels = effectiveProvider
    ? modelCatalogByProvider[effectiveProvider] ?? []
    : [];

  const handleOpenThread = (member: SwarmMember, matchedRun?: SubagentRun) => {
    const targetThreadId = member.childThreadId || matchedRun?.childThreadId || null;
    if (!targetThreadId) return;
    if (onOpenWorkerThread) {
      onOpenWorkerThread(
        member.childThreadId ? member : { ...member, childThreadId: targetThreadId },
      );
      return;
    }
    window.dispatchEvent(
      new CustomEvent('kite:select-thread', {
        detail: { threadId: targetThreadId, mode: 'chat' },
      }),
    );
  };

  return (
    <div className="swarm-board__scroll" data-testid="swarm-members-tab">
      <div className="swarm-members__search-row">
        <div className="swarm-members__search-wrap">
          <Search size={13} strokeWidth={1.8} className="swarm-members__search-icon" aria-hidden="true" />
          <input
            type="text"
            data-testid="swarm-members-search"
            aria-label="Search pack members"
            className="swarm-members__search-input"
            placeholder="Search pack members..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
          {searchQuery && (
            <button
              type="button"
              className="swarm-members__search-clear"
              aria-label="Clear member search"
              onClick={() => setSearchQuery('')}
            >
              <X size={11} strokeWidth={2} aria-hidden="true" />
            </button>
          )}
        </div>
        {killedCount > 0 && !allKilled && (
          <button
            type="button"
            data-testid="swarm-members-show-killed"
            aria-pressed={showKilled}
            className={`swarm-members__toggle-btn${showKilled ? ' swarm-members__toggle-btn--active' : ''}`}
            onClick={() => setShowKilled((prev) => !prev)}
          >
            {showKilled ? (
              <EyeOff size={11} strokeWidth={1.75} aria-hidden="true" />
            ) : (
              <Eye size={11} strokeWidth={1.75} aria-hidden="true" />
            )}
            <span>
              {showKilled ? `Hide killed (${killedCount})` : `Show killed (${killedCount})`}
            </span>
          </button>
        )}
      </div>

      {matchesCoordinator && (
        <section
          className="swarm-coordinator-card"
          data-testid="swarm-member-card-coordinator"
          aria-label="Alpha coordinator"
        >
          <PackPoseFigure
            isCoordinator
            state={anyWorking ? 'working' : 'waiting'}
            variant="floating"
            animated
            size="md"
            rigSize={64}
          />
          <div className="swarm-coordinator-card__body">
            <div className="swarm-roster-card__top">
              <div className="swarm-post-card__author-group">
                <span className="swarm-post-card__author">@coordinator</span>
                <span className="pack-archetype-pill">{PACK_CHARACTERS.alpha.name}</span>
                {(parentProvider || parentModelLabel) && (
                  <span className="subagent-badge subagent-badge--hierarchy">
                    {parentProvider && <BrandLogo engine={parentProvider} size={11} />}
                    <span>
                      {parentModelLabel
                        ? formatInspectorModelName(parentModelLabel, parentProvider)
                        : parentProvider}
                    </span>
                  </span>
                )}
              </div>
              <span className="swarm-state-badge">
                <span
                  className={`swarm-state-dot ${anyWorking ? 'swarm-state-dot--working' : 'swarm-state-dot--waiting'}`}
                />
                <span>{anyWorking ? 'Coordinating' : 'Standing by'}</span>
              </span>
            </div>
            <div className={`swarm-post-card__body${anyWorking ? ' pack-shimmer-text' : ''}`}>
              {anyWorking
                ? 'Coordinating active La Manada workers'
                : 'Ready to dispatch and synthesize pack updates'}
            </div>
          </div>
        </section>
      )}

      {filteredMembers.length === 0 ? (
        <div className="subagent-inspector__empty">
          <strong>{members.length === 0 ? 'No swarm members yet' : 'No matching pack members'}</strong>
          <span>
            {members.length === 0
              ? 'Spawned workers, narrators, and monitors will appear here.'
              : 'Try searching by @name, archetype, role, model, or state.'}
          </span>
        </div>
      ) : (
        groupedMembers.map((group) => (
          <section
            key={group.key}
            className="swarm-members__group"
            aria-label={`${group.label} members`}
          >
            <div className="swarm-members__group-label">
              {group.label} ({group.items.length})
            </div>

            {group.items.map((member) => {
              const matchedRun = (subagentRuns ?? []).find(
                (r) =>
                  (member.subagentId && r.subagentId === member.subagentId) ||
                  (member.childThreadId && r.childThreadId === member.childThreadId) ||
                  r.swarmMemberName?.toLowerCase() === member.name.toLowerCase(),
              );
              const stateInfo = memberStateDescription(member, matchedRun);
              const modelLabel = formatInspectorModelName(member.model, member.provider);
              const normalizedState = (member.state ?? 'waiting').trim().toLowerCase();
              const isWorking = normalizedState === 'working';
              const stepCount = matchedRun?.stepCount ?? 0;
              const memberKey = member.name.toLowerCase();
              const postCount = postCountsByAuthor.get(memberKey) ?? 0;
              const lastSeq = lastSeqByAuthor.get(memberKey);
              const unreadCount = posts ? countMemberUnread(member, posts) : 0;
              const sysRole = (member.systemRole ?? '').trim().toLowerCase();
              const hasSystemBadge = sysRole === 'narrator' || sysRole === 'monitor';
              const targetThreadId = member.childThreadId || matchedRun?.childThreadId || null;
              const canOpenThread = Boolean(targetThreadId);
              const packChar = resolvePackCharacter({
                name: member.name,
                role: member.role,
                systemRole: member.systemRole,
              });
              const compactActivity = isWorking
                ? formatCompactSwarmActivity(stateInfo.label)
                : '';

              return (
                <div
                  key={member.name}
                  className={`swarm-roster-card swarm-roster-card--pack ${packChar.toneClass}`}
                  data-testid={`swarm-member-card-${member.name}`}
                >
                  <div className="swarm-roster-card__pack-layout">
                    <PackPoseFigure
                      name={member.name}
                      role={member.role}
                      systemRole={member.systemRole}
                      state={member.failureKind || member.failureMessage ? 'error' : member.state}
                      failureKind={member.failureKind}
                      variant="floating"
                      animated
                      size="md"
                      rigSize={64}
                    />

                    <div className="swarm-roster-card__pack-main">
                      <div className="swarm-roster-card__top">
                        <div className="swarm-post-card__author-group">
                          <span className="swarm-post-card__author">@{member.name}</span>
                          <span className="pack-archetype-pill">{packChar.name}</span>
                          {hasSystemBadge && (
                            <span
                              className={`swarm-system-role-pill swarm-system-role-pill--${sysRole}`}
                              data-testid={`swarm-member-system-role-${member.name}`}
                            >
                              {sysRole}
                            </span>
                          )}
                          {member.state !== 'killed' ? (
                            <button
                              type="button"
                              className="subagent-badge subagent-badge--interactive"
                              aria-label={`Switch model for @${member.name}`}
                              disabled={member.state === 'working'}
                              title={
                                member.state === 'working'
                                  ? 'Wait until worker is sleeping or stopped to switch model'
                                  : 'Click to hot-swap worker provider or model'
                              }
                              onClick={() => onToggleEditWorker(member)}
                            >
                              <BrandLogo engine={member.provider || undefined} size={11} />
                              <span>{modelLabel}</span>
                              <ChevronDown size={11} strokeWidth={1.8} aria-hidden="true" />
                            </button>
                          ) : (
                            <span className="subagent-badge">
                              <BrandLogo engine={member.provider || undefined} size={11} />
                              <span>{modelLabel}</span>
                            </span>
                          )}
                          {member.workspaceMode && (
                            <span className="subagent-badge">{member.workspaceMode}</span>
                          )}
                        </div>
                        <div className="swarm-roster-card__status-right">
                          {typeof lastSeq === 'number' && (
                            <span className="swarm-post-card__seq">#{lastSeq}</span>
                          )}
                          <span className="swarm-state-badge">
                            <span className={`swarm-state-dot ${stateInfo.dotClass}`} />
                            <span>{isWorking ? 'Working' : stateInfo.label}</span>
                          </span>
                        </div>
                      </div>

                      {isWorking && (
                        <div
                          className="swarm-roster-card__activity"
                          data-testid={`swarm-member-activity-${member.name}`}
                          title={stateInfo.label}
                        >
                          <span className="swarm-roster-card__activity-text pack-shimmer-text">
                            {compactActivity}
                          </span>
                        </div>
                      )}

                      {member.failureMessage && (
                        <div className="swarm-roster-card__failure" role="status">
                          {member.failureKind === 'quota' ? 'Quota: ' : ''}
                          {member.failureMessage}
                        </div>
                      )}

                      {(member.role || member.brief) && (
                        <div className="swarm-post-card__body">
                          {member.role || member.brief}
                        </div>
                      )}

                      {editingWorker === member.name && (
                        <div className="swarm-roster-card__switch-panel">
                          <div className="swarm-roster-card__switch-controls">
                            <SelectMenu
                              label={`Target provider for @${member.name}`}
                              variant="field"
                              className="swarm-roster-card__select"
                              value={switchProvider || KEEP_PROVIDER_VALUE}
                              triggerLabel={switchProvider || 'keep provider'}
                              rows={SWARM_PROVIDER_OPTIONS}
                              onSelect={(id) =>
                                onChangeSwitchProvider(id === KEEP_PROVIDER_VALUE ? '' : id)
                              }
                            />
                            <input
                              type="text"
                              aria-label={`Target model for @${member.name}`}
                              className="swarm-roster-card__input"
                              value={switchModel}
                              placeholder="Model id…"
                              onChange={(e) => onChangeSwitchModel(e.target.value)}
                            />
                            <button
                              type="button"
                              className="swarm-roster-card__inspect-btn"
                              aria-label={`Apply switch for @${member.name}`}
                              disabled={!switchModel.trim() || switchingWorker}
                              onClick={() => onApplySwitch(member)}
                            >
                              Apply
                            </button>
                          </div>
                          {loadingCatalogProvider === effectiveProvider &&
                            catalogModels.length === 0 && (
                              <span className="swarm-post-card__time">
                                Loading {effectiveProvider} models…
                              </span>
                            )}
                          {catalogModels.length > 0 && (
                            <div
                              className="swarm-roster-card__model-chips"
                              role="group"
                              aria-label={`Suggested models for ${effectiveProvider}`}
                            >
                              {catalogModels.slice(0, 8).map((opt) => {
                                const active = switchModel.trim() === opt.id;
                                return (
                                  <button
                                    key={opt.id}
                                    type="button"
                                    className={`swarm-model-chip${active ? ' swarm-model-chip--active' : ''}`}
                                    title={opt.id}
                                    onClick={() => onChangeSwitchModel(opt.id)}
                                  >
                                    {opt.label || opt.name || opt.id}
                                  </button>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      )}

                      <div className="swarm-roster-card__actions">
                        <div className="swarm-roster-card__meta-strip">
                          <span className="swarm-post-card__time">
                            Channels: {(member.channels ?? ['main']).map((c) => `#${c}`).join(', ')}
                          </span>
                          {stepCount > 0 && (
                            <span className="subagent-badge">
                              {stepCount} {stepCount === 1 ? 'step' : 'steps'}
                            </span>
                          )}
                          {posts !== undefined && (
                            <span className="subagent-badge">
                              {postCount} {postCount === 1 ? 'post' : 'posts'}
                            </span>
                          )}
                          {unreadCount > 0 && (
                            <span
                              className="swarm-unread-badge"
                              data-testid={`swarm-member-unread-${member.name}`}
                            >
                              {unreadCount} unread
                            </span>
                          )}
                        </div>
                        <div className="swarm-roster-card__btn-group">
                          {member.state !== 'killed' && (
                            <button
                              type="button"
                              className="swarm-roster-card__kill-btn"
                              aria-label={`Kill @${member.name}`}
                              disabled={killingWorker === member.name}
                              onClick={() => onKillWorker(member)}
                            >
                              <XCircle size={11} strokeWidth={1.75} aria-hidden="true" />
                              <span>Kill</span>
                            </button>
                          )}
                          {canOpenThread && (
                            <button
                              type="button"
                              className="swarm-roster-card__thread-btn"
                              data-testid={`swarm-member-open-thread-${member.name}`}
                              aria-label={`Open thread for @${member.name}`}
                              onClick={() => handleOpenThread(member, matchedRun)}
                            >
                              <ExternalLink size={11} strokeWidth={1.75} aria-hidden="true" />
                              <span>Open Thread</span>
                            </button>
                          )}
                          <button
                            type="button"
                            className="swarm-roster-card__inspect-btn"
                            aria-label={`Inspect @${member.name}`}
                            onClick={() => onInspectWorker(member)}
                          >
                            <span>Inspect @{member.name}</span>
                            <ArrowUpRight size={11} strokeWidth={1.75} aria-hidden="true" />
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </section>
        ))
      )}
    </div>
  );
};
