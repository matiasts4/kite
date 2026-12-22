import { describe, expect, it } from 'vitest';
import {
  COMPUTED_STYLE_ALLOWLIST, applyGrabToAnnotationState, clearAnnotationEntries,
  createDesignAnnotationState, formatReactSourceLabel, normalizeElementGrab,
  removeAnnotationEntry, resolveDesignHotkey, sanitizeComputedStyles,
  sanitizeThumbnailDataUrl, serializeDesignAnnotationsPrompt,
  toggleAnnotationSelection, updateAnnotationEntry, validateClipRect,
} from './designGrabModel';
import {
  DEFAULT_MEMORY_SAVER_CONFIG, buildSurfaceMoveDescriptor, clampIdleTimeoutMs,
  createMemorySaverState, discardSurface, evaluateMemorySaverCandidates,
  isLinkModeInvertCombo, resolveLinkRoute, restoreSurface, type RouterTabRecord,
} from './smartLinkRouter';
import {
  DEFAULT_PROFILE_ID, EPHEMERAL_PROFILE_ID, buildCookieDeletePayload,
  buildCookieGetPayload, buildCookieSetPayload, buildWebView2ProfileDescriptor,
  createProfileRegistry, domainMatchesScope, filterCookiesByDomain,
  normalizeCookieDomain, redactCookieValue, registerCustomProfile,
  removeCustomProfile, resolveProfileIdFromLegacy, sanitizeCookieForLog,
  sanitizeProfileSlug, selectActiveProfile,
} from './namedProfilesModel';

const SAMPLE_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB';

describe('designGrabModel', () => {
  it('enforces the exact 16 allowlisted computed CSS properties', () => {
    expect(COMPUTED_STYLE_ALLOWLIST).toHaveLength(16);
    const cleaned = sanitizeComputedStyles({
      display: 'flex', position: 'relative', color: 'rgb(10, 20, 30)', backgroundColor: 'transparent',
      fontSize: '14px', fontFamily: 'Inter, sans-serif', fontWeight: '600', lineHeight: '20px',
      padding: '8px 12px', margin: '0px', border: '1px solid gray', borderRadius: '8px',
      gap: '6px', flexDirection: 'row', opacity: '1', zIndex: '10', boxShadow: 'none', cursor: 'pointer',
    });
    expect(Object.keys(cleaned)).toHaveLength(16);
    expect('boxShadow' in cleaned).toBe(false);
    expect('cursor' in cleaned).toBe(false);
  });

  it('validates and clamps screenshot clip rectangles', () => {
    expect(validateClipRect({ x: -12, y: 10, width: 120, height: 80 }, { width: 1000, height: 800 }, { scale: 2 }))
      .toEqual({ valid: true, clip: { x: 0, y: 10, width: 108, height: 80, scale: 2 } });
    expect(validateClipRect({ x: 1200, y: 10, width: 50, height: 50 }, { width: 800, height: 600 }).valid).toBe(false);
    expect(validateClipRect({ x: 0, y: 0, width: 5000, height: 100 }, { width: 6000, height: 2000 }).valid).toBe(false);
    expect(validateClipRect({ x: Number.NaN, y: 0, width: 50, height: 50 }, { width: 800, height: 600 }).valid).toBe(false);
    expect(validateClipRect({ x: 10, y: 10, width: 40, height: 40 }, { width: 800, height: 600 }, { scale: 9 }))
      .toEqual({ valid: true, clip: { x: 10, y: 10, width: 40, height: 40, scale: 3 } });
  });

  it('normalizes real CDP element grab payload with ARIA, ancestorPath, React source, and safe thumbnail', () => {
    const grab = normalizeElementGrab({
      id: 'g-1', nonce: 'n-abc', url: 'http://localhost:5173/dashboard', tag: 'BUTTON',
      selector: 'button.primary-cta', text: '  Save changes  ', outerHtml: '<button class="primary-cta">Save</button>',
      rect: { x: 12.4, y: 20.6, width: 120.2, height: 36.1 }, viewport: { width: 1280, height: 720 },
      styles: { display: 'inline-flex', fontSize: '13px', filter: 'blur(2px)' },
      ariaName: 'Save changes', ariaRole: 'button', ancestorPath: ['main', 'section#form', 'button.primary-cta'],
      reactSource: { sourceFile: 'src/components/SaveButton.tsx', line: 42, componentName: 'SaveButton' },
      thumbnailDataUrl: SAMPLE_PNG, grabbedAtMs: 1000,
    });
    expect(grab.tag).toBe('button');
    expect(grab.ariaName).toBe('Save changes');
    expect(grab.ariaRole).toBe('button');
    expect(grab.ancestorPath).toBe('main > section#form > button.primary-cta');
    expect(formatReactSourceLabel(grab.reactSource)).toBe('SaveButton.tsx:42');
    expect(grab.styles).toEqual({ display: 'inline-flex', fontSize: '13px' });
    expect(grab.clipRect).toEqual({ x: 12, y: 21, width: 120, height: 36, scale: 1 });
    expect(grab.thumbnailDataUrl).toBe(SAMPLE_PNG);
    expect(sanitizeThumbnailDataUrl('javascript:alert(1)')).toBeNull();
  });

  it('handles Shift+Click multi-select, update, remove, clear, and prompt serialization', () => {
    const g1 = normalizeElementGrab({
      id: 'g-1', url: 'http://localhost:3000', tag: 'button', selector: '#save-btn',
      rect: { x: 10, y: 10, width: 80, height: 32 }, styles: { display: 'inline-flex', padding: '4px 8px' },
      ariaName: 'Save', ariaRole: 'button', reactSource: { sourceFile: 'src/Form.tsx', line: 19 },
      thumbnailDataUrl: SAMPLE_PNG, grabbedAtMs: 1,
    });
    const g2 = normalizeElementGrab({
      id: 'g-2', url: 'http://localhost:3000', tag: 'input', selector: '#email-input',
      rect: { x: 10, y: 60, width: 240, height: 32 }, styles: { borderRadius: '8px' }, grabbedAtMs: 2,
    });

    let state = applyGrabToAnnotationState(createDesignAnnotationState(), g1, { note: 'Align icon' });
    expect(state.selectedIds).toEqual(['g-1']);
    state = applyGrabToAnnotationState(state, g2, { shiftKey: true, intent: 'a11y', priority: 'high' });
    expect(state.entries).toHaveLength(2);
    expect(state.selectedIds).toEqual(['g-1', 'g-2']);
    state = toggleAnnotationSelection(state, 'g-1', true);
    expect(state.selectedIds).toEqual(['g-2']);
    state = toggleAnnotationSelection(state, 'g-1', true);
    expect(state.selectedIds).toEqual(['g-2', 'g-1']);
    state = updateAnnotationEntry(state, 'g-2', { note: 'Missing label' });

    const serialized = serializeDesignAnnotationsPrompt({ entries: state.entries, selectedIds: ['g-2'], selectedOnly: true });
    expect(serialized).toContain('Browser design annotations (1):');
    expect(serialized).toContain('#email-input');
    expect(serialized).toContain('Missing label');
    expect(serialized).not.toContain('#save-btn');

    const full = serializeDesignAnnotationsPrompt({ entries: state.entries });
    expect(full).toContain('src/Form.tsx:19');
    expect(full).toContain('screenshot: attached');

    state = removeAnnotationEntry(state, 'g-1');
    expect(state.entries).toHaveLength(1);
    expect(state.entries[0]?.number).toBe(1);
    expect(clearAnnotationEntries(state).entries).toEqual([]);
  });

  it('runs the A/G/D/Esc hotkey state machine and ignores editable targets/modifiers', () => {
    expect(resolveDesignHotkey('idle', { key: 'd' })).toMatchObject({ handled: true, nextMode: 'grab', action: 'toggle-design' });
    expect(resolveDesignHotkey('grab', { key: 'a' })).toMatchObject({ handled: true, nextMode: 'annotate', action: 'enter-annotate' });
    expect(resolveDesignHotkey('annotate', { key: 'g' })).toMatchObject({ handled: true, nextMode: 'grab', action: 'enter-grab' });
    expect(resolveDesignHotkey('grab', { key: 'd' })).toMatchObject({ handled: true, nextMode: 'idle', shouldClearSelection: true });
    expect(resolveDesignHotkey('annotate', { key: 'Escape' })).toMatchObject({ handled: true, nextMode: 'idle', action: 'cancel', shouldClearSelection: true });
    expect(resolveDesignHotkey('idle', { key: 'Escape' }).handled).toBe(false);
    expect(resolveDesignHotkey('idle', { key: 'g', targetTagName: 'INPUT' }).handled).toBe(false);
    expect(resolveDesignHotkey('idle', { key: 'a', targetIsContentEditable: true }).handled).toBe(false);
    expect(resolveDesignHotkey('idle', { key: 'd', ctrlKey: true }).handled).toBe(false);
  });
});

describe('smartLinkRouter', () => {
  const baseTabs: RouterTabRecord[] = [
    { tabId: 'tab-1', surfaceId: 'surf-1', url: 'https://example.com/docs', title: 'Docs', host: 'center-workbench', lastActiveAtMs: 1000, scrollX: 12, scrollY: 420, freezeFrameSrc: SAMPLE_PNG },
    { tabId: 'tab-2', surfaceId: 'surf-2', url: 'https://example.com/api', title: 'API', host: 'right-dock', pinned: true, lastActiveAtMs: 1000 },
    { tabId: 'tab-3', surfaceId: 'surf-3', url: 'https://example.com/active', title: 'Active', host: 'center-workbench', active: true, lastActiveAtMs: 500 },
  ];

  it('reuses exact-URL tabs, inverts mode on Shift+Ctrl-click / Shift+Cmd-click, and blocks unsafe schemes', () => {
    expect(isLinkModeInvertCombo({ shiftKey: true, ctrlKey: true, platform: 'win' })).toBe(true);
    expect(isLinkModeInvertCombo({ shiftKey: true, metaKey: true, platform: 'mac' })).toBe(true);
    expect(isLinkModeInvertCombo({ shiftKey: true, ctrlKey: true, platform: 'mac' })).toBe(false);
    expect(resolveLinkRoute({ url: 'https://example.com/docs', openLinksAs: 'split', tabs: baseTabs }))
      .toEqual({ action: 'reuse', targetTabId: 'tab-1', targetSurfaceId: 'surf-1', targetHost: 'center-workbench', mode: 'split', inverted: false, matchedUrl: 'https://example.com/docs' });
    expect(resolveLinkRoute({ url: 'https://example.com/new', openLinksAs: 'split', tabs: baseTabs, modifiers: { shiftKey: true, ctrlKey: true, platform: 'win' } }))
      .toEqual({ action: 'open', url: 'https://example.com/new', mode: 'tab', inverted: true, targetHost: 'center-workbench' });
    expect(resolveLinkRoute({ url: 'javascript:alert(1)', openLinksAs: 'tab', tabs: baseTabs }).action).toBe('reject');
  });

  it('builds zero-reload shared surfaceId move descriptors between RightDock and Center Workbench', () => {
    expect(buildSurfaceMoveDescriptor({ surfaceId: 'surf-1', tabId: 'tab-1', fromHost: 'right-dock', toHost: 'center-workbench', requestedAtMs: 5000 }))
      .toMatchObject({ surfaceId: 'surf-1', tabId: 'tab-1', fromHost: 'right-dock', toHost: 'center-workbench', reloadRequired: false, preserveDomState: true, requestedAtMs: 5000 });
    expect(buildSurfaceMoveDescriptor({ surfaceId: 'surf-1', tabId: 'tab-1', fromHost: 'right-dock', toHost: 'right-dock' })).toBeNull();
  });

  it('tracks idle Memory Saver discard eligibility and restores metadata cleanly', () => {
    expect(clampIdleTimeoutMs(1000)).toBe(DEFAULT_MEMORY_SAVER_CONFIG.minTimeoutMs);
    let state = createMemorySaverState({ idleTimeoutMs: 60_000 });
    const now = 120_000;
    expect(evaluateMemorySaverCandidates(baseTabs, state, now).map((t) => t.surfaceId)).toEqual(['surf-1']);
    state = discardSurface(state, baseTabs[0]!, now);
    expect(evaluateMemorySaverCandidates(baseTabs, state, now)).toEqual([]);
    const restored = restoreSurface(state, 'surf-1');
    expect(restored.snapshot).toEqual({
      surfaceId: 'surf-1', tabId: 'tab-1', url: 'https://example.com/docs', title: 'Docs',
      freezeFrameSrc: SAMPLE_PNG, scrollX: 12, scrollY: 420, discardedAtMs: now,
    });
    expect(restored.state.discarded['surf-1']).toBeUndefined();
  });
});

describe('namedProfilesModel', () => {
  it('sanitizes profile slugs and maps legacy isolated flag', () => {
    expect(sanitizeProfileSlug('  QA Staging_01  ')).toEqual({ ok: true, slug: 'qa-staging-01' });
    expect(sanitizeProfileSlug('../escape').ok).toBe(false);
    expect(sanitizeProfileSlug('CON').ok).toBe(false);
    expect(sanitizeProfileSlug('a').ok).toBe(false);
    expect(resolveProfileIdFromLegacy({ isolated: true })).toEqual({ ok: true, slug: EPHEMERAL_PROFILE_ID });
    expect(resolveProfileIdFromLegacy({ isolated: false })).toEqual({ ok: true, slug: DEFAULT_PROFILE_ID });
    expect(resolveProfileIdFromLegacy({ profileId: 'Work', isolated: true })).toEqual({ ok: true, slug: 'work' });
  });

  it('manages default, ephemeral, and custom profiles with WebView2 descriptors', () => {
    let registry = createProfileRegistry(100);
    expect(registry.profiles.map((p) => p.profileId)).toEqual(['default', 'ephemeral']);
    const added = registerCustomProfile(registry, { profileId: 'QA Team', label: 'QA Team', createdAtMs: 200 });
    expect(added.ok).toBe(true);
    if (!added.ok) return;
    registry = selectActiveProfile(added.state, 'qa-team');
    expect(registry.activeProfileId).toBe('qa-team');
    expect(buildWebView2ProfileDescriptor(added.profile)).toEqual({ profileId: 'qa-team', webView2ProfileName: 'qa-team', incognito: false, persistent: true });
    const ephemeral = registry.profiles.find((p) => p.kind === 'ephemeral')!;
    expect(buildWebView2ProfileDescriptor(ephemeral)).toEqual({ profileId: 'ephemeral', webView2ProfileName: null, incognito: true, persistent: false });
    expect(removeCustomProfile(registry, 'default').profiles).toHaveLength(3);
    registry = removeCustomProfile(registry, 'qa-team');
    expect(registry.profiles).toHaveLength(2);
    expect(registry.activeProfileId).toBe('default');
  });

  it('enforces strict per-domain cookie scoping, filtering, deletion payloads, and redaction', () => {
    expect(normalizeCookieDomain('https://App.Example.com')).toEqual({ ok: true, slug: 'app.example.com' });
    expect(normalizeCookieDomain('*.example.com').ok).toBe(false);
    expect(normalizeCookieDomain('example.com/path').ok).toBe(false);
    expect(domainMatchesScope('app.example.com', 'example.com')).toBe(true);
    expect(domainMatchesScope('evil-example.com', 'example.com')).toBe(false);
    const cookies = [
      { name: 'sid', value: 'secret-1', domain: 'example.com', path: '/', httpOnly: true, secure: true },
      { name: 'sid', value: 'secret-2', domain: 'evil-example.com', path: '/', httpOnly: true, secure: true },
      { name: 'theme', value: 'dark', domain: 'app.example.com', path: '/', httpOnly: false, secure: true },
    ];
    expect(filterCookiesByDomain(cookies, 'example.com')).toHaveLength(2);
    expect(filterCookiesByDomain(cookies, 'example.com', 'sid')).toHaveLength(1);
    expect(redactCookieValue('super-secret')).toBe('<redacted:12>');
    expect(sanitizeCookieForLog(cookies[0]!)).not.toHaveProperty('value');
    expect(buildCookieGetPayload({ profileId: 'qa-team', domain: 'example.com' }))
      .toEqual({ ok: true, payload: { action: 'cookies', op: 'cookie_get', profileId: 'qa-team', domain: 'example.com' } });
    expect(buildCookieSetPayload({ profileId: 'qa-team', domain: 'example.com', name: 'sid', value: 'abc' }).ok).toBe(true);
    expect(buildCookieDeletePayload({ profileId: 'qa-team', domain: 'example.com', name: 'sid' }))
      .toEqual({ ok: true, payload: { action: 'cookies', op: 'cookie_delete', profileId: 'qa-team', domain: 'example.com', name: 'sid' } });
    expect(buildCookieDeletePayload({ profileId: 'qa-team', domain: '*' }).ok).toBe(false);
  });
});
