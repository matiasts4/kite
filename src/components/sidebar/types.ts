import React from 'react';
import { getAppLocale, translate, type AppLocale } from '../../lib/i18n/core';
import { sidebarNavigationMessages } from '../../lib/i18n/messages/sidebarNavigation';
import type { ActiveSubagentSummary, Workspace, AgentProfile, ProviderSlashCommand } from '../../types';
import type { RosterChildCandidate } from '../views/chat/threadInteraction';
import type { ModRuntimeDataContext } from '../mods/DeclarativeModRenderer';
import type { ModWidgetAction } from '../../lib/mods/modTypes';

export interface SidebarChildSubagentItem extends RosterChildCandidate {
  latestActivity?: string | null;
  model?: string | null;
  stepCount?: number | null;
}

export type WorkMode = 'agent' | 'code' | 'chat';

export interface ChatThreadSummary {
  id: string;
  profileId?: string | null;
  title: string;
  titleOrigin?: string | null;
  workspaceId?: string | null;
  workingDirectory?: string | null;
  worktreePath?: string | null;
  createdAtUnixMs?: number;
  updatedAtUnixMs?: number;
  lastTurnAtUnixMs?: number | null;
  lastCompletedAtUnixMs?: number | null;
  isPinned?: boolean;
  pinned?: boolean;
  status?: 'idle' | 'running' | 'waiting' | 'error';
  isCompacting?: boolean;
  compactionTrigger?: 'auto' | 'idle' | 'manual' | null;
  unread?: boolean;
  hasContent?: boolean;
  provider?: 'claude' | 'codex' | 'cursor' | 'grok' | 'opencode' | 'antigravity' | 'gemini' | string;
  sessionState?: string;
  isWarm?: boolean;
  isSettled?: boolean;
  availableCommands?: ProviderSlashCommand[];
  parentThreadId?: string | null;
  parentToolCallId?: string | null;
  startedByAgent?: boolean;
  sideChat?: boolean;
  subagentRole?: string | null;
  workspaceMode?: 'inherit' | 'share' | 'branch' | string | null;
  swarmId?: string | null;
  swarmMemberName?: string | null;
  activeSubagents?: ActiveSubagentSummary[];
  subagentCount?: number;
  liveSubagentCount?: number;
  waitingSubagentCount?: number;
  pendingApproval?: {
    requestId?: string;
    toolName?: string;
    kind?: string;
    reason?: string | null;
    command?: string | null;
    filePath?: string | null;
    [key: string]: unknown;
  } | null;
  pendingUserInput?: {
    requestId?: string;
    questions?: Array<{
      id: string;
      header: string;
      options: string[];
      allowCustomAnswer?: boolean;
      allowAttachments?: boolean;
      multiSelect?: boolean;
    }>;
  } | null;
}

export interface WorkspaceSessionPaneInfo {
  id: string;
  kind?: 'terminal' | 'thread';
  label?: string;
  engine?: string;
  agentName?: string;
  status?: 'idle' | 'running' | 'working' | 'waiting' | 'needsInput' | 'done' | 'error' | 'failed';
  isFocused?: boolean;
}

export interface WorkspaceSessionTab {
  id: string;
  title: string;
  paneCount?: number;
  status?: 'idle' | 'running' | 'working' | 'waiting' | 'needsInput' | 'done' | 'error' | 'failed';
  isActive?: boolean;
  panes?: WorkspaceSessionPaneInfo[];
}

export interface SidebarProps {
  hidden?: boolean;
  /** Fired when the rail finishes mount/unmount (includes exit animation). */
  onRailPresenceChange?: (mounted: boolean) => void;
  platform?: 'windows' | 'macos' | 'linux';
  onToggleSidebar?: () => void;
  mode: WorkMode;
  activeThreadSurface?: 'thread' | 'agent';
  workspaces: Workspace[];
  agents: AgentProfile[];
  threads?: ChatThreadSummary[];
  selectedWorkspaceId: string | null;
  onSelectWorkspace: (id: string) => void;
  selectedAgentId: string | null;
  selectedAgentThreadId?: string | null;
  onSelectAgent: (id: string) => void;
  onSelectAgentThread?: (agentId: string, threadId: string) => void;
  selectedThreadId?: string | null;
  onSelectThread?: (id: string) => void;
  onNewAgent: () => void;
  onAddWorkspace: () => void;
  onNewChat: () => void;
  onNewChatInWorkspace?: (workspaceId: string) => void;
  onNewAgentChat?: (agentId: string) => void;
  onCopyWorkspacePath?: (id: string) => void;
  onTogglePinWorkspace?: (id: string, pinned: boolean) => void;
  onTogglePinAgent?: (id: string, pinned: boolean) => void;
  onTogglePinThread?: (id: string, pinned: boolean) => void;
  onOpenSettings: () => void;
  appearance: 'dark' | 'light';
  onToggleAppearance: () => void;
  accountName?: string;
  accountTier?: string;
  accountTierPaid?: boolean;
  creditsLabel?: string;
  onShowModeHome?: () => void;
  onConnectSsh?: () => void;
  onRenameWorkspace?: (id: string, newName: string) => void;
  onRemoveWorkspaceFromList?: (id: string) => void;
  onNewWorkspaceSession?: (workspaceId: string) => void;
  onSelectWorkspaceTab?: (workspaceId: string, tabId: string) => void;
  onCloseWorkspaceTab?: (workspaceId: string, tabId: string) => void;
  onRenameWorkspaceTab?: (workspaceId: string, tabId: string, newTitle: string) => void;
  workspaceSessions?: Record<string, WorkspaceSessionTab[]>;
  onDeleteAgent?: (agentId: string) => void;
  onOpenAgentSettings?: (agentId: string) => void;
  onInstallAgent?: (engine: string) => void;
  agentActivity?: Record<string, AgentRailActivity>;
  availability?: { hasProbed?: boolean } & Record<string, boolean>;
  onOpenArchivedChats?: () => void;
  archivedCount?: number;
  onRenameThread?: (id: string, newTitle: string) => void;
  onArchiveThread?: (id: string) => void;
  onDeleteThread?: (id: string) => void;
  onMoveWorkspace?: (workspaceId: string, toIndex: number) => void;
  onMoveAgent?: (agentId: string, toIndex: number) => void;
  onOpenCommandPalette?: () => void;
  marketplaceOpen?: boolean;
  onOpenMarketplace?: () => void;
  onOpenTemplates?: () => void;
  onOpenRooms?: () => void;
  onOpenAgentsHub?: (tab?: 'agents' | 'templates' | 'environment') => void;
  onOpenNeedsYou?: () => void;
  needsYouCount?: number;
  onOpenCampaigns?: () => void;
  campaignsOpen?: boolean;
  campaignsReadyCount?: number;
  activeAgentNav?: 'needsYou' | 'routines' | 'campaigns' | 'templates' | 'rooms' | 'hub' | null;
  groupRooms?: Array<{ id: string; name: string; memberAgentIds: string[] }>;
  selectedGroupId?: string | null;
  onSelectGroupRoom?: (id: string) => void;
  onNewGroupRoom?: () => void;
  onOpenDiffs?: () => void;
  onOpenFiles?: () => void;
  onOpenTasks?: () => void;
  activeCodeNav?: 'diffs' | 'files' | 'tasks' | null;
  activeWorkspaceChangedCount?: number;
  workspaceGitSummaries?: Record<string, { branch: string | null; changedCount: number }>;
  runningAgentsCount?: number;
  onRailActivitySummaryChange?: (summary: { runningCount: number; needsYouCount: number }) => void;
  modRuntimeData?: ModRuntimeDataContext;
  onModAction?: (action: ModWidgetAction) => void;
}

export interface AgentRailChildRun {
  id: string;
  title: string;
  status: string;
  threadId?: string | null;
  attention?: 'approval' | 'input' | 'running' | 'waiting' | 'pinned' | 'unread' | 'idle' | 'error' | string | null;
  unread?: boolean;
  pinned?: boolean;
  pendingApproval?: boolean;
  pendingUserInput?: boolean;
  routineId?: string | null;
  provider?: string | null;
  createdAtUnixMs?: number | null;
  updatedAtUnixMs?: number | null;
  latestActivity?: string | null;
}

export interface AgentRailActivity {
  runningCount?: number;
  unreadCount?: number;
  needsYou?: boolean;
  needsYouCount?: number;
  sensitiveApprovalCount?: number;
  sensitiveModules?: string[];
  usageLimited?: boolean;
  usageLimitReason?: string;
  activeItemCount?: number;
  pendingSuggestionsCount?: number;
  childRuns?: AgentRailChildRun[];
  totalConversationCount?: number;
  atUnixMs?: number;
  line?: string;
  runningSources?: string[];
}

export interface MenuItem {
  id: string;
  title: string;
  detail?: string;
  icon?: React.ReactNode;
  shortcut?: string;
  role?: 'destructive' | 'default';
  disabled?: boolean;
  action: () => void;
}

export interface MenuHeader {
  title: string;
  subtitle?: string;
}

export interface ContextMenuState {
  x: number;
  y: number;
  header?: MenuHeader;
  sections: MenuItem[][];
  targetId?: string;
}

export const engineDisplayNames: Record<string, string> = {
  claude: 'Claude Code',
  'claude-code': 'Claude Code',
  codex: 'Codex',
  antigravity: 'Antigravity',
  agy: 'Antigravity',
  grok: 'Grok Build',
  opencode: 'OpenCode',
  'open-code': 'OpenCode',
  cursor: 'Cursor Agent',
  gemini: 'Gemini CLI',
  copilot: 'GitHub Copilot',
  'github-copilot': 'GitHub Copilot',
  droid: 'Droid',
  'deep-seek': 'DeepSeek',
  deepseek: 'DeepSeek',
  kimi: 'Kimi Code',
  amp: 'Amp',
  aider: 'Aider',
  muse: 'Muse Code',
  qoder: 'Qoder',
  codestory: 'CodeStory',
  goose: 'Goose',
  pi: 'Pi',
  terminal: 'Terminal',
  kodu: 'Kodu',
};

function isNoisyActivityLine(line: string): boolean {
  const lower = line.toLowerCase().trim();
  if (
    lower.startsWith('reading') ||
    lower.startsWith('read ') ||
    lower.startsWith('view_file') ||
    lower.startsWith('inspecting') ||
    lower.startsWith('fetching') ||
    lower.startsWith('cat ') ||
    lower.startsWith('head ') ||
    lower.startsWith('tail ')
  ) {
    return true;
  }
  if (/[a-zA-Z]:[\\/]|^\.{1,2}[\\/]|^src[\\/]/.test(lower) && /\.(?:ts|tsx|js|jsx|json|rs|py|md|html|css|toml)\b/i.test(lower)) {
    return true;
  }
  return false;
}

const CONTRACT_HEADING_RE =
  /^#+\s*(?:Role\s*&\s*Charter|Role|Charter|Job|Sources|Never-List|Deliverable|First\s*Task|Autonomy|Brief|Summary|Operating\s*Contract|Execution\s*Standards|Standards|Context|Propósito|Rol|Misión)\s*:?\s*$/gim;

function stripContractHeadings(text: string): string {
  return text
    .replace(CONTRACT_HEADING_RE, '')
    .replace(/^\s*[#>*-]+\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function formatAgentPurpose(
  agent: AgentProfile,
  activity?: { line?: string },
  isInstalled: boolean = true,
  locale: AppLocale = getAppLocale()
): string {
  const engineName = engineDisplayNames[agent.engine] || agent.engine;
  if (!isInstalled) {
    return translate(sidebarNavigationMessages, 'engineNotInstalled', { engine: engineName }, locale);
  }
  const line = activity?.line?.trim() ?? '';
  if (line.length > 0 && !isNoisyActivityLine(line)) return line;
  const normalized = (agent.purpose || '').replace(/\r\n?/g, '\n').trim();
  const sections = normalized
    .split(/\n(?=#{1,6}\s+)/)
    .map(stripContractHeadings)
    .filter(Boolean);
  const cleaned = sections[0] ?? stripContractHeadings(normalized);
  if (cleaned.length === 0) {
    return translate(sidebarNavigationMessages, 'poweredByEngine', { engine: engineName }, locale);
  }
  return cleaned.length > 120 ? `${cleaned.slice(0, 120)}…` : cleaned;
}

export function formatRelativeTime(
  atUnixMs: number,
  now: number = Date.now(),
  locale: AppLocale = getAppLocale()
): string {
  const diffSec = Math.max(0, Math.floor((now - atUnixMs) / 1000));
  if (diffSec < 60) return translate(sidebarNavigationMessages, 'timeNow', undefined, locale);
  if (diffSec < 3600) {
    return translate(sidebarNavigationMessages, 'timeMinutes', { count: Math.floor(diffSec / 60) }, locale);
  }
  if (diffSec < 86400) {
    return translate(sidebarNavigationMessages, 'timeHours', { count: Math.floor(diffSec / 3600) }, locale);
  }
  return translate(sidebarNavigationMessages, 'timeDays', { count: Math.floor(diffSec / 86400) }, locale);
}

export function effectiveSidebarThreadStatus(
  thread: Pick<ChatThreadSummary, 'status' | 'isCompacting'>
): ChatThreadSummary['status'] {
  return thread.status === 'running' && thread.isCompacting ? 'idle' : thread.status;
}

export function formatThreadTrailing(
  thread: ChatThreadSummary,
  now: number = Date.now(),
  locale: AppLocale = getAppLocale()
): string {
  const status = effectiveSidebarThreadStatus(thread);
  if (status === 'running') {
    return translate(sidebarNavigationMessages, 'statusWorking', undefined, locale);
  }
  if (status === 'waiting') {
    return translate(sidebarNavigationMessages, 'statusNeedsYou', undefined, locale);
  }
  if (status === 'error') {
    return translate(sidebarNavigationMessages, 'statusFailed', undefined, locale);
  }
  if (thread.hasContent === false) {
    return translate(sidebarNavigationMessages, 'statusDraft', undefined, locale);
  }
  if (!thread.updatedAtUnixMs) return '';
  return formatRelativeTime(thread.updatedAtUnixMs, now, locale);
}
