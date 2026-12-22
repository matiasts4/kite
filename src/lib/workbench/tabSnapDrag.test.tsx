import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import {
  isBrowserGloballyOccluded,
  resetBrowserOcclusionForTests,
} from '../browserOcclusion';
import {
  beginSnapDrag,
  computeSnapPreviewRect,
  evaluateSnapTarget,
  getSnapDragState,
  resetSnapDragStoreForTests,
  resolveCenterSnapZone,
  resolveSnapTargetAtPoint,
  updateSnapDragPointer,
} from './tabSnapDragStore';
import { SnapDragOverlay } from '../../components/workbench/SnapDragOverlay';

function mockRect(el: Element, rect: { left: number; top: number; width: number; height: number }) {
  Object.defineProperty(el, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({
      left: rect.left,
      top: rect.top,
      right: rect.left + rect.width,
      bottom: rect.top + rect.height,
      width: rect.width,
      height: rect.height,
      x: rect.left,
      y: rect.top,
      toJSON: () => rect,
    }),
  });
}

describe('tabSnapDragStore & SnapDragOverlay', () => {
  afterEach(() => {
    cleanup();
    resetSnapDragStoreForTests();
    resetBrowserOcclusionForTests();
  });

  it('enforces the exact cross-surface placement policy matrix', () => {
    // Bidirectional: terminal & diffs
    expect(evaluateSnapTarget({ kind: 'terminal', sourceSurface: 'center' }, 'right-dock', 'dock-tab').allowed).toBe(true);
    expect(evaluateSnapTarget({ kind: 'terminal', sourceSurface: 'center' }, 'right-dock', 'dock-split-bottom').allowed).toBe(true);
    expect(evaluateSnapTarget({ kind: 'terminal', sourceSurface: 'right-dock' }, 'center', 'right').allowed).toBe(true);
    expect(evaluateSnapTarget({ kind: 'diffs', sourceSurface: 'center' }, 'right-dock', 'dock-tab').allowed).toBe(true);
    expect(evaluateSnapTarget({ kind: 'diffs', sourceSurface: 'right-dock' }, 'center', 'left').allowed).toBe(true);

    // Strictly Center Workbench: thread, browser, editor, subagent
    expect(evaluateSnapTarget({ kind: 'thread', sourceSurface: 'center' }, 'right-dock', 'dock-tab').allowed).toBe(false);
    expect(evaluateSnapTarget({ kind: 'thread', sourceSurface: 'sidebar' }, 'right-dock', 'dock-tab').allowed).toBe(false);
    expect(evaluateSnapTarget({ kind: 'browser', sourceSurface: 'center' }, 'right-dock', 'dock-tab').allowed).toBe(false);
    expect(evaluateSnapTarget({ kind: 'editor', sourceSurface: 'center' }, 'right-dock', 'dock-tab').allowed).toBe(false);
    expect(evaluateSnapTarget({ kind: 'subagent', sourceSurface: 'center' }, 'right-dock', 'dock-tab').allowed).toBe(false);

    // Sidebar thread fuses into Center Workbench
    const fuseCenter = evaluateSnapTarget({ kind: 'thread', sourceSurface: 'sidebar' }, 'center', 'center');
    expect(fuseCenter.allowed).toBe(true);
    expect(fuseCenter.label).toBe('Fuse Thread');
    expect(evaluateSnapTarget({ kind: 'thread', sourceSurface: 'sidebar' }, 'center', 'right').label).toBe('Fuse & Split Right');

    // Strictly RightDock: files & agents
    expect(evaluateSnapTarget({ kind: 'files', sourceSurface: 'right-dock' }, 'center', 'right').allowed).toBe(false);
    expect(evaluateSnapTarget({ kind: 'agents', sourceSurface: 'right-dock' }, 'center', 'center').allowed).toBe(false);
  });

  it('computes inset Windows Snap preview rectangles accurately', () => {
    const rect = { left: 100, top: 40, width: 800, height: 600 };
    expect(computeSnapPreviewRect(rect, 'left', 4)).toEqual({
      left: 104,
      top: 44,
      width: 396,
      height: 592,
    });
    expect(computeSnapPreviewRect(rect, 'right', 4)).toEqual({
      left: 500,
      top: 44,
      width: 396,
      height: 592,
    });
    expect(computeSnapPreviewRect(rect, 'dock-split-bottom', 4)).toEqual({
      left: 104,
      top: 340,
      width: 792,
      height: 296,
    });
  });

  it('hit-tests Center Workbench and RightDock and renders morphing allowed vs blocked preview + Escape cancel', () => {
    render(
      <div>
        <div className="workbench-group" data-group-id="g-main">
          <div className="workbench-tab-strip" />
          <div data-testid="workbench-group-content-g-main" />
        </div>
        <aside data-testid="app-browser-sidebar" data-scope-key="thread:t-1" data-dock-tab-count="2">
          <div className="side-panel-header" />
          <div className="app-browser-sidebar__page" />
        </aside>
        <SnapDragOverlay />
      </div>,
    );

    const group = document.querySelector('.workbench-group')!;
    const strip = document.querySelector('.workbench-tab-strip')!;
    const content = screen.getByTestId('workbench-group-content-g-main');
    const dock = screen.getByTestId('app-browser-sidebar');
    const dockHeader = dock.querySelector('.side-panel-header')!;
    const dockPage = dock.querySelector('.app-browser-sidebar__page')!;

    mockRect(group, { left: 0, top: 0, width: 800, height: 700 });
    mockRect(strip, { left: 0, top: 0, width: 800, height: 36 });
    mockRect(content, { left: 0, top: 36, width: 800, height: 664 });
    mockRect(dock, { left: 800, top: 0, width: 400, height: 700 });
    mockRect(dockHeader, { left: 800, top: 0, width: 400, height: 36 });
    mockRect(dockPage, { left: 800, top: 36, width: 400, height: 664 });

    act(() => {
      beginSnapDrag({ kind: 'browser', sourceSurface: 'center', title: 'Local App' }, 760, 300);
    });
    expect(screen.getByTestId('snap-drag-preview').getAttribute('data-drop-zone')).toBe('right');
    expect(screen.getByTestId('snap-drag-preview').getAttribute('data-allowed')).toBe('true');

    // Dragging browser over RightDock shows blocked state
    act(() => {
      updateSnapDragPointer(950, 300);
    });
    expect(screen.getByTestId('snap-drag-preview').getAttribute('data-drop-surface')).toBe('right-dock');
    expect(screen.getByTestId('snap-drag-preview').getAttribute('data-allowed')).toBe('false');
    expect(screen.getByTestId('snap-drag-badge').textContent).toContain('Browser stays in Center Workbench');

    // Escape cancels cleanly
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(getSnapDragState().active).toBe(false);
    expect(screen.queryByTestId('snap-drag-overlay')).toBeNull();

    // Terminal targeting lower half of RightDock proposes split
    const termTarget = resolveSnapTargetAtPoint(
      { kind: 'terminal', sourceSurface: 'center', title: 'Shell' },
      950,
      550,
    );
    expect(termTarget?.allowed).toBe(true);
    expect(termTarget?.zone).toBe('dock-split-bottom');
    expect(termTarget?.label).toBe('Move & Split Right Dock');
  });

  it('gives top/bottom horizontal splits a generous band on narrow panes and reveals collapsed RightDock edge', () => {
    const narrowRect = { left: 0, top: 0, width: 320, height: 700 };
    expect(resolveCenterSnapZone(150, 90, narrowRect)).toBe('top');
    expect(resolveCenterSnapZone(150, 620, narrowRect)).toBe('bottom');
    expect(resolveCenterSnapZone(160, 350, narrowRect)).toBe('center');

    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1200 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 });

    const revealTerm = resolveSnapTargetAtPoint(
      { kind: 'terminal', sourceSurface: 'center', title: 'PowerShell' },
      1185,
      360,
    );
    expect(revealTerm?.surface).toBe('right-dock');
    expect(revealTerm?.allowed).toBe(true);
    expect(revealTerm?.label).toBe('Open & Move to Right Dock');

    const blockedThread = resolveSnapTargetAtPoint(
      { kind: 'thread', sourceSurface: 'center', title: 'Plan' },
      1185,
      360,
    );
    expect(blockedThread).toBeNull();
  });

  it('acquires global browser occlusion during active snap drags and uses neutral glass styling without yellow warnings', async () => {
    render(<SnapDragOverlay />);
    expect(isBrowserGloballyOccluded()).toBe(false);

    act(() => {
      beginSnapDrag({ kind: 'browser', sourceSurface: 'center', title: 'Preview' }, 200, 120);
    });
    expect(isBrowserGloballyOccluded()).toBe(true);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(isBrowserGloballyOccluded()).toBe(false);

    const fsSpecifier = ['node', 'fs'].join(':');
    const fs = (await import(/* @vite-ignore */ fsSpecifier)) as {
      readFileSync: (p: string, enc: string) => string;
    };
    const css = fs.readFileSync('src/components/workbench/snap-drag-overlay.css', 'utf8');
    expect(css).not.toContain('--warning');
    expect(css).toContain('var(--glass-overlay-bg');
    expect(css).toContain('var(--glass-elevated-bg');
  });

  it('allows dragging a secondary split RightDock terminal up to the top header and locks tab/row hover dimensions', async () => {
    render(
      <div>
        <div className="workbench-group" data-group-id="g-main">
          <div className="workbench-tab-strip" />
          <div data-testid="workbench-group-content-g-main" />
        </div>
        <aside data-testid="app-browser-sidebar" data-scope-key="thread:t-1" data-dock-tab-count="2">
          <div className="side-panel-header" />
          <div className="app-browser-sidebar__page" />
        </aside>
      </div>,
    );

    const group = document.querySelector('.workbench-group')!;
    const strip = document.querySelector('.workbench-tab-strip')!;
    const content = screen.getByTestId('workbench-group-content-g-main');
    const dock = screen.getByTestId('app-browser-sidebar');
    const dockHeader = dock.querySelector('.side-panel-header')!;
    const dockPage = dock.querySelector('.app-browser-sidebar__page')!;

    mockRect(group, { left: 0, top: 0, width: 800, height: 700 });
    mockRect(strip, { left: 0, top: 0, width: 800, height: 36 });
    mockRect(content, { left: 0, top: 36, width: 800, height: 664 });
    mockRect(dock, { left: 800, top: 0, width: 400, height: 700 });
    mockRect(dockHeader, { left: 800, top: 0, width: 400, height: 36 });
    mockRect(dockPage, { left: 800, top: 36, width: 400, height: 664 });

    // Normal header reorder drag suppresses dock-header snap target
    expect(
      resolveSnapTargetAtPoint(
        { kind: 'terminal', sourceSurface: 'right-dock', title: 'Shell' },
        900,
        18,
      ),
    ).toBeNull();

    // Secondary bottom split terminal drag targets top dock header to promote cleanly
    const promoteTarget = resolveSnapTargetAtPoint(
      {
        kind: 'terminal',
        sourceSurface: 'right-dock',
        title: 'Shell',
        fromSplitSecondary: true,
      },
      900,
      18,
    );
    expect(promoteTarget?.surface).toBe('right-dock');
    expect(promoteTarget?.zone).toBe('dock-tab');
    expect(promoteTarget?.allowed).toBe(true);

    const fsSpecifier = ['node', 'fs'].join(':');
    const fs = (await import(/* @vite-ignore */ fsSpecifier)) as {
      readFileSync: (p: string, enc: string) => string;
    };
    const workbenchCss = fs.readFileSync('src/components/workbench/workbench.css', 'utf8');
    expect(workbenchCss).not.toMatch(/\.workbench-tab__actions\s*\{\s*display:\s*none/);
    expect(workbenchCss).toContain('.workbench-tab:has(.workbench-tab__trigger:focus-visible)');

    const sidebarCss = fs.readFileSync('src/components/sidebar/sidebar-pro.css', 'utf8');
    expect(sidebarCss).not.toContain('padding-right: 58px;');
    expect(sidebarCss).not.toContain('padding-right: 76px;');
    const indexCss = fs.readFileSync('src/index.css', 'utf8');
    expect(indexCss).not.toContain('padding-right: 52px;');
    expect(indexCss).not.toContain('padding-right: 72px;');
  });
});
