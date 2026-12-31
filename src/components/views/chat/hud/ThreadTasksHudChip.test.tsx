import { describe, expect, it, vi, afterEach } from 'vitest';
import { render, fireEvent, screen, act } from '@testing-library/react';
import { ThreadHud } from './ThreadHud';
import type { NormalizedTaskList } from '../taskList/taskListModel';

const sampleList: NormalizedTaskList = {
  sourceKey: 'tool:plan',
  explanation: 'Shipping live tasks',
  tasks: [
    { content: 'Normalize backend frames', status: 'completed' },
    { content: 'Build responsive Thread HUD', status: 'in_progress', activeForm: 'Building responsive Thread HUD' },
    { content: 'Skip legacy fallback', status: 'skipped' },
    { content: 'Verify split layout', status: 'pending' },
  ],
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ThreadHud & ThreadTasksHudChip', () => {
  it('renders nothing when there is no active task list and no extra slots', () => {
    const { container } = render(<ThreadHud threadId="t-1" activeTaskList={null} />);
    expect(container.firstChild).toBeNull();
  });

  it('starts collapsed in compact mode, shows clean title + tabular done/total badge, and closes overlay on Escape / outside click / thread change', () => {
    const { rerender } = render(
      <div className="chat-thread-layout__body">
        <ThreadHud threadId="t-1" activeTaskList={sampleList} running />
      </div>,
    );

    const root = screen.getByTestId('thread-hud-tasks');
    const trigger = screen.getByTestId('thread-hud-tasks-trigger');
    expect(root.getAttribute('data-layout')).toBe('compact');
    expect(screen.getByTestId('thread-hud-tasks-count').textContent).toBe('2/4');
    expect(trigger.textContent).toContain('Tasks');
    expect(trigger.getAttribute('title')).toContain('Building responsive Thread HUD');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByTestId('thread-hud-tasks-popover')).toBeNull();

    // Open checklist popover
    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    const popover = screen.getByTestId('thread-hud-tasks-popover');
    expect(popover.textContent).toContain('Shipping live tasks');
    expect(popover.textContent).toContain('Normalize backend frames');
    expect(popover.textContent).toContain('Building responsive Thread HUD');
    expect(popover.textContent).toContain('Skip legacy fallback');
    expect(popover.textContent).toContain('Verify split layout');

    // Escape closes compact popover
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('thread-hud-tasks-popover')).toBeNull();

    // Reopen and close via outside pointerdown in compact mode
    fireEvent.click(trigger);
    expect(screen.getByTestId('thread-hud-tasks-popover')).toBeTruthy();
    fireEvent.pointerDown(document.body);
    expect(screen.queryByTestId('thread-hud-tasks-popover')).toBeNull();

    // Reopen and switch thread -> resets closed in compact mode
    fireEvent.click(trigger);
    expect(screen.getByTestId('thread-hud-tasks-popover')).toBeTruthy();
    rerender(
      <div className="chat-thread-layout__body">
        <ThreadHud threadId="t-2" activeTaskList={sampleList} running />
      </div>,
    );
    expect(screen.queryByTestId('thread-hud-tasks-popover')).toBeNull();
  });

  it('docks open by default on wide panes (>= 880px), notifies onOpenChange, stays open on outside chat clicks, toggles cleanly, and auto-collapses when shrinking below 880px', () => {
    let resizeCb: ((entries: Array<{ contentRect: { width: number; height: number } }>) => void) | null = null;
    const origRO = globalThis.ResizeObserver;
    class MockResizeObserver {
      constructor(cb: typeof resizeCb) {
        resizeCb = cb;
      }
      observe() {}
      disconnect() {}
    }
    vi.stubGlobal('ResizeObserver', MockResizeObserver);
    const onOpenChange = vi.fn();

    try {
      const { container } = render(
        <div className="chat-thread-layout__body chat-thread-layout__body--with-hud">
          <ThreadHud threadId="t-wide" activeTaskList={sampleList} running onOpenChange={onOpenChange} />
        </div>,
      );
      const bodyEl = container.querySelector('.chat-thread-layout__body') as HTMLElement;
      Object.defineProperty(bodyEl, 'clientWidth', { configurable: true, value: 1080 });
      vi.spyOn(bodyEl, 'getBoundingClientRect').mockReturnValue({
        top: 0,
        bottom: 720,
        left: 0,
        right: 1080,
        width: 1080,
        height: 720,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });

      // Notify wide docked geometry -> automatically switches to docked mode and opens
      act(() => {
        resizeCb?.([{ contentRect: { width: 1080, height: 720 } }]);
      });
      const root = screen.getByTestId('thread-hud-tasks');
      expect(root.getAttribute('data-layout')).toBe('docked');
      expect(root.getAttribute('data-open')).toBe('true');
      expect(onOpenChange).toHaveBeenLastCalledWith(true);
      expect(screen.getByTestId('thread-hud-tasks-popover')).toBeTruthy();

      // Clicking outside in the chat transcript must NOT dismiss the docked card
      fireEvent.pointerDown(document.body);
      expect(screen.getByTestId('thread-hud-tasks-popover')).toBeTruthy();

      // Clicking the header collapses cleanly into the compact card header
      const trigger = screen.getByTestId('thread-hud-tasks-trigger');
      fireEvent.click(trigger);
      expect(onOpenChange).toHaveBeenLastCalledWith(false);
      expect(screen.queryByTestId('thread-hud-tasks-popover')).toBeNull();

      // Re-open, then shrink below 880px (e.g. RightDock opened) -> switches to compact & auto-collapses
      fireEvent.click(trigger);
      expect(onOpenChange).toHaveBeenLastCalledWith(true);
      expect(screen.getByTestId('thread-hud-tasks-popover')).toBeTruthy();
      Object.defineProperty(bodyEl, 'clientWidth', { configurable: true, value: 700 });
      act(() => {
        resizeCb?.([{ contentRect: { width: 700, height: 720 } }]);
      });
      expect(root.getAttribute('data-layout')).toBe('compact');
      expect(onOpenChange).toHaveBeenLastCalledWith(false);
      expect(screen.queryByTestId('thread-hud-tasks-popover')).toBeNull();
    } finally {
      vi.stubGlobal('ResizeObserver', origRO);
    }
  });

  it('clamps popover max-height in short horizontal splits and auto-collapses when shrinking narrow', () => {
    let resizeCb: ((entries: Array<{ contentRect: { width: number; height: number } }>) => void) | null = null;
    const origRO = globalThis.ResizeObserver;
    class MockResizeObserver {
      constructor(cb: typeof resizeCb) {
        resizeCb = cb;
      }
      observe() {}
      disconnect() {}
    }
    vi.stubGlobal('ResizeObserver', MockResizeObserver);

    try {
      const { container } = render(
        <div className="chat-thread-layout__body">
          <ThreadHud threadId="t-split" activeTaskList={sampleList} />
        </div>,
      );
      const bodyEl = container.querySelector('.chat-thread-layout__body') as HTMLElement;
      Object.defineProperty(bodyEl, 'clientWidth', { configurable: true, value: 640 });
      vi.spyOn(bodyEl, 'getBoundingClientRect').mockReturnValue({
        top: 0,
        bottom: 200,
        left: 0,
        right: 640,
        width: 640,
        height: 200,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });
      const trigger = screen.getByTestId('thread-hud-tasks-trigger');
      vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue({
        top: 6,
        bottom: 34,
        left: 420,
        right: 628,
        width: 208,
        height: 28,
        x: 420,
        y: 6,
        toJSON: () => ({}),
      });

      fireEvent.click(trigger);
      const popover = screen.getByTestId('thread-hud-tasks-popover');
      // 200 - 34 - 16 = 150px clamped neatly inside the 200px tall horizontal split pane
      expect(popover.style.getPropertyValue('--thread-hud-popover-max-h')).toBe('150px');

      // Shrink pane below 420px -> auto-collapses
      act(() => {
        resizeCb?.([{ contentRect: { width: 380, height: 200 } }]);
      });
      expect(screen.queryByTestId('thread-hud-tasks-popover')).toBeNull();
    } finally {
      vi.stubGlobal('ResizeObserver', origRO);
    }
  });

  it('enforces full-width right-edge scrollbar, symmetric transcript+composer gutter alignment (>= 880px), zero :has() scroll invalidation, and visual-language tokens in chat-thread-hud.css', async () => {
    const fsSpecifier = ['node', 'fs'].join(':');
    const fs = (await import(/* @vite-ignore */ fsSpecifier)) as {
      readFileSync: (filePath: string, encoding: 'utf8') => string;
    };
    const css = fs.readFileSync(
      'src/components/views/chat/styles/chat-thread-hud.css',
      'utf8',
    );
    expect(css).toContain('@container chat-thread (width >= 880px)');
    expect(css).toContain('@container chat-thread (width <= 420px)');
    // Wide (>= 880px) keeps transcript full-width (scrollbar flush right) while reserving a unified
    // --thread-hud-gutter across transcript, composer, and jump-to-latest (never flex-direction: row splitting scrollbar mid-pane)
    expect(css).not.toContain('flex-direction: row;');
    expect(css).toContain('--thread-hud-gutter');
    expect(css).toContain('.chat-thread-layout--with-hud .chat-transcript');
    expect(css).toContain('.chat-thread-layout--with-hud > .chat-thread-layout__composer--thread');
    expect(css).toContain('.chat-thread-layout--with-hud .chat-transcript__jump-latest');
    // Avoid :has() on scroll-containing layout root so virtualized transcript scrolling pays zero subtree invalidation
    const cssWithoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
    expect(cssWithoutComments).not.toContain(':has(');
    // Clunky bottom accent progress bar removed from collapsed card trigger
    expect(css).not.toContain('.thread-hud-tasks__bar');
    // Zero hardcoded hex colors
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it('renders Changed Files HUD chip directly above Tasks inside ThreadHud, supports standalone rendering without tasks, and handles expand/diff/file actions', () => {
    const onOpenTurnDiff = vi.fn();
    const onOpenChangedFile = vi.fn();
    const onOpenChange = vi.fn();
    const files = [
      { path: 'C:\\Users\\PC\\Desktop\\Proyectos\\kite\\src\\App.tsx', additions: 12, deletions: 3 },
      { path: 'C:\\Users\\PC\\Desktop\\Proyectos\\kite\\src\\index.css', additions: 4, deletions: 1 },
    ];

    const { rerender } = render(
      <div className="chat-thread-layout__body">
        <ThreadHud
          threadId="t-changes"
          activeTaskList={sampleList}
          running
          changedFiles={files}
          changedFilesWorkspaceName="kite"
          onOpenTurnDiff={onOpenTurnDiff}
          onOpenChangedFile={onOpenChangedFile}
          onOpenChange={onOpenChange}
        />
      </div>,
    );

    const hud = screen.getByTestId('thread-hud');
    const changesRegion = screen.getByRole('region', { name: '2 changed files' });
    const tasksRoot = screen.getByTestId('thread-hud-tasks');
    expect(hud.contains(changesRegion)).toBe(true);
    // Changed Files sits directly above Tasks in DOM order inside .thread-hud__strip
    expect(changesRegion.compareDocumentPosition(tasksRoot)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(changesRegion.textContent).toContain('+16');
    expect(changesRegion.textContent).toContain('-4');

    // One-click Open diff works directly from the collapsed HUD chip
    const openDiffBtn = screen.getByRole('button', { name: 'Open diff' });
    fireEvent.click(openDiffBtn);
    expect(onOpenTurnDiff).toHaveBeenCalledTimes(1);

    // Expanding shows repo-relative files and notifies parent HUD gutter
    const expandBtn = screen.getByRole('button', { name: 'Expand changed files' });
    expect(expandBtn.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(expandBtn);
    expect(expandBtn.getAttribute('aria-expanded')).toBe('true');
    expect(onOpenChange).toHaveBeenLastCalledWith(true);

    const fileBtn = screen.getByRole('button', { name: /src\/App\.tsx/i });
    expect(fileBtn.textContent).toContain('+12');
    expect(fileBtn.textContent).toContain('-3');
    fireEvent.click(fileBtn);
    expect(onOpenChangedFile).toHaveBeenCalledWith('C:\\Users\\PC\\Desktop\\Proyectos\\kite\\src\\App.tsx');

    // Escape closes compact popover and notifies gutter closed
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('thread-hud-changes-popover')).toBeNull();
    expect(onOpenChange).toHaveBeenLastCalledWith(false);

    // Still renders Changed Files HUD when there is no active task list
    rerender(
      <div className="chat-thread-layout__body">
        <ThreadHud
          threadId="t-changes"
          activeTaskList={null}
          changedFiles={files}
          changedFilesWorkspaceName="kite"
          onOpenTurnDiff={onOpenTurnDiff}
          onOpenChangedFile={onOpenChangedFile}
        />
      </div>,
    );
    expect(screen.getByRole('region', { name: '2 changed files' })).toBeTruthy();
    expect(screen.queryByTestId('thread-hud-tasks')).toBeNull();
  });
});
