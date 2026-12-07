export type CustomWorkspaceStageId =
  | 'command-center'
  | 'plans-board'
  | 'agent-board'
  | 'review-studio';

export type WorkspaceStageId = 'default' | CustomWorkspaceStageId;

export interface WorkspaceStageDefinition {
  id: CustomWorkspaceStageId;
  title: string;
  shortLabel: string;
  description: string;
  iconName: 'radar' | 'kanban';
  shortcutHint: string;
}

export const CUSTOM_WORKSPACE_STAGES: readonly WorkspaceStageDefinition[] = [
  {
    id: 'command-center',
    title: 'Command Center',
    shortLabel: 'Command',
    description: 'Monitor live subagent runs, subscription quotas, and recent threads.',
    iconName: 'radar',
    shortcutHint: 'Ctrl+Shift+C',
  },
  {
    id: 'plans-board',
    title: 'Plans Board',
    shortLabel: 'Plans',
    description: 'Track tasks and ODD specifications across pending, active, and completed states.',
    iconName: 'kanban',
    shortcutHint: 'Ctrl+Shift+B',
  },
  {
    id: 'agent-board',
    title: 'Agent Board',
    shortLabel: 'Agents',
    description: 'Triage active, waiting, and review-ready agent threads across workspaces.',
    iconName: 'kanban',
    shortcutHint: 'Ctrl+Shift+A',
  },
  {
    id: 'review-studio',
    title: 'Review Studio',
    shortLabel: 'Review',
    description: 'Inspect changed files, unified or split diffs, and agent review feedback.',
    iconName: 'radar',
    shortcutHint: 'Ctrl+Shift+R',
  },
] as const;

export const OPEN_WORKSPACE_STAGE_EVENT = 'kite:open-workspace-stage';

export interface OpenWorkspaceStageEventDetail {
  stageId: WorkspaceStageId;
}

const STAGE_MAP = new Map<string, WorkspaceStageDefinition>(
  CUSTOM_WORKSPACE_STAGES.map((stage) => [stage.id, stage])
);

/**
 * Type guard verifying whether an unknown value is a registered custom workspace stage ID.
 */
export function isCustomWorkspaceStageId(raw: unknown): raw is CustomWorkspaceStageId {
  return typeof raw === 'string' && STAGE_MAP.has(raw);
}

/**
 * Looks up a custom workspace stage definition by ID, returning null for `'default'` or unknown IDs.
 */
export function getWorkspaceStageDefinition(id: string): WorkspaceStageDefinition | null {
  return STAGE_MAP.get(id) ?? null;
}

/**
 * Dispatches a window event requesting activation of the target workspace stage.
 */
export function openWorkspaceStage(stageId: WorkspaceStageId): void {
  if (typeof window === 'undefined') return;
  if (stageId !== 'default' && !isCustomWorkspaceStageId(stageId)) {
    throw new Error(`Unknown workspace stage: ${String(stageId)}`);
  }
  window.dispatchEvent(
    new CustomEvent<OpenWorkspaceStageEventDetail>(OPEN_WORKSPACE_STAGE_EVENT, {
      detail: { stageId },
    })
  );
}
