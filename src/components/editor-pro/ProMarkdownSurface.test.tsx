import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ProMarkdownSurface } from './ProMarkdownSurface';

describe('ProMarkdownSurface', () => {
  it('renders GFM tables, task lists, GitHub alerts, and fenced code blocks', async () => {
    const markdown = [
      '# Title',
      '',
      '> [!WARNING] Watch out for stale caches.',
      '',
      '| Name | Status |',
      '| --- | --- |',
      '| Alpha | Ready |',
      '',
      '- [x] Wired parser',
      '- [ ] Pending review',
      '',
      '```ts',
      'export const answer = 42;',
      '```',
    ].join('\n');

    render(<ProMarkdownSurface value={markdown} sourcePath="docs/spec.md" />);

    expect(screen.getByRole('heading', { name: 'Title' })).toBeInTheDocument();
    const alert = screen.getByRole('note', { name: 'Warning' });
    expect(alert).toHaveAttribute('data-alert-type', 'WARNING');
    expect(alert).toHaveTextContent('Watch out for stale caches.');

    expect(screen.getByRole('table')).toBeInTheDocument();
    expect(screen.getByText('Alpha')).toBeInTheDocument();

    const checkboxes = screen.getAllByRole('checkbox');
    expect(checkboxes).toHaveLength(2);
    expect(checkboxes[0]).toBeChecked();
    expect(checkboxes[1]).not.toBeChecked();

    await waitFor(() => {
      expect(screen.getByText('export const answer = 42;')).toBeInTheDocument();
    });
    expect(screen.getByText('ts')).toBeInTheDocument();
  });

  it('resolves local relative images via callback while keeping external URLs untouched', () => {
    const resolveImageSrc = vi.fn((raw: string, sourcePath?: string) => {
      return `asset://resolved/${sourcePath ?? ''}/${raw}`;
    });

    const markdown = [
      '![Local shot](./diagram.png)',
      '![Remote shot](https://example.com/pic.png)',
    ].join('\n');

    render(
      <ProMarkdownSurface
        value={markdown}
        sourcePath="docs/guide.md"
        resolveImageSrc={resolveImageSrc}
      />
    );

    const localImg = screen.getByAltText('Local shot') as HTMLImageElement;
    expect(localImg.getAttribute('src')).toBe('asset://resolved/docs/guide.md/./diagram.png');
    expect(resolveImageSrc).toHaveBeenCalledTimes(1);

    const remoteImg = screen.getByAltText('Remote shot') as HTMLImageElement;
    expect(remoteImg.getAttribute('src')).toBe('https://example.com/pic.png');
  });

  it('toggles between Edit, Split, and Preview modes and edits content', () => {
    const onChange = vi.fn();
    render(<ProMarkdownSurface defaultValue="Hello" defaultMode="preview" onChange={onChange} />);

    expect(screen.queryByLabelText('Markdown source editor')).not.toBeInTheDocument();
    expect(screen.getByTestId('pro-md-preview')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Split' }));
    const editor = screen.getByLabelText('Markdown source editor');
    expect(editor).toBeInTheDocument();
    expect(screen.getByTestId('pro-md-preview')).toBeInTheDocument();

    fireEvent.change(editor, { target: { value: 'Updated text' } });
    expect(onChange).toHaveBeenCalledWith('Updated text');
    expect(screen.getByTestId('pro-md-preview')).toHaveTextContent('Updated text');

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect(screen.getByLabelText('Markdown source editor')).toBeInTheDocument();
    expect(screen.queryByTestId('pro-md-preview')).not.toBeInTheDocument();
  });

  it('shows a floating Add to chat action on text selection and invokes onAddToChat', () => {
    const onAddToChat = vi.fn();
    render(
      <ProMarkdownSurface
        value="Selectable paragraph inside preview."
        sourcePath="notes.md"
        onAddToChat={onAddToChat}
      />
    );

    const preview = screen.getByTestId('pro-md-preview');
    const textNode = preview.querySelector('p')?.firstChild;
    expect(textNode).toBeTruthy();

    const getSelectionSpy = vi.spyOn(window, 'getSelection').mockReturnValue({
      isCollapsed: false,
      anchorNode: textNode,
      rangeCount: 1,
      toString: () => 'Selectable paragraph',
      getRangeAt: () => ({
        getBoundingClientRect: () => ({ top: 100, left: 40, width: 120, height: 18 }),
      }),
    } as unknown as Selection);

    fireEvent.mouseUp(preview);
    const btn = screen.getByRole('button', { name: 'Add to chat' });
    expect(btn).toBeInTheDocument();

    fireEvent.click(btn);
    expect(onAddToChat).toHaveBeenCalledWith({
      text: 'Selectable paragraph',
      sourcePath: 'notes.md',
      mode: 'preview',
    });
    expect(screen.queryByRole('button', { name: 'Add to chat' })).not.toBeInTheDocument();

    getSelectionSpy.mockRestore();
  });

  it('copies sourcePath on click with Copied badge and reveals on context menu', () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    const onReveal = vi.fn();

    render(
      <ProMarkdownSurface
        value="# Notes"
        sourcePath="docs/notes.md"
        onRevealInExplorer={onReveal}
      />,
    );

    const pathBtn = screen.getByRole('button', { name: 'Copy path docs/notes.md' });
    fireEvent.click(pathBtn);
    expect(writeText).toHaveBeenCalledWith('docs/notes.md');
    const copiedBtn = screen.getByRole('button', { name: 'Copied docs/notes.md' });
    expect(copiedBtn).toHaveTextContent('Copied');

    fireEvent.contextMenu(copiedBtn);
    fireEvent.click(
      screen.getByRole('menuitem', { name: /Reveal in File Explorer|Reveal in Finder|Open in File Manager/i }),
    );
    expect(onReveal).toHaveBeenCalledWith('docs/notes.md');
  });
});
