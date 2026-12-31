import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n/core';
import { QueuedRunsControl, type QueuedRunRow } from './QueuedRunsControl';
import type { ChatAttachment } from './types';

const fsSpecifier = ['node', 'fs'].join(':');
const pathSpecifier = ['node', 'path'].join(':');
const fs = (await import(/* @vite-ignore */ fsSpecifier)) as {
  existsSync: (filePath: string) => boolean;
  readFileSync: (filePath: string, encoding: 'utf8') => string;
};
const path = (await import(/* @vite-ignore */ pathSpecifier)) as {
  resolve: (...segments: string[]) => string;
};

const sampleAttachment: ChatAttachment = {
  resourceId: 'res-img-1',
  displayName: 'architecture.png',
  isDirectory: false,
  mimeType: 'image/png',
  byteSize: 4096,
  previewDataUrl: 'data:image/png;base64,iVBORw0KGgo=',
};

const fourRows: QueuedRunRow[] = [
  { id: 'q-1', text: 'Refactor queued card to minimalist layout', attachments: [sampleAttachment] },
  { id: 'q-2', text: 'Verify light mode border contrast' },
  { id: 'q-3', text: 'Run Tier 3 desktop E2E capture' },
  { id: 'q-4', text: 'Fourth hidden queued follow-up' },
];

describe('QueuedRunsControl', () => {
  beforeEach(() => {
    resetAppLocaleForTests();
  });

  it('returns null when there are no queued rows', () => {
    const { container } = render(
      <QueuedRunsControl
        rows={[]}
        expanded={false}
        onToggle={vi.fn()}
        onSendNow={vi.fn()}
        onEdit={vi.fn()}
        onRemove={vi.fn()}
      />,
    );
    expect(container.firstChild).toBeNull();
  });

  it('renders a minimalist card with header count pill, subtitle, collapse chevron, unnumbered rows, and delicate actions', () => {
    const onToggle = vi.fn();
    const onSendNow = vi.fn();
    const onEdit = vi.fn();
    const onRemove = vi.fn();

    render(
      <QueuedRunsControl
        rows={fourRows}
        expanded={false}
        onToggle={onToggle}
        onSendNow={onSendNow}
        onEdit={onEdit}
        onRemove={onRemove}
      />,
    );

    const region = screen.getByRole('region', { name: 'Queued messages' });
    expect(region).toHaveAttribute('data-slot', 'queued-runs-card');
    expect(region.className).toContain('queued-runs');

    // Header carries title, single numeric pill count, muted subtitle, and collapse chevron
    expect(within(region).getByText('Queued Messages')).toBeInTheDocument();
    const countBadge = region.querySelector('.queued-runs__count');
    expect(countBadge).not.toBeNull();
    expect(countBadge?.textContent?.trim()).toBe('4');
    expect(within(region).getByText('Sends after agent finishes working')).toBeInTheDocument();

    // Collapse chevron folds and unfolds the list cleanly
    const collapseBtn = within(region).getByRole('button', { name: 'Collapse' });
    expect(collapseBtn).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(collapseBtn);
    expect(within(region).queryByRole('list')).not.toBeInTheDocument();
    const expandBtn = within(region).getByRole('button', { name: 'Expand' });
    expect(expandBtn).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(expandBtn);
    expect(within(region).getByRole('list')).toBeInTheDocument();

    // Show more toggle remains accessible when > 3 rows exist
    const toggleBtn = within(region).getByRole('button', { name: 'Show 1 more' });
    fireEvent.click(toggleBtn);
    expect(onToggle).toHaveBeenCalledTimes(1);

    // Unnumbered list (<ul>) with zero per-row index labels (no "1" or "#1" inside rows)
    const list = within(region).getByRole('list');
    expect(list.tagName).toBe('UL');
    const items = within(list).getAllByRole('listitem');
    expect(items).toHaveLength(3);
    expect(items[0].querySelector('.queued-runs__index')).toBeNull();
    expect(within(items[0]).queryByText('1')).not.toBeInTheDocument();
    expect(within(items[0]).queryByText('#1')).not.toBeInTheDocument();

    // Message text keeps full tooltip title and renders compact attachment chip
    const firstText = within(items[0]).getByText('Refactor queued card to minimalist layout');
    expect(firstText).toHaveAttribute('title', 'Refactor queued card to minimalist layout');
    expect(within(items[0]).getByText('architecture.png')).toBeInTheDocument();

    // Delicate borderless ghost icon buttons (Send now ->, Edit, Remove trash)
    const sendNowBtn = within(items[0]).getByRole('button', { name: 'Send now' });
    const editBtn = within(items[0]).getByRole('button', { name: 'Edit' });
    const removeBtn = within(items[0]).getByRole('button', { name: 'Remove' });

    expect(sendNowBtn.className).toContain('queued-runs__action');
    expect(sendNowBtn.className).not.toContain('queued-runs__btn--primary');
    expect(sendNowBtn.querySelector('svg')).not.toBeNull();
    expect(sendNowBtn.textContent?.trim()).toBe('');

    fireEvent.click(sendNowBtn);
    expect(onSendNow).toHaveBeenCalledWith('q-1');
    fireEvent.click(editBtn);
    expect(onEdit).toHaveBeenCalledWith('q-1');
    fireEvent.click(removeBtn);
    expect(onRemove).toHaveBeenCalledWith('q-1');
  });

  it('highlights the editing row with data-editing and exposes a visible Cancel action', () => {
    const onCancelEdit = vi.fn();
    render(
      <QueuedRunsControl
        rows={fourRows.slice(0, 2)}
        expanded={false}
        editingId="q-2"
        onToggle={vi.fn()}
        onSendNow={vi.fn()}
        onEdit={vi.fn()}
        onCancelEdit={onCancelEdit}
        onRemove={vi.fn()}
      />,
    );

    const items = screen.getAllByRole('listitem');
    expect(items[0]).not.toHaveAttribute('data-editing', 'true');
    expect(items[1]).toHaveAttribute('data-editing', 'true');
    expect(within(items[1]).getByText('Editing')).toBeInTheDocument();

    const cancelBtn = within(items[1]).getByRole('button', { name: 'Cancel' });
    fireEvent.click(cancelBtn);
    expect(onCancelEdit).toHaveBeenCalledTimes(1);
  });

  it('enforces minimalist full-width card CSS contract with zero dashed borders, zero uppercase headers, and zero row dividers', () => {
    const dedicatedCssPath = path.resolve('src/components/views/chat/styles/queued-runs.css');
    const chatCoreCssPath = path.resolve('src/components/views/chat/styles/chat-core.css');

    expect(fs.existsSync(dedicatedCssPath)).toBe(true);
    const queuedCss = fs.readFileSync(dedicatedCssPath, 'utf8');
    const chatCoreCss = fs.readFileSync(chatCoreCssPath, 'utf8');

    expect(queuedCss).not.toMatch(/\bdashed\b/i);
    expect(queuedCss).not.toMatch(/text-transform\s*:\s*uppercase/i);
    expect(queuedCss).not.toMatch(/transition\s*:\s*all\b/i);
    expect(queuedCss).not.toMatch(/\.queued-runs__row\s*\+\s*\.queued-runs__row/);
    expect(queuedCss).not.toMatch(/\.queued-runs__actions[\s\S]*?opacity\s*:\s*0\s*;/);
    expect(queuedCss).toMatch(/\.queued-runs__count\b/);
    expect(queuedCss).toMatch(/var\(--card-radius/);
    expect(queuedCss).toMatch(/var\(--control-radius/);
    // Fuses flush onto .kite-composer-main with zero vertical gap and flattened meeting seam
    expect(queuedCss).toMatch(/\.kite-composer-shell\[data-top-fused=['"]true['"]\]/);
    expect(queuedCss).toMatch(/margin-bottom:\s*0\s*;/);
    expect(queuedCss).toMatch(/border-bottom:\s*(?:none|0)\s*;/);
    expect(queuedCss).toMatch(/border-top-left-radius:\s*0\s*;/);
    expect(queuedCss).toMatch(/border-top-right-radius:\s*0\s*;/);

    // Legacy dashed rules must be removed from chat-core.css
    expect(chatCoreCss).not.toMatch(/\.queued-runs\b/);
  });

  it('switches subtitle and hides destructive Send now action while compaction is active (EN & ES)', () => {
    const onSendNow = vi.fn();
    const onEdit = vi.fn();
    const onRemove = vi.fn();

    const { rerender } = render(
      <QueuedRunsControl
        rows={fourRows.slice(0, 1)}
        expanded={false}
        isCompacting={true}
        onToggle={vi.fn()}
        onSendNow={onSendNow}
        onEdit={onEdit}
        onRemove={onRemove}
      />,
    );

    const region = screen.getByRole('region', { name: 'Queued messages' });
    expect(region).toHaveAttribute('data-compacting', 'true');
    expect(within(region).getByText('Waiting for compaction to finish…')).toBeInTheDocument();
    expect(within(region).queryByRole('button', { name: 'Send now' })).toBeNull();
    expect(within(region).getByRole('button', { name: 'Edit' })).toBeInTheDocument();
    expect(within(region).getByRole('button', { name: 'Remove' })).toBeInTheDocument();

    setAppLocale('es');
    rerender(
      <QueuedRunsControl
        rows={fourRows.slice(0, 1)}
        expanded={false}
        isCompacting={true}
        onToggle={vi.fn()}
        onSendNow={onSendNow}
        onEdit={onEdit}
        onRemove={onRemove}
      />,
    );
    expect(screen.getByText('Esperando a que termine la compactación…')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Enviar ahora' })).toBeNull();
    expect(onSendNow).not.toHaveBeenCalled();
  });
});
