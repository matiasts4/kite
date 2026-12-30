import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';
import userEvent from '@testing-library/user-event';
import {
  ChatItemRow,
  ChatWorkGroup,
  groupTranscriptRows,
  liveActivityRowIndex,
  parseSwarmUserCommand,
} from './ChatItemRow';
import {
  computeNextRevealLength,
  SMOOTH_STREAM_MIN_FRAME_MS,
} from './useSmoothStreamingText';
import {
  stripStructuredAgentDirectives,
  visibleAssistantText,
} from './chatItemHelpers';
import { SubagentGroupRow } from './SubagentActivityCard';
import type { ChatItem } from '../../../types';
import { OPEN_RIGHT_DOCK_FILE_EVENT, type FilePreviewRequest } from '../../../lib/filePreviewNav';
import * as learningGovernance from '../../../lib/ipc/learningGovernance';
import { encodeCitation } from './citationChip';

function mockItem(partial: Partial<ChatItem> & { id: string; kind: ChatItem['kind']; text: string }): ChatItem {
  return {
    title: null,
    detail: null,
    status: null,
    streaming: false,
    exitCode: null,
    createdAtUnixMs: Date.now(),
    attachments: [],
    ...partial,
  };
}

describe('ChatItemRow Actions and Protocol Filtering', () => {
  beforeEach(() => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    if (navigator.clipboard) {
      vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
      return;
    }
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
  });

  afterEach(() => {
    resetAppLocaleForTests();
  });

  it('renders user message with Copy and Edit buttons', () => {
    const onEdit = vi.fn();
    const item = mockItem({
      id: 'u1',
      kind: 'user',
      text: 'Explica cómo funciona la arquitectura de agentes',
    });

    render(<ChatItemRow item={item} onEditUserMessage={onEdit} />);

    const message = screen.getByText('Explica cómo funciona la arquitectura de agentes');
    expect(message).toBeInTheDocument();
    expect(message.closest('article')).toHaveClass('chat-user-row--bubble');
    const copyBtn = screen.getByTitle('Copy message');
    expect(copyBtn).toBeInTheDocument();
    const editBtn = screen.getByTitle('Edit from here');
    expect(editBtn).toBeInTheDocument();

    fireEvent.click(editBtn);
    expect(onEdit).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: 'Edit from here' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Restore files too' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Rewind and keep file changes' }));
    expect(onEdit).toHaveBeenCalledWith('Explica cómo funciona la arquitectura de agentes');
    expect(screen.queryByRole('dialog', { name: 'Edit from here' })).not.toBeInTheDocument();

    fireEvent.click(copyBtn);
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith('Explica cómo funciona la arquitectura de agentes');
  });

  it('styles user conversation bubbles with translucent 3D depth, directional bevels, and semantic radius without backdrop blur', async () => {
    const fsSpecifier = ['node', 'fs'].join(':');
    const fs = (await import(/* @vite-ignore */ fsSpecifier)) as {
      readFileSync: (filePath: string, encoding: 'utf8') => string;
    };
    const chatCoreCss = fs.readFileSync('src/components/views/chat/styles/chat-core.css', 'utf8');
    const visualLangCss = fs.readFileSync('src/visual-language.css', 'utf8');

    const bubbleMatch = chatCoreCss.match(
      /\.chat-user-row\.chat-user-row--bubble:not\(\.subagent-brief-card\)\s*\{[^}]*\}/,
    );
    expect(bubbleMatch).not.toBeNull();
    const bubbleBlock = bubbleMatch?.[0] ?? '';
    expect(bubbleBlock).toContain('var(--dialog-radius');
    expect(bubbleBlock).toContain('linear-gradient(');
    expect(bubbleBlock).toContain('var(--chat-user-bubble-base');
    expect(bubbleBlock).toContain('inset 0 1px 0');
    expect(bubbleBlock).toContain('backdrop-filter: none;');

    expect(visualLangCss).toContain('--chat-user-bubble-base:');
    expect(visualLangCss).toContain('--chat-user-bubble-bg:');
    expect(visualLangCss).toContain('--chat-user-bubble-shadow:');
    expect(visualLangCss).toMatch(
      /html\[data-surface-glass='true'\]\s+body\.kite-app\s+\.chat-user-row\.chat-user-row--bubble:not\(\.subagent-brief-card\)\s*\{[^}]*var\(--chat-user-bubble-bg\)[^}]*\}/,
    );
    expect(visualLangCss).not.toMatch(
      /html\[data-surface-glass='true'\]\s+body\.kite-app\s+\.chat-user-row,\s*\r?\n\s*html\[data-surface-glass='true'\]\s+body\.kite-app\s+\.chat-user-row--bubble,/,
    );
  });

  it('anchors user message actions below the bubble without text overlap and styles Edit-from-here rewind dialog cleanly', async () => {
    const onEdit = vi.fn();
    render(
      <ChatItemRow
        item={mockItem({ id: 'u-actions', kind: 'user', text: 'Check action placement' })}
        onEditUserMessage={onEdit}
      />,
    );

    const editBtn = screen.getByTitle('Edit from here');
    const actionsBar = editBtn.closest('.chat-turn__actions') as HTMLElement | null;
    expect(actionsBar).not.toBeNull();
    expect(editBtn).toHaveAttribute('aria-expanded', 'false');
    expect(actionsBar).not.toHaveAttribute('data-open');

    fireEvent.click(editBtn);
    expect(editBtn).toHaveAttribute('aria-expanded', 'true');
    expect(actionsBar).toHaveAttribute('data-open', 'true');
    expect(screen.getByRole('dialog', { name: 'Edit from here' })).toBeInTheDocument();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Edit from here' })).not.toBeInTheDocument();
    expect(editBtn).toHaveAttribute('aria-expanded', 'false');

    fireEvent.click(editBtn);
    expect(screen.getByRole('dialog', { name: 'Edit from here' })).toBeInTheDocument();
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole('dialog', { name: 'Edit from here' })).not.toBeInTheDocument();

    const fsSpecifier = ['node', 'fs'].join(':');
    const fs = (await import(/* @vite-ignore */ fsSpecifier)) as {
      readFileSync: (filePath: string, encoding: 'utf8') => string;
    };
    const chatCoreCss = fs.readFileSync('src/components/views/chat/styles/chat-core.css', 'utf8');
    const mdActionsCss = fs.readFileSync('src/components/views/chat/styles/chat-markdown-actions.css', 'utf8');

    const bubbleBlock =
      chatCoreCss.match(/\.chat-user-row\.chat-user-row--bubble:not\(\.subagent-brief-card\)\s*\{[^}]*\}/)?.[0] ?? '';
    expect(bubbleBlock).toContain('overflow: visible;');
    expect(chatCoreCss).toContain('.chat-user-row > div:not(.chat-turn__actions)');
    expect(chatCoreCss).not.toMatch(/\.chat-user-row > div,/);
    expect(chatCoreCss).toMatch(/\.chat-transcript__column:not\(\.subagent-inspector__transcript-column\)\s*\{[\s\S]*?padding-bottom:\s*var\(--space-7\);/);

    expect(mdActionsCss).toMatch(/\.chat-turn--user\s*>\s*\.chat-turn__actions\s*\{[^}]*top:\s*calc\(100%\s*\+/);
    const actionsBlock = mdActionsCss.match(/\.chat-turn__actions\s*\{[^}]*\}/)?.[0] ?? '';
    expect(actionsBlock).toContain('var(--menu-plate');
    expect(actionsBlock).toContain('backdrop-filter: var(--glass-overlay-blur');
    expect(actionsBlock).toContain('width: max-content;');
    expect(actionsBlock).toContain('flex-wrap: wrap;');

    const rewindBlock = mdActionsCss.match(/\.chat-rewind\s*\{[^}]*\}/)?.[0] ?? '';
    expect(rewindBlock).toContain('position: absolute;');
    expect(rewindBlock).toContain('flex-direction: column;');
    expect(rewindBlock).toContain('width: max-content;');
    expect(rewindBlock).toContain('var(--menu-plate');
    expect(mdActionsCss).toMatch(/\.chat-transcript\s+\.chat-turn__actions\s*\{[^}]*100cqw/);
    expect(mdActionsCss).toMatch(/\.chat-transcript\s+\.chat-rewind\s*\{[^}]*100cqw/);
  });

  it('cleans leaked protocol JSON from assistant messages', () => {
    const rawAssistantText = [
      'Here is the answer to your question:',
      '{"type":"step-finish","reason":"tool-calls","tokens":{"input":120,"output":40}}',
      'And the analysis conclusion.',
    ].join('\n');

    const item = mockItem({
      id: 'a1',
      kind: 'assistant',
      text: rawAssistantText,
    });

    render(<ChatItemRow item={item} />);

    expect(screen.getByText(/Here is the answer to your question:/)).toBeInTheDocument();
    expect(screen.getByText(/And the analysis conclusion./)).toBeInTheDocument();
    expect(screen.queryByText(/step-finish/)).not.toBeInTheDocument();

    const copyBtn = screen.getByTitle('Copy response');
    expect(copyBtn).toBeInTheDocument();
    fireEvent.click(copyBtn);
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(
      'Here is the answer to your question:\nAnd the analysis conclusion.'
    );
  });

  it('suppresses multi-sentence dotted waiting prose once follow-up text arrives, while keeping standalone notices', () => {
    const leaked = [
      'The provider has not sent an update. Stop the turn if this stays quiet.',
      '',
      'Lancé el subagente con grok (grok-4.7-build-fast) para revisar package.json. Estoy esperando su respuesta. El subagente revisó package.json y devolvió este resumen.',
    ].join('\n');

    const { container, rerender } = render(
      <ChatItemRow item={mockItem({ id: 'a-wait-1', kind: 'assistant', text: leaked })} />,
    );
    expect(screen.queryByText(/Stop the turn if this stays quiet/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Estoy esperando su respuesta/i)).not.toBeInTheDocument();
    expect(container.querySelector('.md-body')?.textContent).toContain(
      'El subagente revisó package.json y devolvió este resumen.'
    );

    rerender(
      <ChatItemRow
        item={mockItem({
          id: 'a-wait-2',
          kind: 'assistant',
          text: 'The provider has not sent an update. Stop the turn if this stays quiet.',
        })}
      />,
    );
    expect(
      screen.getByText('The provider has not sent an update. Stop the turn if this stays quiet.'),
    ).toBeInTheDocument();
  });

  it('offers to cite a selected passage from one assistant response', () => {
    render(
      <ChatItemRow
        item={mockItem({
          id: 'a2',
          kind: 'assistant',
          text: 'Ship the timer before the summary.',
        })}
      />,
    );
    const passage = screen.getByText('Ship the timer before the summary.');
    expect(document.querySelector('[data-message-id="a2"]')).toBeInTheDocument();
    const range = document.createRange();
    range.selectNodeContents(passage);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    fireEvent.mouseUp(passage);
    fireEvent.click(screen.getByRole('button', { name: 'Quote in composer' }));
    expect(selection?.toString()).toBe('');
  });

  it('keeps file restore disabled unless the thread can restore files', () => {
    const item = mockItem({ id: 'u3', kind: 'user', text: 'rewrite this' });
    const { rerender } = render(<ChatItemRow item={item} onEditUserMessage={vi.fn()} />);
    fireEvent.click(screen.getByTitle('Edit from here'));
    expect(screen.getByRole('button', { name: 'Restore files too' })).toBeDisabled();
    rerender(<ChatItemRow item={item} onEditUserMessage={vi.fn()} fileRestoreEnabled />);
    expect(screen.getByRole('button', { name: 'Restore files too' })).toBeEnabled();
  });

  it('does not call restore when file restore is off', () => {
    const onRestore = vi.fn();
    const item = mockItem({ id: 'u4', kind: 'user', text: 'rewrite this' });
    render(
      <ChatItemRow
        item={item}
        onEditUserMessage={vi.fn()}
        fileRestoreEnabled={false}
        onRestoreFiles={onRestore}
      />,
    );
    fireEvent.click(screen.getByTitle('Edit from here'));
    fireEvent.click(screen.getByRole('button', { name: 'Restore files too' }));
    expect(onRestore).not.toHaveBeenCalled();
  });

  it('shows a restore refusal and does not claim files changed', async () => {
    const onEdit = vi.fn();
    const onRestore = vi.fn().mockRejectedValue(new Error('The provider cannot rewind this conversation.'));
    const item = mockItem({ id: 'u5', kind: 'user', text: 'rewrite this' });
    render(
      <ChatItemRow item={item} onEditUserMessage={onEdit} fileRestoreEnabled onRestoreFiles={onRestore} />,
    );
    fireEvent.click(screen.getByTitle('Edit from here'));
    fireEvent.click(screen.getByRole('button', { name: 'Restore files too' }));
    expect(await screen.findByText('The provider cannot rewind this conversation.')).toBeInTheDocument();
    expect(screen.queryByText(/files changed/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/archivos restaurados/i)).not.toBeInTheDocument();
    expect(onEdit).not.toHaveBeenCalled();
  });

  it('renders a sent citation chip and keeps the quote readable when the source is gone', () => {
    const token = encodeCitation({ messageId: '', quote: 'saved passage', comment: '' });
    render(<ChatItemRow item={mockItem({ id: 'u-cite', kind: 'user', text: `See ${token} please` })} />);
    fireEvent.click(screen.getByRole('button', { name: 'saved passage' }));
    expect(screen.getByRole('dialog', { name: 'Saved quote' })).toHaveTextContent('saved passage');
  });

  it('shows the latest thought while streaming and Thought when it finishes', () => {
    const streaming = mockItem({
      id: 'r1',
      kind: 'reasoning',
      text: 'Checking the failing test. The fixture is stale.',
      streaming: true,
      durationSeconds: 4,
    });
    const { rerender } = render(<ChatItemRow item={streaming} />);
    const liveThought = screen.getByRole('button', { name: /Checking the failing test/ });
    expect(liveThought).toBeInTheDocument();
    expect(liveThought.textContent?.match(/Checking the failing test/g)?.length).toBe(1);
    expect(liveThought).toHaveTextContent('The fixture is stale.');
    expect(screen.queryByRole('button', { name: /Thinking/ })).not.toBeInTheDocument();
    expect(screen.queryByText(/Thought for/)).not.toBeInTheDocument();

    rerender(
      <ChatItemRow
        item={mockItem({
          id: 'r1',
          kind: 'reasoning',
          text: 'Checking the failing test.',
          streaming: false,
          durationSeconds: 4,
        })}
      />,
    );
    expect(screen.getByRole('button', { name: /^Thought/ })).toBeInTheDocument();
    expect(screen.queryByText(/Thought for/)).not.toBeInTheDocument();
  });

  it('renders no brain row until the thought has text', () => {
    const { container, rerender } = render(
      <ChatItemRow
        item={mockItem({ id: 'r2', kind: 'reasoning', text: '', streaming: true })}
      />,
    );
    expect(container.querySelector('.chat-reasoning-row')).toBeNull();
    expect(screen.queryByText('Thinking')).not.toBeInTheDocument();

    rerender(
      <ChatItemRow
        item={mockItem({ id: 'r2', kind: 'reasoning', text: 'Checking the fixture.', streaming: true })}
      />,
    );
    expect(container.querySelector('.chat-reasoning-row')).not.toBeNull();
  });

  it('collapses actions into a single live-updating line while running and reveals each step on expand', () => {
    const c1 = mockItem({
      id: 'c1',
      kind: 'command',
      text: '',
      command: 'git status',
      title: 'git status',
      status: 'completed',
      streaming: false,
    });
    const c2 = mockItem({
      id: 'c2',
      kind: 'command',
      text: '',
      command: 'cargo test',
      title: 'cargo test',
      status: 'running',
      streaming: true,
    });
    const rOut = mockItem({
      id: 'r-out',
      kind: 'tool',
      title: 'read file',
      toolName: 'read_file',
      detail: '{"Path":"C:/tmp/logs/output.txt","StartLine":1,"EndLine":250}',
      text: '',
      status: 'running',
      streaming: true,
    });

    const { rerender, container } = render(<ChatWorkGroup running items={[c1, c2]} />);
    const toggle = container.querySelector('.chat-work-group__toggle') as HTMLButtonElement;
    expect(toggle).not.toBeNull();
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle).toHaveTextContent('Running cargo');
    expect(screen.queryByTitle('Ran git')).not.toBeInTheDocument();
    expect(screen.queryByText(/\bearlier\b/)).not.toBeInTheDocument();

    rerender(
      <ChatWorkGroup
        running
        items={[
          c1,
          { ...c2, status: 'completed', streaming: false },
          rOut,
        ]}
      />,
    );
    expect(toggle).toHaveTextContent('Reading output.txt');

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByTitle('Ran git')).toBeInTheDocument();
    expect(screen.getByTitle('Ran cargo')).toBeInTheDocument();
    expect(screen.getByTitle('Read tmp/logs/output.txt')).toBeInTheDocument();
    expect(screen.getByText('#L1-250')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Working');
  });

  it('keeps the collapsed label non-empty across live placeholder/reasoning steps and uses visible CSS colors', async () => {
    const fsSpecifier = ['node', 'fs'].join(':');
    const fs = (await import(/* @vite-ignore */ fsSpecifier)) as {
      readFileSync: (filePath: string, encoding: 'utf8') => string;
    };
    const chatWorkCss = fs.readFileSync('src/components/views/chat/styles/chat-work.css', 'utf8');
    const visualLangCss = fs.readFileSync('src/visual-language.css', 'utf8');
    expect(visualLangCss).toContain('--text-tertiary:');
    const shineMatch = chatWorkCss.match(/\.chat-activity-shine\s*\{[\s\S]*?\}/);
    expect(shineMatch?.[0]).toContain('color: var(--text-secondary');
    expect(shineMatch?.[0]).not.toContain('color: transparent');
    expect(chatWorkCss).not.toMatch(/linear-gradient\([\s\S]*?var\(--text-tertiary\)/);

    const { rerender, container } = render(
      <ChatWorkGroup
        running
        items={[
          mockItem({ id: 'p1', kind: 'tool', title: '', text: '', status: 'running', streaming: true }),
        ]}
      />,
    );
    const label = container.querySelector('.chat-work-group__label');
    expect(label?.textContent).toBe('Working');

    rerender(
      <ChatWorkGroup
        running
        items={[
          mockItem({ id: 'p1', kind: 'tool', title: '', text: '', status: 'completed' }),
          mockItem({
            id: 'r-stream',
            kind: 'reasoning',
            text: '**Inspecting styles**\nLooking for transparent color rules.',
            streaming: true,
          }),
        ]}
      />,
    );
    expect(label?.textContent).toBe('Inspecting styles');
  });

  it('reads a file as one line when expanded', () => {
    render(
      <ChatWorkGroup
        items={[
          mockItem({
            id: 'r1',
            kind: 'tool',
            text: '',
            title: 'Read',
            detail: 'src/main.ts',
            status: 'completed',
          }),
        ]}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Read 1 file/i }));
    expect(screen.getByTitle('Read src/main.ts')).toBeInTheDocument();
    expect(screen.queryByText('Tool execution')).not.toBeInTheDocument();
  });

  it('puts the file and a quiet count on a read, and keeps the stat out of the body', () => {
    render(
      <ChatWorkGroup
        items={[
          mockItem({
            id: 'r2',
            kind: 'tool',
            text: '1 lines, 569 bytes',
            title: 'read file',
            toolName: 'read_file',
            detail: '{\n  "Path": "src/notifications/foo.ts",\n  "StartLine": 1\n}',
            status: 'completed',
          }),
        ]}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Read 1 file/i }));
    expect(screen.getByTitle('Read src/notifications/foo.ts')).toBeInTheDocument();
    expect(screen.getByText('#L1')).toBeInTheDocument();
    expect(screen.getByText('1 line · 569 B')).toBeInTheDocument();
    expect(screen.queryByText('1 lines, 569 bytes')).not.toBeInTheDocument();
  });

  it('opens a created markdown in the files sidebar and keeps the document out of the chat', async () => {
    const user = userEvent.setup();
    const opened: FilePreviewRequest[] = [];
    const onOpen = (event: Event) => {
      opened.push((event as CustomEvent<FilePreviewRequest>).detail);
    };
    window.addEventListener(OPEN_RIGHT_DOCK_FILE_EVENT, onOpen);
    const documentText = '# Walkthrough\n\nThe notification bus fans out to the tray.';
    render(
      <ChatWorkGroup
        items={[
          mockItem({
            id: 'md1',
            kind: 'tool',
            text: documentText,
            title: 'write file',
            toolName: 'write_file',
            detail: '{"Path":"C:/Users/PC/.gemini/antigravity-cli/brain/walkthrough.md"}',
            status: 'completed',
          }),
        ]}
      />,
    );

    expect(screen.queryByText(/notification bus/)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Changed 1 file/i }));
    await user.click(screen.getByRole('button', { name: /walkthrough\.md/i }));

    expect(screen.queryByText(/notification bus/)).not.toBeInTheDocument();
    expect(opened).toEqual([
      expect.objectContaining({
        candidate: 'C:/Users/PC/.gemini/antigravity-cli/brain/walkthrough.md',
        preferRendered: true,
      }),
    ]);
    expect(opened[0]?.line).toBeUndefined();
    window.removeEventListener(OPEN_RIGHT_DOCK_FILE_EVENT, onOpen);
  });

  it('keeps a source read in the chat until ctrl-click', () => {
    const opened: FilePreviewRequest[] = [];
    const onOpen = (event: Event) => {
      opened.push((event as CustomEvent<FilePreviewRequest>).detail);
    };
    window.addEventListener(OPEN_RIGHT_DOCK_FILE_EVENT, onOpen);
    render(
      <ChatWorkGroup
        items={[
          mockItem({
            id: 'r2',
            kind: 'tool',
            text: '1 lines, 569 bytes',
            title: 'read file',
            toolName: 'read_file',
            detail: '{"Path":"src/notifications/foo.ts"}',
            status: 'completed',
          }),
        ]}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Read 1 file/i }));
    fireEvent.click(screen.getByRole('button', { name: /Read src\/notifications\/foo.ts/ }));
    expect(opened).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: /Read src\/notifications\/foo.ts/ }), { ctrlKey: true });
    expect(opened[0]?.candidate).toBe('src/notifications/foo.ts');
    window.removeEventListener(OPEN_RIGHT_DOCK_FILE_EVENT, onOpen);
  });

  it('opens command output from the row', () => {
    render(
      <ChatWorkGroup
        items={[
          mockItem({
            id: 'c3',
            kind: 'command',
            text: 'Command output:\nTrue',
            command: 'Test-Path .codegraph',
            title: 'Test-Path .codegraph',
            status: 'completed',
          }),
        ]}
      />,
    );
    expect(screen.queryByText(/True/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Ran 1 command/i }));
    fireEvent.click(screen.getByRole('button', { name: /Ran Test-Path/ }));
    expect(screen.getByText(/True/)).toBeInTheDocument();
  });

  it('points the working caption at the trailing action group', () => {
    const rows = groupTranscriptRows([
      mockItem({ id: 'u', kind: 'user', text: 'go' }),
      mockItem({ id: 't', kind: 'tool', text: '', title: 'Read src/a.ts', status: 'completed' }),
    ]);
    expect(liveActivityRowIndex(rows)).toBe(1);
    expect(liveActivityRowIndex(groupTranscriptRows([mockItem({ id: 'a', kind: 'assistant', text: 'done' })]))).toBe(-1);
  });

  it('reads the command status and collapses a finished burst', () => {
    render(
      <ChatWorkGroup
        items={[
          mockItem({
            id: 'c1',
            kind: 'command',
            text: '',
            command: 'git status',
            title: 'git status',
            status: 'completed',
            durationSeconds: 1.2,
          }),
          mockItem({
            id: 'c2',
            kind: 'command',
            text: '',
            command: 'cargo test',
            title: 'cargo test',
            status: 'completed',
            durationSeconds: 2,
          }),
        ]}
      />,
    );
    expect(screen.getByText('Ran 2 commands')).toBeInTheDocument();
    expect(screen.getByText('Worked for 3.2s')).toBeInTheDocument();
    expect(screen.queryByText('Ran git')).not.toBeInTheDocument();
    expect(screen.queryByText(/completadas/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Ran 2 commands/ }));
    expect(screen.getByTitle('Ran git')).toBeInTheDocument();
    expect(screen.getByTitle('Ran cargo')).toBeInTheDocument();
  });

  it('exempts subagent and swarm items from ChatWorkGroup post-turn burst folding', () => {
    const rows = groupTranscriptRows([
      mockItem({ id: 't1', kind: 'tool', toolKind: 'read', title: 'Read a.ts', text: '', status: 'completed' }),
      mockItem({ id: 't2', kind: 'tool', toolKind: 'read', title: 'Read b.ts', text: '', status: 'completed' }),
      mockItem({
        id: 'sub-1',
        kind: 'tool',
        toolKind: 'subagent',
        title: 'Researcher',
        text: '',
        status: 'completed',
        subagentMeta: {
          subagentId: 'sub_1',
          action: 'spawn',
          role: 'Codebase Researcher',
          model: 'gemini-2.5-flash',
          workspaceMode: 'inherit',
          status: 'completed',
          stepCount: 4,
        },
      }),
      mockItem({
        id: 'sw-1',
        kind: 'tool',
        toolKind: 'swarm',
        title: 'Swarm',
        text: '',
        status: 'completed',
        swarmMeta: {
          swarmId: 'swarm_1',
          action: 'post_message',
          channel: 'main',
          memberName: 'coordinator',
          postText: '@worker inspect crates',
          seq: 1,
        },
      }),
      mockItem({ id: 't3', kind: 'tool', toolKind: 'read', title: 'Read c.ts', text: '', status: 'completed' }),
    ]);

    expect(rows.map((r) => r.kind)).toEqual(['work', 'item', 'item', 'work']);
    expect(rows[1]?.kind === 'item' ? rows[1].item.id : null).toBe('sub-1');
    expect(rows[2]?.kind === 'item' ? rows[2].item.id : null).toBe('sw-1');
  });

  it('groups two or more consecutive subagent items into an expandable subagentGroup row', () => {
    const rows = groupTranscriptRows([
      mockItem({
        id: 'sub-1',
        kind: 'tool',
        toolKind: 'subagent',
        title: 'Explorer',
        text: '',
        status: 'completed',
        subagentMeta: { subagentId: 'sub_1', action: 'spawn', role: 'Explorer', status: 'completed', stepCount: 0 },
      }),
      mockItem({
        id: 'sub-2',
        kind: 'tool',
        toolKind: 'subagent',
        title: 'Reviewer',
        text: '',
        status: 'running',
        subagentMeta: { subagentId: 'sub_2', action: 'spawn', role: 'Reviewer', status: 'running', stepCount: 0 },
      }),
      mockItem({ id: 'a-1', kind: 'assistant', text: 'Merged findings.' }),
    ]);

    expect(rows.map((r) => r.kind)).toEqual(['subagentGroup', 'item']);
    expect(rows[0]?.kind === 'subagentGroup' ? rows[0].items.map((i) => i.id) : []).toEqual([
      'sub-1',
      'sub-2',
    ]);
  });

  it('folds reads, searches, commands, edits, and interleaved reasoning into one unified ChatWorkGroup while anchoring surviving living task updates below the burst', () => {
    const withTools = groupTranscriptRows([
      mockItem({ id: 'u1', kind: 'user', text: 'inspect' }),
      mockItem({ id: 'r1', kind: 'reasoning', text: 'Checking files first.' }),
      mockItem({ id: 't1', kind: 'tool', toolKind: 'read', title: 'Read a.ts', text: '', status: 'completed' }),
      mockItem({
        id: 'tl1',
        kind: 'tool',
        toolKind: 'taskList',
        toolName: 'update_steps',
        text: '',
        taskList: {
          tasks: [
            { content: 'Audit files', status: 'in_progress' },
            { content: 'Run tests', status: 'pending' },
          ],
        },
      }),
      mockItem({ id: 'r2', kind: 'reasoning', text: 'Checking second file.' }),
      mockItem({ id: 't2', kind: 'tool', toolKind: 'search', title: 'Search foo', text: '', status: 'completed' }),
      mockItem({
        id: 'tl2',
        kind: 'tool',
        toolKind: 'taskList',
        toolName: 'update_steps',
        text: '',
        taskList: {
          tasks: [
            { content: 'Audit files', status: 'completed' },
            { content: 'Run tests', status: 'in_progress' },
          ],
        },
      }),
      mockItem({ id: 'c1', kind: 'command', command: 'npm test', title: 'npm test', text: '', status: 'completed' }),
      mockItem({ id: 'a1', kind: 'assistant', text: 'All good.' }),
    ]);

    expect(withTools.map((r) => r.kind)).toEqual(['item', 'work', 'item', 'item']);
    expect(withTools[1]?.kind === 'work' ? withTools[1].items.map((i) => i.id) : []).toEqual([
      'r1',
      't1',
      'r2',
      't2',
      'c1',
    ]);
    expect(withTools[2]?.kind === 'item' ? withTools[2].item.id : null).toBe('tl2');
    expect(withTools[2]?.kind === 'item' ? withTools[2].taskLifecycleId : null).toBeTruthy();
    expect(withTools[3]?.kind === 'item' ? withTools[3].item.id : null).toBe('a1');

    const standalone = groupTranscriptRows([
      mockItem({ id: 'u2', kind: 'user', text: 'explain' }),
      mockItem({ id: 'r3', kind: 'reasoning', text: 'Thinking without tools.' }),
      mockItem({ id: 'a2', kind: 'assistant', text: 'Here is why.' }),
    ]);

    expect(standalone.map((r) => r.kind)).toEqual(['item', 'item', 'item']);
  });

  it('keeps all execution steps unified across non-rendered items and targets the live work group even with a trailing burst-anchored task component', () => {
    const unified = groupTranscriptRows([
      mockItem({ id: 'u1', kind: 'user', text: 'inspect codebase' }),
      mockItem({ id: 't1', kind: 'tool', toolKind: 'read', title: 'Read a.ts', filePath: 'a.ts', text: '', status: 'completed' }),
      mockItem({ id: 't2', kind: 'tool', toolKind: 'read', title: 'Read b.ts', filePath: 'b.ts', text: '', status: 'completed' }),
      mockItem({ id: 'n1', kind: 'notice' as ChatItem['kind'], text: 'unrecognized frame telemetry' }),
      mockItem({
        id: 'tl-live',
        kind: 'tool',
        toolKind: 'taskList',
        toolName: 'update_steps',
        text: '',
        taskList: { tasks: [{ content: 'Run tests', status: 'in_progress' }] },
      }),
      mockItem({ id: 't3', kind: 'tool', toolKind: 'read', title: 'Read c.ts', filePath: 'c.ts', text: '', status: 'completed' }),
      mockItem({
        id: 'note-quiet',
        kind: 'note',
        text: 'The provider has not sent an update. Stop the turn if this stays quiet.',
        streaming: false,
      }),
      mockItem({ id: 'a-ws', kind: 'assistant', text: '   \n\n  ', streaming: true }),
      mockItem({
        id: 'a-proto',
        kind: 'assistant',
        text: '{"type":"step-finish","reason":"tool-calls","tokens":{"input":10,"output":5}}',
      }),
      mockItem({ id: 'r1', kind: 'reasoning', text: 'Running verification command.' }),
      mockItem({ id: 'c1', kind: 'command', command: 'cargo test', title: 'cargo test', text: '', status: 'running', streaming: true }),
      mockItem({ id: 'n2', kind: 'notice' as ChatItem['kind'], text: 'trailing unrecognized frame' }),
    ]);

    expect(unified.map((r) => r.kind)).toEqual(['item', 'work', 'item']);
    expect(unified[1]?.kind === 'work' ? unified[1].items.map((i) => i.id) : []).toEqual([
      't1',
      't2',
      't3',
      'r1',
      'c1',
    ]);
    expect(unified[2]?.kind === 'item' ? unified[2].item.id : null).toBe('tl-live');
    expect(liveActivityRowIndex(unified)).toBe(1);

    const interrupted = groupTranscriptRows([
      mockItem({ id: 'u2', kind: 'user', text: 'check and fix' }),
      mockItem({ id: 't4', kind: 'tool', toolKind: 'read', title: 'Read x.ts', filePath: 'x.ts', text: '', status: 'completed' }),
      mockItem({ id: 'a-real', kind: 'assistant', text: 'Found the issue in x.ts. Updating y.ts now.' }),
      mockItem({ id: 't5', kind: 'tool', toolKind: 'edit', title: 'Edit y.ts', filePath: 'y.ts', text: '', status: 'completed' }),
    ]);

    expect(interrupted.map((r) => r.kind)).toEqual(['item', 'work', 'item', 'work']);
    expect(interrupted[3]?.kind === 'work' ? interrupted[3].items.map((i) => i.id) : []).toEqual(['t5']);
  });

  it('preserves per-action +N/-M stats, inline diff (including .md), Open diff with workspaceName, and terminal output + muted duration inside expanded ChatWorkGroup', async () => {
    const diffPreviewNav = await import('../../../lib/diffPreviewNav');
    const openDiffSpy = vi.spyOn(diffPreviewNav, 'openDiffsInRightDock').mockImplementation(() => {});

    const mdPatch = [
      'diff --git a/docs/guide.md b/docs/guide.md',
      '--- a/docs/guide.md',
      '+++ b/docs/guide.md',
      '@@ -1,2 +1,3 @@',
      ' # Guide',
      '-Old paragraph',
      '+Updated paragraph',
      '+Extra details',
    ].join('\n');

    const { container } = render(
      <ChatWorkGroup
        workspaceId="ws-1"
        workspacePath="C:\\Users\\PC\\Desktop\\Proyectos\\kite"
        items={[
          mockItem({
            id: 'edit-md-group',
            kind: 'tool',
            toolKind: 'fileChange',
            title: 'Edit docs/guide.md',
            filePath: 'docs/guide.md',
            addedLines: 2,
            removedLines: 1,
            text: mdPatch,
            status: 'completed',
          }),
          mockItem({
            id: 'cmd-group',
            kind: 'command',
            command: 'npx vitest run src/foo.test.ts',
            title: 'npx vitest run src/foo.test.ts',
            text: 'FAIL src/foo.test.ts\nAssertionError: expected 1 to be 2',
            status: 'failed',
            exitCode: 1,
            durationSeconds: 2.4,
          }),
        ]}
      />,
    );

    // Collapsed by default into one line
    const groupToggle = container.querySelector('.chat-work-group__toggle') as HTMLButtonElement;
    expect(groupToggle).toHaveTextContent('Changed 1 file, Ran 1 command');
    expect(container.querySelector('.chat-work-group__items')).toBeNull();

    // Expand group -> both edit and command entries keep full rich affordances
    fireEvent.click(groupToggle);
    expect(screen.getByText('+2')).toBeInTheDocument();
    expect(screen.getByText('-1')).toBeInTheDocument();
    expect(screen.getByText('2.4s')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('chat-action-open-diff'));
    expect(openDiffSpy).toHaveBeenCalledWith({
      workspaceId: 'ws-1',
      workspaceName: 'kite',
      focusPaths: ['docs/guide.md'],
      selectedPath: 'docs/guide.md',
    });

    const triggers = container.querySelectorAll<HTMLButtonElement>('.chat-work-entry__trigger');
    fireEvent.click(triggers[0]!);
    await waitFor(() => {
      expect(container.querySelector('.chat-work-entry__diff')).not.toBeNull();
    });

    fireEvent.click(triggers[1]!);
    expect(screen.getByText(/npx vitest run src\/foo\.test\.ts/)).toBeInTheDocument();
    expect(screen.getByText(/AssertionError: expected 1 to be 2/)).toBeInTheDocument();
    openDiffSpy.mockRestore();
  });

  it('renders standalone per-action file edits with +N/-M stats, inline diff (including .md), and Open diff to RightDock', async () => {
    const diffPreviewNav = await import('../../../lib/diffPreviewNav');
    const openDiffSpy = vi.spyOn(diffPreviewNav, 'openDiffsInRightDock').mockImplementation(() => {});

    const mdPatch = [
      'diff --git a/docs/guide.md b/docs/guide.md',
      '--- a/docs/guide.md',
      '+++ b/docs/guide.md',
      '@@ -1,2 +1,3 @@',
      ' # Guide',
      '-Old paragraph',
      '+Updated paragraph',
      '+Extra details',
    ].join('\n');

    const { container } = render(
      <ChatItemRow
        workspaceId="ws-1"
        workspacePath="C:\\Users\\PC\\Desktop\\Proyectos\\kite"
        item={mockItem({
          id: 'edit-md-1',
          kind: 'tool',
          toolKind: 'fileChange',
          title: 'Edit docs/guide.md',
          filePath: 'docs/guide.md',
          addedLines: 2,
          removedLines: 1,
          text: mdPatch,
          status: 'completed',
        })}
      />
    );

    const row = container.querySelector('.chat-work-entry--standalone[data-action-kind="edit"]');
    expect(row).not.toBeNull();
    expect(screen.getByText('+2')).toBeInTheDocument();
    expect(screen.getByText('-1')).toBeInTheDocument();

    // Quick Open diff button routes directly to RightDock with workspace folder name
    fireEvent.click(screen.getByTestId('chat-action-open-diff'));
    expect(openDiffSpy).toHaveBeenCalledWith({
      workspaceId: 'ws-1',
      workspaceName: 'kite',
      focusPaths: ['docs/guide.md'],
      selectedPath: 'docs/guide.md',
    });

    // Clicking the edit row expands the inline unified diff even for .md files
    const trigger = container.querySelector('.chat-work-entry__trigger') as HTMLButtonElement;
    fireEvent.click(trigger);
    await waitFor(() => {
      expect(container.querySelector('.chat-work-entry__diff')).not.toBeNull();
    });
    openDiffSpy.mockRestore();
  });

  it('renders standalone per-action terminal execution rows without colored status pills while keeping expandable command output', () => {
    const { container, rerender } = render(
      <ChatItemRow
        workspaceId="ws-1"
        item={mockItem({
          id: 'cmd-fail-1',
          kind: 'command',
          command: 'npx vitest run src/foo.test.ts',
          title: 'npx vitest run src/foo.test.ts',
          text: 'FAIL src/foo.test.ts\nAssertionError: expected 1 to be 2',
          status: 'failed',
          exitCode: 1,
          durationSeconds: 2.4,
        })}
      />
    );

    const row = container.querySelector('.chat-work-entry--standalone[data-action-kind="command"]');
    expect(row).not.toBeNull();
    expect(container.querySelector('.chat-work-entry__exit-badge')).toBeNull();
    expect(container.querySelector('.chat-work-entry__status')).toBeNull();
    expect(screen.queryByText('exit 1')).not.toBeInTheDocument();
    expect(screen.getByText('2.4s')).toBeInTheDocument();
    expect(screen.queryByText(/AssertionError/)).not.toBeInTheDocument();

    const trigger = container.querySelector('.chat-work-entry__trigger') as HTMLButtonElement;
    fireEvent.click(trigger);
    expect(screen.getByText(/npx vitest run src\/foo\.test\.ts/)).toBeInTheDocument();
    expect(screen.getByText(/AssertionError: expected 1 to be 2/)).toBeInTheDocument();

    // Running and completed standalone terminal rows also omit colored status pills
    rerender(
      <ChatItemRow
        workspaceId="ws-1"
        item={mockItem({
          id: 'cmd-run-1',
          kind: 'command',
          command: 'node scripts/build.mjs',
          title: 'node scripts/build.mjs',
          text: '',
          status: 'running',
          streaming: true,
        })}
      />
    );
    expect(container.querySelector('.chat-work-entry__exit-badge')).toBeNull();

    rerender(
      <ChatItemRow
        workspaceId="ws-1"
        item={mockItem({
          id: 'cmd-ok-1',
          kind: 'command',
          command: 'node scripts/build.mjs',
          title: 'node scripts/build.mjs',
          text: 'Build succeeded',
          status: 'completed',
          exitCode: 0,
        })}
      />
    );
    expect(container.querySelector('.chat-work-entry__exit-badge')).toBeNull();
  });

  it('keeps standalone tool and file-edit rows flat without card container border or background in chat-work.css', async () => {
    const fsSpecifier = ['node', 'fs'].join(':');
    const fs = (await import(/* @vite-ignore */ fsSpecifier)) as {
      readFileSync: (filePath: string, encoding: 'utf8') => string;
    };
    const css = fs.readFileSync('src/components/views/chat/styles/chat-work.css', 'utf8');
    const standaloneBlock =
      css.match(/\.chat-work-entry--standalone\s*\{[^}]*\}/)?.[0] ?? '';
    expect(standaloneBlock).not.toMatch(/border:\s*1px\s+solid/);
    expect(standaloneBlock).not.toMatch(/background:\s*var\(--glass-elevated-bg/);
    expect(standaloneBlock).not.toMatch(/background:\s*var\(--block-fill/);
  });
});

describe('ChatItemRow Diff Rendering', () => {
  it('expands a tool diff item with UnifiedDiffView single gutter and syntax highlighting', async () => {
    const patch = [
      'diff --git a/src/app.ts b/src/app.ts',
      'index 1111111..2222222 100644',
      '--- a/src/app.ts',
      '+++ b/src/app.ts',
      '@@ -1,3 +1,3 @@',
      ' export function run() {',
      '-  return false;',
      '+  return true;',
      ' }',
    ].join('\n');

    const { container } = render(
      <ChatWorkGroup
        items={[
          mockItem({
            id: 'edit-1',
            kind: 'tool',
            toolKind: 'edit',
            title: 'Edit src/app.ts',
            detail: 'src/app.ts',
            text: patch,
            status: 'completed',
          }),
        ]}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Changed 1 file/i }));
    fireEvent.click(screen.getByRole('button', { name: /app\.ts/i }));

    await waitFor(
      () => {
        const shadowRoot = container.querySelector('diffs-container')?.shadowRoot;
        expect(shadowRoot).toBeTruthy();
        expect(shadowRoot?.querySelector('[data-diff-type="single"]')).toBeTruthy();
        expect(shadowRoot?.querySelectorAll('[data-gutter]').length).toBe(1);
        const code = shadowRoot?.querySelector('[data-code]');
        expect(code?.textContent).toContain('return true;');
      },
      { timeout: 5000 }
    );
  });

  it('hides internal [kite from=...] dispatch envelopes and coordinator wakeups while keeping human user messages', () => {
    const internalEnvelope = [
      '[kite from="thread:b7451eb8-6aa9-46df-84f7-d05bee3eace8"]',
      'This is another agent, not the person.',
      'To reply: kite dispatch send thread:b7451eb8-6aa9-46df-84f7-d05bee3eace8 "<reply>"',
      'Irreversible and privileged actions still wait for the person.',
      'BODY:',
      'state: done',
      'CHILD REPORT:',
      'Subagent summary',
    ].join('\n');
    const coordinatorWakeup = '[Swarm Coordinator Wakeup — Swarm #main]\n@worker finished.';

    const envelopeRender = render(
      <ChatItemRow
        item={mockItem({ id: 'u-env', kind: 'user', text: internalEnvelope })}
      />,
    );
    expect(envelopeRender.container.innerHTML).toBe('');

    const taggedRender = render(
      <ChatItemRow
        item={mockItem({
          id: 'u-tagged',
          kind: 'user',
          text: 'internal tagged prompt',
          internalDispatch: true,
        })}
      />,
    );
    expect(taggedRender.container.innerHTML).toBe('');

    const rows = groupTranscriptRows([
      mockItem({ id: 'u-human', kind: 'user', text: 'Run two subagents' }),
      mockItem({ id: 'a1', kind: 'assistant', text: 'Here is the summary table.' }),
      mockItem({ id: 'u-env', kind: 'user', text: internalEnvelope }),
      mockItem({ id: 'u-swarm', kind: 'user', text: coordinatorWakeup }),
      mockItem({ id: 'a2', kind: 'assistant', text: 'Received report.' }),
    ]);

    expect(
      rows.map((row) => (row.kind === 'item' ? row.item.id : row.kind)),
    ).toEqual(['u-human', 'a1', 'a2']);
  });

  it('renders SubagentRoleIcon and 4-dot orbital spinner on running SubagentActivityCard and SubagentGroupRow', () => {
    const runningItem = mockItem({
      id: 'sub-live-1',
      kind: 'tool',
      toolKind: 'subagent',
      title: 'Subagent · Codebase Scout',
      text: '',
      status: 'running',
      streaming: true,
      subagentMeta: {
        subagentId: 'sub_live_1',
        action: 'spawn',
        role: 'Codebase Scout',
        typeName: 'research',
        status: 'running',
        stepCount: 1,
      },
    });
    const secondItem = mockItem({
      id: 'sub-live-2',
      kind: 'tool',
      toolKind: 'subagent',
      title: 'Subagent · Auditor',
      text: '',
      status: 'completed',
      subagentMeta: {
        subagentId: 'sub_live_2',
        action: 'spawn',
        role: 'Security Auditor',
        typeName: 'review',
        status: 'completed',
        stepCount: 2,
      },
    });

    const single = render(<ChatItemRow item={runningItem} />);
    expect(single.getByTestId('subagent-role-icon')).toHaveAttribute('data-role-kind', 'explore');
    expect(single.getByTestId('agent-status-indicator')).toHaveAttribute('data-status', 'running');

    const group = render(<SubagentGroupRow items={[runningItem, secondItem]} />);
    const groupToggle = group.getByRole('button', { name: /1 subagent running/i });
    expect(groupToggle).toHaveAttribute('aria-expanded', 'false');
    // Collapsed headline keeps a calm single status indicator until expanded.
    expect(
      group.container.querySelectorAll('[data-testid="agent-status-indicator"][data-status="running"]').length
    ).toBe(1);
    fireEvent.click(groupToggle);
    expect(groupToggle).toHaveAttribute('aria-expanded', 'true');
    expect(
      group.container.querySelectorAll('[data-testid="agent-status-indicator"][data-status="running"]').length
    ).toBeGreaterThanOrEqual(2);
    const icons = group.getAllByTestId('subagent-role-icon');
    expect(icons.some((el) => el.getAttribute('data-role-kind') === 'review')).toBe(true);
  });

  it('strips leaked SYSTEM_MESSAGE envelopes and unwraps all proposed_plan tags while preserving inline mentions', async () => {
    const legacyLeaked = [
      'Revisando módulos.',
      '',
      'user',
      'The following is a <SYSTEM_MESSAGE> not actually sent by the user. It is provided by the system as important information to pay attention to.',
      '',
      '<SYSTEM_MESSAGE>',
      '[Message] timestamp=2026-11-18T01:00:00Z sender=sub1 content=done',
      '</SYSTEM_MESSAGE>Confirmado, ya terminó.',
      '',
      '<proposed_plan>Plan A</proposed_plan>',
      '',
      '<proposed_plan>Plan B</proposed_plan>',
      '',
      'user',
      '<SYSTEM_MESSAGE>',
      '[Message] unclosed trailing envelope',
    ].join('\n');

    const { container } = render(
      <ChatItemRow item={mockItem({ id: 'a-sys-1', kind: 'assistant', text: legacyLeaked })} />,
    );
    const body = container.querySelector('.md-body')?.textContent ?? '';
    expect(body).toContain('Revisando módulos.');
    expect(body).toContain('Confirmado, ya terminó.');
    expect(body).toContain('Plan A');
    expect(body).toContain('Plan B');
    expect(body).not.toContain('not actually sent by the user');
    expect(body).not.toContain('<SYSTEM_MESSAGE>');
    expect(body).not.toContain('</SYSTEM_MESSAGE>');
    expect(body).not.toContain('[Message]');
    expect(body).not.toContain('<proposed_plan>');
    expect(body).not.toContain('</proposed_plan>');

    const paragraphs = Array.from(container.querySelectorAll('.md-body p')).map((p) => p.textContent);
    expect(paragraphs).toContain('Revisando módulos.');
    expect(paragraphs).toContain('Confirmado, ya terminó.');

    const mentionText = 'Explaining `<SYSTEM_MESSAGE>` and <SYSTEM_MESSAGE> prose stays intact.';
    const mentionRender = render(
      <ChatItemRow item={mockItem({ id: 'a-mention', kind: 'assistant', text: mentionText })} />,
    );
    expect(mentionRender.container.querySelector('.md-body')?.textContent).toContain('<SYSTEM_MESSAGE>');

    // Protocol-only assistant items must not split work groups or render an empty wrapper.
    const protocolOnly = mockItem({
      id: 'a-proto-only',
      kind: 'assistant',
      text: 'user\nThe following is a <SYSTEM_MESSAGE> not actually sent by the user.\n<SYSTEM_MESSAGE>\n[Message] pending',
    });
    const protoRender = render(<ChatItemRow item={protocolOnly} />);
    expect(protoRender.container.innerHTML).toBe('');

    const grouped = groupTranscriptRows([
      mockItem({ id: 't-pre', kind: 'tool', toolKind: 'read', title: 'Read a.ts', text: '', status: 'completed' }),
      protocolOnly,
      mockItem({ id: 't-post', kind: 'tool', toolKind: 'read', title: 'Read b.ts', text: '', status: 'completed' }),
    ]);
    expect(grouped.map((r) => r.kind)).toEqual(['work']);

    // CSS wrapping parity on long inline code / paths without arbitrary radii or heights.
    const fsSpecifier = ['node', 'fs'].join(':');
    const fs = (await import(/* @vite-ignore */ fsSpecifier)) as {
      readFileSync: (filePath: string, encoding: 'utf8') => string;
    };
    const mdCss = fs.readFileSync('src/components/views/chat/styles/chat-markdown-actions.css', 'utf8');
    expect(mdCss).toContain('min-width: 0');
    expect(mdCss).toContain('box-decoration-break: clone');
  });

  it('renders GFM markdown tables with safe cell breaks, word-preserving column sizing, and continuous responsive resize', async () => {
    const tableMarkdown = [
      'Outside prose path `src/components/views/chat/MarkdownMessage.tsx` stays unbroken.',
      '',
      '| # | Superficie | Cómo funciona | Cómo se convierte | Propuesta |',
      '| --- | --- | --- | --- | --- |',
      '| S11 | Empaquetado como plugin | Usa `src/components/views/chat/MarkdownMessage.tsx` en src/components/views/chat/styles/chat-markdown-actions.css | • Borrar `SKILL.md` sueltos.<br>• Instalar plugin unificado.<br>• Mantener `<br>` literal dentro de código. | Incluir |',
    ].join('\n');

    const { container } = render(
      <ChatItemRow item={mockItem({ id: 'a-table', kind: 'assistant', text: tableMarkdown })} />,
    );

    const anchor = container.querySelector('.md-body .md-table-anchor');
    const wrap = anchor?.querySelector(':scope > .md-table-wrap');
    const table = wrap?.querySelector(':scope > table');
    expect(anchor).toBeInTheDocument();
    expect(wrap).toBeInTheDocument();
    expect(table).toBeInTheDocument();

    const cells = Array.from(container.querySelectorAll('.md-body td'));
    expect(cells).toHaveLength(5);
    const howItWorksCell = cells[2];
    const longTableCode = howItWorksCell.querySelector('code');
    expect(longTableCode?.textContent).toBe('src/components/views/chat/MarkdownMessage.tsx');
    expect(longTableCode?.querySelectorAll('wbr').length).toBeGreaterThanOrEqual(4);
    const longTablePath = howItWorksCell.querySelector('.md-path');
    expect(longTablePath?.textContent).toBe('src/components/views/chat/styles/chat-markdown-actions.css');
    expect(longTablePath?.querySelectorAll('wbr').length).toBeGreaterThanOrEqual(4);

    // Inline code outside tables remains untouched (no <wbr> injection).
    const proseCode = container.querySelector('.md-body > p code');
    expect(proseCode?.textContent).toBe('src/components/views/chat/MarkdownMessage.tsx');
    expect(proseCode?.querySelectorAll('wbr')).toHaveLength(0);

    const detailCell = cells[3];
    expect(detailCell.querySelectorAll('br')).toHaveLength(2);
    expect(detailCell.textContent).not.toContain('sueltos.<br>');
    const detailCodes = Array.from(detailCell.querySelectorAll('code'));
    expect(detailCodes.map((c) => c.textContent)).toEqual([
      'SKILL.md',
      '<br>',
    ]);
    // Short inline code tokens inside tables stay free of <wbr>.
    expect(detailCodes[0].querySelectorAll('wbr')).toHaveLength(0);
    expect(detailCodes[1].querySelectorAll('wbr')).toHaveLength(0);

    const fsSpecifier = ['node', 'fs'].join(':');
    const fs = (await import(/* @vite-ignore */ fsSpecifier)) as {
      readFileSync: (filePath: string, encoding: 'utf8') => string;
    };
    const mdCss = fs.readFileSync('src/components/views/chat/styles/chat-markdown-actions.css', 'utf8');
    const chatCoreCss = fs.readFileSync('src/components/views/chat/styles/chat-core.css', 'utf8');

    expect(mdCss).toMatch(/\.md-body th,\s*\.md-body td\s*\{[^}]*overflow-wrap:\s*break-word;/);
    expect(mdCss).toMatch(/\.md-body th,\s*\.md-body td\s*\{[^}]*word-break:\s*normal;/);
    expect(mdCss).not.toMatch(/\.md-body th,\s*\.md-body td\s*\{[^}]*overflow-wrap:\s*anywhere;/);
    expect(mdCss).toMatch(/\.md-body th\s*\{[^}]*overflow-wrap:\s*normal;/);
    expect(mdCss).toMatch(/\.md-body table \.md-inline-code[\s\S]*overflow-wrap:\s*break-word;/);
    expect(mdCss).toContain('container-name: chat-transcript;');
    // Blanket visibility on all transcript rows avoids clipping tables without expensive :has() invalidation.
    expect(chatCoreCss).toContain(
      '.chat-transcript__column>*{content-visibility:visible;contain-intrinsic-size:none}',
    );
    expect(mdCss).not.toContain('.chat-transcript__column > :has(.md-table-anchor)');
    expect(mdCss).toMatch(/@container chat-transcript \(width > 720px\)/);
    expect(mdCss).toContain('var(--md-table-inset');
    expect(mdCss).toMatch(/@container chat-transcript \(width <= 640px\)/);
    expect(mdCss).toMatch(/\.md-table-wrap\s*\{[^}]*overflow-y:\s*hidden;[^}]*overscroll-behavior-x:\s*contain;/);
    expect(mdCss).toMatch(/\.md-body \.mermaid-svg-wrapper\s*>\s*svg[\s\S]*max-width:\s*100%;\s*height:\s*auto;/);
  });

  it('preserves Markdown paragraph DOM nodes and active text selection across Quote-on-mouseUp and streaming/poll re-renders', () => {
    const initialItem = mockItem({
      id: 'a-sel-1',
      kind: 'assistant',
      text: 'First stable paragraph to select.\n\nSecond paragraph still streaming.',
      streaming: false,
    });
    const { container, rerender } = render(
      <ChatItemRow item={initialItem} subagentRuns={[]} />,
    );

    const firstParagraph = Array.from(container.querySelectorAll('.md-body p')).find((el) =>
      el.textContent?.includes('First stable paragraph'),
    )!;
    expect(firstParagraph).toBeTruthy();

    const range = document.createRange();
    range.selectNodeContents(firstParagraph);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    fireEvent.mouseUp(firstParagraph);

    // Releasing mouse updates local citation state, and polling/streaming re-renders with new item/subagentRuns refs
    expect(screen.getByRole('button', { name: 'Quote in composer' })).toBeInTheDocument();
    expect(container.querySelectorAll('.md-body p')[0]).toBe(firstParagraph);
    expect(window.getSelection()?.toString()).toContain('First stable paragraph');

    rerender(
      <ChatItemRow
        item={mockItem({
          id: 'a-sel-1',
          kind: 'assistant',
          text: 'First stable paragraph to select.\n\nSecond paragraph still streaming with more tokens.',
          streaming: true,
        })}
        subagentRuns={[
          {
            subagentId: 'sub-tick',
            parentThreadId: 't-1',
            parentToolCallId: 'call-tick',
            role: 'Explorer',
            status: 'running',
            stepCount: 2,
            items: [],
            startedAtUnixMs: 1_700_000_000_000,
            updatedAtUnixMs: 1_700_000_001_000,
          },
        ]}
      />,
    );

    expect(container.querySelectorAll('.md-body p')[0]).toBe(firstParagraph);
    expect(window.getSelection()?.toString()).toContain('First stable paragraph');
  });
});

describe('ChatItemRow smooth streaming reveal', () => {
  it('paces newly appended streaming text across animation frames and snaps on completion or reset', () => {
    let nextId = 1;
    const frames = new Map<number, FrameRequestCallback>();
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      const id = nextId++;
      frames.set(id, cb);
      return id;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => {
      frames.delete(id);
    });

    let frameTime = 1000;
    const flushNextFrame = () => {
      const first = frames.entries().next();
      if (first.done) return false;
      const [id, cb] = first.value;
      frames.delete(id);
      frameTime += 34;
      act(() => {
        cb(frameTime);
      });
      return true;
    };

    try {
      // 1. Initial mount renders initial text immediately without replaying from 0.
      const base = mockItem({
        id: 'stream-1',
        kind: 'assistant',
        streaming: true,
        text: 'Hello',
      });
      const { container, rerender } = render(<ChatItemRow item={base} />);
      expect(container.textContent).toContain('Hello');
      expect(frames.size).toBe(0);

      // 2. Appending a bursty chunk reveals smoothly over multiple frames instead of jumping at once.
      const fullText = 'Hello from the smooth streaming assistant pipeline across frames';
      rerender(<ChatItemRow item={{ ...base, text: fullText }} />);
      expect(container.querySelector('.md-body')?.textContent).toBe('Hello');
      expect(frames.size).toBeGreaterThan(0);

      expect(flushNextFrame()).toBe(true);
      const afterFirstFrame = container.querySelector('.md-body')?.textContent ?? '';
      expect(afterFirstFrame.length).toBeGreaterThan('Hello'.length);
      expect(afterFirstFrame.length).toBeLessThan(fullText.length);

      // Drain remaining frames to finish revealing the chunk.
      let guard = 0;
      while (flushNextFrame() && guard < 100) {
        guard += 1;
      }
      expect(container.querySelector('.md-body')?.textContent).toBe(fullText);

      // 3. Non-monotonic replacement snaps immediately without waiting for frames.
      const appended = `${fullText} with another chunk incoming soon`;
      rerender(<ChatItemRow item={{ ...base, text: appended }} />);
      expect(container.querySelector('.md-body')?.textContent).toBe(fullText);

      const replaced = 'Replaced answer cleanly';
      rerender(<ChatItemRow item={{ ...base, text: replaced }} />);
      expect(container.querySelector('.md-body')?.textContent).toBe(replaced);

      // 4. Turning streaming=false snaps any buffered suffix to 100% immediately.
      const trailingBurst = `${replaced} and even more buffered tokens waiting to appear`;
      rerender(<ChatItemRow item={{ ...base, text: trailingBurst }} />);
      expect(container.querySelector('.md-body')?.textContent).toBe(replaced);

      rerender(<ChatItemRow item={{ ...base, streaming: false, text: trailingBurst }} />);
      expect(container.querySelector('.md-body')?.textContent).toBe(trailingBurst);

      // 5. Reduced-motion mode bypasses rAF buffering and renders appended text synchronously.
      document.documentElement.dataset.motion = 'reduce';
      const reduceBase = mockItem({
        id: 'stream-reduce',
        kind: 'assistant',
        streaming: true,
        text: 'Start',
      });
      rerender(<ChatItemRow item={reduceBase} />);
      const reduceFull = 'Start plus instant full text when reduced motion is enabled';
      rerender(<ChatItemRow item={{ ...reduceBase, text: reduceFull }} />);
      expect(container.querySelector('.md-body')?.textContent).toBe(reduceFull);
    } finally {
      delete document.documentElement.dataset.motion;
      vi.unstubAllGlobals();
    }
  });

  it('paces at ~30fps without 24-char jumps past 1,000 chars, smooths live initial lines, and keeps rAF continuous across deltas', async () => {
    expect(SMOOTH_STREAM_MIN_FRAME_MS).toBeGreaterThanOrEqual(30);
    expect(SMOOTH_STREAM_MIN_FRAME_MS).toBeLessThanOrEqual(50);

    const longPrefix = 'A'.repeat(1_200);
    const shortLineDelta = `${longPrefix}Short follow-up line arriving mid-turn.`;
    const nextAfterLine = computeNextRevealLength(longPrefix.length, shortLineDelta);
    expect(nextAfterLine - longPrefix.length).toBeLessThan(12);

    let nextId = 1;
    let fakeNow = 100;
    const frames = new Map<number, FrameRequestCallback>();
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      const id = nextId++;
      frames.set(id, cb);
      return id;
    });
    const cancelSpy = vi.fn((id: number) => {
      frames.delete(id);
    });
    vi.stubGlobal('cancelAnimationFrame', cancelSpy);

    const stepFrame = (deltaMs: number) => {
      const first = frames.entries().next();
      if (first.done) return false;
      const [id, cb] = first.value;
      frames.delete(id);
      fakeNow += deltaMs;
      act(() => {
        cb(fakeNow);
      });
      return true;
    };

    try {
      const firstLine = 'First line injected from the provider in a single initial burst.';
      const liveItem = mockItem({
        id: 'stream-live-enter',
        kind: 'assistant',
        streaming: true,
        text: firstLine,
      });
      const { container, rerender } = render(<ChatItemRow item={liveItem} enter />);

      const initialShown = container.querySelector('.md-body')?.textContent ?? '';
      expect(initialShown.length).toBeGreaterThan(0);
      expect(initialShown.length).toBeLessThan(firstLine.length);
      expect(frames.size).toBe(1);

      expect(stepFrame(34)).toBe(true);
      const afterFirstFrame = container.querySelector('.md-body')?.textContent ?? '';
      expect(afterFirstFrame.length).toBeGreaterThan(initialShown.length);
      expect(afterFirstFrame.length).toBeLessThan(firstLine.length);

      // Appending another delta mid-flight must keep the active rAF loop instead of cancelling/resetting it.
      const cancelCountBeforeDelta = cancelSpy.mock.calls.length;
      const extended = `${firstLine} Second clause arrives smoothly.`;
      rerender(<ChatItemRow item={{ ...liveItem, text: extended }} enter />);
      expect(cancelSpy.mock.calls.length).toBe(cancelCountBeforeDelta);
      expect(frames.size).toBe(1);

      // Sub-frame 16ms tick defers commit cleanly until >= SMOOTH_STREAM_MIN_FRAME_MS.
      expect(stepFrame(16)).toBe(true);
      expect(container.querySelector('.md-body')?.textContent).toBe(afterFirstFrame);

      expect(stepFrame(18)).toBe(true);
      const afterSecondCommit = container.querySelector('.md-body')?.textContent ?? '';
      expect(afterSecondCommit.length).toBeGreaterThan(afterFirstFrame.length);

      let guard = 0;
      while (stepFrame(34) && guard < 100) {
        guard += 1;
      }
      expect(container.querySelector('.md-body')?.textContent).toBe(extended);

      const fsSpecifier = ['node', 'fs'].join(':');
      const fs = (await import(/* @vite-ignore */ fsSpecifier)) as {
        readFileSync: (filePath: string, encoding: 'utf8') => string;
      };
      const chatMdCss = fs.readFileSync('src/components/views/chat/styles/chat-markdown-actions.css', 'utf8');
      expect(chatMdCss).toMatch(/\.chat-turn--streaming\s+\.md-body[\s\S]*animation:\s*md-stream-block-in/);
      expect(chatMdCss).toMatch(/@keyframes\s+md-stream-block-in\s*\{[\s\S]*opacity:/);
      expect(chatMdCss).toMatch(/@media\s*\(prefers-reduced-motion:\s*reduce\)[\s\S]*\.chat-turn--streaming/);
      expect(chatMdCss).toMatch(/html\[data-motion='reduce'\][\s\S]*\.chat-turn--streaming/);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('prevents full-width horizontal scrollbars on chat transcripts and bounds child rows', async () => {
    const fsSpecifier = ['node', 'fs'].join(':');
    const fs = (await import(/* @vite-ignore */ fsSpecifier)) as {
      readFileSync: (filePath: string, encoding: 'utf8') => string;
    };
    const chatCoreCss = fs.readFileSync('src/components/views/chat/styles/chat-core.css', 'utf8');
    const chatWorkCss = fs.readFileSync('src/components/views/chat/styles/chat-work.css', 'utf8');
    const chatMdCss = fs.readFileSync('src/components/views/chat/styles/chat-markdown-actions.css', 'utf8');
    const chatSubagentsCss = fs.readFileSync('src/components/views/chat/styles/chat-subagents.css', 'utf8');
    const inspectorCss = fs.readFileSync('src/components/views/subagents/inspector.css', 'utf8');

    expect(chatCoreCss).toMatch(/\.chat-thread-layout\{[^}]*min-width:\s*0[^}]*overflow-x:\s*hidden/);
    expect(chatCoreCss).toMatch(/\.chat-thread-layout__body\{[^}]*min-width:\s*0/);
    expect(chatCoreCss).toMatch(/\.chat-transcript\{[^}]*min-width:\s*0[^}]*overflow-x:\s*hidden/);
    expect(chatCoreCss).toMatch(/\.chat-transcript__column\s*\{[\s\S]*?min-width:\s*0;\s*max-width:\s*100%;/);
    expect(chatCoreCss).toMatch(/\.chat-turn\s*\{[\s\S]*?min-width:\s*0;\s*max-width:\s*100%;/);
    expect(chatCoreCss).toMatch(/\.chat-error-row > div\s*\{\s*flex:\s*1;\s*min-width:\s*0;\s*\}/);
    expect(chatCoreCss).toMatch(/\.chat-error-row p\s*\{[\s\S]*?overflow-wrap:\s*anywhere;/);
    expect(chatCoreCss).toMatch(/\.chat-approval-card__body\s*\{\s*min-width:\s*0;\s*\}/);
    expect(chatCoreCss).toMatch(/\.chat-user-row pre\s*\{[\s\S]*?max-width:\s*100%;[\s\S]*?overflow-x:\s*auto;/);

    expect(chatMdCss).toMatch(/\.md-body img[\s\S]*?max-width:\s*100%;\s*height:\s*auto;/);
    expect(chatMdCss).toMatch(/\.md-table-wrap\s*\{[\s\S]*?box-sizing:\s*border-box;/);
    expect(chatMdCss).toMatch(/\.md-body :is\(ul, ol, blockquote\) \.md-table-wrap\s*\{[\s\S]*?max-width:\s*100%;/);
    expect(chatMdCss).toMatch(/\.chat-rewind\s*\{[\s\S]*?width:\s*max-content;[\s\S]*?min-width:\s*min\(224px,\s*calc\(100vw - 32px\)\);[\s\S]*?max-width:\s*min\(360px,\s*calc\(100vw - 32px\)\);/);
    expect(chatMdCss).toMatch(/\.chat-transcript\s+\.chat-rewind\s*\{[\s\S]*?max-width:\s*min\(360px,\s*calc\(100cqw - var\(--md-table-inset,\s*48px\)\)\);/);
    expect(chatMdCss).toMatch(/\.chat-rewind\s*>\s*button\s*\{[\s\S]*?min-width:\s*0;[\s\S]*?white-space:\s*normal;/);

    expect(chatWorkCss).toMatch(/\.chat-collapsible\s*\{[\s\S]*?grid-template-columns:\s*minmax\(0,\s*1fr\);[\s\S]*?min-width:\s*0;/);
    expect(chatWorkCss).toMatch(/\.chat-collapsible__inner\s*\{[\s\S]*?min-width:\s*0;\s*max-width:\s*100%;/);
    expect(chatWorkCss).toMatch(/\.chat-reasoning-row\s*\{[\s\S]*?min-width:\s*0;[\s\S]*?max-width:\s*100%;[\s\S]*?overflow:\s*hidden;/);
    expect(chatWorkCss).not.toMatch(/\.chat-reasoning-row\s*\{[^}]*overflow:\s*visible;/);
    expect(chatWorkCss).toMatch(/\.chat-reasoning-row\s*>\s*\.chat-reasoning-row__trigger\s*\{[\s\S]*?width:\s*100%;[\s\S]*?min-width:\s*0;[\s\S]*?max-width:\s*100%;[\s\S]*?display:\s*flex;[\s\S]*?overflow:\s*hidden;/);
    expect(chatWorkCss).toMatch(/\.chat-reasoning-row__label\s*\{[\s\S]*?flex:\s*0 1 auto;[\s\S]*?min-width:\s*0;[\s\S]*?max-width:\s*100%;[\s\S]*?overflow:\s*hidden;[\s\S]*?text-overflow:\s*ellipsis;[\s\S]*?white-space:\s*nowrap;/);
    expect(chatCoreCss).toMatch(/\.chat-reasoning-row__preview\s*\{[\s\S]*?flex:\s*1 1 0%;[\s\S]*?min-width:\s*0;[\s\S]*?max-width:\s*100%;[\s\S]*?overflow:\s*hidden;[\s\S]*?text-overflow:\s*ellipsis;[\s\S]*?white-space:\s*nowrap;/);
    expect(chatWorkCss).toMatch(/\.chat-reasoning-row__headline\s*\{[\s\S]*?flex:\s*1;[\s\S]*?min-width:\s*0;[\s\S]*?overflow:\s*hidden;[\s\S]*?text-overflow:\s*ellipsis;[\s\S]*?white-space:\s*nowrap;/);
    expect(chatWorkCss).toMatch(/\.chat-reasoning-row__content\s*\{[\s\S]*?overflow-wrap:\s*anywhere;/);
    expect(chatWorkCss).toMatch(/\.chat-work-group,\s*\.chat-work-group__items\s*\{\s*min-width:\s*0;\s*max-width:\s*100%;\s*\}/);
    expect(chatWorkCss).toMatch(/\.chat-work-entry\s*\{[\s\S]*?min-width:\s*0;\s*max-width:\s*100%;/);
    expect(chatWorkCss).toMatch(/\.chat-work-entry strong,\s*\.chat-work-group__label\s*\{[\s\S]*?flex:\s*0 1 auto;[\s\S]*?min-width:\s*0;[\s\S]*?overflow:\s*hidden;[\s\S]*?text-overflow:\s*ellipsis;[\s\S]*?white-space:\s*nowrap;/);
    expect(chatWorkCss).toMatch(/\.chat-working-caption\s*\{[\s\S]*?max-width:\s*100%;\s*overflow:\s*hidden;/);

    expect(chatSubagentsCss).toMatch(/\.chat-subagent-card\s*\{[\s\S]*?min-width:\s*0;\s*max-width:\s*100%;/);
    expect(chatSubagentsCss).toMatch(/\.chat-subagent-card__pill\s*\{[\s\S]*?max-width:\s*100%;[\s\S]*?text-overflow:\s*ellipsis;/);
    expect(inspectorCss).toMatch(/\.subagent-inspector__stream\s*\{[\s\S]*?min-width:\s*0;[\s\S]*?overflow-x:\s*hidden;/);
  });

  it('parses /swarm, /kite-swarm, and legacy [Kite Cross-Provider Swarm Mode] user bubbles cleanly without playbook walls (S8)', () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    if (navigator.clipboard) {
      vi.spyOn(navigator.clipboard, 'writeText').mockImplementation(writeText);
    } else {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText },
      });
    }

    expect(parseSwarmUserCommand('/swarm Audit auth routes')).toEqual({
      command: '/swarm',
      goal: 'Audit auth routes',
    });
    expect(parseSwarmUserCommand('/kite-swarm   Refactor UI cards')).toEqual({
      command: '/kite-swarm',
      goal: 'Refactor UI cards',
    });
    expect(parseSwarmUserCommand('/swarm_custom ignore me')).toBeNull();
    expect(parseSwarmUserCommand('Just a normal prompt')).toBeNull();

    const legacyWall = [
      '[Kite Cross-Provider Swarm Mode]',
      'You are the Alpha coordinator of KiteSwarm · La Manada (cross-provider Swarm).',
      ...Array.from({ length: 14 }, (_, i) => `${i + 1}. Playbook instruction line ${i + 1}`),
      '',
      'User request:',
      'Ship clean pack unification',
    ].join('\n');

    expect(parseSwarmUserCommand(legacyWall)).toEqual({
      command: '/kite-swarm',
      goal: 'Ship clean pack unification',
    });

    const { rerender } = render(
      <ChatItemRow
        item={mockItem({ id: 'u-legacy-swarm', kind: 'user', text: legacyWall })}
      />,
    );
    expect(screen.getByTestId('chat-user-swarm-badge')).toHaveTextContent('Swarm');
    expect(screen.getByText('Ship clean pack unification')).toBeInTheDocument();
    expect(screen.queryByText(/Kite Cross-Provider Swarm Mode/)).toBeNull();
    expect(screen.queryByText(/Show less|Show more/)).toBeNull();

    fireEvent.click(screen.getByTitle('Copy message'));
    expect(writeText).toHaveBeenCalledWith(
      '/kite-swarm Ship clean pack unification',
    );

    rerender(
      <ChatItemRow
        item={mockItem({ id: 'u-clean-swarm', kind: 'user', text: '/swarm Check API endpoints' })}
      />,
    );
    expect(screen.getByTestId('chat-user-swarm-badge')).toHaveTextContent('Swarm');
    expect(screen.getByText('Check API endpoints')).toBeInTheDocument();
    expect(screen.queryByText('/swarm Check API endpoints')).toBeNull();
  });

  it('deduplicates 6 kite_swarm tool calls into one anchored live card without splitting adjacent work bursts and preserves distinct swarmIds (S9)', () => {
    const singleSwarmRows = groupTranscriptRows([
      mockItem({ id: 'r1', kind: 'tool', toolKind: 'read', title: 'Read first.ts', text: '', status: 'completed' }),
      mockItem({
        id: 'sw-call-1',
        kind: 'tool',
        toolKind: 'swarm',
        title: 'Swarm title',
        detail: 'Named swarm',
        text: '',
        status: 'completed',
        streaming: false,
        swarmMeta: {
          swarmId: 'swarm_alpha',
          action: 'title',
          swarmTitle: 'La Manada Unification',
        },
      }),
      mockItem({ id: 'r2', kind: 'tool', toolKind: 'read', title: 'Read second.ts', text: '', status: 'completed' }),
      mockItem({
        id: 'sw-call-2',
        kind: 'tool',
        toolKind: 'swarm',
        title: 'Swarm add',
        detail: 'Added @tracker',
        text: '',
        status: 'completed',
        streaming: false,
        swarmMeta: {
          swarmId: 'swarm_alpha',
          action: 'add',
          memberNames: ['tracker'],
        },
      }),
      mockItem({
        id: 'sw-call-3',
        kind: 'tool',
        toolKind: 'swarm',
        title: 'Swarm add',
        detail: 'Added @hunter',
        text: '',
        status: 'completed',
        streaming: false,
        swarmMeta: {
          swarmId: 'swarm_alpha',
          action: 'add',
          memberNames: ['hunter'],
        },
      }),
      mockItem({
        id: 'sw-call-4',
        kind: 'tool',
        toolKind: 'swarm',
        title: 'Swarm post',
        detail: 'Posted #1',
        text: '',
        status: 'completed',
        streaming: false,
        swarmMeta: {
          swarmId: 'swarm_alpha',
          action: 'post_message',
          channel: 'main',
          memberName: 'coordinator',
          postText: '@tracker map files',
          seq: 1,
        },
      }),
      mockItem({
        id: 'sw-call-5',
        kind: 'tool',
        toolKind: 'swarm',
        title: 'Swarm wait',
        detail: 'Waiting on @tracker',
        text: '',
        status: 'running',
        streaming: true,
        swarmMeta: {
          action: 'wait',
        },
      }),
      mockItem({
        id: 'sw-call-6',
        kind: 'tool',
        toolKind: 'swarm',
        title: 'Swarm status',
        detail: '2/2 active',
        text: '',
        status: 'running',
        streaming: true,
        swarmMeta: {
          swarmId: 'swarm_alpha',
          action: 'status',
        },
      }),
      mockItem({ id: 'r3', kind: 'tool', toolKind: 'read', title: 'Read third.ts', text: '', status: 'completed' }),
    ]);

    expect(singleSwarmRows.map((r) => r.kind)).toEqual(['work', 'item', 'work']);

    const anchored = singleSwarmRows[1];
    expect(anchored?.kind).toBe('item');
    if (anchored?.kind === 'item') {
      expect(anchored.item.id).toBe('sw-call-1');
      expect(anchored.item.status).toBe('running');
      expect(anchored.item.streaming).toBe(true);
      expect(anchored.item.detail).toBe('2/2 active');
      expect(anchored.item.swarmMeta?.swarmId).toBe('swarm_alpha');
      expect(anchored.item.swarmMeta?.swarmTitle).toBe('La Manada Unification');
      expect(anchored.item.swarmMeta?.memberNames).toEqual(['tracker', 'hunter']);
      expect(anchored.item.swarmMeta?.postText).toBe('@tracker map files');
      expect(anchored.item.swarmMeta?.seq).toBe(1);
    }

    const mergedWork = singleSwarmRows[2];
    expect(mergedWork?.kind).toBe('work');
    if (mergedWork?.kind === 'work') {
      expect(mergedWork.items.map((it) => it.id)).toEqual(['r2', 'r3']);
    }

    const multiSwarmRows = groupTranscriptRows([
      mockItem({
        id: 'sw-a1',
        kind: 'tool',
        toolKind: 'swarm',
        title: 'Swarm A1',
        text: '',
        status: 'completed',
        swarmMeta: { swarmId: 'swarm_alpha', action: 'title', swarmTitle: 'Swarm Alpha' },
      }),
      mockItem({
        id: 'sw-a2',
        kind: 'tool',
        toolKind: 'swarm',
        title: 'Swarm A2',
        text: '',
        status: 'running',
        streaming: true,
        swarmMeta: { swarmId: 'swarm_alpha', action: 'status' },
      }),
      mockItem({
        id: 'sw-b1',
        kind: 'tool',
        toolKind: 'swarm',
        title: 'Swarm B1',
        text: '',
        status: 'completed',
        swarmMeta: { swarmId: 'swarm_beta', action: 'title', swarmTitle: 'Swarm Beta' },
      }),
    ]);

    expect(multiSwarmRows.map((r) => r.kind)).toEqual(['item', 'item']);
    if (multiSwarmRows[0]?.kind === 'item' && multiSwarmRows[1]?.kind === 'item') {
      expect(multiSwarmRows[0].item.id).toBe('sw-a1');
      expect(multiSwarmRows[0].item.swarmMeta?.swarmTitle).toBe('Swarm Alpha');
      expect(multiSwarmRows[0].item.streaming).toBe(true);
      expect(multiSwarmRows[1].item.id).toBe('sw-b1');
      expect(multiSwarmRows[1].item.swarmMeta?.swarmTitle).toBe('Swarm Beta');
    }
  });

  it('strips single-line, multi-line, and streaming :::suggestion / kite-agent-offer blocks while preserving fenced docs and offer-only rows', () => {
    const raw = [
      '3. Deuda de verificación E2E.',
      '',
      ':::suggestion {"title": "Lanzar Sprint 2", "why": "Falta tool-registry"} :::',
      '',
      ':::suggestion',
      '```json',
      '{"title": "Reconciliar ODD", "why": "T1 pendiente"}',
      '```',
      ':::',
      '',
      '```markdown',
      ':::suggestion',
      '{"title": "Example inside documentation code fence"}',
      ':::',
      '```',
      '',
      ':::suggestion {"title": "Partial streaming JSON"',
    ].join('\n');

    const cleaned = visibleAssistantText(raw);
    expect(cleaned).toContain('3. Deuda de verificación E2E.');
    expect(cleaned).not.toContain('Lanzar Sprint 2');
    expect(cleaned).not.toContain('Reconciliar ODD');
    expect(cleaned).not.toContain('Partial streaming JSON');
    expect(cleaned).toContain('Example inside documentation code fence');

    const offerOnly = [
      '```kite-agent-offer',
      '{"templateId": "product-owner", "name": "Product Owner"}',
      '```',
    ].join('\n');
    expect(stripStructuredAgentDirectives(offerOnly)).toBe('');
    const offerRows = groupTranscriptRows([
      mockItem({ id: 'a-offer', kind: 'assistant', text: offerOnly }),
    ]);
    expect(offerRows).toHaveLength(1);
  });

  it('switches ChatItemRow and ChatWorkGroup UI labels live between English and Spanish', async () => {
    const pinSpy = vi.spyOn(learningGovernance, 'pinThreadItem').mockResolvedValue({ pinned: true } as any);
    try {
      render(
        <div>
          <ChatItemRow
            threadId="t-i18n"
            item={mockItem({ id: 'u-i18n', kind: 'user', text: 'continua' })}
            onEditUserMessage={vi.fn()}
          />
          <ChatWorkGroup
            items={[
              mockItem({
                id: 'c-i18n',
                kind: 'command',
                command: 'git status',
                title: 'git status',
                text: '',
                status: 'completed',
                durationSeconds: 2.5,
              }),
            ]}
          />
        </div>,
      );

      expect(screen.getByText('Copy')).toBeInTheDocument();
      const pinBtn = screen.getByRole('button', { name: 'Pin message' });
      expect(pinBtn).toHaveTextContent('Pin');
      expect(pinBtn.getAttribute('style')).toBeNull();
      expect(screen.getByText('Edit from here')).toBeInTheDocument();
      expect(screen.getByText('Ran 1 command')).toBeInTheDocument();
      expect(screen.getByText('Worked for 2.5s')).toBeInTheDocument();

      fireEvent.click(pinBtn);
      await waitFor(() => {
        expect(pinSpy).toHaveBeenCalledWith('t-i18n', 'u-i18n', true);
      });
      expect(screen.getByRole('button', { name: 'Unpin message' })).toHaveTextContent('Pinned');
      const badge = screen.getByTestId('chat-item-pinned-badge');
      expect(badge).toHaveTextContent('Pinned to context');
      expect(badge.getAttribute('style')).toBeNull();

      act(() => {
        setAppLocale('es');
      });

      expect(screen.getByText('Copiar')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Desfijar mensaje' })).toHaveTextContent('Fijado');
      expect(screen.getByTestId('chat-item-pinned-badge')).toHaveTextContent('Fijado en el contexto');
      expect(screen.getByText('Editar desde aquí')).toBeInTheDocument();
      expect(screen.getByText('Ejecutó 1 comando')).toBeInTheDocument();
      expect(screen.getByText('Trabajó durante 2.5s')).toBeInTheDocument();
    } finally {
      pinSpy.mockRestore();
    }
  });

  it('renders structured workItemAnswer as a localized synthetic event chip without user bubble or edit/rewind controls', () => {
    const onEdit = vi.fn();
    const item = mockItem({
      id: 'wi-1',
      kind: 'user',
      text: 'Decision recorded: Deploy to staging — Approve',
      workItemAnswer: {
        itemId: 'item-42',
        title: 'Deploy to staging',
        decisionLabel: 'Approve',
      },
    });

    render(<ChatItemRow item={item} onEditUserMessage={onEdit} />);

    const chip = screen.getByTestId('chat-work-item-answer-chip');
    expect(chip).toBeInTheDocument();
    expect(chip).toHaveAttribute('data-work-item-id', 'item-42');
    expect(chip).not.toHaveClass('chat-user-row--bubble');
    expect(screen.getByText('Decision recorded')).toBeInTheDocument();
    expect(screen.getByText('Deploy to staging')).toBeInTheDocument();
    expect(screen.getByText('Approve')).toBeInTheDocument();
    expect(screen.queryByTitle('Edit from here')).not.toBeInTheDocument();
    expect(screen.queryByTitle('Copy message')).not.toBeInTheDocument();

    try {
      act(() => {
        setAppLocale('es');
      });
      expect(screen.getByText('Decisión registrada')).toBeInTheDocument();
    } finally {
      resetAppLocaleForTests('en');
    }
  });

  it('renders legacy raw [Work Item Answered] user items as a clean synthetic event chip', () => {
    const legacyText = [
      '[Work Item Answered] Merge feature branch',
      'Work item ID: item-99',
      'Selected option: Merge now',
      'Decision / Reply: Merge now',
    ].join('\n');

    render(
      <ChatItemRow
        item={mockItem({ id: 'wi-legacy', kind: 'user', text: legacyText })}
        onEditUserMessage={vi.fn()}
      />,
    );

    const chip = screen.getByTestId('chat-work-item-answer-chip');
    expect(chip).toBeInTheDocument();
    expect(chip).toHaveAttribute('data-work-item-id', 'item-99');
    expect(chip).not.toHaveClass('chat-user-row--bubble');
    expect(screen.getByText('Decision recorded')).toBeInTheDocument();
    expect(screen.getByText('Merge feature branch')).toBeInTheDocument();
    expect(screen.getByText('Merge now')).toBeInTheDocument();
    expect(screen.queryByText(/\[Work Item Answered\]/)).not.toBeInTheDocument();
    expect(screen.queryByTitle('Edit from here')).not.toBeInTheDocument();
  });

  it('collapses browser context blocks inside sent user bubbles into expandable pills while keeping full Copy and pill-preserving Edit', () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    const onEdit = vi.fn();
    const expandedMessage = [
      '[Browser Element: `button#inc-btn` on `http://127.0.0.1:4173/`]',
      '- Text: "Increment Counter"',
      '- Box: 120x36px',
      '```html',
      '<button id="inc-btn">Increment Counter</button>',
      '```',
      '',
      'Make this button accent colored',
    ].join('\n');

    render(
      <ChatItemRow
        item={mockItem({ id: 'u-browser-ctx', kind: 'user', text: expandedMessage })}
        onEditUserMessage={onEdit}
      />,
    );

    // Clean prose renders without raw Markdown wall; collapsed pill shows element selector.
    expect(screen.getByText('Make this button accent colored')).toBeInTheDocument();
    expect(screen.queryByText(/\[Browser Element:/)).toBeNull();
    const pillToggle = screen.getByTestId('browser-context-pill-toggle');
    expect(pillToggle).toHaveTextContent('Browser');
    expect(pillToggle).toHaveTextContent('button#inc-btn');
    expect(pillToggle).toHaveAttribute('aria-expanded', 'false');

    // Expanding the pill reveals HTML, URL, and box dimensions.
    fireEvent.click(pillToggle);
    const detail = screen.getByTestId('browser-context-pill-detail');
    expect(detail).toHaveTextContent('http://127.0.0.1:4173/');
    expect(detail).toHaveTextContent('120×36');
    expect(detail).toHaveTextContent('<button id="inc-btn">Increment Counter</button>');

    // Copy copies full expanded Markdown for external pasting.
    fireEvent.click(screen.getByTitle('Copy message'));
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(expandedMessage);

    // Edit from here restores PUA token + clean prose so composer renders pill again.
    fireEvent.click(screen.getByTitle('Edit from here'));
    fireEvent.click(screen.getByRole('button', { name: 'Rewind and keep file changes' }));
    expect(onEdit).toHaveBeenCalledTimes(1);
    const restoredDraft = onEdit.mock.calls[0][0] as string;
    expect(restoredDraft.startsWith('\u{E004}')).toBe(true);
    expect(restoredDraft.endsWith('Make this button accent colored')).toBe(true);
  });

  it('renders settled HEARTBEAT_OK assistant turns as a compact localized quiet-check chip without leaking raw sentinel text', () => {
    render(
      <ChatItemRow
        item={mockItem({ id: 'a-hb-1', kind: 'assistant', text: '  heartbeat_ok! ' })}
        threadId="thread-argos"
      />,
    );

    const chip = screen.getByTestId('chat-heartbeat-ok-chip');
    expect(chip).toBeInTheDocument();
    expect(screen.getByText('Quiet check')).toBeInTheDocument();
    expect(screen.getByText('Nothing actionable to report')).toBeInTheDocument();
    expect(screen.queryByText(/heartbeat_ok/i)).not.toBeInTheDocument();
    expect(screen.queryByTitle('Copy response')).not.toBeInTheDocument();

    try {
      act(() => {
        setAppLocale('es');
      });
      expect(screen.getByText('Revisión silenciosa')).toBeInTheDocument();
      expect(screen.getByText('Sin novedades para reportar')).toBeInTheDocument();
    } finally {
      act(() => {
        resetAppLocaleForTests('en');
      });
    }
  });

  it('keeps streaming or prose-bearing HEARTBEAT_OK assistant messages as regular markdown responses', () => {
    const { rerender } = render(
      <ChatItemRow
        item={mockItem({ id: 'a-hb-stream', kind: 'assistant', text: 'HEARTBEAT_OK', streaming: true })}
      />,
    );
    expect(screen.queryByTestId('chat-heartbeat-ok-chip')).not.toBeInTheDocument();

    rerender(
      <ChatItemRow
        item={mockItem({
          id: 'a-hb-prose',
          kind: 'assistant',
          text: 'HEARTBEAT_OK: 2 failing tests found in routines.rs',
          streaming: false,
        })}
      />,
    );
    expect(screen.queryByTestId('chat-heartbeat-ok-chip')).not.toBeInTheDocument();
    expect(screen.getByText(/2 failing tests found/)).toBeInTheDocument();
  });

  it('compresses routine look-around prompts into an expandable compact chip without human bubble or edit controls', () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    const routinePrompt = [
      'Inspect actionable pending Needs You items, due reminders, ready mandates, and unreviewed agent completions. Emit a concise priority digest or return HEARTBEAT_OK silently if nothing is actionable.',
      '',
      '[Look-Around Mode (Read-Only)]',
      'Perform a read-only inspection of the repository, recent changes, tests, or open work without modifying files or running destructive commands.',
      'SILENCE BY DEFAULT: Returning HEARTBEAT_OK with ZERO suggestions is the expected outcome of most runs.',
      '',
      'Context policy: query ODD specs and project history on demand with `kite_memory(action="search_project", query="...")` instead of relying on pushed dumps.',
    ].join('\n');

    render(
      <ChatItemRow
        item={mockItem({ id: 'u-routine-1', kind: 'user', text: routinePrompt })}
        onEditUserMessage={vi.fn()}
      />,
    );

    const card = screen.getByTestId('chat-routine-prompt-chip');
    expect(card).toBeInTheDocument();
    expect(card).not.toHaveClass('chat-user-row--bubble');
    expect(screen.getByText('Routine · Read-only')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Inspect actionable pending Needs You items, due reminders, ready mandates, and unreviewed agent completions.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/SILENCE BY DEFAULT/)).not.toBeInTheDocument();
    expect(screen.queryByTitle('Edit from here')).not.toBeInTheDocument();

    const toggle = screen.getByTestId('chat-routine-prompt-toggle');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByTestId('chat-routine-prompt-details')).toHaveTextContent(
      'SILENCE BY DEFAULT',
    );

    fireEvent.click(screen.getByTestId('chat-routine-prompt-copy'));
    expect(writeText).toHaveBeenCalledWith(routinePrompt);

    try {
      act(() => {
        setAppLocale('es');
      });
      expect(screen.getByText('Rutina · Solo lectura')).toBeInTheDocument();
    } finally {
      act(() => {
        resetAppLocaleForTests('en');
      });
    }
  });

  it('compresses safe-background routine and learning-review prompts while leaving normal human messages intact', () => {
    const safePrompt = [
      'Audit uncommitted changes for secrets or hygiene risks.',
      '',
      '[Safe Background Routine · preset=commit_safety · isolation=none · commitPolicy=none]',
      'Hard Safety Guardrails:',
      '- NEVER run `git push`.',
    ].join('\n');

    const { rerender } = render(
      <ChatItemRow item={mockItem({ id: 'u-safe-1', kind: 'user', text: safePrompt })} />,
    );
    expect(screen.getByTestId('chat-routine-prompt-chip')).toBeInTheDocument();
    expect(screen.getByText('Routine · Safe background')).toBeInTheDocument();
    expect(screen.getByText('Audit uncommitted changes for secrets or hygiene risks.')).toBeInTheDocument();

    const learningPrompt = [
      'You are running an asynchronous closed-loop background learning review (`learning-curator`).',
      'Agent ID: a1111111-1111-4111-8111-111111111111',
      'Source Thread ID: 50bcb9f4-e709-4c7a-96a3-665b522e3c00',
      'Trigger Reason: tool_iterations_threshold',
      'Tracks: skill_review=true, memory_review=true',
    ].join('\n');

    rerender(
      <ChatItemRow item={mockItem({ id: 'u-learn-1', kind: 'user', text: learningPrompt })} />,
    );
    expect(screen.getByTestId('chat-routine-prompt-chip')).toBeInTheDocument();
    expect(screen.getByText('Learning review')).toBeInTheDocument();
    expect(screen.queryByText(/Source Thread ID:/)).not.toBeInTheDocument();

    rerender(
      <ChatItemRow
        item={mockItem({
          id: 'u-human-1',
          kind: 'user',
          text: 'Why did Argos reply HEARTBEAT_OK in look-around mode?',
        })}
      />,
    );
    expect(screen.queryByTestId('chat-routine-prompt-chip')).not.toBeInTheDocument();
    expect(screen.getByText('Why did Argos reply HEARTBEAT_OK in look-around mode?')).toBeInTheDocument();
  });

  it('never renders false ShowInlineCard for unrelated commands/tools or failed kite_show calls, while rendering real succeeded kite_show views', () => {
    const unrelatedCmd = mockItem({
      id: 'cmd-grep-show',
      kind: 'command',
      title: 'rg kite_show src-tauri/src/',
      status: 'completed',
      text: 'src-tauri/src/dispatch/mcp.rs:174',
    });
    const unrelatedTool = mockItem({
      id: 'tool-read-show',
      kind: 'tool',
      toolName: 'read_file',
      title: 'Read kite_show_spec.md',
      status: 'completed',
      text: 'file contents',
    });
    const failedShow = mockItem({
      id: 'tool-show-failed',
      kind: 'tool',
      toolName: 'kite_show',
      title: 'kite_show',
      status: 'failed',
      detail: JSON.stringify({
        pane: 'broken-view',
        title: 'Broken view',
        blocks: [{ type: 'markdown', text: 'fail' }],
      }),
      text: 'Permission denied: plugin show is disabled',
    });
    const emptyShow = mockItem({
      id: 'tool-show-empty',
      kind: 'tool',
      toolName: 'kite_show',
      title: 'kite_show',
      status: 'completed',
      detail: null,
      text: '',
    });
    const realShow = mockItem({
      id: 'tool-show-real',
      kind: 'tool',
      toolName: 'mcp_kite-dispatch_kite_show',
      title: 'kite-dispatch · kite_show',
      status: 'completed',
      detail: JSON.stringify({
        pane: 'hero-preview',
        title: 'Hero preview',
        blocks: [
          { type: 'prototype', title: 'Landing V1', html: '<h1>Hi</h1>' },
          { type: 'image', src: 'https://example.com/a.png' },
        ],
      }),
      text: 'Created view hero-preview',
    });

    // Grouping: unrelatedCmd, read tool, and failed kite_show stay grouped in work (not Show); realShow ungroups as Show
    const rows = groupTranscriptRows([unrelatedCmd, unrelatedTool, failedShow, realShow]);
    expect(rows.some((r) => r.kind === 'work' && r.items.some((i) => i.id === 'cmd-grep-show'))).toBe(true);
    expect(rows.some((r) => r.kind === 'work' && r.items.some((i) => i.id === 'tool-read-show'))).toBe(true);
    expect(rows.some((r) => r.kind === 'work' && r.items.some((i) => i.id === 'tool-show-failed'))).toBe(true);
    expect(rows.some((r) => r.kind === 'item' && r.item.id === 'tool-show-real')).toBe(true);

    const { rerender } = render(<ChatItemRow item={unrelatedCmd} threadId="th-1" />);
    expect(screen.queryByTestId('show-inline-card')).not.toBeInTheDocument();

    rerender(<ChatItemRow item={unrelatedTool} threadId="th-1" />);
    expect(screen.queryByTestId('show-inline-card')).not.toBeInTheDocument();

    rerender(<ChatItemRow item={failedShow} threadId="th-1" />);
    expect(screen.queryByTestId('show-inline-card')).not.toBeInTheDocument();

    rerender(<ChatItemRow item={emptyShow} threadId="th-1" />);
    expect(screen.queryByTestId('show-inline-card')).not.toBeInTheDocument();

    rerender(<ChatItemRow item={realShow} threadId="th-1" />);
    expect(screen.getByTestId('show-inline-card')).toBeInTheDocument();
    expect(screen.getByText('Hero preview')).toBeInTheDocument();
    expect(screen.getByText('Prototype')).toBeInTheDocument();
  });

  it('forwards workspaceId to assistant markdown links, user folder mentions, and clickable folder attachment chips', async () => {
    const filePreviewNav = await import('../../../lib/filePreviewNav');
    const openSpy = vi.spyOn(filePreviewNav, 'openFileInRightDock').mockImplementation(() => {});

    const assistantItem = mockItem({
      id: 'a-ws-folder',
      kind: 'assistant',
      text: 'Inspect `src/components/views` right now.',
    });
    const { container, rerender } = render(
      <ChatItemRow item={assistantItem} workspaceId="ws-project-9" />,
    );
    const assistantCode = container.querySelector('.md-inline-code--folder')!;
    fireEvent.click(assistantCode, { button: 0 });
    expect(openSpy).toHaveBeenCalledWith({
      candidate: 'src/components/views',
      workspaceId: 'ws-project-9',
      isDirectory: true,
    });

    openSpy.mockClear();
    const userItem = mockItem({
      id: 'u-ws-folder',
      kind: 'user',
      text: 'Check [src/components/views/](src/components/views/) and `odd/tasks/`.',
      attachments: [
        {
          resourceId: 'att-dir-1',
          displayName: 'views',
          isDirectory: true,
          byteSize: null,
          path: 'src/components/views',
        },
      ],
    });
    rerender(<ChatItemRow item={userItem} workspaceId="ws-project-9" />);

    const mentionBtn = screen.getByRole('button', { name: 'src/components/views/' });
    expect(mentionBtn).toHaveAttribute('data-path-kind', 'folder');
    fireEvent.click(mentionBtn);
    expect(openSpy).toHaveBeenCalledWith({
      candidate: 'src/components/views/',
      workspaceId: 'ws-project-9',
      isDirectory: true,
    });

    openSpy.mockClear();
    const attBtn = screen.getByRole('button', { name: 'views' });
    expect(attBtn).toHaveAttribute('data-path-kind', 'folder');
    fireEvent.click(attBtn);
    expect(openSpy).toHaveBeenCalledWith({
      candidate: 'src/components/views',
      workspaceId: 'ws-project-9',
      isDirectory: true,
    });

    openSpy.mockRestore();
  });
});
