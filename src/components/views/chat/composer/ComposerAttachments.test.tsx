import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { resetAppLocaleForTests } from '../../../../lib/i18n/core';
import { ComposerAttachments } from './ComposerAttachments';
import type { ChatAttachment } from '../types';

const fsSpecifier = ['node', 'fs'].join(':');
const pathSpecifier = ['node', 'path'].join(':');
const fs = (await import(/* @vite-ignore */ fsSpecifier)) as {
  existsSync: (filePath: string) => boolean;
  readFileSync: (filePath: string, encoding: 'utf8') => string;
};
const path = (await import(/* @vite-ignore */ pathSpecifier)) as {
  resolve: (...segments: string[]) => string;
};

const imageAtt: ChatAttachment = {
  resourceId: 'att-img-1',
  displayName: 'capture.png',
  isDirectory: false,
  byteSize: 26351,
  mimeType: 'image/png',
  path: 'C:/tmp/capture.png',
  previewDataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
};

const fileAtt: ChatAttachment = {
  resourceId: 'att-code-1',
  displayName: 'QueuedRunsControl.tsx',
  isDirectory: false,
  byteSize: 4120,
  mimeType: 'text/typescript',
  path: 'src/components/views/chat/QueuedRunsControl.tsx',
};

describe('ComposerAttachments', () => {
  beforeEach(() => {
    resetAppLocaleForTests();
  });

  it('renders image attachments as square preview tiles with a circular pure-CSS remove badge and files as clean chips', () => {
    const onRemoveAttachment = vi.fn();
    const { container } = render(
      <ComposerAttachments
        attachments={[imageAtt, fileAtt]}
        workspaceId="ws-1"
        onRemoveAttachment={onRemoveAttachment}
      />,
    );

    // Image attachment renders as a dedicated square tile with full-bleed thumbnail and circular corner remove button
    const imageTile = container.querySelector('.kite-composer-attachment-tile');
    expect(imageTile).not.toBeNull();
    const thumb = imageTile!.querySelector('.kite-composer-attachment-thumb') as HTMLImageElement | null;
    expect(thumb).not.toBeNull();
    expect(thumb!.className).toContain('kite-composer-attachment-thumb--tile');

    const removeButtons = screen.getAllByRole('button', { name: 'Remove attachment' });
    expect(removeButtons).toHaveLength(2);

    const tileRemoveBtn = removeButtons[0];
    expect(tileRemoveBtn.className).toContain('kite-composer-attachment-remove');
    expect(tileRemoveBtn.className).toContain('kite-composer-attachment-remove--tile');
    expect(tileRemoveBtn.className).not.toContain('size-4');
    expect(tileRemoveBtn.className).not.toContain('bg-transparent');

    // Non-image file attachment renders as compact chip with pure-CSS ghost remove button
    const fileChip = container.querySelector('.kite-composer-attachment-chip');
    expect(fileChip).not.toBeNull();
    expect(fileChip!.textContent).toContain('QueuedRunsControl.tsx');
    const chipRemoveBtn = removeButtons[1];
    expect(chipRemoveBtn.className).toContain('kite-composer-attachment-remove');
    expect(chipRemoveBtn.className).not.toContain('size-4');
    expect(chipRemoveBtn.className).not.toContain('bg-transparent');

    fireEvent.click(tileRemoveBtn);
    expect(onRemoveAttachment).toHaveBeenCalledWith('att-img-1');
    fireEvent.click(chipRemoveBtn);
    expect(onRemoveAttachment).toHaveBeenCalledWith('att-code-1');
  });

  it('uses dedicated pure-CSS stylesheet with circular pill remove styling and zero uncompiled Tailwind utilities', () => {
    const cssPath = path.resolve('src/components/views/chat/styles/composer-attachments.css');
    const composerCssPath = path.resolve('src/components/views/chat/composer/composer.css');
    expect(fs.existsSync(cssPath)).toBe(true);
    const css = fs.readFileSync(cssPath, 'utf8');
    const composerCss = fs.readFileSync(composerCssPath, 'utf8');

    expect(css).toMatch(/\.kite-composer-attachment-tile\b/);
    expect(css).toMatch(/\.kite-composer-attachment-remove\b[\s\S]*?appearance\s*:\s*none/);
    expect(css).toMatch(/\.kite-composer-attachment-remove\b[\s\S]*?var\(--pill-radius/);
    expect(css).toMatch(/\.kite-composer-attachment-remove--tile\b[\s\S]*?position\s*:\s*absolute/);
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(composerCss).not.toMatch(/\.kite-composer-attachment-chip\b/);
  });
});
