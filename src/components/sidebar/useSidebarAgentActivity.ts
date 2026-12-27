import { useEffect, useMemo, useRef, useState } from 'react';
import type { AgentProfile } from '../../types';
import type { SidebarProps } from './types';
import { mergeAgentRailActivity } from './agentRailHelpers';
import { invokeCommand } from '../../lib/ipc';

export interface UseSidebarAgentActivityOptions {
  effectiveMode: 'code' | 'chat';
  hidden: boolean;
  onSelectAgent: (id: string) => void;
  agentActivity: NonNullable<SidebarProps['agentActivity']>;
  runningAgentsCount?: number;
  onRailActivitySummaryChange?: SidebarProps['onRailActivitySummaryChange'];
}

function stringArraysEqual(a?: string[], b?: string[]): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function childRunsEqual(
  a?: NonNullable<SidebarProps['agentActivity']>[string]['childRuns'],
  b?: NonNullable<SidebarProps['agentActivity']>[string]['childRuns'],
): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i];
    const y = b[i];
    if (
      x.id !== y.id ||
      x.title !== y.title ||
      x.status !== y.status ||
      x.threadId !== y.threadId ||
      x.attention !== y.attention ||
      x.unread !== y.unread ||
      x.pinned !== y.pinned ||
      x.pendingApproval !== y.pendingApproval ||
      x.pendingUserInput !== y.pendingUserInput ||
      x.routineId !== y.routineId ||
      x.provider !== y.provider ||
      x.createdAtUnixMs !== y.createdAtUnixMs ||
      x.updatedAtUnixMs !== y.updatedAtUnixMs ||
      x.latestActivity !== y.latestActivity
    ) {
      return false;
    }
  }
  return true;
}

function railActivityMapsEqual(
  prev: NonNullable<SidebarProps['agentActivity']>,
  next: NonNullable<SidebarProps['agentActivity']>,
): boolean {
  if (prev === next) return true;
  const prevKeys = Object.keys(prev);
  const nextKeys = Object.keys(next);
  if (prevKeys.length !== nextKeys.length) return false;
  for (const key of nextKeys) {
    if (!(key in prev)) return false;
    const a = prev[key];
    const b = next[key];
    if (
      a.runningCount !== b.runningCount ||
      a.needsYou !== b.needsYou ||
      a.needsYouCount !== b.needsYouCount ||
      a.sensitiveApprovalCount !== b.sensitiveApprovalCount ||
      a.activeItemCount !== b.activeItemCount ||
      a.pendingSuggestionsCount !== b.pendingSuggestionsCount ||
      a.unreadCount !== b.unreadCount ||
      a.usageLimited !== b.usageLimited ||
      a.usageLimitReason !== b.usageLimitReason ||
      a.totalConversationCount !== b.totalConversationCount ||
      a.atUnixMs !== b.atUnixMs ||
      a.line !== b.line ||
      !stringArraysEqual(a.runningSources, b.runningSources) ||
      !stringArraysEqual(a.sensitiveModules, b.sensitiveModules) ||
      !childRunsEqual(a.childRuns, b.childRuns)
    ) {
      return false;
    }
  }
  return true;
}

export function useSidebarAgentActivity({
  effectiveMode,
  hidden,
  onSelectAgent,
  agentActivity,
  runningAgentsCount,
  onRailActivitySummaryChange,
}: UseSidebarAgentActivityOptions) {
  const [createdAgents, setCreatedAgents] = useState<AgentProfile[]>([]);
  const [probedAvailability, setProbedAvailability] = useState<SidebarProps['availability']>();
  const [railActivity, setRailActivity] = useState<NonNullable<SidebarProps['agentActivity']>>({});
  const availabilityProbedRef = useRef(false);
  const hasLoadedActivityOnceRef = useRef(false);

  // Listen for agent creation events
  useEffect(() => {
    const onCreated = (event: Event) => {
      const agent = (event as CustomEvent<AgentProfile>).detail;
      if (!agent?.id) return;
      setCreatedAgents((current) =>
        current.some((item) => item.id === agent.id) ? current : [...current, agent],
      );
      onSelectAgent(agent.id);
    };
    window.addEventListener('studio-agent-created', onCreated);
    return () => window.removeEventListener('studio-agent-created', onCreated);
  }, [onSelectAgent]);

  // Probe agent engine availability once per session instead of re-probing on every mode switch
  useEffect(() => {
    if (effectiveMode !== 'chat' || availabilityProbedRef.current) return;
    let cancelled = false;

    const apply = (
      payload: {
        hasProbed?: boolean;
        phase?: string;
        teammates?: Array<{ engine?: string; installed?: boolean }>;
      } | null,
    ) => {
      if (!payload?.teammates) return;
      const next: NonNullable<SidebarProps['availability']> = {
        hasProbed: payload.hasProbed ?? payload.phase === 'ready',
      };
      for (const teammate of payload.teammates) {
        if (teammate.engine) next[teammate.engine] = teammate.installed === true;
      }
      setProbedAvailability(next);
    };

    const loadAvailability = async () => {
      let cachedProbed = false;
      try {
        const cached = await invokeCommand<{
          hasProbed?: boolean;
          phase?: string;
          teammates?: Array<{ engine?: string; installed?: boolean }>;
        }>('get_agent_availability', {
          supportedSchemaVersion: 1,
        });
        if (!cancelled) {
          apply(cached);
          cachedProbed = Boolean(cached?.hasProbed ?? cached?.phase === 'ready');
          if (cachedProbed) {
            availabilityProbedRef.current = true;
          }
        }
      } catch (err) {
        console.warn('[Sidebar] get_agent_availability notice:', err);
      }
      if (cancelled || availabilityProbedRef.current) return;
      try {
        const probed = await invokeCommand<{
          hasProbed?: boolean;
          phase?: string;
          teammates?: Array<{ engine?: string; installed?: boolean }>;
        }>('probe_agent_availability', {
          supportedSchemaVersion: 1,
          force: false,
        });
        if (!cancelled) {
          apply(probed);
          availabilityProbedRef.current = true;
        }
      } catch (err) {
        console.warn('[Sidebar] probe_agent_availability notice:', err);
      }
    };

    void loadAvailability();
    return () => {
      cancelled = true;
    };
  }, [effectiveMode]);

  // Poll agent rail activity only when Sidebar is visible and document is visible
  useEffect(() => {
    if (effectiveMode !== 'chat' || hidden) return;
    let cancelled = false;
    let timer: number | null = null;

    const isPageVisible = () =>
      typeof document === 'undefined' ||
      (!document.hidden && document.visibilityState === 'visible');

    let wasVisible = isPageVisible();

    const loadActivity = async () => {
      if (cancelled || !isPageVisible()) return;
      try {
        const rows = await invokeCommand<
          Array<{
            agentId?: string;
            runningCount?: number;
            runningSources?: string[];
            needsYou?: boolean;
            needsYouCount?: number;
            sensitiveApprovalCount?: number;
            sensitiveModules?: string[];
            activeItemCount?: number;
            pendingSuggestionsCount?: number;
            unreadCount?: number;
            usageLimited?: boolean;
            usageLimitReason?: string | null;
            childRuns?: Array<{
              id: string;
              title: string;
              status: string;
              threadId?: string | null;
              attention?: string | null;
              unread?: boolean;
              pinned?: boolean;
              pendingApproval?: boolean;
              pendingUserInput?: boolean;
              routineId?: string | null;
              provider?: string | null;
              createdAtUnixMs?: number | null;
              updatedAtUnixMs?: number | null;
              latestActivity?: string | null;
              worktree?: string | null;
            }>;
            totalConversationCount?: number;
            atUnixMs?: number | null;
            line?: string | null;
          }>
        >('list_agent_rail_activity', {
          supportedSchemaVersion: 1,
        });
        if (cancelled || !Array.isArray(rows)) return;
        const next: NonNullable<SidebarProps['agentActivity']> = {};
        for (const row of rows) {
          if (!row.agentId) continue;
          next[row.agentId] = {
            runningCount: row.runningCount ?? 0,
            runningSources: row.runningSources,
            needsYou: row.needsYou ?? false,
            needsYouCount: row.needsYouCount,
            sensitiveApprovalCount: row.sensitiveApprovalCount,
            sensitiveModules: row.sensitiveModules,
            activeItemCount: row.activeItemCount,
            pendingSuggestionsCount: row.pendingSuggestionsCount,
            unreadCount: row.unreadCount,
            usageLimited: row.usageLimited,
            usageLimitReason: row.usageLimitReason ?? undefined,
            childRuns: row.childRuns,
            totalConversationCount: row.totalConversationCount,
            atUnixMs: row.atUnixMs ?? undefined,
            line: row.line ?? undefined,
          };
        }
        hasLoadedActivityOnceRef.current = true;
        setRailActivity((prev) => (railActivityMapsEqual(prev, next) ? prev : next));
      } catch (err) {
        console.warn('[Sidebar] list_agent_rail_activity notice:', err);
      }
    };

    let refreshTimer: number | null = null;
    const scheduleImmediateRefresh = () => {
      if (cancelled || !isPageVisible() || refreshTimer !== null) return;
      refreshTimer = window.setTimeout(() => {
        refreshTimer = null;
        if (!cancelled && isPageVisible()) {
          void loadActivity();
        }
      }, 120);
    };

    const stopPolling = () => {
      if (timer !== null) {
        window.clearInterval(timer);
        timer = null;
      }
      if (refreshTimer !== null) {
        window.clearTimeout(refreshTimer);
        refreshTimer = null;
      }
    };

    const startPolling = () => {
      if (cancelled || timer !== null || !isPageVisible()) return;
      timer = window.setInterval(() => {
        if (!cancelled && isPageVisible()) {
          void loadActivity();
        }
      }, 4000);
    };

    const handleVisibilityChange = () => {
      const visibleNow = isPageVisible();
      if (visibleNow) {
        if (!wasVisible) {
          void loadActivity();
        }
        wasVisible = true;
        startPolling();
      } else {
        wasVisible = false;
        stopPolling();
      }
    };

    let initialDeferTimer: number | null = null;
    if (wasVisible) {
      if (hasLoadedActivityOnceRef.current) {
        // Defer warm-unhide IPC until the 160ms GPU sidebar slide completes.
        initialDeferTimer = window.setTimeout(() => {
          initialDeferTimer = null;
          if (!cancelled && isPageVisible()) {
            void loadActivity();
          }
        }, 180);
      } else {
        void loadActivity();
      }
      startPolling();
    }

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('kite:threads-changed', scheduleImmediateRefresh);
      window.addEventListener('kite:agent-turn-settled', scheduleImmediateRefresh);
      window.addEventListener('kite:notifications-refresh', scheduleImmediateRefresh);
      window.addEventListener('kite:mark-thread-read', scheduleImmediateRefresh);
    }

    return () => {
      cancelled = true;
      if (initialDeferTimer !== null) {
        window.clearTimeout(initialDeferTimer);
        initialDeferTimer = null;
      }
      stopPolling();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('kite:threads-changed', scheduleImmediateRefresh);
        window.removeEventListener('kite:agent-turn-settled', scheduleImmediateRefresh);
        window.removeEventListener('kite:notifications-refresh', scheduleImmediateRefresh);
        window.removeEventListener('kite:mark-thread-read', scheduleImmediateRefresh);
      }
    };
  }, [effectiveMode, hidden]);

  useEffect(() => {
    if (!onRailActivitySummaryChange) return;
    let runningCount = 0;
    let computedNeedsYou = 0;
    const ids = new Set([...Object.keys(agentActivity), ...Object.keys(railActivity)]);
    for (const id of ids) {
      const a = agentActivity[id];
      const r = railActivity[id];
      runningCount += Math.max(a?.runningCount ?? 0, r?.runningCount ?? 0);
      const count = Math.max(
        a?.needsYouCount ?? 0,
        r?.needsYouCount ?? 0,
        a?.sensitiveApprovalCount ?? 0,
        r?.sensitiveApprovalCount ?? 0,
      );
      if (count > 0) {
        computedNeedsYou += count;
      } else if (a?.needsYou || r?.needsYou) {
        computedNeedsYou += 1;
      }
    }
    onRailActivitySummaryChange({ runningCount, needsYouCount: computedNeedsYou });
  }, [agentActivity, railActivity, onRailActivitySummaryChange]);

  const mergedAgentActivity = useMemo(
    () => mergeAgentRailActivity(agentActivity, railActivity),
    [agentActivity, railActivity],
  );

  const resolvedRunningCount = useMemo(() => {
    if (runningAgentsCount !== undefined) return runningAgentsCount;
    let total = 0;
    for (const act of Object.values(mergedAgentActivity)) {
      total += act.runningCount ?? 0;
    }
    return total;
  }, [runningAgentsCount, mergedAgentActivity]);

  const resolvedNeedsYouAgentsCount = useMemo(() => {
    let total = 0;
    for (const act of Object.values(mergedAgentActivity)) {
      if (
        (act.runningCount ?? 0) === 0 &&
        (act.needsYou || (act.needsYouCount ?? 0) > 0 || (act.sensitiveApprovalCount ?? 0) > 0)
      ) {
        total += 1;
      }
    }
    return total;
  }, [mergedAgentActivity]);

  const resolvedUnreadAgentsCount = useMemo(() => {
    let total = 0;
    for (const act of Object.values(mergedAgentActivity)) {
      if (
        (act.runningCount ?? 0) === 0 &&
        !act.needsYou &&
        (act.needsYouCount ?? 0) === 0 &&
        (act.unreadCount ?? 0) > 0
      ) {
        total += 1;
      }
    }
    return total;
  }, [mergedAgentActivity]);

  return {
    createdAgents,
    probedAvailability,
    setProbedAvailability,
    railActivity,
    mergedAgentActivity,
    resolvedRunningCount,
    resolvedNeedsYouAgentsCount,
    resolvedUnreadAgentsCount,
  };
}
