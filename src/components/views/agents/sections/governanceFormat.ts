import type { MessageParams } from '../../../../lib/i18n';
import type { AgentGovernanceMessageKey } from '../../../../lib/i18n/messages/agentGovernance';
import type { DoctorFinding, ReconcileActionItem } from '../../../../lib/ipc/agentReconcile';
import type { PendingMindWrite } from '../types';

export type GovernanceTranslateFn = (
  key: AgentGovernanceMessageKey,
  params?: MessageParams,
) => string;

export interface DiffStats {
  additions: number;
  deletions: number;
}

export interface FormattedPendingWrite {
  title: string;
  reason: string | null;
  kindLabel: string;
  targetLabel: string | null;
  originLabel: string;
  actionLabel: string;
  relativeAge: string;
  diffStats: DiffStats | null;
}

const TRAILING_DIFF_STATS_RE =
  /\s*\(\s*(?:\+(\d+)\s*\/\s*-(\d+)|\+(\d+)|-(\d+))\s*lines?\s*\)\s*$/i;

export function formatGovernanceRelativeAge(
  timestampMs: number,
  t: GovernanceTranslateFn,
): string {
  if (!Number.isFinite(timestampMs) || timestampMs <= 0) {
    return t('timeJustNow');
  }
  const deltaSeconds = Math.max(0, Math.floor((Date.now() - timestampMs) / 1000));
  if (deltaSeconds < 60) return t('timeJustNow');
  const minutes = Math.floor(deltaSeconds / 60);
  if (minutes < 60) return t('timeMinutesAgo', { count: minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t('timeHoursAgo', { count: hours });
  const days = Math.floor(hours / 24);
  return t('timeDaysAgo', { count: days });
}

export function formatGovernanceTargetKind(
  targetKind: string,
  t: GovernanceTranslateFn,
): string {
  const normalized = targetKind.trim().toLowerCase();
  switch (normalized) {
    case 'memory':
      return t('kindMemory');
    case 'user':
      return t('kindUser');
    case 'topic':
      return t('kindTopic');
    case 'skill':
      return t('kindSkill');
    case 'brief':
      return t('kindBrief');
    case 'soul':
      return t('kindSoul');
    case 'routine':
      return t('kindRoutine');
    case 'config':
      return t('kindConfig');
    case 'learning':
      return t('kindLearning');
    case 'orphan':
      return t('kindOrphan');
    case 'tool_prune':
      return t('kindToolPrune');
    default:
      return targetKind;
  }
}

export function formatGovernanceTargetId(
  targetKind: string,
  targetId: string,
  t: GovernanceTranslateFn,
): string | null {
  const cleanId = targetId.trim();
  if (!cleanId) return null;
  const kindNorm = targetKind.trim().toLowerCase();
  const idNorm = cleanId.toLowerCase();

  if (idNorm === 'toolpolicies' || idNorm === 'tool_policies') {
    return t('targetToolPolicies');
  }
  if (idNorm === 'knowledgepacks' || idNorm === 'knowledge_packs') {
    return t('targetKnowledgePacks');
  }
  if (idNorm === 'brief') {
    return kindNorm === 'brief' ? null : t('targetBrief');
  }
  if (idNorm === 'soul' || idNorm === 'soul.md') {
    return kindNorm === 'soul' ? null : 'SOUL.md';
  }
  if (idNorm === 'config') {
    return kindNorm === 'config' ? null : t('targetConfig');
  }
  if (idNorm === 'memory') {
    return kindNorm === 'memory' ? null : 'MEMORY.md';
  }
  if (idNorm === 'user') {
    return kindNorm === 'user' ? null : t('kindUser');
  }
  return cleanId;
}

export function formatGovernanceOrigin(
  origin: string,
  t: GovernanceTranslateFn,
): string {
  const normalized = origin.trim().toLowerCase();
  switch (normalized) {
    case 'agent_doctor':
      return t('originAgentDoctor');
    case 'template_upgrade':
      return t('originTemplateUpgrade');
    case 'agent':
      return t('originAgent');
    case 'learning-curator':
    case 'learning_curator':
      return t('originLearningCurator');
    case 'user':
      return t('originUser');
    case 'starter':
      return t('originStarter');
    case 'template':
      return t('originTemplate');
    default:
      return origin;
  }
}

export function formatGovernanceAction(
  action: string,
  t: GovernanceTranslateFn,
): string {
  const normalized = action.trim().toLowerCase();
  switch (normalized) {
    case 'patch':
      return t('actionPatch');
    case 'replace':
      return t('actionReplace');
    case 'append':
      return t('actionAppend');
    case 'write':
      return t('actionWrite');
    case 'create':
      return t('actionCreate');
    default:
      return action;
  }
}

export function extractDiffStats(
  summary: string,
  diffPreview?: string | null,
): { cleanSummary: string; diffStats: DiffStats | null } {
  const trimmed = summary.trim();
  const match = trimmed.match(TRAILING_DIFF_STATS_RE);
  if (match) {
    const cleanSummary = trimmed.slice(0, match.index).trim();
    const additions = Number(match[1] ?? match[3] ?? 0);
    const deletions = Number(match[2] ?? match[4] ?? 0);
    return {
      cleanSummary: cleanSummary || trimmed,
      diffStats: additions > 0 || deletions > 0 ? { additions, deletions } : null,
    };
  }

  if (diffPreview && diffPreview.trim()) {
    let additions = 0;
    let deletions = 0;
    for (const line of diffPreview.split(/\r?\n/)) {
      if (line.startsWith('+') && !line.startsWith('+++')) {
        additions += 1;
      } else if (line.startsWith('-') && !line.startsWith('---')) {
        deletions += 1;
      }
    }
    if (additions > 0 || deletions > 0) {
      return { cleanSummary: trimmed, diffStats: { additions, deletions } };
    }
  }

  return { cleanSummary: trimmed, diffStats: null };
}

function localizePendingSummary(cleanSummary: string, t: GovernanceTranslateFn): string {
  let m: RegExpMatchArray | null;

  m = cleanSummary.match(/^Align (.+?) tool policies with brief restrictions$/i);
  if (m) {
    return t('summaryAlignToolPolicies', { families: m[1].trim() });
  }

  m = cleanSummary.match(/^Re-point (\d+) knowledge pack\(s\) to authorized workspace$/i);
  if (m) {
    const count = Number(m[1]);
    return count === 1
      ? t('summaryRepointKnowledgePackOne')
      : t('summaryRepointKnowledgePacksMany', { count });
  }

  m = cleanSummary.match(/^Re-point custom routine `(.+?)` to authorized workspace$/i);
  if (m) {
    return t('summaryRepointCustomRoutine', { name: m[1] });
  }

  m = cleanSummary.match(/^Upgrade customized\/locked skill `(.+?)` to v(\d+)$/i);
  if (m) {
    return t('summaryUpgradeSkill', { skillId: m[1], version: m[2] });
  }

  m = cleanSummary.match(/^Upgrade customized SOUL\.md from `(.+?)` v(\d+)$/i);
  if (m) {
    return t('summaryUpgradeSoul', { templateId: m[1], version: m[2] });
  }

  m = cleanSummary.match(/^Upgrade customized brief from `(.+?)` v(\d+)$/i);
  if (m) {
    return t('summaryUpgradeBrief', { templateId: m[1], version: m[2] });
  }

  m = cleanSummary.match(/^Upgrade routine `(.+?)` from `(.+?)` v(\d+)$/i);
  if (m) {
    return t('summaryUpgradeRoutine', { name: m[1], templateId: m[2], version: m[3] });
  }

  m = cleanSummary.match(/^Write memory topic memory\/(.+?)\.md$/i);
  if (m) {
    return t('summaryWriteMemoryTopic', { slug: m[1] });
  }

  m = cleanSummary.match(/^Add (memory|user) note:\s*(.+)$/i);
  if (m) {
    return t('summaryAddMemoryNote', {
      target: formatGovernanceTargetKind(m[1], t).toLowerCase(),
      preview: m[2],
    });
  }

  m = cleanSummary.match(/^Patch skill `(.+?)`$/i);
  if (m) {
    return t('summaryPatchSkill', { skillId: m[1] });
  }

  return cleanSummary;
}

export function formatPendingWriteReason(
  reason: string | null | undefined,
  t: GovernanceTranslateFn,
): string | null {
  if (!reason) return null;
  const trimmed = reason.trim();
  if (!trimmed) return null;

  if (/^Agent brief forbids or gates tools currently set to 'allow'$/i.test(trimmed)) {
    return t('reasonBriefForbidsAllow');
  }
  if (/^Knowledge pack root_path did not match agent's authorized workspace roots$/i.test(trimmed)) {
    return t('reasonKnowledgePackRootMismatch');
  }
  if (/^Custom routine workspaceId did not match agent's authorized Places$/i.test(trimmed)) {
    return t('reasonRoutineWorkspaceMismatch');
  }
  if (/^memoryWriteApproval is enabled for this agent$/i.test(trimmed)) {
    return t('reasonMemoryWriteApprovalEnabled');
  }
  if (/^user_skill_or_locked$/i.test(trimmed)) {
    return t('reasonUserSkillOrLocked');
  }

  let m = trimmed.match(/^Template `(.+?)` v(\d+) updated bundled skill `(.+?)`$/i);
  if (m) {
    return t('reasonTemplateUpdatedSkill', {
      templateId: m[1],
      version: m[2],
      skillId: m[3],
    });
  }

  m = trimmed.match(/^Preserved customized SOUL\.md; template `(.+?)` v(\d+) has updates$/i);
  if (m) {
    return t('reasonTemplateUpdatedSoul', { templateId: m[1], version: m[2] });
  }

  m = trimmed.match(/^Preserved customized brief; template `(.+?)` v(\d+) has updates$/i);
  if (m) {
    return t('reasonTemplateUpdatedBrief', { templateId: m[1], version: m[2] });
  }

  m = trimmed.match(/^Template `(.+?)` v(\d+) updated routine `(.+?)`$/i);
  if (m) {
    return t('reasonTemplateUpdatedRoutine', {
      templateId: m[1],
      version: m[2],
      routineId: m[3],
    });
  }

  return trimmed;
}

export function formatPendingMindWrite(
  entry: PendingMindWrite,
  t: GovernanceTranslateFn,
): FormattedPendingWrite {
  const { cleanSummary, diffStats } = extractDiffStats(entry.summary, entry.diffPreview);
  return {
    title: localizePendingSummary(cleanSummary, t),
    reason: formatPendingWriteReason(entry.reason, t),
    kindLabel: formatGovernanceTargetKind(entry.targetKind, t),
    targetLabel: formatGovernanceTargetId(entry.targetKind, entry.targetId, t),
    originLabel: formatGovernanceOrigin(entry.origin, t),
    actionLabel: formatGovernanceAction(entry.action, t),
    relativeAge: formatGovernanceRelativeAge(entry.createdAtUnixMs, t),
    diffStats,
  };
}

export function formatDoctorSeverity(
  severity: string,
  t: GovernanceTranslateFn,
): string {
  const normalized = severity.trim().toLowerCase();
  if (normalized === 'error') return t('severityError');
  if (normalized === 'warning' || normalized === 'warn') return t('severityWarning');
  if (normalized === 'info') return t('severityInfo');
  return severity;
}

export function formatReconcileLane(
  lane: string,
  t: GovernanceTranslateFn,
): string {
  const normalized = lane.trim().toLowerCase();
  if (normalized === 'auto_applied' || normalized === 'auto_apply') {
    return t('laneAutoApplied');
  }
  if (normalized === 'staged' || normalized === 'staged_for_review') {
    return t('laneStaged');
  }
  return lane;
}

export function formatDoctorCode(
  code: string,
  t: GovernanceTranslateFn,
): string {
  switch (code.trim().toLowerCase()) {
    case 'knowledge_pack_root_mismatch':
      return t('doctorCodeKnowledgePackRootMismatch');
    case 'brief_policy_contradiction':
      return t('doctorCodeBriefPolicyContradiction');
    case 'legacy_odd_learning_bloat':
      return t('doctorCodeLegacyOddLearningBloat');
    case 'stale_skill_description':
      return t('doctorCodeStaleSkillDescription');
    case 'stale_routine_contract':
      return t('doctorCodeStaleRoutineContract');
    case 'routine_workspace_mismatch':
      return t('doctorCodeRoutineWorkspaceMismatch');
    case 'stale_workspace_learning_cache':
      return t('doctorCodeStaleWorkspaceLearningCache');
    case 'orphaned_agent_dir':
      return t('doctorCodeOrphanedAgentDir');
    case 'orphaned_routine':
      return t('doctorCodeOrphanedRoutine');
    case 'tool_prune_tracked_codex_config':
      return t('doctorCodeToolPruneTrackedCodex');
    case 'tool_prune_protected_override':
      return t('doctorCodeToolPruneProtected');
    case 'tool_prune_orphaned_host_entry':
      return t('doctorCodeToolPruneOrphaned');
    default:
      return code;
  }
}

export function formatDoctorMessage(
  finding: DoctorFinding,
  t: GovernanceTranslateFn,
): string {
  const msg = finding.message.trim();
  let m: RegExpMatchArray | null;

  m = msg.match(
    /^(\d+) legacy ODD learning entries in learned\.json \(replaced by pull-only Project Memory\)\.$/i,
  );
  if (m) return t('doctorMsgLegacyOddBloat', { count: m[1] });

  m = msg.match(/^Enabled knowledge pack root\(s\) outside authorized Places:\s*(.+?)\.?$/i);
  if (m) return t('doctorMsgKnowledgePackMismatch', { packs: m[1] });

  m = msg.match(/^Agent brief restricts (.+?) while toolPolicies allows them\.$/i);
  if (m) return t('doctorMsgBriefPolicyContradiction', { families: m[1] });

  m = msg.match(
    /^Skill `(.+?)` exceeds 80-char progressive index limit or triggered skill_guard warnings\/redaction\.$/i,
  );
  if (m) return t('doctorMsgStaleSkillDescription', { skillId: m[1] });

  m = msg.match(/^Routine `(.+?)` \((.+?)\)\.$/i);
  if (m) return t('doctorMsgStaleRoutineContract', { name: m[1], details: m[2] });

  m = msg.match(
    /^Routine `(.+?)` targets workspace `(.+?)` instead of authorized Place `(.+?)`\.$/i,
  );
  if (m) {
    return t('doctorMsgRoutineWorkspaceMismatch', {
      name: m[1],
      current: m[2],
      target: m[3],
    });
  }

  m = msg.match(
    /^Stale legacy workspace learning cache directory '(.+?)' present on disk\.$/i,
  );
  if (m) return t('doctorMsgStaleWorkspaceCache', { dir: m[1] });

  m = msg.match(/^Orphaned agent directory '(.+?)' does not match any active agent\.$/i);
  if (m) return t('doctorMsgOrphanedAgentDir', { name: m[1] });

  m = msg.match(/^Orphaned routine `(.+?)` \((.+?)\) references missing agent `(.+?)`\.$/i);
  if (m) {
    return t('doctorMsgOrphanedRoutine', {
      name: m[1],
      routineId: m[2],
      agentId: m[3],
    });
  }

  m = msg.match(
    /^Git-tracked `\.codex\/config\.toml` in '(.+?)' contains `# kite-tool-prune:` tags; remove them manually or run `kite ctx toolprune restore`\.$/i,
  );
  if (m) return t('doctorMsgToolPruneTrackedCodex', { path: m[1] });

  m = msg.match(
    /^Protected tool `(.+?)` was marked pruned in `(.+?)` \(scope `(.+?)`, role `(.+?)`\)\.$/i,
  );
  if (m) {
    return t('doctorMsgToolPruneProtected', {
      tool: m[1],
      path: m[2],
      scope: m[3],
      role: m[4],
    });
  }

  m = msg.match(
    /^Orphaned tool-prune record `(.+?)` in `(.+?)` is missing from on-disk host config\.$/i,
  );
  if (m) return t('doctorMsgToolPruneOrphaned', { tool: m[1], path: m[2] });

  return msg;
}

export function formatReconcileActionSummary(
  action: ReconcileActionItem,
  t: GovernanceTranslateFn,
): string {
  const msg = action.summary.trim();
  let m: RegExpMatchArray | null;

  m = msg.match(/^Inferred template provenance `(.+?)`$/i);
  if (m) return t('actionSummaryInferredTemplate', { templateId: m[1] });

  m = msg.match(/^Purged (\d+) legacy ODD learning entries$/i);
  if (m) return t('actionSummaryPurgedOdd', { count: m[1] });

  m = msg.match(/^Staged skill upgrade `(.+?)` -> v(\d+) for review$/i);
  if (m) return t('actionSummaryStagedSkill', { skillId: m[1], version: m[2] });

  m = msg.match(/^Staged SOUL\.md upgrade from `(.+?)` v(\d+) for review$/i);
  if (m) return t('actionSummaryStagedSoul', { templateId: m[1], version: m[2] });

  m = msg.match(/^Staged brief upgrade from `(.+?)` v(\d+) for review$/i);
  if (m) return t('actionSummaryStagedBrief', { templateId: m[1], version: m[2] });

  m = msg.match(/^Staged routine upgrade `(.+?)` for review$/i);
  if (m) return t('actionSummaryStagedRoutine', { name: m[1] });

  m = msg.match(/^Staged knowledgePacks root alignment for `(.+?)`$/i);
  if (m) return t('actionSummaryStagedKnowledgePacks', { agentName: m[1] });

  m = msg.match(/^Staged toolPolicies Doctor alignment for `(.+?)`$/i);
  if (m) return t('actionSummaryStagedToolPolicies', { agentName: m[1] });

  m = msg.match(/^Staged workspaceId alignment for custom routine `(.+?)`$/i);
  if (m) return t('actionSummaryStagedRoutineWorkspace', { name: m[1] });

  m = msg.match(/^Auto-upgraded brief to `(.+?)` v(\d+)$/i);
  if (m) return t('actionSummaryAutoUpgradedBrief', { templateId: m[1], version: m[2] });

  m = msg.match(/^Initialized SOUL\.md from template `(.+?)` v(\d+)$/i);
  if (m) return t('actionSummaryInitSoul', { templateId: m[1], version: m[2] });

  m = msg.match(/^Populated empty SOUL\.md from `(.+?)` v(\d+)$/i);
  if (m) return t('actionSummaryPopulatedSoul', { templateId: m[1], version: m[2] });

  m = msg.match(/^Removed stale `(.+?)` cache directory$/i);
  if (m) return t('actionSummaryRemovedStaleCache', { dir: m[1] });

  m = msg.match(/^Removed orphaned agent directory `(.+?)`$/i);
  if (m) return t('actionSummaryRemovedOrphanDir', { name: m[1] });

  m = msg.match(/^Removed orphaned routine `(.+?)`$/i);
  if (m) return t('actionSummaryRemovedOrphanRoutine', { name: m[1] });

  m = msg.match(/^Auto-restored protected tool `(.+?)` from `(.+?)`$/i);
  if (m) return t('actionSummaryRestoredProtectedTool', { tool: m[1], path: m[2] });

  m = msg.match(/^Reconciled orphaned tool-prune record `(.+?)` for `(.+?)`$/i);
  if (m) return t('actionSummaryReconciledOrphanPrune', { tool: m[1], path: m[2] });

  return msg;
}
