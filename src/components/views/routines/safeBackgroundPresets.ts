import { translate, type AppLocale } from '../../../lib/i18n';
import { routinesPluginsNotificationsMessages } from '../../../lib/i18n/messages/routinesPluginsNotifications';
import type {
  RoutineCadence,
  RoutineCommitPolicy,
  RoutineIsolationMode,
  RoutineMode,
  RoutineOutputAction,
  RoutinePermissionMode,
  RoutinePrecheckExpect,
  RoutineSensitiveApprovalPolicy,
  RoutineTriggerType,
  SafeBackgroundPreset,
} from './types';

export interface SafeBackgroundPresetDefinition {
  id: Exclude<SafeBackgroundPreset, 'custom'>;
  name: string;
  shortLabel: string;
  description: string;
  routineMode: Extract<RoutineMode, 'safe_background'>;
  backgroundPreset: Exclude<SafeBackgroundPreset, 'custom'>;
  permissionMode: RoutinePermissionMode;
  isolationMode: RoutineIsolationMode;
  commitPolicy: RoutineCommitPolicy;
  sensitiveApprovalPolicy: RoutineSensitiveApprovalPolicy;
  triggerType: RoutineTriggerType;
  cadence: RoutineCadence;
  precheckCommand: string;
  precheckExpect: RoutinePrecheckExpect;
  linkedSkillRefs: string[];
  suggestedSkills: string[];
  outputActions: RoutineOutputAction[];
  prompt: string;
}

export const SAFE_BACKGROUND_PRESETS: SafeBackgroundPresetDefinition[] = [
  {
    id: 'commit_safety',
    name: 'Commit Security Audit',
    shortLabel: 'Commit Security Audit',
    description:
      'Read-only audit on git commits for secrets, sensitive artifacts, attribution trailers, and repository verification regressions.',
    routineMode: 'safe_background',
    backgroundPreset: 'commit_safety',
    permissionMode: 'fullAccess',
    isolationMode: 'none',
    commitPolicy: 'none',
    sensitiveApprovalPolicy: 'inherit_strict',
    triggerType: 'event',
    cadence: { kind: 'event', eventKind: 'on_git_commit', debounceSecs: 30 },
    precheckCommand: 'git status --porcelain',
    precheckExpect: 'nonzero',
    linkedSkillRefs: [],
    suggestedSkills: ['clean-diff-audit'],
    outputActions: ['notify_desktop'],
    prompt:
      "Audit the latest commit, recent git history, and staged/unstaged diff for leaked secrets, sensitive environment or credential artifacts (.env*, private keys, local cache files), attribution trailers, protected-zone edits, and regressions against the repository's configured lint, build, or test scripts. Reply HEARTBEAT_OK if clean; otherwise open a Needs You dot with remediation steps.",
  },
  {
    id: 'reference_cleanup',
    name: 'Reference Cleanup (Skills)',
    shortLabel: 'Reference Cleanup',
    description:
      'Repo-agnostic codebase terminology and stale-reference sweep in an isolated worktree using configured repository checks.',
    routineMode: 'safe_background',
    backgroundPreset: 'reference_cleanup',
    permissionMode: 'fullAccess',
    isolationMode: 'worktree',
    commitPolicy: 'local_only_guarded',
    sensitiveApprovalPolicy: 'inherit_strict',
    triggerType: 'schedule',
    cadence: { kind: 'clock', hour: 18, minute: 0, weekdays: [2, 3, 4, 5, 6] },
    precheckCommand: '',
    precheckExpect: 'nonzero',
    linkedSkillRefs: [],
    suggestedSkills: ['clean-diff-audit'],
    outputActions: ['notify_desktop'],
    prompt:
      "Perform a clean-room terminology and stale-reference sweep inside an isolated worktree: search for leftover template markers, broken links, or stale references, fix verified findings, and run the active repository's configured lint, check, or test scripts. Never push; escalate any sensitive module edit via a Needs You approval dot.",
  },
  {
    id: 'daily_commits',
    name: 'Daily Safe Commits',
    shortLabel: 'Daily Safe Commits',
    description:
      'Groups cohesive non-sensitive uncommitted local edits into guarded Conventional Commits (never pushes).',
    routineMode: 'safe_background',
    backgroundPreset: 'daily_commits',
    permissionMode: 'fullAccess',
    isolationMode: 'none',
    commitPolicy: 'local_only_guarded',
    sensitiveApprovalPolicy: 'inherit_strict',
    triggerType: 'schedule',
    cadence: { kind: 'clock', hour: 18, minute: 30, weekdays: [2, 3, 4, 5, 6] },
    precheckCommand: 'git status --porcelain',
    precheckExpect: 'nonzero',
    linkedSkillRefs: [],
    suggestedSkills: ['clean-diff-audit'],
    outputActions: ['notify_desktop'],
    prompt:
      "Inspect pending dirty files in the active repository and verify clean diffs and configured repository checks. Group only cohesive, non-sensitive files into guarded local Conventional Commits after secret and hygiene checks pass. Never push; if any sensitive module (Swarm, Chat, Protected Shell, Core Runtime) or mixed scope is touched, open a Needs You approval dot.",
  },
];

export const CURATED_SKILL_SUGGESTIONS: Array<{ refKey: string; label: string; description: string }> = [
  {
    refKey: 'global:clean-diff-audit',
    label: 'clean-diff-audit',
    description: 'Inspect working tree diffs for bugs, missing validation, and scope creep',
  },
  {
    refKey: 'global:clean-room-sanitizer-check',
    label: 'clean-room-sanitizer-check',
    description: 'Verify zero reference leaks, secrets, or attribution trailers before commit',
  },
  {
    refKey: 'global:conventional-slice-commit',
    label: 'conventional-slice-commit',
    description: 'Partition dirty trees into cohesive Conventional Commit slices with tests',
  },
];

export function getSafeBackgroundPreset(
  presetId?: SafeBackgroundPreset | string | null,
): SafeBackgroundPresetDefinition | undefined {
  if (!presetId) return undefined;
  return SAFE_BACKGROUND_PRESETS.find((preset) => preset.id === presetId);
}

const PRESET_LABEL_KEYS: Record<
  Exclude<SafeBackgroundPreset, 'custom'>,
  {
    name: keyof typeof routinesPluginsNotificationsMessages.en;
    shortLabel: keyof typeof routinesPluginsNotificationsMessages.en;
    description: keyof typeof routinesPluginsNotificationsMessages.en;
  }
> = {
  commit_safety: {
    name: 'presetCommitSafetyName',
    shortLabel: 'presetCommitSafetyShort',
    description: 'presetCommitSafetyDesc',
  },
  reference_cleanup: {
    name: 'presetRefCleanupName',
    shortLabel: 'presetRefCleanupShort',
    description: 'presetRefCleanupDesc',
  },
  daily_commits: {
    name: 'presetDailyCommitsName',
    shortLabel: 'presetDailyCommitsShort',
    description: 'presetDailyCommitsDesc',
  },
};

const SKILL_DESCRIPTION_KEYS: Record<string, keyof typeof routinesPluginsNotificationsMessages.en> = {
  'global:clean-diff-audit': 'skillDescCleanDiffAudit',
  'global:clean-room-sanitizer-check': 'skillDescCleanRoomSanitizer',
  'global:conventional-slice-commit': 'skillDescConventionalSlice',
};

export function getLocalizedSafeBackgroundPresets(
  locale?: AppLocale,
): SafeBackgroundPresetDefinition[] {
  return SAFE_BACKGROUND_PRESETS.map((preset) => {
    const keys = PRESET_LABEL_KEYS[preset.id];
    return {
      ...preset,
      name: translate(routinesPluginsNotificationsMessages, keys.name, undefined, locale),
      shortLabel: translate(routinesPluginsNotificationsMessages, keys.shortLabel, undefined, locale),
      description: translate(routinesPluginsNotificationsMessages, keys.description, undefined, locale),
    };
  });
}

export function getLocalizedCuratedSkillSuggestions(
  locale?: AppLocale,
): Array<{ refKey: string; label: string; description: string }> {
  return CURATED_SKILL_SUGGESTIONS.map((skill) => {
    const descKey = SKILL_DESCRIPTION_KEYS[skill.refKey];
    return {
      ...skill,
      description: descKey
        ? translate(routinesPluginsNotificationsMessages, descKey, undefined, locale)
        : skill.description,
    };
  });
}

export function formatSkillChipLabel(refKey: string): string {
  const trimmed = refKey.trim();
  const colonIdx = trimmed.indexOf(':');
  return colonIdx >= 0 ? trimmed.slice(colonIdx + 1) : trimmed;
}
