import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  openFileInRightDock,
  openFileInCenterWorkbench,
  consumePendingFilePreview,
  peekPendingFilePreview,
  OPEN_RIGHT_DOCK_FILE_EVENT,
  FILE_ACTION_MENU_EVENT,
  WORKBENCH_OPEN_FILE_EVENT,
  FilePreviewRequest,
  WorkbenchOpenFileRequest,
} from './filePreviewNav';
import { PANEL_COMMAND_EVENT } from './panels/panelCommands';

describe('filePreviewNav', () => {
  beforeEach(() => {
    consumePendingFilePreview();
  });

  it('dispatches OPEN_RIGHT_DOCK_FILE_EVENT and queues pending preview when unclaimed', () => {
    const listener = vi.fn();
    const onLegacy = (e: Event) => {
      listener((e as CustomEvent<FilePreviewRequest>).detail);
    };
    window.addEventListener(OPEN_RIGHT_DOCK_FILE_EVENT, onLegacy);

    try {
      openFileInRightDock({
        candidate: 'src/main.rs:42:10',
        workspaceId: 'ws-123',
        collapseTree: true,
      });

      expect(listener).toHaveBeenCalledWith({
        candidate: 'src/main.rs:42:10',
        workspaceId: 'ws-123',
        collapseTree: true,
        preferRendered: true,
      });

      const pending = consumePendingFilePreview();
      expect(pending).toEqual({
        candidate: 'src/main.rs:42:10',
        workspaceId: 'ws-123',
        collapseTree: true,
        preferRendered: true,
      });

      // Second consume returns null (queue cleared)
      expect(consumePendingFilePreview()).toBeNull();
    } finally {
      window.removeEventListener(OPEN_RIGHT_DOCK_FILE_EVENT, onLegacy);
    }
  });

  it('defaults collapseTree to true for focused file previews from chat while allowing explicit override', () => {
    openFileInRightDock({
      candidate: 'assets/hero.png',
      workspaceId: 'ws-456',
    });

    expect(consumePendingFilePreview()).toEqual({
      candidate: 'assets/hero.png',
      workspaceId: 'ws-456',
      collapseTree: true,
      preferRendered: true,
    });

    openFileInRightDock({
      candidate: 'src/components/views',
      workspaceId: 'ws-456',
      collapseTree: false,
    });

    expect(consumePendingFilePreview()).toEqual({
      candidate: 'src/components/views',
      workspaceId: 'ws-456',
      collapseTree: false,
      preferRendered: true,
    });
  });

  it('routes openFileInRightDock to WORKBENCH_OPEN_FILE_EVENT and skips legacy RightDock dispatch when claimed', () => {
    const workbenchSpy = vi.fn();
    const legacySpy = vi.fn();
    const panelSpy = vi.fn();

    const onWorkbench = (e: Event) => {
      e.preventDefault();
      workbenchSpy((e as CustomEvent<WorkbenchOpenFileRequest>).detail);
    };
    const onLegacy = (e: Event) => legacySpy(e);
    const onPanel = (e: Event) => panelSpy(e);

    window.addEventListener(WORKBENCH_OPEN_FILE_EVENT, onWorkbench);
    window.addEventListener(OPEN_RIGHT_DOCK_FILE_EVENT, onLegacy);
    window.addEventListener(PANEL_COMMAND_EVENT, onPanel);

    try {
      openFileInRightDock({
        candidate: 'src/App.tsx',
        workspaceId: 'ws-wb',
        line: 12,
        column: 4,
        preferRendered: false,
      });

      expect(workbenchSpy).toHaveBeenCalledTimes(1);
      expect(workbenchSpy).toHaveBeenCalledWith({
        path: 'src/App.tsx',
        line: 12,
        column: 4,
        preview: false,
        workspaceId: 'ws-wb',
        splitBesideThread: true,
      });
      expect(legacySpy).not.toHaveBeenCalled();
      expect(panelSpy).not.toHaveBeenCalled();
      expect(peekPendingFilePreview()).toBeNull();
    } finally {
      window.removeEventListener(WORKBENCH_OPEN_FILE_EVENT, onWorkbench);
      window.removeEventListener(OPEN_RIGHT_DOCK_FILE_EVENT, onLegacy);
      window.removeEventListener(PANEL_COMMAND_EVENT, onPanel);
    }
  });

  it('avoids infinite recursion between openFileInCenterWorkbench and openFileInRightDock when unclaimed', () => {
    const workbenchSpy = vi.fn();
    const legacySpy = vi.fn();

    const onWorkbench = (e: Event) => {
      workbenchSpy((e as CustomEvent<WorkbenchOpenFileRequest>).detail);
    };
    const onLegacy = (e: Event) => {
      legacySpy((e as CustomEvent<FilePreviewRequest>).detail);
    };

    window.addEventListener(WORKBENCH_OPEN_FILE_EVENT, onWorkbench);
    window.addEventListener(OPEN_RIGHT_DOCK_FILE_EVENT, onLegacy);

    try {
      const claimedFromCenter = openFileInCenterWorkbench({
        path: 'src/index.ts',
        workspaceId: 'ws-1',
        line: 7,
      });

      expect(claimedFromCenter).toBe(false);
      expect(workbenchSpy).toHaveBeenCalledTimes(1);
      expect(legacySpy).toHaveBeenCalledTimes(1);
      expect(consumePendingFilePreview()).toEqual(
        expect.objectContaining({
          candidate: 'src/index.ts',
          workspaceId: 'ws-1',
          line: 7,
        })
      );

      workbenchSpy.mockClear();
      legacySpy.mockClear();

      openFileInRightDock({
        candidate: 'src/other.ts',
        workspaceId: 'ws-2',
      });

      expect(workbenchSpy).toHaveBeenCalledTimes(1);
      expect(legacySpy).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener(WORKBENCH_OPEN_FILE_EVENT, onWorkbench);
      window.removeEventListener(OPEN_RIGHT_DOCK_FILE_EVENT, onLegacy);
    }
  });

  it('routes openFileInRightDock to FILE_ACTION_MENU_EVENT when claimed and skips it when skipActionMenu is true', () => {
    const menuSpy = vi.fn();
    const workbenchSpy = vi.fn();
    const onMenu = (e: Event) => {
      e.preventDefault();
      menuSpy((e as CustomEvent<FilePreviewRequest>).detail);
    };
    const onWorkbench = (e: Event) => {
      e.preventDefault();
      workbenchSpy((e as CustomEvent<WorkbenchOpenFileRequest>).detail);
    };
    window.addEventListener(FILE_ACTION_MENU_EVENT, onMenu);
    window.addEventListener(WORKBENCH_OPEN_FILE_EVENT, onWorkbench);
    try {
      openFileInRightDock({ candidate: 'src/App.tsx', workspaceId: 'ws-1' });
      expect(menuSpy).toHaveBeenCalledTimes(1);
      expect(workbenchSpy).toHaveBeenCalledTimes(0);

      openFileInRightDock({ candidate: 'src/App.tsx', workspaceId: 'ws-1', skipActionMenu: true });
      expect(menuSpy).toHaveBeenCalledTimes(1);
      expect(workbenchSpy).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener(FILE_ACTION_MENU_EVENT, onMenu);
      window.removeEventListener(WORKBENCH_OPEN_FILE_EVENT, onWorkbench);
    }
  });

  it('normalizes file:/// URIs and #L anchors when dispatching menu and workbench events', () => {
    const menuSpy = vi.fn();
    const workbenchSpy = vi.fn();
    const onMenu = (e: Event) => {
      e.preventDefault();
      menuSpy((e as CustomEvent<FilePreviewRequest>).detail);
    };
    const onWorkbench = (e: Event) => {
      e.preventDefault();
      workbenchSpy((e as CustomEvent<WorkbenchOpenFileRequest>).detail);
    };
    window.addEventListener(FILE_ACTION_MENU_EVENT, onMenu);
    window.addEventListener(WORKBENCH_OPEN_FILE_EVENT, onWorkbench);
    try {
      const rawUri = 'file:///C:/dir/turnPolling.ts#L188';
      openFileInRightDock({ candidate: rawUri, workspaceId: 'ws-1' });
      expect(menuSpy).toHaveBeenCalledWith(
        expect.objectContaining({ candidate: 'C:/dir/turnPolling.ts', line: 188, workspaceId: 'ws-1' }),
      );

      openFileInCenterWorkbench({ path: rawUri, workspaceId: 'ws-1' });
      expect(workbenchSpy).toHaveBeenCalledWith(
        expect.objectContaining({ path: 'C:/dir/turnPolling.ts', line: 188, workspaceId: 'ws-1' }),
      );
    } finally {
      window.removeEventListener(FILE_ACTION_MENU_EVENT, onMenu);
      window.removeEventListener(WORKBENCH_OPEN_FILE_EVENT, onWorkbench);
    }
  });
});
