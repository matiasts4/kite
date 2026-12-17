import { beforeEach, describe, expect, it, vi } from 'vitest';
import browserAnnotatorManifest from '../../../../template-packs/mods/browser-annotator/mod.json';
import {
  SHARED_KEY_RE,
  getShared,
  resetExtensionSharedBusForTests,
} from '../../../lib/extensions/extensionSharedBus';
import { validateModManifest } from '../../../lib/mods/modSchema';
import {
  BROWSER_AGENT_INSPECTED_BOX_KEY,
  BROWSER_ANNOTATOR_MODE_KEY,
  BROWSER_ANNOTATOR_PICKED_ELEMENT_KEY,
  BROWSER_ANNOTATOR_PINS_KEY,
  BROWSER_INSERT_PROMPT_EVENT,
  MAX_DOM_SNIPPET_CHARS,
  addBrowserDomPin,
  clearBrowserDomPins,
  dispatchBrowserAnnotationsToAgent,
  formatBrowserAnnotationsPrompt,
  getAgentInspectedBox,
  getBrowserDomPins,
  removeBrowserDomPin,
  sanitizeDomSnippet,
  setAgentInspectedBox,
  setBrowserAnnotatorMode,
  updateBrowserDomPin,
} from './browserDomAnnotatorStore';

describe('browserDomAnnotatorStore', () => {
  beforeEach(() => {
    resetExtensionSharedBusForTests();
  });

  it('uses strictly lowercase extensionSharedBus keys', () => {
    for (const key of [
      BROWSER_ANNOTATOR_PINS_KEY,
      BROWSER_AGENT_INSPECTED_BOX_KEY,
      BROWSER_ANNOTATOR_MODE_KEY,
      BROWSER_ANNOTATOR_PICKED_ELEMENT_KEY,
    ]) {
      expect(key).toBe(key.toLowerCase());
      expect(SHARED_KEY_RE.test(key)).toBe(true);
    }
  });

  it('adds, updates, deletes, and renumbers pins consistently on the shared bus', () => {
    const p1 = addBrowserDomPin({
      xPct: 20,
      yPct: 30,
      selector: 'header > button.cta',
      tagName: 'BUTTON',
      domSnippet: '<button class="cta">Sign up</button>',
      intent: 'fix',
      priority: 'high',
      note: 'Alignment is off by 4px',
      url: 'http://localhost:5173/pricing',
    });
    const p2 = addBrowserDomPin({
      xPct: 65,
      yPct: 50,
      selector: 'section.hero h1',
      tagName: 'h1',
      domSnippet: '<h1>Ship faster</h1>',
      intent: 'redesign',
      priority: 'normal',
      note: 'Increase contrast',
      url: 'http://localhost:5173/pricing',
    });

    expect(p1.number).toBe(1);
    expect(p1.tagName).toBe('button');
    expect(p2.number).toBe(2);
    expect(getShared(BROWSER_ANNOTATOR_PINS_KEY)).toHaveLength(2);

    const updated = updateBrowserDomPin(p2.id, { intent: 'a11y', priority: 'high', note: 'WCAG AA contrast' });
    expect(updated?.intent).toBe('a11y');
    expect(updated?.priority).toBe('high');
    expect(updated?.note).toBe('WCAG AA contrast');

    const remaining = removeBrowserDomPin(p1.id);
    expect(remaining).toHaveLength(1);
    expect(remaining[0]?.id).toBe(p2.id);
    expect(remaining[0]?.number).toBe(1);

    clearBrowserDomPins();
    expect(getBrowserDomPins()).toHaveLength(0);
  });

  it('sanitizes DOM snippets by stripping scripts, handlers, control chars, and capping at 400 chars', () => {
    const malicious =
      '<div onclick="alert(1)" href="javascript:evil()">\x00Hello<script>fetch("http://bad")</script><style>body{}</style> World</div>';
    const sanitized = sanitizeDomSnippet(malicious);

    expect(sanitized).not.toMatch(/<script/i);
    expect(sanitized).not.toMatch(/<style/i);
    expect(sanitized).not.toMatch(/onclick/i);
    expect(sanitized).not.toMatch(/javascript:/i);
    expect(sanitized).not.toContain('\x00');
    expect(sanitized).toContain('Hello');
    expect(sanitized).toContain('World');

    const longHtml = `<div>${'a'.repeat(700)}</div>`;
    const capped = sanitizeDomSnippet(longHtml);
    expect(capped.length).toBeLessThanOrEqual(MAX_DOM_SNIPPET_CHARS);
    expect(capped.endsWith('...')).toBe(true);
  });

  it('formats structured annotations prompt and dispatches kite:insert-prompt', () => {
    const pin = addBrowserDomPin({
      xPct: 42.5,
      yPct: 18,
      selector: '#checkout-btn',
      tagName: 'button',
      domSnippet: '<button id="checkout-btn"><script>bad()</script>Pay</button>',
      intent: 'fix',
      priority: 'high',
      note: 'Button overlaps price tag on narrow viewports',
      url: 'http://localhost:5173/cart',
    });

    const prompt = formatBrowserAnnotationsPrompt({
      url: 'http://localhost:5173/cart',
      pins: [pin],
      screenshotAttached: true,
    });

    expect(prompt).toContain('## Browser DOM Annotations');
    expect(prompt).toContain('Page: http://localhost:5173/cart');
    expect(prompt).toContain('Screenshot: attached');
    expect(prompt).toContain('### #1 [FIX · HIGH]');
    expect(prompt).toContain('`#checkout-btn`');
    expect(prompt).toContain('Button overlaps price tag on narrow viewports');
    expect(prompt).not.toContain('<script>');

    const listener = vi.fn();
    window.addEventListener(BROWSER_INSERT_PROMPT_EVENT, listener);
    try {
      const res = dispatchBrowserAnnotationsToAgent({
        url: 'http://localhost:5173/cart',
        pins: [pin],
        screenshotAttached: true,
        submit: true,
      });
      expect(res.ok).toBe(true);
      expect(res.pinCount).toBe(1);
      expect(listener).toHaveBeenCalledTimes(1);
      const evt = listener.mock.calls[0]?.[0] as CustomEvent<{
        text: string;
        source: string;
        submit: boolean;
      }>;
      expect(evt.detail.source).toBe('browser-annotator');
      expect(evt.detail.submit).toBe(true);
      expect(evt.detail.text).toContain('#checkout-btn');
    } finally {
      window.removeEventListener(BROWSER_INSERT_PROMPT_EVENT, listener);
    }
  });

  it('publishes mode and agent inspected box to extensionSharedBus', () => {
    setBrowserAnnotatorMode('pick');
    expect(getShared(BROWSER_ANNOTATOR_MODE_KEY)).toBe('pick');

    setAgentInspectedBox({
      selector: 'nav.sidebar',
      label: 'Sidebar nav',
      xPct: 5,
      yPct: 10,
      widthPct: 24,
      heightPct: 70,
      agentName: 'Scout',
    });
    const box = getAgentInspectedBox();
    expect(box?.selector).toBe('nav.sidebar');
    expect(box?.agentName).toBe('Scout');
    expect(getShared(BROWSER_AGENT_INSPECTED_BOX_KEY)).toEqual(box);
  });

  it('validates template-packs/mods/browser-annotator/mod.json against schema v3', () => {
    const rawSize = new TextEncoder().encode(JSON.stringify(browserAnnotatorManifest)).length;
    const result = validateModManifest(browserAnnotatorManifest, rawSize);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.manifest.schemaVersion).toBe(3);
      expect(result.manifest.id).toBe('browser-annotator');
      expect(result.manifest.overlay?.kind).toBe('popup');
      expect(result.manifest.overlay?.widthPx).toBe(460);
      expect(result.manifest.overlay?.heightPx).toBe(560);
      expect(result.manifest.overlay?.anchor).toBe('right');
      expect(result.manifest.paletteCommands?.map((c) => c.id)).toEqual([
        'browser-annotator-open',
        'browser-annotator-pick',
      ]);
    }
  });
});
