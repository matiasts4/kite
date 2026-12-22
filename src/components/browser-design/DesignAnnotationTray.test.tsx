import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  applyGrabToAnnotationState,
  createDesignAnnotationState,
  normalizeElementGrab,
} from '../../lib/browserWorkbench/designGrabModel';
import { DesignAnnotationTray } from './DesignAnnotationTray';

const THUMB_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB';

function buildEntries() {
  const g1 = normalizeElementGrab({
    id: 'grab-1',
    url: 'http://localhost:5173',
    tag: 'button',
    selector: 'button.save-btn',
    rect: { x: 10, y: 20, width: 120, height: 32 },
    styles: {
      display: 'inline-flex',
      fontSize: '13px',
      color: 'rgb(20, 20, 20)',
      padding: '0px 12px',
      borderRadius: '8px',
      gap: '6px',
    },
    ariaName: 'Save changes',
    ariaRole: 'button',
    reactSource: { sourceFile: 'src/components/SaveBar.tsx', line: 57 },
    thumbnailDataUrl: THUMB_PNG,
    grabbedAtMs: 100,
  });

  const g2 = normalizeElementGrab({
    id: 'grab-2',
    url: 'http://localhost:5173',
    tag: 'h1',
    selector: 'main > h1.title',
    rect: { x: 10, y: 60, width: 320, height: 40 },
    styles: { fontWeight: '700' },
    grabbedAtMs: 200,
  });

  let state = createDesignAnnotationState();
  state = applyGrabToAnnotationState(state, g1, { intent: 'fix', note: 'Tighten padding' });
  state = applyGrabToAnnotationState(state, g2, { shiftKey: true, intent: 'a11y' });
  return state.entries;
}

describe('DesignAnnotationTray', () => {
  it('renders empty state with disabled Clear and Send buttons', () => {
    render(
      <DesignAnnotationTray
        entries={[]}
        selectedIds={[]}
        mode="idle"
        onSelect={vi.fn()}
        onRemove={vi.fn()}
        onClear={vi.fn()}
        onSendToChat={vi.fn()}
      />
    );

    expect(screen.getByRole('status')).toHaveTextContent(/Press G to grab/i);
    expect(screen.getByRole('button', { name: 'Clear' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Send annotations to chat' })).toBeDisabled();
  });

  it('shows CSS pills, React source pill, screenshot thumbnail, multi-select badges, and note', () => {
    const entries = buildEntries();
    render(
      <DesignAnnotationTray
        entries={entries}
        selectedIds={['grab-1', 'grab-2']}
        mode="grab"
        onSelect={vi.fn()}
        onRemove={vi.fn()}
        onClear={vi.fn()}
        onSendToChat={vi.fn()}
        maxCssPills={3}
      />
    );

    expect(screen.getByText('Grab [G]')).toBeInTheDocument();
    expect(screen.getByText('2 selected')).toBeInTheDocument();
    expect(screen.getByText('Sel #1')).toBeInTheDocument();
    expect(screen.getByText('Sel #2')).toBeInTheDocument();
    expect(screen.getByText('SaveBar.tsx:57')).toBeInTheDocument();
    expect(screen.getByText('display: inline-flex')).toBeInTheDocument();
    expect(screen.getByText('+3 CSS')).toBeInTheDocument();
    expect(screen.getByText('Tighten padding')).toBeInTheDocument();
    expect(screen.getByAltText('Cropped capture of button.save-btn')).toHaveAttribute('src', THUMB_PNG);
    expect(screen.getByRole('button', { name: 'Send 2 selected to chat' })).toBeEnabled();
  });

  it('wires Shift+Click selection, per-item remove, clear all, and send CTA callbacks', () => {
    const entries = buildEntries();
    const onSelect = vi.fn();
    const onRemove = vi.fn();
    const onClear = vi.fn();
    const onSendToChat = vi.fn();

    render(
      <DesignAnnotationTray
        entries={entries}
        selectedIds={['grab-1', 'grab-2']}
        onSelect={onSelect}
        onRemove={onRemove}
        onClear={onClear}
        onSendToChat={onSendToChat}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Select annotation 1 button.save-btn' }), {
      shiftKey: true,
    });
    expect(onSelect).toHaveBeenCalledWith('grab-1', true);

    fireEvent.click(screen.getByRole('button', { name: 'Remove annotation 2' }));
    expect(onRemove).toHaveBeenCalledWith('grab-2');

    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(onClear).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Send 2 selected to chat' }));
    expect(onSendToChat).toHaveBeenCalledWith(true);
  });

  it('calls onSendToChat(false) when zero or one item is selected', () => {
    const entries = buildEntries();
    const onSendToChat = vi.fn();

    render(
      <DesignAnnotationTray
        entries={entries}
        selectedIds={['grab-1']}
        onSelect={vi.fn()}
        onRemove={vi.fn()}
        onClear={vi.fn()}
        onSendToChat={onSendToChat}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Send annotations to chat' }));
    expect(onSendToChat).toHaveBeenCalledWith(false);
  });
});
