import { useCallback, useEffect, useSyncExternalStore } from 'react';
import type { BrowserSurfaceView } from '../../types';
import * as ipc from '../ipc';
import {
  MAX_GRAB_OUTER_HTML_CHARS, applyGrabToAnnotationState, clearAnnotationEntries,
  createDesignAnnotationState, normalizeElementGrab, removeAnnotationEntry,
  resolveDesignHotkey, serializeDesignAnnotationsPrompt, toggleAnnotationSelection,
  updateAnnotationEntry, type CdpElementGrabPayload, type DesignAnnotationEntry,
  type DesignAnnotationState, type DesignModeState, type RawCdpElementGrabInput,
} from './designGrabModel';
import {
  buildWebView2ProfileDescriptor, createProfileRegistry, registerCustomProfile,
  resolveProfileIdFromLegacy, selectActiveProfile,
} from './namedProfilesModel';
import {
  resolveLinkRoute, type LinkClickModifiers, type LinkOpenMode,
  type LinkRouteDecision, type RouterTabRecord,
} from './smartLinkRouter';

export type DesignGrabSource = 'cdp' | 'fallback';
export interface ActiveBrowserDesignTarget { surfaceId: string | null; url: string; }
export interface GrabElementOptions { shiftKey?: boolean; surfaceId?: string | null; url?: string; fallbackRect?: { left: number; top: number; width: number; height: number } | null; }
export interface GrabElementResult { grab: CdpElementGrabPayload; source: DesignGrabSource; entry: DesignAnnotationEntry; error?: string; }
export interface ActiveProfileSummary { profileId: string; label: string; incognito: boolean; persistent: boolean; }
export interface SmartNavigationResult { decision: LinkRouteDecision; reusedSurface: BrowserSurfaceView | null; }

const INSERT_PROMPT_EVENT = 'kite:insert-prompt';
const FALLBACK_SELECTOR = '[data-grab-fallback="detached-surface"]';
const CSS_KEBAB_TO_CAMEL: Record<string, string> = {
  'background-color': 'backgroundColor', 'font-size': 'fontSize', 'font-family': 'fontFamily',
  'font-weight': 'fontWeight', 'line-height': 'lineHeight', 'border-radius': 'borderRadius',
  'flex-direction': 'flexDirection', 'z-index': 'zIndex',
};
const GRAB_CSS_PROPS = [
  'display', 'position', 'color', 'background-color', 'font-size', 'font-family', 'font-weight',
  'line-height', 'padding', 'margin', 'border', 'border-radius', 'gap', 'flex-direction', 'opacity', 'z-index',
];

export function buildDesignGrabScript(point: { x: number; y: number }): string {
  const x = Number.isFinite(point.x) ? Math.round(point.x) : 0; const y = Number.isFinite(point.y) ? Math.round(point.y) : 0;
  return `(() => {
  const el = document.elementFromPoint(${x}, ${y}); if (!el || el.nodeType !== 1) return JSON.stringify(null);
  const norm = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
  const esc = (s) => (window.CSS && CSS.escape ? CSS.escape(s) : String(s).replace(/([^a-zA-Z0-9_-])/g, '\\\\$1'));
  const buildSel = (n) => {
    if (n.id) return '#' + esc(n.id);
    const tid = n.getAttribute && (n.getAttribute('data-testid') || n.getAttribute('data-test-id'));
    if (tid) return '[data-testid="' + String(tid).replace(/"/g, '\\\\"') + '"]';
    const parts = [];
    for (let cur = n; cur && cur.nodeType === 1 && parts.length < 5; cur = cur.parentElement) {
      let p = cur.tagName.toLowerCase(); if (cur.id) { parts.unshift('#' + esc(cur.id)); break; }
      const par = cur.parentElement;
      if (par) { const same = Array.from(par.children).filter((c) => c.tagName === cur.tagName); if (same.length > 1) p += ':nth-of-type(' + (same.indexOf(cur) + 1) + ')'; }
      parts.unshift(p);
    }
    return parts.join(' > ');
  };
  const ariaName = (n) => {
    const al = norm(n.getAttribute && n.getAttribute('aria-label')); if (al) return al;
    const lb = norm(n.getAttribute && n.getAttribute('aria-labelledby'));
    if (lb) { const j = norm(lb.split(/\\s+/).map((id) => { const r = document.getElementById(id); return r ? (r.innerText || r.textContent || '') : ''; }).join(' ')); if (j) return j; }
    for (const a of ['alt', 'title', 'placeholder']) { const v = norm(n.getAttribute && n.getAttribute(a)); if (v) return v; }
    return norm(n.innerText || n.textContent).slice(0, 160);
  };
  const path = [];
  for (let cur = el.parentElement; cur && cur.nodeType === 1 && path.length < 12; cur = cur.parentElement) {
    const role = norm(cur.getAttribute && cur.getAttribute('role'));
    path.unshift(cur.tagName.toLowerCase() + (cur.id ? '#' + cur.id : '') + (role ? '[role="' + role + '"]' : ''));
  }
  const readFiber = (n) => {
    const fk = Object.keys(n).find((k) => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$')); if (!fk) return null;
    for (let f = n[fk], cn = null, i = 0; i < 24 && f; i++, f = f.return) {
      if (!cn && f.type && typeof f.type !== 'string') cn = f.type.displayName || f.type.name || null;
      const s = f._debugSource;
      if (s && typeof s.fileName === 'string' && Number.isFinite(Number(s.lineNumber))) return { fileName: s.fileName, lineNumber: Math.max(1, Math.round(Number(s.lineNumber))), columnNumber: Number.isFinite(Number(s.columnNumber)) ? Math.max(1, Math.round(Number(s.columnNumber))) : null, componentName: cn };
    }
    return null;
  };
  const r = el.getBoundingClientRect(); const cs = window.getComputedStyle(el); const computedStyles = {};
  for (const prop of ${JSON.stringify(GRAB_CSS_PROPS)}) computedStyles[prop] = String(cs.getPropertyValue(prop) || '').trim();
  return JSON.stringify({ tag: el.tagName.toLowerCase(), selector: buildSel(el), accessibleName: ariaName(el), role: norm(el.getAttribute && el.getAttribute('role')) || null, ancestorPath: path, computedStyles, rect: { x: r.left, y: r.top, width: r.width, height: r.height }, reactSource: readFiber(el), text: norm(el.innerText || el.textContent).slice(0, 240), outerHtml: norm(el.outerHTML).slice(0, ${MAX_GRAB_OUTER_HTML_CHARS}), url: String(location.href || ''), title: String(document.title || ''), viewport: { width: window.innerWidth || 0, height: window.innerHeight || 0 }, clipScale: window.devicePixelRatio || 1 });
})()`;
}

function mapComputedStyles(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object') return {};
  const mapped: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) mapped[CSS_KEBAB_TO_CAMEL[k] ?? k] = v;
  return mapped;
}

export function normalizeCdpGrabResponse(
  raw: unknown,
  fallback: { x: number; y: number; url: string; fallbackRect?: GrabElementOptions['fallbackRect'] }
): { grab: CdpElementGrabPayload; source: DesignGrabSource } {
  let parsed: Record<string, unknown> | null = null;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed && trimmed !== 'null') {
      try {
        const candidate = JSON.parse(trimmed) as unknown;
        if (candidate && typeof candidate === 'object') parsed = candidate as Record<string, unknown>;
      } catch { parsed = null; }
    }
  } else if (raw && typeof raw === 'object') {
    parsed = raw as Record<string, unknown>;
  }

  if (parsed && typeof parsed.tag === 'string' && parsed.tag.trim()) {
    const rs = parsed.reactSource as Record<string, unknown> | null | undefined;
    const rawInput: RawCdpElementGrabInput = {
      url: typeof parsed.url === 'string' ? parsed.url : fallback.url, title: typeof parsed.title === 'string' ? parsed.title : '',
      tag: parsed.tag, selector: typeof parsed.selector === 'string' ? parsed.selector : undefined,
      text: typeof parsed.text === 'string' ? parsed.text : '', outerHtml: typeof parsed.outerHtml === 'string' ? parsed.outerHtml : '',
      rect: parsed.rect as RawCdpElementGrabInput['rect'], styles: mapComputedStyles(parsed.computedStyles ?? parsed.styles),
      ariaName: (typeof parsed.accessibleName === 'string' ? parsed.accessibleName : parsed.ariaName) as string | null | undefined,
      ariaRole: (typeof parsed.role === 'string' ? parsed.role : parsed.ariaRole) as string | null | undefined,
      ancestorPath: parsed.ancestorPath as string | string[] | null | undefined,
      reactSource: rs && typeof rs === 'object' ? { sourceFile: String(rs.fileName ?? rs.sourceFile ?? ''), line: Number(rs.lineNumber ?? rs.line ?? 0), column: rs.columnNumber != null || rs.column != null ? Number(rs.columnNumber ?? rs.column) : undefined, componentName: typeof rs.componentName === 'string' ? rs.componentName : undefined } : null,
      viewport: parsed.viewport as RawCdpElementGrabInput['viewport'], clipScale: typeof parsed.clipScale === 'number' ? parsed.clipScale : undefined,
      thumbnailDataUrl: typeof parsed.thumbnailDataUrl === 'string' ? parsed.thumbnailDataUrl : null,
    };
    return { grab: normalizeElementGrab(rawInput, `cdp-${Date.now().toString(36)}-${rawInput.tag ?? 'el'}`), source: 'cdp' };
  }

  const fbW = fallback.fallbackRect && fallback.fallbackRect.width > 0 ? fallback.fallbackRect.width : 1280;
  const fbH = fallback.fallbackRect && fallback.fallbackRect.height > 0 ? fallback.fallbackRect.height : 720;
  const grab = normalizeElementGrab({
    id: `fallback-${Math.round(fallback.x)}-${Math.round(fallback.y)}`,
    url: fallback.url, tag: 'element', selector: FALLBACK_SELECTOR,
    text: 'Detached preview surface (no live CDP target attached)',
    outerHtml: '<element data-grab-fallback="detached-surface">No live WebView2/CDP surface</element>',
    rect: { x: fallback.x, y: fallback.y, width: 1, height: 1 }, viewport: { width: fbW, height: fbH },
    ariaName: 'Detached preview surface', ariaRole: 'region',
  });
  return { grab, source: 'fallback' };
}

interface BridgeSnapshot {
  target: ActiveBrowserDesignTarget; state: DesignAnnotationState;
  lastGrabSource: DesignGrabSource | null; grabbing: boolean; grabError: string | null;
}

const createInitialSnapshot = (): BridgeSnapshot => ({
  target: { surfaceId: null, url: '' }, state: createDesignAnnotationState(),
  lastGrabSource: null, grabbing: false, grabError: null,
});
let snapshot: BridgeSnapshot = createInitialSnapshot();
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((fn) => fn());
const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
const getSnapshot = () => snapshot;

export function setActiveBrowserDesignTarget(target: ActiveBrowserDesignTarget): void {
  if (snapshot.target.surfaceId === target.surfaceId && snapshot.target.url === target.url) return;
  snapshot = { ...snapshot, target };
  notify();
}
export function resetDesignBridgeForTests(): void { snapshot = createInitialSnapshot(); notify(); }

async function runCdpGrabEval(surfaceId: string, point: { x: number; y: number }): Promise<{ ok: boolean; value?: unknown; error?: string }> {
  const isTauri = typeof ipc.isTauriEnvironment === 'function' && ipc.isTauriEnvironment();
  const evalFn = (ipc as Record<string, unknown>).browserAgentAction;
  if (!isTauri || typeof evalFn !== 'function') return { ok: false, error: 'cdp_detached' };
  try {
    const res = await (evalFn as (p: Record<string, unknown>) => Promise<Record<string, unknown>>)({
      action: 'eval', surfaceId, script: buildDesignGrabScript(point),
    });
    return res?.ok ? { ok: true, value: res.value } : { ok: false, error: typeof res?.error === 'string' ? res.error : 'eval_failed' };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'eval_error' };
  }
}

export function useBrowserDesignBridge(options: { surfaceId?: string | null; url?: string; enableHotkeys?: boolean; onModeChange?: (mode: DesignModeState) => void; } = {}) {
  const snap = useSyncExternalStore(subscribe, getSnapshot);
  const effectiveSurfaceId = options.surfaceId ?? snap.target.surfaceId;
  const effectiveUrl = options.url || snap.target.url;
  const setDesignMode = useCallback((nextMode: DesignModeState) => {
    snapshot = { ...snapshot, state: { ...snapshot.state, mode: nextMode, ...(nextMode === 'idle' ? { selectedIds: [] } : {}) } };
    notify(); options.onModeChange?.(nextMode);
  }, [options.onModeChange]);
  useEffect(() => {
    if (!options.enableHotkeys || typeof window === 'undefined') return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      const el = event.target as HTMLElement | null;
      const tr = resolveDesignHotkey(snapshot.state.mode, { key: event.key, ctrlKey: event.ctrlKey, metaKey: event.metaKey, altKey: event.altKey, targetTagName: el?.tagName ?? null, targetIsContentEditable: Boolean(el?.isContentEditable) });
      if (!tr.handled) return;
      event.preventDefault();
      snapshot = { ...snapshot, state: { ...snapshot.state, mode: tr.nextMode, selectedIds: tr.shouldClearSelection ? [] : snapshot.state.selectedIds } };
      notify(); options.onModeChange?.(tr.nextMode);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [options.enableHotkeys, options.onModeChange]);
  const grabElementAtPoint = useCallback(async (clientX: number, clientY: number, grabOpts: GrabElementOptions = {}): Promise<GrabElementResult> => {
    const sid = grabOpts.surfaceId ?? effectiveSurfaceId; const targetUrl = grabOpts.url ?? effectiveUrl;
    const localX = grabOpts.fallbackRect ? clientX - grabOpts.fallbackRect.left : clientX;
    const localY = grabOpts.fallbackRect ? clientY - grabOpts.fallbackRect.top : clientY;
    snapshot = { ...snapshot, grabbing: true, grabError: null }; notify();
    const evalRes = sid ? await runCdpGrabEval(sid, { x: localX, y: localY }) : { ok: false, error: 'cdp_detached' };
    const { grab, source } = normalizeCdpGrabResponse(evalRes.ok ? evalRes.value : null, { x: localX, y: localY, url: targetUrl, fallbackRect: grabOpts.fallbackRect });
    const nextState = applyGrabToAnnotationState(snapshot.state, grab, { shiftKey: grabOpts.shiftKey });
    const entry = nextState.entries.find((item) => item.id === grab.id) ?? nextState.entries[nextState.entries.length - 1]!;
    const grabError = evalRes.ok || evalRes.error === 'cdp_detached' ? null : (evalRes.error ?? null);
    snapshot = { ...snapshot, state: nextState, lastGrabSource: source, grabbing: false, grabError }; notify();
    return { grab, source, entry, ...(grabError ? { error: grabError } : {}) };
  }, [effectiveSurfaceId, effectiveUrl]);
  const selectAnnotation = useCallback((id: string, shiftKey: boolean) => { snapshot = { ...snapshot, state: toggleAnnotationSelection(snapshot.state, id, shiftKey) }; notify(); }, []);
  const updateAnnotation = useCallback((id: string, patch: Partial<Pick<DesignAnnotationEntry, 'note' | 'intent' | 'priority'>>) => { snapshot = { ...snapshot, state: updateAnnotationEntry(snapshot.state, id, patch) }; notify(); }, []);
  const removeAnnotation = useCallback((id: string) => { snapshot = { ...snapshot, state: removeAnnotationEntry(snapshot.state, id) }; notify(); }, []);
  const clearAnnotations = useCallback(() => { snapshot = { ...snapshot, state: clearAnnotationEntries(snapshot.state), lastGrabSource: null, grabError: null }; notify(); }, []);
  const formatPrompt = useCallback((selectedOnly = false) => serializeDesignAnnotationsPrompt({ url: effectiveUrl, entries: snapshot.state.entries, selectedIds: snapshot.state.selectedIds, selectedOnly }), [effectiveUrl]);
  const sendAnnotationsToChat = useCallback((selectedOnly = false) => {
    const text = formatPrompt(selectedOnly);
    if (!text || typeof window === 'undefined') return { ok: false, text };
    window.dispatchEvent(new CustomEvent(INSERT_PROMPT_EVENT, { detail: { text, source: 'browser-annotator', submit: true } }));
    return { ok: true, text };
  }, [formatPrompt]);
  return { designState: snap.state, entries: snap.state.entries, selectedIds: snap.state.selectedIds, mode: snap.state.mode, effectiveUrl, grabbing: snap.grabbing, lastGrabSource: snap.lastGrabSource, grabError: snap.grabError, grabElementAtPoint, selectAnnotation, updateAnnotation, removeAnnotation, clearAnnotations, setDesignMode, formatPrompt, sendAnnotationsToChat };
}

export function resolveSmartNavigation(
  rawUrl: string, surfaces: readonly BrowserSurfaceView[],
  options: { openLinksAs?: LinkOpenMode; modifiers?: LinkClickModifiers; activeSurfaceId?: string | null } = {}
): SmartNavigationResult {
  const tabs: RouterTabRecord[] = surfaces.map((s) => ({
    tabId: s.surfaceId, surfaceId: s.surfaceId, url: s.displayUrl, title: s.title,
    host: 'right-dock', active: s.surfaceId === options.activeSurfaceId, lastActiveAtMs: s.revision || 0,
  }));
  const trimmed = rawUrl.trim();
  const normalizedUrl = /^(https?|about|file|javascript|vbscript|data):/i.test(trimmed) ? trimmed : (trimmed ? `http://${trimmed}` : trimmed);
  const decision = resolveLinkRoute({ url: normalizedUrl, openLinksAs: options.openLinksAs ?? 'tab', tabs, modifiers: options.modifiers, preferredHost: 'right-dock' });
  const reusedSurface = decision.action === 'reuse' ? (surfaces.find((s) => s.surfaceId === decision.targetSurfaceId) ?? null) : null;
  return { decision, reusedSurface };
}

export function resolveActiveProfileSummary(surface: BrowserSurfaceView | null): ActiveProfileSummary {
  const profileIdRaw = (surface as (BrowserSurfaceView & { profileId?: string | null }) | null)?.profileId;
  const resolved = resolveProfileIdFromLegacy({ profileId: profileIdRaw, isolated: surface?.isolated });
  let registry = createProfileRegistry();
  const slug = resolved.ok ? resolved.slug : 'default';
  if (!registry.profiles.some((p) => p.profileId === slug)) {
    const added = registerCustomProfile(registry, { profileId: slug, label: slug });
    if (added.ok) registry = added.state;
  }
  registry = selectActiveProfile(registry, slug);
  const active = registry.profiles.find((p) => p.profileId === registry.activeProfileId) ?? registry.profiles[0]!;
  const descriptor = buildWebView2ProfileDescriptor(active);
  return { profileId: descriptor.profileId, label: active.label, incognito: descriptor.incognito, persistent: descriptor.persistent };
}
