import type { BrowserPinIntent, BrowserPinPriority } from '../../components/views/browser/browserDomAnnotatorStore';

/** Exact 16 allowlisted computed CSS properties (superset of the 8 CDP picker styles). */
export const COMPUTED_STYLE_ALLOWLIST = [
  'display', 'position', 'color', 'backgroundColor',
  'fontSize', 'fontFamily', 'fontWeight', 'lineHeight',
  'padding', 'margin', 'border', 'borderRadius',
  'gap', 'flexDirection', 'opacity', 'zIndex',
] as const;

export type ComputedStyleProperty = (typeof COMPUTED_STYLE_ALLOWLIST)[number];
export type GrabbedComputedStyles = Partial<Record<ComputedStyleProperty, string>>;
export type DesignModeState = 'idle' | 'grab' | 'annotate';
export type DesignHotkeyAction = 'enter-grab' | 'enter-annotate' | 'toggle-design' | 'cancel' | 'none';

export const MAX_DESIGN_ANNOTATIONS = 24;
export const MAX_GRAB_SELECTOR_CHARS = 200;
export const MAX_GRAB_TEXT_CHARS = 240;
export const MAX_GRAB_OUTER_HTML_CHARS = 1500;
export const MAX_GRAB_NOTE_CHARS = 1000;
export const MAX_ANCESTOR_PATH_CHARS = 320;
export const MAX_STYLE_VALUE_CHARS = 160;
export const MAX_CLIP_DIMENSION_PX = 4096;
export const MAX_CLIP_AREA_PX = 4096 * 2160;

export interface ElementRect { x: number; y: number; width: number; height: number; }
export interface ScreenshotClipRect extends ElementRect { scale: number; }
export interface ClipRectValidationOptions { scale?: number; minDimensionPx?: number; maxDimensionPx?: number; maxAreaPx?: number; }
export type ClipRectValidationResult = { valid: true; clip: ScreenshotClipRect } | { valid: false; reason: string };
export interface ReactFiberSource { sourceFile: string; line: number; column?: number; componentName?: string; }

export interface CdpElementGrabPayload {
  id: string; nonce: string; url: string; title: string; tag: string;
  selector: string; text: string; outerHtml: string; rect: ElementRect;
  styles: GrabbedComputedStyles; ariaName: string | null; ariaRole: string | null;
  ancestorPath: string; reactSource: ReactFiberSource | null;
  clipRect: ScreenshotClipRect | null; thumbnailDataUrl: string | null; grabbedAtMs: number;
}

export interface RawCdpElementGrabInput {
  id?: string; nonce?: string; url?: string; title?: string; tag?: string;
  selector?: string; text?: string; outerHtml?: string; rect?: Partial<ElementRect>;
  styles?: Record<string, unknown>; ariaName?: string | null; ariaRole?: string | null;
  ancestorPath?: string | string[] | null; reactSource?: Partial<ReactFiberSource> | null;
  viewport?: { width: number; height: number } | null; clipScale?: number;
  thumbnailDataUrl?: string | null; grabbedAtMs?: number;
}

export interface DesignAnnotationEntry {
  id: string; number: number; grab: CdpElementGrabPayload;
  note: string; intent: BrowserPinIntent; priority: BrowserPinPriority; createdAtMs: number;
}

export interface DesignAnnotationState {
  mode: DesignModeState; entries: DesignAnnotationEntry[]; selectedIds: string[]; activeId: string | null;
}

export interface DesignHotkeyEvent {
  key: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean;
  targetTagName?: string | null; targetIsContentEditable?: boolean;
}

export interface DesignHotkeyTransition {
  handled: boolean; previousMode: DesignModeState; nextMode: DesignModeState;
  action: DesignHotkeyAction; shouldClearSelection: boolean;
}

export interface SerializeDesignAnnotationsInput {
  url?: string; entries: readonly DesignAnnotationEntry[]; selectedIds?: readonly string[]; selectedOnly?: boolean;
}

const EDITABLE_TAGS = new Set(['input', 'textarea', 'select']);
const ALLOWLIST_SET = new Set<string>(COMPUTED_STYLE_ALLOWLIST);
const SAFE_DATA_IMAGE_RE = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;

function clampText(value: unknown, maxChars: number): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, maxChars) : '';
}

function normalizeOptionalLabel(value: unknown, maxChars: number): string | null {
  const cleaned = clampText(value, maxChars);
  return cleaned.length > 0 ? cleaned : null;
}

function formatAncestorPath(value: string | string[] | null | undefined): string {
  if (Array.isArray(value)) {
    return value.map((item) => clampText(item, 64)).filter(Boolean).join(' > ').slice(0, MAX_ANCESTOR_PATH_CHARS);
  }
  return clampText(value, MAX_ANCESTOR_PATH_CHARS);
}

function renumberEntries(entries: DesignAnnotationEntry[]): DesignAnnotationEntry[] {
  return entries.map((entry, idx) => ({ ...entry, number: idx + 1 }));
}

export function sanitizeComputedStyles(raw: Record<string, unknown> | null | undefined): GrabbedComputedStyles {
  if (!raw || typeof raw !== 'object') return {};
  const result: GrabbedComputedStyles = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!ALLOWLIST_SET.has(key)) continue;
    const cleaned = clampText(value, MAX_STYLE_VALUE_CHARS);
    if (cleaned.length > 0) result[key as ComputedStyleProperty] = cleaned;
  }
  return result;
}

export function normalizeReactFiberSource(raw: Partial<ReactFiberSource> | null | undefined): ReactFiberSource | null {
  if (!raw || typeof raw !== 'object') return null;
  const sourceFile = clampText(raw.sourceFile, 240);
  const line = typeof raw.line === 'number' && Number.isFinite(raw.line) ? Math.floor(raw.line) : 0;
  if (!sourceFile || line <= 0) return null;
  const source: ReactFiberSource = { sourceFile, line };
  if (typeof raw.column === 'number' && Number.isFinite(raw.column) && raw.column > 0) source.column = Math.floor(raw.column);
  const componentName = normalizeOptionalLabel(raw.componentName, 80);
  if (componentName) source.componentName = componentName;
  return source;
}

export function formatReactSourceLabel(source: ReactFiberSource | null): string | null {
  if (!source) return null;
  const segments = source.sourceFile.split(/[\\/]/);
  return `${segments[segments.length - 1] || source.sourceFile}:${source.line}`;
}

export function validateClipRect(
  rect: Partial<ElementRect> | null | undefined,
  viewport: { width: number; height: number } | null | undefined,
  options: ClipRectValidationOptions = {}
): ClipRectValidationResult {
  if (!rect || !viewport) return { valid: false, reason: 'Missing element rect or viewport bounds.' };
  const { x, y, width, height } = rect;
  const { width: vpW, height: vpH } = viewport;
  if (
    typeof x !== 'number' || !Number.isFinite(x) ||
    typeof y !== 'number' || !Number.isFinite(y) ||
    typeof width !== 'number' || !Number.isFinite(width) ||
    typeof height !== 'number' || !Number.isFinite(height) ||
    typeof vpW !== 'number' || !Number.isFinite(vpW) ||
    typeof vpH !== 'number' || !Number.isFinite(vpH)
  ) {
    return { valid: false, reason: 'Clip rectangle and viewport values must be finite numbers.' };
  }
  if (vpW <= 0 || vpH <= 0) return { valid: false, reason: 'Viewport dimensions must be positive.' };

  const rawLeft = Math.max(0, x);
  const rawTop = Math.max(0, y);
  const clampedWidth = Math.round(Math.min(vpW, x + width) - rawLeft);
  const clampedHeight = Math.round(Math.min(vpH, y + height) - rawTop);
  const minDim = Math.max(1, options.minDimensionPx ?? 1);
  const maxDim = Math.max(minDim, options.maxDimensionPx ?? MAX_CLIP_DIMENSION_PX);
  const maxArea = Math.max(minDim * minDim, options.maxAreaPx ?? MAX_CLIP_AREA_PX);

  if (clampedWidth < minDim || clampedHeight < minDim) {
    return { valid: false, reason: 'Element clip rectangle is outside the viewport or too small.' };
  }
  if (clampedWidth > maxDim || clampedHeight > maxDim) {
    return { valid: false, reason: `Clip rectangle exceeds max dimension (${maxDim}px).` };
  }
  if (clampedWidth * clampedHeight > maxArea) {
    return { valid: false, reason: `Clip rectangle exceeds max area (${maxArea}px^2).` };
  }

  const rawScale = typeof options.scale === 'number' && Number.isFinite(options.scale) ? options.scale : 1;
  return {
    valid: true,
    clip: {
      x: Math.floor(rawLeft),
      y: Math.floor(rawTop),
      width: clampedWidth,
      height: clampedHeight,
      scale: Math.min(3, Math.max(0.25, Math.round(rawScale * 100) / 100)),
    },
  };
}

export function sanitizeThumbnailDataUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return SAFE_DATA_IMAGE_RE.test(trimmed) ? trimmed : null;
}

export function normalizeElementGrab(raw: RawCdpElementGrabInput, fallbackId?: string): CdpElementGrabPayload {
  const grabbedAtMs = typeof raw.grabbedAtMs === 'number' && Number.isFinite(raw.grabbedAtMs) ? Math.round(raw.grabbedAtMs) : Date.now();
  const rect: ElementRect = {
    x: Number.isFinite(raw.rect?.x) ? Math.round(raw.rect!.x!) : 0,
    y: Number.isFinite(raw.rect?.y) ? Math.round(raw.rect!.y!) : 0,
    width: Number.isFinite(raw.rect?.width) ? Math.max(0, Math.round(raw.rect!.width!)) : 0,
    height: Number.isFinite(raw.rect?.height) ? Math.max(0, Math.round(raw.rect!.height!)) : 0,
  };
  const clipResult = raw.viewport ? validateClipRect(rect, raw.viewport, { scale: raw.clipScale }) : null;
  const tag = clampText(raw.tag, 40).toLowerCase() || 'div';
  return {
    id: clampText(raw.id, 96) || fallbackId || `grab-${grabbedAtMs}-${tag}`,
    nonce: clampText(raw.nonce, 96),
    url: clampText(raw.url, 500),
    title: clampText(raw.title, 160),
    tag,
    selector: clampText(raw.selector, MAX_GRAB_SELECTOR_CHARS) || 'body',
    text: clampText(raw.text, MAX_GRAB_TEXT_CHARS),
    outerHtml: clampText(raw.outerHtml, MAX_GRAB_OUTER_HTML_CHARS),
    rect,
    styles: sanitizeComputedStyles(raw.styles),
    ariaName: normalizeOptionalLabel(raw.ariaName, 160),
    ariaRole: normalizeOptionalLabel(raw.ariaRole, 48),
    ancestorPath: formatAncestorPath(raw.ancestorPath),
    reactSource: normalizeReactFiberSource(raw.reactSource),
    clipRect: clipResult?.valid ? clipResult.clip : null,
    thumbnailDataUrl: sanitizeThumbnailDataUrl(raw.thumbnailDataUrl),
    grabbedAtMs,
  };
}

export function createDesignAnnotationState(initialEntries: DesignAnnotationEntry[] = []): DesignAnnotationState {
  const entries = renumberEntries(initialEntries);
  return { mode: 'idle', entries, selectedIds: [], activeId: entries[0]?.id ?? null };
}

export function applyGrabToAnnotationState(
  state: DesignAnnotationState,
  grab: CdpElementGrabPayload,
  options: { shiftKey?: boolean; intent?: BrowserPinIntent; priority?: BrowserPinPriority; note?: string; maxEntries?: number } = {}
): DesignAnnotationState {
  const maxEntries = Math.max(1, options.maxEntries ?? MAX_DESIGN_ANNOTATIONS);
  const shiftKey = Boolean(options.shiftKey);
  const existing = state.entries.find((entry) => entry.id === grab.id);
  if (existing) {
    if (shiftKey && state.selectedIds.includes(existing.id)) {
      const nextSelected = state.selectedIds.filter((id) => id !== existing.id);
      return { ...state, selectedIds: nextSelected, activeId: nextSelected[nextSelected.length - 1] ?? null };
    }
    const nextSelected = shiftKey ? [...state.selectedIds.filter((id) => id !== existing.id), existing.id] : [existing.id];
    return { ...state, selectedIds: nextSelected, activeId: existing.id };
  }

  const nextEntry: DesignAnnotationEntry = {
    id: grab.id, number: state.entries.length + 1, grab,
    note: clampText(options.note, MAX_GRAB_NOTE_CHARS),
    intent: options.intent ?? 'fix', priority: options.priority ?? 'normal', createdAtMs: grab.grabbedAtMs,
  };
  const appended = [...state.entries, nextEntry];
  const entries = renumberEntries(appended.length > maxEntries ? appended.slice(appended.length - maxEntries) : appended);
  const survivingIds = new Set(entries.map((entry) => entry.id));
  const nextSelected = shiftKey ? [...state.selectedIds.filter((id) => survivingIds.has(id)), nextEntry.id] : [nextEntry.id];
  return { ...state, entries, selectedIds: nextSelected, activeId: nextEntry.id };
}

export function toggleAnnotationSelection(state: DesignAnnotationState, id: string, shiftKey: boolean): DesignAnnotationState {
  if (!state.entries.some((entry) => entry.id === id)) return state;
  if (!shiftKey) return { ...state, selectedIds: [id], activeId: id };
  const exists = state.selectedIds.includes(id);
  const selectedIds = exists ? state.selectedIds.filter((s) => s !== id) : [...state.selectedIds, id];
  return { ...state, selectedIds, activeId: exists ? (selectedIds[selectedIds.length - 1] ?? null) : id };
}

export function updateAnnotationEntry(
  state: DesignAnnotationState,
  id: string,
  patch: Partial<Pick<DesignAnnotationEntry, 'note' | 'intent' | 'priority'>>
): DesignAnnotationState {
  return {
    ...state,
    entries: state.entries.map((entry) =>
      entry.id !== id ? entry : {
        ...entry,
        note: patch.note !== undefined ? patch.note.slice(0, MAX_GRAB_NOTE_CHARS) : entry.note,
        intent: patch.intent ?? entry.intent,
        priority: patch.priority ?? entry.priority,
      }
    ),
  };
}

export function removeAnnotationEntry(state: DesignAnnotationState, id: string): DesignAnnotationState {
  const entries = renumberEntries(state.entries.filter((entry) => entry.id !== id));
  const selectedIds = state.selectedIds.filter((s) => s !== id);
  const activeId = state.activeId === id ? (selectedIds[selectedIds.length - 1] ?? entries[0]?.id ?? null) : state.activeId;
  return { ...state, entries, selectedIds, activeId };
}

export function clearAnnotationEntries(state: DesignAnnotationState): DesignAnnotationState {
  return { ...state, entries: [], selectedIds: [], activeId: null };
}

export function resolveDesignHotkey(currentMode: DesignModeState, event: DesignHotkeyEvent): DesignHotkeyTransition {
  const noop: DesignHotkeyTransition = { handled: false, previousMode: currentMode, nextMode: currentMode, action: 'none', shouldClearSelection: false };
  if (event.ctrlKey || event.metaKey || event.altKey) return noop;
  if (event.targetIsContentEditable || EDITABLE_TAGS.has(event.targetTagName?.toLowerCase() ?? '')) return noop;
  const key = event.key.toLowerCase();
  if (key === 'escape') {
    return currentMode === 'idle' ? noop : { handled: true, previousMode: currentMode, nextMode: 'idle', action: 'cancel', shouldClearSelection: true };
  }
  if (key === 'd') {
    const nextMode: DesignModeState = currentMode === 'idle' ? 'grab' : 'idle';
    return { handled: true, previousMode: currentMode, nextMode, action: 'toggle-design', shouldClearSelection: nextMode === 'idle' };
  }
  if (key === 'g') return { handled: true, previousMode: currentMode, nextMode: 'grab', action: 'enter-grab', shouldClearSelection: false };
  if (key === 'a') return { handled: true, previousMode: currentMode, nextMode: 'annotate', action: 'enter-annotate', shouldClearSelection: false };
  return noop;
}

export function serializeDesignAnnotationsPrompt(input: SerializeDesignAnnotationsInput): string {
  const selectedSet = input.selectedIds ? new Set(input.selectedIds) : null;
  const targetEntries = input.selectedOnly && selectedSet && selectedSet.size > 0
    ? input.entries.filter((entry) => selectedSet.has(entry.id))
    : input.entries;
  if (targetEntries.length === 0) return '';

  const lines: string[] = [`Browser design annotations (${targetEntries.length}):`];
  const resolvedUrl = input.url?.trim() || targetEntries[0]?.grab.url || '';
  if (resolvedUrl) lines.push(`URL: ${resolvedUrl}`);

  for (const entry of targetEntries) {
    const { grab } = entry;
    const header = [`#${entry.number}`, `[${entry.intent}/${entry.priority}]`, `<${grab.tag}>`, `\`${grab.selector}\``];
    if (grab.ariaName || grab.ariaRole) header.push(`aria(${grab.ariaRole ?? 'element'}: "${grab.ariaName ?? ''}")`);
    lines.push(`- ${header.join(' ')}`);
    if (formatReactSourceLabel(grab.reactSource) && grab.reactSource) {
      const component = grab.reactSource.componentName ? `${grab.reactSource.componentName} ` : '';
      lines.push(`  source: ${component}${grab.reactSource.sourceFile}:${grab.reactSource.line}`);
    }
    if (grab.ancestorPath) lines.push(`  path: ${grab.ancestorPath}`);
    const stylePairs = COMPUTED_STYLE_ALLOWLIST.flatMap((prop) => (grab.styles[prop] ? [`${prop}: ${grab.styles[prop]}`] : []));
    if (stylePairs.length > 0) lines.push(`  styles: ${stylePairs.join('; ')}`);
    if (grab.clipRect) lines.push(`  clip: ${grab.clipRect.x},${grab.clipRect.y} ${grab.clipRect.width}x${grab.clipRect.height} @${grab.clipRect.scale}x`);
    if (grab.thumbnailDataUrl) lines.push('  screenshot: attached');
    if (entry.note.trim()) lines.push(`  note: ${entry.note.trim()}`);
  }
  return lines.join('\n');
}
