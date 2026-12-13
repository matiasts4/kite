/**
 * Shared TypeScript contracts and helper utilities for the Show Canvas Region Mod.
 * Matches the Rust `show_canvas` store, validation, and IPC payload contracts.
 */

export type ShowPlacement = 'right' | 'down' | 'zoomed' | 'browser';

export type ShowBlockType =
  | 'markdown'
  | 'stats'
  | 'table'
  | 'chart'
  | 'flow'
  | 'sequence'
  | 'mermaid'
  | 'blueprint'
  | 'image'
  | 'compare'
  | 'diff'
  | 'log'
  | 'choice'
  | 'confirm'
  | 'prototype';

export interface ShowStatItem {
  label: string;
  value: string | number;
  delta?: string;
  good?: boolean;
  note?: string;
  spark?: number[];
}

export interface ShowStatsBlock {
  type: 'stats';
  title?: string;
  items: ShowStatItem[];
}

export type ShowChartKind = 'line' | 'area' | 'bar' | 'donut';

export type ShowChartDatum = string | number | boolean | null | undefined;

export interface ShowChartBlock {
  type: 'chart';
  title?: string;
  kind: ShowChartKind;
  rows: Array<Record<string, ShowChartDatum>>;
  x: string;
  y: string | string[];
  horizontal?: boolean;
  stacked?: boolean;
  percent?: boolean;
  showValues?: boolean;
  unit?: string;
  height?: number;
}

export type ShowTableCell = string | number | boolean | null;

export interface ShowTableBlock {
  type: 'table';
  title?: string;
  columns: string[];
  rows: ShowTableCell[][];
  searchable?: boolean;
  caption?: string;
}

export type ShowFlowDirection = 'TD' | 'TB' | 'LR' | 'RL';
export type ShowFlowNodeShape = 'box' | 'round' | 'decision';
export type ShowNodeStatus = 'done' | 'active' | 'todo' | 'error' | 'default';

export interface ShowFlowNode {
  id: string;
  label: string;
  subtitle?: string;
  shape?: ShowFlowNodeShape;
  status?: ShowNodeStatus | 'current';
  group?: string;
}

export interface ShowFlowEdge {
  from: string;
  to: string;
  label?: string;
  style?: 'solid' | 'dashed';
}

export interface ShowFlowBlock {
  type: 'flow';
  title?: string;
  direction?: ShowFlowDirection;
  nodes: ShowFlowNode[];
  edges: ShowFlowEdge[];
}

export interface ShowSequenceActor {
  id: string;
  label?: string;
}

export type ShowSequenceMessageKind = 'sync' | 'reply' | 'async';

export interface ShowSequenceMessage {
  from: string;
  to: string;
  label: string;
  kind?: ShowSequenceMessageKind;
  note?: string;
}

export interface ShowSequenceNote {
  actor: string;
  text: string;
  afterIndex?: number;
}

export interface ShowSequenceBlock {
  type: 'sequence';
  title?: string;
  actors: ShowSequenceActor[];
  messages: ShowSequenceMessage[];
  notes?: ShowSequenceNote[];
}

export interface ShowMermaidBlock {
  type: 'mermaid';
  title?: string;
  code: string;
}

export interface ShowBlueprintBlock {
  type: 'blueprint';
  title?: string;
  code: string;
  filePath?: string;
  updatedAt?: number;
}

export interface ShowImageBlock {
  type: 'image';
  title?: string;
  src: string;
  alt?: string;
  caption?: string;
  width?: number;
  height?: number;
}

export interface ShowCompareSide {
  src: string;
  label?: string;
  alt?: string;
}

export interface ShowCompareBlock {
  type: 'compare';
  title?: string;
  before: ShowCompareSide;
  after: ShowCompareSide;
  caption?: string;
}

export interface ShowDiffBlock {
  type: 'diff';
  title?: string;
  repo?: string;
  base?: string;
  patch?: string;
  files?: string[];
  viewMode?: 'unified' | 'split';
}

export interface ShowLogBlock {
  type: 'log';
  title?: string;
  command: string;
  cwd?: string;
  every?: number;
  lines?: number;
  approved?: boolean;
}

export interface ShowChoiceOption {
  id?: string;
  label: string;
  description?: string;
  preview?: string;
}

export interface ShowChoiceAnswer {
  optionId?: string;
  label: string;
  freeText?: string;
  answeredAt: number;
}

export interface ShowChoiceBlock {
  type: 'choice';
  id?: string;
  title?: string;
  prompt: string;
  options: ShowChoiceOption[];
  allowFreeText?: boolean;
  answered?: ShowChoiceAnswer | null;
}

export interface ShowConfirmAnswer {
  confirmed: boolean;
  note?: string;
  answeredAt: number;
}

export interface ShowConfirmBlock {
  type: 'confirm';
  id?: string;
  title?: string;
  summary: string;
  consequence?: string;
  confirmLabel?: string;
  declineLabel?: string;
  answered?: ShowConfirmAnswer | null;
}

export interface ShowMarkdownBlock {
  type: 'markdown';
  title?: string;
  body: string;
}

export type ShowPrototypeViewport = 'desktop' | 'tablet' | 'mobile';

export interface ShowPrototypeBlock {
  type: 'prototype';
  title?: string;
  html?: string;
  htmlPath?: string;
  screenshotPath?: string;
  screenshotUrl?: string;
  viewport?: ShowPrototypeViewport;
  width?: number;
  height?: number;
  caption?: string;
  source?: string;
  projectId?: string;
  screenId?: string;
  variantLabel?: string;
  allowExternalAssets?: boolean;
}

export type ShowBlock =
  | ShowMarkdownBlock
  | ShowStatsBlock
  | ShowTableBlock
  | ShowChartBlock
  | ShowFlowBlock
  | ShowSequenceBlock
  | ShowMermaidBlock
  | ShowBlueprintBlock
  | ShowImageBlock
  | ShowCompareBlock
  | ShowDiffBlock
  | ShowLogBlock
  | ShowChoiceBlock
  | ShowConfirmBlock
  | ShowPrototypeBlock;

export interface ShowViewSpec {
  pane: string;
  title: string;
  threadId: string;
  placement: ShowPlacement;
  at: number;
  updatedAt: number;
  version?: number;
  versionCount?: number;
  url?: string;
  cwd?: string;
  blueprintPath?: string;
  blocks: ShowBlock[];
}

export interface ShowViewVersionSummary {
  version: number;
  title: string;
  updatedAt: number;
  blockCount: number;
  blockTypes: ShowBlockType[];
}

export interface ShowUpsertInput {
  pane: string;
  title: string;
  threadId: string;
  placement?: ShowPlacement;
  url?: string;
  cwd?: string;
  blocks: ShowBlock[];
}

export interface ShowUpsertResult {
  view: ShowViewSpec;
  created: boolean;
  updated: boolean;
  blueprintPath?: string | null;
  requiresLogApproval?: boolean;
}

export type ShowAnswerKind =
  | 'choice'
  | 'confirm'
  | 'diff_comment'
  | 'blueprint_change'
  | 'prototype';

export interface ShowDiffCommentInput {
  file: string;
  line: number;
  side?: 'old' | 'new' | 'context';
  comment: string;
}

export interface ShowAnswerRequest {
  threadId: string;
  pane: string;
  blockIndex: number;
  kind: ShowAnswerKind;
  optionIndex?: number;
  optionId?: string;
  optionLabel?: string;
  freeText?: string;
  confirmed?: boolean;
  note?: string;
  diffComments?: ShowDiffCommentInput[];
  nodeId?: string;
  nodeLabel?: string;
  changeRequest?: string;
  prototypeAction?: 'implement' | 'feedback';
  prototypeLabel?: string;
  screenId?: string;
  variantLabel?: string;
  htmlPath?: string;
  screenshotPath?: string;
}

export interface ShowAnswerResult {
  view: ShowViewSpec;
  dispatched: boolean;
  formattedMessage: string;
}

export interface ShowLogRunRequest {
  threadId: string;
  pane: string;
  blockIndex: number;
  command: string;
  cwd?: string;
  lines?: number;
  approved: boolean;
}

export interface ShowLogOutput {
  command: string;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  lines: string[];
  truncated: boolean;
  timedOut: boolean;
  ranAt: number;
  approved: boolean;
}

export interface ShowBrowserExportResult {
  pane: string;
  threadId: string;
  url: string;
  filePath?: string;
  html?: string;
}

export interface ShowUpdatedEventPayload {
  threadId: string;
  pane: string;
  action:
    | 'upsert'
    | 'created'
    | 'updated'
    | 'delete'
    | 'deleted'
    | 'answer'
    | 'answered'
    | 'blueprint_sync'
    | 'log_approved';
  view?: ShowViewSpec | null;
  placement?: ShowPlacement;
  browserUrl?: string;
  updatedAt?: number;
}

const BLOCK_TYPE_LABELS: Record<ShowBlockType, string> = {
  markdown: 'Markdown',
  stats: 'Indicadores',
  table: 'Tabla',
  chart: 'Gráfico',
  flow: 'Flujo',
  sequence: 'Secuencia',
  mermaid: 'Mermaid',
  blueprint: 'Plan vivo',
  image: 'Imagen',
  compare: 'Comparación',
  diff: 'Diff',
  log: 'Log en vivo',
  choice: 'Selección',
  confirm: 'Confirmación',
  prototype: 'Prototipo',
};

/** Returns true when a view contains at least one unanswered interactive choice or confirm block. */
export function hasPendingQuestion(view: ShowViewSpec): boolean {
  if (!view || !Array.isArray(view.blocks)) return false;
  return view.blocks.some(
    (block) => (block.type === 'choice' || block.type === 'confirm') && !block.answered
  );
}

/** Counts unanswered choice and confirm blocks across all provided views. */
export function countPendingQuestions(views: readonly ShowViewSpec[]): number {
  let count = 0;
  for (const view of views) {
    if (!view || !Array.isArray(view.blocks)) continue;
    for (const block of view.blocks) {
      if ((block.type === 'choice' || block.type === 'confirm') && !block.answered) {
        count += 1;
      }
    }
  }
  return count;
}

/** Returns true when a view can be exported as a standalone Browser page. */
export function isBrowserExportable(view: ShowViewSpec): boolean {
  if (!view) return false;
  return Boolean(view.url?.trim()) || (Array.isArray(view.blocks) && view.blocks.length > 0);
}

/** Formats a Unix millisecond timestamp relative to `nowMs` (defaulting to Date.now()). */
export function formatRelativeTime(ms: number, nowMs: number = Date.now()): string {
  if (!Number.isFinite(ms) || ms <= 0) return 'ahora mismo';
  const deltaSec = Math.max(0, Math.floor((nowMs - ms) / 1000));
  if (deltaSec < 5) return 'ahora mismo';
  if (deltaSec < 60) return `hace ${deltaSec}s`;
  const deltaMin = Math.floor(deltaSec / 60);
  if (deltaMin < 60) return `hace ${deltaMin}m`;
  const deltaHours = Math.floor(deltaMin / 60);
  if (deltaHours < 24) return `hace ${deltaHours}h`;
  const deltaDays = Math.floor(deltaHours / 24);
  return `hace ${deltaDays}d`;
}

/** Returns a concise human-readable label for a Show block type. */
export function blockTypeLabel(type: ShowBlockType): string {
  return BLOCK_TYPE_LABELS[type] ?? type;
}

export interface ShowBlockTypeSummary {
  type: ShowBlockType;
  label: string;
  count: number;
}

/** Summarizes block types in first-seen order with occurrence counts. */
export function summarizeBlockTypes(blocks: readonly ShowBlock[]): ShowBlockTypeSummary[] {
  const counts = new Map<ShowBlockType, number>();
  const order: ShowBlockType[] = [];
  for (const block of blocks) {
    if (!counts.has(block.type)) {
      order.push(block.type);
      counts.set(block.type, 1);
    } else {
      counts.set(block.type, (counts.get(block.type) ?? 0) + 1);
    }
  }
  return order.map((type) => ({
    type,
    label: blockTypeLabel(type),
    count: counts.get(type) ?? 0,
  }));
}
