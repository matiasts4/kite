import type { ChatItem, SubagentRun } from '../../../types';
import { getAppLocale, translate, type AppLocale } from '../../../lib/i18n';
import { subagentsCampaignsMessages } from '../../../lib/i18n/messages/subagentsCampaigns';
import type { OpenRightDockSubagentDetail } from '../../../lib/subagentNav';
import { isInternalDispatchItem } from '../chat/chatItemHelpers';
import {
  humanizeActivityText,
  isRawDispatchCommand,
  plainPreviewLine,
  structuredReportToMarkdown,
} from '../chat/subagentRunHelpers';

export type InspectorMode = 'subagent' | 'swarm';
export type InspectorScope = 'all' | 'subagents' | 'thread';

export const SUBAGENT_SOFT_STALL_MS = 5 * 60 * 1000;

export function isRunBlocked(status?: string | null): boolean {
  const s = (status ?? '').toLowerCase();
  return s === 'waiting' || s === 'needsinput' || s === 'pendingapproval' || s === 'blocked';
}

export function isRunActive(status?: string | null): boolean {
  const s = (status ?? '').toLowerCase();
  return s === 'running' || s === 'queued' || s === 'pending' || s === 'inprogress' || s === 'in_progress' || isRunBlocked(s);
}

export function isRunStalled(
  run: Pick<SubagentRun, 'status' | 'stalled' | 'updatedAtUnixMs'>,
  nowMs: number = Date.now(),
  hasPendingApproval: boolean = false,
): boolean {
  if (hasPendingApproval || isRunBlocked(run.status) || !isRunActive(run.status)) {
    return false;
  }
  if (run.stalled === true) {
    return true;
  }
  return Boolean(run.updatedAtUnixMs && nowMs - run.updatedAtUnixMs >= SUBAGENT_SOFT_STALL_MS);
}

export function getRunSilentMinutes(
  run: Pick<SubagentRun, 'updatedAtUnixMs' | 'stalledSinceUnixMs' | 'startedAtUnixMs'>,
  nowMs: number = Date.now(),
): number {
  const anchor = run.updatedAtUnixMs || run.stalledSinceUnixMs || run.startedAtUnixMs || nowMs;
  return Math.max(1, Math.floor(Math.max(0, nowMs - anchor) / 60_000));
}

export function runStatusPriority(status?: string | null, hasPendingApproval?: boolean): number {
  if (hasPendingApproval || isRunBlocked(status)) return 0;
  if (isRunActive(status)) return 1;
  return 2;
}

function stableRunOrderTimestamp(run: SubagentRun): number {
  const priority = runStatusPriority(run.status);
  // Anchor active/waiting runs on launch time so live stream/step ticks (`updatedAtUnixMs`)
  // never swap concurrent subagents back and forth.
  if (priority < 2) {
    return run.startedAtUnixMs || 0;
  }
  return run.completedAtUnixMs || run.startedAtUnixMs || run.updatedAtUnixMs || 0;
}

export function sortRunsForOverview(runs: SubagentRun[]): SubagentRun[] {
  return [...runs].sort((a, b) => {
    const pDiff = runStatusPriority(a.status) - runStatusPriority(b.status);
    if (pDiff !== 0) return pDiff;
    const timeDiff = stableRunOrderTimestamp(b) - stableRunOrderTimestamp(a);
    if (timeDiff !== 0) return timeDiff;
    const startDiff = (b.startedAtUnixMs || 0) - (a.startedAtUnixMs || 0);
    if (startDiff !== 0) return startDiff;
    return (a.subagentId || '').localeCompare(b.subagentId || '');
  });
}

export function resolveRequestedRunId(
  target?: OpenRightDockSubagentDetail | null,
): string | null {
  if (!target) return null;
  if (target.subagentId && target.subagentId.trim()) return target.subagentId;
  if (target.childThreadId && target.childThreadId.trim()) return target.childThreadId;
  return null;
}

export function cleanRunPreviewText(run: SubagentRun): string {
  const rawActivity = isRawDispatchCommand(run.latestActivity)
    ? ''
    : humanizeActivityText(run.latestActivity);
  const rawPrompt = isRawDispatchCommand(run.prompt) ? '' : run.prompt || '';
  return plainPreviewLine(rawActivity || rawPrompt);
}

/**
 * Produces a distinguishable display title for a subagent run so generic
 * `"Subagent"` fallbacks include a concise task/error excerpt when available.
 */
export function formatSubagentDisplayTitle(
  run: SubagentRun,
  locale: AppLocale = getAppLocale(),
): string {
  const rawRole = (run.role ?? '').trim();
  if (rawRole && rawRole.toLowerCase() !== 'subagent') {
    return rawRole;
  }
  const swarmMember = (run.swarmMemberName ?? '').trim();
  if (swarmMember) {
    return `@${swarmMember}`;
  }
  const typeName = (run.typeName ?? '').trim();
  if (typeName && typeName.toLowerCase() !== (run.provider ?? '').trim().toLowerCase() && typeName.toLowerCase() !== 'subagent') {
    return typeName.charAt(0).toUpperCase() + typeName.slice(1);
  }
  const rawPrompt = isRawDispatchCommand(run.prompt) ? '' : plainPreviewLine(run.prompt);
  const excerptSource = rawPrompt || cleanRunPreviewText(run);
  if (excerptSource) {
    const clipped = excerptSource.length > 36 ? `${excerptSource.slice(0, 35).trimEnd()}…` : excerptSource;
    return clipped;
  }
  return translate(subagentsCampaignsMessages, 'subagentFallbackTitle', undefined, locale);
}

/** True when a failed run has no recorded steps or backing transcript/thread. */
export function isZeroStepFailedRun(run: SubagentRun): boolean {
  const s = (run.status ?? '').toLowerCase();
  if (s !== 'failed' && s !== 'error') return false;
  const steps = run.stepCount ?? run.items?.length ?? 0;
  return steps === 0 && !run.childThreadId && !run.transcriptUri;
}

export function runStatusDotClass(status?: string | null): string {
  const s = (status ?? '').toLowerCase();
  if (isRunBlocked(s)) return 'subagent-dot--waiting';
  if (isRunActive(s)) return 'subagent-dot--running';
  if (s === 'completed' || s === 'done' || s === 'ok') return 'subagent-dot--completed';
  if (s === 'failed' || s === 'error' || s === 'killed') return 'subagent-dot--failed';
  return '';
}

export function settledPrefixLabel(
  status?: string | null,
  locale: AppLocale = getAppLocale(),
): string {
  const s = (status ?? 'completed').toLowerCase();
  if (s === 'failed' || s === 'error') {
    return translate(subagentsCampaignsMessages, 'statusFailed', undefined, locale);
  }
  if (s === 'killed' || s === 'cancelled') {
    return translate(subagentsCampaignsMessages, 'statusKilled', undefined, locale);
  }
  if (s === 'completed' || s === 'done' || s === 'ok') {
    return translate(subagentsCampaignsMessages, 'statusCompleted', undefined, locale);
  }
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export function filterInspectorSteps(
  items?: ChatItem[] | null,
  initialPrompt?: string | null,
): ChatItem[] {
  if (!items || items.length === 0) return [];
  const promptTrim = (initialPrompt ?? '').trim();
  return items.filter((item, idx) => {
    const rawKind = String(item.kind ?? '');
    if (rawKind === 'notice' || rawKind === 'note') return false;
    if (isInternalDispatchItem(item)) return false;
    if (item.kind === 'user') {
      const text = (item.text ?? '').trim();
      if (
        idx === 0 ||
        text.startsWith('[Subagent Role:') ||
        (promptTrim.length > 0 && text === promptTrim)
      ) {
        return false;
      }
    }
    if (item.kind === 'reasoning' && !(item.text ?? '').trim()) return false;
    return true;
  }).map(readableAssistantItem);
}

/** A reply that is only a JSON payload (e.g. a verifier report) renders as formatted text. */
function readableAssistantItem(item: ChatItem): ChatItem {
  if (item.kind !== 'assistant') return item;
  const markdown = structuredReportToMarkdown(item.text);
  return markdown ? { ...item, text: markdown } : item;
}
