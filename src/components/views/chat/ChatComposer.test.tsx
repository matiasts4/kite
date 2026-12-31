import { useState } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n/core';
import userEvent from '@testing-library/user-event';
import { ChatComposer } from './ChatComposer';
import { QueuedRunsControl } from './QueuedRunsControl';
import { expandCitations, insertCitationAtCaret } from './citationChip';
import { declarationFromCatalog } from './driverDeclaration';
import { invokeCommand, listConnections, type ConnectionSummary } from '../../../lib/ipc';
import * as remoteIpc from '../../../lib/ipc/remote';
import { resetRemoteNodesCacheForTests } from '../../../hooks/useRemoteNodes';
import {
  decodeMention,
  encodeMention,
  KITE_MENTION_MIME,
  mentionFromTerminalExcerpt,
} from './mentionChip';
import { composerGoalStop, type StashEntry } from './threadInteraction';
import {
  registerInstalledMod,
  resetModRegistryForTests,
} from '../../../lib/mods/modRegistry';
import { enableMod, resetRegionModsState } from '../../../lib/mods/modRuntime';
import { resetModHostStoreForTests } from '../../../lib/mods/modHostContext';
import type { KiteModManifest } from '../../../lib/mods/modTypes';

vi.mock('../../../lib/ipc', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../lib/ipc')>();
  return {
    ...actual,
    invokeCommand: vi.fn(async () => null),
    listConnections: vi.fn(async () => []),
  };
});

function claudeConnection(connectionId: string, displayName: string): ConnectionSummary {
  return {
    connectionId,
    driverKind: 'claude',
    displayName,
    authMethod: 'cli_session',
    accountIdentity: {},
    credentialRef: 'vault',
    endpoints: [{ endpointId: 'claude -p', ok: true }],
    status: 'connected',
  };
}

describe('ChatComposer - Behavioral Tests', () => {
  beforeEach(() => {
    vi.mocked(invokeCommand).mockResolvedValue(null);
    vi.mocked(listConnections).mockResolvedValue([]);
  });

  const defaultProps = {
    threadId: 'thread-1',
    threadMode: 'fullAccess' as const,
    threadProvider: 'claude' as const,
    threadModel: 'claude-3-5-sonnet',
    declaration: declarationFromCatalog({ provider: 'claude', selectedModel: 'claude-3-5-sonnet' }),
    running: false,
    prompt: '',
    attachments: [],
    totalTokens: 1200,
    activeDropdown: null,
    onChangePrompt: vi.fn(),
    onSend: vi.fn(),
    onStop: vi.fn(),
    onPickAttachments: vi.fn(),
    onStageFiles: vi.fn(),
    onStagePaths: vi.fn(),
    onRemoveAttachment: vi.fn(),
    onDropdownToggle: vi.fn(),
    onUpdateConfig: vi.fn(),
  };

  it('disables send button when prompt is empty', () => {
    render(<ChatComposer {...defaultProps} prompt="" />);

    const sendBtn = screen.getByTitle(/Send prompt/i);
    expect(sendBtn).toBeDisabled();
  });

  it('does not render a misleading connect button when using inherited CLI sessions', () => {
    render(<ChatComposer {...defaultProps} />);
    expect(screen.queryByRole('button', { name: /connect/i })).not.toBeInTheDocument();
  });

  it('calls onSend when send button is clicked or Enter is pressed', async () => {
    const user = userEvent.setup();
    const onSend = vi.fn();
    const onChangePrompt = vi.fn();

    render(
      <ChatComposer
        {...defaultProps}
        prompt="Explain quantum annealing"
        onSend={onSend}
        onChangePrompt={onChangePrompt}
      />
    );

    const sendBtn = screen.getByTitle(/Send prompt/i);
    expect(sendBtn).not.toBeDisabled();
    await user.click(sendBtn);

    expect(onSend).toHaveBeenCalledTimes(1);

    // Test Enter key on textarea
    const textarea = screen.getByRole('textbox');
    await user.type(textarea, '{Enter}');

    expect(onSend).toHaveBeenCalledTimes(2);
  });

  it('renders Stop button when running is true and triggers onStop', async () => {
    const user = userEvent.setup();
    const onStop = vi.fn();

    render(
      <ChatComposer
        {...defaultProps}
        running={true}
        prompt=""
        onStop={onStop}
      />
    );

    const stopBtn = screen.getByTitle(/Interrupt/i);
    expect(stopBtn).toBeInTheDocument();

    await user.click(stopBtn);
    expect(onStop).toHaveBeenCalledTimes(1);
  });

  it('opens model select menu and updates model on selection', async () => {
    const user = userEvent.setup();
    const onUpdateConfig = vi.fn();

    render(
      <ChatComposer
        {...defaultProps}
        onUpdateConfig={onUpdateConfig}
      />
    );

    const modelBtn = screen.getByRole('combobox', { name: /model/i });
    expect(modelBtn).toBeInTheDocument();
    await user.click(modelBtn);

    const option = await screen.findByRole('option', { name: /Automatic/i });
    await user.click(option);

    expect(onUpdateConfig).toHaveBeenCalledWith({ model: null });
    expect(screen.queryByText(/Claude Opus 5.5/i)).toBeNull();
  });

  it('navigates user prompt history with ArrowUp and ArrowDown', async () => {
    const user = userEvent.setup();
    const onChangePrompt = vi.fn();
    const threadItems = [
      {
        id: '1',
        kind: 'user' as const,
        text: 'First user prompt',
        title: null,
        detail: null,
        status: null,
        streaming: false,
        exitCode: null,
        createdAtUnixMs: 1000,
        attachments: [],
      },
      {
        id: '2',
        kind: 'assistant' as const,
        text: 'Assistant answer',
        title: null,
        detail: null,
        status: null,
        streaming: false,
        exitCode: null,
        createdAtUnixMs: 2000,
        attachments: [],
      },
      {
        id: '3',
        kind: 'user' as const,
        text: 'Second user prompt',
        title: null,
        detail: null,
        status: null,
        streaming: false,
        exitCode: null,
        createdAtUnixMs: 3000,
        attachments: [],
      },
    ];

    render(
      <ChatComposer
        {...defaultProps}
        prompt=""
        threadItems={threadItems}
        onChangePrompt={onChangePrompt}
      />
    );

    const textarea = screen.getByRole('textbox');
    await user.click(textarea);
    await user.keyboard('{ArrowUp}');

    expect(onChangePrompt).toHaveBeenCalledWith('Second user prompt');
  });

  it('renders the dictation button and allows clicking it', async () => {
    const user = userEvent.setup();

    render(<ChatComposer {...defaultProps} prompt="" />);

    const dictationBtn = screen.getByRole('button', { name: /dictate message/i });
    expect(dictationBtn).toBeInTheDocument();
    expect(dictationBtn.className).toContain('size-8');
    expect(dictationBtn.className).toContain('rounded-control');
    expect(dictationBtn.className).toContain('chat-dictate-control');
    const micSvg = dictationBtn.querySelector('svg');
    expect(micSvg).toHaveAttribute('width', '14');
    expect(micSvg).toHaveAttribute('height', '14');
    // Optical full-height 24x24 Lucide bounds (y=2..22) so MicIcon matches PaperclipIcon & Voice Mode
    expect(micSvg?.querySelector('rect[y="2"][height="13"]')).not.toBeNull();
    await user.click(dictationBtn);
  });

  it('inserts a cited passage at the caret and keeps the surrounding draft', () => {
    const onChangePrompt = vi.fn();
    render(<ChatComposer {...defaultProps} prompt="Hello world" onChangePrompt={onChangePrompt} />);
    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement;
    textarea.focus();
    textarea.setSelectionRange(6, 6);
    window.dispatchEvent(new CustomEvent('kite:cite', { detail: 'the patch' }));
    const next = insertCitationAtCaret('Hello world', 6, 6, 'the patch');
    expect(onChangePrompt).toHaveBeenCalledWith(next.text);
    expect(expandCitations(next.text)).toBe('Hello > the patchworld');
  });

  it('stages pasted image files from clipboardData.files', () => {
    const onStageFiles = vi.fn();
    render(<ChatComposer {...defaultProps} prompt="" onStageFiles={onStageFiles} />);

    const textarea = screen.getByRole('textbox');
    const fakeFile = new File(['fake-png-content'], 'screenshot.png', { type: 'image/png' });

    const pasteEvent = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(pasteEvent, 'clipboardData', {
      value: {
        files: [fakeFile],
        items: [],
      },
    });

    textarea.dispatchEvent(pasteEvent);
    expect(onStageFiles).toHaveBeenCalledWith([fakeFile]);
  });

  it('stages pasted image files from clipboardData.items when files array is empty', () => {
    const onStageFiles = vi.fn();
    render(<ChatComposer {...defaultProps} prompt="" onStageFiles={onStageFiles} />);

    const textarea = screen.getByRole('textbox');
    const fakeFile = new File(['fake-screenshot'], 'image.png', { type: 'image/png' });

    const pasteEvent = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(pasteEvent, 'clipboardData', {
      value: {
        files: [],
        items: [
          {
            kind: 'file',
            type: 'image/png',
            getAsFile: () => fakeFile,
          },
        ],
      },
    });

    textarea.dispatchEvent(pasteEvent);
    expect(onStageFiles).toHaveBeenCalledWith([fakeFile]);
  });

  it('asks the user to choose when two connections verified the spawn endpoint', async () => {
    const user = userEvent.setup();
    const onSelectConnection = vi.fn();
    vi.mocked(listConnections).mockResolvedValue([
      claudeConnection('conn-a', 'Claude work'),
      claudeConnection('conn-b', 'Claude personal'),
    ]);

    render(
      <ChatComposer
        {...defaultProps}
        prompt=""
        onSelectConnection={onSelectConnection}
      />
    );

    const trigger = await screen.findByRole('combobox', { name: /connection/i });
    expect(trigger).toHaveTextContent('Choose connection');

    await user.click(trigger);
    await user.click(await screen.findByText('Claude personal'));

    expect(onSelectConnection).toHaveBeenCalledWith('conn-b');
  });

  it('binds without asking when a single connection verified the spawn endpoint', async () => {
    vi.mocked(listConnections).mockResolvedValue([claudeConnection('conn-a', 'Claude work')]);

    render(<ChatComposer {...defaultProps} prompt="" onSelectConnection={vi.fn()} />);

    await waitFor(() => expect(listConnections).toHaveBeenCalled());
    expect(screen.queryByRole('combobox', { name: /connection/i })).toBeNull();
  });

  it('does not render a manual refresh row in the model menu', async () => {
    const user = userEvent.setup();
    const onRefreshModels = vi.fn();

    render(
      <ChatComposer
        {...defaultProps}
        prompt=""
        onRefreshModels={onRefreshModels}
        isRefreshingModels={true}
      />
    );

    await user.click(screen.getByRole('combobox', { name: /model/i }));
    expect(await screen.findByRole('option', { name: /Automatic/i })).toBeInTheDocument();
    expect(screen.queryByText(/Claude Opus 5.5/i)).toBeNull();

    expect(screen.queryByText(/refresh available models/i)).toBeNull();
    expect(screen.queryByText(/checking live models/i)).toBeNull();
    expect(screen.queryByText(/syncing/i)).toBeNull();
    expect(onRefreshModels).not.toHaveBeenCalled();
  });

  it('renders model rows from the supplied driver declaration', async () => {
    const user = userEvent.setup();
    const declaration = {
      ...declarationFromCatalog({ provider: 'claude' }),
      models: [{ id: 'declared-model', label: 'Declared Model', detail: 'Supplied by the session' }],
    };

    render(<ChatComposer {...defaultProps} declaration={declaration} prompt="" />);

    await user.click(screen.getByRole('combobox', { name: /model/i }));
    expect(await screen.findByText('Declared Model')).toBeInTheDocument();
    expect(screen.queryByText('Claude Opus 5.5')).toBeNull();
  });

  it('renders permission rows from the supplied driver declaration', async () => {
    const user = userEvent.setup();
    const declaration = {
      ...declarationFromCatalog({ provider: 'claude' }),
      permission: [{ id: 'readOnly', label: 'Read only only', detail: 'No changes' }],
    };

    render(<ChatComposer {...defaultProps} declaration={declaration} prompt="" />);

    await user.click(screen.getByRole('combobox', { name: /permission/i }));
    expect(await screen.findByText('Read only only')).toBeInTheDocument();
    expect(screen.queryByText('Full access')).toBeNull();
  });

  it('exposes mode-specific trigger classes, tooltip, and collapsible label/chevron markers on PermissionPickerPopover', () => {
    const declaration = declarationFromCatalog({ provider: 'claude' });
    const { rerender } = render(
      <ChatComposer {...defaultProps} declaration={declaration} threadMode="fullAccess" prompt="" />
    );

    const trigger = screen.getByTestId('composer-permission-trigger');
    expect(trigger).toHaveAttribute('data-permission-mode', 'fullAccess');
    expect(trigger).toHaveClass('kite-composer-permission-trigger', 'kite-composer-permission-trigger--full-access');
    expect(trigger).toHaveAttribute('title', 'Permission mode: Full access');
    expect(trigger.querySelector('.kite-composer-permission-label')).toHaveTextContent('Full access');
    expect(trigger.querySelector('.kite-composer-permission-chevron')).not.toBeNull();
    expect(trigger.querySelector('.kite-composer-permission-icon--full-access')).not.toBeNull();

    rerender(<ChatComposer {...defaultProps} declaration={declaration} threadMode="readOnly" prompt="" />);
    expect(trigger).toHaveAttribute('data-permission-mode', 'readOnly');
    expect(trigger).toHaveClass('kite-composer-permission-trigger--read-only');
    expect(trigger.querySelector('.kite-composer-permission-icon--read-only')).not.toBeNull();

    rerender(<ChatComposer {...defaultProps} declaration={declaration} threadMode="acceptEdits" prompt="" />);
    expect(trigger).toHaveAttribute('data-permission-mode', 'acceptEdits');
    expect(trigger).toHaveClass('kite-composer-permission-trigger--default');
    expect(trigger.querySelector('.kite-composer-permission-icon--default')).not.toBeNull();
  });

  it('surfaces undeclared reasoning effort reason inside the unified Model popover without rendering a separate footer pill', async () => {
    const user = userEvent.setup();
    const reason = 'The connected driver did not declare reasoning effort levels.';
    const declaration = {
      ...declarationFromCatalog({ provider: 'claude' }),
      effort: null,
      unlistedReasons: { effort: reason },
    };

    render(<ChatComposer {...defaultProps} declaration={declaration} prompt="" />);

    expect(screen.queryByRole('combobox', { name: /reasoning effort/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: /work mode and agent/i })).not.toBeInTheDocument();

    await user.click(screen.getByRole('combobox', { name: 'Model' }));
    expect(screen.getByTestId('model-picker-effort-reason')).toHaveTextContent(reason);
  });

  it('keeps the previous send behavior with a declaration-driven composer', async () => {
    const user = userEvent.setup();
    const onSend = vi.fn();

    render(<ChatComposer {...defaultProps} prompt="Explain this file" onSend={onSend} />);

    await user.click(screen.getByTitle(/Send prompt/i));
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it('filters the @ menu and inserts a thread id without sending or mutating the list', async () => {
    const user = userEvent.setup();
    const onSend = vi.fn();
    const threads = [{ id: 'auth-1', title: 'Auth flow' }];
    const before = threads.map((thread) => ({ ...thread }));

    function Harness() {
      const [prompt, setPrompt] = useState('');
      return (
        <ChatComposer
          {...defaultProps}
          prompt={prompt}
          onChangePrompt={setPrompt}
          onSend={onSend}
          files={['src/main.rs', 'README.md']}
          threads={threads}
          models={['gpt-5']}
        />
      );
    }

    render(<Harness />);
    await user.click(screen.getByRole('textbox'));
    await user.type(screen.getByRole('textbox'), '@src');

    expect(screen.getByRole('listbox', { name: 'Mentions' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'src/main.rs' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'README.md' })).not.toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Auth flow' })).not.toBeInTheDocument();

    await user.clear(screen.getByRole('textbox'));
    await user.type(screen.getByRole('textbox'), '@Auth');
    await user.click(screen.getByRole('option', { name: 'Auth flow' }));

    expect(onSend).not.toHaveBeenCalled();
    expect(threads).toEqual(before);
    expect(screen.getByText('auth-1')).toBeInTheDocument();
    expect(screen.queryByText('@Auth')).not.toBeInTheDocument();
    expect(screen.queryByText('@auth-1')).not.toBeInTheDocument();
  });

  it('inserts a file or thread chip at the caret when the drag payload is a Kite entry', () => {
    const onChangePrompt = vi.fn();
    render(<ChatComposer {...defaultProps} prompt="Hello world" onChangePrompt={onChangePrompt} />);
    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement;
    textarea.focus();
    textarea.setSelectionRange(6, 6);
    fireEvent.select(textarea);

    fireEvent.drop(document.querySelector('[data-slot="composer-main"]') as Element, {
      dataTransfer: {
        types: ['application/x-kite-files-entry'],
        getData: (type: string) =>
          type === 'application/x-kite-files-entry' ? JSON.stringify({ relativePath: 'src/main.rs' }) : '',
      },
    });

    const fileDraft = onChangePrompt.mock.calls[onChangePrompt.mock.calls.length - 1]?.[0] as string;
    expect(fileDraft).not.toContain('@src/main.rs');
    expect(fileDraft.startsWith('Hello ')).toBe(true);
    expect(fileDraft.endsWith('world')).toBe(true);
    expect(decodeMention(fileDraft.slice(6, fileDraft.indexOf('world')))?.id).toBe('src/main.rs');

    onChangePrompt.mockClear();
    textarea.setSelectionRange(6, 6);
    fireEvent.select(textarea);
    fireEvent.drop(document.querySelector('[data-slot="composer-main"]') as Element, {
      dataTransfer: {
        types: ['application/x-kite-thread'],
        getData: (type: string) => (type === 'application/x-kite-thread' ? 'auth-1' : ''),
      },
    });
    const threadDraft = onChangePrompt.mock.calls[onChangePrompt.mock.calls.length - 1]?.[0] as string;
    expect(threadDraft).not.toContain('@auth-1');
    expect(decodeMention(threadDraft.slice(6, threadDraft.indexOf('world')))?.kind).toBe('thread');
  });

  it('inserts a terminal excerpt chip from kite:terminal-excerpt', () => {
    const onChangePrompt = vi.fn();
    render(<ChatComposer {...defaultProps} prompt="Hello world" onChangePrompt={onChangePrompt} />);
    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement;
    textarea.focus();
    textarea.setSelectionRange(6, 6);
    fireEvent.select(textarea);
    window.dispatchEvent(
      new CustomEvent('kite:terminal-excerpt', {
        detail: { terminalId: '1', startLine: 12, endLine: 28 },
      }),
    );
    const next = onChangePrompt.mock.calls[onChangePrompt.mock.calls.length - 1]?.[0] as string;
    const mention = mentionFromTerminalExcerpt({ terminalId: '1', startLine: 12, endLine: 28 });
    expect(next).not.toContain('@');
    expect(decodeMention(next.slice(6, next.indexOf('world')))).toEqual(mention);
  });

  it('deletes a rendered mention chip with one Backspace and copies a markdown link', () => {
    const onChangePrompt = vi.fn();
    const token = encodeMention({ kind: 'file', id: 'src/main.rs', label: 'src/main.rs' });
    render(<ChatComposer {...defaultProps} prompt={`x${token}y`} onChangePrompt={onChangePrompt} />);
    expect(screen.getByText('src/main.rs')).toBeInTheDocument();
    expect(screen.queryByText(token)).not.toBeInTheDocument();

    const after = screen.getAllByRole('textbox')[1] as HTMLTextAreaElement;
    after.focus();
    after.setSelectionRange(0, 0);
    fireEvent.keyDown(after, { key: 'Backspace' });
    expect(onChangePrompt).toHaveBeenCalledWith('xy');

    const setData = vi.fn();
    fireEvent.copy(screen.getByText('src/main.rs'), {
      clipboardData: { setData, getData: () => '' },
    });
    expect(setData).toHaveBeenCalledWith('text/plain', '[src/main.rs](src/main.rs)');
    expect(setData).toHaveBeenCalledWith(KITE_MENTION_MIME, token);
  });

  it('offers Attach again when a stashed upload is older than 24 hours', async () => {
    const user = userEvent.setup();
    const onChangePrompt = vi.fn();
    const onPickAttachments = vi.fn();
    const initialStashes: StashEntry[] = [
      { id: 'stash-0', text: 'remember this', savedAt: 0, filesUploadedHere: 'lab' },
    ];
    render(
      <ChatComposer
        {...defaultProps}
        prompt=""
        onChangePrompt={onChangePrompt}
        onPickAttachments={onPickAttachments}
        initialStashes={initialStashes}
        stashEnvironment="lab"
      />,
    );
    await user.click(screen.getByRole('textbox'));
    await user.keyboard('{Control>}s{/Control}');
    expect(onChangePrompt).toHaveBeenCalledWith('remember this');
    await user.click(screen.getByRole('button', { name: 'Attach again' }));
    expect(onPickAttachments).toHaveBeenCalled();
  });

  it('does not restore uploaded stash files from another environment', async () => {
    const user = userEvent.setup();
    const onChangePrompt = vi.fn();
    render(
      <ChatComposer
        {...defaultProps}
        prompt=""
        onChangePrompt={onChangePrompt}
        initialStashes={[
          { id: 'stash-1', text: 'remember this', savedAt: Date.now(), filesUploadedHere: 'lab' },
        ]}
        stashEnvironment="other"
      />,
    );
    await user.click(screen.getByRole('textbox'));
    await user.keyboard('{Control>}s{/Control}');
    expect(onChangePrompt).toHaveBeenCalledWith('remember this');
    expect(screen.getByText('Uploaded files stay in the environment that saved them.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Attach again' })).not.toBeInTheDocument();
  });

  it('still restores a text-only stash without asking to attach again', async () => {
    const user = userEvent.setup();
    const onChangePrompt = vi.fn();
    render(
      <ChatComposer
        {...defaultProps}
        prompt=""
        onChangePrompt={onChangePrompt}
        initialStashes={[{ id: 'stash-2', text: 'remember this', savedAt: 0 }]}
      />,
    );
    await user.click(screen.getByRole('textbox'));
    await user.keyboard('{Control>}s{/Control}');
    expect(onChangePrompt).toHaveBeenCalledWith('remember this');
    expect(screen.queryByRole('button', { name: 'Attach again' })).not.toBeInTheDocument();
  });

  it('sends a mid-message /goal as a normal message and still opens a leading /side', async () => {
    const user = userEvent.setup();
    const onSend = vi.fn();
    const onChangePrompt = vi.fn();
    const view = render(
      <ChatComposer
        {...defaultProps}
        threadProvider="codex"
        prompt="ship /goal now"
        onSend={onSend}
        onChangePrompt={onChangePrompt}
      />,
    );
    await user.click(screen.getByRole('textbox'));
    await user.keyboard('{Enter}');
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('status', { name: /goal/i })).not.toBeInTheDocument();

    onSend.mockClear();
    view.rerender(
      <ChatComposer
        {...defaultProps}
        prompt="/side look"
        onSend={onSend}
        onChangePrompt={onChangePrompt}
      />,
    );
    await user.click(screen.getByRole('textbox'));
    await user.keyboard('{Enter}');
    expect(onSend).not.toHaveBeenCalled();
    expect(onChangePrompt).toHaveBeenCalledWith('');
    expect(screen.getByText('Side: look')).toBeInTheDocument();
  });

  it('reports goal stop from the interrupt button without dropping the goal', async () => {
    const user = userEvent.setup();
    const onStop = vi.fn();
    const onGoalStop = vi.fn();
    render(
      <ChatComposer
        {...defaultProps}
        running
        prompt=""
        goal="tests pass"
        onStop={onStop}
        onGoalStop={onGoalStop}
      />,
    );
    await user.click(screen.getByTitle(/Interrupt/i));
    expect(onStop).toHaveBeenCalledTimes(1);
    expect(onGoalStop).toHaveBeenCalledWith(composerGoalStop('claude', 'tests pass'));
  });

  it('inserts dropped prompts, file/thread mentions, and files while running', () => {
    const onChangePrompt = vi.fn();
    const onStageFiles = vi.fn();
    const view = render(
      <ChatComposer
        {...defaultProps}
        prompt=""
        onChangePrompt={onChangePrompt}
        onStageFiles={onStageFiles}
      />,
    );
    fireEvent.drop(document.querySelector('[data-slot="composer-main"]') as Element, {
      dataTransfer: {
        types: ['application/x-kite-prompt'],
        getData: (type: string) => (type === 'application/x-kite-prompt' ? 'saved prompt' : ''),
      },
    });
    expect(onChangePrompt).toHaveBeenCalledWith('saved prompt');

    onChangePrompt.mockClear();
    view.rerender(
      <ChatComposer
        {...defaultProps}
        running
        prompt="Hello"
        onChangePrompt={onChangePrompt}
        onStageFiles={onStageFiles}
      />,
    );
    fireEvent.drop(document.querySelector('[data-slot="composer-main"]') as Element, {
      dataTransfer: {
        types: ['application/x-kite-files-entry'],
        getData: () => JSON.stringify({ relativePath: 'src/main.rs' }),
      },
    });
    const droppedDraft = onChangePrompt.mock.calls[0]?.[0] as string;
    expect(droppedDraft).toBeDefined();
    expect(decodeMention(droppedDraft.slice('Hello'.length))?.id).toBe('src/main.rs');

    const droppedFile = new File(['abc'], 'diagram.png', { type: 'image/png' });
    fireEvent.drop(document.querySelector('[data-slot="composer-main"]') as Element, {
      dataTransfer: {
        types: ['Files'],
        files: [droppedFile],
      },
    });
    expect(onStageFiles).toHaveBeenCalledWith([droppedFile]);
  });

  it('refuses /compact on other providers and asks codex or claude to compact without sending the slash text', async () => {
    const user = userEvent.setup();
    const refusedSends: string[] = [];
    const onCompact = vi.fn();

    function PromptHarness({
      provider,
      initial,
      onSend,
      compact,
    }: {
      provider: 'grok' | 'codex';
      initial: string;
      onSend: (text: string) => void;
      compact?: () => void;
    }) {
      const [prompt, setPrompt] = useState(initial);
      return (
        <ChatComposer
          {...defaultProps}
          threadProvider={provider}
          prompt={prompt}
          onChangePrompt={setPrompt}
          onSend={() => onSend(prompt)}
          onCompact={compact}
        />
      );
    }

    const refused = render(
      <PromptHarness key="grok" provider="grok" initial="/compact" onSend={(text) => refusedSends.push(text)} compact={onCompact} />,
    );
    await user.click(screen.getByRole('textbox'));
    await user.keyboard('{Enter}');
    expect(onCompact).toHaveBeenCalledTimes(1);
    expect(refusedSends).toEqual([]);
    expect(screen.queryByText('This provider cannot compact.')).not.toBeInTheDocument();

    onCompact.mockClear();
    const askedSends: string[] = [];
    refused.rerender(
      <PromptHarness key="codex" provider="codex" initial="  /compact  " onSend={(text) => askedSends.push(text)} compact={onCompact} />,
    );
    await user.click(screen.getByRole('textbox'));
    await user.keyboard('{Enter}');
    expect(onCompact).toHaveBeenCalledTimes(1);
    expect(askedSends).toEqual([]);
    expect(screen.queryByText('This provider cannot compact.')).not.toBeInTheDocument();
  });

  it('arms a dismissible New session notice and marks only the next real message fresh', async () => {
    const user = userEvent.setup();
    const onFreshContext = vi.fn();
    const sent: string[] = [];

    function ClearHarness() {
      const [prompt, setPrompt] = useState('/clear');
      return (
        <ChatComposer
          {...defaultProps}
          threadProvider="grok"
          prompt={prompt}
          onChangePrompt={setPrompt}
          onSend={() => {
            sent.push(prompt);
            setPrompt('');
          }}
          onFreshContext={onFreshContext}
        />
      );
    }

    render(<ClearHarness />);
    const textbox = screen.getByRole('textbox');
    await user.click(textbox);
    await user.keyboard('{Enter}');
    expect(screen.getByText('New session')).toBeInTheDocument();
    expect(sent).toEqual([]);
    expect(onFreshContext).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText('New session')).not.toBeInTheDocument();
    await user.type(textbox, 'kept');
    await user.keyboard('{Enter}');
    expect(onFreshContext).not.toHaveBeenCalled();
    expect(sent).toEqual(['kept']);

    sent.length = 0;
    await user.clear(textbox);
    await user.type(textbox, '/clear');
    await user.keyboard('{Enter}');
    expect(screen.getByText('New session')).toBeInTheDocument();
    await user.type(textbox, 'hello');
    await user.keyboard('{Enter}');
    expect(onFreshContext).toHaveBeenCalledTimes(1);
    expect(sent).toEqual(['hello']);
    expect(screen.queryByText('New session')).not.toBeInTheDocument();

    await user.type(textbox, 'again');
    await user.keyboard('{Enter}');
    expect(onFreshContext).toHaveBeenCalledTimes(1);
    expect(sent).toEqual(['hello', 'again']);
  });

  it('keeps /compact and /clear in the middle of a message as normal text', async () => {
    const user = userEvent.setup();
    const sent: string[] = [];
    const onCompact = vi.fn();
    const onFreshContext = vi.fn();

    function MidHarness({ initial }: { initial: string }) {
      const [prompt, setPrompt] = useState(initial);
      return (
        <ChatComposer
          {...defaultProps}
          threadProvider="codex"
          prompt={prompt}
          onChangePrompt={setPrompt}
          onSend={() => sent.push(prompt)}
          onCompact={onCompact}
          onFreshContext={onFreshContext}
        />
      );
    }

    const view = render(<MidHarness key="compact" initial="please /compact" />);
    await user.click(screen.getByRole('textbox'));
    await user.keyboard('{Enter}');
    expect(sent).toEqual(['please /compact']);
    expect(onCompact).not.toHaveBeenCalled();
    expect(screen.queryByText('This provider cannot compact.')).not.toBeInTheDocument();

    view.rerender(<MidHarness key="clear" initial="see /clear later" />);
    await user.click(screen.getByRole('textbox'));
    await user.keyboard('{Enter}');
    expect(sent).toEqual(['please /compact', 'see /clear later']);
    expect(screen.queryByText('New session')).not.toBeInTheDocument();
    expect(onFreshContext).not.toHaveBeenCalled();
  });

  it('does not queue a whole-message /clear while a turn is running', async () => {
    const user = userEvent.setup();
    const onQueue = vi.fn();
    const onSend = vi.fn();
    render(
      <ChatComposer
        {...defaultProps}
        running
        threadProvider="claude"
        prompt="/clear"
        onSend={onSend}
        onQueue={onQueue}
      />,
    );
    await user.click(screen.getByRole('textbox'));
    await user.keyboard('{Enter}');
    expect(onQueue).not.toHaveBeenCalled();
    expect(onSend).not.toHaveBeenCalled();
    expect(screen.getByText('New session')).toBeInTheDocument();
  });

  it('enables sending and queueing for attachment-only messages and renders image thumbnails', async () => {
    const user = userEvent.setup();
    const onSend = vi.fn();
    const onQueue = vi.fn();
    const imageAtt = {
      resourceId: 'att-img-1',
      displayName: 'pasted-image.png',
      isDirectory: false,
      byteSize: 2048,
      mimeType: 'image/png',
      path: 'C:/tmp/pasted-image.png',
      previewDataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    };

    const { rerender } = render(
      <ChatComposer
        {...defaultProps}
        running={false}
        prompt=""
        attachments={[imageAtt]}
        onSend={onSend}
        onQueue={onQueue}
      />,
    );

    const thumb = document.querySelector('.kite-composer-attachment-thumb') as HTMLImageElement | null;
    expect(thumb).not.toBeNull();
    expect(thumb?.getAttribute('src')).toContain('data:image/png;base64,');

    const sendBtn = screen.getByTitle(/Send prompt/i);
    expect(sendBtn).not.toBeDisabled();
    await user.click(sendBtn);
    expect(onSend).toHaveBeenCalledTimes(1);

    rerender(
      <ChatComposer
        {...defaultProps}
        running={true}
        prompt=""
        attachments={[imageAtt]}
        onSend={onSend}
        onQueue={onQueue}
      />,
    );

    const queueBtn = screen.getByRole('button', { name: 'Queue' });
    expect(queueBtn).not.toBeDisabled();
    await user.click(queueBtn);
    expect(onQueue).toHaveBeenCalledWith('', [imageAtt]);
  });

  it('supports Steer on Ctrl+Enter while running, Alt+ArrowUp to edit last queued item, and Escape to cancel queue edit', async () => {
    const onSteer = vi.fn();
    const onEditLastQueued = vi.fn();
    const onCancelQueueEdit = vi.fn();
    const imageAtt = {
      resourceId: 'att-1',
      displayName: 'diagram.png',
      isDirectory: false,
      byteSize: 512,
    };

    const { rerender } = render(
      <ChatComposer
        {...defaultProps}
        running={true}
        prompt="Redirect focus to auth"
        attachments={[imageAtt]}
        onSteer={onSteer}
        onEditLastQueued={onEditLastQueued}
      />,
    );

    const textbox = screen.getByRole('textbox');
    fireEvent.keyDown(textbox, { key: 'Enter', ctrlKey: true });
    expect(onSteer).toHaveBeenCalledWith('Redirect focus to auth', [imageAtt]);

    rerender(
      <ChatComposer
        {...defaultProps}
        running={true}
        prompt=""
        attachments={[]}
        onEditLastQueued={onEditLastQueued}
      />,
    );
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'ArrowUp', altKey: true });
    expect(onEditLastQueued).toHaveBeenCalledTimes(1);

    rerender(
      <ChatComposer
        {...defaultProps}
        running={true}
        prompt="Editing queued row"
        editingQueuedId="q-1"
        onQueue={vi.fn()}
        onCancelQueueEdit={onCancelQueueEdit}
      />,
    );
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' });
    expect(onCancelQueueEdit).toHaveBeenCalledTimes(1);
  });

  it('shows ComposerContextStrip on draft conversations and hides it once the conversation starts', async () => {
    const { rerender } = render(
      <ChatComposer
        {...defaultProps}
        threadItems={[]}
        running={false}
        threadWorkspaceId="ws-1"
        threadWorkspaceName="kite"
        threadBranch="feat/response-thread"
      />,
    );

    expect(screen.getByTitle('Select workspace environment')).toBeInTheDocument();
    expect(screen.getByTitle(/Git branch: feat\/response-thread/i)).toBeInTheDocument();

    // Open branch menu before starting to ensure starting dismisses any open strip menu
    fireEvent.click(screen.getByTitle(/Git branch: feat\/response-thread/i));
    expect(screen.getByRole('dialog', { name: 'Select Git Branch' })).toBeInTheDocument();

    rerender(
      <ChatComposer
        {...defaultProps}
        threadItems={[
          {
            id: 'u-start',
            kind: 'user',
            text: 'Start the task',
            title: null,
            detail: null,
            status: null,
            streaming: false,
            exitCode: null,
            createdAtUnixMs: 1000,
            attachments: [],
          },
        ]}
        running={true}
        threadWorkspaceId="ws-1"
        threadWorkspaceName="kite"
        threadBranch="feat/response-thread"
      />,
    );

    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Select Git Branch' })).not.toBeInTheDocument();
      expect(screen.queryByTitle('Select workspace environment')).not.toBeInTheDocument();
      expect(screen.queryByTitle(/Git branch: feat\/response-thread/i)).not.toBeInTheDocument();
    });

    // Mounting an already-started conversation keeps the strip unmounted immediately
    const startedView = render(
      <ChatComposer
        {...defaultProps}
        threadId="thread-started"
        conversationStarted={true}
        threadWorkspaceId="ws-1"
        threadWorkspaceName="kite"
        threadBranch="main"
      />,
    );
    expect(
      startedView.container.querySelector('[data-slot="composer-context-strip"]'),
    ).toBeNull();
  });

  it('keeps paste, attach menu, dictation, voice mode, config pickers, and follow-up placeholder interactive while running', async () => {
    const user = userEvent.setup();
    vi.mocked(invokeCommand).mockImplementation(async (cmd) => {
      if (cmd === 'read_dictation_availability') {
        return { canStart: true, canRequestPermission: false, guidance: '' };
      }
      if (cmd === 'start_dictation') return { ok: true };
      return null;
    });
    const onStageFiles = vi.fn();
    const onPickAttachments = vi.fn();
    const onStartVoiceMode = vi.fn();
    const onUpdateConfig = vi.fn();

    render(
      <ChatComposer
        {...defaultProps}
        running={true}
        prompt=""
        onQueue={vi.fn()}
        onSteer={vi.fn()}
        onStageFiles={onStageFiles}
        onPickAttachments={onPickAttachments}
        onStartVoiceMode={onStartVoiceMode}
        onUpdateConfig={onUpdateConfig}
      />,
    );

    const textbox = screen.getByRole('textbox');
    expect(textbox).toHaveAttribute('placeholder', 'Write a follow-up while your agent works…');

    // Paste image while running
    const pastedImage = new File(['png'], 'screenshot.png', { type: 'image/png' });
    const imgPaste = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(imgPaste, 'clipboardData', {
      value: { files: [pastedImage], items: [] },
    });
    textbox.dispatchEvent(imgPaste);
    expect(onStageFiles).toHaveBeenCalledWith([pastedImage]);

    // Paste >=32 KiB text while running converts to file
    onStageFiles.mockClear();
    const bigText = 'x'.repeat(32 * 1024);
    const textPaste = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(textPaste, 'clipboardData', {
      value: { files: [], items: [], getData: (t: string) => (t === 'text/plain' ? bigText : '') },
    });
    textbox.dispatchEvent(textPaste);
    expect(onStageFiles).toHaveBeenCalledTimes(1);
    expect(onStageFiles.mock.calls[0]?.[0]?.[0]?.name).toBe('pasted-text.txt');

    // Attach menu works while running
    const attachBtn = screen.getByRole('button', { name: 'Attach files or a folder' });
    expect(attachBtn).not.toBeDisabled();
    await user.click(attachBtn);
    await user.click(await screen.findByText('Add files…'));
    expect(onPickAttachments).toHaveBeenCalledWith('files');

    // Dictation works while running
    const dictateBtn = screen.getByRole('button', { name: 'Dictate message' });
    await waitFor(() => expect(dictateBtn).not.toBeDisabled());
    await user.click(dictateBtn);
    expect(invokeCommand).toHaveBeenCalledWith(
      'start_dictation',
      expect.objectContaining({ supportedSchemaVersion: 1 }),
    );

    // Voice mode works while running
    const voiceBtn = screen.getByLabelText('Start voice session');
    expect(voiceBtn).not.toBeDisabled();
    await user.click(voiceBtn);
    expect(onStartVoiceMode).toHaveBeenCalledTimes(1);

    // Config pickers stay enabled while running
    const modelPicker = screen.getByRole('combobox', { name: /model/i });
    expect(modelPicker).not.toBeDisabled();
    await user.click(modelPicker);
    await user.click(await screen.findByRole('option', { name: /Automatic/i }));
    expect(onUpdateConfig).toHaveBeenCalledWith({ model: null });
  });

  it('supports Steer across any provider with onSteer and disables queue/steer when draft exceeds 120,000 chars', () => {
    const onSteer = vi.fn();
    const onQueue = vi.fn();
    const { rerender } = render(
      <ChatComposer
        {...defaultProps}
        threadProvider="antigravity"
        declaration={declarationFromCatalog({ provider: 'antigravity' })}
        running={true}
        prompt="Steer antigravity now"
        onSteer={onSteer}
        onQueue={onQueue}
      />,
    );

    const textbox = screen.getByRole('textbox');
    fireEvent.keyDown(textbox, { key: 'Enter', ctrlKey: true });
    expect(onSteer).toHaveBeenCalledWith('Steer antigravity now', []);

    // Holding Ctrl flips Queue -> Steer even on gemini
    rerender(
      <ChatComposer
        {...defaultProps}
        threadProvider="gemini"
        declaration={declarationFromCatalog({ provider: 'gemini' })}
        running={true}
        prompt="Steer gemini"
        onSteer={onSteer}
        onQueue={onQueue}
      />,
    );
    fireEvent.keyDown(window, { key: 'Control' });
    const steerBtn = screen.getByRole('button', { name: 'Steer' });
    expect(steerBtn).not.toBeDisabled();
    fireEvent.click(steerBtn);
    expect(onSteer).toHaveBeenCalledWith('Steer gemini', []);

    // Over 120,000 chars disables Steer and Queue buttons
    rerender(
      <ChatComposer
        {...defaultProps}
        threadProvider="gemini"
        declaration={declarationFromCatalog({ provider: 'gemini' })}
        running={true}
        prompt={'a'.repeat(120_001)}
        onSteer={onSteer}
        onQueue={onQueue}
      />,
    );
    expect(screen.getByRole('button', { name: 'Steer' })).toBeDisabled();

    fireEvent.keyUp(window, { key: 'Control' });
    expect(screen.getByRole('button', { name: 'Queue' })).toBeDisabled();
  });

  it('switches default running follow-up button between Queue and Steer from saved preference', () => {
    localStorage.setItem('kite_default_follow_up', 'steer');
    try {
      const onSteer = vi.fn();
      const onQueue = vi.fn();
      render(
        <ChatComposer
          {...defaultProps}
          threadProvider="antigravity"
          declaration={declarationFromCatalog({ provider: 'antigravity' })}
          running={true}
          prompt="Steer by default"
          onSteer={onSteer}
          onQueue={onQueue}
        />,
      );

      const steerBtn = screen.getByRole('button', { name: 'Steer' });
      fireEvent.click(steerBtn);
      expect(onSteer).toHaveBeenCalledWith('Steer by default', []);

      // Holding Ctrl flips default Steer -> Queue
      fireEvent.keyDown(window, { key: 'Control' });
      const queueBtn = screen.getByRole('button', { name: 'Queue' });
      fireEvent.click(queueBtn);
      expect(onQueue).toHaveBeenCalledWith('Steer by default', []);
      fireEvent.keyUp(window, { key: 'Control' });

      // Plain Enter steers when default preference is Steer, and Ctrl+Enter flips to Queue
      onSteer.mockClear();
      onQueue.mockClear();
      const textbox = screen.getByRole('textbox');
      fireEvent.keyDown(textbox, { key: 'Enter' });
      expect(onSteer).toHaveBeenCalledWith('Steer by default', []);
      fireEvent.keyDown(textbox, { key: 'Enter', ctrlKey: true });
      expect(onQueue).toHaveBeenCalledWith('Steer by default', []);
    } finally {
      localStorage.removeItem('kite_default_follow_up');
    }
  });

  it('preserves composer prompt text when async onSteer resolves false after cancel failure', async () => {
    const onChangePrompt = vi.fn();
    const onSteer = vi.fn().mockResolvedValue(false);
    render(
      <ChatComposer
        {...defaultProps}
        running={true}
        prompt="Keep my text if abort fails"
        onChangePrompt={onChangePrompt}
        onSteer={onSteer}
        onQueue={vi.fn()}
      />,
    );

    const textbox = screen.getByRole('textbox');
    fireEvent.keyDown(textbox, { key: 'Enter', ctrlKey: true });
    expect(onSteer).toHaveBeenCalledWith('Keep my text if abort fails', []);
    await Promise.resolve();
    await Promise.resolve();
    expect(onChangePrompt).not.toHaveBeenCalledWith('');
  });

  it('connects changedFiles directly atop ComposerSurface.Main and expands cleanly', async () => {
    const onOpenTurnDiff = vi.fn();
    const onOpenChangedFile = vi.fn();
    const { container } = render(
      <ChatComposer
        {...defaultProps}
        changedFiles={[
          { path: 'src/App.tsx', additions: 9, deletions: 2 },
          { path: 'src/index.css', additions: 3, deletions: 1 },
        ]}
        changedFilesWorkspaceName="kite"
        onOpenTurnDiff={onOpenTurnDiff}
        onOpenChangedFile={onOpenChangedFile}
      />,
    );

    const shell = container.querySelector('[data-slot="composer-shell"]') ?? container.querySelector('.kite-composer-shell');
    const topStrip = container.querySelector('[data-slot="composer-top-strip"]');
    const mainCard = container.querySelector('[data-slot="composer-main"]');
    expect(shell).not.toBeNull();
    expect(topStrip).not.toBeNull();
    expect(mainCard).not.toBeNull();
    expect(shell!.contains(topStrip!)).toBe(true);
    expect(topStrip!.compareDocumentPosition(mainCard!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);

    expect(screen.getByText('2 changed files')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Expand changed files' }));
    expect(screen.getByText('src/App.tsx')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /src\/App\.tsx/i }));
    expect(onOpenChangedFile).toHaveBeenCalledWith('src/App.tsx');

    fireEvent.click(screen.getByRole('button', { name: 'Open diff' }));
    expect(onOpenTurnDiff).toHaveBeenCalledTimes(1);
  });

  it('docks queuedRunsSlot inside .kite-composer-shell above changedFiles and ComposerSurface.Main', () => {
    const queuedNode = (
      <QueuedRunsControl
        rows={[{ id: 'q-slot-1', text: 'Follow-up docked inside shell' }]}
        expanded={false}
        onToggle={vi.fn()}
        onSendNow={vi.fn()}
        onEdit={vi.fn()}
        onRemove={vi.fn()}
      />
    );

    const { container, rerender } = render(
      <ChatComposer
        {...defaultProps}
        running={true}
        queuedRunsSlot={queuedNode}
      />,
    );

    const shell = container.querySelector('.kite-composer-shell');
    const mainCard = container.querySelector('[data-slot="composer-main"]');
    const queueRegion = screen.getByRole('region', { name: 'Queued messages' });
    expect(shell).not.toBeNull();
    expect(mainCard).not.toBeNull();
    expect(shell).toHaveAttribute('data-top-fused', 'true');
    expect(shell!.contains(queueRegion)).toBe(true);
    expect(queueRegion).toHaveAttribute('data-slot', 'queued-runs-card');
    expect(queueRegion.compareDocumentPosition(mainCard!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);

    // Coexistence with changedFiles keeps queued card cleanly above the flush changedFiles strip
    rerender(
      <ChatComposer
        {...defaultProps}
        running={true}
        changedFiles={[{ path: 'src/App.tsx', additions: 4, deletions: 1 }]}
        queuedRunsSlot={queuedNode}
      />,
    );
    expect(shell).not.toHaveAttribute('data-top-fused', 'true');
    const changedFilesStrip = shell!.querySelector('[data-slot="composer-top-strip"]');
    expect(changedFilesStrip).not.toBeNull();
    expect(changedFilesStrip!.getAttribute('aria-label')).toBe('1 changed file');
    expect(queueRegion.compareDocumentPosition(changedFilesStrip!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(changedFilesStrip!.compareDocumentPosition(mainCard!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);

    // Docked approval card does not claim flushTop when queuedRunsSlot sits above composer
    rerender(
      <ChatComposer
        {...defaultProps}
        running={true}
        queuedRunsSlot={queuedNode}
        pendingApproval={{
          id: 'req-q-1',
          toolName: 'bash',
          title: 'Run tests',
          detail: 'npm test',
          risk: 'medium',
          impact: 'Runs workspace test suite',
        }}
        approvalDisplay="docked"
        onApprovalDecision={vi.fn()}
      />,
    );
    const approvalCard = screen.getByTestId('chat-approval-card');
    expect(approvalCard.className).not.toContain('chat-approval-card--flush');
  });

  it('supports keyboard ArrowDown/ArrowUp/Enter navigation on @agent mention autocomplete', async () => {
    const user = userEvent.setup();
    const agents = [
      { id: 'ship-guard', name: 'Ship Guard', engine: 'antigravity' },
      { id: 'discovery-architect', name: 'Discovery Architect', engine: 'antigravity' },
    ];

    function MentionHarness() {
      const [prompt, setPrompt] = useState('');
      return (
        <ChatComposer
          {...defaultProps}
          prompt={prompt}
          agents={agents}
          onChangePrompt={setPrompt}
        />
      );
    }

    render(<MentionHarness />);
    const textbox = screen.getByRole('textbox') as HTMLTextAreaElement;
    await user.click(textbox);
    await user.type(textbox, '@');

    const listbox = screen.getByRole('listbox', { name: 'Mentions' });
    expect(listbox).toBeInTheDocument();
    const options = screen.getAllByRole('option');
    expect(options.map((el) => el.textContent)).toEqual(['@Ship Guard', '@Discovery Architect']);
    expect(options[0]).toHaveAttribute('aria-selected', 'true');

    fireEvent.keyDown(textbox, { key: 'ArrowDown' });
    expect(screen.getAllByRole('option')[1]).toHaveAttribute('aria-selected', 'true');

    fireEvent.keyDown(textbox, { key: 'ArrowUp' });
    expect(screen.getAllByRole('option')[0]).toHaveAttribute('aria-selected', 'true');

    fireEvent.keyDown(textbox, { key: 'ArrowDown' });
    fireEvent.keyDown(textbox, { key: 'Enter' });

    await waitFor(() => {
      expect(screen.queryByRole('listbox', { name: 'Mentions' })).not.toBeInTheDocument();
    });
    expect(screen.getByText('@Discovery Architect')).toBeInTheDocument();
  });

  it('omits the consumed token counter from the composer footer while keeping the 120k draft limit guard', () => {
    const { rerender } = render(
      <ChatComposer
        {...defaultProps}
        totalTokens={35600}
        prompt="Normal draft"
      />,
    );

    expect(screen.queryByText(/35\.6k tokens/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/\btokens\b/i)).not.toBeInTheDocument();

    rerender(
      <ChatComposer
        {...defaultProps}
        totalTokens={35600}
        prompt={'a'.repeat(120_005)}
      />,
    );
    expect(screen.getByRole('status')).toHaveTextContent(/120[.,\s]005 \/ 120,000/);
  });

  it('unifies Planner, Executor, and Reasoning effort inside the single Model popover without Build/Plan footer chrome', async () => {
    const user = userEvent.setup();
    const onUpdateConfig = vi.fn();
    const agyModels = [
      { id: 'gemini-4-neon', name: 'Gemini 4 Neon', supportsEffort: true, effortLevels: ['low', 'medium', 'high', 'xhigh'], defaultEffort: 'medium' },
      { id: 'gemini-4-carbon', name: 'Gemini 4 Carbon', supportsEffort: true, effortLevels: ['low', 'medium', 'high', 'xhigh'], defaultEffort: 'medium' },
      { id: 'gemini-4-argon', name: 'Gemini 4 Argon', supportsEffort: true, effortLevels: ['low', 'medium', 'high'], defaultEffort: 'medium' },
      { id: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen', supportsEffort: true, effortLevels: ['low', 'medium', 'high', 'xhigh'], defaultEffort: 'medium' },
      { id: 'claude-opus-5-5', name: 'Claude Opus 5.5', supportsEffort: true, effortLevels: ['low', 'medium', 'high'], defaultEffort: 'medium' },
      { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5', supportsEffort: true, effortLevels: ['low', 'medium', 'high'], defaultEffort: 'medium' },
      { id: 'gemini-pro-orchestrator-neon', name: 'Orchestrator (Neon)', supportsEffort: false },
    ];
    const orchDecl = declarationFromCatalog({
      provider: 'antigravity',
      selectedModel: 'gemini-pro-orchestrator-neon',
      dynamicModels: agyModels,
    });

    const { rerender } = render(
      <ChatComposer
        {...defaultProps}
        threadProvider="antigravity"
        threadModel="gemini-pro-orchestrator-neon"
        threadEffort={null}
        declaration={orchDecl}
        onUpdateConfig={onUpdateConfig}
      />,
    );

    expect(screen.queryByRole('combobox', { name: 'Reasoning effort' })).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: /work mode and agent/i })).not.toBeInTheDocument();
    expect(screen.queryByTestId('orchestrator-planner-control')).not.toBeInTheDocument();
    expect(screen.queryByTestId('orchestrator-executor-control')).not.toBeInTheDocument();

    const modelBtn = screen.getByRole('combobox', { name: 'Model' });
    expect(modelBtn).toHaveTextContent('Orchestrator (Neon)');
    expect(screen.getByTestId('orchestrator-summary-badge')).toHaveTextContent('Neon · Hydrogen');

    // Open unified Model popover -> shows Planner & Executor tabs, 4 planner models, and thinking tiers
    await user.click(modelBtn);
    const plannerTab = screen.getByTestId('orchestrator-planner-tab');
    const executorTab = screen.getByTestId('orchestrator-executor-tab');
    expect(plannerTab).toHaveAttribute('aria-selected', 'true');
    const plannerListbox = screen.getByRole('listbox', { name: 'Planner models' });
    expect(within(plannerListbox).getAllByRole('option')).toHaveLength(4);

    await user.click(within(plannerListbox).getByRole('option', { name: 'Claude Opus 5.5' }));
    expect(onUpdateConfig).toHaveBeenCalledWith({
      orchestrator: { planner: { modelId: 'claude-opus-5-5', effort: 'high' } },
    });

    // Clicking a Planner thinking tier updates planner effort inside the same popover
    const plannerEffortGroup = screen.getByRole('radiogroup', { name: 'Planner reasoning effort' });
    await user.click(within(plannerEffortGroup).getByRole('radio', { name: 'High' }));
    expect(onUpdateConfig).toHaveBeenCalledWith({
      orchestrator: { planner: { modelId: 'gemini-4-neon', effort: 'high' } },
    });

    // Switch to Executor tab -> shows 3 executor models & thinking tiers
    await user.click(executorTab);
    expect(executorTab).toHaveAttribute('aria-selected', 'true');
    const executorListbox = screen.getByRole('listbox', { name: 'Executor models' });
    expect(within(executorListbox).getAllByRole('option')).toHaveLength(3);
    await user.click(within(executorListbox).getByRole('option', { name: 'Claude Sonnet 5.5' }));
    expect(onUpdateConfig).toHaveBeenCalledWith({
      orchestrator: { executor: { modelId: 'claude-sonnet-5-5', effort: 'high' } },
    });

    // Non-orchestrator shows standard Thinking level tiers inside the unified Model popover
    rerender(
      <ChatComposer
        {...defaultProps}
        threadProvider="antigravity"
        threadModel="gemini-4-neon"
        threadEffort="high"
        declaration={declarationFromCatalog({
          provider: 'antigravity',
          selectedModel: 'gemini-4-neon',
          dynamicModels: agyModels,
        })}
        onUpdateConfig={onUpdateConfig}
      />,
    );
    expect(screen.queryByTestId('orchestrator-planner-tab')).not.toBeInTheDocument();
    const effortSection = screen.getByTestId('model-picker-effort-section');
    expect(within(effortSection).getByRole('radiogroup', { name: 'Reasoning effort' })).toBeInTheDocument();
  });

  it('mounts ComposerModToolbar with 0 DOM nodes when unused and inserts prompt text when an enabled composer.toolbar mod chip is clicked', async () => {
    localStorage.clear();
    resetModRegistryForTests();
    resetRegionModsState();
    resetModHostStoreForTests();

    const onChangePrompt = vi.fn();
    const { rerender } = render(
      <ChatComposer {...defaultProps} prompt="" onChangePrompt={onChangePrompt} threadWorkspaceId="ws-1" />
    );
    expect(screen.queryByTestId('composer-mod-toolbar')).toBeNull();

    const composerMod: KiteModManifest = {
      schemaVersion: 2,
      id: 'composer-quick-macro',
      name: 'Quick Macro',
      version: '1.0.0',
      description: 'Quick composer macro chip.',
      author: 'Kite Code',
      minKiteVersion: '0.1.0',
      category: 'workflow',
      runtimeKind: 'declarative',
      tags: ['macro'],
      iconName: 'sparkles',
      allowedRegions: ['status-bar'],
      defaultRegion: 'status-bar',
      allowedSlots: ['status-bar', 'composer.toolbar'],
      defaultSlots: ['composer.toolbar'],
      dataSources: ['workspace'],
      dataSlices: ['session'],
      widgets: [
        {
          id: 'macro-check',
          kind: 'action-bar',
          label: 'Run verify',
          actionLabel: 'Verificar ODD',
          slots: ['composer.toolbar'],
          intent: { type: 'prompt.insert', text: 'Ejecuta verify:gate en el slice actual.' },
        },
      ],
    };

    registerInstalledMod(composerMod);
    enableMod(composerMod.id, 'composer.toolbar');

    rerender(
      <ChatComposer {...defaultProps} prompt="" onChangePrompt={onChangePrompt} threadWorkspaceId="ws-1" />
    );

    const toolbar = screen.getByTestId('composer-mod-toolbar');
    const chip = within(toolbar).getByRole('button', { name: 'Verificar ODD' });
    fireEvent.click(chip);

    expect(onChangePrompt).toHaveBeenCalledWith('Ejecuta verify:gate en el slice actual.');

    resetRegionModsState();
    resetModRegistryForTests();
  });

  it('navigates slash commands with ArrowDown/ArrowUp wrapping without prompt history hijacking, and selects with Enter/Tab', async () => {
    const user = userEvent.setup();
    const threadItems = [
      {
        id: '1',
        kind: 'user' as const,
        text: 'Previous history prompt',
        title: null,
        detail: null,
        status: null,
        streaming: false,
        exitCode: null,
        createdAtUnixMs: 1000,
        attachments: [],
      },
    ];

    function CommandHarness({ initial = '' }: { initial?: string }) {
      const [prompt, setPrompt] = useState(initial);
      return (
        <ChatComposer
          {...defaultProps}
          threadProvider="antigravity"
          prompt={prompt}
          threadItems={threadItems}
          skills={['review']}
          onChangePrompt={setPrompt}
        />
      );
    }

    render(<CommandHarness />);
    const textbox = screen.getByRole('textbox') as HTMLTextAreaElement;
    await user.click(textbox);
    await user.type(textbox, '/');

    const listbox = screen.getByRole('listbox', { name: 'Commands' });
    expect(listbox).toBeInTheDocument();
    expect(textbox).toHaveAttribute('aria-expanded', 'true');
    expect(textbox).toHaveAttribute('aria-controls', listbox.id);

    const options = within(listbox).getAllByRole('option');
    expect(options[0]).toHaveAttribute('aria-selected', 'true');
    expect(textbox).toHaveAttribute('aria-activedescendant', options[0].id);

    // ArrowUp from index 0 wraps to last option and does NOT recall prompt history
    fireEvent.keyDown(textbox, { key: 'ArrowUp' });
    expect(textbox.value).toBe('/');
    const wrappedOptions = within(listbox).getAllByRole('option');
    expect(wrappedOptions[wrappedOptions.length - 1]).toHaveAttribute('aria-selected', 'true');
    expect(textbox).toHaveAttribute('aria-activedescendant', wrappedOptions[wrappedOptions.length - 1].id);

    // ArrowDown wraps back to index 0
    fireEvent.keyDown(textbox, { key: 'ArrowDown' });
    expect(within(listbox).getAllByRole('option')[0]).toHaveAttribute('aria-selected', 'true');

    // Filter to /sw and select /kite-swarm with ArrowDown + Enter
    await user.type(textbox, 'sw');
    expect(within(screen.getByRole('listbox', { name: 'Commands' })).getAllByRole('option').map((el) => el.getAttribute('aria-label'))).toEqual([
      '/swarm',
      '/kite-swarm',
    ]);
    fireEvent.keyDown(textbox, { key: 'ArrowDown' });
    fireEvent.keyDown(textbox, { key: 'Enter' });

    await waitFor(() => {
      expect(screen.queryByRole('listbox', { name: 'Commands' })).not.toBeInTheDocument();
    });
    expect(textbox).toHaveValue('/kite-swarm ');
    expect(textbox).toHaveFocus();
    expect(textbox.selectionStart).toBe('/kite-swarm '.length);
  });

  it('supports Tab completion, Escape dismissal without wiping draft, and $ skill mode', async () => {
    const user = userEvent.setup();

    function TabEscHarness() {
      const [prompt, setPrompt] = useState('');
      return (
        <ChatComposer
          {...defaultProps}
          threadProvider="claude"
          prompt={prompt}
          skills={['review', 'deploy']}
          onChangePrompt={setPrompt}
        />
      );
    }

    render(<TabEscHarness />);
    const textbox = screen.getByRole('textbox') as HTMLTextAreaElement;
    await user.click(textbox);
    await user.type(textbox, 'check $re');

    const skillListbox = screen.getByRole('listbox', { name: 'Skills' });
    expect(within(skillListbox).getAllByRole('option').map((el) => el.getAttribute('aria-label'))).toEqual([
      '$review',
    ]);

    // Escape dismisses without wiping the draft
    fireEvent.keyDown(textbox, { key: 'Escape' });
    expect(screen.queryByRole('listbox', { name: 'Skills' })).not.toBeInTheDocument();
    expect(textbox).toHaveValue('check $re');

    // Typing another char reopens, and Tab completes with trailing space
    await user.type(textbox, 'v');
    expect(screen.getByRole('listbox', { name: 'Skills' })).toBeInTheDocument();
    fireEvent.keyDown(textbox, { key: 'Tab' });

    await waitFor(() => {
      expect(screen.queryByRole('listbox', { name: 'Skills' })).not.toBeInTheDocument();
    });
    expect(textbox).toHaveValue('check $review ');
    expect(textbox).toHaveFocus();
  });

  it('filters commands by provider, exposes dynamic ACP availableCommands, and lets provider /compact pass through', async () => {
    const user = userEvent.setup();
    const onSend = vi.fn();

    function DynamicCommandHarness({
      provider,
      availableCommands,
    }: {
      provider: 'grok' | 'antigravity';
      availableCommands?: Array<{ name: string; description?: string; inputHint?: string }>;
    }) {
      const [prompt, setPrompt] = useState('');
      return (
        <ChatComposer
          {...defaultProps}
          threadProvider={provider}
          prompt={prompt}
          availableCommands={availableCommands}
          onChangePrompt={setPrompt}
          onSend={onSend}
        />
      );
    }

    const { rerender } = render(<DynamicCommandHarness provider="grok" />);
    const textbox = screen.getByRole('textbox') as HTMLTextAreaElement;
    await user.click(textbox);
    await user.type(textbox, '/');

    const grokListbox = screen.getByRole('listbox', { name: 'Commands' });
    expect(within(grokListbox).getByRole('option', { name: '/compact' })).toBeInTheDocument();
    expect(within(grokListbox).queryByRole('option', { name: '/goal' })).toBeNull();
    expect(within(grokListbox).queryByRole('option', { name: '/kite-swarm' })).toBeNull();

    rerender(
      <DynamicCommandHarness
        provider="antigravity"
        availableCommands={[
          { name: 'plan', description: 'Enter planning mode', inputHint: '<task>' },
          { name: '/compact', description: 'ACP compact session' },
        ]}
      />,
    );
    const agyListbox = screen.getByRole('listbox', { name: 'Commands' });
    expect(within(agyListbox).getByRole('option', { name: '/kite-swarm' })).toBeInTheDocument();
    expect(within(agyListbox).getByRole('option', { name: '/plan' })).toBeInTheDocument();
    expect(within(agyListbox).getByRole('option', { name: '/compact' })).toBeInTheDocument();
    expect(within(agyListbox).getByRole('option', { name: '/new' })).toBeInTheDocument();

    await user.type(textbox, 'plan');
    fireEvent.keyDown(textbox, { key: 'Enter' });
    expect(textbox).toHaveValue('/plan ');

    // Antigravity supports bare /compact (no instructions), so Enter executes immediately
    await user.clear(textbox);
    await user.type(textbox, '/compact');
    fireEvent.keyDown(textbox, { key: 'Enter' });
    expect(onSend).toHaveBeenCalledTimes(1);

    // Dynamic /compact from an intercepting ACP provider (e.g. grok) passes through on Enter
    onSend.mockClear();
    rerender(
      <DynamicCommandHarness
        provider="grok"
        availableCommands={[{ name: '/compact', description: 'ACP compact session' }]}
      />,
    );
    await user.clear(textbox);
    await user.type(textbox, '/compact');
    fireEvent.keyDown(textbox, { key: 'Enter' });
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it('intercepts /side on Send button click and handles /model switching or opening the Model picker', async () => {
    const user = userEvent.setup();
    const onSend = vi.fn();
    const onUpdateConfig = vi.fn();
    const modelDecl = declarationFromCatalog({
      provider: 'claude',
      selectedModel: 'claude-3-5-sonnet',
      dynamicModels: [
        { id: 'claude-3-5-sonnet', name: 'Claude 3.5 Sonnet' },
        { id: 'claude-opus-5-5', name: 'Claude Opus 5.5' },
      ],
    });

    function ActionHarness({ initial }: { initial: string }) {
      const [prompt, setPrompt] = useState(initial);
      return (
        <ChatComposer
          {...defaultProps}
          threadProvider="claude"
          declaration={modelDecl}
          prompt={prompt}
          onChangePrompt={setPrompt}
          onSend={onSend}
          onUpdateConfig={onUpdateConfig}
        />
      );
    }

    const { rerender } = render(<ActionHarness key="side" initial="/side check auth" />);
    await user.click(screen.getByTitle(/Send prompt/i));
    expect(onSend).not.toHaveBeenCalled();
    expect(screen.getByText('Side: check auth')).toBeInTheDocument();

    // /model <name> switches model directly without sending literal /model
    rerender(<ActionHarness key="model-arg" initial="/model opus" />);
    await user.click(screen.getByTitle(/Send prompt/i));
    expect(onSend).not.toHaveBeenCalled();
    expect(onUpdateConfig).toHaveBeenCalledWith({ model: 'claude-opus-5-5' });

    // /model with no args opens the Model Picker popover and clears prompt
    rerender(<ActionHarness key="model-picker" initial="" />);
    const textbox = screen.getByRole('textbox') as HTMLTextAreaElement;
    await user.click(textbox);
    await user.type(textbox, '/model');
    fireEvent.keyDown(textbox, { key: 'Enter' });
    await waitFor(() => {
      expect(screen.getByRole('combobox', { name: /model/i })).toHaveAttribute('aria-expanded', 'true');
    });
    expect(onSend).not.toHaveBeenCalled();
    expect(textbox).toHaveValue('');
  });

  it('closes the menu immediately when Tab completes an immediate command (/clear) and lets Enter arm New session', async () => {
    const user = userEvent.setup();

    function ImmediateTabHarness() {
      const [prompt, setPrompt] = useState('');
      return (
        <ChatComposer
          {...defaultProps}
          threadProvider="grok"
          prompt={prompt}
          onChangePrompt={setPrompt}
        />
      );
    }

    render(<ImmediateTabHarness />);
    const textbox = screen.getByRole('textbox') as HTMLTextAreaElement;
    await user.click(textbox);
    await user.type(textbox, '/cl');

    expect(screen.getByRole('listbox', { name: 'Commands' })).toBeInTheDocument();
    fireEvent.keyDown(textbox, { key: 'Tab' });

    await waitFor(() => {
      expect(screen.queryByRole('listbox', { name: 'Commands' })).not.toBeInTheDocument();
    });
    expect(textbox).toHaveValue('/clear');
    expect(textbox).toHaveFocus();

    fireEvent.keyDown(textbox, { key: 'Enter' });
    expect(screen.getByText('New session')).toBeInTheDocument();
    expect(textbox).toHaveValue('');
  });

  it('awaits an async onFreshContext promise before invoking onSend', async () => {
    const user = userEvent.setup();
    const events: string[] = [];
    let resolveFresh!: () => void;
    const onFreshContext = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          events.push('fresh-start');
          resolveFresh = () => {
            events.push('fresh-resolved');
            resolve();
          };
        }),
    );
    const onSend = vi.fn(() => {
      events.push('send-called');
    });

    function AsyncFreshHarness() {
      const [prompt, setPrompt] = useState('');
      return (
        <ChatComposer
          {...defaultProps}
          threadProvider="codex"
          prompt={prompt}
          onChangePrompt={setPrompt}
          onFreshContext={onFreshContext}
          onSend={onSend}
        />
      );
    }

    render(<AsyncFreshHarness />);
    const textbox = screen.getByRole('textbox') as HTMLTextAreaElement;
    await user.click(textbox);
    await user.type(textbox, '/clear');
    fireEvent.keyDown(textbox, { key: 'Enter' });
    expect(screen.getByText('New session')).toBeInTheDocument();

    await user.type(textbox, 'next turn');
    fireEvent.keyDown(textbox, { key: 'Enter' });

    expect(onFreshContext).toHaveBeenCalledTimes(1);
    expect(onSend).not.toHaveBeenCalled();
    expect(events).toEqual(['fresh-start']);

    resolveFresh();
    await waitFor(() => {
      expect(onSend).toHaveBeenCalledTimes(1);
    });
    expect(events).toEqual(['fresh-start', 'fresh-resolved', 'send-called']);
  });

  it('switches placeholder, voice label, and slash command badge live between en and es', () => {
    resetAppLocaleForTests('en');
    try {
      render(
        <ChatComposer
          {...defaultProps}
          onStartVoiceMode={vi.fn()}
          onSend={vi.fn()}
        />
      );
      expect(
        screen.getByPlaceholderText('Describe the work. Edits and commands run without asking.')
      ).toBeInTheDocument();
      expect(screen.getByLabelText('Start voice session')).toBeInTheDocument();

      act(() => {
        setAppLocale('es');
      });

      expect(
        screen.getByPlaceholderText('Describe la tarea. Las ediciones y comandos se ejecutan sin preguntar.')
      ).toBeInTheDocument();
      expect(screen.getByLabelText('Iniciar sesión de voz')).toBeInTheDocument();

      act(() => {
        setAppLocale('en');
      });
      expect(
        screen.getByPlaceholderText('Describe the work. Edits and commands run without asking.')
      ).toBeInTheDocument();
    } finally {
      resetAppLocaleForTests();
    }
  });

  it('collapses attached browser context into selectable/expandable pills without dumping HTML into textarea', async () => {
    const user = userEvent.setup();
    const onQueue = vi.fn();
    let latestPrompt = '';

    function BrowserContextHarness() {
      const [prompt, setPrompt] = useState('');
      latestPrompt = prompt;
      return (
        <ChatComposer
          {...defaultProps}
          running={true}
          prompt={prompt}
          onChangePrompt={setPrompt}
          onQueue={onQueue}
        />
      );
    }

    render(<BrowserContextHarness />);
    const textbox = screen.getByRole('textbox') as HTMLTextAreaElement;

    act(() => {
      window.dispatchEvent(
        new CustomEvent('kite:attach-browser-context', {
          detail: {
            kind: 'element',
            url: 'http://127.0.0.1:4173/',
            selector: 'button#inc-btn',
            tag: 'button',
            text: 'Increment Counter',
            outerHtml: '<button id="inc-btn">Increment Counter</button>',
            rect: { x: 10, y: 20, width: 120, height: 36 },
          },
        }),
      );
    });

    // Textarea remains clean (no raw HTML dump) while collapsed pill renders above it.
    expect(textbox.value).toBe('');
    const pillToggle = screen.getByTestId('browser-context-pill-toggle');
    expect(pillToggle).toHaveTextContent('Browser');
    expect(pillToggle).toHaveTextContent('button#inc-btn');
    expect(pillToggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByTestId('browser-context-pill-detail')).toBeNull();

    // Clicking the pill expands full details inline.
    fireEvent.click(pillToggle);
    expect(pillToggle).toHaveAttribute('aria-expanded', 'true');
    const detailCard = screen.getByTestId('browser-context-pill-detail');
    expect(detailCard).toHaveTextContent('http://127.0.0.1:4173/');
    expect(detailCard).toHaveTextContent('120×36');
    expect(detailCard).toHaveTextContent('<button id="inc-btn">Increment Counter</button>');

    // Typing user prose preserves the attached pill and expands clean Markdown on submit.
    await user.type(textbox, 'Change this button color');
    expect(textbox.value).toBe('Change this button color');
    expect(screen.getByTestId('browser-context-pill-toggle')).toBeInTheDocument();

    fireEvent.keyDown(textbox, { key: 'Enter' });
    expect(onQueue).toHaveBeenCalledTimes(1);
    const sentText = onQueue.mock.calls[0][0] as string;
    expect(sentText).toContain('[Browser Element: `button#inc-btn` on `http://127.0.0.1:4173/`]');
    expect(sentText).toContain('<button id="inc-btn">Increment Counter</button>');
    expect(sentText).toContain('Change this button color');
    expect(latestPrompt).toBe('');

    // Re-attach and verify removal via × button.
    act(() => {
      window.dispatchEvent(
        new CustomEvent('kite:attach-browser-context', {
          detail: {
            kind: 'quote',
            url: 'https://example.com',
            text: 'Quoted line',
          },
        }),
      );
    });
    expect(screen.getByTestId('browser-context-pill-toggle')).toHaveTextContent('Quote');
    fireEvent.click(screen.getByTestId('browser-context-pill-remove'));
    expect(screen.queryByTestId('browser-context-pill')).toBeNull();
  });

  it('lists workspace folders in the @ mention menu, inserts folder chips, and opens folder attachments in Files on click', async () => {
    const filePreviewNav = await import('../../../lib/filePreviewNav');
    const openSpy = vi.spyOn(filePreviewNav, 'openFileInRightDock').mockImplementation(() => {});
    const user = userEvent.setup();

    function FolderHarness() {
      const [prompt, setPrompt] = useState('');
      return (
        <ChatComposer
          {...defaultProps}
          threadWorkspaceId="ws-folder-chat"
          prompt={prompt}
          onChangePrompt={setPrompt}
          folders={['src/components/views', 'docs']}
          files={['src/App.tsx']}
          attachments={[
            {
              resourceId: 'att-folder-1',
              displayName: 'views',
              isDirectory: true,
              byteSize: null,
              path: 'src/components/views',
            },
          ]}
        />
      );
    }

    render(<FolderHarness />);

    const folderAttachmentBtn = screen.getByRole('button', { name: 'views' });
    expect(folderAttachmentBtn).toHaveAttribute('data-path-kind', 'folder');
    fireEvent.click(folderAttachmentBtn);
    expect(openSpy).toHaveBeenCalledWith({
      candidate: 'src/components/views',
      workspaceId: 'ws-folder-chat',
      isDirectory: true,
    });

    await user.click(screen.getByRole('textbox'));
    await user.type(screen.getByRole('textbox'), '@views');

    const folderOption = screen.getByRole('option', { name: 'src/components/views/' });
    expect(folderOption).toHaveAttribute('data-mention-kind', 'folder');
    await user.click(folderOption);

    expect(screen.getByText('src/components/views/')).toBeInTheDocument();
    openSpy.mockRestore();
  });

  it('clears inline textarea height after sending a multi-line draft on mount, after thread switch, or if prev height ref desyncs', () => {
    let mockScrollHeight = 200;
    const origScrollHeightDesc = Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      'scrollHeight',
    );
    Object.defineProperty(HTMLTextAreaElement.prototype, 'scrollHeight', {
      configurable: true,
      get: () => mockScrollHeight,
    });

    try {
      const longDraft = 'Line 1\nLine 2\nLine 3\nLine 4\nLine 5\nLine 6\nLine 7\nLine 8';
      const onHeightChange = vi.fn();

      // 1. Mount directly with a multi-line draft (previously wiped prevTextareaHeightRef to null in useEffect([threadId])).
      const view = render(
        <ChatComposer
          {...defaultProps}
          threadId="thread-mount-long"
          prompt={longDraft}
          onHeightChange={onHeightChange}
        />,
      );
      const textarea = within(view.container).getByRole('textbox') as HTMLTextAreaElement;
      expect(textarea.style.height).toBe('200px');

      // Send clears the prompt; inline height must reset to '' and notify onHeightChange.
      view.rerender(
        <ChatComposer
          {...defaultProps}
          threadId="thread-mount-long"
          prompt=""
          onHeightChange={onHeightChange}
        />,
      );
      expect(textarea.style.height).toBe('');
      expect(onHeightChange).toHaveBeenCalledTimes(1);

      // 2. Switch threadId while both threads hold multi-line drafts, then clear on the second thread.
      onHeightChange.mockClear();
      mockScrollHeight = 200;
      view.rerender(
        <ChatComposer
          {...defaultProps}
          threadId="thread-mount-long"
          prompt={longDraft}
          onHeightChange={onHeightChange}
        />,
      );
      expect(textarea.style.height).toBe('200px');

      mockScrollHeight = 180;
      onHeightChange.mockClear();
      view.rerender(
        <ChatComposer
          {...defaultProps}
          threadId="thread-second-long"
          prompt={longDraft}
          onHeightChange={onHeightChange}
        />,
      );
      expect(textarea.style.height).toBe('180px');
      expect(onHeightChange).not.toHaveBeenCalled();

      view.rerender(
        <ChatComposer
          {...defaultProps}
          threadId="thread-second-long"
          prompt=""
          onHeightChange={onHeightChange}
        />,
      );
      expect(textarea.style.height).toBe('');
      expect(onHeightChange).toHaveBeenCalledTimes(1);

      // 3. Even if prevTextareaHeightRef thinks height is 52px while DOM inline height is tall, clearing resets it.
      mockScrollHeight = 52;
      view.rerender(
        <ChatComposer
          {...defaultProps}
          threadId="thread-second-long"
          prompt="x"
          onHeightChange={onHeightChange}
        />,
      );
      textarea.style.height = '220px';
      onHeightChange.mockClear();
      view.rerender(
        <ChatComposer
          {...defaultProps}
          threadId="thread-second-long"
          prompt=""
          onHeightChange={onHeightChange}
        />,
      );
      expect(textarea.style.height).toBe('');
      expect(onHeightChange).toHaveBeenCalledTimes(1);

      // 4. Switching from a multi-line draft to an empty thread clears inline height without firing same-thread resize.
      mockScrollHeight = 200;
      view.rerender(
        <ChatComposer
          {...defaultProps}
          threadId="thread-second-long"
          prompt={longDraft}
          onHeightChange={onHeightChange}
        />,
      );
      expect(textarea.style.height).toBe('200px');
      onHeightChange.mockClear();
      view.rerender(
        <ChatComposer
          {...defaultProps}
          threadId="thread-third-empty"
          prompt=""
          onHeightChange={onHeightChange}
        />,
      );
      expect(textarea.style.height).toBe('');
      expect(onHeightChange).not.toHaveBeenCalled();
    } finally {
      if (origScrollHeightDesc) {
        Object.defineProperty(HTMLTextAreaElement.prototype, 'scrollHeight', origScrollHeightDesc);
      } else {
        delete (HTMLTextAreaElement.prototype as { scrollHeight?: number }).scrollHeight;
      }
    }
  });

  it('shows HostSelectorPill only on unstarted local draft threads and hides it once conversation starts or on remote threads', async () => {
    const user = userEvent.setup();
    resetRemoteNodesCacheForTests();
    const listNodesSpy = vi.spyOn(remoteIpc, 'listRemoteNodes').mockResolvedValue([
      {
        id: 'node-vps',
        name: 'VPS Prod',
        baseUrl: 'wss://vps.example.com',
        deviceId: 'dev-vps',
        hostName: 'vps-prod',
        protocol: 'kite-remote/v1',
        appVersion: '0.1.159',
        status: 'connected',
        latencyMs: 18,
        lastConnectedAtUnixMs: 1000,
        lastError: null,
        hasToken: true,
        hostProfile: {
          os: 'linux',
          arch: 'x86_64',
          defaultShell: 'bash',
          guiCapable: false,
          toolchains: ['cargo'],
          providers: ['claude'],
          mcpServers: [],
          hostName: 'vps-prod',
          appVersion: '0.1.159',
          detectedAtUnixMs: 1000,
        },
      },
    ]);
    const createRemoteThreadSpy = vi.spyOn(remoteIpc, 'remoteNodeCreateThread');
    const onSend = vi.fn();

    try {
      // 1. New / draft thread: HostSelectorPill MUST appear
      const view = render(
        <ChatComposer
          {...defaultProps}
          threadId="draft-thread-1"
          conversationStarted={false}
          prompt="Follow-up prompt"
          onSend={onSend}
        />,
      );

      const trigger = await screen.findByTestId('host-selector-trigger');
      expect(trigger).toHaveTextContent('Local');

      // Select remote node while in draft
      await user.click(trigger);
      await user.click(screen.getByTestId('host-option-node-vps'));
      expect(screen.getByTestId('host-selector-trigger')).toHaveTextContent('VPS Prod');

      // 2. Once conversation starts, HostSelectorPill MUST disappear and follow-up sends stay on current thread
      view.rerender(
        <ChatComposer
          {...defaultProps}
          threadId="draft-thread-1"
          conversationStarted={true}
          prompt="Follow-up prompt"
          onSend={onSend}
        />,
      );
      expect(screen.queryByTestId('host-selector-trigger')).toBeNull();

      await user.click(screen.getByTitle(/Send prompt/i));
      expect(onSend).toHaveBeenCalledTimes(1);
      expect(createRemoteThreadSpy).not.toHaveBeenCalled();

      // 3. Switching to an active thread with existing items (even without explicit conversationStarted) hides selector
      view.rerender(
        <ChatComposer
          {...defaultProps}
          threadId="active-thread-2"
          conversationStarted={undefined}
          threadItems={[
            {
              id: 'm1',
              kind: 'user',
              title: 'User',
              detail: '',
              text: 'Already started',
              status: 'completed',
              createdAtUnixMs: 1000,
            } as any,
          ]}
          prompt=""
          onSend={onSend}
        />,
      );
      expect(screen.queryByTestId('host-selector-trigger')).toBeNull();

      // 4. Remote-backed draft threads with hideExecutionHostSelector hide selector even before first message
      view.rerender(
        <ChatComposer
          {...defaultProps}
          threadId="remote-draft-3"
          conversationStarted={false}
          hideExecutionHostSelector={true}
          prompt=""
          onSend={onSend}
        />,
      );
      expect(screen.queryByTestId('host-selector-trigger')).toBeNull();

      // 5. Switching to a brand-new local draft resets selection cleanly back to Local
      view.rerender(
        <ChatComposer
          {...defaultProps}
          threadId="draft-thread-4"
          conversationStarted={false}
          hideExecutionHostSelector={false}
          prompt=""
          onSend={onSend}
        />,
      );
      expect(await screen.findByTestId('host-selector-trigger')).toHaveTextContent('Local');
    } finally {
      listNodesSpy.mockRestore();
      createRemoteThreadSpy.mockRestore();
      resetRemoteNodesCacheForTests();
    }
  });
});
