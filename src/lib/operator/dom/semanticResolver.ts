// Kite Code — In-App Semantic DOM/ARIA Resolver
// Resolves and safely interacts with visible controls inside Kite's live React DOM
// using semantic ARIA/text/testId matching — zero screenshots, zero OS accessibility permissions.

import { showStageAnnotation } from '../context/stageOverlayStore';

export type SemanticControlRole =
  | 'button'
  | 'link'
  | 'input'
  | 'checkbox'
  | 'switch'
  | 'tab'
  | 'menuitem'
  | 'option'
  | 'combobox'
  | 'slider'
  | 'control';

export type UiDomAction = 'click' | 'toggle' | 'focus' | 'fill';

export interface ResolvedDomElementSummary {
  ref: string;
  index: number;
  role: SemanticControlRole;
  label: string;
  testId: string | null;
  checked?: boolean;
  disabled: boolean;
  destructive: boolean;
  valuePreview?: string;
  rect: { x: number; y: number; width: number; height: number };
}

export interface CollectedDomElement extends ResolvedDomElementSummary {
  element: HTMLElement;
}

export interface ResolveTargetMatch {
  match: CollectedDomElement;
  score: number;
  via: 'ref' | 'testid' | 'semantic';
}

export interface ResolveTargetResult {
  matched: ResolveTargetMatch | null;
  candidates: ResolvedDomElementSummary[];
  reason?: 'not_found' | 'ambiguous';
}

export interface InteractDomResult {
  ok: boolean;
  ref?: string;
  label?: string;
  role?: SemanticControlRole;
  action: UiDomAction;
  requiresConfirmation?: boolean;
  error?: string;
  summaryEs: string;
  spokenSummaryEs: string;
  candidates?: ResolvedDomElementSummary[];
}

const INTERACTIVE_SELECTOR = [
  'button',
  'a[href]',
  'input',
  'textarea',
  'select',
  '[role="button"]',
  '[role="checkbox"]',
  '[role="switch"]',
  '[role="tab"]',
  '[role="menuitem"]',
  '[role="option"]',
  '[role="textbox"]',
  '[role="combobox"]',
  '[role="slider"]',
  '[role="link"]',
  '[role="radio"]',
].join(',');

const SENSITIVE_AUTOCOMPLETE_RE =
  /\b(current-password|new-password|one-time-code|cc-number|cc-csc|password)\b/i;

const SENSITIVE_LABEL_RE =
  /\b(api[\s_-]?key|secret|password|contrase(?:n|ñ)a|token[\s_-]?secreto|clave\s+privada|passphrase)\b/i;

const DESTRUCTIVE_LABEL_RE =
  /\b(delete|remove|erase|purge|revoke|reset|destroy|kill|terminate|sign\s*out|log\s*out|disconnect|clear\s+all|eliminar|borrar|quitar\s+todo|revocar|restablecer|cerrar\s+sesi(?:o|ó)n|desconectar)\b/i;

const ROLE_SYNONYMS: Record<string, SemanticControlRole[]> = {
  button: ['button'],
  boton: ['button'],
  btn: ['button'],
  link: ['link'],
  enlace: ['link'],
  vinculo: ['link'],
  input: ['input', 'combobox'],
  campo: ['input', 'combobox'],
  field: ['input', 'combobox'],
  textbox: ['input'],
  search: ['input'],
  buscador: ['input'],
  busqueda: ['input'],
  checkbox: ['checkbox'],
  casilla: ['checkbox'],
  switch: ['switch', 'checkbox'],
  toggle: ['switch', 'checkbox'],
  interruptor: ['switch', 'checkbox'],
  tab: ['tab'],
  pestana: ['tab'],
  menu: ['menuitem', 'button'],
  option: ['option', 'menuitem'],
  opcion: ['option', 'menuitem'],
  select: ['combobox'],
  selector: ['combobox'],
  slider: ['slider'],
  deslizador: ['slider'],
};

const ORDINAL_MAP: Record<string, number> = {
  first: 1,
  '1st': 1,
  primero: 1,
  primera: 1,
  primer: 1,
  second: 2,
  '2nd': 2,
  segundo: 2,
  segunda: 2,
  third: 3,
  '3rd': 3,
  tercero: 3,
  tercera: 3,
  tercer: 3,
  fourth: 4,
  '4th': 4,
  cuarto: 4,
  cuarta: 4,
  fifth: 5,
  '5th': 5,
  quinto: 5,
  quinta: 5,
  last: -1,
  ultimo: -1,
  ultima: -1,
};

const STOP_WORDS = new Set([
  'the',
  'a',
  'an',
  'el',
  'la',
  'los',
  'las',
  'un',
  'una',
  'de',
  'del',
  'en',
  'por',
  'para',
  'con',
  'al',
  'to',
  'of',
  'on',
  'in',
  'at',
  'click',
  'press',
  'tap',
  'haz',
  'clic',
  'pulsa',
  'presiona',
  'abre',
  'activa',
  'desactiva',
  'enfoca',
  'muestra',
  'senalame',
  'senala',
  'indica',
  'donde',
  'esta',
]);

export function normalizeSemanticText(raw: string): string {
  return (raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9#_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenizeSemantic(raw: string): string[] {
  const norm = normalizeSemanticText(raw);
  if (!norm) return [];
  return norm
    .split(' ')
    .filter(Boolean)
    .map((tok) => (tok.length > 4 && tok.endsWith('s') && !tok.endsWith('ss') ? tok.slice(0, -1) : tok));
}

export function isSensitiveDomElement(el: Element): boolean {
  if (!(el instanceof HTMLElement)) return true;
  if (el.closest('[data-argos-overlay="true"], [data-argos-ignore="true"], [data-sensitive="true"]')) {
    return true;
  }
  if (el instanceof HTMLInputElement) {
    const inputType = (el.type || '').toLowerCase();
    if (inputType === 'password' || inputType === 'hidden') {
      return true;
    }
    const auto = el.getAttribute('autocomplete') || '';
    if (SENSITIVE_AUTOCOMPLETE_RE.test(auto)) {
      return true;
    }
    const nameOrId = `${el.name || ''} ${el.id || ''} ${el.getAttribute('aria-label') || ''} ${el.placeholder || ''}`;
    if (SENSITIVE_LABEL_RE.test(nameOrId)) {
      return true;
    }
  }
  if (el instanceof HTMLTextAreaElement) {
    const nameOrId = `${el.name || ''} ${el.id || ''} ${el.getAttribute('aria-label') || ''} ${el.placeholder || ''}`;
    if (SENSITIVE_LABEL_RE.test(nameOrId)) {
      return true;
    }
  }
  return false;
}

function resolveElementRole(el: HTMLElement): SemanticControlRole {
  const explicit = (el.getAttribute('role') || '').trim().toLowerCase();
  if (explicit === 'button') return 'button';
  if (explicit === 'link') return 'link';
  if (explicit === 'checkbox' || explicit === 'radio') return 'checkbox';
  if (explicit === 'switch') return 'switch';
  if (explicit === 'tab') return 'tab';
  if (explicit === 'menuitem') return 'menuitem';
  if (explicit === 'option') return 'option';
  if (explicit === 'combobox') return 'combobox';
  if (explicit === 'slider') return 'slider';
  if (explicit === 'textbox' || explicit === 'searchbox') return 'input';

  const tag = el.tagName.toLowerCase();
  if (tag === 'button') return 'button';
  if (tag === 'a') return 'link';
  if (tag === 'textarea') return 'input';
  if (tag === 'select') return 'combobox';
  if (tag === 'input') {
    const inputType = ((el as HTMLInputElement).type || 'text').toLowerCase();
    if (inputType === 'checkbox' || inputType === 'radio') return 'checkbox';
    if (inputType === 'range') return 'slider';
    if (inputType === 'submit' || inputType === 'button' || inputType === 'reset') return 'button';
    return 'input';
  }
  return 'control';
}

function readAssociatedLabelText(el: HTMLElement): string {
  const ariaLabel = el.getAttribute('aria-label')?.trim();
  if (ariaLabel) return ariaLabel;

  const labelledBy = el.getAttribute('aria-labelledby')?.trim();
  if (labelledBy && typeof document !== 'undefined') {
    const parts = labelledBy
      .split(/\s+/)
      .map((id) => document.getElementById(id)?.textContent?.trim() || '')
      .filter(Boolean);
    if (parts.length > 0) return parts.join(' ');
  }

  if (el.id && typeof document !== 'undefined') {
    try {
      const labelEl = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
      const text = labelEl?.textContent?.trim();
      if (text) return text;
    } catch {
      // Ignore CSS.escape fallback errors in minimal DOM mocks
    }
  }

  const wrappingLabel = el.closest('label');
  if (wrappingLabel) {
    const cloneText = wrappingLabel.textContent?.trim();
    if (cloneText) return cloneText;
  }

  const title = el.getAttribute('title')?.trim();
  if (title) return title;

  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    const placeholder = el.placeholder?.trim();
    if (placeholder) return placeholder;
  }

  const innerText = (el.textContent || '').replace(/\s+/g, ' ').trim();
  if (innerText) return innerText;

  return el.getAttribute('data-testid')?.trim() || '';
}

function isElementVisible(el: HTMLElement): {
  visible: boolean;
  rect: { x: number; y: number; width: number; height: number };
} {
  if (!el.isConnected) {
    return { visible: false, rect: { x: 0, y: 0, width: 0, height: 0 } };
  }
  if (el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true') {
    return { visible: false, rect: { x: 0, y: 0, width: 0, height: 0 } };
  }
  if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
    const style = window.getComputedStyle(el);
    if (
      style.display === 'none' ||
      style.visibility === 'hidden' ||
      style.pointerEvents === 'none' ||
      Number.parseFloat(style.opacity || '1') === 0
    ) {
      return { visible: false, rect: { x: 0, y: 0, width: 0, height: 0 } };
    }
  }
  const rawRect = el.getBoundingClientRect();
  const rect = {
    x: Math.round(rawRect.left),
    y: Math.round(rawRect.top),
    width: Math.round(rawRect.width),
    height: Math.round(rawRect.height),
  };
  if (rect.width <= 0 || rect.height <= 0) {
    return { visible: false, rect };
  }
  if (typeof window !== 'undefined' && window.innerWidth > 0 && window.innerHeight > 0) {
    const outside =
      rect.x + rect.width < 0 ||
      rect.y + rect.height < 0 ||
      rect.x > window.innerWidth ||
      rect.y > window.innerHeight;
    if (outside) {
      return { visible: false, rect };
    }
  }
  return { visible: true, rect };
}

function isElementDisabled(el: HTMLElement): boolean {
  if ('disabled' in el && Boolean((el as HTMLButtonElement).disabled)) {
    return true;
  }
  return el.getAttribute('aria-disabled') === 'true';
}

function readCheckedState(el: HTMLElement): boolean | undefined {
  if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) {
    return el.checked;
  }
  const ariaChecked = el.getAttribute('aria-checked');
  if (ariaChecked === 'true') return true;
  if (ariaChecked === 'false') return false;
  const ariaPressed = el.getAttribute('aria-pressed');
  if (ariaPressed === 'true') return true;
  if (ariaPressed === 'false') return false;
  return undefined;
}

function readSafeValuePreview(el: HTMLElement): string | undefined {
  if (isSensitiveDomElement(el)) return undefined;
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    const v = el.value.trim();
    return v ? v.slice(0, 60) : undefined;
  }
  if (el instanceof HTMLSelectElement) {
    const opt = el.options[el.selectedIndex];
    const v = (opt?.text || el.value || '').trim();
    return v ? v.slice(0, 60) : undefined;
  }
  return undefined;
}

export function isDestructiveControlLabel(label: string, testId?: string | null): boolean {
  const combined = `${label || ''} ${testId || ''}`;
  return DESTRUCTIVE_LABEL_RE.test(combined);
}

export function stripElementRef(item: CollectedDomElement): ResolvedDomElementSummary {
  const { element: _unused, ...summary } = item;
  return summary;
}

export function collectVisibleInteractiveElements(options?: {
  root?: ParentNode | null;
  limit?: number;
}): CollectedDomElement[] {
  if (typeof document === 'undefined') return [];
  const root = options?.root ?? document.body;
  if (!root) return [];
  const limit = Math.max(1, Math.min(80, options?.limit ?? 60));

  const seen = new Set<HTMLElement>();
  const rawNodes = Array.from(root.querySelectorAll(INTERACTIVE_SELECTOR));
  const collected: CollectedDomElement[] = [];

  for (const node of rawNodes) {
    if (!(node instanceof HTMLElement) || seen.has(node)) continue;
    seen.add(node);
    if (isSensitiveDomElement(node)) continue;

    const { visible, rect } = isElementVisible(node);
    if (!visible) continue;

    const label = readAssociatedLabelText(node).slice(0, 120);
    const testId = node.getAttribute('data-testid')?.trim() || null;
    if (!label && !testId) continue;

    const role = resolveElementRole(node);
    const disabled = isElementDisabled(node);
    const checked = readCheckedState(node);
    const valuePreview = readSafeValuePreview(node);
    const destructive = isDestructiveControlLabel(label, testId);

    collected.push({
      ref: '',
      index: 0,
      role,
      label: label || testId || role,
      testId,
      ...(checked !== undefined ? { checked } : {}),
      disabled,
      destructive,
      ...(valuePreview ? { valuePreview } : {}),
      rect,
      element: node,
    });
  }

  // Stable top-to-bottom, left-to-right reading order
  collected.sort((a, b) => {
    const rowDiff = Math.round(a.rect.y / 10) - Math.round(b.rect.y / 10);
    if (rowDiff !== 0) return rowDiff;
    return a.rect.x - b.rect.x;
  });

  const sliced = collected.slice(0, limit);
  for (let i = 0; i < sliced.length; i += 1) {
    sliced[i].index = i + 1;
    sliced[i].ref = `#${i + 1}`;
  }
  return sliced;
}

function scoreElementAgainstQuery(
  contentTokens: string[],
  wantedRoles: Set<SemanticControlRole> | null,
  item: CollectedDomElement
): number {
  const haystack = `${item.label} ${item.testId || ''}`;
  const itemTokens = new Set(tokenizeSemantic(haystack));
  const normLabel = normalizeSemanticText(item.label);
  const normQuery = contentTokens.join(' ');

  let score = 0;
  if (contentTokens.length === 0) {
    score = wantedRoles && wantedRoles.has(item.role) ? 0.65 : 0;
  } else {
    if (normQuery && normLabel === normQuery) {
      score = 1.0;
    } else if (normQuery && normLabel.includes(normQuery)) {
      score = 0.88;
    } else {
      let hits = 0;
      for (const tok of contentTokens) {
        if (itemTokens.has(tok)) {
          hits += 1;
        } else {
          for (const candidateTok of itemTokens) {
            if (
              candidateTok.length > 2 &&
              tok.length > 2 &&
              (candidateTok.startsWith(tok) || tok.startsWith(candidateTok))
            ) {
              hits += 0.8;
              break;
            }
          }
        }
      }
      score = hits / contentTokens.length;
    }
  }

  if (wantedRoles) {
    score = wantedRoles.has(item.role) ? Math.min(1, score + 0.22) : score * 0.6;
  }
  if (item.disabled) {
    score *= 0.7;
  }
  return Math.min(1, score);
}

export function resolveUiElementTarget(
  rawQuery: string,
  elements: CollectedDomElement[]
): ResolveTargetResult {
  const query = (rawQuery || '').trim();
  if (!query || elements.length === 0) {
    return { matched: null, candidates: [], reason: 'not_found' };
  }

  // 1. Direct #N ref match
  const refMatch = /^#?(\d+)$/.exec(query);
  if (refMatch) {
    const idx = Number.parseInt(refMatch[1], 10);
    const found = elements.find((e) => e.index === idx);
    if (found) {
      return {
        matched: { match: found, score: 1, via: 'ref' },
        candidates: [stripElementRef(found)],
      };
    }
    return { matched: null, candidates: [], reason: 'not_found' };
  }

  // 2. Exact data-testid match
  const exactTestId = elements.find(
    (e) => e.testId && e.testId.toLowerCase() === query.toLowerCase()
  );
  if (exactTestId) {
    return {
      matched: { match: exactTestId, score: 1, via: 'testid' },
      candidates: [stripElementRef(exactTestId)],
    };
  }

  // 3. Semantic role + ordinal + fuzzy token scoring
  const tokens = tokenizeSemantic(query);
  let ordinal: number | null = null;
  let wantedRoles: Set<SemanticControlRole> | null = null;
  const contentTokens: string[] = [];

  for (const tok of tokens) {
    if (ordinal === null && Object.prototype.hasOwnProperty.call(ORDINAL_MAP, tok)) {
      ordinal = ORDINAL_MAP[tok];
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(ROLE_SYNONYMS, tok)) {
      if (!wantedRoles) wantedRoles = new Set<SemanticControlRole>();
      for (const role of ROLE_SYNONYMS[tok]) {
        wantedRoles.add(role);
      }
      continue;
    }
    if (!STOP_WORDS.has(tok)) {
      contentTokens.push(tok);
    }
  }

  const scored = elements
    .map((item) => ({
      item,
      score: scoreElementAgainstQuery(contentTokens, wantedRoles, item),
    }))
    .filter((entry) => entry.score >= 0.45)
    .sort((a, b) => b.score - a.score || a.item.index - b.item.index);

  if (scored.length === 0) {
    return { matched: null, candidates: [], reason: 'not_found' };
  }

  if (ordinal !== null) {
    const topScore = scored[0].score;
    const band = scored
      .filter((entry) => entry.score >= Math.max(0.45, topScore - 0.2))
      .map((entry) => entry.item)
      .sort((a, b) => a.index - b.index);
    const chosen = ordinal === -1 ? band[band.length - 1] : band[ordinal - 1];
    if (!chosen) {
      return {
        matched: null,
        candidates: band.slice(0, 5).map(stripElementRef),
        reason: 'not_found',
      };
    }
    return {
      matched: { match: chosen, score: topScore, via: 'semantic' },
      candidates: band.slice(0, 5).map(stripElementRef),
    };
  }

  const best = scored[0];
  const runnerUp = scored[1];
  if (runnerUp && best.score < 0.95 && best.score - runnerUp.score < 0.12) {
    return {
      matched: null,
      candidates: scored.slice(0, 4).map((entry) => stripElementRef(entry.item)),
      reason: 'ambiguous',
    };
  }

  return {
    matched: { match: best.item, score: best.score, via: 'semantic' },
    candidates: scored.slice(0, 4).map((entry) => stripElementRef(entry.item)),
  };
}

function setReactCompatibleInputValue(
  el: HTMLInputElement | HTMLTextAreaElement,
  nextValue: string
): void {
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
  if (descriptor?.set) {
    descriptor.set.call(el, nextValue);
  } else {
    el.value = nextValue;
  }
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

export function formatElementTableDigest(
  elements: ResolvedDomElementSummary[],
  maxItems: number = 25
): string {
  if (elements.length === 0) return 'Sin controles interactivos visibles.';
  return elements
    .slice(0, maxItems)
    .map((el) => {
      const stateBits: string[] = [];
      if (el.checked !== undefined) stateBits.push(el.checked ? 'on' : 'off');
      if (el.disabled) stateBits.push('disabled');
      if (el.valuePreview) stateBits.push(`="${el.valuePreview}"`);
      const suffix = stateBits.length > 0 ? ` (${stateBits.join(', ')})` : '';
      return `${el.ref} [${el.role}] ${el.label}${suffix}`;
    })
    .join('\n');
}

export function guideUiElement(options: {
  target: string;
  label?: string;
  style?: 'highlight' | 'arrow' | 'label';
  ttlMs?: number;
  root?: ParentNode | null;
}): {
  ok: boolean;
  ref?: string;
  label?: string;
  rect?: { x: number; y: number; width: number; height: number };
  summaryEs: string;
  spokenSummaryEs: string;
  candidates?: ResolvedDomElementSummary[];
  error?: string;
} {
  const elements = collectVisibleInteractiveElements({ root: options.root });
  const resolved = resolveUiElementTarget(options.target, elements);
  if (!resolved.matched) {
    const isAmbiguous = resolved.reason === 'ambiguous';
    const names = resolved.candidates.map((c) => `${c.ref} ${c.label}`).join(', ');
    const msg = isAmbiguous
      ? `Hay varios controles que coinciden con "${options.target}": ${names}. Indica cuál prefieres.`
      : `No encontré en pantalla ningún control visible para "${options.target}".`;
    return {
      ok: false,
      error: isAmbiguous ? 'ambiguous_ui_element' : 'ui_element_not_found',
      summaryEs: msg,
      spokenSummaryEs: msg,
      candidates: resolved.candidates,
    };
  }

  const target = resolved.matched.match;
  const fresh = isElementVisible(target.element);
  if (!fresh.visible) {
    const msg = `El control "${target.label}" ya no está visible en pantalla.`;
    return {
      ok: false,
      error: 'ui_element_not_visible',
      summaryEs: msg,
      spokenSummaryEs: msg,
    };
  }

  showStageAnnotation({
    style: options.style ?? 'arrow',
    rect: fresh.rect,
    label: options.label?.trim() || target.label,
    targetTestId: target.testId,
    ttlMs: options.ttlMs ?? 6000,
    replaceExisting: true,
  });

  const summary = `Señalé "${target.label}" (${target.ref}) en pantalla.`;
  return {
    ok: true,
    ref: target.ref,
    label: target.label,
    rect: fresh.rect,
    summaryEs: summary,
    spokenSummaryEs: `Te marqué ${target.label} en pantalla.`,
  };
}

export function interactWithUiElement(options: {
  target: string;
  action: UiDomAction;
  text?: string;
  confirmed?: boolean;
  root?: ParentNode | null;
}): InteractDomResult {
  const elements = collectVisibleInteractiveElements({ root: options.root });
  const resolved = resolveUiElementTarget(options.target, elements);
  if (!resolved.matched) {
    const isAmbiguous = resolved.reason === 'ambiguous';
    const names = resolved.candidates.map((c) => `${c.ref} ${c.label}`).join(', ');
    const msg = isAmbiguous
      ? `Hay varios controles para "${options.target}": ${names}. Indica el número o el nombre exacto.`
      : `No encontré en pantalla ningún control visible para "${options.target}".`;
    return {
      ok: false,
      action: options.action,
      error: isAmbiguous ? 'ambiguous_ui_element' : 'ui_element_not_found',
      summaryEs: msg,
      spokenSummaryEs: msg,
      candidates: resolved.candidates,
    };
  }

  const target = resolved.matched.match;
  const el = target.element;

  // Re-verify safety, connectivity, visibility, and enabled state right before acting.
  if (isSensitiveDomElement(el)) {
    const msg = `Bloqueado por seguridad: "${target.label}" es un campo sensible o de credenciales.`;
    return {
      ok: false,
      ref: target.ref,
      label: target.label,
      role: target.role,
      action: options.action,
      error: 'sensitive_element_blocked',
      summaryEs: msg,
      spokenSummaryEs: 'Por seguridad no interactúo con campos de contraseñas o claves.',
    };
  }

  const fresh = isElementVisible(el);
  if (!fresh.visible) {
    const msg = `El control "${target.label}" cambió o desapareció antes de actuar.`;
    return {
      ok: false,
      ref: target.ref,
      label: target.label,
      role: target.role,
      action: options.action,
      error: 'ui_element_stale',
      summaryEs: msg,
      spokenSummaryEs: msg,
    };
  }

  if (isElementDisabled(el)) {
    const msg = `El control "${target.label}" está deshabilitado.`;
    return {
      ok: false,
      ref: target.ref,
      label: target.label,
      role: target.role,
      action: options.action,
      error: 'ui_element_disabled',
      summaryEs: msg,
      spokenSummaryEs: msg,
    };
  }

  if (target.destructive && !options.confirmed) {
    showStageAnnotation({
      style: 'confirm',
      rect: fresh.rect,
      label: `¿Confirmar "${target.label}"?`,
      targetTestId: target.testId,
      ttlMs: 12_000,
      replaceExisting: true,
      confirmLabel: 'Confirmar',
      cancelLabel: 'Cancelar',
      onConfirm: () => {
        interactWithUiElement({
          ...options,
          confirmed: true,
        });
      },
    });
    const msg = `La acción sobre "${target.label}" parece destructiva. Confirma en pantalla o di "confirmar" para ejecutarla.`;
    return {
      ok: false,
      ref: target.ref,
      label: target.label,
      role: target.role,
      action: options.action,
      requiresConfirmation: true,
      error: 'confirmation_required',
      summaryEs: msg,
      spokenSummaryEs: `Necesito tu confirmación antes de pulsar ${target.label}.`,
    };
  }

  if (options.action === 'fill') {
    if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) {
      const msg = `"${target.label}" no es un campo de texto editable.`;
      return {
        ok: false,
        ref: target.ref,
        label: target.label,
        role: target.role,
        action: options.action,
        error: 'not_fillable_element',
        summaryEs: msg,
        spokenSummaryEs: msg,
      };
    }
    el.focus();
    setReactCompatibleInputValue(el, options.text ?? '');
  } else if (options.action === 'focus') {
    el.focus();
  } else {
    // click or toggle
    el.focus();
    el.click();
  }

  showStageAnnotation({
    style: 'highlight',
    rect: fresh.rect,
    label: target.label,
    targetTestId: target.testId,
    ttlMs: 1600,
    replaceExisting: true,
  });

  const verbEs =
    options.action === 'fill'
      ? 'Completé'
      : options.action === 'focus'
        ? 'Enfoqué'
        : options.action === 'toggle'
          ? 'Cambié'
          : 'Pulsé';
  const summary = `${verbEs} "${target.label}" (${target.ref}).`;
  return {
    ok: true,
    ref: target.ref,
    label: target.label,
    role: target.role,
    action: options.action,
    summaryEs: summary,
    spokenSummaryEs: `${verbEs} ${target.label}.`,
  };
}
