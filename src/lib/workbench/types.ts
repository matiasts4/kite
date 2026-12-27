export const WORKBENCH_SCHEMA_VERSION = 1;
export const MIN_SPLIT_RATIO = 0.15;
export const MAX_SPLIT_RATIO = 0.85;
export const DEFAULT_SPLIT_RATIO = 0.5;

export type WorkbenchTabKind =
  | 'thread'
  | 'terminal'
  | 'editor'
  | 'diff'
  | 'browser'
  | 'mobile'
  | 'subagent'
  | 'panel';

export const WORKBENCH_TAB_KINDS: readonly WorkbenchTabKind[] = Object.freeze([
  'thread',
  'terminal',
  'editor',
  'diff',
  'browser',
  'mobile',
  'subagent',
  'panel',
]);

export type WorkbenchSplitDirection = 'horizontal' | 'vertical';

export type WorkbenchSplitPosition = 'before' | 'after';

export type WorkbenchDropZone = 'left' | 'right' | 'top' | 'bottom' | 'center';

export const WORKBENCH_DROP_ZONES: readonly WorkbenchDropZone[] = Object.freeze([
  'left',
  'right',
  'top',
  'bottom',
  'center',
]);

export interface WorkbenchTab {
  id: string;
  kind: WorkbenchTabKind;
  title: string;
  subtitle?: string;
  resourceKey: string;
  workspaceId?: string;
  iconKey?: string;
  isPinned?: boolean;
  isPreview?: boolean;
  isDirty?: boolean;
  metadata?: Record<string, unknown>;
}

export interface WorkbenchGroup {
  id: string;
  tabs: WorkbenchTab[];
  activeTabId: string | null;
  recentTabIds: string[];
}

export interface WorkbenchGroupNode extends WorkbenchGroup {
  type: 'group';
}

/**
 * Binary split node for the center workbench layout tree.
 *
 * Direction uses CSS flex-container semantics:
 * - `'horizontal'`: side-by-side (`first` left, `second` right).
 * - `'vertical'`: stacked (`first` top, `second` bottom).
 */
export interface WorkbenchSplitNode {
  type: 'split';
  id: string;
  direction: WorkbenchSplitDirection;
  ratio: number;
  first: WorkbenchLayoutNode;
  second: WorkbenchLayoutNode;
}

export type WorkbenchLayoutNode = WorkbenchGroupNode | WorkbenchSplitNode;

export interface WorkbenchState {
  schemaVersion: number;
  layout: WorkbenchLayoutNode;
  activeGroupId: string;
  maximizedGroupId: string | null;
  workspaceId?: string;
  revision: number;
}

export interface TabLocation {
  group: WorkbenchGroupNode;
  tab: WorkbenchTab;
  index: number;
}

export interface OpenOrFocusTabOptions {
  /** Whether to activate the opened or matched tab. Defaults to `true`. */
  activate?: boolean;
  /** Reuse an existing tab matching `tab.resourceKey`. Defaults to `true`. */
  deduplicate?: boolean;
  /** Replace an existing unpinned preview tab when opening a preview tab. Defaults to `true`. */
  replacePreview?: boolean;
  /** Deduplication scope. `'all'` prevents duplicate mounted resource keys across splits. Defaults to `'all'`. */
  searchScope?: 'group' | 'all';
}

export interface OpenOrFocusTabResult {
  layout: WorkbenchLayoutNode;
  groupId: string;
  tabId: string;
  reused: boolean;
}

export interface SplitGroupResult {
  layout: WorkbenchLayoutNode;
  newGroupId: string;
}

export interface MoveTabResult {
  layout: WorkbenchLayoutNode;
  activeGroupId: string;
  activeTabId: string | null;
}

export interface ThreadTerminalHandoffInput {
  targetKind: 'terminal' | 'thread';
  sourceId: string;
  sourceTitle: string;
  workspaceId?: string;
  /** Optional explicit resource identifier for the target surface. */
  targetResourceId?: string;
  /** Optional explicit tab id for deterministic callers/tests. */
  tabId?: string;
  cwd?: string;
  engine?: string;
  subtitle?: string;
  metadata?: Record<string, unknown>;
}
