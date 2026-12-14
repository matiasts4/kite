import React, { useState, useEffect, useMemo } from 'react';
import type { AgentProfile } from '../../../types';
import {
  resolveAgentDefaultWorkspaceId,
  workspaceLabel,
  workspaceSelectRows,
  type WorkspaceLike,
} from '../agents/agentWorkspace';
import { invokeCommand } from '../../../lib/ipc';
import { getAppLocale, useMessages } from '../../../lib/i18n';
import { routinesPluginsNotificationsMessages } from '../../../lib/i18n/messages/routinesPluginsNotifications';
import { useRemoteNodes } from '../../../hooks/useRemoteNodes';
import type { RemoteNodeInfo } from '../../../lib/ipc/remote';
import { SelectMenu } from '../../ui/SelectMenu';
import type {
  RoutineItem,
  RoutineCadence,
  RoutineTriggerType,
  RoutinePermissionMode,
  RoutinePrecheckExpect,
  RoutineEventKind,
  RoutineOutputAction,
  RoutineMode,
  SafeBackgroundPreset,
  RoutineIsolationMode,
  RoutineCommitPolicy,
  RoutineSensitiveApprovalPolicy,
} from './types';
import {
  formatSkillChipLabel,
  getLocalizedCuratedSkillSuggestions,
  getLocalizedSafeBackgroundPresets,
  type SafeBackgroundPresetDefinition,
} from './safeBackgroundPresets';
import {
  Clock,
  X,
  Webhook,
  Zap,
  Play,
  AlertCircle,
  Loader2,
  Sparkles,
} from './routineIcons';


export interface RoutineBudgetPolicy {
  maxTokensPerDay?: number | null;
  maxWallTimeSecs?: number | null;
  maxRunsPerDay?: number | null;
  circuitBreakerThreshold: number;
}

export type RoutineItemWithRemote = RoutineItem & {
  nodeId?: string | null;
  budgetPolicy?: RoutineBudgetPolicy | null;
};

const DEFAULT_MAX_TOKENS_PER_DAY = 500000;
const DEFAULT_MAX_RUNS_PER_DAY = 24;
const DEFAULT_MAX_WALL_TIME_SECS = 1800;
const DEFAULT_CIRCUIT_BREAKER_THRESHOLD = 3;

function getNodeStatusColor(status: RemoteNodeInfo['status'] | string | undefined): string {
  if (status === 'connected') return 'var(--status-running)';
  if (status === 'error') return 'var(--status-failed)';
  if (status === 'connecting' || status === 'reconnecting') {
    return 'var(--warning-text, var(--accent))';
  }
  return 'var(--text-secondary)';
}

function getNodeStatusMessageKey(
  status: RemoteNodeInfo['status'] | string | undefined,
):
  | 'editorExecutionHostStatusConnected'
  | 'editorExecutionHostStatusConnecting'
  | 'editorExecutionHostStatusReconnecting'
  | 'editorExecutionHostStatusError'
  | 'editorExecutionHostStatusDisconnected' {
  switch (status) {
    case 'connected':
      return 'editorExecutionHostStatusConnected';
    case 'connecting':
      return 'editorExecutionHostStatusConnecting';
    case 'reconnecting':
      return 'editorExecutionHostStatusReconnecting';
    case 'error':
      return 'editorExecutionHostStatusError';
    default:
      return 'editorExecutionHostStatusDisconnected';
  }
}

export type RemoteNodeWithPolicy = RemoteNodeInfo & {
  allowAutomations?: boolean;
  hostProfile?: (NonNullable<RemoteNodeInfo['hostProfile']> & {
    automationsEnabled?: boolean;
  }) | null;
};

export function isNodeEligibleForAutomations(node: RemoteNodeInfo): boolean {
  const policyNode = node as RemoteNodeWithPolicy;
  return (
    policyNode.allowAutomations === true &&
    policyNode.hostProfile?.automationsEnabled !== false
  );
}

export interface RoutineEditorDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  onSave: (draft: {
    name: string;
    prompt: string;
    agentId: string;
    workspaceId?: string | null;
    nodeId?: string | null;
    budgetPolicy?: RoutineBudgetPolicy | null;
    cadence: RoutineCadence;
    triggerType: RoutineTriggerType;
    permissionMode: RoutinePermissionMode;
    maxRetries?: number;
    outputActions?: RoutineOutputAction[];
    notifyTeammateId?: string | null;
    precheckCommand?: string | null;
    precheckExpect?: RoutinePrecheckExpect;
    oneShot?: boolean;
    deadlineUnixMs?: number | null;
    routineMode?: RoutineMode;
    backgroundPreset?: SafeBackgroundPreset | null;
    isolationMode?: RoutineIsolationMode | null;
    linkedSkillRefs?: string[];
    commitPolicy?: RoutineCommitPolicy | null;
    sensitiveApprovalPolicy?: RoutineSensitiveApprovalPolicy | null;
  }) => Promise<boolean>;
  editingRoutine: RoutineItemWithRemote | null;
  agents: AgentProfile[];
  workspaceId?: string | null;
  workspaces?: WorkspaceLike[];
  initialPresetId?: Exclude<SafeBackgroundPreset, 'custom'> | null;
  busy: boolean;
  error?: string | null;
}

interface SkillOption {
  refKey: string;
  label: string;
  description?: string;
  scope?: string;
  eligible?: boolean;
}

function toDatetimeLocalValue(timestampMs?: number | null): string {
  if (!timestampMs || !Number.isFinite(timestampMs)) return '';
  const d = new Date(timestampMs);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fromDatetimeLocalValue(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = new Date(trimmed).getTime();
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function routinePermissionFromAgentMode(mode?: string | null): RoutinePermissionMode {
  const norm = (mode || '').trim().toLowerCase();
  if (norm === 'readonly' || norm === 'read-only' || norm === 'read_only' || norm === 'plan') {
    return 'readOnly';
  }
  if (norm === 'acceptedits' || norm === 'accept-edits' || norm === 'accept_edits' || norm === 'auto') {
    return 'auto';
  }
  return 'fullAccess';
}

export const CRON_PRESETS = [
  { id: 'cron-15m', label: 'Every 15m (UTC)', expr: '*/15 * * * *' },
  { id: 'cron-weekdays-9', label: 'Weekdays 09:00 UTC', expr: '0 9 * * 1-5' },
  { id: 'cron-daily-midnight', label: 'Daily 00:00 UTC', expr: '0 0 * * *' },
];

export const ROUTINE_EVENT_OPTIONS: Array<{ value: RoutineEventKind; label: string }> = [
  { value: 'on_git_commit', label: 'Git commit (on_git_commit)' },
  { value: 'on_branch_change', label: 'Branch change (on_branch_change)' },
  { value: 'on_task_state_change', label: 'Kite Task state change (on_task_state_change)' },
  { value: 'on_teammate_message', label: 'Teammate inbox message (on_teammate_message)' },
  { value: 'on_routine_complete', label: 'Chained routine completion (on_routine_complete)' },
  { value: 'on_session_open', label: 'Session open (on_session_open · 4h cooldown)' },
];

export const OUTPUT_ACTION_OPTIONS: Array<{ id: RoutineOutputAction; label: string }> = [
  { id: 'notify_desktop', label: 'Desktop notification' },
  { id: 'announce_via_argos', label: 'Announce via Argos' },
  { id: 'create_kite_task_on_findings', label: 'Create Kite Task on findings' },
  { id: 'notify_teammate', label: 'Notify teammate' },
];

export const CANONICAL_CADENCE_PRESETS = [
  { id: 'every-hour', label: 'Every hour', cadence: { kind: 'interval' as const, seconds: 3600 } },
  { id: 'daily-nine', label: 'Every day at 9:00', cadence: { kind: 'clock' as const, hour: 9, minute: 0, weekdays: null } },
  { id: 'weekdays-nine', label: 'Weekdays at 9:00', cadence: { kind: 'clock' as const, hour: 9, minute: 0, weekdays: [2, 3, 4, 5, 6] } },
  { id: 'every-fifteen', label: 'Every 15 minutes', cadence: { kind: 'interval' as const, seconds: 900 } },
  { id: 'every-six-hours', label: 'Every 6 hours', cadence: { kind: 'interval' as const, seconds: 21600 } },
  { id: 'daily-midnight', label: 'Every day at midnight', cadence: { kind: 'clock' as const, hour: 0, minute: 0, weekdays: null } },
];

export const RoutineEditorDrawer: React.FC<RoutineEditorDrawerProps> = ({
  isOpen,
  onClose,
  onSave,
  editingRoutine,
  agents,
  workspaceId = null,
  workspaces = [],
  initialPresetId = null,
  busy,
  error,
}) => {
  const { locale, t } = useMessages(routinesPluginsNotificationsMessages);
  const { nodes: remoteNodes } = useRemoteNodes();
  const eligibleRemoteNodes = useMemo(
    () => remoteNodes.filter(isNodeEligibleForAutomations),
    [remoteNodes],
  );
  const [name, setName] = useState('');
  const [prompt, setPrompt] = useState('');
  const [agentId, setAgentId] = useState('');
  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState('');
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const selectedNodeRecord = useMemo(
    () => (selectedNodeId ? remoteNodes.find((node) => node.id === selectedNodeId) ?? null : null),
    [remoteNodes, selectedNodeId],
  );
  const isSelectedNodeIneligible = Boolean(
    selectedNodeId && (!selectedNodeRecord || !isNodeEligibleForAutomations(selectedNodeRecord)),
  );
  const [guardrailsExpanded, setGuardrailsExpanded] = useState(false);
  const [maxTokensPerDay, setMaxTokensPerDay] = useState(DEFAULT_MAX_TOKENS_PER_DAY);
  const [maxRunsPerDay, setMaxRunsPerDay] = useState(DEFAULT_MAX_RUNS_PER_DAY);
  const [maxWallTimeSecs, setMaxWallTimeSecs] = useState(DEFAULT_MAX_WALL_TIME_SECS);
  const [circuitBreakerThreshold, setCircuitBreakerThreshold] = useState(
    DEFAULT_CIRCUIT_BREAKER_THRESHOLD,
  );
  const [triggerType, setTriggerType] = useState<RoutineTriggerType>('schedule');
  const [permissionMode, setPermissionMode] = useState<RoutinePermissionMode>('fullAccess');
  const [presetId, setPresetId] = useState('every-hour');
  const [customCadenceKind, setCustomCadenceKind] = useState<'preset' | 'custom-interval' | 'custom-clock' | 'custom-cron'>('preset');
  const [cronExpr, setCronExpr] = useState('0 9 * * 1-5');
  const [eventKind, setEventKind] = useState<RoutineEventKind>('on_git_commit');
  const [debounceSecs, setDebounceSecs] = useState(30);
  const [maxRetries, setMaxRetries] = useState(0);
  const [outputActions, setOutputActions] = useState<RoutineOutputAction[]>(['notify_desktop']);
  const [notifyTeammateId, setNotifyTeammateId] = useState('');
  const [routineMode, setRoutineMode] = useState<RoutineMode>('standard');
  const [backgroundPreset, setBackgroundPreset] = useState<SafeBackgroundPreset>('custom');
  const [isolationMode, setIsolationMode] = useState<RoutineIsolationMode>('worktree');
  const [linkedSkillRefs, setLinkedSkillRefs] = useState<string[]>([]);
  const [commitPolicy, setCommitPolicy] = useState<RoutineCommitPolicy>('local_only_guarded');
  const [sensitiveApprovalPolicy, setSensitiveApprovalPolicy] =
    useState<RoutineSensitiveApprovalPolicy>('inherit_strict');
  const [discoveredSkills, setDiscoveredSkills] = useState<SkillOption[]>([]);
  const [customSkillInput, setCustomSkillInput] = useState('');
  const [precheckCommand, setPrecheckCommand] = useState('');
  const [precheckExpect, setPrecheckExpect] = useState<RoutinePrecheckExpect>('zero');
  const [oneShot, setOneShot] = useState(false);
  const [deadlineLocal, setDeadlineLocal] = useState('');
  const [customIntervalMinutes, setCustomIntervalMinutes] = useState(60);
  const [customHour, setCustomHour] = useState(9);
  const [customMinute, setCustomMinute] = useState(0);
  const [customWeekdays, setCustomWeekdays] = useState<number[]>([2, 3, 4, 5, 6]);
  const [localError, setLocalError] = useState<string | null>(null);

  const applySafeBackgroundPreset = (preset: SafeBackgroundPresetDefinition) => {
    setName(preset.name);
    setPrompt(preset.prompt);
    setRoutineMode(preset.routineMode);
    setBackgroundPreset(preset.backgroundPreset);
    setPermissionMode(preset.permissionMode);
    setIsolationMode(preset.isolationMode);
    setCommitPolicy(preset.commitPolicy);
    setSensitiveApprovalPolicy(preset.sensitiveApprovalPolicy);
    setLinkedSkillRefs([...preset.linkedSkillRefs]);
    setPrecheckCommand(preset.precheckCommand);
    setPrecheckExpect(preset.precheckExpect);
    setOutputActions([...preset.outputActions]);
    setTriggerType(preset.triggerType);
    if (preset.cadence.kind === 'event') {
      setEventKind(preset.cadence.eventKind);
      setDebounceSecs(preset.cadence.debounceSecs ?? 30);
    } else if (preset.cadence.kind === 'clock') {
      setCustomCadenceKind('custom-clock');
      setCustomHour(preset.cadence.hour);
      setCustomMinute(preset.cadence.minute);
      setCustomWeekdays(preset.cadence.weekdays ?? [2, 3, 4, 5, 6]);
    }
  };

  // Initialize or reset form values
  useEffect(() => {
    if (editingRoutine) {
      setName(editingRoutine.name);
      setPrompt(editingRoutine.prompt || '');
      setAgentId(editingRoutine.agentId || agents[0]?.id || '');
      setSelectedWorkspaceId(editingRoutine.workspaceId || '');
      const editingNodeId = editingRoutine.nodeId?.trim() ? editingRoutine.nodeId.trim() : null;
      setSelectedNodeId(editingNodeId);
      const bp = editingRoutine.budgetPolicy;
      setMaxTokensPerDay(bp?.maxTokensPerDay ?? DEFAULT_MAX_TOKENS_PER_DAY);
      setMaxRunsPerDay(bp?.maxRunsPerDay ?? DEFAULT_MAX_RUNS_PER_DAY);
      setMaxWallTimeSecs(bp?.maxWallTimeSecs ?? DEFAULT_MAX_WALL_TIME_SECS);
      setCircuitBreakerThreshold(bp?.circuitBreakerThreshold ?? DEFAULT_CIRCUIT_BREAKER_THRESHOLD);
      setGuardrailsExpanded(Boolean(editingNodeId || bp));
      const isSessionOpenEdit =
        editingRoutine.triggerType === 'on_session_open' ||
        editingRoutine.cadence?.kind === 'on_session_open';
      const isCronEdit =
        editingRoutine.triggerType === 'cron' ||
        editingRoutine.cadence?.kind === 'cron';
      setTriggerType(
        isSessionOpenEdit
          ? 'event'
          : isCronEdit
          ? 'schedule'
          : editingRoutine.triggerType ||
            (editingRoutine.cadence?.kind === 'event' ? 'event' : 'schedule'),
      );
      const initialMode = (editingRoutine.routineMode || 'standard') as RoutineMode;
      setRoutineMode(initialMode);
      const initialBgPreset = (editingRoutine.backgroundPreset || 'custom') as SafeBackgroundPreset;
      setBackgroundPreset(initialBgPreset);
      setIsolationMode(
        initialBgPreset === 'commit_safety' || initialBgPreset === 'daily_commits'
          ? 'none'
          : (editingRoutine.isolationMode ?? (initialMode === 'safe_background' ? 'worktree' : 'none')),
      );
      setLinkedSkillRefs(Array.isArray(editingRoutine.linkedSkillRefs) ? editingRoutine.linkedSkillRefs : []);
      setCommitPolicy(
        initialBgPreset === 'commit_safety'
          ? 'none'
          : (editingRoutine.commitPolicy ?? (initialMode === 'safe_background' ? 'local_only_guarded' : 'none')),
      );
      setSensitiveApprovalPolicy(editingRoutine.sensitiveApprovalPolicy ?? 'inherit_strict');
      setCustomSkillInput('');
      const matchedAgent = agents.find((a) => a.id === editingRoutine.agentId) || agents[0];
      setPermissionMode(
        editingRoutine.permissionMode || routinePermissionFromAgentMode(matchedAgent?.defaultMode),
      );
      setPrecheckCommand(editingRoutine.precheckCommand || '');
      setPrecheckExpect(editingRoutine.precheckExpect === 'nonzero' ? 'nonzero' : 'zero');
      setOneShot(Boolean(editingRoutine.oneShot));
      setDeadlineLocal(toDatetimeLocalValue(editingRoutine.deadlineUnixMs));
      setMaxRetries(editingRoutine.maxRetries ?? 0);
      setOutputActions(editingRoutine.outputActions ?? ['notify_desktop']);
      setNotifyTeammateId(editingRoutine.notifyTeammateId ?? '');

      if (isSessionOpenEdit) {
        setEventKind('on_session_open');
      } else if (isCronEdit || editingRoutine.cadence?.kind === 'cron') {
        setCustomCadenceKind('custom-cron');
        setCronExpr(
          editingRoutine.cadence?.kind === 'cron'
            ? editingRoutine.cadence.expr || '0 9 * * 1-5'
            : '0 9 * * 1-5',
        );
      } else if (editingRoutine.cadence?.kind === 'event') {
        setEventKind(editingRoutine.cadence.eventKind || 'on_git_commit');
        setDebounceSecs(editingRoutine.cadence.debounceSecs ?? 30);
      }

      // Detect cadence matching
      const found = CANONICAL_CADENCE_PRESETS.find((p) => {
        if (p.cadence.kind !== editingRoutine.cadence?.kind) return false;
        if (p.cadence.kind === 'interval' && editingRoutine.cadence.kind === 'interval') {
          return p.cadence.seconds === editingRoutine.cadence.seconds;
        }
        if (p.cadence.kind === 'clock' && editingRoutine.cadence.kind === 'clock') {
          return (
            p.cadence.hour === editingRoutine.cadence.hour &&
            p.cadence.minute === editingRoutine.cadence.minute &&
            JSON.stringify(p.cadence.weekdays) === JSON.stringify(editingRoutine.cadence.weekdays)
          );
        }
        return false;
      });

      if (found) {
        setPresetId(found.id);
        setCustomCadenceKind('preset');
      } else if (editingRoutine.cadence?.kind === 'interval') {
        setCustomCadenceKind('custom-interval');
        setCustomIntervalMinutes(Math.max(15, Math.floor((editingRoutine.cadence.seconds || 3600) / 60)));
      } else if (editingRoutine.cadence?.kind === 'clock') {
        setCustomCadenceKind('custom-clock');
        setCustomHour(editingRoutine.cadence.hour ?? 9);
        setCustomMinute(editingRoutine.cadence.minute ?? 0);
        setCustomWeekdays(editingRoutine.cadence.weekdays || [2, 3, 4, 5, 6]);
      }
    } else {
      setName('');
      setPrompt('');
      const initialAgent = agents[0] || null;
      setAgentId(initialAgent?.id || '');
      setSelectedWorkspaceId(
        resolveAgentDefaultWorkspaceId(initialAgent, workspaces, workspaceId ?? null) ?? ''
      );
      setSelectedNodeId(null);
      setMaxTokensPerDay(DEFAULT_MAX_TOKENS_PER_DAY);
      setMaxRunsPerDay(DEFAULT_MAX_RUNS_PER_DAY);
      setMaxWallTimeSecs(DEFAULT_MAX_WALL_TIME_SECS);
      setCircuitBreakerThreshold(DEFAULT_CIRCUIT_BREAKER_THRESHOLD);
      setGuardrailsExpanded(false);
      setTriggerType('schedule');
      setPermissionMode(routinePermissionFromAgentMode(agents[0]?.defaultMode));
      setPresetId('every-hour');
      setCustomCadenceKind('preset');
      setCronExpr('0 9 * * 1-5');
      setEventKind('on_git_commit');
      setDebounceSecs(30);
      setMaxRetries(0);
      setOutputActions(['notify_desktop']);
      setNotifyTeammateId('');
      setRoutineMode('standard');
      setBackgroundPreset('custom');
      setIsolationMode('worktree');
      setLinkedSkillRefs([]);
      setCommitPolicy('local_only_guarded');
      setSensitiveApprovalPolicy('inherit_strict');
      setCustomSkillInput('');
      setPrecheckCommand('');
      setPrecheckExpect('zero');
      setOneShot(false);
      setDeadlineLocal('');
      setCustomIntervalMinutes(60);
      setCustomHour(9);
      setCustomMinute(0);
      setCustomWeekdays([2, 3, 4, 5, 6]);
      const preset = getLocalizedSafeBackgroundPresets(getAppLocale()).find(
        (item) => item.id === initialPresetId,
      );
      if (preset) {
        applySafeBackgroundPreset(preset);
      }
    }
    setLocalError(null);
  }, [editingRoutine, agents, isOpen, initialPresetId]);

  useEffect(() => {
    if (!isOpen || routineMode !== 'safe_background') return;
    let cancelled = false;
    invokeCommand<{
      skills?: Array<{
        id: string;
        refKey?: string;
        name?: string;
        description?: string;
        scope?: string;
        eligible?: boolean;
      }>;
    }>('list_discoverable_skills', {
      workspaceId: (selectedWorkspaceId || workspaceId) ?? undefined,
      agentId: agentId || undefined,
    })
      .then((res) => {
        if (cancelled) return;
        const rawSkills = Array.isArray(res?.skills) ? res.skills : [];
        setDiscoveredSkills(
          rawSkills
            .filter((s) => Boolean(s?.refKey || s?.id))
            .map((s) => {
              const refKey = s.refKey || `workspace:${s.id}`;
              return {
                refKey,
                label: s.name || formatSkillChipLabel(refKey),
                description: s.description,
                scope: s.scope,
                eligible: s.eligible,
              };
            }),
        );
      })
      .catch((err) => {
        console.warn('[RoutineEditorDrawer] Could not load discoverable skills:', err);
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, routineMode, selectedWorkspaceId, workspaceId, agentId]);

  // Handle escape key
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, busy, onClose]);

  const selectedAgent = useMemo(() => {
    return agents.find((a) => a.id === agentId) || agents[0];
  }, [agents, agentId]);

  const resolvedCadence = useMemo((): RoutineCadence => {
    if (triggerType === 'on_session_open') {
      return { kind: 'on_session_open' };
    }
    if (triggerType === 'manual') {
      return { kind: 'interval', seconds: 86400 * 365 }; // On-demand execution
    }
    if (triggerType === 'webhook') {
      return { kind: 'interval', seconds: 86400 * 30 };
    }
    if (triggerType === 'event') {
      if (eventKind === 'on_session_open') {
        return { kind: 'on_session_open' };
      }
      return {
        kind: 'event',
        eventKind,
        debounceSecs: Math.max(0, Math.min(86400, debounceSecs)),
      };
    }
    if (triggerType === 'cron' || customCadenceKind === 'custom-cron') {
      return { kind: 'cron', expr: cronExpr.trim() || '0 9 * * 1-5' };
    }
    if (customCadenceKind === 'custom-interval') {
      return { kind: 'interval', seconds: Math.max(900, customIntervalMinutes * 60) };
    }
    if (customCadenceKind === 'custom-clock') {
      return {
        kind: 'clock',
        hour: customHour,
        minute: customMinute,
        weekdays: customWeekdays.length === 7 || customWeekdays.length === 0 ? null : customWeekdays,
      };
    }
    const preset = CANONICAL_CADENCE_PRESETS.find((p) => p.id === presetId) || CANONICAL_CADENCE_PRESETS[0];
    return preset.cadence;
  }, [triggerType, customCadenceKind, presetId, customIntervalMinutes, customHour, customMinute, customWeekdays, cronExpr, eventKind, debounceSecs]);

  const localizedSafePresets = useMemo(
    () => getLocalizedSafeBackgroundPresets(locale),
    [locale],
  );

  const localizedCuratedSkills = useMemo(
    () => getLocalizedCuratedSkillSuggestions(locale),
    [locale],
  );

  const localizedCronPresets = useMemo(
    () => [
      { id: 'cron-15m', label: t('editorCronPreset15m'), expr: '*/15 * * * *' },
      { id: 'cron-weekdays-9', label: t('editorCronPresetWeekdays9'), expr: '0 9 * * 1-5' },
      { id: 'cron-daily-midnight', label: t('editorCronPresetDailyMidnight'), expr: '0 0 * * *' },
    ],
    [t],
  );

  const localizedEventOptions = useMemo<Array<{ value: RoutineEventKind; label: string }>>(
    () => [
      { value: 'on_git_commit', label: t('editorEventGitCommit') },
      { value: 'on_branch_change', label: t('editorEventBranchChange') },
      { value: 'on_task_state_change', label: t('editorEventTaskState') },
      { value: 'on_teammate_message', label: t('editorEventTeammateMsg') },
      { value: 'on_routine_complete', label: t('editorEventRoutineComplete') },
      { value: 'on_session_open', label: t('editorEventSessionOpen') },
    ],
    [t],
  );

  const localizedOutputActionOptions = useMemo<Array<{ id: RoutineOutputAction; label: string }>>(
    () => [
      { id: 'notify_desktop', label: t('editorOutputNotifyDesktop') },
      { id: 'announce_via_argos', label: t('editorOutputAnnounceArgos') },
      { id: 'create_kite_task_on_findings', label: t('editorOutputCreateKiteTask') },
      { id: 'notify_teammate', label: t('editorOutputNotifyTeammate') },
    ],
    [t],
  );

  const localizedCadencePresets = useMemo(
    () => [
      { id: 'every-hour', label: t('editorCadencePresetHourly'), cadence: { kind: 'interval' as const, seconds: 3600 } },
      { id: 'daily-nine', label: t('editorCadencePresetDaily9'), cadence: { kind: 'clock' as const, hour: 9, minute: 0, weekdays: null } },
      { id: 'weekdays-nine', label: t('editorCadencePresetWeekdays9'), cadence: { kind: 'clock' as const, hour: 9, minute: 0, weekdays: [2, 3, 4, 5, 6] } },
      { id: 'every-fifteen', label: t('editorCadencePreset15m'), cadence: { kind: 'interval' as const, seconds: 900 } },
      { id: 'every-six-hours', label: t('editorCadencePreset6h'), cadence: { kind: 'interval' as const, seconds: 21600 } },
      { id: 'daily-midnight', label: t('editorCadencePresetMidnight'), cadence: { kind: 'clock' as const, hour: 0, minute: 0, weekdays: null } },
    ],
    [t],
  );

  const availableSkillOptions = useMemo((): SkillOption[] => {
    const byKey = new Map<string, SkillOption>();
    for (const s of discoveredSkills) {
      byKey.set(s.refKey, s);
    }
    for (const s of localizedCuratedSkills) {
      if (!byKey.has(s.refKey)) {
        byKey.set(s.refKey, { refKey: s.refKey, label: s.label, description: s.description });
      }
    }
    for (const refKey of linkedSkillRefs) {
      if (!byKey.has(refKey)) {
        byKey.set(refKey, { refKey, label: formatSkillChipLabel(refKey) });
      }
    }
    return Array.from(byKey.values());
  }, [discoveredSkills, linkedSkillRefs, localizedCuratedSkills]);

  const toggleLinkedSkill = (refKey: string) => {
    setLinkedSkillRefs((prev) =>
      prev.includes(refKey) ? prev.filter((item) => item !== refKey) : [...prev, refKey],
    );
  };

  const handleAddCustomSkill = () => {
    const trimmed = customSkillInput.trim();
    if (!trimmed) return;
    const normalized = trimmed.includes(':') ? trimmed : `workspace:${trimmed}`;
    setLinkedSkillRefs((prev) => (prev.includes(normalized) ? prev : [...prev, normalized]));
    setCustomSkillInput('');
  };

  const isFormValid =
    name.trim().length > 0 &&
    name.trim().length <= 160 &&
    prompt.trim().length > 0 &&
    prompt.trim().length <= 64000 &&
    Boolean(agentId || selectedAgent?.id) &&
    !busy;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isFormValid) return;

    setLocalError(null);
    const isSafeBg = routineMode === 'safe_background';
    const isCommitSafety = isSafeBg && backgroundPreset === 'commit_safety';
    const isDailyCommits = isSafeBg && backgroundPreset === 'daily_commits';
    const normalizedNodeId = selectedNodeId && selectedNodeId.trim() ? selectedNodeId.trim() : null;
    const includeBudgetPolicy =
      normalizedNodeId !== null ||
      guardrailsExpanded ||
      Boolean(editingRoutine?.budgetPolicy);
    const resolvedBudgetPolicy: RoutineBudgetPolicy | null = includeBudgetPolicy
      ? {
          maxTokensPerDay: Math.max(
            1000,
            Math.round(
              Number.isFinite(maxTokensPerDay) && maxTokensPerDay > 0
                ? maxTokensPerDay
                : DEFAULT_MAX_TOKENS_PER_DAY,
            ),
          ),
          maxRunsPerDay: Math.max(
            1,
            Math.round(
              Number.isFinite(maxRunsPerDay) && maxRunsPerDay > 0
                ? maxRunsPerDay
                : DEFAULT_MAX_RUNS_PER_DAY,
            ),
          ),
          maxWallTimeSecs: Math.max(
            30,
            Math.round(
              Number.isFinite(maxWallTimeSecs) && maxWallTimeSecs > 0
                ? maxWallTimeSecs
                : DEFAULT_MAX_WALL_TIME_SECS,
            ),
          ),
          circuitBreakerThreshold: Math.max(
            1,
            Math.round(
              Number.isFinite(circuitBreakerThreshold) && circuitBreakerThreshold > 0
                ? circuitBreakerThreshold
                : DEFAULT_CIRCUIT_BREAKER_THRESHOLD,
            ),
          ),
        }
      : null;
    try {
      const ok = await onSave({
        name: name.trim(),
        prompt: prompt.trim(),
        agentId: agentId || selectedAgent?.id,
        workspaceId: selectedWorkspaceId.trim() ? selectedWorkspaceId.trim() : null,
        nodeId: normalizedNodeId,
        budgetPolicy: resolvedBudgetPolicy,
        cadence: resolvedCadence,
        triggerType,
        permissionMode,
        maxRetries,
        outputActions,
        notifyTeammateId: outputActions.includes('notify_teammate') && notifyTeammateId.trim()
          ? notifyTeammateId.trim()
          : null,
        precheckCommand: precheckCommand.trim() ? precheckCommand.trim() : null,
        precheckExpect,
        oneShot,
        deadlineUnixMs: fromDatetimeLocalValue(deadlineLocal),
        routineMode,
        ...(isSafeBg
          ? {
              backgroundPreset,
              isolationMode: isCommitSafety || isDailyCommits ? 'none' : isolationMode,
              linkedSkillRefs,
              commitPolicy: isCommitSafety ? 'none' : commitPolicy,
              sensitiveApprovalPolicy,
            }
          : {}),
      });
      if (ok) {
        onClose();
      }
    } catch (err: unknown) {
      let msg = t('editorSaveFallbackError');
      if (err instanceof Error) {
        msg = err.message;
      } else if (typeof err === 'object' && err !== null && 'message' in err) {
        const raw = (err as { message?: unknown }).message;
        if (typeof raw === 'string' && raw.trim()) msg = raw;
      } else if (typeof err === 'string' && err.trim()) {
        msg = err;
      }
      setLocalError(msg);
    }
  };

  const handleSelectRoutineMode = (nextMode: RoutineMode) => {
    setRoutineMode(nextMode);
    if (nextMode === 'watch_pr') {
      if (!name.trim()) {
        setName(t('editorWatchPrDefaultName'));
      }
      if (!precheckCommand.trim()) {
        setPrecheckCommand('gh pr view --json state,mergeable,reviewDecision');
      }
      if (!prompt.trim()) {
        setPrompt(
          'Inspect open pull request checks, review status, and mergeability, and report actionable updates.',
        );
      }
    } else if (nextMode === 'safe_background') {
      if (!backgroundPreset) {
        setBackgroundPreset('custom');
      }
      if (backgroundPreset === 'commit_safety') {
        setIsolationMode('none');
        setCommitPolicy('none');
      } else if (isolationMode !== 'worktree' && isolationMode !== 'none') {
        setIsolationMode('worktree');
      }
    }
  };

  const toggleOutputAction = (act: RoutineOutputAction) => {
    setOutputActions((prev) =>
      prev.includes(act) ? prev.filter((item) => item !== act) : [...prev, act]
    );
  };

  const toggleWeekday = (day: number) => {
    setCustomWeekdays((prev) => {
      if (prev.includes(day)) {
        if (prev.length === 1) return prev; // Keep at least one
        return prev.filter((d) => d !== day);
      } else {
        return [...prev, day].sort((a, b) => a - b);
      }
    });
  };

  if (!isOpen) return null;

  return (
    <div
      className="notif-modal-backdrop"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9999,
        backgroundColor: 'var(--glass-modal-scrim, rgba(0, 0, 0, 0.72))',
        backdropFilter: 'blur(3px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '16px',
        boxSizing: 'border-box',
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div
        className="notif-modal-dialog"
        style={{
          width: 'var(--modal-width-wide, min(960px, calc(100vw - 48px)))',
          maxWidth: 'var(--modal-max-width, min(1140px, calc(100vw - 48px)))',
          maxHeight: 'var(--modal-max-height, min(800px, calc(100vh - 56px), 88vh))',
          background: 'var(--glass-modal-bg, var(--menu-plate))',
          WebkitBackdropFilter: 'var(--glass-overlay-blur)',
          backdropFilter: 'var(--glass-overlay-blur)',
          borderRadius: 'var(--dialog-radius)',
          border: '1px solid var(--glass-border, var(--block-stroke))',
          boxShadow: 'var(--glass-shadow)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          style={{
            padding: '16px 20px',
            borderBottom: '1px solid var(--separator)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span
              style={{
                width: '28px',
                height: '28px',
                borderRadius: 'var(--radius-chip)',
                backgroundColor: 'var(--accent-tint)',
                color: 'var(--accent)',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Clock size={16} />
            </span>
            <div>
              <h2 style={{ margin: 0, fontSize: '15px', fontWeight: 600, color: 'var(--text-primary)' }}>
                {editingRoutine ? t('editorTitleEdit') : t('editorTitleCreate')}
              </h2>
              <p style={{ margin: '2px 0 0', fontSize: '12px', color: 'var(--text-secondary)' }}>
                {t('editorSubtitle')}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            style={{
              background: 'none',
              border: 0,
              padding: '6px',
              color: 'var(--text-secondary)',
              cursor: 'pointer',
              borderRadius: 'var(--control-radius)',
              display: 'inline-flex',
            }}
            aria-label={t('commonClose')}
          >
            <X size={15} />
          </button>
        </div>

        {/* Scrollable Form Body */}
        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
          <div
            style={{
              padding: '20px',
              overflowY: 'auto',
              flex: 1,
              display: 'flex',
              flexDirection: 'column',
              gap: '18px',
            }}
          >
            {/* Feedback alert */}
            {(error || localError) && (
              <div className="routine-feedback routine-feedback--error" role="alert">
                <AlertCircle size={14} />
                <span>{error || localError}</span>
              </div>
            )}

            {/* Safe Background Presets quick-start strip (new routines only) */}
            {!editingRoutine && (
              <div className="routine-form__field" data-testid="safe-background-presets">
                <span className="routine-form__label" style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                  <Sparkles size={13} />
                  <span>{t('editorSafePresetsLabel')}</span>
                </span>
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
                    gap: '8px',
                  }}
                >
                  {localizedSafePresets.map((preset) => {
                    const active = routineMode === 'safe_background' && backgroundPreset === preset.id;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        disabled={busy}
                        aria-pressed={active}
                        onClick={() => applySafeBackgroundPreset(preset)}
                        className="ui-card"
                        style={{
                          padding: 'var(--space-2, 8px)',
                          borderRadius: 'var(--control-radius)',
                          borderColor: active ? 'var(--accent)' : 'var(--glass-card-border)',
                          backgroundColor: active ? 'var(--accent-tint)' : 'var(--glass-elevated-bg)',
                          color: 'var(--text-primary)',
                          textAlign: 'left',
                          cursor: 'pointer',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '4px',
                        }}
                      >
                        <strong style={{ fontSize: 'var(--text-caption)', fontWeight: 600 }}>
                          {preset.name}
                        </strong>
                        <span
                          style={{
                            fontSize: 'var(--text-badge)',
                            color: 'var(--text-secondary)',
                            lineHeight: 1.35,
                          }}
                        >
                          {preset.description}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Routine Name */}
            <div className="routine-form__field">
              <label htmlFor="routine-modal-name" className="routine-form__label">
                {t('editorNameLabel')} <span style={{ color: 'var(--status-failed)' }}>*</span>
              </label>
              <input
                id="routine-modal-name"
                type="text"
                required
                maxLength={160}
                disabled={busy}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t('editorNamePlaceholder')}
                style={{
                  width: '100%',
                  height: 'var(--vl-control-md)',
                  padding: '0 12px',
                  backgroundColor: 'var(--glass-elevated-bg, var(--block-fill))',
                  border: '1px solid var(--glass-border, var(--block-stroke))',
                  borderRadius: 'var(--control-radius)',
                  color: 'var(--text-primary)',
                  fontSize: '13px',
                  boxSizing: 'border-box',
                  outline: 'none',
                }}
              />
            </div>

            {/* Assigned Agent & Engine Selector */}
            <div className="routine-form__field">
              <span className="routine-form__label">
                {t('editorAgentLabel')}
              </span>
              <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                <div className="routine-form__select" style={{ flex: 1 }}>
                  <SelectMenu
                    label={t('editorAgentLabel')}
                    variant="field"
                    value={agentId}
                    triggerLabel={
                      selectedAgent
                        ? `${selectedAgent.name} (${selectedAgent.engine || 'antigravity'})`
                        : t('editorAgentDefault')
                    }
                    triggerEngine={selectedAgent?.engine}
                    disabled={busy || (Boolean(editingRoutine) && Boolean(editingRoutine?.agentId))}
                    onSelect={(id) => {
                      setAgentId(id);
                      if (!editingRoutine) {
                        const nextAgent = agents.find((a) => a.id === id) || null;
                        setSelectedWorkspaceId(
                          resolveAgentDefaultWorkspaceId(nextAgent, workspaces, workspaceId ?? null) ?? ''
                        );
                      }
                    }}
                    rows={
                      agents.length > 0
                        ? agents.map((ag) => ({
                            id: ag.id,
                            title: `${ag.name} (${ag.engine || 'antigravity'})`,
                            engine: ag.engine,
                          }))
                        : [{ id: '', title: t('editorAgentDefault') }]
                    }
                  />
                </div>

                {selectedAgent?.engine && (
                  <span
                    style={{
                      padding: '4px 8px',
                      backgroundColor: 'var(--accent-tint)',
                      color: 'var(--accent)',
                      borderRadius: 'var(--radius-chip)',
                      fontSize: '11px',
                      fontWeight: 600,
                      textTransform: 'uppercase',
                      letterSpacing: '0.05em',
                      flexShrink: 0,
                    }}
                  >
                    {selectedAgent.engine}
                  </span>
                )}
              </div>
            </div>

            {/* Bound Project / Workspace Selector */}
            <div className="routine-form__field">
              <span className="routine-form__label">{t('editorWorkspaceLabel')}</span>
              <div className="routine-form__select">
                <SelectMenu
                  label={t('editorWorkspaceLabel')}
                  variant="field"
                  value={selectedWorkspaceId || '__inherit__'}
                  triggerLabel={
                    selectedWorkspaceId
                      ? workspaceLabel(workspaces.find((w) => w.id === selectedWorkspaceId)) ||
                        selectedWorkspaceId
                      : t('editorWorkspaceInherit')
                  }
                  disabled={busy}
                  rows={[
                    { id: '__inherit__', title: t('editorWorkspaceInherit') },
                    ...workspaceSelectRows(workspaces),
                    ...(selectedWorkspaceId &&
                    !workspaces.some((w) => w.id === selectedWorkspaceId)
                      ? [{ id: selectedWorkspaceId, title: selectedWorkspaceId }]
                      : []),
                  ]}
                  onSelect={(id) => setSelectedWorkspaceId(id === '__inherit__' ? '' : id)}
                />
              </div>
            </div>

            {/* Execution Host Selector */}
            <div className="routine-form__field" data-testid="routine-execution-host-picker">
              <span className="routine-form__label">{t('editorExecutionHostLabel')}</span>
              {eligibleRemoteNodes.length === 0 && selectedNodeId === null ? (
                <>
                  <div
                    data-testid="routine-execution-host-local-only"
                    style={{
                      minHeight: 'var(--control-row)',
                      padding: '4px 10px',
                      borderRadius: 'var(--control-radius)',
                      border: '1px solid var(--glass-border, var(--block-stroke))',
                      backgroundColor: 'var(--glass-elevated-bg, var(--block-fill))',
                      color: 'var(--text-primary)',
                      fontSize: '12px',
                      fontWeight: 500,
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '6px',
                      width: 'fit-content',
                    }}
                  >
                    <span
                      aria-hidden="true"
                      style={{
                        width: '7px',
                        height: '7px',
                        borderRadius: 'var(--pill-radius)',
                        backgroundColor: 'var(--status-running)',
                        flexShrink: 0,
                      }}
                    />
                    <span>{t('editorExecutionHostLocal')}</span>
                  </div>
                  <span style={{ fontSize: '11px', color: 'var(--text-secondary)', marginTop: '4px', display: 'block' }}>
                    {remoteNodes.length > 0
                      ? t('editorExecutionHostOnDemandHint')
                      : t('editorExecutionHostLocalDesc')}
                  </span>
                </>
              ) : (
                <>
                  <div
                    role="group"
                    aria-label={t('editorExecutionHostLabel')}
                    style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}
                  >
                    <button
                      type="button"
                      disabled={busy}
                      aria-pressed={selectedNodeId === null}
                      onClick={() => setSelectedNodeId(null)}
                      style={{
                        minHeight: 'var(--control-row)',
                        padding: '4px 10px',
                        borderRadius: 'var(--control-radius)',
                        border:
                          selectedNodeId === null
                            ? '1px solid var(--accent)'
                            : '1px solid var(--glass-border, var(--block-stroke))',
                        backgroundColor:
                          selectedNodeId === null
                            ? 'var(--accent-tint)'
                            : 'var(--glass-elevated-bg, var(--block-fill))',
                        color: selectedNodeId === null ? 'var(--text-primary)' : 'var(--text-secondary)',
                        fontSize: '12px',
                        fontWeight: selectedNodeId === null ? 600 : 400,
                        cursor: 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '6px',
                      }}
                    >
                      <span
                        aria-hidden="true"
                        style={{
                          width: '7px',
                          height: '7px',
                          borderRadius: 'var(--pill-radius)',
                          backgroundColor: 'var(--status-running)',
                          flexShrink: 0,
                        }}
                      />
                      <span>{t('editorExecutionHostLocal')}</span>
                    </button>

                    {eligibleRemoteNodes.map((node) => {
                      const active = selectedNodeId === node.id;
                      const statusLabel = t(getNodeStatusMessageKey(node.status));
                      return (
                        <button
                          key={node.id}
                          type="button"
                          disabled={busy}
                          aria-pressed={active}
                          title={`${node.name} (${statusLabel})`}
                          onClick={() => {
                            setSelectedNodeId(node.id);
                            setGuardrailsExpanded(true);
                          }}
                          style={{
                            minHeight: 'var(--control-row)',
                            padding: '4px 10px',
                            borderRadius: 'var(--control-radius)',
                            border: active
                              ? '1px solid var(--accent)'
                              : '1px solid var(--glass-border, var(--block-stroke))',
                            backgroundColor: active
                              ? 'var(--accent-tint)'
                              : 'var(--glass-elevated-bg, var(--block-fill))',
                            color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
                            fontSize: '12px',
                            fontWeight: active ? 600 : 400,
                            cursor: 'pointer',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '6px',
                          }}
                        >
                          <span
                            aria-hidden="true"
                            style={{
                              width: '7px',
                              height: '7px',
                              borderRadius: 'var(--pill-radius)',
                              backgroundColor: getNodeStatusColor(node.status),
                              flexShrink: 0,
                            }}
                          />
                          <span>{node.name}</span>
                          {node.hostProfile?.os && (
                            <span
                              style={{
                                padding: '1px 6px',
                                borderRadius: 'var(--vl-radius-sm, 6px)',
                                backgroundColor: 'var(--glass-field-bg, var(--block-fill))',
                                border: '1px solid var(--glass-inner-border, var(--block-stroke))',
                                fontSize: '10px',
                                fontWeight: 500,
                                color: 'var(--text-secondary)',
                                textTransform: 'lowercase',
                              }}
                            >
                              {node.hostProfile.os}
                            </span>
                          )}
                        </button>
                      );
                    })}

                    {isSelectedNodeIneligible && selectedNodeId && (
                      <button
                        type="button"
                        disabled
                        aria-pressed={true}
                        data-testid="routine-execution-host-ineligible-pill"
                        style={{
                          minHeight: 'var(--control-row)',
                          padding: '4px 10px',
                          borderRadius: 'var(--control-radius)',
                          border: '1px solid var(--warning-text, var(--status-failed))',
                          backgroundColor: 'var(--warning-tint, var(--glass-field-bg))',
                          color: 'var(--warning-text, var(--text-secondary))',
                          fontSize: '12px',
                          fontWeight: 600,
                          cursor: 'not-allowed',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '6px',
                          opacity: 0.9,
                        }}
                      >
                        <span
                          aria-hidden="true"
                          style={{
                            width: '7px',
                            height: '7px',
                            borderRadius: 'var(--pill-radius)',
                            backgroundColor: 'var(--warning-text, var(--text-secondary))',
                            flexShrink: 0,
                          }}
                        />
                        <span>{selectedNodeRecord?.name || selectedNodeId}</span>
                      </button>
                    )}
                  </div>

                  {isSelectedNodeIneligible ? (
                    <div
                      role="alert"
                      data-testid="routine-execution-host-ineligible-banner"
                      style={{
                        marginTop: '6px',
                        padding: '8px 10px',
                        borderRadius: 'var(--control-radius)',
                        border: '1px solid color-mix(in srgb, var(--warning-text) 40%, transparent)',
                        backgroundColor: 'var(--warning-tint, color-mix(in srgb, var(--warning-text) 10%, transparent))',
                        color: 'var(--warning-text)',
                        fontSize: '11.5px',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '8px',
                        flexWrap: 'wrap',
                      }}
                    >
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                        <AlertCircle size={14} style={{ flexShrink: 0 }} />
                        <span>{t('editorExecutionHostIneligibleBanner')}</span>
                      </span>
                      <button
                        type="button"
                        disabled={busy}
                        className="secondary-button"
                        onClick={() => setSelectedNodeId(null)}
                        style={{
                          height: 'var(--vl-control-sm, 26px)',
                          padding: '0 10px',
                          borderRadius: 'var(--control-radius)',
                          fontSize: '11.5px',
                          fontWeight: 600,
                          cursor: 'pointer',
                        }}
                      >
                        {t('editorExecutionHostSwitchToLocalBtn')}
                      </button>
                    </div>
                  ) : (
                    <span style={{ fontSize: '11px', color: 'var(--text-secondary)', marginTop: '4px', display: 'block' }}>
                      {selectedNodeId !== null
                        ? t('editorExecutionHostRemoteHint')
                        : t('editorExecutionHostLocalDesc')}
                    </span>
                  )}
                </>
              )}
            </div>

            {/* Unattended Guardrails (Budget & Circuit Breaker) */}
            <div className="routine-form__field" data-testid="routine-unattended-guardrails">
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '8px',
                }}
              >
                <span className="routine-form__label" style={{ margin: 0 }}>
                  {t('editorGuardrailsTitle')}
                </span>
                <button
                  type="button"
                  disabled={busy}
                  aria-expanded={guardrailsExpanded}
                  onClick={() => setGuardrailsExpanded((prev) => !prev)}
                  className="routine-triage-btn"
                >
                  {guardrailsExpanded ? t('editorGuardrailsHide') : t('editorGuardrailsShow')}
                </button>
              </div>
              {guardrailsExpanded && (
                <div
                  style={{
                    marginTop: '6px',
                    padding: '12px',
                    borderRadius: 'var(--card-radius)',
                    border: '1px solid var(--glass-border, var(--block-stroke))',
                    backgroundColor: 'var(--glass-elevated-bg)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '10px',
                  }}
                >
                  <span style={{ fontSize: '11px', color: 'var(--text-secondary)' }}>
                    {t('editorGuardrailsDesc')}
                  </span>
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
                      gap: '10px',
                    }}
                  >
                    <div className="routine-form__field">
                      <label htmlFor="routine-guardrail-max-tokens" className="routine-form__label">
                        {t('editorGuardrailMaxTokensLabel')}
                      </label>
                      <input
                        id="routine-guardrail-max-tokens"
                        type="number"
                        min={1000}
                        step={1}
                        disabled={busy}
                        value={maxTokensPerDay}
                        onChange={(e) => setMaxTokensPerDay(Number(e.currentTarget.value))}
                        className="ui-field"
                        style={{
                          height: 'var(--vl-control-md)',
                          borderRadius: 'var(--control-radius)',
                        }}
                      />
                    </div>
                    <div className="routine-form__field">
                      <label htmlFor="routine-guardrail-max-runs" className="routine-form__label">
                        {t('editorGuardrailMaxRunsLabel')}
                      </label>
                      <input
                        id="routine-guardrail-max-runs"
                        type="number"
                        min={1}
                        max={1440}
                        disabled={busy}
                        value={maxRunsPerDay}
                        onChange={(e) => setMaxRunsPerDay(Number(e.currentTarget.value))}
                        className="ui-field"
                        style={{
                          height: 'var(--vl-control-md)',
                          borderRadius: 'var(--control-radius)',
                        }}
                      />
                    </div>
                    <div className="routine-form__field">
                      <label htmlFor="routine-guardrail-max-wall-time" className="routine-form__label">
                        {t('editorGuardrailMaxWallTimeLabel')}
                      </label>
                      <input
                        id="routine-guardrail-max-wall-time"
                        type="number"
                        min={30}
                        step={1}
                        disabled={busy}
                        value={maxWallTimeSecs}
                        onChange={(e) => setMaxWallTimeSecs(Number(e.currentTarget.value))}
                        className="ui-field"
                        style={{
                          height: 'var(--vl-control-md)',
                          borderRadius: 'var(--control-radius)',
                        }}
                      />
                    </div>
                    <div className="routine-form__field">
                      <label htmlFor="routine-guardrail-circuit-breaker" className="routine-form__label">
                        {t('editorGuardrailCircuitBreakerLabel')}
                      </label>
                      <input
                        id="routine-guardrail-circuit-breaker"
                        type="number"
                        min={1}
                        max={20}
                        disabled={busy}
                        value={circuitBreakerThreshold}
                        onChange={(e) => setCircuitBreakerThreshold(Number(e.currentTarget.value))}
                        className="ui-field"
                        style={{
                          height: 'var(--vl-control-md)',
                          borderRadius: 'var(--control-radius)',
                        }}
                      />
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Task Prompt / Description */}
            <div className="routine-form__field">
              <label htmlFor="routine-modal-prompt" className="routine-form__label">
                {t('editorPromptLabel')}{' '}
                <span style={{ color: 'var(--status-failed)' }}>*</span>
              </label>
              <textarea
                id="routine-modal-prompt"
                rows={4}
                required
                maxLength={64000}
                disabled={busy}
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder={t('editorPromptPlaceholder')}
                style={{
                  width: '100%',
                  minHeight: '96px',
                  padding: '10px 12px',
                  backgroundColor: 'var(--glass-elevated-bg, var(--block-fill))',
                  border: '1px solid var(--glass-border, var(--block-stroke))',
                  borderRadius: 'var(--control-radius)',
                  color: 'var(--text-primary)',
                  fontSize: '13px',
                  lineHeight: '1.5',
                  boxSizing: 'border-box',
                  resize: 'vertical',
                  outline: 'none',
                }}
              />
              <span style={{ fontSize: '11px', color: 'var(--text-secondary)', marginTop: '4px', display: 'block' }}>
                {t('editorPromptHint')}
              </span>
            </div>

            {/* Routine Mode */}
            <div className="routine-form__field">
              <span className="routine-form__label">{t('editorModeLabel')}</span>
              <div className="routine-toolbar__group">
                {(
                  [
                    { id: 'standard', label: t('editorModeStandard') },
                    { id: 'look_around', label: t('editorModeLookAround') },
                    { id: 'watch_pr', label: t('editorModeWatchPr') },
                    { id: 'safe_background', label: t('editorModeSafeBg') },
                  ] as const
                ).map((modeOpt) => {
                  const active = routineMode === modeOpt.id;
                  return (
                    <button
                      key={modeOpt.id}
                      type="button"
                      disabled={busy}
                      aria-pressed={active}
                      onClick={() => handleSelectRoutineMode(modeOpt.id)}
                      className={`routine-toolbar__chip${active ? ' routine-toolbar__chip--active' : ''}`}
                    >
                      {modeOpt.label}
                    </button>
                  );
                })}
              </div>
              {routineMode === 'look_around' && (
                <p className="routine-form__note" style={{ marginTop: '8px' }}>
                  {t('editorLookAroundHint')}
                </p>
              )}
              {routineMode === 'safe_background' && (
                <div
                  className="ui-card"
                  data-testid="safe-background-config"
                  style={{
                    marginTop: '8px',
                    padding: 'var(--space-3, 12px)',
                    borderRadius: 'var(--card-radius)',
                    borderColor: 'var(--glass-card-border)',
                    backgroundColor: 'var(--glass-elevated-bg)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '12px',
                  }}
                >
                  {/* Isolation Mode */}
                  <div className="routine-form__field">
                    <span className="routine-form__label">{t('editorIsolationLabel')}</span>
                    <div className="routine-toolbar__group" role="group" aria-label={t('editorIsolationLabel')}>
                      {(
                        [
                          { id: 'worktree', label: t('editorIsolationWorktree') },
                          {
                            id: 'none',
                            label:
                              backgroundPreset === 'daily_commits'
                                ? t('editorIsolationWorkingTreeGuarded')
                                : t('editorIsolationReadOnlyAudit'),
                          },
                        ] as const
                      ).map((opt) => {
                        const lockedPreset =
                          backgroundPreset === 'commit_safety' ||
                          backgroundPreset === 'daily_commits';
                        const effectiveIso = lockedPreset ? 'none' : isolationMode;
                        const active = effectiveIso === opt.id;
                        const locked = lockedPreset && opt.id !== 'none';
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            disabled={busy || locked}
                            aria-pressed={active}
                            onClick={() => setIsolationMode(opt.id)}
                            className={`routine-toolbar__chip${active ? ' routine-toolbar__chip--active' : ''}`}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                    {backgroundPreset === 'commit_safety' && (
                      <span style={{ fontSize: 'var(--text-badge)', color: 'var(--text-secondary)' }}>
                        {t('editorIsolationCommitSafetyNote')}
                      </span>
                    )}
                    {backgroundPreset === 'daily_commits' && (
                      <span style={{ fontSize: 'var(--text-badge)', color: 'var(--text-secondary)' }}>
                        {t('editorIsolationDailyCommitsNote')}
                      </span>
                    )}
                    {editingRoutine &&
                      (backgroundPreset === 'commit_safety' || backgroundPreset === 'daily_commits') && (
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: '8px',
                            flexWrap: 'wrap',
                          }}
                        >
                          <span style={{ fontSize: 'var(--text-badge)', color: 'var(--text-secondary)' }}>
                            {t('editorUnlockCustomNote')}
                          </span>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => setBackgroundPreset('custom')}
                            className="routine-triage-btn"
                          >
                            {t('editorSwitchToCustomBtn')}
                          </button>
                        </div>
                      )}
                  </div>

                  {/* Linked Skills */}
                  <div className="routine-form__field">
                    <span className="routine-form__label">{t('editorLinkedSkillsLabel')}</span>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                      {availableSkillOptions.map((skill) => {
                        const active = linkedSkillRefs.includes(skill.refKey);
                        return (
                          <button
                            key={skill.refKey}
                            type="button"
                            disabled={busy}
                            aria-pressed={active}
                            onClick={() => toggleLinkedSkill(skill.refKey)}
                            title={skill.description || skill.refKey}
                            className="routine-triage-btn"
                          >
                            <span>{skill.label}</span>
                            {active ? <span>{t('editorSkillLinkedTag')}</span> : null}
                          </button>
                        );
                      })}
                    </div>
                    <div style={{ display: 'flex', gap: '6px', alignItems: 'center', marginTop: '4px' }}>
                      <input
                        type="text"
                        aria-label={t('editorAddSkillAria')}
                        value={customSkillInput}
                        disabled={busy}
                        onChange={(e) => setCustomSkillInput(e.currentTarget.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            handleAddCustomSkill();
                          }
                        }}
                        placeholder={t('editorAddSkillPlaceholder')}
                        className="ui-field"
                        style={{ flex: 1, height: 'var(--vl-control-md)', borderRadius: 'var(--control-radius)' }}
                      />
                      <button
                        type="button"
                        disabled={busy || !customSkillInput.trim()}
                        onClick={handleAddCustomSkill}
                        className="secondary-button"
                        style={{
                          height: 'var(--vl-control-md)',
                          borderRadius: 'var(--control-radius)',
                          padding: 'var(--space-0, 0) var(--space-3, 12px)',
                        }}
                      >
                        {t('editorAddSkillBtn')}
                      </button>
                    </div>
                  </div>

                  {/* Local Commit Policy */}
                  <div className="routine-form__field">
                    <span className="routine-form__label">{t('editorCommitPolicyLabel')}</span>
                    <div className="routine-toolbar__group" role="group" aria-label={t('editorCommitPolicyLabel')}>
                      {(
                        [
                          { id: 'none', label: t('editorCommitPolicyNone') },
                          { id: 'local_only_guarded', label: t('editorCommitPolicyGuarded') },
                        ] as const
                      ).map((opt) => {
                        const effectivePolicy = backgroundPreset === 'commit_safety' ? 'none' : commitPolicy;
                        const active = effectivePolicy === opt.id;
                        const locked = backgroundPreset === 'commit_safety' && opt.id !== 'none';
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            disabled={busy || locked}
                            aria-pressed={active}
                            onClick={() => setCommitPolicy(opt.id)}
                            className={`routine-toolbar__chip${active ? ' routine-toolbar__chip--active' : ''}`}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Read-only Sensitive Modules Gate Summary */}
                  <div
                    role="note"
                    aria-label={t('editorSensitiveGateTitle')}
                    style={{
                      padding: 'var(--space-2, 8px) var(--space-3, 10px)',
                      borderRadius: 'var(--control-radius)',
                      border: '1px solid var(--glass-inner-border)',
                      backgroundColor: 'var(--warning-tint)',
                      color: 'var(--warning-text)',
                      fontSize: 'var(--text-caption)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '2px',
                    }}
                  >
                    <strong>{t('editorSensitiveGateTitle')}</strong>
                    <span>{t('editorSensitiveGateDesc')}</span>
                  </div>
                </div>
              )}
            </div>

            {/* Permission Mode */}
            <div className="routine-form__field">
              <span className="routine-form__label">{t('editorPermissionLabel')}</span>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(3, 1fr)',
                  gap: '6px',
                  marginTop: '4px',
                }}
              >
                {(
                  [
                    { id: 'readOnly', label: t('editorPermissionReadOnly') },
                    { id: 'auto', label: t('editorPermissionAuto') },
                    { id: 'fullAccess', label: t('editorPermissionFullAccess') },
                  ] as const
                ).map((m) => {
                  const active = permissionMode === m.id;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      disabled={busy}
                      onClick={() => setPermissionMode(m.id)}
                      style={{
                        height: 'var(--vl-control-md)',
                        padding: '0 10px',
                        borderRadius: 'var(--control-radius)',
                        border: active
                          ? '1px solid var(--accent)'
                          : '1px solid var(--glass-border, var(--block-stroke))',
                        backgroundColor: active
                          ? 'var(--accent-tint)'
                          : 'var(--glass-elevated-bg, var(--block-fill))',
                        color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
                        fontSize: '12px',
                        fontWeight: active ? 600 : 400,
                        cursor: 'pointer',
                      }}
                    >
                      {m.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Trigger Type Tabs */}
            <div className="routine-form__field">
              <span className="routine-form__label">{t('editorTriggerTypeLabel')}</span>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(4, 1fr)',
                  gap: '6px',
                  marginTop: '4px',
                }}
              >
                {(
                  [
                    { id: 'schedule', label: t('editorTriggerSchedule'), icon: Clock },
                    { id: 'webhook', label: t('editorTriggerWebhook'), icon: Webhook },
                    { id: 'event', label: t('editorTriggerEvent'), icon: Zap },
                    { id: 'manual', label: t('editorTriggerManual'), icon: Play },
                  ] as const
                ).map((trig) => {
                  const Icon = trig.icon;
                  const active = triggerType === trig.id;
                  return (
                    <button
                      key={trig.id}
                      type="button"
                      disabled={busy}
                      onClick={() => setTriggerType(trig.id)}
                      style={{
                        padding: '8px 10px',
                        borderRadius: 'var(--control-radius)',
                        border: active
                          ? '1px solid var(--accent)'
                          : '1px solid var(--glass-border, var(--block-stroke))',
                        backgroundColor: active
                          ? 'var(--accent-tint)'
                          : 'var(--glass-elevated-bg, var(--block-fill))',
                        color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
                        fontSize: '12px',
                        fontWeight: active ? 600 : 400,
                        cursor: 'pointer',
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        gap: '5px',
                        transition: 'all 120ms ease',
                      }}
                    >
                      <Icon size={14} />
                      <span>{trig.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Schedule Picker Body */}
            {triggerType === 'schedule' && (
              <div
                style={{
                  padding: '14px',
                  backgroundColor: 'var(--glass-elevated-bg)',
                  border: '1px solid var(--glass-border, var(--block-stroke))',
                  borderRadius: 'var(--control-radius)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '12px',
                }}
              >
                {/* Cadence Mode Selection */}
                <div style={{ display: 'flex', gap: '8px' }}>
                  <button
                    type="button"
                    onClick={() => setCustomCadenceKind('preset')}
                    style={{
                      flex: 1,
                      padding: '6px 10px',
                      borderRadius: 'var(--radius-chip)',
                      border: '0',
                      backgroundColor: customCadenceKind === 'preset' ? 'var(--accent-tint)' : 'transparent',
                      color: customCadenceKind === 'preset' ? 'var(--accent)' : 'var(--text-secondary)',
                      fontSize: '12px',
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    {t('editorCadenceModePresets')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setCustomCadenceKind('custom-interval')}
                    style={{
                      flex: 1,
                      padding: '6px 10px',
                      borderRadius: 'var(--radius-chip)',
                      border: '0',
                      backgroundColor: customCadenceKind === 'custom-interval' ? 'var(--accent-tint)' : 'transparent',
                      color: customCadenceKind === 'custom-interval' ? 'var(--accent)' : 'var(--text-secondary)',
                      fontSize: '12px',
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    {t('editorCadenceModeInterval')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setCustomCadenceKind('custom-clock')}
                    style={{
                      flex: 1,
                      padding: '6px 10px',
                      borderRadius: 'var(--radius-chip)',
                      border: '0',
                      backgroundColor: customCadenceKind === 'custom-clock' ? 'var(--accent-tint)' : 'transparent',
                      color: customCadenceKind === 'custom-clock' ? 'var(--accent)' : 'var(--text-secondary)',
                      fontSize: '12px',
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    {t('editorCadenceModeClock')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setCustomCadenceKind('custom-cron')}
                    style={{
                      flex: 1,
                      padding: '6px 10px',
                      borderRadius: 'var(--radius-chip)',
                      border: '0',
                      backgroundColor: customCadenceKind === 'custom-cron' ? 'var(--accent-tint)' : 'transparent',
                      color: customCadenceKind === 'custom-cron' ? 'var(--accent)' : 'var(--text-secondary)',
                      fontSize: '12px',
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    {t('editorCadenceModeCron')}
                  </button>
                </div>

                {customCadenceKind === 'custom-cron' && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                    <label htmlFor="routine-cron-input" className="routine-form__label">
                      {t('editorCronExprLabel')}
                    </label>
                    <input
                      id="routine-cron-input"
                      type="text"
                      value={cronExpr}
                      disabled={busy}
                      onChange={(e) => setCronExpr(e.currentTarget.value)}
                      placeholder="0 9 * * 1-5"
                      className="ui-field"
                    />
                    <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                      {localizedCronPresets.map((p) => (
                        <button
                          key={p.id}
                          type="button"
                          className="routine-triage-btn"
                          onClick={() => setCronExpr(p.expr)}
                        >
                          {p.label}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {customCadenceKind === 'preset' && (
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '8px' }}>
                    {localizedCadencePresets.map((p) => {
                      const isSel = presetId === p.id;
                      return (
                        <button
                          key={p.id}
                          type="button"
                          disabled={busy}
                          onClick={() => setPresetId(p.id)}
                          style={{
                            padding: '10px 12px',
                            textAlign: 'left',
                            borderRadius: 'var(--control-radius)',
                            border: isSel
                              ? '1px solid var(--accent)'
                              : '1px solid var(--glass-border, var(--block-stroke))',
                            backgroundColor: isSel
                              ? 'var(--accent-tint)'
                              : 'var(--glass-elevated-bg, var(--block-fill))',
                            color: isSel ? 'var(--text-primary)' : 'var(--text-secondary)',
                            fontSize: '12px',
                            fontWeight: isSel ? 600 : 400,
                            cursor: 'pointer',
                          }}
                        >
                          {p.label}
                        </button>
                      );
                    })}
                  </div>
                )}

                {customCadenceKind === 'custom-interval' && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                    <label style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>
                      {t('editorIntervalLabel')}
                    </label>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                      <input
                        type="number"
                        min={15}
                        max={10080}
                        step={5}
                        value={customIntervalMinutes}
                        onChange={(e) => setCustomIntervalMinutes(Number(e.target.value))}
                        style={{
                          width: '120px',
                          height: 'var(--vl-control-md)',
                          padding: '0 10px',
                          backgroundColor: 'var(--glass-elevated-bg, var(--block-fill))',
                          border: '1px solid var(--glass-border, var(--block-stroke))',
                          borderRadius: 'var(--control-radius)',
                          color: 'var(--text-primary)',
                          fontSize: '13px',
                        }}
                      />
                      <span style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>
                        {customIntervalMinutes >= 60
                          ? t('editorIntervalEquivalentHours', {
                              hours: (customIntervalMinutes / 60).toFixed(1),
                            })
                          : t('editorIntervalEveryMinutes', { minutes: customIntervalMinutes })}
                      </span>
                    </div>
                  </div>
                )}

                {customCadenceKind === 'custom-clock' && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                      <div>
                        <label style={{ fontSize: '11px', color: 'var(--text-secondary)', display: 'block', marginBottom: '4px' }}>
                          {t('editorClockHourLabel')}
                        </label>
                        <input
                          type="number"
                          min={0}
                          max={23}
                          value={customHour}
                          onChange={(e) => setCustomHour(Number(e.target.value))}
                          style={{
                            width: '70px',
                            height: 'var(--vl-control-md)',
                            padding: '0 8px',
                            backgroundColor: 'var(--glass-elevated-bg, var(--block-fill))',
                            border: '1px solid var(--glass-border, var(--block-stroke))',
                            borderRadius: 'var(--control-radius)',
                            color: 'var(--text-primary)',
                            fontSize: '13px',
                          }}
                        />
                      </div>
                      <div>
                        <label style={{ fontSize: '11px', color: 'var(--text-secondary)', display: 'block', marginBottom: '4px' }}>
                          {t('editorClockMinuteLabel')}
                        </label>
                        <input
                          type="number"
                          min={0}
                          max={59}
                          value={customMinute}
                          onChange={(e) => setCustomMinute(Number(e.target.value))}
                          style={{
                            width: '70px',
                            height: 'var(--vl-control-md)',
                            padding: '0 8px',
                            backgroundColor: 'var(--glass-elevated-bg, var(--block-fill))',
                            border: '1px solid var(--glass-border, var(--block-stroke))',
                            borderRadius: 'var(--control-radius)',
                            color: 'var(--text-primary)',
                            fontSize: '13px',
                          }}
                        />
                      </div>
                      <span style={{ fontSize: '12px', color: 'var(--text-secondary)', marginTop: '16px' }}>
                        {t('editorClockTimePreview', {
                          time: `${String(customHour).padStart(2, '0')}:${String(customMinute).padStart(2, '0')}`,
                        })}
                      </span>
                    </div>

                    <div>
                      <label style={{ fontSize: '11px', color: 'var(--text-secondary)', display: 'block', marginBottom: '4px' }}>
                        {t('editorClockWeekdaysLabel')}
                      </label>
                      <div style={{ display: 'flex', gap: '6px' }}>
                        {[
                          { day: 2, label: t('weekdayMon') },
                          { day: 3, label: t('weekdayTue') },
                          { day: 4, label: t('weekdayWed') },
                          { day: 5, label: t('weekdayThu') },
                          { day: 6, label: t('weekdayFri') },
                          { day: 7, label: t('weekdaySat') },
                          { day: 1, label: t('weekdaySun') },
                        ].map((d) => {
                          const active = customWeekdays.includes(d.day);
                          return (
                            <button
                              key={d.day}
                              type="button"
                              onClick={() => toggleWeekday(d.day)}
                              style={{
                                padding: '5px 8px',
                                borderRadius: 'var(--radius-chip)',
                                border: '1px solid',
                                borderColor: active ? 'var(--accent)' : 'var(--glass-border)',
                                backgroundColor: active ? 'var(--accent-tint)' : 'transparent',
                                color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
                                fontSize: '11px',
                                cursor: 'pointer',
                              }}
                            >
                              {d.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Webhook trigger explanation */}
            {triggerType === 'webhook' && (
              <div
                style={{
                  padding: '12px',
                  backgroundColor: 'var(--accent-tint)',
                  border: '1px solid var(--accent-tint-strong)',
                  borderRadius: 'var(--control-radius)',
                  fontSize: '12px',
                  color: 'var(--text-secondary)',
                }}
              >
                <strong style={{ color: 'var(--text-primary)', display: 'block', marginBottom: '4px' }}>
                  {t('editorWebhookTitle')}
                </strong>
                {t('editorWebhookDesc')}
              </div>
            )}

            {/* Event trigger configuration */}
            {triggerType === 'event' && (
              <div
                style={{
                  padding: '12px',
                  backgroundColor: 'var(--warning-tint)',
                  border: '1px solid var(--glass-inner-border)',
                  borderRadius: 'var(--control-radius)',
                  fontSize: '12px',
                  color: 'var(--text-secondary)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '10px',
                }}
              >
                <div>
                  <strong style={{ color: 'var(--text-primary)', display: 'block', marginBottom: '4px' }}>
                    {t('editorEventTitle')}
                  </strong>
                  {t('editorEventDesc')}
                </div>
                <div className="routine-form__field">
                  <span className="routine-form__label">{t('editorEventKindLabel')}</span>
                  <div className="routine-form__select">
                    <SelectMenu
                      label={t('editorEventKindSelectLabel')}
                      variant="field"
                      value={eventKind}
                      triggerLabel={
                        localizedEventOptions.find((opt) => opt.value === eventKind)?.label ?? eventKind
                      }
                      disabled={busy}
                      onSelect={(val) => setEventKind(val as RoutineEventKind)}
                      rows={localizedEventOptions.map((opt) => ({
                        id: opt.value,
                        title: opt.label,
                      }))}
                    />
                  </div>
                </div>
                {eventKind === 'on_session_open' ? (
                  <div
                    role="note"
                    aria-label={t('editorSessionOpenCooldownAria')}
                    style={{
                      padding: 'var(--space-2, 8px) var(--space-3, 10px)',
                      borderRadius: 'var(--control-radius)',
                      border: '1px solid var(--glass-inner-border)',
                      backgroundColor: 'var(--glass-field-bg)',
                      color: 'var(--text-secondary)',
                      fontSize: 'var(--text-caption)',
                    }}
                  >
                    {t('editorSessionOpenCooldownNote')}
                  </div>
                ) : (
                  <label className="routine-form__field">
                    <span className="routine-form__label">{t('editorDebounceLabel')}</span>
                    <input
                      aria-label={t('editorDebounceAria')}
                      type="number"
                      min={0}
                      max={86400}
                      disabled={busy}
                      value={debounceSecs}
                      onChange={(e) => setDebounceSecs(Number(e.currentTarget.value) || 0)}
                      className="ui-field"
                    />
                  </label>
                )}
              </div>
            )}

            {/* Precheck Gate, One-Shot & Deadline */}
            <div className="routine-form__field">
              <label htmlFor="routine-precheck-input" className="routine-form__label">
                {t('editorPrecheckLabel', {
                  hint:
                    precheckExpect === 'nonzero'
                      ? t('editorPrecheckHintNonzero')
                      : t('editorPrecheckHintZero'),
                })}
              </label>
              <input
                id="routine-precheck-input"
                type="text"
                maxLength={2048}
                disabled={busy}
                value={precheckCommand}
                onChange={(e) => setPrecheckCommand(e.currentTarget.value)}
                placeholder={t('editorPrecheckPlaceholder')}
                className="ui-field"
              />
              <div
                className="routine-toolbar__group"
                role="group"
                aria-label={t('editorPrecheckExpectAria')}
                style={{ marginTop: '6px' }}
              >
                {(
                  [
                    { id: 'zero', label: t('editorPrecheckExitZero') },
                    { id: 'nonzero', label: t('editorPrecheckNonzero') },
                  ] as const
                ).map((opt) => {
                  const active = precheckExpect === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      disabled={busy}
                      aria-pressed={active}
                      onClick={() => setPrecheckExpect(opt.id)}
                      className={`routine-toolbar__chip${active ? ' routine-toolbar__chip--active' : ''}`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="routine-toolbar__row">
              <label className="notification-confirm-card__checkbox">
                <input
                  type="checkbox"
                  checked={oneShot}
                  disabled={busy}
                  onChange={(e) => setOneShot(e.currentTarget.checked)}
                />
                <span>{t('editorOneShotLabel')}</span>
              </label>

              <div className="routine-form__field">
                <label htmlFor="routine-deadline-input" className="routine-form__label">
                  {t('editorDeadlineLabel')}
                </label>
                <input
                  id="routine-deadline-input"
                  type="datetime-local"
                  disabled={busy}
                  value={deadlineLocal}
                  onChange={(e) => setDeadlineLocal(e.currentTarget.value)}
                  className="ui-field"
                />
              </div>
            </div>

            {/* Retries & Output Actions */}
            <div
              style={{
                padding: '12px',
                borderRadius: 'var(--control-radius)',
                border: '1px solid var(--glass-border, var(--block-stroke))',
                display: 'flex',
                flexDirection: 'column',
                gap: '10px',
              }}
            >
              <div className="routine-form__field">
                <span className="routine-form__label">{t('editorMaxRetriesLabel')}</span>
                <div className="routine-form__select">
                  <SelectMenu
                    label={t('editorMaxRetriesSelectLabel')}
                    variant="field"
                    value={String(maxRetries)}
                    triggerLabel={
                      [
                        t('editorRetry0'),
                        t('editorRetry1'),
                        t('editorRetry2'),
                        t('editorRetry3'),
                      ][maxRetries] ?? String(maxRetries)
                    }
                    disabled={busy}
                    onSelect={(val) => setMaxRetries(Number(val))}
                    rows={[
                      { id: '0', title: t('editorRetry0') },
                      { id: '1', title: t('editorRetry1') },
                      { id: '2', title: t('editorRetry2') },
                      { id: '3', title: t('editorRetry3') },
                    ]}
                  />
                </div>
              </div>

              <div>
                <span className="routine-form__label" style={{ display: 'block', marginBottom: '6px' }}>
                  {t('editorOutputActionsLabel')}
                </span>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '6px' }}>
                  {localizedOutputActionOptions.map((opt) => (
                    <label
                      key={opt.id}
                      style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', cursor: 'pointer' }}
                    >
                      <input
                        type="checkbox"
                        checked={outputActions.includes(opt.id)}
                        disabled={busy}
                        onChange={() => toggleOutputAction(opt.id)}
                      />
                      <span>{opt.label}</span>
                    </label>
                  ))}
                </div>
              </div>

              {outputActions.includes('notify_teammate') && agents.length > 0 && (
                <div className="routine-form__field">
                  <span className="routine-form__label">{t('editorNotifyTeammateLabel')}</span>
                  <div className="routine-form__select">
                    <SelectMenu
                      label={t('editorNotifyTeammateLabel')}
                      variant="field"
                      value={notifyTeammateId}
                      triggerLabel={
                        agents.find((ag) => ag.id === notifyTeammateId)?.name ??
                        t('editorSelectTeammatePlaceholder')
                      }
                      triggerEngine={agents.find((ag) => ag.id === notifyTeammateId)?.engine}
                      disabled={busy}
                      onSelect={(val) => setNotifyTeammateId(val)}
                      rows={[
                        { id: '', title: t('editorSelectTeammatePlaceholder') },
                        ...agents.map((ag) => ({
                          id: ag.id,
                          title: ag.name,
                          engine: ag.engine,
                        })),
                      ]}
                    />
                  </div>
                </div>
              )}
            </div>

            {/* Manual trigger explanation */}
            {triggerType === 'manual' && (
              <div
                style={{
                  padding: '12px',
                  backgroundColor: 'var(--glass-elevated-bg)',
                  border: '1px solid var(--glass-border)',
                  borderRadius: 'var(--control-radius)',
                  fontSize: '12px',
                  color: 'var(--text-secondary)',
                }}
              >
                <strong style={{ color: 'var(--text-primary)', display: 'block', marginBottom: '4px' }}>
                  {t('editorManualTitle')}
                </strong>
                {t('editorManualDesc')}
              </div>
            )}
          </div>

          {/* Footer Actions */}
          <div
            style={{
              padding: '14px 20px',
              borderTop: '1px solid var(--separator)',
              backgroundColor: 'var(--glass-nested-bg, transparent)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
            }}
          >
            <span style={{ fontSize: '11px', color: 'var(--text-secondary)' }}>
              {editingRoutine
                ? t('editorFooterEditHint')
                : t('editorFooterCreateHint')}
            </span>

            <div style={{ display: 'flex', gap: '8px' }}>
              <button
                type="button"
                disabled={busy}
                onClick={onClose}
                className="secondary-button"
                style={{
                  height: 'var(--vl-control-md)',
                  padding: '0 14px',
                  borderRadius: 'var(--control-radius)',
                  fontSize: '12px',
                  fontWeight: 500,
                  cursor: 'pointer',
                  border: '1px solid var(--glass-border, var(--block-stroke))',
                  backgroundColor: 'transparent',
                  color: 'var(--text-primary)',
                }}
              >
                {t('commonCancel')}
              </button>

              <button
                type="submit"
                disabled={!isFormValid}
                className="primary-button"
                style={{
                  height: 'var(--vl-control-md)',
                  padding: '0 18px',
                  borderRadius: 'var(--control-radius)',
                  fontSize: '12px',
                  fontWeight: 600,
                  cursor: isFormValid ? 'pointer' : 'default',
                  opacity: isFormValid ? 1 : 0.45,
                  backgroundColor: 'var(--accent)',
                  color: 'var(--accent-on-fill)',
                  border: 0,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                }}
              >
                {busy && <Loader2 size={13} className="animate-spin" />}
                <span>
                  {busy
                    ? t('commonSaving')
                    : editingRoutine
                    ? t('editorSaveBtn')
                    : t('editorCreateBtn')}
                </span>
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
