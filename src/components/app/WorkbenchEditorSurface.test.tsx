import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { WorkbenchEditorSurface } from './WorkbenchEditorSurface';

const INITIAL_REV = 'a'.repeat(64);
const SAVED_REV = 'b'.repeat(64);

const mockInvokeCommand = vi.fn();
const mockResolveWorkspaceFile = vi.fn();

vi.mock('../../lib/ipc', () => ({
  isTauriEnvironment: () => true,
  revealFile: vi.fn(async () => undefined),
  openFileDefault: vi.fn(async () => undefined),
  invokeCommand: (...args: unknown[]) => mockInvokeCommand(...args),
}));

vi.mock('./resolveWorkbenchFile', () => ({
  resolveWorkspaceFile: (...args: unknown[]) => mockResolveWorkspaceFile(...args),
}));

vi.mock('../views/files/VirtualizedCodeViewer', () => ({
  VirtualizedCodeViewer: (props: { text: string; filePath?: string | null }) => (
    <div data-testid="mock-code-viewer" data-file-path={props.filePath ?? ''}>
      {props.text}
    </div>
  ),
}));

describe('WorkbenchEditorSurface inline editing', () => {
  beforeEach(() => {
    mockInvokeCommand.mockReset();
    mockResolveWorkspaceFile.mockReset();
  });

  it('lets users edit, discard, save via button and Ctrl+S, and tracks tab dirty state on .env files', async () => {
    mockResolveWorkspaceFile.mockResolvedValue({
      kind: 'text',
      name: '.env',
      path: 'tools/repo-publisher/.env',
      text: 'PUBLISHER_LIVE=0\nMETA_APP_ID=123',
      workspaceId: 'ws-1',
      resourceId: 'res-1',
      entryId: 'entry-env',
      revision: INITIAL_REV,
      encoding: 'utf8',
      lineEnding: 'lf',
      editable: true,
    });
    mockInvokeCommand.mockResolvedValue({
      schemaVersion: 1,
      resourceId: 'res-1',
      entryId: 'entry-env',
      revision: SAVED_REV,
      encoding: 'utf8',
      lineEnding: 'lf',
      editable: true,
      text: 'PUBLISHER_LIVE=1\nMETA_APP_ID=123',
    });

    const onDirtyChange = vi.fn();
    render(
      <WorkbenchEditorSurface
        workspaceId="ws-1"
        filePath="tools/repo-publisher/.env"
        targetLine={null}
        onDirtyChange={onDirtyChange}
      />,
    );

    const editBtn = await screen.findByTestId('workbench-editor-edit-btn');
    fireEvent.click(editBtn);

    const textarea = screen.getByTestId('workbench-editor-textarea') as HTMLTextAreaElement;
    expect(textarea.value).toBe('PUBLISHER_LIVE=0\nMETA_APP_ID=123');
    expect(screen.getByTestId('workbench-editor-save-btn')).toBeDisabled();

    // Edit and discard restores original text and clears dirty state.
    fireEvent.change(textarea, { target: { value: 'PUBLISHER_LIVE=9' } });
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);
    fireEvent.click(screen.getByTestId('workbench-editor-discard-btn'));
    expect(textarea.value).toBe('PUBLISHER_LIVE=0\nMETA_APP_ID=123');
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);

    // Edit, exit edit mode while dirty, confirm draft stays visible with Save button.
    fireEvent.change(textarea, { target: { value: 'PUBLISHER_LIVE=1\nMETA_APP_ID=123' } });
    fireEvent.click(screen.getByTestId('workbench-editor-done-btn'));
    expect(screen.getByTestId('mock-code-viewer').textContent).toBe('PUBLISHER_LIVE=1\nMETA_APP_ID=123');
    expect(screen.getByTestId('workbench-editor-save-btn')).toBeEnabled();

    // Re-enter edit mode and save with Ctrl+S.
    fireEvent.click(screen.getByTestId('workbench-editor-edit-btn'));
    fireEvent.keyDown(screen.getByTestId('workbench-editor-textarea'), { key: 's', ctrlKey: true });

    await waitFor(() => {
      expect(mockInvokeCommand).toHaveBeenCalledWith('save_files_text', {
        supportedSchemaVersion: 1,
        workspaceId: 'ws-1',
        resourceId: 'res-1',
        entryId: 'entry-env',
        expectedRevision: INITIAL_REV,
        text: 'PUBLISHER_LIVE=1\nMETA_APP_ID=123',
      });
    });

    await waitFor(() => {
      expect(onDirtyChange).toHaveBeenLastCalledWith(false);
    });
    expect(screen.getByTestId('workbench-editor-save-btn')).toBeDisabled();
    expect(screen.getByRole('status').textContent).toMatch(/Saved|Guardado/);
  });

  it('retains draft text and renders error alert when save fails', async () => {
    mockResolveWorkspaceFile.mockResolvedValue({
      kind: 'text',
      name: '.env',
      path: 'tools/repo-publisher/.env',
      text: 'TOKEN=old',
      workspaceId: 'ws-1',
      resourceId: 'res-1',
      entryId: 'entry-env',
      revision: INITIAL_REV,
      editable: true,
    });
    mockInvokeCommand.mockRejectedValue(new Error('The file changed on disk.'));

    render(
      <WorkbenchEditorSurface
        workspaceId="ws-1"
        filePath="tools/repo-publisher/.env"
        targetLine={null}
      />,
    );

    fireEvent.click(await screen.findByTestId('workbench-editor-edit-btn'));
    const textarea = screen.getByTestId('workbench-editor-textarea') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'TOKEN=new' } });
    fireEvent.click(screen.getByTestId('workbench-editor-save-btn'));

    const alert = await screen.findByTestId('workbench-editor-save-error');
    expect(alert.textContent).toContain('The file changed on disk.');
    expect(textarea.value).toBe('TOKEN=new');
  });

  it('hides Edit and shows Read-only badge when backend reports editable: false', async () => {
    mockResolveWorkspaceFile.mockResolvedValue({
      kind: 'text',
      name: 'external.env',
      path: 'C:/outside/external.env',
      text: 'FOO=bar',
      workspaceId: 'global-files',
      resourceId: 'res-g',
      entryId: 'entry-g',
      revision: INITIAL_REV,
      editable: false,
    });

    render(
      <WorkbenchEditorSurface
        workspaceId="ws-1"
        filePath="C:/outside/external.env"
        targetLine={null}
      />,
    );

    expect(await screen.findByText('Read-only')).toBeTruthy();
    expect(screen.queryByTestId('workbench-editor-edit-btn')).toBeNull();
  });
});
