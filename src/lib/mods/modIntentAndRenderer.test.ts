import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getShared,
  resetExtensionSharedBusForTests,
} from '../extensions/extensionSharedBus';
import { PANEL_COMMAND_EVENT } from '../panels/panelCommands';
import {
  MOD_FOCUS_AGENT_EVENT,
  MOD_FOCUS_THREAD_EVENT,
  MOD_INSERT_PROMPT_EVENT,
  MOD_INTENT_EVENT,
  MOD_OPEN_BROWSER_URL_EVENT,
  MOD_OPEN_FILE_EVENT,
  MOD_OPEN_TAB_EVENT,
  MOD_OVERLAY_CLOSE_EVENT,
  MOD_OVERLAY_OPEN_EVENT,
  MOD_RESOLVE_APPROVAL_EVENT,
  dispatchModIntent,
  resolveModIntentTemplate,
  subscribeModIntents,
} from './modIntentDispatcher';
import {
  getModRenderer,
  hasModRenderer,
  isInteractiveDockMod,
  registerModRenderer,
  registerModRendererComponent,
  resetModRendererRegistryForTests,
  resolveModRendererComponent,
  unregisterModRenderer,
  type ModRendererProps,
} from './modRendererRegistry';

describe('modIntentDispatcher', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('rejects approval.resolve unless explicitUserGesture is strictly true', () => {
    const resolvedEvents: unknown[] = [];
    const intentEvents: unknown[] = [];
    const onResolve = (e: Event) => resolvedEvents.push((e as CustomEvent).detail);
    const onIntent = (e: Event) => intentEvents.push((e as CustomEvent).detail);
    window.addEventListener(MOD_RESOLVE_APPROVAL_EVENT, onResolve);
    window.addEventListener(MOD_INTENT_EVENT, onIntent);

    const noOpts = dispatchModIntent({
      type: 'approval.resolve',
      approvalId: 'apr-1',
      decision: 'approve',
      threadId: 'th-1',
    });
    expect(noOpts.ok).toBe(false);
    if (!noOpts.ok) expect(noOpts.reason).toBe('requires-user-gesture');

    const falseGesture = dispatchModIntent(
      {
        type: 'approval.resolve',
        approvalId: 'apr-1',
        decision: 'deny',
      },
      { explicitUserGesture: false }
    );
    expect(falseGesture.ok).toBe(false);
    expect(resolvedEvents).toHaveLength(0);
    expect(intentEvents).toHaveLength(0);

    const allowed = dispatchModIntent(
      {
        type: 'approval.resolve',
        approvalId: 'apr-1',
        decision: 'approve',
        threadId: 'th-1',
      },
      { explicitUserGesture: true, sourceModId: 'approvals-triage' }
    );
    expect(allowed.ok).toBe(true);
    expect(resolvedEvents).toEqual([
      {
        approvalId: 'apr-1',
        decision: 'approve',
        threadId: 'th-1',
        sourceModId: 'approvals-triage',
      },
    ]);
    expect(intentEvents).toHaveLength(1);

    window.removeEventListener(MOD_RESOLVE_APPROVAL_EVENT, onResolve);
    window.removeEventListener(MOD_INTENT_EVENT, onIntent);
  });

  it('dispatches safe parameterized intents and bridges panel.open & mod.openDock to panelCommands', () => {
    const seen: Record<string, unknown[]> = {
      panel: [],
      prompt: [],
      file: [],
      thread: [],
      agent: [],
      browser: [],
      modTab: [],
      all: [],
    };

    const handlers: Array<[string, EventListener]> = [
      [PANEL_COMMAND_EVENT, (e) => seen.panel.push((e as CustomEvent).detail)],
      [MOD_INSERT_PROMPT_EVENT, (e) => seen.prompt.push((e as CustomEvent).detail)],
      [MOD_OPEN_FILE_EVENT, (e) => seen.file.push((e as CustomEvent).detail)],
      [MOD_FOCUS_THREAD_EVENT, (e) => seen.thread.push((e as CustomEvent).detail)],
      [MOD_FOCUS_AGENT_EVENT, (e) => seen.agent.push((e as CustomEvent).detail)],
      [MOD_OPEN_BROWSER_URL_EVENT, (e) => seen.browser.push((e as CustomEvent).detail)],
      [MOD_OPEN_TAB_EVENT, (e) => seen.modTab.push((e as CustomEvent).detail)],
    ];
    for (const [ev, fn] of handlers) window.addEventListener(ev, fn);
    const unsub = subscribeModIntents((detail) => seen.all.push(detail));

    expect(dispatchModIntent('panel.open:diffs').ok).toBe(true);
    expect(dispatchModIntent({ type: 'prompt.insert', text: 'Continue T7', submit: false }).ok).toBe(
      true
    );
    expect(dispatchModIntent({ type: 'file.open', path: 'src/App.tsx', line: 42 }).ok).toBe(true);
    expect(dispatchModIntent({ type: 'thread.focus', threadId: 'thread-9' }).ok).toBe(true);
    expect(
      dispatchModIntent({ type: 'agent.focus', agentId: 'worker-2', threadId: 'thread-9' }).ok
    ).toBe(true);
    expect(
      dispatchModIntent({ type: 'url.openBrowser', url: 'http://localhost:5173/dashboard' }).ok
    ).toBe(true);
    expect(dispatchModIntent({ type: 'mod.openDock', modId: 'focus-timer' }).ok).toBe(true);

    expect(seen.panel.length).toBeGreaterThanOrEqual(2);
    expect(seen.prompt).toEqual([
      { text: 'Continue T7', submit: false, threadId: undefined, sourceModId: undefined },
    ]);
    expect(seen.file).toEqual([
      { path: 'src/App.tsx', line: 42, region: undefined, sourceModId: undefined },
    ]);
    expect(seen.thread).toEqual([{ threadId: 'thread-9', sourceModId: undefined }]);
    expect(seen.agent).toEqual([
      { agentId: 'worker-2', threadId: 'thread-9', sourceModId: undefined },
    ]);
    expect(seen.browser).toEqual([
      { url: 'http://localhost:5173/dashboard', sourceModId: undefined },
    ]);
    expect(seen.modTab).toEqual([
      { modId: 'focus-timer', region: 'right-dock', sourceModId: undefined },
    ]);
    expect(seen.all).toHaveLength(7);

    unsub();
    for (const [ev, fn] of handlers) window.removeEventListener(ev, fn);
  });

  it('rejects unsafe URLs, path traversal, shell command injection, and disallowed intents', () => {
    expect(
      dispatchModIntent({ type: 'url.openBrowser', url: 'javascript:alert(1)' }).ok
    ).toBe(false);
    expect(
      dispatchModIntent({ type: 'url.openBrowser', url: 'file:///etc/passwd' }).ok
    ).toBe(false);
    expect(dispatchModIntent({ type: 'file.open', path: '../../secret.env' }).ok).toBe(false);
    expect(
      dispatchModIntent({ type: 'command.run', commandId: 'rm -rf /; echo hi' }).ok
    ).toBe(false);
    expect(
      dispatchModIntent('shell.exec:whoami' as unknown as Parameters<typeof dispatchModIntent>[0]).ok
    ).toBe(false);
  });

  it('resolves ModIntentTemplate bindings against clicked items safely', () => {
    const resolved = resolveModIntentTemplate(
      {
        type: 'file.open',
        params: { path: '{{relativePath}}', line: 10 },
      },
      { relativePath: 'odd/tasks/layouts-and-mods-v2-platform.md' }
    );
    expect(resolved).toEqual({
      type: 'file.open',
      path: 'odd/tasks/layouts-and-mods-v2-platform.md',
      line: 10,
    });

    const unsafe = resolveModIntentTemplate(
      { type: 'file.open', params: { path: '{{__proto__}}' } },
      { relativePath: 'a.md' }
    );
    expect(unsafe).toBeNull();
  });

  it('dispatches overlay.open, overlay.close, and shared.set intents safely', () => {
    resetExtensionSharedBusForTests();
    const opened: unknown[] = [];
    const closed: unknown[] = [];
    const onOpen = (e: Event) => opened.push((e as CustomEvent).detail);
    const onClose = (e: Event) => closed.push((e as CustomEvent).detail);
    window.addEventListener(MOD_OVERLAY_OPEN_EVENT, onOpen);
    window.addEventListener(MOD_OVERLAY_CLOSE_EVENT, onClose);

    const openRes = dispatchModIntent(
      {
        type: 'overlay.open',
        modId: 'git-timeline',
        title: 'Git Timeline',
        kind: 'dialog',
        widthPx: 720,
        heightPx: 500,
        anchor: 'center',
      },
      { sourceModId: 'git-timeline' }
    );
    expect(openRes.ok).toBe(true);
    expect(opened).toEqual([
      {
        type: 'overlay.open',
        modId: 'git-timeline',
        title: 'Git Timeline',
        kind: 'dialog',
        widthPx: 720,
        heightPx: 500,
        anchor: 'center',
        sourceModId: 'git-timeline',
      },
    ]);

    const closeRes = dispatchModIntent({ type: 'overlay.close', overlayId: 'ov-1' });
    expect(closeRes.ok).toBe(true);
    expect(closed).toEqual([{ overlayId: 'ov-1', sourceModId: undefined }]);

    const sharedRes = dispatchModIntent({
      type: 'shared.set',
      key: 'review.filter',
      value: 'unresolved',
    });
    expect(sharedRes.ok).toBe(true);
    expect(getShared('review.filter')).toBe('unresolved');

    // Rejects overlay.open without any target and shared.set with invalid key
    expect(dispatchModIntent({ type: 'overlay.open', title: 'Empty' }).ok).toBe(false);
    expect(dispatchModIntent({ type: 'shared.set', key: 'INVALID', value: 1 }).ok).toBe(false);

    window.removeEventListener(MOD_OVERLAY_OPEN_EVENT, onOpen);
    window.removeEventListener(MOD_OVERLAY_CLOSE_EVENT, onClose);
  });
});

describe('modRendererRegistry', () => {
  beforeEach(() => {
    resetModRendererRegistryForTests();
  });

  it('registers lazy loaders and direct components without hardcoded if chains', () => {
    const StubComp: React.FC<ModRendererProps> = () => null;

    registerModRenderer('focus-timer', () => Promise.resolve({ default: StubComp }), {
      interactiveInDock: true,
    });
    registerModRendererComponent('odd-tracker', StubComp, {
      slots: ['sidebar', 'sidebar.mod-dock', 'status-bar'],
    });

    expect(hasModRenderer('focus-timer')).toBe(true);
    expect(hasModRenderer('unknown-mod')).toBe(false);
    expect(isInteractiveDockMod('focus-timer')).toBe(true);
    expect(isInteractiveDockMod('odd-tracker')).toBe(false);

    const reg = getModRenderer('focus-timer');
    expect(reg?.isLazy).toBe(true);
    expect(resolveModRendererComponent('odd-tracker', 'sidebar.mod-dock')).toBe(StubComp);
    expect(resolveModRendererComponent('odd-tracker', 'composer.toolbar')).toBeNull();

    expect(unregisterModRenderer('focus-timer')).toBe(true);
    expect(hasModRenderer('focus-timer')).toBe(false);
  });
});
