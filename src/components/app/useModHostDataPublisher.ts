import { useEffect, useMemo, useRef, useState } from 'react';
import { getSubscriptionQuotas, isTauriEnvironment } from '../../lib/ipc';
import { respondChatApproval } from '../../lib/ipc/chat';
import { copyWorkspacePath } from '../../lib/ipc/core';
import { readWorkspaceChanges } from '../../lib/ipc/git';
import { scanOddSpecs } from '../../lib/ipc/oddTracker';
import { listInstalledPlugins, listUiSidecars } from '../../lib/ipc/pluginRuntime';
import { listShowViews, subscribeShowUpdated } from '../../lib/ipc/showCanvas';
import { getTicketSnapshot } from '../../lib/ipc/tickets';
import { subscribeLiveChatRuns, type SharedLiveChatRun } from '../../lib/liveChatRunsStore';
import { batchPublishModHostSlices, deriveLegacyModRuntimeData, getModHostSlice } from '../../lib/mods/modHostContext';
import {
  MOD_FOCUS_AGENT_EVENT, MOD_FOCUS_THREAD_EVENT, MOD_OPEN_BROWSER_URL_EVENT,
  MOD_OPEN_FILE_EVENT, MOD_OPEN_STAGE_EVENT, MOD_RESOLVE_APPROVAL_EVENT,
} from '../../lib/mods/modIntentDispatcher';
import type {
  ModAgentItem, ModAskItem, ModDataSliceKey, ModGitModifiedFile, ModGitWorktreeItem,
  ModHostSliceMap, ModOddSpecItem, ModPortItem, ModQuotasSlice, ModRuntimeDataContext,
  ModSkillItem, ModTaskItem, ModThreadItem, ModTone,
} from '../../lib/mods/modTypes';
import { useRequiredModDataSlices } from '../../lib/mods/useModHostSlice';
import { isWindowVisiblyActive, subscribeWindowResume } from './windowVisibility';
import { ODD_TRACKER_REFRESH_EVENT } from '../../lib/panels/oddTrackerData';
import { normalizeQuotaSnapshot, type QuotaTone } from '../../lib/panels/quotasPanelData';
import { BUILT_IN_QUICK_ACTIONS, normalizePluginSkills } from '../../lib/panels/skillsPanelData';
import { QUOTA_PREFS_CHANGED_EVENT, readQuotaCache, readQuotaPreferences, saveQuotaCache } from '../../lib/quota/quotaManager';
import { resolveEnabledProviderIds, type ProviderQuotaStatus } from '../../lib/quota/types';
import { hasPendingQuestion } from '../../lib/show/types';
import { getActiveAgentTerminals } from '../../lib/terminalRegistry';
import type { WorkspaceGitSummary } from '../../hooks/useWorkspaceGitSummary';
import type { AgentProfile, Workspace } from '../../types';
import { effectiveSidebarThreadStatus, type ChatThreadSummary, type WorkMode, type WorkspaceSessionTab } from '../sidebar/types';
import { translate, useMessages } from '../../lib/i18n';
import { rightDockChromeMessages } from '../../lib/i18n/messages/rightDockChrome';

export interface ResolveApprovalIntentDetail {
  approvalId: string;
  decision: 'approve' | 'deny';
  threadId?: string;
}

export interface UseModHostDataPublisherParams {
  workspaces: readonly Workspace[];
  selectedWorkspaceId: string | null;
  effectiveDockWorkspaceId: string | null;
  activeGitSummary: WorkspaceGitSummary | null;
  agents: readonly AgentProfile[];
  threads: readonly ChatThreadSummary[];
  selectedThreadId: string | null;
  workMode: WorkMode;
  statusRunningCount: number;
  statusNeedsYouCount: number;
  isStatusBarMounted: boolean;
  workspaceSessions: Record<string, WorkspaceSessionTab[]>;
  onFocusThread: (threadId: string) => void;
  onFocusAgent: (agentId: string, threadId?: string) => void;
  onOpenFile: (path: string, line?: number, region?: 'right-dock' | 'bottom-drawer') => void;
  onOpenBrowserUrl: (url: string) => void;
  onResolveApproval?: (payload: ResolveApprovalIntentDetail) => void | Promise<void>;
  onOpenStage?: (stageId: 'command-center' | 'plans-board' | 'default') => void;
}

const PORT_URL_RE = /\bhttps?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]):(\d{2,5})\b/gi;
const formatElapsed = (m: number): string => (m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${Math.max(0, Math.floor(m))}m`);
const mapQuotaTone = (tone: QuotaTone): ModTone => (tone === 'low' ? 'danger' : tone);
const mapTicketState = (s: string): ModTaskItem['status'] =>
  s === 'Done' ? 'completed' : s === 'In Progress' || s === 'Review' ? 'in-progress' : 'pending';
const toSkillItems = (list: readonly (typeof BUILT_IN_QUICK_ACTIONS)[number][]): ModSkillItem[] =>
  list.map((i) => ({ id: i.id, name: i.name, description: i.description, trigger: i.triggerText, pinned: i.source === 'builtin' }));

/**
 * Shallow + array-item structural equality ignoring volatile `updatedAtMs`
 * timestamps, replacing synchronous `JSON.stringify` diffing on stream ticks.
 */
export function areModValuesEqual(a: unknown, b: unknown, depth = 0): boolean {
  if (Object.is(a, b)) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
    return false;
  }
  if (depth >= 4) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!areModValuesEqual(a[i], b[i], depth + 1)) return false;
    }
    return true;
  }
  const recA = a as Record<string, unknown>;
  const recB = b as Record<string, unknown>;
  const keysA = Object.keys(recA);
  const keysB = Object.keys(recB);
  let countA = 0;
  for (let i = 0; i < keysA.length; i += 1) {
    const key = keysA[i];
    if (key === 'updatedAtMs') continue;
    countA += 1;
    if (!Object.prototype.hasOwnProperty.call(recB, key)) return false;
    if (!areModValuesEqual(recA[key], recB[key], depth + 1)) return false;
  }
  let countB = 0;
  for (let i = 0; i < keysB.length; i += 1) {
    if (keysB[i] !== 'updatedAtMs') countB += 1;
  }
  return countA === countB;
}

export function publishSlicesIfChanged(partial: Partial<ModHostSliceMap>): boolean {
  const diff: Partial<ModHostSliceMap> = {};
  let hasDiff = false;
  for (const [k, incoming] of Object.entries(partial) as Array<[ModDataSliceKey, unknown]>) {
    if (incoming === undefined) continue;
    if (areModValuesEqual(getModHostSlice(k), incoming)) continue;
    (diff as Record<ModDataSliceKey, unknown>)[k] = incoming;
    hasDiff = true;
  }
  if (hasDiff) batchPublishModHostSlices(diff);
  return hasDiff;
}

function buildQuotasSlice(raw: Record<string, ProviderQuotaStatus>): ModQuotasSlice {
  const enabled = resolveEnabledProviderIds(readQuotaPreferences());
  const summaries = normalizeQuotaSnapshot(raw, enabled.length > 0 ? enabled : undefined);
  const connected = summaries.filter((p) => p.connected);
  const lowest = connected.length > 0 ? Math.min(...connected.map((p) => p.lowestRemainingPct)) : null;
  const worst = connected.find((p) => p.lowestRemainingPct === lowest) ?? connected[0] ?? summaries[0] ?? null;
  return {
    lowestRemainingPct: lowest, summaryPct: lowest, statusTone: worst?.connected ? mapQuotaTone(worst.tone) : 'neutral',
    activeLabel: worst
      ? `${worst.providerLabel} ${worst.connected ? `${worst.lowestRemainingPct}%` : translate(rightDockChromeMessages, 'offline')}`
      : translate(rightDockChromeMessages, 'noData'),
    resetLabel: worst?.windows.find((w) => w.resetLabel)?.resetLabel ?? null,
    providers: summaries.map((p) => ({
      provider: p.providerId, label: p.providerLabel, remainingPct: p.connected ? p.lowestRemainingPct : null,
      resetLabel: p.windows.find((w) => w.resetLabel)?.resetLabel ?? undefined, tone: p.connected ? mapQuotaTone(p.tone) : 'neutral',
    })),
    updatedAtMs: Date.now(),
  };
}

function extractTerminalPorts(workspaceId: string | null, sessions: Record<string, WorkspaceSessionTab[]>): ModPortItem[] {
  const byPort = new Map<number, ModPortItem>();
  const scan = (text: string | null | undefined, label: string, wsId?: string | null) => {
    if (!text) return;
    PORT_URL_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = PORT_URL_RE.exec(text)) !== null) {
      const port = Number.parseInt(m[1], 10);
      if (Number.isInteger(port) && port >= 1 && port <= 65535 && !byPort.has(port)) {
        byPort.set(port, { port, host: 'localhost', url: `http://localhost:${port}`, label, workspaceId: wsId ?? workspaceId, source: 'terminal' });
      }
    }
  };
  for (const term of getActiveAgentTerminals()) {
    if (workspaceId && term.workspaceId && term.workspaceId !== workspaceId) continue;
    const label = term.title || term.engine || 'Terminal';
    scan(term.latestLine, label, term.workspaceId);
    scan(term.title, label, term.workspaceId);
  }
  for (const tab of workspaceId ? (sessions[workspaceId] ?? []) : []) {
    scan(tab.title, tab.title, workspaceId);
    for (const pane of tab.panes ?? []) scan(pane.label, pane.label || tab.title, workspaceId);
  }
  return Array.from(byPort.values());
}

function buildAgentSlice(liveRuns: readonly SharedLiveChatRun[], agents: readonly AgentProfile[], wsId: string | null, now: number): ModAgentItem[] {
  const items: ModAgentItem[] = [];
  const seen = new Set<string>();
  for (const run of liveRuns) {
    const id = run.runId || run.agentId || run.threadId;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    items.push({
      id, name: run.title || run.provider || id, provider: run.provider,
      status: run.needsYou ? 'needs-you' : run.status === 'idle' ? 'idle' : 'running',
      tool: run.line ?? null, threadId: run.threadId, parentId: run.parentThreadId ?? null,
      elapsedMs: run.startedAtUnixMs ? Math.max(0, now - run.startedAtUnixMs) : undefined, workspaceId: run.workspaceId ?? wsId,
    });
  }
  for (const p of agents) {
    if (seen.has(p.id)) continue;
    seen.add(p.id);
    items.push({ id: p.id, name: p.name, model: p.defaultModel ?? undefined, provider: p.engine, status: 'idle', workspaceId: wsId });
  }
  return items;
}

export function buildGitWorktreesSlice(
  mainWorkspacePath: string | null,
  branch: string,
  dirtyCount: number,
  threads: readonly ChatThreadSummary[],
  activeWorkspaceId: string | null,
): ModGitWorktreeItem[] {
  const items: ModGitWorktreeItem[] = [];
  const seen = new Set<string>();
  const cleanMain = mainWorkspacePath?.trim() ?? '';
  if (cleanMain) {
    seen.add(cleanMain.toLowerCase());
    items.push({
      path: cleanMain,
      branch: branch || 'HEAD',
      isMain: true,
      dirtyCount,
    });
  }
  for (const thread of threads) {
    if (activeWorkspaceId && thread.workspaceId && thread.workspaceId !== activeWorkspaceId) continue;
    const wt = (thread as { worktreePath?: string | null }).worktreePath?.trim();
    if (!wt) continue;
    const key = wt.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    items.push({
      path: wt,
      branch: (thread as { gitBranch?: string | null }).gitBranch?.trim() || 'detached',
      isMain: false,
    });
  }
  return items;
}

export function buildAskSlice(
  threads: readonly ChatThreadSummary[],
  showAsks: readonly ModAskItem[],
  liveRuns: readonly SharedLiveChatRun[] = [],
  now: number = Date.now()
): ModAskItem[] {
  const asks: ModAskItem[] = [...showAsks];
  const seen = new Set(asks.map((a) => a.id));
  const approvalThreadIds = new Set<string>();
  const threadById = new Map(threads.map((t) => [t.id, t]));
  for (const t of threads) {
    if (t.pendingApproval) {
      const id = t.pendingApproval.requestId || `approval:${t.id}`;
      approvalThreadIds.add(t.id);
      if (!seen.has(id)) {
        seen.add(id);
        asks.push({
          id, kind: 'approval', title: t.pendingApproval.toolName || t.pendingApproval.kind || translate(rightDockChromeMessages, 'approvalRequired'),
          summary: t.pendingApproval.reason ?? t.pendingApproval.command ?? undefined,
          threadId: t.id, threadTitle: t.title, workspaceId: t.workspaceId ?? null, createdAtMs: t.updatedAtUnixMs || now, urgent: true,
        });
      }
    }
    if (t.pendingUserInput) {
      const id = t.pendingUserInput.requestId || `input:${t.id}`;
      if (!seen.has(id)) {
        seen.add(id);
        asks.push({
          id, kind: 'show-question', title: t.pendingUserInput.questions?.[0]?.header || translate(rightDockChromeMessages, 'inputRequested'),
          threadId: t.id, threadTitle: t.title, workspaceId: t.workspaceId ?? null, createdAtMs: t.updatedAtUnixMs || now, urgent: true,
        });
      }
    }
  }
  for (const run of liveRuns) {
    if (!run.needsYou || !run.threadId || approvalThreadIds.has(run.threadId)) continue;
    const id = run.runId ? `live-approval:${run.runId}` : `approval:${run.threadId}`;
    if (seen.has(id)) continue;
    seen.add(id);
    approvalThreadIds.add(run.threadId);
    const matchedThread = threadById.get(run.threadId);
    const runLabel = run.title?.trim() || run.provider?.trim() || translate(rightDockChromeMessages, 'actorAgent');
    const agentId = run.runId || run.agentId || run.threadId;
    asks.push({
      id,
      kind: 'approval',
      title: translate(rightDockChromeMessages, 'agentRequiresApproval', { agent: runLabel }),
      summary: run.line?.trim() || undefined,
      threadId: run.threadId,
      threadTitle: matchedThread?.title || runLabel,
      agentId,
      workspaceId: run.workspaceId ?? matchedThread?.workspaceId ?? null,
      createdAtMs: run.startedAtUnixMs || now,
      urgent: true,
    });
  }
  return asks;
}

function bindWindowListeners(entries: ReadonlyArray<[string, EventListener]>): () => void {
  for (const [ev, fn] of entries) window.addEventListener(ev, fn);
  return () => { for (const [ev, fn] of entries) window.removeEventListener(ev, fn); };
}

function useLazyCollector(
  enabled: boolean, run: (isCancelled: () => boolean) => void | Promise<void>,
  deps: readonly unknown[], events?: readonly string[], intervalMs?: number
): void {
  const runRef = useRef(run);
  runRef.current = run;
  useEffect(() => {
    if (!enabled) return undefined;
    let cancelled = false;
    const invoke = () => { void runRef.current(() => cancelled); };
    const invokeIfVisible = () => {
      if (!isWindowVisiblyActive()) return;
      invoke();
    };
    invokeIfVisible();
    const unbind = events?.length ? bindWindowListeners(events.map((ev) => [ev, invokeIfVisible])) : undefined;
    const timer = intervalMs ? window.setInterval(invokeIfVisible, intervalMs) : undefined;
    const unsubResume = intervalMs ? subscribeWindowResume(invoke) : undefined;
    return () => {
      cancelled = true;
      unbind?.();
      unsubResume?.();
      if (timer !== undefined) window.clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, ...deps]);
}

/**
 * Lazily populates ModHostContext v2 slices ONLY for slices required by enabled mods,
 * wires safe host intent events to App callbacks, and never subscribes to the full
 * mod host snapshot so publishing slices cannot trigger parent re-renders.
 */
export function useModHostDataPublisher(
  params: UseModHostDataPublisherParams
): ModRuntimeDataContext {
  const { locale, t } = useMessages(rightDockChromeMessages);
  const { workspaces, selectedWorkspaceId, effectiveDockWorkspaceId, activeGitSummary, agents, threads, selectedThreadId, workMode, statusRunningCount, statusNeedsYouCount, isStatusBarMounted, workspaceSessions } = params;

  const requiredSlices = useRequiredModDataSlices();
  const activeWorkspace = useMemo(
    () => workspaces.find((w) => w.id === (effectiveDockWorkspaceId ?? selectedWorkspaceId)) ?? workspaces[0] ?? null,
    [workspaces, effectiveDockWorkspaceId, selectedWorkspaceId]
  );
  const activeWorkspaceId = activeWorkspace?.id ?? null;
  const activeWorkspaceName = activeWorkspace?.displayName || activeWorkspace?.id || 'Workspace';
  const activeThreadTitle = useMemo(() => threads.find((t) => t.id === selectedThreadId)?.title || t('noActiveThread'), [threads, selectedThreadId, t]);

  const needsSession = requiredSlices.has('session') || isStatusBarMounted;
  const [needsGit, needsAgents, needsThreads, needsAsks, needsQuotas, needsOddSpecs, needsTasks, needsSkills, needsPorts] = [
    requiredSlices.has('git'), requiredSlices.has('agents'), requiredSlices.has('threads'),
    requiredSlices.has('asks'), requiredSlices.has('quotas'), requiredSlices.has('oddSpecs'),
    requiredSlices.has('tasks'), requiredSlices.has('skills'), requiredSlices.has('ports'),
  ];

  const sessionStartRef = useRef<number>(Date.now());
  const [sessionMinutes, setSessionMinutes] = useState<number>(0);
  useEffect(() => {
    if (!needsSession && requiredSlices.size === 0) return undefined;
    const tick = () => {
      if (!isWindowVisiblyActive()) return;
      setSessionMinutes(Math.max(0, Math.floor((Date.now() - sessionStartRef.current) / 60_000)));
    };
    tick();
    const timer = window.setInterval(tick, 30_000);
    const unsubResume = subscribeWindowResume(tick);
    return () => {
      window.clearInterval(timer);
      unsubResume();
    };
  }, [needsSession, requiredSlices.size]);

  const [liveRuns, setLiveRuns] = useState<SharedLiveChatRun[]>([]);
  useEffect(() => {
    if ((!needsAgents && !needsAsks) || !isTauriEnvironment()) return undefined;
    return subscribeLiveChatRuns((runs) => setLiveRuns(runs), { immediate: true });
  }, [needsAgents, needsAsks]);

  const [gitFiles, setGitFiles] = useState<ModGitModifiedFile[]>([]);
  const [activeWorkspacePath, setActiveWorkspacePath] = useState<string | null>(null);
  useLazyCollector(needsGit && Boolean(activeWorkspaceId) && isTauriEnvironment(), async (isCancelled) => {
    if (!activeWorkspaceId) return;
    try {
      const [c, resolvedPath] = await Promise.all([
        readWorkspaceChanges(activeWorkspaceId),
        copyWorkspacePath(activeWorkspaceId).catch(() => ''),
      ]);
      if (!isCancelled()) {
        setGitFiles((c.files ?? []).slice(0, 12).map((f) => ({ path: f.path, status: f.status })));
        const trimmed = (resolvedPath || '').trim();
        setActiveWorkspacePath(trimmed || null);
      }
    } catch (err) {
      if (!isCancelled()) console.warn('[useModHostDataPublisher] git changes failed:', err);
    }
  }, [activeWorkspaceId], ['focus']);

  const [showAsks, setShowAsks] = useState<ModAskItem[]>([]);
  useEffect(() => {
    if (!needsAsks || !selectedThreadId || !isTauriEnvironment()) { setShowAsks((prev) => (prev.length ? [] : prev)); return undefined; }
    let cancelled = false;
    const load = () => {
      void listShowViews(selectedThreadId).then((views) => {
        if (!cancelled) setShowAsks(views.filter((v) => hasPendingQuestion(v)).map((v) => ({
          id: `show:${v.threadId}:${v.pane}`, kind: 'show-question', title: v.title || t('showQuestion'),
          summary: v.pane, threadId: v.threadId, createdAtMs: v.updatedAt || v.at || Date.now(), urgent: true,
        })));
      }).catch((err) => { if (!cancelled) console.warn('[useModHostDataPublisher] Show asks failed:', err); });
    };
    load();
    const unsub = subscribeShowUpdated((p) => { if (!p || p.threadId === selectedThreadId) load(); });
    return () => { cancelled = true; unsub(); };
  }, [needsAsks, selectedThreadId]);

  const gitBranch = activeGitSummary?.branch ?? '', gitAhead = activeGitSummary?.ahead ?? 0,
    gitBehind = activeGitSummary?.behind ?? 0, gitChangedCount = activeGitSummary?.changedCount ?? gitFiles.length,
    gitStagedCount = activeGitSummary?.stagedCount ?? 0;

  useEffect(() => {
    const partial: Partial<ModHostSliceMap> = {};
    const now = Date.now();
    if (needsSession) {
      partial.session = {
        workspaceId: activeWorkspaceId, workspaceName: activeWorkspaceName, activeThreadId: selectedThreadId,
        activeThreadTitle, effectiveMode: workMode === 'code' ? 'code' : 'chat',
        elapsedMinutes: sessionMinutes, elapsedLabel: formatElapsed(sessionMinutes), startedAtMs: sessionStartRef.current,
      };
    }
    if (needsGit) {
      const fallbackPath = (activeWorkspace as { path?: string | null } | null)?.path?.trim() || null;
      const resolvedMainPath = activeWorkspacePath ?? fallbackPath;
      partial.git = {
        workspaceId: activeWorkspaceId, workspaceName: activeWorkspaceName, branch: gitBranch, ahead: gitAhead,
        behind: gitBehind, changedCount: gitChangedCount, stagedCount: gitStagedCount, modifiedFiles: gitFiles,
        worktrees: buildGitWorktreesSlice(resolvedMainPath, gitBranch, gitChangedCount, threads, activeWorkspaceId),
        updatedAtMs: now,
      };
    }
    if (needsAgents) partial.agents = buildAgentSlice(liveRuns, agents, activeWorkspaceId, now);
    if (needsThreads) {
      partial.threads = threads.map<ModThreadItem>((t) => {
        const effStatus = effectiveSidebarThreadStatus(t);
        return {
          id: t.id, title: t.title || translate(rightDockChromeMessages, 'untitledThread', undefined, locale), workspaceId: t.workspaceId ?? null,
          status: effStatus === 'waiting' ? 'needs-you' : effStatus === 'running' || effStatus === 'error' ? effStatus : 'idle',
          isActive: t.id === selectedThreadId, unreadCount: t.unread ? 1 : 0,
          needsYou: Boolean(t.pendingApproval || t.pendingUserInput || effStatus === 'waiting'), updatedAtMs: t.updatedAtUnixMs,
        };
      });
    }
    if (needsAsks) partial.asks = buildAskSlice(threads, showAsks, liveRuns, now);
    publishSlicesIfChanged(partial);
  }, [locale, needsSession, needsGit, needsAgents, needsThreads, needsAsks, activeWorkspace, activeWorkspaceId, activeWorkspaceName, activeWorkspacePath, selectedThreadId, activeThreadTitle, workMode, sessionMinutes, gitBranch, gitAhead, gitBehind, gitChangedCount, gitStagedCount, gitFiles, liveRuns, agents, threads, showAsks]);

  useLazyCollector(needsQuotas, async (isCancelled) => {
    const cached = readQuotaCache();
    if (Object.keys(cached).length > 0) publishSlicesIfChanged({ quotas: buildQuotasSlice(cached) });
    if (!isTauriEnvironment()) return;
    try {
      const enabled = resolveEnabledProviderIds(readQuotaPreferences());
      const incoming = await getSubscriptionQuotas(false, enabled.length > 0 ? enabled : undefined);
      if (isCancelled() || !incoming || typeof incoming !== 'object') return;
      const merged = { ...readQuotaCache(), ...incoming };
      saveQuotaCache(merged);
      publishSlicesIfChanged({ quotas: buildQuotasSlice(merged) });
    } catch (err) { if (!isCancelled()) console.warn('[useModHostDataPublisher] quotas failed:', err); }
  }, [], [QUOTA_PREFS_CHANGED_EVENT]);

  useLazyCollector(needsOddSpecs && isTauriEnvironment(), async (isCancelled) => {
    try {
      const cwd = activeWorkspaceId ? ((await copyWorkspacePath(activeWorkspaceId).catch(() => '')).trim() || null) : null;
      const res = await scanOddSpecs(cwd);
      if (isCancelled()) return;
      const oddSpecs: ModOddSpecItem[] = res.specs.map((s) => ({
        id: s.slug, slug: s.slug, title: s.title, relativePath: s.relativePath, totalTasks: s.totalTasks,
        completedTasks: s.completedTasks, pendingTasks: s.pendingTasks, progressPct: s.progressPct,
        activeTaskId: s.tasks.find((t) => !t.completed)?.id ?? null, updatedAtMs: s.modifiedAtUnixMs,
      }));
      publishSlicesIfChanged({ oddSpecs });
    } catch (err) { if (!isCancelled()) console.warn('[useModHostDataPublisher] oddSpecs failed:', err); }
  }, [activeWorkspaceId], [ODD_TRACKER_REFRESH_EVENT, 'focus']);

  useLazyCollector(needsTasks && isTauriEnvironment(), async (isCancelled) => {
    try {
      const snap = await getTicketSnapshot();
      if (isCancelled()) return;
      const open = (snap.issues ?? []).filter((i) => !i.archivedAt);
      publishSlicesIfChanged({
        tasks: {
          pendingCount: open.filter((i) => i.state === 'To Do').length,
          inProgressCount: open.filter((i) => i.state === 'In Progress' || i.state === 'Review').length,
          completedCount: open.filter((i) => i.state === 'Done').length,
          totalCount: open.length, activeTaskTitle: open.find((i) => i.state === 'In Progress')?.title ?? null,
          items: open.slice(0, 12).map((i) => ({ id: i.id, title: i.title, status: mapTicketState(i.state), threadId: i.sourceThreadId ?? null, oddPath: i.oddPath ?? null })),
        },
      });
    } catch (err) { if (!isCancelled()) console.warn('[useModHostDataPublisher] tasks failed:', err); }
  }, [], ['focus']);

  useLazyCollector(needsSkills, async (isCancelled) => {
    publishSlicesIfChanged({ skills: toSkillItems(BUILT_IN_QUICK_ACTIONS) });
    if (!isTauriEnvironment()) return;
    try {
      const plugins = await listInstalledPlugins({ workspaceId: activeWorkspaceId });
      if (!isCancelled()) publishSlicesIfChanged({ skills: toSkillItems([...normalizePluginSkills(plugins), ...BUILT_IN_QUICK_ACTIONS]) });
    } catch (err) { if (!isCancelled()) console.warn('[useModHostDataPublisher] skills failed:', err); }
  }, [activeWorkspaceId], ['kite:plugins-updated']);

  useLazyCollector(needsPorts, async (isCancelled) => {
    const merged = new Map<number, ModPortItem>();
    for (const item of extractTerminalPorts(activeWorkspaceId, workspaceSessions)) merged.set(item.port, item);
    if (isTauriEnvironment()) {
      try {
        const sidecars = await listUiSidecars(activeWorkspaceId);
        if (isCancelled()) return;
        for (const sc of sidecars) {
          const port = sc.state === 'running' ? (sc.upstreamPort ?? sc.proxyPort) : null;
          if (!port || merged.has(port)) continue;
          merged.set(port, {
            port, host: 'localhost', url: sc.entryUrl || sc.proxyUrl || `http://localhost:${port}`,
            processName: sc.sidecarId, pid: sc.pid ?? undefined, workspaceId: activeWorkspaceId, label: sc.displayName || sc.sidecarId, source: 'sidecar',
          });
        }
      } catch (err) { if (!isCancelled()) console.warn('[useModHostDataPublisher] sidecar ports failed:', err); }
    }
    if (!isCancelled()) publishSlicesIfChanged({ ports: Array.from(merged.values()) });
  }, [activeWorkspaceId, workspaceSessions], undefined, 10_000);

  const callbacksRef = useRef(params);
  callbacksRef.current = params;
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    return bindWindowListeners([
      [MOD_FOCUS_THREAD_EVENT, (ev) => { const id = (ev as CustomEvent<{ threadId?: string }>).detail?.threadId; if (id) callbacksRef.current.onFocusThread(id); }],
      [MOD_FOCUS_AGENT_EVENT, (ev) => { const d = (ev as CustomEvent<{ agentId?: string; threadId?: string }>).detail; if (d?.agentId) callbacksRef.current.onFocusAgent(d.agentId, d.threadId); }],
      [MOD_OPEN_FILE_EVENT, (ev) => { const d = (ev as CustomEvent<{ path?: string; line?: number; region?: 'right-dock' | 'bottom-drawer' }>).detail; if (d?.path) callbacksRef.current.onOpenFile(d.path, d.line, d.region); }],
      [MOD_OPEN_BROWSER_URL_EVENT, (ev) => { const url = (ev as CustomEvent<{ url?: string }>).detail?.url; if (url) callbacksRef.current.onOpenBrowserUrl(url); }],
      [MOD_RESOLVE_APPROVAL_EVENT, (ev) => {
        const d = (ev as CustomEvent<ResolveApprovalIntentDetail>).detail;
        if (!d?.approvalId || (d.decision !== 'approve' && d.decision !== 'deny')) return;
        if (callbacksRef.current.onResolveApproval) { void callbacksRef.current.onResolveApproval(d); return; }
        const tid = d.threadId || callbacksRef.current.threads.find((t) => t.pendingApproval?.requestId === d.approvalId)?.id;
        if (tid && isTauriEnvironment()) {
          void respondChatApproval(tid, d.decision === 'approve' ? 'allowOnce' : 'deny', d.approvalId)
            .then(() => window.dispatchEvent(new CustomEvent('kite:threads-changed')))
            .catch((err) => console.warn('[useModHostDataPublisher] respondChatApproval failed:', err));
        }
      }],
      [MOD_OPEN_STAGE_EVENT, (ev) => { const s = (ev as CustomEvent<{ stageId?: 'command-center' | 'plans-board' | 'default' }>).detail?.stageId; if (s) callbacksRef.current.onOpenStage?.(s); }],
    ]);
  }, []);

  return useMemo(() => {
    const derived = deriveLegacyModRuntimeData({
      session: getModHostSlice('session'),
      git: getModHostSlice('git'),
      agents: getModHostSlice('agents'),
      threads: getModHostSlice('threads'),
      asks: getModHostSlice('asks'),
      quotas: getModHostSlice('quotas'),
      oddSpecs: getModHostSlice('oddSpecs'),
      tasks: getModHostSlice('tasks'),
      skills: getModHostSlice('skills'),
      ports: getModHostSlice('ports'),
      mcp: getModHostSlice('mcp'),
      context: getModHostSlice('context'),
    });
    return {
      ...derived,
      workspaceName: needsGit || needsSession ? derived.workspaceName : activeWorkspaceName,
      workspaceChangedCount: needsGit ? derived.workspaceChangedCount : gitChangedCount,
      agentsTotalCount: needsAgents ? derived.agentsTotalCount : agents.length,
      agentsRunningCount: Math.max(derived.agentsRunningCount, statusRunningCount),
      agentsNeedsYouCount: Math.max(derived.agentsNeedsYouCount, statusNeedsYouCount),
      threadsTotalCount: needsThreads ? derived.threadsTotalCount : threads.length,
      threadsActiveTitle: needsSession ? derived.threadsActiveTitle : activeThreadTitle,
      sessionElapsedLabel: needsSession ? derived.sessionElapsedLabel : formatElapsed(sessionMinutes),
    };
  }, [needsGit, needsSession, needsAgents, needsThreads, activeWorkspaceName, gitChangedCount, agents.length, statusRunningCount, statusNeedsYouCount, threads.length, activeThreadTitle, sessionMinutes]);
}
