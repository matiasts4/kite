import type { ChatItem, SubagentRun } from '../../../../types';
import { formatCompactModelLabel } from '../../../../lib/subagentNav';
import { resolveSubagentPrimaryTitle } from '../../../../lib/subagentIdentity/subagentRoleLabels';
import { isRunActive, isRunBlocked } from '../../subagents/subagentInspectorHelpers';

export interface SubagentSwitcherItem {
  id: string;
  label: string;
  depth: number;
  parentSubagentId: string | null;
  status: string;
  stateKind: 'working' | 'waiting' | 'completed' | 'failed' | 'stopped';
  modelLabel: string | null;
}

export function classifySubagentRunState(
  rawStatus?: string | null,
): 'working' | 'waiting' | 'completed' | 'failed' | 'stopped' {
  const s = (rawStatus ?? '').trim().toLowerCase();
  if (isRunBlocked(s)) return 'waiting';
  if (isRunActive(s)) return 'working';
  if (s === 'killed' || s === 'cancelled' || s === 'stopped' || s === 'interrupted') return 'stopped';
  if (s === 'failed' || s === 'error' || s === 'timed_out' || s === 'timeout') return 'failed';
  return 'completed';
}

export function stateHeadingLabel(
  kind: SubagentSwitcherItem['stateKind'],
  isEs: boolean,
): string {
  switch (kind) {
    case 'working':
      return isEs ? 'Trabajando' : 'Working';
    case 'waiting':
      return isEs ? 'Te necesita' : 'Needs you';
    case 'failed':
      return isEs ? 'Falló' : 'Failed';
    case 'stopped':
      return isEs ? 'Detenido' : 'Stopped';
    case 'completed':
      return isEs ? 'Completado' : 'Completed';
  }
}

export function formatSheetTokens(run?: SubagentRun | null): string | null {
  const total = (run?.usage?.inputTokens ?? 0) + (run?.usage?.outputTokens ?? 0);
  if (!Number.isFinite(total) || total <= 0) return null;
  if (total >= 1_000_000) return `${(total / 1_000_000).toFixed(1).replace(/\.0$/, '')}M tokens`;
  if (total >= 1_000) return `${(total / 1_000).toFixed(1).replace(/\.0$/, '')}k tokens`;
  return `${Math.round(total)} tokens`;
}

/**
 * Builds an ordered list of subagent switcher items, indenting nested child runs
 * whenever a run's `parentThreadId` matches another run's `childThreadId`.
 */
export function buildSubagentSwitcherItems(
  runs: readonly SubagentRun[],
  unnamedLabel = 'Subagent',
): SubagentSwitcherItem[] {
  const childThreadToSubagent = new Map<string, string>();
  const byId = new Map<string, SubagentRun>();
  for (const run of runs) {
    byId.set(run.subagentId, run);
    if (run.childThreadId?.trim()) {
      childThreadToSubagent.set(run.childThreadId.trim(), run.subagentId);
    }
  }

  const childrenByParent = new Map<string, SubagentRun[]>();
  const roots: SubagentRun[] = [];
  for (const run of runs) {
    const parentSubId = run.parentThreadId ? childThreadToSubagent.get(run.parentThreadId.trim()) : undefined;
    if (parentSubId && parentSubId !== run.subagentId && byId.has(parentSubId)) {
      const bucket = childrenByParent.get(parentSubId) ?? [];
      bucket.push(run);
      childrenByParent.set(parentSubId, bucket);
    } else {
      roots.push(run);
    }
  }

  const visited = new Set<string>();
  const out: SubagentSwitcherItem[] = [];
  const visit = (run: SubagentRun, depth: number, parentSubagentId: string | null) => {
    if (visited.has(run.subagentId)) return;
    visited.add(run.subagentId);
    out.push({
      id: run.subagentId,
      label: resolveSubagentPrimaryTitle(
        {
          title: run.title,
          role: run.role,
          swarmMemberName: run.swarmMemberName,
          typeName: run.typeName,
          provider: run.provider,
          prompt: run.prompt,
          fallbackActivity: run.latestActivity,
        },
        unnamedLabel,
      ),
      depth,
      parentSubagentId,
      status: run.status,
      stateKind: classifySubagentRunState(run.status),
      modelLabel: formatCompactModelLabel(run.model, run.provider),
    });
    const children = childrenByParent.get(run.subagentId) ?? [];
    for (const child of children) {
      visit(child, depth + 1, run.subagentId);
    }
  };

  for (const root of roots) visit(root, 0, null);
  for (const run of runs) visit(run, 0, null);
  return out;
}

export function extractSpawnChain(
  activeSubagentId: string,
  items: readonly SubagentSwitcherItem[],
): SubagentSwitcherItem[] {
  const byId = new Map<string, SubagentSwitcherItem>();
  for (const item of items) byId.set(item.id, item);
  const chain: SubagentSwitcherItem[] = [];
  const seen = new Set<string>();
  let curr = byId.get(activeSubagentId);
  while (curr && !seen.has(curr.id)) {
    seen.add(curr.id);
    chain.unshift(curr);
    curr = curr.parentSubagentId ? byId.get(curr.parentSubagentId) : undefined;
  }
  return chain;
}

export function extractSubagentEnding(
  run: SubagentRun,
  items: readonly ChatItem[],
): { kind: 'result' | 'failed'; text: string } | null {
  const stateKind = classifySubagentRunState(run.status);
  if (stateKind === 'working' || stateKind === 'waiting') return null;

  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i];
    if (item?.kind === 'assistant' && item.text.trim()) {
      return {
        kind: stateKind === 'failed' ? 'failed' : 'result',
        text: item.text.trim(),
      };
    }
  }
  if (stateKind === 'failed' && run.latestActivity?.trim()) {
    return { kind: 'failed', text: run.latestActivity.trim() };
  }
  return null;
}
