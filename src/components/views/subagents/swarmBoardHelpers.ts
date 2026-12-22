import type {
  SubagentRun,
  SwarmBoardPost,
  SwarmChannel,
  SwarmMember,
} from '../../../types';
import { getAppLocale, translate, type AppLocale } from '../../../lib/i18n';
import { subagentsCampaignsMessages } from '../../../lib/i18n/messages/subagentsCampaigns';
import { formatShortModelLabel } from '../../../lib/subagentNav';
import { formatModelDisplayName } from '../../../lib/modelDisplayName';
import { humanizeActivityText } from '../chat/subagentRunHelpers';
import type { SelectMenuRow } from '../../ui/SelectMenu';

export type SwarmTab = 'overview' | 'feed' | 'roster' | 'graph' | 'raw';

export interface ParsedMentionEdge {
  seq: number;
  from: string;
  to: string;
  channel: string;
  isStall: boolean;
}

export interface SwarmGraphData {
  postCountByAuthor: Map<string, number>;
  edges: ParsedMentionEdge[];
  stallPosts: SwarmBoardPost[];
  batonHolder: string | null;
}

export interface SwarmTopologyEdge {
  id: string;
  fromId: string;
  toId: string;
  seqs: number[];
  latestSeq: number;
  count: number;
  channel: string;
  hasStall: boolean;
  isBatonActive: boolean;
}

export const TOKEN_SPLIT_RE = /(@#?[A-Za-z0-9_.-]+|#\d+\b)/g;

export const KEEP_PROVIDER_VALUE = '__keep__';

export function getSwarmProviderOptions(
  locale: AppLocale = getAppLocale(),
): SelectMenuRow[] {
  return [
    {
      id: KEEP_PROVIDER_VALUE,
      title: translate(subagentsCampaignsMessages, 'keepProviderOption', undefined, locale),
    },
    { id: 'antigravity', title: 'antigravity' },
    { id: 'claude', title: 'claude' },
    { id: 'codex', title: 'codex' },
    { id: 'cursor', title: 'cursor' },
    { id: 'gemini', title: 'gemini' },
    { id: 'grok', title: 'grok' },
    { id: 'opencode', title: 'opencode' },
  ];
}

export const SWARM_PROVIDER_OPTIONS: SelectMenuRow[] = getSwarmProviderOptions('en');

export function formatInspectorModelName(
  model?: string | null,
  provider?: string | null,
  locale: AppLocale = getAppLocale(),
): string {
  const m = (model ?? '').trim();
  const lower = m.toLowerCase();
  const claudeMatch = lower.match(/claude-(opus|sonnet|haiku)-(\d+)[-.](\d+)/);
  if (claudeMatch) {
    const family = claudeMatch[1].charAt(0).toUpperCase() + claudeMatch[1].slice(1);
    return `${family} ${claudeMatch[2]}.${claudeMatch[3]}`;
  }
  const geminiMatch = lower.match(/^gemini-(\d+(?:\.\d+)?)-([a-z-]+)$/);
  if (geminiMatch) {
    const tier = geminiMatch[2]
      .split('-')
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(' ');
    return `Gemini ${geminiMatch[1]} ${tier}`;
  }
  if (m) {
    return formatModelDisplayName(m);
  }
  return (
    formatShortModelLabel(model, provider) ||
    provider ||
    translate(subagentsCampaignsMessages, 'defaultModelLabel', undefined, locale)
  );
}

export function formatPostTime(unixMs?: number | null): string {
  if (!unixMs || !Number.isFinite(unixMs)) return '';
  try {
    return new Date(unixMs).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return '';
  }
}

export function memberStateDescription(
  member: SwarmMember,
  matchedRun?: SubagentRun,
  locale: AppLocale = getAppLocale(),
): { dotClass: string; label: string } {
  const state = (member.state ?? 'waiting').toLowerCase();
  if (state === 'working') {
    const activity =
      member.currentActivity?.trim() ||
      humanizeActivityText(matchedRun?.latestActivity) ||
      translate(subagentsCampaignsMessages, 'statusWorking', undefined, locale);
    return { dotClass: 'swarm-state-dot--working', label: activity };
  }
  if (state === 'stopped') {
    return {
      dotClass: 'swarm-state-dot--stopped',
      label: translate(subagentsCampaignsMessages, 'memberStoppedLabel', undefined, locale),
    };
  }
  if (state === 'killed') {
    return {
      dotClass: 'swarm-state-dot--killed',
      label: translate(subagentsCampaignsMessages, 'statusKilled', undefined, locale),
    };
  }
  return {
    dotClass: 'swarm-state-dot--waiting',
    label: translate(subagentsCampaignsMessages, 'memberSleepingLabel', undefined, locale),
  };
}

export function buildSwarmChannels(
  swarmChannels: SwarmChannel[] | undefined,
  posts: SwarmBoardPost[],
): string[] {
  const seen = new Set<string>();
  const list: string[] = [];
  for (const ch of swarmChannels ?? []) {
    const name = ch.name.replace(/^#/, '');
    if (name && !seen.has(name)) {
      seen.add(name);
      list.push(name);
    }
  }
  for (const post of posts) {
    const name = (post.channel ?? '').replace(/^#/, '');
    if (name && !seen.has(name)) {
      seen.add(name);
      list.push(name);
    }
  }
  if (!seen.has('main')) list.unshift('main');
  return list;
}

export function buildSwarmGraphData(
  posts: SwarmBoardPost[],
  members: SwarmMember[],
): SwarmGraphData {
  const postCountByAuthor = new Map<string, number>();
  const edges: ParsedMentionEdge[] = [];
  const stallPosts: SwarmBoardPost[] = [];
  let batonHolder: string | null = null;

  for (const post of posts) {
    const author = post.author || 'coordinator';
    postCountByAuthor.set(author, (postCountByAuthor.get(author) ?? 0) + 1);
    const isStall = /\[stall\]/i.test(post.text);
    if (isStall) stallPosts.push(post);

    const matches = post.text.match(/@#?[A-Za-z0-9_.-]+/g) ?? [];
    for (const rawTarget of matches) {
      const cleanTarget = rawTarget.replace(/^@#?/, '');
      if (cleanTarget.toLowerCase() === 'all') continue;
      edges.push({
        seq: post.seq,
        from: `@${author}`,
        to: `@${cleanTarget}`,
        channel: (post.channel ?? 'main').replace(/^#/, ''),
        isStall,
      });
      batonHolder = `@${cleanTarget}`;
    }
  }

  const activeWorker = members.find((m) => (m.state ?? '').toLowerCase() === 'working');
  if (activeWorker) {
    batonHolder = `@${activeWorker.name}`;
  }

  return { postCountByAuthor, edges, stallPosts, batonHolder };
}

/** Deterministic author palette index (0..4) for feed card accent tones. */
export function authorToneIndex(author?: string | null): number {
  const normalized = (author ?? '').trim().toLowerCase();
  if (!normalized || normalized === 'coordinator') return 0;
  let hash = 2166136261;
  for (let i = 0; i < normalized.length; i += 1) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return 1 + ((hash >>> 0) % 4);
}

export function hasDoneMarker(text?: string | null): boolean {
  return /\[done\]/i.test(text ?? '');
}

const LONG_FILE_PATH_RE = /(^|[^:/\w])((?:[A-Za-z]:[\\/]|\/)(?:[^\s"'`<>|]+[\\/]){2,}[^\s"'`<>|]+)/g;

/**
 * Flattens multiline activity strings and shortens long Windows/POSIX file paths
 * so live shimmer lines and micro-bubbles never overflow narrow RightDock cards.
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

export function isStallPost(text?: string | null): boolean {
  return /\[stall\]/i.test(text ?? '');
}

export function hasSeqReference(text?: string | null): boolean {
  return /#\d+\b/.test(text ?? '');
}

export function isMemberInvolvedInStall(
  memberName: string,
  stallPosts: SwarmBoardPost[],
): boolean {
  const target = memberName.trim().toLowerCase();
  if (!target || stallPosts.length === 0) return false;
  return stallPosts.some((post) => {
    if ((post.author ?? '').trim().toLowerCase() === target) return true;
    const mentionHit = (post.mentions ?? []).some((m) => m.trim().toLowerCase() === target);
    if (mentionHit) return true;
    return post.text.toLowerCase().includes(`@${target}`);
  });
}

export function truncateGraphLabel(text: string, maxChars: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) return trimmed;
  if (maxChars <= 1) return trimmed.slice(0, maxChars);
  return `${trimmed.slice(0, maxChars - 1)}…`;
}

/**
 * Deduplicates directional `@mention` edges for SVG topology rendering and marks the
 * active baton handoff edge.
 */
export function buildSwarmTopologyEdges(
  edges: ParsedMentionEdge[],
  knownNodeIds: Set<string>,
  batonHolder: string | null,
): SwarmTopologyEdge[] {
  const byPair = new Map<string, SwarmTopologyEdge>();
  for (const edge of edges) {
    const fromId = edge.from.replace(/^@#?/, '').trim().toLowerCase();
    const toId = edge.to.replace(/^@#?/, '').trim().toLowerCase();
    if (!fromId || !toId || fromId === toId) continue;
    if (!knownNodeIds.has(fromId) || !knownNodeIds.has(toId)) continue;
    const key = `${fromId}->${toId}`;
    const existing = byPair.get(key);
    if (existing) {
      if (!existing.seqs.includes(edge.seq)) {
        existing.seqs.push(edge.seq);
      }
      existing.latestSeq = Math.max(existing.latestSeq, edge.seq);
      existing.count += 1;
      existing.channel = edge.channel || existing.channel;
      existing.hasStall = existing.hasStall || edge.isStall;
    } else {
      byPair.set(key, {
        id: key,
        fromId,
        toId,
        seqs: [edge.seq],
        latestSeq: edge.seq,
        count: 1,
        channel: edge.channel || 'main',
        hasStall: edge.isStall,
        isBatonActive: false,
      });
    }
  }

  const deduped = Array.from(byPair.values());
  const batonId = batonHolder ? batonHolder.replace(/^@#?/, '').trim().toLowerCase() : '';
  if (batonId && deduped.length > 0) {
    let bestEdge: SwarmTopologyEdge | null = null;
    for (const edge of deduped) {
      if (edge.toId === batonId && (!bestEdge || edge.latestSeq >= bestEdge.latestSeq)) {
        bestEdge = edge;
      }
    }
    if (!bestEdge) {
      for (const edge of deduped) {
        if (edge.fromId === batonId && (!bestEdge || edge.latestSeq >= bestEdge.latestSeq)) {
          bestEdge = edge;
        }
      }
    }
    if (bestEdge) {
      bestEdge.isBatonActive = true;
    }
  }

  return deduped;
}
