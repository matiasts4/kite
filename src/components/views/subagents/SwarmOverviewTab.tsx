import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  FileCode2,
  MessageSquarePlus,
  OctagonAlert,
  RefreshCw,
  ShieldAlert,
} from 'lucide-react';
import { PACK_CHARACTERS } from '../../../lib/packCharacters';
import { translate, useMessages, type AppLocale } from '../../../lib/i18n';
import { subagentsCampaignsMessages } from '../../../lib/i18n/messages/subagentsCampaigns';
import type {
  SubagentRun,
  SwarmBoardPost,
  SwarmMember,
  SwarmOverviewAction,
  SwarmOverviewMilestone,
  SwarmOverviewRef,
  SwarmOverviewView,
  SwarmState,
} from '../../../types';
import { PackCharacterAvatar, PackPoseFigure } from '../../ui/PackCharacterAvatar';
import { formatPostTime } from './swarmBoardHelpers';
import {
  buildSwarmLivingModel,
  type SwarmLivingAttentionItem,
  type SwarmLivingMember,
  type SwarmLivingWorkstream,
  type SwarmTerritoryCell,
} from './swarmPackModel';
import './swarm-overview-board.css';

export interface SwarmOverviewTabProps {
  swarmState: SwarmState;
  members: SwarmMember[];
  posts: SwarmBoardPost[];
  subagentRuns?: SubagentRun[] | null;
  onJumpToPost: (seq: number) => void;
  onInspectWorker: (member: SwarmMember) => void;
  onOpenWorkerThread?: (member: SwarmMember) => void;
  onSwitchWorkerModel?: (member: SwarmMember) => void;
  onOpenFilePath?: (filePath: string) => void;
  onSendFeedback?: (prefill: string) => void;
}

const STALE_SEQ_THRESHOLD = 10;
const OVERVIEW_CHANNEL_SOURCE = 'kite-swarm-overview';
const THEME_TOKENS = [
  '--background', '--pane', '--block-fill', '--block-stroke',
  '--text-primary', '--text-secondary', '--text-faint', '--accent',
  '--accent-tint', '--status-running', '--danger-ink', '--separator',
  '--font-sans', '--font-mono',
];

function threadToneLabel(tone: SwarmTerritoryCell['aggregateTone'], locale: AppLocale): string {
  if (tone === 'bad') return translate(subagentsCampaignsMessages, 'toneBlocked', undefined, locale);
  if (tone === 'warn') return translate(subagentsCampaignsMessages, 'toneWaiting', undefined, locale);
  if (tone === 'busy') return translate(subagentsCampaignsMessages, 'toneRunning', undefined, locale);
  if (tone === 'ok') return translate(subagentsCampaignsMessages, 'toneDone', undefined, locale);
  return translate(subagentsCampaignsMessages, 'toneStandingBy', undefined, locale);
}

function workstreamStateLabel(state: SwarmLivingWorkstream['state'], locale: AppLocale): string {
  if (state === 'running') return translate(subagentsCampaignsMessages, 'toneRunning', undefined, locale);
  if (state === 'blocked') return translate(subagentsCampaignsMessages, 'toneBlocked', undefined, locale);
  if (state === 'done') return translate(subagentsCampaignsMessages, 'toneDone', undefined, locale);
  return translate(subagentsCampaignsMessages, 'statusQueued', undefined, locale).toLowerCase();
}

function localizeCellTitle(cell: SwarmTerritoryCell, locale: AppLocale): string {
  if (cell.id === '_working') return translate(subagentsCampaignsMessages, 'statusWorking', undefined, locale);
  if (cell.id === '_waiting') return translate(subagentsCampaignsMessages, 'statusWaiting', undefined, locale);
  if (cell.id === '_resting') return translate(subagentsCampaignsMessages, 'statusStandingBy', undefined, locale);
  if (cell.id === '_done') return translate(subagentsCampaignsMessages, 'statusDone', undefined, locale);
  if (cell.id === '_other') return translate(subagentsCampaignsMessages, 'territoryOtherTitle', undefined, locale);
  return cell.title;
}

function findNarratorMember(members: SwarmMember[]): SwarmMember | null {
  const list = members.filter((m) => m.systemRole === 'narrator' || /^narrator(-\d+)?$/i.test(m.name));
  if (list.length === 0) return null;
  const active = list.filter((m) => (m.state ?? '').toLowerCase() !== 'killed');
  const pool = active.length > 0 ? active : list;
  return pool[pool.length - 1] ?? null;
}

function resolveNarratorStatus(
  narrator: SwarmMember | null,
  headSeq: number,
  locale: AppLocale,
  viewJson?: SwarmOverviewView | null,
) {
  const asOfSeq = Math.max(viewJson?.as_of_seq ?? 0, narrator?.lastReadSeq ?? 0);
  const state = (narrator?.state ?? '').toLowerCase();
  const isWorking = state === 'working';
  const isStale = !isWorking && headSeq > 0 && headSeq - asOfSeq >= STALE_SEQ_THRESHOLD;
  if (!narrator) {
    return {
      label: translate(subagentsCampaignsMessages, 'narratorAuto', undefined, locale),
      toneClass: 'swarm-overview__badge--watching',
      isStale,
      asOfSeq,
    };
  }
  if (isWorking) {
    return {
      label: translate(subagentsCampaignsMessages, 'narratorUpdating', undefined, locale),
      toneClass: 'swarm-overview__badge--updating',
      isStale: false,
      asOfSeq,
    };
  }
  if (narrator.failureKind) {
    const kind =
      narrator.failureKind.toLowerCase() === 'quota'
        ? translate(subagentsCampaignsMessages, 'narratorQuotaKind', undefined, locale)
        : translate(subagentsCampaignsMessages, 'narratorErrorKind', undefined, locale);
    return {
      label: translate(subagentsCampaignsMessages, 'narratorPaused', { kind }, locale),
      toneClass: 'swarm-overview__badge--paused',
      isStale,
      asOfSeq,
    };
  }
  if (state === 'stopped' || state === 'killed') {
    return {
      label: translate(subagentsCampaignsMessages, 'narratorStopped', undefined, locale),
      toneClass: 'swarm-overview__badge--stopped',
      isStale,
      asOfSeq,
    };
  }
  return {
    label: translate(subagentsCampaignsMessages, 'narratorWatching', undefined, locale),
    toneClass: 'swarm-overview__badge--watching',
    isStale,
    asOfSeq,
  };
}

function isSafeExternalUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch (err) {
    console.warn('[SwarmOverviewTab] Invalid action URL:', err);
    return false;
  }
}

function isSafeFilePath(raw: string): boolean {
  const trimmed = raw.trim();
  return Boolean(trimmed) && !/[\0\r\n]/.test(trimmed) && !/^(javascript|data|vbscript):/i.test(trimmed);
}

function readHostColorScheme(): 'dark' | 'light' {
  if (typeof window === 'undefined' || typeof document === 'undefined') return 'dark';
  const root = document.documentElement;
  if (!root) return 'dark';
  const attr = root.getAttribute('data-theme');
  if (attr === 'light' || attr === 'dark') return attr;
  if (typeof window.getComputedStyle === 'function') {
    const scheme = window.getComputedStyle(root).colorScheme.trim().toLowerCase();
    if (scheme === 'light' || scheme === 'dark') return scheme;
  }
  return 'dark';
}

function readThemeVarsCss(): string {
  if (typeof window === 'undefined' || typeof document === 'undefined') return '';
  const root = document.documentElement;
  if (!root || typeof window.getComputedStyle !== 'function') return '';
  const style = window.getComputedStyle(root);
  return THEME_TOKENS
    .map((name) => {
      const val = style.getPropertyValue(name).replace(/[<>]/g, '').trim();
      return val ? `${name}: ${val};` : '';
    })
    .filter(Boolean)
    .join(' ');
}

function buildSandboxedViewHtml(rawHtml: string): string {
  const colorScheme = readHostColorScheme();
  const cspMeta =
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; script-src \'unsafe-inline\'; img-src data:;">';
  const colorSchemeMeta = `<meta name="color-scheme" content="${colorScheme}">`;
  const baseStyle = `<style>:root { color-scheme: ${colorScheme}; ${readThemeVarsCss()} } html, body { color-scheme: ${colorScheme}; margin: 0; padding: 10px; background: transparent; color: var(--text-primary, inherit); font-family: var(--font-sans, system-ui, sans-serif); font-size: 12px; line-height: 1.45; } a, button { font: inherit; }</style>`;
  const bridgeScript = `<script>(function(){var SRC=${JSON.stringify(OVERVIEW_CHANNEL_SOURCE)};function send(type,value){window.parent.postMessage({source:SRC,type:type,value:value},'*');}window.kiteOverviewAction=send;document.addEventListener('click',function(e){var el=e.target&&e.target.closest?e.target.closest('[data-seq],[data-member],[data-file]'):null;if(!el)return;if(el.hasAttribute('data-seq')){e.preventDefault();send('seq',Number(el.getAttribute('data-seq')));return;}if(el.hasAttribute('data-member')){e.preventDefault();send('member',el.getAttribute('data-member')||'');return;}if(el.hasAttribute('data-file')){e.preventDefault();send('file',el.getAttribute('data-file')||'');}});function reportHeight(){var h=document.documentElement?document.documentElement.scrollHeight:0;if(h>0)send('height',h);}window.addEventListener('load',reportHeight);if(typeof ResizeObserver!=='undefined'){try{var target=document.body||document.documentElement;if(target)new ResizeObserver(reportHeight).observe(target);}catch(_err){}}})();</script>`;

  if (/<html[\s>]/i.test(rawHtml)) {
    const withHead = /<head[\s>]/i.test(rawHtml)
      ? rawHtml.replace(/<head([^>]*)>/i, `<head$1>${cspMeta}${colorSchemeMeta}${baseStyle}`)
      : rawHtml.replace(/<html([^>]*)>/i, `<html$1><head>${cspMeta}${colorSchemeMeta}${baseStyle}</head>`);
    if (/<\/body>/i.test(withHead)) {
      return withHead.replace(/<\/body>/i, `${bridgeScript}</body>`);
    }
    if (/<\/html>/i.test(withHead)) {
      return withHead.replace(/<\/html>/i, `${bridgeScript}</html>`);
    }
    return `${withHead}${bridgeScript}`;
  }
  return `<!doctype html><html><head><meta charset="utf-8">${cspMeta}${colorSchemeMeta}${baseStyle}</head><body>${rawHtml}${bridgeScript}</body></html>`;
}

function memberPoseState(living: SwarmLivingMember): string {
  if (living.status === 'issue') return 'issue';
  if (living.status === 'needs_you') return 'needs_you';
  if (living.status === 'working') return 'working';
  if (living.status === 'done') return 'done';
  if (living.status === 'waiting_on') return 'waiting_on';
  if (living.status === 'retired') return 'killed';
  return living.member.state ?? 'waiting';
}

export const SwarmOverviewTab: React.FC<SwarmOverviewTabProps> = ({
  swarmState,
  members,
  posts,
  subagentRuns = null,
  onJumpToPost,
  onInspectWorker,
  onOpenWorkerThread,
  onSwitchWorkerModel,
  onOpenFilePath,
  onSendFeedback,
}) => {
  const { locale, t } = useMessages(subagentsCampaignsMessages);
  const [plainView, setPlainView] = useState(false);
  const [feedbackDraft, setFeedbackDraft] = useState('');
  const [iframeHeight, setIframeHeight] = useState<number | null>(null);
  const [selectedMemberKey, setSelectedMemberKey] = useState<string | null>(null);
  const [progressOpen, setProgressOpen] = useState<boolean | null>(null);
  const [expandedThreads, setExpandedThreads] = useState<Set<string>>(() => new Set());
  const iframeRef = useRef<HTMLIFrameElement | null>(null);

  const memberByName = useMemo(() => {
    const map = new Map<string, SwarmMember>();
    for (const m of members) map.set(m.name.toLowerCase(), m);
    return map;
  }, [members]);

  const model = useMemo(
    () => buildSwarmLivingModel(swarmState, subagentRuns),
    [swarmState, subagentRuns],
  );

  const headSeq = useMemo(() => posts.reduce((max, p) => (p.seq > max ? p.seq : max), 0), [posts]);
  const narrator = useMemo(() => findNarratorMember(members), [members]);
  const status = useMemo(
    () => resolveNarratorStatus(narrator, headSeq, locale, swarmState.viewJson),
    [narrator, headSeq, locale, swarmState.viewJson],
  );

  const hasViewHtml = Boolean(swarmState.viewHtml && swarmState.viewHtml.trim());
  const showIframe = hasViewHtml && !plainView;
  const wrappedHtml = useMemo(
    () => (showIframe && swarmState.viewHtml ? buildSandboxedViewHtml(swarmState.viewHtml) : ''),
    [showIframe, swarmState.viewHtml],
  );

  const openMemberByName = (rawName: string, childThreadId?: string | null) => {
    const clean = rawName.trim().replace(/^@/, '');
    if (!clean) return;
    if (clean.toLowerCase() === 'coordinator') {
      onSendFeedback?.('@coordinator ');
      return;
    }
    const matched = memberByName.get(clean.toLowerCase());
    const resolvedThreadId = childThreadId || matched?.childThreadId || null;
    if (matched && matched.subagentId) {
      onInspectWorker(matched);
      return;
    }
    if (resolvedThreadId) {
      const targetMember: SwarmMember = matched
        ? { ...matched, childThreadId: resolvedThreadId }
        : {
            name: clean,
            role: 'Worker',
            state: 'stopped',
            channels: ['main'],
            childThreadId: resolvedThreadId,
          };
      if (onOpenWorkerThread) {
        onOpenWorkerThread(targetMember);
      } else {
        window.dispatchEvent(
          new CustomEvent('kite:select-thread', {
            detail: { threadId: resolvedThreadId, mode: 'chat' },
          }),
        );
      }
      return;
    }
    if (matched) {
      onInspectWorker(matched);
    }
  };

  useEffect(() => {
    if (!showIframe) {
      setIframeHeight(null);
      return;
    }
    const handleMessage = (event: MessageEvent) => {
      const win = iframeRef.current?.contentWindow;
      if (!win || event.source !== win) return;
      const data = event.data as { source?: unknown; type?: unknown; value?: unknown } | null;
      if (!data || data.source !== OVERVIEW_CHANNEL_SOURCE) return;
      if (data.type === 'height' && typeof data.value === 'number' && Number.isFinite(data.value)) {
        setIframeHeight(Math.max(200, Math.min(840, Math.round(data.value) + 8)));
      } else if (data.type === 'seq' && typeof data.value === 'number' && Number.isInteger(data.value) && data.value > 0) {
        onJumpToPost(data.value);
      } else if (data.type === 'member' && typeof data.value === 'string') {
        openMemberByName(data.value);
      } else if (data.type === 'file' && typeof data.value === 'string' && isSafeFilePath(data.value)) {
        onOpenFilePath?.(data.value.trim());
      } else if (data.type === 'feedback' && typeof data.value === 'string' && data.value.trim()) {
        onSendFeedback?.(data.value.trim());
      }
    };
    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [showIframe, memberByName, onInspectWorker, onOpenWorkerThread, onJumpToPost, onOpenFilePath, onSendFeedback]);

  const renderRefs = (refs?: SwarmOverviewRef[], keyPrefix = 'ref') =>
    (Array.isArray(refs) ? refs : []).map((ref, idx) => {
      if (!ref || typeof ref !== 'object') return null;
      if (typeof ref.seq === 'number' && Number.isInteger(ref.seq) && ref.seq > 0) {
        return (
          <button key={`${keyPrefix}-s-${ref.seq}-${idx}`} type="button" className="swarm-seq-pill" onClick={() => onJumpToPost(ref.seq as number)}>
            #{ref.seq}
          </button>
        );
      }
      if (typeof ref.member === 'string' && ref.member.trim()) {
        const clean = ref.member.replace(/^@/, '');
        return (
          <button key={`${keyPrefix}-m-${clean}-${idx}`} type="button" className="swarm-mention-pill" onClick={() => openMemberByName(clean)}>
            @{clean}
          </button>
        );
      }
      return null;
    });

  const renderActions = (actions?: SwarmOverviewAction[], keyPrefix = 'act') =>
    (Array.isArray(actions) ? actions : []).map((action, idx) => {
      if (!action || typeof action !== 'object') return null;
      const target = typeof action.target === 'string' ? action.target.trim() : '';
      if (!target) return null;
      if (action.type === 'open_conv') {
        const clean = target.replace(/^@/, '');
        return (
          <button key={`${keyPrefix}-o-${idx}`} type="button" className="swarm-overview__mini-btn" onClick={() => openMemberByName(clean)}>
            <ArrowUpRight size={11} strokeWidth={1.75} aria-hidden="true" />
            <span>{action.label || t('openMemberLabel', { name: clean })}</span>
          </button>
        );
      }
      if (action.type === 'board_post') {
        const seqMatch = target.match(/^#?(\d+)$/);
        return (
          <button
            key={`${keyPrefix}-p-${idx}`}
            type="button"
            className="swarm-overview__mini-btn"
            onClick={() => (seqMatch ? onJumpToPost(Number(seqMatch[1])) : onSendFeedback?.(target))}
          >
            <span>{action.label || (seqMatch ? `#${seqMatch[1]}` : target)}</span>
          </button>
        );
      }
      if (action.type === 'file' && isSafeFilePath(target)) {
        return (
          <button key={`${keyPrefix}-f-${idx}`} type="button" className="swarm-overview__mini-btn" onClick={() => onOpenFilePath?.(target)}>
            <FileCode2 size={11} strokeWidth={1.75} aria-hidden="true" />
            <span>{action.label || target}</span>
          </button>
        );
      }
      if (action.type === 'url' && isSafeExternalUrl(target)) {
        return (
          <a key={`${keyPrefix}-u-${idx}`} className="swarm-overview__mini-btn" href={target} target="_blank" rel="noopener noreferrer">
            <ArrowUpRight size={11} strokeWidth={1.75} aria-hidden="true" />
            <span>{action.label || t('openLinkLabel')}</span>
          </a>
        );
      }
      return null;
    });

  const renderMilestoneSection = (title: string, items?: SwarmOverviewMilestone[], isRisk = false) => {
    if (!Array.isArray(items) || items.length === 0) return null;
    return (
      <section className="swarm-overview__card">
        <span className="swarm-overview__section-title">{title}</span>
        <div className="swarm-overview__list">
          {items.map((item, idx) => (
            <div key={item.id ?? `${title}-${idx}`} className="swarm-overview__row">
              <div className="swarm-overview__row-top">
                <span className="swarm-overview__row-note">{item.text}</span>
                {isRisk && <ShieldAlert size={12} strokeWidth={1.75} aria-hidden="true" />}
              </div>
              {Array.isArray(item.refs) && item.refs.length > 0 && <div className="swarm-overview__refs">{renderRefs(item.refs, `${title}-${item.id ?? idx}`)}</div>}
            </div>
          ))}
        </div>
      </section>
    );
  };

  const view =
    swarmState.viewJson && typeof swarmState.viewJson === 'object' && !Array.isArray(swarmState.viewJson)
      ? swarmState.viewJson
      : null;
  const viewPhase =
    view?.phase && typeof view.phase === 'object' && !Array.isArray(view.phase) ? view.phase : null;
  const viewFeedbackAck =
    view?.feedback_ack && typeof view.feedback_ack === 'object' && !Array.isArray(view.feedback_ack)
      ? view.feedback_ack
      : null;
  const systemAttention = Array.isArray(swarmState.systemAttention) ? swarmState.systemAttention : [];
  const updatedTime = formatPostTime(swarmState.viewUpdatedAtUnixMs);
  const freshnessText = updatedTime
    ? t('freshnessWithTime', { seq: status.asOfSeq, time: updatedTime })
    : view?.updated_at
      ? t('freshnessWithTime', { seq: status.asOfSeq, time: view.updated_at })
      : t('freshnessSeqOnly', { seq: status.asOfSeq });

  const formationMembers = useMemo(
    () => [...model.activeWorkers, ...model.standbyWorkers],
    [model.activeWorkers, model.standbyWorkers],
  );

  const matchesMemberFilter = (memberKey: string | string[]) => {
    if (!selectedMemberKey) return true;
    return Array.isArray(memberKey)
      ? memberKey.some((k) => k.toLowerCase() === selectedMemberKey)
      : memberKey.toLowerCase() === selectedMemberKey;
  };
  const nonSystemNeedsYou = useMemo(() => model.needsYou.filter((i) => !i.isSystem && matchesMemberFilter(i.member)), [model.needsYou, selectedMemberKey]);
  const filteredWaitingOn = useMemo(() => model.waitingOnCoordinator.filter((i) => matchesMemberFilter(i.member)), [model.waitingOnCoordinator, selectedMemberKey]);
  const nonSystemIssues = useMemo(() => model.issues.filter((i) => !i.isSystem && matchesMemberFilter(i.member)), [model.issues, selectedMemberKey]);
  const filteredWorkstreams = useMemo(() => model.workstreams.filter((w) => matchesMemberFilter(w.owners)), [model.workstreams, selectedMemberKey]);
  const activeWorkstreams = useMemo(() => filteredWorkstreams.filter((w) => w.state === 'running' || w.state === 'blocked'), [filteredWorkstreams]);
  const settledWorkstreams = useMemo(() => filteredWorkstreams.filter((w) => w.state === 'done' || w.state === 'queued'), [filteredWorkstreams]);
  const filteredThreads = useMemo(
    () =>
      model.territoryCells.filter((cell) => {
        if (!selectedMemberKey) return true;
        return cell.members.some((m) => m.toLowerCase() === selectedMemberKey);
      }),
    [model.territoryCells, selectedMemberKey],
  );
  const isProgressExpanded = progressOpen ?? (activeWorkstreams.length === 0 && settledWorkstreams.length > 0);
  const progressWorkstreams = activeWorkstreams.length === 0 ? settledWorkstreams : filteredWorkstreams;

  const onboardingWorkers = useMemo(() => {
    const active = formationMembers.slice(0, 3);
    if (active.length > 0) {
      return active.map((m) => ({ key: m.key, name: m.rawName, role: m.member.role, systemRole: m.member.systemRole, state: m.member.state ?? 'working' }));
    }
    return [
      { key: 'tracker', name: 'tracker', role: 'Explore', systemRole: undefined, state: 'waiting' },
      { key: 'hunter', name: 'hunter', role: 'Code', systemRole: undefined, state: 'waiting' },
      { key: 'sentinel', name: 'sentinel', role: 'Review', systemRole: undefined, state: 'waiting' },
    ];
  }, [formationMembers]);

  const goalTitle = model.goal?.title || model.headline || model.title || t('swarmOverviewFallbackTitle');
  const localizedPhaseLabel =
    model.phaseLabel === 'Done'
      ? t('statusDone')
      : model.phaseLabel === 'In progress'
        ? t('phaseInProgress')
        : model.phaseLabel === 'Standing by'
          ? t('statusStandingBy')
          : model.phaseLabel;
  const localizedCoordStatus = model.coordinator.liveActivity
    ? model.coordinator.liveActivity === 'Coordinating active pack workers'
      ? t('coordLiveFallback')
      : model.coordinator.liveActivity
    : model.coordinator.nowLine === 'Coordinating La Manada'
      ? t('coordNowFallback')
      : model.coordinator.nowLine;
  const goalSummary =
    model.goal?.line ||
    (model.goal?.title && model.headline && model.headline !== model.goal.title ? model.headline : '') ||
    (viewPhase?.label ? `${viewPhase.label}${typeof viewPhase.index === 'number' && typeof viewPhase.total === 'number' ? ` (${viewPhase.index}/${viewPhase.total})` : ''}` : '');

  const toggleThreadRow = (threadId: string) => {
    setExpandedThreads((prev) => {
      const next = new Set(prev);
      if (next.has(threadId)) next.delete(threadId);
      else next.add(threadId);
      return next;
    });
  };

  const renderAttentionSection = (title: string, items: SwarmLivingAttentionItem[], tone: string) => {
    if (items.length === 0) return null;
    return (
      <section className={`swarm-overview__card swarm-overview__card--${tone}`}>
        <span className="swarm-overview__section-title">{title}</span>
        <div className="swarm-overview__list">
          {items.map((item, idx) => {
            const matched = memberByName.get(item.member.toLowerCase()) ?? null;
            return (
              <div key={item.id ?? `${tone}-${idx}`} className="swarm-overview__row">
                <div className="swarm-overview__row-top">
                  <div className="swarm-overview__row-member">
                    <PackCharacterAvatar isCoordinator={item.member.toLowerCase() === 'coordinator'} name={item.member} role={matched?.role} systemRole={matched?.systemRole} state={matched?.state} failureKind={item.kind} size="xs" />
                    <span className="swarm-overview__row-title">{item.title}</span>
                  </div>
                  <span className="subagent-badge">{item.kind}</span>
                </div>
                {item.why && <div className="swarm-overview__row-note">{item.why}</div>}
                {((Array.isArray(item.refs) && item.refs.length > 0) || (Array.isArray(item.actions) && item.actions.length > 0) || item.seq) ? (
                  <div className="swarm-overview__refs">
                    {item.seq && (!item.refs || !item.refs.some((r) => r.seq === item.seq)) && (
                      <button type="button" className="swarm-seq-pill" onClick={() => onJumpToPost(item.seq as number)}>#{item.seq}</button>
                    )}
                    {renderRefs(item.refs, `${tone}-${item.id ?? idx}`)}
                    {renderActions(item.actions, `${tone}-${item.id ?? idx}`)}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      </section>
    );
  };

  const renderWorkstreamRow = (ws: SwarmLivingWorkstream, idx: number) => (
    <div key={ws.id ?? `ws-${idx}`} className="swarm-overview__row">
      <div className="swarm-overview__row-top">
        <span className="swarm-overview__row-title">{ws.title}</span>
        <span className={`swarm-overview__state-pill swarm-overview__state-pill--${ws.state === 'running' ? 'active' : ws.state}`}>
          {workstreamStateLabel(ws.state, locale)}
        </span>
      </div>
      {ws.note && <div className={`swarm-overview__row-note${ws.state === 'running' ? ' pack-shimmer-text' : ''}`}>{ws.note}</div>}
      <div className="swarm-overview__refs">
        {ws.owners.map((owner) => {
          const clean = String(owner).replace(/^@/, '');
          const matched = memberByName.get(clean.toLowerCase());
          return (
            <button key={`${ws.id ?? idx}-owner-${clean}`} type="button" className="swarm-mention-pill swarm-overview__owner-pill" onClick={() => openMemberByName(clean)}>
              <PackCharacterAvatar isCoordinator={clean.toLowerCase() === 'coordinator'} name={clean} role={matched?.role} systemRole={matched?.systemRole} state={matched?.state} size="xs" />
              <span>@{clean}</span>
            </button>
          );
        })}
        {ws.seq && (!ws.refs || !ws.refs.some((r) => r.seq === ws.seq)) && (
          <button type="button" className="swarm-seq-pill" onClick={() => onJumpToPost(ws.seq as number)}>#{ws.seq}</button>
        )}
        {renderRefs(ws.refs, `ws-${ws.id ?? idx}`)}
        {renderActions(ws.actions, `ws-${ws.id ?? idx}`)}
      </div>
    </div>
  );

  const renderPackFormation = () => (
    <section className="swarm-overview__card swarm-pack-formation" data-testid="swarm-pack-formation">
      <div className="swarm-pack-formation__header">
        <span className="swarm-overview__section-title">La Manada</span>
        {selectedMemberKey && (
          <button
            type="button"
            className="swarm-overview__mini-btn"
            onClick={() => setSelectedMemberKey(null)}
          >
            {t('allPackBtn')}
          </button>
        )}
      </div>
      <div className="swarm-pack-formation__alpha">
        <PackPoseFigure
          isCoordinator
          state={model.coordinator.status === 'working' ? 'working' : model.isFinished ? 'done' : 'waiting'}
          variant="floating"
          animated={model.coordinator.status === 'working'}
          size="md"
          rigSize={72}
        />
        <div className="swarm-pack-formation__alpha-copy">
          <div className="swarm-pack-formation__alpha-title">
            <span className="swarm-pack-formation__alpha-name">Alpha</span>
            <span className="swarm-overview__muted-tag">{localizedPhaseLabel}</span>
          </div>
          <span
            className={`swarm-pack-formation__alpha-status${model.coordinator.status === 'working' ? ' pack-shimmer-text' : ''}`}
          >
            {localizedCoordStatus}
          </span>
        </div>
      </div>
      {formationMembers.length > 0 && (
        <div className="swarm-pack-formation__grid" role="group" aria-label={t('filterPackAria')}>
          <button
            type="button"
            aria-pressed={selectedMemberKey === null}
            className={`swarm-pack-tile swarm-pack-tile--all${selectedMemberKey === null ? ' swarm-pack-tile--selected' : ''}`}
            onClick={() => setSelectedMemberKey(null)}
          >
            <span className="swarm-pack-tile__frame swarm-pack-tile__frame--all">
              <span className="swarm-pack-tile__all-count">{formationMembers.length}</span>
            </span>
            <span className="swarm-pack-tile__name">{t('allLabel')}</span>
          </button>
          {formationMembers.map((living) => {
            const isSelected = selectedMemberKey === living.key;
            const charMeta = PACK_CHARACTERS[living.archetype];
            return (
              <div
                key={living.key}
                className={`swarm-pack-tile ${charMeta.toneClass}${isSelected ? ' swarm-pack-tile--selected' : ''}`}
              >
                <button
                  type="button"
                  aria-pressed={isSelected}
                  className="swarm-pack-tile__filter"
                  onClick={() =>
                    setSelectedMemberKey((prev) => (prev === living.key ? null : living.key))
                  }
                  onDoubleClick={() => openMemberByName(living.rawName, living.childThreadId)}
                >
                  <span className="swarm-pack-tile__frame">
                    <PackPoseFigure
                      name={living.rawName}
                      role={living.member.role}
                      systemRole={living.member.systemRole}
                      state={memberPoseState(living)}
                      failureKind={living.member.failureKind}
                      variant="floating"
                      animated={
                        living.status === 'working' ||
                        living.status === 'needs_you' ||
                        living.status === 'issue'
                      }
                      size="sm"
                      rigSize={48}
                    />
                    <span
                      className={`swarm-pack-tile__dot swarm-pack-tile__dot--${living.status}`}
                      aria-hidden="true"
                    />
                  </span>
                  <span className="swarm-pack-tile__name">@{living.rawName}</span>
                </button>
                <button
                  type="button"
                  className="swarm-pack-tile__open"
                  aria-label={t('openMemberStreamAria', { name: living.rawName })}
                  title={t('openMemberLabel', { name: living.rawName })}
                  onClick={() => openMemberByName(living.rawName, living.childThreadId)}
                >
                  <ArrowUpRight size={10} strokeWidth={1.8} aria-hidden="true" />
                </button>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );

  const showStatusBar = Boolean(hasViewHtml || narrator !== null || view !== null || status.isStale);

  return (
    <div className="swarm-overview" data-testid="swarm-overview-tab">
      {showStatusBar && (
        <div className="swarm-overview__status-bar" data-testid="swarm-overview-status">
          <div className="swarm-overview__status-meta">
            <span className={`swarm-overview__badge ${status.toneClass}`} data-testid="swarm-overview-badge">
              {status.label}
            </span>
            {status.isStale && (
              <span className="swarm-overview__stale-badge" data-testid="swarm-overview-stale">
                {t('staleBadge')}
              </span>
            )}
            <span className="swarm-overview__freshness">{freshnessText}</span>
          </div>
          {hasViewHtml && (
            <button
              type="button"
              data-testid="swarm-overview-plain-toggle"
              aria-pressed={plainView}
              className={`swarm-overview__toggle-btn${plainView ? ' swarm-overview__toggle-btn--active' : ''}`}
              onClick={() => setPlainView((prev) => !prev)}
            >
              {plainView ? t('customViewBtn') : t('plainViewBtn')}
            </button>
          )}
        </div>
      )}

      {systemAttention.length > 0 && (
        <div className="swarm-overview__system-strip" data-testid="swarm-overview-system">
          {systemAttention.map((item) => {
            const matched = memberByName.get(item.member.toLowerCase()) ?? null;
            const canOpen = Boolean(matched?.subagentId || item.childThreadId || matched?.childThreadId);
            const canSwitch = (item.kind === 'quota' || item.kind === 'error') && Boolean(onSwitchWorkerModel) && Boolean(matched);
            const IconComp = item.kind === 'stuck' ? Clock : OctagonAlert;
            return (
              <div key={item.id} data-testid="swarm-overview-system-item" className={`swarm-overview__system-item swarm-overview__system-item--${item.kind}`}>
                <div className="swarm-overview__system-main">
                  <PackCharacterAvatar name={item.member} role={matched?.role} systemRole={matched?.systemRole} state={matched?.state} failureKind={item.kind} size="sm" showStateDot />
                  <IconComp size={14} strokeWidth={1.8} className="swarm-overview__system-icon" aria-hidden="true" />
                  <div className="swarm-overview__system-copy">
                    <span className="swarm-overview__system-title">@{item.member}: {item.text}</span>
                    {item.detail && <span className="swarm-overview__system-detail">{item.detail}</span>}
                  </div>
                </div>
                <div className="swarm-overview__system-actions">
                  {canOpen && (
                    <button type="button" className="swarm-overview__mini-btn" data-testid={`swarm-system-open-${item.member}`} onClick={() => openMemberByName(item.member, item.childThreadId)}>
                      {t('openLabel')}
                    </button>
                  )}
                  {canSwitch && matched && onSwitchWorkerModel && (
                    <button type="button" className="swarm-overview__mini-btn" onClick={() => onSwitchWorkerModel(matched)}>
                      <RefreshCw size={10} strokeWidth={1.8} aria-hidden="true" />
                      <span>{t('switchModelBtn')}</span>
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {swarmState.viewError && (
        <div className="swarm-overview__notice" data-testid="swarm-overview-notice" role="status">
          <AlertTriangle size={13} strokeWidth={1.8} aria-hidden="true" />
          <span>{swarmState.viewError}</span>
        </div>
      )}

      <div className="swarm-overview__scroll">
        {showIframe ? (
          <div className="swarm-overview__iframe-wrap">
            <iframe
              ref={iframeRef}
              data-testid="swarm-overview-iframe"
              title={t('swarmOverviewIframeTitle')}
              sandbox="allow-scripts"
              className="swarm-overview__iframe"
              style={iframeHeight ? { height: `${iframeHeight}px` } : undefined}
              srcDoc={wrappedHtml}
            />
          </div>
        ) : model.isStarting ? (
          <>
            <section className="swarm-onboarding" data-testid="swarm-onboarding">
              <div className="swarm-onboarding__stage">
                <div className="swarm-onboarding__coord">
                  <PackPoseFigure
                    isCoordinator
                    state="working"
                    variant="floating"
                    animated
                    size="md"
                    rigSize={72}
                  />
                  <span className="swarm-onboarding__node-label">Alpha</span>
                </div>
                <svg className="swarm-onboarding__wires" viewBox="0 0 180 96" aria-hidden="true">
                  {onboardingWorkers.map((w, idx) => {
                    const yTargets = onboardingWorkers.length === 1 ? [48] : onboardingWorkers.length === 2 ? [26, 70] : [18, 48, 78];
                    const ty = yTargets[idx] ?? 48;
                    const pathD = `M 16 48 C 72 48, 108 ${ty}, 164 ${ty}`;
                    return (
                      <g key={w.key}>
                        <path d={pathD} className="swarm-onboarding__wire-path" />
                        <circle
                          cx={16}
                          cy={48}
                          r={3}
                          className="swarm-onboarding__wire-dot"
                          style={{
                            '--wire-dx': '148px',
                            '--wire-dy': `${ty - 48}px`,
                            animationDelay: `${idx * 250}ms`,
                          } as React.CSSProperties}
                        />
                      </g>
                    );
                  })}
                </svg>
                <div className="swarm-onboarding__workers">
                  {onboardingWorkers.map((w) => (
                    <div key={w.key} className="swarm-onboarding__worker-tile">
                      <PackPoseFigure
                        name={w.name}
                        role={w.role}
                        systemRole={w.systemRole}
                        state={w.state}
                        variant="floating"
                        animated={w.state === 'working'}
                        size="sm"
                        rigSize={56}
                      />
                      <span className="swarm-onboarding__node-label">@{w.name}</span>
                    </div>
                  ))}
                </div>
              </div>
              <div className="swarm-onboarding__copy">
                <h3 className="swarm-overview__headline">{t('onboardingHeadline')}</h3>
                <ol className="swarm-onboarding__steps">
                  <li>
                    <strong>{t('onboardingStep1Lead')}</strong> — {t('onboardingStep1Body')}
                  </li>
                  <li>
                    <strong>{t('onboardingStep2Lead')}</strong> — {t('onboardingStep2Body')}
                  </li>
                  <li>
                    <strong>{t('onboardingStep3Lead')}</strong> — {t('onboardingStep3Body')}
                  </li>
                </ol>
                <span className="swarm-onboarding__waiting pack-shimmer-text">
                  {t('onboardingWaiting')}
                </span>
              </div>
            </section>
            {renderPackFormation()}
          </>
        ) : (
          <>
            {model.stallBanner && (
              <div className="swarm-stall-banner" data-testid="swarm-stall-banner" role="status">
                <div className="swarm-stall-banner__main">
                  <PackCharacterAvatar name={model.stallBanner.author} systemRole="monitor" state="alert" size="sm" showStateDot />
                  <div className="swarm-stall-banner__copy">
                    <span className="swarm-overview__system-title">
                      {t('flaggedStallBy', { author: model.stallBanner.author })}
                    </span>
                    <span className="swarm-overview__row-note">{model.stallBanner.text}</span>
                  </div>
                </div>
                <button type="button" className="swarm-seq-pill" onClick={() => onJumpToPost(model.stallBanner!.seq)}>
                  #{model.stallBanner.seq}
                </button>
              </div>
            )}

            {renderAttentionSection(t('sectionNeedsYou'), nonSystemNeedsYou, 'you')}
            {renderAttentionSection(t('sectionWaitingOnCoord'), filteredWaitingOn, 'coord')}
            {renderAttentionSection(t('sectionNeedsAttention'), nonSystemIssues, 'issue')}

            <section className="swarm-overview__card swarm-overview__goal-card" data-testid="swarm-overview-goal">
              <div className="swarm-overview__goal-head">
                <span className="swarm-overview__section-title">{t('sectionGoal')}</span>
                {model.isFinished && (
                  <span className="swarm-overview__state-pill swarm-overview__state-pill--done">
                    {t('sectionComplete')}
                  </span>
                )}
              </div>
              <h3 className="swarm-overview__goal-title">{goalTitle}</h3>
              {goalSummary && <p className="swarm-overview__goal-summary">{goalSummary}</p>}
              {viewFeedbackAck?.text && (
                <div className="swarm-overview__row-note">
                  {typeof viewFeedbackAck.through_seq === 'number'
                    ? t('feedbackAckWithSeq', {
                        seq: viewFeedbackAck.through_seq,
                        text: viewFeedbackAck.text,
                      })
                    : t('feedbackAckNoSeq', { text: viewFeedbackAck.text })}
                </div>
              )}
            </section>

            {model.progress.total > 0 && (
              <section className="swarm-overview__card swarm-overview__progress-card" data-testid="swarm-overview-progress">
                <button
                  type="button"
                  className="swarm-overview__progress-toggle"
                  aria-expanded={isProgressExpanded}
                  onClick={() => setProgressOpen(!isProgressExpanded)}
                >
                  <span className="swarm-overview__progress-lead">
                    <CheckCircle2 size={14} strokeWidth={1.9} className="swarm-overview__progress-icon" aria-hidden="true" />
                    <span className="swarm-overview__progress-label">
                      {t('tasksDoneSummary', {
                        done: model.progress.done,
                        total: model.progress.total,
                      })}
                    </span>
                  </span>
                  <span className="swarm-overview__progress-right">
                    {model.progress.running > 0 && (
                      <span className="swarm-overview__muted-chip">
                        {t('countRunning', { count: model.progress.running })}
                      </span>
                    )}
                    {model.progress.blocked > 0 && (
                      <span className="swarm-overview__muted-chip swarm-overview__muted-chip--warn">
                        {t('countBlocked', { count: model.progress.blocked })}
                      </span>
                    )}
                    {model.progress.queued > 0 && (
                      <span className="swarm-overview__muted-chip">
                        {t('countQueued', { count: model.progress.queued })}
                      </span>
                    )}
                    {isProgressExpanded ? (
                      <ChevronDown size={13} strokeWidth={1.8} aria-hidden="true" />
                    ) : (
                      <ChevronRight size={13} strokeWidth={1.8} aria-hidden="true" />
                    )}
                  </span>
                </button>
                {isProgressExpanded && progressWorkstreams.length > 0 && (
                  <div className="swarm-overview__list">
                    {progressWorkstreams.map(renderWorkstreamRow)}
                  </div>
                )}
              </section>
            )}

            {filteredThreads.length > 0 && (
              <section className="swarm-overview__card swarm-overview__threads-card" data-testid="swarm-overview-threads">
                <span className="swarm-overview__section-title">{t('sectionThreads')}</span>
                <div className="swarm-overview__threads-list">
                  {filteredThreads.map((cell) => {
                    const isOpen = expandedThreads.has(cell.id);
                    const displayTitle = localizeCellTitle(cell, locale);
                    const cellWorkstreams = filteredWorkstreams.filter((w) =>
                      w.owners.some((o) => cell.members.includes(o)),
                    );
                    return (
                      <div key={cell.id} className="swarm-overview__thread-item">
                        <button
                          type="button"
                          className="swarm-overview__thread-row"
                          aria-expanded={isOpen}
                          onClick={() => toggleThreadRow(cell.id)}
                        >
                          <span className="swarm-overview__thread-left">
                            <span
                              className={`swarm-overview__thread-dot swarm-overview__thread-dot--${cell.aggregateTone || 'idle'}`}
                              aria-hidden="true"
                            />
                            <span className="swarm-overview__thread-title">{displayTitle}</span>
                          </span>
                          <span className="swarm-overview__thread-right">
                            <span className="swarm-overview__thread-status">
                              {threadToneLabel(cell.aggregateTone, locale)}
                            </span>
                            <progress
                              className="swarm-overview__thread-progress"
                              value={cell.done}
                              max={Math.max(1, cell.total)}
                              aria-label={t('threadProgressAria', { title: displayTitle })}
                            />
                            <span className="swarm-overview__thread-ratio">
                              {cell.done}/{cell.total}
                            </span>
                            {isOpen ? (
                              <ChevronDown size={12} strokeWidth={1.8} aria-hidden="true" />
                            ) : (
                              <ChevronRight size={12} strokeWidth={1.8} aria-hidden="true" />
                            )}
                          </span>
                        </button>
                        {isOpen && cellWorkstreams.length > 0 && (
                          <div className="swarm-overview__thread-body">
                            {cellWorkstreams.map(renderWorkstreamRow)}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </section>
            )}

            {renderPackFormation()}

            {view && renderMilestoneSection(t('sectionMilestones'), view.milestones, false)}
            {view && renderMilestoneSection(t('sectionRisks'), view.risks, true)}
          </>
        )}
      </div>
      {onSendFeedback && (
        <form
          className="swarm-overview__feedback"
          data-testid="swarm-overview-feedback"
          onSubmit={(e) => {
            e.preventDefault();
            const trimmed = feedbackDraft.trim();
            if (!trimmed) return;
            onSendFeedback(trimmed.startsWith('@') ? trimmed : `@coordinator ${trimmed}`);
            setFeedbackDraft('');
          }}
        >
          <input
            type="text"
            className="swarm-overview__feedback-input"
            aria-label={t('sendFeedbackAria')}
            placeholder={t('sendFeedbackPlaceholder')}
            value={feedbackDraft}
            onChange={(e) => setFeedbackDraft(e.target.value)}
          />
          <button
            type="submit"
            className="swarm-overview__feedback-btn"
            aria-label={t('sendFeedbackAria')}
            disabled={!feedbackDraft.trim()}
          >
            <MessageSquarePlus size={12} strokeWidth={1.75} aria-hidden="true" />
            <span>{t('sendLabel')}</span>
          </button>
        </form>
      )}
    </div>
  );
};
