import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { resetAppLocaleForTests } from '../../../lib/i18n/core';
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
  { id: 'q-1', text: 'Refactor queued tray into recessed top strip', attachments: [sampleAttachment] },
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

  it('renders as a ComposerSurface.TopStrip ordered list with compact rows, tabular indices, and ghost icon actions', () => {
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
    expect(region).toHaveAttribute('data-slot', 'composer-top-strip');
    expect(region.className).toContain('kite-composer-top-strip');
    expect(region.className).toContain('queued-runs');

    // Sentence-case title and quiet toggle for overflow
    expect(within(region).getByText('Queued (4)')).toBeInTheDocument();
    const toggleBtn = within(region).getByRole('button', { name: 'Show 1 more' });
    expect(toggleBtn.className).toContain('kite-composer-top-strip__btn');
    fireEvent.click(toggleBtn);
    expect(onToggle).toHaveBeenCalledTimes(1);

    // Ordered list with 3 visible rows and plain numeric indices (no boxed #1 badge)
    const list = within(region).getByRole('list');
    expect(list.tagName).toBe('OL');
    const items = within(list).getAllByRole('listitem');
    expect(items).toHaveLength(3);
    expect(within(items[0]).getByText('1')).toBeInTheDocument();
    expect(within(items[0]).queryByText('#1')).not.toBeInTheDocument();

    // Message text keeps full tooltip title and renders compact attachment chip
    const firstText = within(items[0]).getByText('Refactor queued tray into recessed top strip');
    expect(firstText).toHaveAttribute('title', 'Refactor queued tray into recessed top strip');
    expect(within(items[0]).getByText('architecture.png')).toBeInTheDocument();

    // Ghost icon buttons preserve accessible names without legacy bordered primary pill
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

  it('enforces solid hairline TopStrip CSS contract with zero dashed borders, zero uppercase headers, and hover-revealed ghost actions', () => {
    const dedicatedCssPath = path.resolve('src/components/views/chat/styles/queued-runs.css');
    const chatCoreCssPath = path.resolve('src/components/views/chat/styles/chat-core.css');

    expect(fs.existsSync(dedicatedCssPath)).toBe(true);
    const queuedCss = fs.readFileSync(dedicatedCssPath, 'utf8');
    const chatCoreCss = fs.readFileSync(chatCoreCssPath, 'utf8');

    expect(queuedCss).not.toMatch(/\bdashed\b/i);
    expect(queuedCss).not.toMatch(/text-transform\s*:\s*uppercase/i);
    expect(queuedCss).not.toMatch(/transition\s*:\s*all\b/i);
    expect(queuedCss).toMatch(/\.queued-runs__actions[\s\S]*?opacity\s*:\s*0/);
    expect(queuedCss).toMatch(/:hover\s+\.queued-runs__actions|:focus-within\s+\.queued-runs__actions/);
    expect(queuedCss).toMatch(/@media\s*\(hover:\s*none\)/);
    expect(queuedCss).toMatch(/var\(--vl-control-sm/);
    expect(queuedCss).toMatch(/var\(--control-radius/);

    // Legacy dashed rules must be removed from chat-core.css
    expect(chatCoreCss).not.toMatch(/\.queued-runs\b/);
  });
});
