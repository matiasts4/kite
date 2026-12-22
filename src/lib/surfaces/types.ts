/**
 * Pure TypeScript contracts for Kite Inline Interactive Surfaces.
 * Mirrors the 12 interactive surface kinds, semantic colors, code references,
 * Agent UI modes, and event/snapshot payloads used across Kite Code.
 */

export const SURFACE_KINDS = [
  'diagram',
  'sequence',
  'erd',
  'state',
  'timeline',
  'table',
  'form',
  'checklist',
  'kanban',
  'chart',
  'review',
  'html',
] as const;

export type SurfaceKind = (typeof SURFACE_KINDS)[number];

export const SURFACE_COLORS = [
  'blue',
  'green',
  'yellow',
  'red',
  'purple',
  'teal',
  'pink',
  'gold',
  'gray',
] as const;

export type SurfaceColor = (typeof SURFACE_COLORS)[number];

const SURFACE_COLOR_SET = new Set<string>(SURFACE_COLORS);

const SURFACE_COLOR_SYNONYMS: Record<string, SurfaceColor> = {
  orange: 'yellow',
  amber: 'yellow',
  violet: 'purple',
  indigo: 'purple',
  cyan: 'teal',
  aqua: 'teal',
  magenta: 'pink',
  rose: 'pink',
  grey: 'gray',
  slate: 'gray',
  neutral: 'gray',
};

/** Normalizes a raw color name or synonym to one of the 9 semantic surface tints. */
export function normalizeSurfaceColor(raw?: string | null): SurfaceColor | undefined {
  if (typeof raw !== 'string') return undefined;
  const cleaned = raw.trim().toLowerCase();
  if (!cleaned) return undefined;
  if (SURFACE_COLOR_SET.has(cleaned)) return cleaned as SurfaceColor;
  return SURFACE_COLOR_SYNONYMS[cleaned];
}

export interface CodeRef {
  path: string;
  line?: number;
  endLine?: number;
}

/** Formats a workspace code reference as `path:line` or `path:line-endLine`. */
export function formatCodeRef(ref: CodeRef): string {
  const path = ref.path.trim();
  if (typeof ref.line === 'number' && Number.isFinite(ref.line) && ref.line > 0) {
    const start = Math.floor(ref.line);
    if (
      typeof ref.endLine === 'number' &&
      Number.isFinite(ref.endLine) &&
      Math.floor(ref.endLine) > start
    ) {
      return `${path}:${start}-${Math.floor(ref.endLine)}`;
    }
    return `${path}:${start}`;
  }
  return path;
}

export type AgentUiMode = 'proactive' | 'asked' | 'off';

// ---------------------------------------------------------------------------
// 1. Diagram
// ---------------------------------------------------------------------------

export type DiagramDirection = 'LR' | 'TB';

export type DiagramNodeKind =
  | 'service'
  | 'database'
  | 'queue'
  | 'cache'
  | 'client'
  | 'external'
  | 'storage'
  | 'function'
  | 'note';

export type DiagramNodeStatus = 'planned' | 'existing' | 'deprecated' | 'risk';

export type DiagramEdgeStyle = 'sync' | 'async' | 'data' | 'dependency';

export interface DiagramGroup {
  id: string;
  label: string;
  color?: SurfaceColor;
}

export interface DiagramNode {
  id: string;
  label: string;
  kind: DiagramNodeKind;
  status?: DiagramNodeStatus;
  x?: number;
  y?: number;
  ref?: CodeRef;
  color?: SurfaceColor;
  icon?: string;
  tech?: string;
  description?: string;
  group?: string;
}

export interface DiagramEdge {
  id: string;
  from: string;
  to: string;
  label?: string;
  style: DiagramEdgeStyle;
  color?: SurfaceColor;
}

export interface DiagramSpec {
  direction: DiagramDirection;
  groups?: DiagramGroup[];
  nodes: DiagramNode[];
  edges: DiagramEdge[];
}

// ---------------------------------------------------------------------------
// 2. Sequence
// ---------------------------------------------------------------------------

export type SequenceParticipantKind =
  | 'service'
  | 'client'
  | 'database'
  | 'external'
  | 'queue'
  | 'actor';

export interface SequenceParticipant {
  id: string;
  label: string;
  kind?: SequenceParticipantKind;
  color?: SurfaceColor;
  ref?: CodeRef;
}

export type SequenceMessageKind = 'sync' | 'async' | 'return' | 'self';

export interface SequenceMessage {
  id: string;
  from: string;
  to: string;
  label: string;
  kind?: SequenceMessageKind;
  note?: string;
  color?: SurfaceColor;
  ref?: CodeRef;
}

export type SequenceFragmentKind = 'alt' | 'opt' | 'loop' | 'par' | 'critical' | 'break';

export interface SequenceFragmentDivider {
  label: string;
  beforeMessageIndex: number;
}

export interface SequenceFragment {
  id: string;
  kind: SequenceFragmentKind;
  label: string;
  fromIndex: number;
  toIndex: number;
  dividers?: SequenceFragmentDivider[];
  color?: SurfaceColor;
}

export interface SequenceActivation {
  participant: string;
  fromIndex: number;
  toIndex: number;
}

export interface SequenceSpec {
  participants: SequenceParticipant[];
  messages: SequenceMessage[];
  fragments?: SequenceFragment[];
  activations?: SequenceActivation[];
}

// ---------------------------------------------------------------------------
// 3. ERD
// ---------------------------------------------------------------------------

export interface ErdColumn {
  name: string;
  type?: string;
  pk?: boolean;
  fk?: string | boolean;
  nullable?: boolean;
  unique?: boolean;
  note?: string;
}

export interface ErdTable {
  id: string;
  label: string;
  columns: ErdColumn[];
  x?: number;
  y?: number;
  color?: SurfaceColor;
  ref?: CodeRef;
  note?: string;
}

export type ErdCardinality = '1-1' | '1-n' | 'n-1' | 'n-n';

export interface ErdRelation {
  id: string;
  from: string;
  fromColumn?: string;
  to: string;
  toColumn?: string;
  cardinality: ErdCardinality;
  label?: string;
  color?: SurfaceColor;
}

export interface ErdSpec {
  tables: ErdTable[];
  relations: ErdRelation[];
}

// ---------------------------------------------------------------------------
// 4. State Machine
// ---------------------------------------------------------------------------

export type StateNodeKind = 'initial' | 'normal' | 'final' | 'choice';

export interface StateGroup {
  id: string;
  label: string;
  color?: SurfaceColor;
}

export interface StateNode {
  id: string;
  label: string;
  kind: StateNodeKind;
  description?: string;
  group?: string;
  x?: number;
  y?: number;
  color?: SurfaceColor;
  ref?: CodeRef;
}

export interface StateTransition {
  id: string;
  from: string;
  to: string;
  event?: string;
  guard?: string;
  action?: string;
  color?: SurfaceColor;
}

export interface StateSpec {
  direction: DiagramDirection;
  groups?: StateGroup[];
  states: StateNode[];
  transitions: StateTransition[];
  current?: string;
}

// ---------------------------------------------------------------------------
// 5. Timeline
// ---------------------------------------------------------------------------

export interface TimelineTask {
  id: string;
  label: string;
  start: string;
  end: string;
  progress?: number;
  group?: string;
  dependsOn?: string[];
  milestone?: boolean;
  color?: SurfaceColor;
  ref?: CodeRef;
  note?: string;
}

export interface TimelineSpec {
  tasks: TimelineTask[];
  today?: string;
}

// ---------------------------------------------------------------------------
// 6. Table
// ---------------------------------------------------------------------------

export type TableColumnType = 'text' | 'number' | 'status' | 'link' | 'code' | 'date' | 'boolean';

export interface TableColumn {
  key: string;
  label: string;
  type?: TableColumnType;
  sortable?: boolean;
  editable?: boolean;
  width?: number;
  align?: 'left' | 'center' | 'right';
}

export interface TableCellObject {
  label: string;
  href?: string;
  color?: SurfaceColor;
  ref?: CodeRef;
}

export type TableCellValue = string | number | boolean | null | undefined | TableCellObject;

export interface TableRow {
  id: string;
  cells: Record<string, TableCellValue>;
  ref?: CodeRef;
  selected?: boolean;
}

export interface TableSpec {
  columns: TableColumn[];
  rows: TableRow[];
  editable?: boolean;
  searchable?: boolean;
  selectable?: boolean;
  caption?: string;
}

// ---------------------------------------------------------------------------
// 7. Form
// ---------------------------------------------------------------------------

export type FormFieldType =
  | 'text'
  | 'textarea'
  | 'number'
  | 'select'
  | 'multiselect'
  | 'checkbox'
  | 'radio'
  | 'slider'
  | 'date';

export interface FormFieldOption {
  value: string;
  label: string;
  description?: string;
}

export interface FormField {
  name: string;
  label: string;
  type: FormFieldType;
  required?: boolean;
  placeholder?: string;
  description?: string;
  options?: Array<string | FormFieldOption>;
  min?: number;
  max?: number;
  step?: number;
  custom?: boolean;
  defaultValue?: unknown;
}

export interface FormSpec {
  description?: string;
  fields: FormField[];
  values: Record<string, unknown>;
  submitted?: boolean;
  submitLabel?: string;
}

// ---------------------------------------------------------------------------
// 8. Checklist
// ---------------------------------------------------------------------------

export type ChecklistItemStatus = 'pending' | 'running' | 'done' | 'failed' | 'skipped';

export interface ChecklistSubItem {
  id: string;
  label: string;
  done?: boolean;
  status?: ChecklistItemStatus;
  note?: string;
  ref?: CodeRef;
}

export interface ChecklistItem {
  id: string;
  label: string;
  done?: boolean;
  status?: ChecklistItemStatus;
  note?: string;
  ref?: CodeRef;
  items?: ChecklistSubItem[];
  skipped?: boolean;
}

export type ChecklistRunMode = 'idle' | 'all' | 'step';

export interface ChecklistSpec {
  items: ChecklistItem[];
  run?: ChecklistRunMode;
  runnable?: boolean;
  currentItemId?: string;
}

// ---------------------------------------------------------------------------
// 9. Kanban
// ---------------------------------------------------------------------------

export interface KanbanColumn {
  id: string;
  label: string;
  limit?: number;
  starts?: boolean;
  color?: SurfaceColor;
}

export interface KanbanCard {
  id: string;
  column: string;
  title: string;
  description?: string;
  tags?: string[];
  assignee?: string;
  color?: SurfaceColor;
  ref?: CodeRef;
  agent?: string;
  agentId?: string;
  priority?: 'low' | 'medium' | 'high' | 'urgent';
}

export interface KanbanSpec {
  columns: KanbanColumn[];
  cards: KanbanCard[];
}

// ---------------------------------------------------------------------------
// 10. Chart
// ---------------------------------------------------------------------------

export type ChartType = 'bar' | 'line' | 'area' | 'pie' | 'donut' | 'scatter';

export interface ChartPoint {
  x: string | number;
  y: number;
  label?: string;
  color?: SurfaceColor;
}

export interface ChartSeries {
  id?: string;
  name: string;
  color?: SurfaceColor;
  data: Array<number | ChartPoint>;
}

export interface ChartSpec {
  chartType: ChartType;
  categories?: string[];
  series: ChartSeries[];
  stacked?: boolean;
  unit?: string;
  xLabel?: string;
  yLabel?: string;
  height?: number;
  showLegend?: boolean;
  showValues?: boolean;
}

// ---------------------------------------------------------------------------
// 11. Review
// ---------------------------------------------------------------------------

export type ReviewHunkDecision = 'accept' | 'reject' | 'comment';

export interface ReviewDiffLine {
  type: 'context' | 'add' | 'del';
  content: string;
  oldLine?: number;
  newLine?: number;
}

export interface ReviewHunk {
  id: string;
  header: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: ReviewDiffLine[];
  decision?: ReviewHunkDecision;
  comment?: string;
  applied?: boolean;
}

export interface ReviewFile {
  path: string;
  status?: 'added' | 'modified' | 'deleted' | 'renamed';
  hunks: ReviewHunk[];
  before?: string;
  after?: string;
}

export interface ReviewSpec {
  summary?: string;
  files: ReviewFile[];
}

// ---------------------------------------------------------------------------
// 12. HTML
// ---------------------------------------------------------------------------

export interface HtmlCspPolicy {
  connectSrc?: string[];
  imgSrc?: string[];
  fontSrc?: string[];
  styleSrc?: string[];
  scriptSrc?: string[];
  frameSrc?: string[];
}

export interface HtmlSpec {
  html: string;
  height?: number;
  data?: Record<string, unknown>;
  csp?: HtmlCspPolicy | string[];
}

// ---------------------------------------------------------------------------
// Unified Spec & Lifecycle Contracts
// ---------------------------------------------------------------------------

export interface SurfaceSpecByKind {
  diagram: DiagramSpec;
  sequence: SequenceSpec;
  erd: ErdSpec;
  state: StateSpec;
  timeline: TimelineSpec;
  table: TableSpec;
  form: FormSpec;
  checklist: ChecklistSpec;
  kanban: KanbanSpec;
  chart: ChartSpec;
  review: ReviewSpec;
  html: HtmlSpec;
}

export type SurfaceSpec = SurfaceSpecByKind[SurfaceKind];

export type SurfaceEventKind =
  | 'edit'
  | 'form_submit'
  | 'checklist_run'
  | 'kanban_dispatch'
  | 'review_decide'
  | 'html_message'
  | 'export_docs';

export interface SurfaceEventRecord {
  id: string;
  version: number;
  kind: SurfaceEventKind;
  summary: string;
  note?: string;
  payload?: Record<string, unknown>;
  at: number;
}

export interface SurfaceEventRequest {
  threadId: string;
  id: string;
  baseVersion: number;
  kind: SurfaceEventKind;
  spec?: SurfaceSpec;
  changes?: Array<Record<string, unknown>>;
  summary?: string[];
  note?: string;
  payload?: Record<string, unknown>;
}

export interface SurfaceEventResult {
  snapshot: SurfaceSnapshot;
  dispatched: boolean;
  formattedPrompt: string;
  conflict?: boolean;
  conflictMessage?: string;
}

export interface SurfaceSnapshot<K extends SurfaceKind = SurfaceKind> {
  id: string;
  threadId: string;
  kind: K;
  title: string;
  version: number;
  spec: SurfaceSpecByKind[K];
  closed: boolean;
  events: SurfaceEventRecord[];
  updatedAt: number;
  cwd?: string;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const SURFACE_KIND_SET = new Set<string>(SURFACE_KINDS);

/** Type guard returning true when `v` is one of the 12 supported surface kinds. */
export function isSurfaceKind(v: unknown): v is SurfaceKind {
  return typeof v === 'string' && SURFACE_KIND_SET.has(v);
}

const DEFAULT_TITLES_EN: Record<SurfaceKind, string> = {
  diagram: 'Architecture Diagram',
  sequence: 'Sequence Diagram',
  erd: 'Entity Relationship Diagram',
  state: 'State Machine',
  timeline: 'Timeline',
  table: 'Table',
  form: 'Form',
  checklist: 'Checklist',
  kanban: 'Kanban Board',
  chart: 'Chart',
  review: 'Code Review',
  html: 'Interactive View',
};

const DEFAULT_TITLES_ES: Record<SurfaceKind, string> = {
  diagram: 'Diagrama de arquitectura',
  sequence: 'Diagrama de secuencia',
  erd: 'Diagrama entidad-relación',
  state: 'Máquina de estados',
  timeline: 'Línea de tiempo',
  table: 'Tabla',
  form: 'Formulario',
  checklist: 'Lista de verificación',
  kanban: 'Tablero Kanban',
  chart: 'Gráfico',
  review: 'Revisión de código',
  html: 'Vista interactiva',
};

/** Returns a clean localized fallback title for a surface kind. */
export function defaultSurfaceTitle(kind: SurfaceKind, locale: string = 'en'): string {
  const isEs = locale.trim().toLowerCase().startsWith('es');
  return isEs ? DEFAULT_TITLES_ES[kind] : DEFAULT_TITLES_EN[kind];
}

/** Formats an elapsed duration in milliseconds as a concise relative label (`just now`, `12s`, `4m`, `2h`, `3d`). */
export function formatRelativeElapsed(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return 'just now';
  const sec = Math.floor(ms / 1000);
  if (sec < 5) return 'just now';
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h`;
  const days = Math.floor(hr / 24);
  return `${days}d`;
}
