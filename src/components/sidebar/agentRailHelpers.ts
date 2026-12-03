import React from 'react';
import { Eye, EyeOff } from 'lucide-react';
import {
  AGENT_AVAILABILITY_CHANGED_EVENT,
  triggerAgentToolJob,
} from '../../lib/agentUpdates';
import { invokeCommand } from '../../lib/ipc';
import type { AgentProfile } from '../../types';
import { getEngineInstallSupport } from '../views/agents/engineMetadata';
import {
  engineDisplayNames,
  type AgentRailActivity,
  type ContextMenuState,
  type MenuItem,
  type SidebarProps,
} from './types';
import {
  ArrowDownIcon,
  ArrowUpIcon,
  DownloadIcon,
  MessageSquareIcon,
  PinIcon,
  SlidersHorizontalIcon,
  TrashIcon,
} from './sidebarIcons';

export function mergeAgentProfiles(
  agents: AgentProfile[],
  createdAgents: AgentProfile[] = [],
): AgentProfile[] {
  if (createdAgents.length === 0) return agents;
  const ids = new Set(agents.map((a) => a.id));
  const extra = createdAgents.filter((a) => !ids.has(a.id));
  return extra.length > 0 ? [...agents, ...extra] : agents;
}

export function mergeAgentRailActivity(
  agentActivity: Record<string, AgentRailActivity> = {},
  railActivity: NonNullable<SidebarProps['agentActivity']> = {},
): NonNullable<SidebarProps['agentActivity']> {
  const merged: NonNullable<SidebarProps['agentActivity']> = { ...agentActivity };
  for (const [id, rail] of Object.entries(railActivity)) {
    const prev = merged[id];
    if (!prev) {
      merged[id] = rail;
      continue;
    }
    const runningCount = Math.max(prev.runningCount ?? 0, rail.runningCount ?? 0);
    const needsYouCount = Math.max(prev.needsYouCount ?? 0, rail.needsYouCount ?? 0);
    const needsYou = Boolean(prev.needsYou || rail.needsYou || needsYouCount > 0);
    const activeItemCount = Math.max(prev.activeItemCount ?? 0, rail.activeItemCount ?? 0);
    const atUnixMs =
      prev.atUnixMs != null && rail.atUnixMs != null
        ? Math.max(prev.atUnixMs, rail.atUnixMs)
        : (rail.atUnixMs ?? prev.atUnixMs);
    merged[id] = {
      runningCount,
      needsYou,
      needsYouCount: needsYouCount > 0 ? needsYouCount : undefined,
      usageLimited: Boolean(rail.usageLimited ?? prev.usageLimited),
      usageLimitReason: rail.usageLimitReason ?? prev.usageLimitReason,
      activeItemCount: activeItemCount > 0 ? activeItemCount : undefined,
      childRuns: rail.childRuns?.length ? rail.childRuns : prev.childRuns,
      atUnixMs,
      line: rail.line ?? prev.line,
      runningSources: rail.runningSources?.length ? rail.runningSources : prev.runningSources,
    };
  }
  return merged;
}

export function isAgentEngineInstalled(
  agent: AgentProfile,
  availability?: SidebarProps['availability'],
): boolean {
  const isProbed = availability?.hasProbed ?? true;
  if (!isProbed) return true;
  return availability ? (availability[agent.engine] ?? true) : true;
}

export async function startAgentEngineInstall(
  engine: string,
  _availability?: SidebarProps['availability'],
  onInstallAgent?: (engine: string) => void,
  _onUpdateAvailability?: (availability: SidebarProps['availability']) => void,
): Promise<void> {
  if (onInstallAgent) {
    onInstallAgent(engine);
    return;
  }
  if (getEngineInstallSupport(engine) !== 'auto') {
    console.info('[agentRailHelpers] Engine requires manual setup:', engine);
    return;
  }
  try {
    const job = await triggerAgentToolJob(engine, 'install');
    if (job?.status === 'failed') {
      console.warn('[agentRailHelpers] Agent CLI install failed:', job.error || engine);
    }
  } catch (err) {
    console.warn('[agentRailHelpers] start_agent_tool_job notice:', err);
  }
}

export function subscribeAgentAvailabilityUpdates(
  onUpdateAvailability?: (availability: SidebarProps['availability']) => void,
): () => void {
  if (typeof window === 'undefined' || !onUpdateAvailability) {
    return () => {};
  }
  const applyTeammates = (
    payload?: {
      hasProbed?: boolean;
      phase?: string;
      teammates?: Array<{ engine?: string; installed?: boolean }>;
    } | null,
  ) => {
    if (!payload?.teammates) return;
    const next: NonNullable<SidebarProps['availability']> = {
      hasProbed: payload.hasProbed ?? payload.phase === 'ready',
    };
    for (const item of payload.teammates) {
      if (item.engine) {
        next[item.engine] = item.installed === true;
      }
    }
    onUpdateAvailability(next);
  };

  const handler = (event: Event) => {
    const detail = (
      event as CustomEvent<
        | {
            hasProbed?: boolean;
            phase?: string;
            teammates?: Array<{ engine?: string; installed?: boolean }>;
          }
        | undefined
      >
    ).detail;
    if (detail?.teammates) {
      applyTeammates(detail);
      return;
    }
    void invokeCommand<{
      hasProbed?: boolean;
      phase?: string;
      teammates?: Array<{ engine?: string; installed?: boolean }>;
    }>('probe_agent_availability', { supportedSchemaVersion: 1, force: true })
      .then((res) => applyTeammates(res))
      .catch((err) => {
        console.warn('[agentRailHelpers] probe_agent_availability notice:', err);
      });
  };

  window.addEventListener(AGENT_AVAILABILITY_CHANGED_EVENT, handler);
  return () => {
    window.removeEventListener(AGENT_AVAILABILITY_CHANGED_EVENT, handler);
  };
}

export interface BuildAgentContextMenuOptions {
  agent: AgentProfile;
  isInstalled: boolean;
  isHidden?: boolean;
  x: number;
  y: number;
  onInstallEngine: (engine: string) => void;
  onNewAgentChat?: (agentId: string) => void;
  onOpenAgentSettings?: (agentId: string) => void;
  onTogglePinAgent?: (agentId: string, pinned: boolean) => void;
  onToggleHideAgent?: (agentId: string, hidden: boolean) => void;
  onMoveAgent?: (agentId: string, toIndex: number) => void;
  moveDirectionMeta?: {
    isPinnedGroup: boolean;
    indexInGroup: number;
    groupLength: number;
  };
  onDeleteAgent?: (agentId: string) => void;
}

export function buildAgentContextMenuState({
  agent,
  isInstalled,
  isHidden = false,
  x,
  y,
  onInstallEngine,
  onNewAgentChat,
  onOpenAgentSettings,
  onTogglePinAgent,
  onToggleHideAgent,
  onMoveAgent,
  moveDirectionMeta,
  onDeleteAgent,
}: BuildAgentContextMenuOptions): ContextMenuState {
  const engineLabel = engineDisplayNames[agent.engine] || agent.engine;
  const moveSection: MenuItem[] = [
    onTogglePinAgent
      ? {
          id: 'pin-agent',
          title: agent.pinned ? 'Unpin Agent' : 'Pin Agent',
          icon: React.createElement(PinIcon, { size: 12, filled: agent.pinned }),
          action: () => onTogglePinAgent(agent.id, !agent.pinned),
        }
      : null,
    onToggleHideAgent
      ? {
          id: 'hide-agent',
          title: isHidden ? 'Show in Sidebar' : 'Hide from Sidebar',
          icon: React.createElement(isHidden ? Eye : EyeOff, { size: 12 }),
          action: () => onToggleHideAgent(agent.id, !isHidden),
        }
      : null,
    onMoveAgent && moveDirectionMeta
      ? {
          id: 'move-agent-up',
          title: moveDirectionMeta.isPinnedGroup ? 'Move Left' : 'Move Up',
          icon: React.createElement(ArrowUpIcon, { size: 12 }),
          disabled: moveDirectionMeta.indexInGroup <= 0,
          action: () => onMoveAgent(agent.id, moveDirectionMeta.indexInGroup - 1),
        }
      : null,
    onMoveAgent && moveDirectionMeta
      ? {
          id: 'move-agent-down',
          title: moveDirectionMeta.isPinnedGroup ? 'Move Right' : 'Move Down',
          icon: React.createElement(ArrowDownIcon, { size: 12 }),
          disabled: moveDirectionMeta.indexInGroup >= moveDirectionMeta.groupLength - 1,
          action: () => onMoveAgent(agent.id, moveDirectionMeta.indexInGroup + 1),
        }
      : null,
  ].filter(Boolean) as MenuItem[];

  const sections: MenuItem[][] = [
    [
      !isInstalled
        ? getEngineInstallSupport(agent.engine) === 'auto'
          ? {
              id: 'install',
              title: `Install ${engineLabel}…`,
              icon: React.createElement(DownloadIcon, { size: 12 }),
              action: () => onInstallEngine(agent.engine),
            }
          : {
              id: 'install',
              title:
                getEngineInstallSupport(agent.engine) === 'unavailable'
                  ? `${engineLabel} (Unavailable)`
                  : `${engineLabel} (Manual setup)`,
              icon: React.createElement(DownloadIcon, { size: 12 }),
              disabled: true,
              action: () => {},
            }
        : null,
      isInstalled && onNewAgentChat
        ? {
            id: 'chat',
            title: 'New Chat',
            icon: React.createElement(MessageSquareIcon, { size: 13 }),
            action: () => onNewAgentChat(agent.id),
          }
        : null,
      onOpenAgentSettings
        ? {
            id: 'settings',
            title: 'Agent Settings…',
            icon: React.createElement(SlidersHorizontalIcon, { size: 13 }),
            action: () => onOpenAgentSettings(agent.id),
          }
        : null,
    ].filter(Boolean) as MenuItem[],
    moveSection,
    [
      onDeleteAgent
        ? {
            id: 'delete',
            title: 'Delete Agent…',
            role: 'destructive',
            icon: React.createElement(TrashIcon, { size: 13 }),
            action: () => onDeleteAgent(agent.id),
          }
        : null,
    ].filter(Boolean) as MenuItem[],
  ].filter((sec) => sec.length > 0);

  return {
    x,
    y,
    targetId: agent.id,
    header: {
      title: agent.name,
      subtitle: !isInstalled ? `${engineLabel} — not installed` : `Powered by ${engineLabel}`,
    },
    sections,
  };
}
