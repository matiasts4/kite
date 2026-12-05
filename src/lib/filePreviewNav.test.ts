import { describe, it, expect, vi } from 'vitest';
import {
  openFileInRightDock,
  consumePendingFilePreview,
  OPEN_RIGHT_DOCK_FILE_EVENT,
  FilePreviewRequest,
} from './filePreviewNav';

describe('filePreviewNav', () => {
  it('dispatches OPEN_RIGHT_DOCK_FILE_EVENT and queues pending preview', () => {
    const listener = vi.fn();
    window.addEventListener(OPEN_RIGHT_DOCK_FILE_EVENT, (e) => {
      listener((e as CustomEvent<FilePreviewRequest>).detail);
    });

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
});
