import { useCallback, useEffect } from 'react';
import {
  getShared,
  setShared,
  useExtensionSharedState,
} from '../../../lib/extensions/extensionSharedBus';

/** Strictly lowercase extensionSharedBus keys matching ^[a-z0-9][a-z0-9._:-]{1,95}$ */
export const BROWSER_ANNOTATOR_PINS_KEY = 'browser.annotator-pins';
export const BROWSER_AGENT_INSPECTED_BOX_KEY = 'browser.agent-inspected-box';
export const BROWSER_ANNOTATOR_MODE_KEY = 'browser.annotator-mode';
export const BROWSER_ANNOTATOR_PICKED_ELEMENT_KEY = 'browser.annotator-picked-element';

export const BROWSER_AGENT_HIGHLIGHT_EVENT = 'kite:browser-agent-highlight';
export const BROWSER_ELEMENT_PICKED_EVENT = 'kite:browser-element-picked';
export const BROWSER_INSERT_PROMPT_EVENT = 'kite:insert-prompt';

export const MAX_DOM_SNIPPET_CHARS = 400;
export const MAX_SELECTOR_CHARS = 200;
export const MAX_NOTE_CHARS = 1000;
export const MAX_BROWSER_PINS = 24;

export type BrowserPinIntent = 'fix' | 'redesign' | 'question' | 'a11y';
export type BrowserPinPriority = 'high' | 'normal' | 'low';
export type BrowserAnnotatorMode = 'idle' | 'pick' | 'notes';

export const BROWSER_PIN_INTENTS: readonly BrowserPinIntent[] = [
  'fix',
  'redesign',
  'question',
  'a11y',
] as const;

export const BROWSER_PIN_PRIORITIES: readonly BrowserPinPriority[] = [
  'high',
  'normal',
  'low',
] as const;

export interface BrowserDomPin {
  id: string;
  number: number;
  xPct: number;
  yPct: number;
  selector: string;
  tagName: string;
  domSnippet: string;
  intent: BrowserPinIntent;
  priority: BrowserPinPriority;
  note: string;
  url: string;
  createdAtMs: number;
}

export interface AgentInspectedBox {
  id: string;
  selector: string;
  label: string;
  xPct: number;
  yPct: number;
  widthPct: number;
  heightPct: number;
  agentName: string;
  updatedAtMs: number;
}

export interface PickedBrowserElement {
  selector: string;
  tagName: string;
  domSnippet: string;
  xPct: number;
  yPct: number;
  widthPx?: number;
  heightPx?: number;
  url?: string;
  pickedAtMs: number;
}

export interface AddBrowserDomPinInput {
  xPct: number;
  yPct: number;
  selector?: string;
  tagName?: string;
  domSnippet?: string;
  intent?: BrowserPinIntent;
  priority?: BrowserPinPriority;
  note?: string;
  url?: string;
}

export interface FormatBrowserAnnotationsPromptInput {
  url?: string;
  pins: readonly BrowserDomPin[];
  screenshotAttached?: boolean;
}

export interface DispatchBrowserAnnotationsInput extends FormatBrowserAnnotationsPromptInput {
  submit?: boolean;
}

const EMPTY_PINS: readonly BrowserDomPin[] = [];
const CONTROL_CHARS_ALL_RE = /[\x00-\x1f\x7f]/g;
const CONTROL_CHARS_KEEP_NEWLINE_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g;
const SCRIPT_BLOCK_RE = /<script\b[^>]*>[\s\S]*?<\/script>/gi;
const STYLE_BLOCK_RE = /<style\b[^>]*>[\s\S]*?<\/style>/gi;
const INLINE_HANDLER_RE = /\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi;
const DANGEROUS_URI_RE = /\b(?:javascript|vbscript)\s*:|data\s*:\s*text\/html/gi;

let pinSequence = 0;

function generatePinId(): string {
  pinSequence += 1;
  return `pin-${Date.now().toString(36)}-${pinSequence.toString(36)}`;
}

export function clampPct(value: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  const clamped = Math.max(0, Math.min(100, value));
  return Math.round(clamped * 100) / 100;
}

export function sanitizeSelector(raw: unknown): string {
  if (typeof raw !== 'string') return 'body';
  const cleaned = raw.replace(CONTROL_CHARS_ALL_RE, '').replace(/\s+/g, ' ').trim();
  if (!cleaned) return 'body';
  return cleaned.length > MAX_SELECTOR_CHARS ? cleaned.slice(0, MAX_SELECTOR_CHARS) : cleaned;
}

export function sanitizeTagName(raw: unknown): string {
  if (typeof raw !== 'string') return 'div';
  const cleaned = raw.replace(/[^a-zA-Z0-9-]/g, '').toLowerCase();
  return cleaned || 'div';
}

/**
 * Strips script/style tags, inline event handlers, dangerous URI schemes,
 * and ASCII control characters, then enforces the 400-char DOM snippet cap.
 */
export function sanitizeDomSnippet(raw: unknown, maxChars = MAX_DOM_SNIPPET_CHARS): string {
  if (typeof raw !== 'string') return '';
  const limit = Math.max(16, Math.min(MAX_DOM_SNIPPET_CHARS, Math.floor(maxChars)));
  let cleaned = raw
    .replace(SCRIPT_BLOCK_RE, '')
    .replace(STYLE_BLOCK_RE, '')
    .replace(INLINE_HANDLER_RE, '')
    .replace(DANGEROUS_URI_RE, '')
    .replace(CONTROL_CHARS_ALL_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (cleaned.length > limit) {
    cleaned = `${cleaned.slice(0, Math.max(0, limit - 3)).trimEnd()}...`;
  }
  return cleaned;
}

export function sanitizeNoteText(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const cleaned = raw.replace(CONTROL_CHARS_KEEP_NEWLINE_RE, '').trim();
  return cleaned.length > MAX_NOTE_CHARS ? cleaned.slice(0, MAX_NOTE_CHARS) : cleaned;
}

export function sanitizeUrlText(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const cleaned = raw.replace(CONTROL_CHARS_ALL_RE, '').trim();
  if (!cleaned) return '';
  if (/^(?:javascript|vbscript|data):/i.test(cleaned)) return '';
  return cleaned.slice(0, 512);
}

function normalizePins(pins: readonly BrowserDomPin[]): BrowserDomPin[] {
  return pins.slice(0, MAX_BROWSER_PINS).map((pin, idx) => ({
    ...pin,
    number: idx + 1,
    xPct: clampPct(pin.xPct),
    yPct: clampPct(pin.yPct),
    selector: sanitizeSelector(pin.selector),
    tagName: sanitizeTagName(pin.tagName),
    domSnippet: sanitizeDomSnippet(pin.domSnippet),
    note: sanitizeNoteText(pin.note),
    url: sanitizeUrlText(pin.url),
  }));
}

export function getBrowserDomPins(): BrowserDomPin[] {
  const stored = getShared<BrowserDomPin[]>(BROWSER_ANNOTATOR_PINS_KEY);
  return Array.isArray(stored) ? stored : [];
}

export function setBrowserDomPins(pins: readonly BrowserDomPin[]): BrowserDomPin[] {
  const normalized = normalizePins(pins);
  setShared(BROWSER_ANNOTATOR_PINS_KEY, normalized, { persist: true });
  return normalized;
}

export function addBrowserDomPin(input: AddBrowserDomPinInput): BrowserDomPin {
  const existing = getBrowserDomPins();
  const nextPin: BrowserDomPin = {
    id: generatePinId(),
    number: existing.length + 1,
    xPct: clampPct(input.xPct),
    yPct: clampPct(input.yPct),
    selector: sanitizeSelector(input.selector),
    tagName: sanitizeTagName(input.tagName),
    domSnippet: sanitizeDomSnippet(input.domSnippet),
    intent: input.intent ?? 'fix',
    priority: input.priority ?? 'normal',
    note: sanitizeNoteText(input.note ?? ''),
    url: sanitizeUrlText(input.url ?? ''),
    createdAtMs: Date.now(),
  };
  const updated = setBrowserDomPins([...existing, nextPin]);
  return updated[updated.length - 1] ?? nextPin;
}

export function updateBrowserDomPin(
  id: string,
  patch: Partial<
    Pick<
      BrowserDomPin,
      'intent' | 'priority' | 'note' | 'selector' | 'tagName' | 'domSnippet' | 'xPct' | 'yPct'
    >
  >
): BrowserDomPin | null {
  const existing = getBrowserDomPins();
  let found: BrowserDomPin | null = null;
  const next = existing.map((pin) => {
    if (pin.id !== id) return pin;
    found = {
      ...pin,
      ...(patch.intent ? { intent: patch.intent } : {}),
      ...(patch.priority ? { priority: patch.priority } : {}),
      ...(patch.note !== undefined ? { note: sanitizeNoteText(patch.note) } : {}),
      ...(patch.selector !== undefined ? { selector: sanitizeSelector(patch.selector) } : {}),
      ...(patch.tagName !== undefined ? { tagName: sanitizeTagName(patch.tagName) } : {}),
      ...(patch.domSnippet !== undefined
        ? { domSnippet: sanitizeDomSnippet(patch.domSnippet) }
        : {}),
      ...(patch.xPct !== undefined ? { xPct: clampPct(patch.xPct) } : {}),
      ...(patch.yPct !== undefined ? { yPct: clampPct(patch.yPct) } : {}),
    };
    return found;
  });
  if (!found) return null;
  const saved = setBrowserDomPins(next);
  return saved.find((p) => p.id === id) ?? found;
}

export function removeBrowserDomPin(id: string): BrowserDomPin[] {
  const existing = getBrowserDomPins();
  return setBrowserDomPins(existing.filter((pin) => pin.id !== id));
}

export function clearBrowserDomPins(): void {
  setBrowserDomPins([]);
}

export function getBrowserAnnotatorMode(): BrowserAnnotatorMode {
  const raw = getShared<string>(BROWSER_ANNOTATOR_MODE_KEY);
  return raw === 'pick' || raw === 'notes' ? raw : 'idle';
}

export function setBrowserAnnotatorMode(mode: BrowserAnnotatorMode): void {
  setShared(BROWSER_ANNOTATOR_MODE_KEY, mode);
}

export function normalizeAgentInspectedBox(raw: unknown): AgentInspectedBox | null {
  if (!raw || typeof raw !== 'object') return null;
  const candidate = raw as Partial<AgentInspectedBox>;
  const selector = sanitizeSelector(candidate.selector);
  const label = sanitizeNoteText(candidate.label ?? selector).slice(0, 80) || selector;
  const agentName = sanitizeNoteText(candidate.agentName ?? 'Agent').slice(0, 48) || 'Agent';
  return {
    id:
      typeof candidate.id === 'string' && candidate.id.trim()
        ? candidate.id.trim().slice(0, 64)
        : `agent-box-${Date.now().toString(36)}`,
    selector,
    label,
    xPct: clampPct(candidate.xPct ?? 0),
    yPct: clampPct(candidate.yPct ?? 0),
    widthPct: Math.max(2, clampPct(candidate.widthPct ?? 18)),
    heightPct: Math.max(2, clampPct(candidate.heightPct ?? 10)),
    agentName,
    updatedAtMs:
      typeof candidate.updatedAtMs === 'number' && Number.isFinite(candidate.updatedAtMs)
        ? candidate.updatedAtMs
        : Date.now(),
  };
}

export function getAgentInspectedBox(): AgentInspectedBox | null {
  return getShared<AgentInspectedBox | null>(BROWSER_AGENT_INSPECTED_BOX_KEY) ?? null;
}

export function setAgentInspectedBox(box: Partial<AgentInspectedBox> | null): void {
  if (!box) {
    setShared(BROWSER_AGENT_INSPECTED_BOX_KEY, null);
    return;
  }
  const normalized = normalizeAgentInspectedBox(box);
  setShared(BROWSER_AGENT_INSPECTED_BOX_KEY, normalized);
}

export function getPickedBrowserElement(): PickedBrowserElement | null {
  return getShared<PickedBrowserElement | null>(BROWSER_ANNOTATOR_PICKED_ELEMENT_KEY) ?? null;
}

export function setPickedBrowserElement(element: Partial<PickedBrowserElement> | null): void {
  if (!element) {
    setShared(BROWSER_ANNOTATOR_PICKED_ELEMENT_KEY, null);
    return;
  }
  const normalized: PickedBrowserElement = {
    selector: sanitizeSelector(element.selector),
    tagName: sanitizeTagName(element.tagName),
    domSnippet: sanitizeDomSnippet(element.domSnippet),
    xPct: clampPct(element.xPct ?? 50),
    yPct: clampPct(element.yPct ?? 50),
    ...(typeof element.widthPx === 'number' && Number.isFinite(element.widthPx)
      ? { widthPx: Math.max(0, Math.round(element.widthPx)) }
      : {}),
    ...(typeof element.heightPx === 'number' && Number.isFinite(element.heightPx)
      ? { heightPx: Math.max(0, Math.round(element.heightPx)) }
      : {}),
    ...(element.url ? { url: sanitizeUrlText(element.url) } : {}),
    pickedAtMs:
      typeof element.pickedAtMs === 'number' && Number.isFinite(element.pickedAtMs)
        ? element.pickedAtMs
        : Date.now(),
  };
  setShared(BROWSER_ANNOTATOR_PICKED_ELEMENT_KEY, normalized);
}

const INTENT_LABELS: Record<BrowserPinIntent, string> = {
  fix: 'FIX',
  redesign: 'REDESIGN',
  question: 'QUESTION',
  a11y: 'A11Y',
};

const PRIORITY_LABELS: Record<BrowserPinPriority, string> = {
  high: 'HIGH',
  normal: 'NORMAL',
  low: 'LOW',
};

/**
 * Formats numbered browser DOM pins into a structured, agent-ready prompt
 * with sanitized CSS selectors, bounded DOM snippets (<= 400 chars), intent/priority
 * tags, and screenshot context metadata.
 */
export function formatBrowserAnnotationsPrompt({
  url,
  pins,
  screenshotAttached = false,
}: FormatBrowserAnnotationsPromptInput): string {
  const cleanUrl = sanitizeUrlText(url ?? pins[0]?.url ?? '');
  const lines: string[] = ['## Browser DOM Annotations'];

  if (cleanUrl) {
    lines.push(`Page: ${cleanUrl}`);
  }
  lines.push(
    `Pins: ${pins.length} | Screenshot: ${screenshotAttached ? 'attached' : 'not attached'}`
  );
  lines.push('');

  if (pins.length === 0) {
    lines.push('No DOM pins recorded.');
    return lines.join('\n');
  }

  pins.forEach((pin, idx) => {
    const pinNum = pin.number > 0 ? pin.number : idx + 1;
    const selector = sanitizeSelector(pin.selector);
    const tag = sanitizeTagName(pin.tagName);
    const snippet = sanitizeDomSnippet(pin.domSnippet, MAX_DOM_SNIPPET_CHARS);
    const note = sanitizeNoteText(pin.note);
    const intentTag = INTENT_LABELS[pin.intent] ?? 'FIX';
    const priorityTag = PRIORITY_LABELS[pin.priority] ?? 'NORMAL';

    lines.push(`### #${pinNum} [${intentTag} · ${priorityTag}]`);
    lines.push(
      `- Selector: \`${selector}\` (<${tag}> at ${clampPct(pin.xPct)}%, ${clampPct(pin.yPct)}%)`
    );
    lines.push(`- Note: ${note || 'Inspect this element and propose a targeted fix.'}`);
    if (snippet) {
      lines.push('- DOM:');
      lines.push('```html');
      lines.push(snippet);
      lines.push('```');
    }
    lines.push('');
  });

  lines.push('Address each numbered DOM annotation in priority order and explain the exact changes.');
  return lines.join('\n').trim();
}

export function formatPickedElementPrompt(
  element: PickedBrowserElement,
  url?: string
): string {
  const cleanUrl = sanitizeUrlText(url ?? element.url ?? '');
  const selector = sanitizeSelector(element.selector);
  const tag = sanitizeTagName(element.tagName);
  const snippet = sanitizeDomSnippet(element.domSnippet, MAX_DOM_SNIPPET_CHARS);
  const lines: string[] = ['## Picked Browser Element'];
  if (cleanUrl) lines.push(`Page: ${cleanUrl}`);
  const sizePart =
    element.widthPx !== undefined && element.heightPx !== undefined
      ? `, ${element.widthPx}x${element.heightPx}px`
      : '';
  lines.push(`- Selector: \`${selector}\` (<${tag}>${sizePart})`);
  if (snippet) {
    lines.push('- DOM:');
    lines.push('```html');
    lines.push(snippet);
    lines.push('```');
  }
  lines.push('Inspect this selected element in the codebase and prepare requested updates.');
  return lines.join('\n');
}

export function dispatchBrowserAnnotationsToAgent(
  input: DispatchBrowserAnnotationsInput
): { ok: boolean; text: string; pinCount: number } {
  const text = formatBrowserAnnotationsPrompt(input);
  if (input.pins.length === 0) {
    return { ok: false, text, pinCount: 0 };
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent(BROWSER_INSERT_PROMPT_EVENT, {
        detail: {
          text,
          source: 'browser-annotator',
          submit: Boolean(input.submit),
        },
      })
    );
  }
  return { ok: true, text, pinCount: input.pins.length };
}

export function dispatchPickedElementToAgent(input: {
  element: PickedBrowserElement;
  url?: string;
  submit?: boolean;
}): { ok: boolean; text: string } {
  const text = formatPickedElementPrompt(input.element, input.url);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent(BROWSER_INSERT_PROMPT_EVENT, {
        detail: {
          text,
          source: 'browser-annotator',
          submit: Boolean(input.submit),
        },
      })
    );
  }
  return { ok: true, text };
}

export function useBrowserDomPins(): readonly [
  readonly BrowserDomPin[],
  (next: readonly BrowserDomPin[]) => void,
] {
  const [pins] = useExtensionSharedState<readonly BrowserDomPin[]>(
    BROWSER_ANNOTATOR_PINS_KEY,
    EMPTY_PINS
  );
  const update = useCallback((next: readonly BrowserDomPin[]) => {
    setBrowserDomPins(next);
  }, []);
  return [Array.isArray(pins) ? pins : EMPTY_PINS, update] as const;
}

export function useBrowserAnnotatorMode(): readonly [
  BrowserAnnotatorMode,
  (next: BrowserAnnotatorMode) => void,
] {
  const [rawMode] = useExtensionSharedState<string>(BROWSER_ANNOTATOR_MODE_KEY, 'idle');
  const mode: BrowserAnnotatorMode =
    rawMode === 'pick' || rawMode === 'notes' ? rawMode : 'idle';
  const update = useCallback((next: BrowserAnnotatorMode) => {
    setBrowserAnnotatorMode(next);
  }, []);
  return [mode, update] as const;
}

export function useAgentInspectedBox(): AgentInspectedBox | null {
  const [box] = useExtensionSharedState<AgentInspectedBox | null>(
    BROWSER_AGENT_INSPECTED_BOX_KEY,
    null
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onHighlight = (event: Event) => {
      const detail = (event as CustomEvent<Partial<AgentInspectedBox> | null>).detail;
      setAgentInspectedBox(detail ?? null);
    };
    window.addEventListener(BROWSER_AGENT_HIGHLIGHT_EVENT, onHighlight);
    return () => {
      window.removeEventListener(BROWSER_AGENT_HIGHLIGHT_EVENT, onHighlight);
    };
  }, []);

  return box ?? null;
}

export function usePickedBrowserElement(): readonly [
  PickedBrowserElement | null,
  (next: Partial<PickedBrowserElement> | null) => void,
] {
  const [element] = useExtensionSharedState<PickedBrowserElement | null>(
    BROWSER_ANNOTATOR_PICKED_ELEMENT_KEY,
    null
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onPicked = (event: Event) => {
      const detail = (event as CustomEvent<Partial<PickedBrowserElement> | null>).detail;
      setPickedBrowserElement(detail ?? null);
    };
    window.addEventListener(BROWSER_ELEMENT_PICKED_EVENT, onPicked);
    return () => {
      window.removeEventListener(BROWSER_ELEMENT_PICKED_EVENT, onPicked);
    };
  }, []);

  const update = useCallback((next: Partial<PickedBrowserElement> | null) => {
    setPickedBrowserElement(next);
  }, []);

  return [element ?? null, update] as const;
}
