import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  resetExtensionSharedBusForTests,
  setShared,
} from '../../../lib/extensions/extensionSharedBus';
import { MOD_INSERT_PROMPT_EVENT } from '../../../lib/mods/modIntentDispatcher';
import type { ModRendererProps } from '../../../lib/mods/modRendererRegistry';
import type { KiteModManifest, ModRuntimeDataContext } from '../../../lib/mods/modTypes';
import {
  INTERACTIVE_DOCS_AGENT_NOTES_BUS_KEY,
  INTERACTIVE_DOCS_DOC_REVISION_BUS_KEY,
  INTERACTIVE_DOCS_GUIDED_TOUR_BUS_KEY,
} from './guidedTourStore';
import { InteractiveDocsMod } from './InteractiveDocsMod';

const MOCK_MANIFEST: KiteModManifest = {
  schemaVersion: 3,
  id: 'interactive-docs',
  name: 'Interactive Docs & Guided Tour',
  version: '1.1.0',
  description: 'Interactive Markdown docs and guided code tour.',
  author: 'Kite Code',
  minKiteVersion: '0.1.0',
  category: 'navigation',
  runtimeKind: 'declarative',
  tags: ['docs', 'tour'],
  iconName: 'notebook-pen',
  allowedRegions: ['right-dock'],
  defaultRegion: 'right-dock',
  allowedSlots: ['right-dock', 'bottom-drawer', 'sidebar.mod-dock'],
  dataSources: ['tasks', 'diffs', 'workspace'],
  dataSlices: ['oddSpecs', 'git', 'session'],
  widgets: [{ id: 'w1', kind: 'callout', label: 'Docs' }],
};

const MOCK_DATA: ModRuntimeDataContext = {
  workspaceName: 'kite',
  workspaceChangedCount: 2,
  agentsTotalCount: 1,
  agentsRunningCount: 1,
  agentsNeedsYouCount: 0,
  threadsTotalCount: 1,
  threadsActiveTitle: 'Docs Polish',
  quotasSummaryPct: 80,
  quotasStatusTone: 'ok',
  quotasActiveLabel: '80%',
  tasksPendingCount: 2,
  tasksInProgressCount: 1,
  tasksCompletedCount: 3,
  sessionElapsedLabel: '12m',
  skillsTotalCount: 4,
};

function makeProps(overrides?: Partial<ModRendererProps>): ModRendererProps {
  return {
    manifest: MOCK_MANIFEST,
    region: 'right-dock',
    slot: 'right-dock',
    data: MOCK_DATA,
    onAction: vi.fn(),
    onOpenFile: vi.fn(),
    workspaceId: null,
    threadId: 'thread-42',
    ...overrides,
  };
}

describe('InteractiveDocsMod', () => {
  beforeEach(() => {
    resetExtensionSharedBusForTests();
  });

  afterEach(() => {
    cleanup();
    resetExtensionSharedBusForTests();
  });

  it('renders root dock testid, Mermaid flow nodes, and supports double-click inline editing', async () => {
    render(<InteractiveDocsMod {...makeProps()} />);

    expect(screen.getByTestId('interactive-docs-dock')).toBeTruthy();

    const paragraphBlock = await screen.findByTestId('doc-block-1');
    expect(paragraphBlock.textContent).toContain('Double-click any Markdown block');

    const diagramNodes = screen.getByLabelText('Diagram nodes');
    expect(diagramNodes.textContent).toContain('ODD Spec');
    expect(diagramNodes.textContent).toContain('Guided Code Tour');

    fireEvent.doubleClick(paragraphBlock);
    const textarea = screen.getByLabelText('Inline markdown editor for block 2');
    fireEvent.change(textarea, {
      target: { value: 'Edited inline with optimistic conflict protection.' },
    });
    fireEvent.click(screen.getByRole('button', { name: /save block/i }));

    await waitFor(() => {
      expect(screen.getByTestId('doc-block-1').textContent).toContain(
        'Edited inline with optimistic conflict protection.'
      );
    });
  });

  it('toggles raw Mermaid source from the diagram card footer', async () => {
    render(<InteractiveDocsMod {...makeProps()} />);

    await screen.findByTestId('interactive-docs-blocks');
    const sourceToggle = screen.getByRole('button', { name: /^source$/i });
    fireEvent.click(sourceToggle);

    expect(screen.getByRole('button', { name: /hide source/i })).toBeTruthy();
    expect(screen.getByTestId('doc-block-3').textContent).toContain('flowchart LR');
  });

  it('blocks silent overwrite when an agent modifies the file during inline edit and offers resolution actions', async () => {
    render(<InteractiveDocsMod {...makeProps()} />);

    const paragraphBlock = await screen.findByTestId('doc-block-1');
    fireEvent.doubleClick(paragraphBlock);

    const textarea = screen.getByLabelText('Inline markdown editor for block 2');
    fireEvent.change(textarea, { target: { value: 'My local paragraph draft.' } });

    act(() => {
      setShared(INTERACTIVE_DOCS_DOC_REVISION_BUS_KEY, {
        filePath: 'README.md',
        content: '# Interactive Docs & Guided Code Tour\n\nAgent updated this paragraph first.',
        revision: 'agent-rev-9',
        author: 'Builder Agent',
      });
    });

    fireEvent.click(screen.getByRole('button', { name: /save block/i }));

    const banner = await screen.findByTestId('agent-conflict-banner');
    expect(banner.textContent).toContain('Agent modified this file');
    expect(screen.getByRole('button', { name: 'Keep mine' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reload agent version' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /copy diff/i })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Reload agent version' }));
    await waitFor(() => {
      expect(screen.queryByTestId('agent-conflict-banner')).toBeNull();
      expect(screen.getByTestId('doc-block-1').textContent).toContain(
        'Agent updated this paragraph first.'
      );
    });
  });

  it('renders inline agent highlight notes from extensionSharedBus and dispatches refine prompt', async () => {
    setShared(INTERACTIVE_DOCS_AGENT_NOTES_BUS_KEY, [
      {
        id: 'note-mermaid',
        blockIndex: 3,
        tone: 'warn',
        note: 'Verify Mermaid fallback renders node chips cleanly.',
        author: 'Sentinel',
      },
    ]);

    const promptSpy = vi.fn();
    window.addEventListener(MOD_INSERT_PROMPT_EVENT, promptSpy);
    try {
      render(<InteractiveDocsMod {...makeProps()} />);

      const noteEl = await screen.findByTestId('agent-note-note-mermaid');
      expect(noteEl.textContent).toContain('Sentinel');
      expect(noteEl.textContent).toContain('Verify Mermaid fallback');

      const refineButtons = screen.getAllByRole('button', { name: /ask agent to refine section/i });
      fireEvent.click(refineButtons[0]);
      expect(promptSpy).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener(MOD_INSERT_PROMPT_EVENT, promptSpy);
    }
  });

  it('navigates Guided Tour stops with rail, Prev/Next, and keyboard arrows, opens editor, and asks agent', async () => {
    setShared(INTERACTIVE_DOCS_GUIDED_TOUR_BUS_KEY, [
      {
        id: 'stop-1',
        stepNumber: 1,
        title: 'Store & Markdown Parser',
        filePath: 'src/components/mods/widgets/guidedTourStore.ts',
        startLine: 42,
        endLine: 110,
        rationale: 'Structured block parser enables lossless double-click editing.',
        diffSnippet: '@@ -1,2 +1,4 @@\n+export function parseMarkdownBlocks()',
        keyTakeaway: 'Every block carries exact line spans and raw text.',
      },
      {
        id: 'stop-2',
        stepNumber: 2,
        title: 'Overlay Dialog Wiring',
        filePath: 'src/components/mods/widgets/InteractiveDocsMod.tsx',
        startLine: 12,
        endLine: 60,
        rationale: 'Integrates InstrumentPrimitives for dock and dialog parity.',
        keyTakeaway: 'Single component adapts to dialog, dock, drawer, and sidebar.',
      },
    ]);

    const onOpenFile = vi.fn();
    const promptSpy = vi.fn();
    window.addEventListener(MOD_INSERT_PROMPT_EVENT, promptSpy);
    try {
      render(<InteractiveDocsMod {...makeProps({ onOpenFile })} />);
      await screen.findByTestId('interactive-docs-blocks');

      fireEvent.click(screen.getByRole('tab', { name: /guided tour/i }));
      expect(screen.getByTestId('tour-progress-label').textContent).toContain('Stop 1 / 2');
      expect(screen.getByTestId('guided-tour-active-stop').textContent).toContain(
        'Store & Markdown Parser'
      );

      fireEvent.click(screen.getByRole('button', { name: /next/i }));
      expect(screen.getByTestId('tour-progress-label').textContent).toContain('Stop 2 / 2');
      expect(
        screen.getByRole('button', { name: /2\. overlay dialog wiring/i }).getAttribute('aria-current')
      ).toBe('step');

      fireEvent.keyDown(window, { key: 'ArrowLeft' });
      expect(screen.getByTestId('tour-progress-label').textContent).toContain('Stop 1 / 2');

      fireEvent.click(screen.getByRole('button', { name: /open in editor/i }));
      expect(onOpenFile).toHaveBeenCalledWith('src/components/mods/widgets/guidedTourStore.ts', 42);

      fireEvent.click(screen.getByRole('button', { name: /ask agent about this stop/i }));
      expect(promptSpy).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener(MOD_INSERT_PROMPT_EVENT, promptSpy);
    }
  });

  it('renders refined compact sidebar widget with root dock testid', () => {
    render(<InteractiveDocsMod {...makeProps({ region: 'sidebar', slot: 'sidebar.mod-dock' })} />);
    expect(screen.getByTestId('interactive-docs-dock')).toBeTruthy();
    expect(screen.getByRole('button', { name: /open interactive docs/i })).toBeTruthy();
  });
});
