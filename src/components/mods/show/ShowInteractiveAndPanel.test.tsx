import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';
import * as showCanvasIpc from '../../../lib/ipc/showCanvas';
import {
  publishModHostSlice,
  resetModHostStoreForTests,
} from '../../../lib/mods/modHostContext';
import { MOD_FOCUS_THREAD_EVENT } from '../../../lib/mods/modIntentDispatcher';
import { clearShowViewsCache } from '../../../lib/show/showStore';
import type { ShowViewSpec } from '../../../lib/show/types';
import { ShowDiffBlock } from './ShowDiffBlock';
import { ShowInlineCard } from './ShowInlineCard';
import {
  ShowChoiceBlockView,
  ShowConfirmBlockView,
  ShowLogBlockView,
} from './ShowInteractiveBlock';
import {
  ShowCompareBlockView,
  ShowImageBlockView,
  ShowMarkdownBlockView,
} from './ShowMediaBlock';
import { ShowPanel } from './ShowPanel';
import { ShowSidebarWidget } from './ShowSidebarWidget';

const SAMPLE_PATCH = [
  'diff --git a/src/auth.ts b/src/auth.ts',
  'index 1111111..2222222 100644',
  '--- a/src/auth.ts',
  '+++ b/src/auth.ts',
  '@@ -10,3 +10,4 @@ export function checkAuth() {',
  '   const token = readToken();',
  '-  return Boolean(token);',
  '+  if (!token) return false;',
  '+  return token.length > 0;',
  ' }',
].join('\n');

function makeView(
  pane: string,
  updatedAt: number,
  blocks: ShowViewSpec['blocks']
): ShowViewSpec {
  return {
    pane,
    title: `Vista ${pane}`,
    threadId: 'thread-1',
    placement: 'right',
    at: updatedAt - 10,
    updatedAt,
    blocks,
  };
}

describe('Show Diff, Media, Interactive & Panel UI (T4 / S4-S5)', () => {
  beforeEach(() => {
    resetAppLocaleForTests();
    clearShowViewsCache();
    resetModHostStoreForTests();
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
      configurable: true,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetAppLocaleForTests();
  });

  describe('ShowDiffBlock', () => {
    it('switches unified/split modes and submits inline line comments and review batches', async () => {
      const onLine = vi.fn().mockResolvedValue(undefined);
      const onBatch = vi.fn().mockResolvedValue(undefined);

      render(
        <ShowDiffBlock
          block={{ type: 'diff', patch: SAMPLE_PATCH }}
          onSubmitLineComment={onLine}
          onSubmitReviewBatch={onBatch}
        />
      );

      expect(screen.getByText('src/auth.ts')).toBeTruthy();
      expect(screen.getAllByText('+2').length).toBeGreaterThan(0);
      expect(screen.getAllByText('-1').length).toBeGreaterThan(0);

      fireEvent.click(screen.getByRole('button', { name: 'Split' }));
      expect(screen.getAllByTestId('show-diff-split-row').length).toBeGreaterThan(0);

      fireEvent.click(screen.getByRole('button', { name: 'Unified' }));
      fireEvent.click(screen.getByText('if (!token) return false;'));

      const textarea = screen.getByPlaceholderText('Write a comment on this line...');
      fireEvent.change(textarea, { target: { value: 'Validar expiración aquí' } });
      fireEvent.click(screen.getByRole('button', { name: 'Send comment' }));

      await waitFor(() => {
        expect(onLine).toHaveBeenCalledWith('src/auth.ts', 11, 'Validar expiración aquí');
      });

      fireEvent.click(screen.getByText('return token.length > 0;'));
      fireEvent.change(screen.getByPlaceholderText('Write a comment on this line...'), {
        target: { value: 'Agregar test unitario' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Add to review' }));

      expect(screen.getByTestId('show-diff-drafts')).toBeTruthy();
      fireEvent.click(screen.getByTestId('show-diff-submit-review'));

      await waitFor(() => {
        expect(onBatch).toHaveBeenCalledTimes(1);
      });
      expect(onBatch.mock.calls[0][0]).toContain('src/auth.ts:12 — Agregar test unitario');
    });
  });

  describe('ShowMediaBlock', () => {
    it('updates compare split slider and copies fenced markdown code blocks', async () => {
      vi.spyOn(showCanvasIpc, 'readShowLocalImage').mockImplementation(async (src) => src);

      render(
        <>
          <ShowImageBlockView
            block={{ type: 'image', src: 'https://example.com/shot.png', caption: 'Captura' }}
          />
          <ShowCompareBlockView
            block={{
              type: 'compare',
              before: { src: 'https://example.com/a.png', label: 'Antes' },
              after: { src: 'https://example.com/b.png', label: 'Después' },
            }}
          />
          <ShowMarkdownBlockView
            block={{
              type: 'markdown',
              body: '## Título\n\nTexto **seguro**.\n\n```ts\nconst ok = true;\n```',
            }}
          />
        </>
      );

      await waitFor(() => {
        expect(screen.getByAltText('Captura')).toBeTruthy();
      });

      const slider = screen.getByRole('slider', { name: 'Before and After comparison slider' });
      fireEvent.change(slider, { target: { value: '72' } });
      expect((slider as HTMLInputElement).value).toBe('72');

      fireEvent.keyDown(slider, { key: 'ArrowRight', shiftKey: true });
      expect((slider as HTMLInputElement).value).toBe('82');

      const copyBtn = screen.getByRole('button', { name: 'Copy code block' });
      await act(async () => {
        fireEvent.click(copyBtn);
      });
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith('const ok = true;');
      expect(screen.getByText('Copied')).toBeTruthy();
    });

    it('portals image lightbox to document.body with zoom/reset/wheel/double-click and gallery stepping', async () => {
      vi.spyOn(showCanvasIpc, 'readShowLocalImage').mockImplementation(async (src) => src);

      const { container } = render(
        <ShowImageBlockView
          block={{
            type: 'image',
            title: 'Hero render',
            src: 'https://example.com/hero.png',
            caption: 'Draft A',
          }}
        />
      );

      await waitFor(() => {
        expect(screen.getByAltText('Hero render')).toBeTruthy();
      });

      fireEvent.click(screen.getByRole('button', { name: 'Enlarge image' }));

      const lightbox = await screen.findByTestId('show-image-lightbox');
      // Must be portaled directly under document.body, not trapped inside the block container
      expect(container.contains(lightbox)).toBe(false);
      expect(document.body.contains(lightbox)).toBe(true);
      expect(lightbox.getAttribute('data-escape-layer')).toBe('nested');

      const zoomPct = screen.getByTestId('show-lightbox-zoom-pct');
      expect(zoomPct.textContent).toBe('100%');

      fireEvent.click(screen.getByTestId('show-lightbox-zoom-in'));
      expect(zoomPct.textContent).toBe('150%');

      fireEvent.click(screen.getByTestId('show-lightbox-zoom-in'));
      expect(zoomPct.textContent).toBe('200%');

      // Keyboard '+' zooms further, '0' resets back to 100%
      fireEvent.keyDown(window, { key: '+' });
      expect(zoomPct.textContent).toBe('300%');

      fireEvent.keyDown(window, { key: '0' });
      expect(zoomPct.textContent).toBe('100%');

      // Double-click toggles zoom on viewport/image
      fireEvent.doubleClick(screen.getByTestId('show-lightbox-img'));
      expect(zoomPct.textContent).toBe('250%');

      fireEvent.click(screen.getByTestId('show-lightbox-zoom-reset'));
      expect(zoomPct.textContent).toBe('100%');

      // Escape closes cleanly
      fireEvent.keyDown(window, { key: 'Escape' });
      expect(screen.queryByTestId('show-image-lightbox')).toBeNull();
    });
  });

  describe('ShowInteractiveBlock', () => {
    it('handles choice options, free text, and answered receipt state', async () => {
      const onAnswer = vi.fn().mockResolvedValue(undefined);
      const { rerender } = render(
        <ShowChoiceBlockView
          block={{
            type: 'choice',
            prompt: '¿Qué estrategia preferís?',
            options: [
              { id: 'opt-a', label: 'Migración gradual', description: 'Menor riesgo' },
              { id: 'opt-b', label: 'Corte directo' },
            ],
          }}
          onAnswer={onAnswer}
        />
      );

      await act(async () => {
        fireEvent.click(screen.getByText('Migración gradual'));
      });
      expect(onAnswer).toHaveBeenCalledWith({
        optionIndex: 0,
        optionId: 'opt-a',
        optionLabel: 'Migración gradual',
      });

      fireEvent.click(screen.getByRole('button', { name: 'Other answer...' }));
      fireEvent.change(screen.getByLabelText('Other answer'), {
        target: { value: 'Feature flag por usuario' },
      });
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Send' }));
      });
      expect(onAnswer).toHaveBeenLastCalledWith({
        optionLabel: 'Feature flag por usuario',
        freeText: 'Feature flag por usuario',
      });

      rerender(
        <ShowChoiceBlockView
          block={{
            type: 'choice',
            prompt: '¿Qué estrategia preferís?',
            options: [{ id: 'opt-a', label: 'Migración gradual' }],
            answered: { optionId: 'opt-a', label: 'Migración gradual', answeredAt: 1000 },
          }}
          onAnswer={onAnswer}
        />
      );
      expect(screen.getByTestId('show-choice-receipt').textContent).toContain(
        'Answered: Migración gradual'
      );
    });

    it('renders confirm consequence callout and handles decision', () => {
      const onAnswer = vi.fn();
      render(
        <ShowConfirmBlockView
          block={{
            type: 'confirm',
            summary: '¿Eliminar snapshots antiguos?',
            consequence: 'Esta acción libera 420 MB y no se puede deshacer.',
            confirmLabel: 'Eliminar',
          }}
          onAnswer={onAnswer}
        />
      );

      expect(screen.getByTestId('show-confirm-consequence').textContent).toContain('420 MB');
      fireEvent.click(screen.getByRole('button', { name: 'Eliminar' }));
      expect(onAnswer).toHaveBeenCalledWith(true);
    });

    it('blocks ShowLogBlockView behind explicit approval gate before executing command', async () => {
      const runSpy = vi.spyOn(showCanvasIpc, 'runShowLogCommand').mockResolvedValue({
        command: 'git status --short',
        exitCode: 0,
        stdout: 'M src/App.tsx',
        stderr: '',
        lines: ['M src/App.tsx'],
        truncated: false,
        timedOut: false,
        ranAt: 1234,
        approved: true,
      });

      render(
        <ShowLogBlockView
          block={{ type: 'log', command: 'git status --short', every: 5 }}
          threadId="thread-1"
          pane="ops-log"
          blockIndex={0}
        />
      );

      expect(runSpy).not.toHaveBeenCalled();
      expect(screen.getByTestId('show-log-approval-gate')).toBeTruthy();

      await act(async () => {
        fireEvent.click(screen.getByTestId('show-log-approve-btn'));
      });

      await waitFor(() => {
        expect(runSpy).toHaveBeenCalledWith({
          threadId: 'thread-1',
          pane: 'ops-log',
          blockIndex: 0,
          command: 'git status --short',
          cwd: undefined,
          lines: undefined,
          approved: true,
        });
      });
      expect(screen.getByTestId('show-log-terminal').textContent).toContain('M src/App.tsx');
    });
  });

  describe('ShowSidebarWidget & ShowInlineCard', () => {
    it('projects thread views in sidebar and dispatches open-pane on click', async () => {
      const v1 = makeView('kpi-board', 2000, [
        { type: 'stats', items: [{ label: 'Req/s', value: 120 }] },
      ]);
      const v2 = makeView('decision-1', 3000, [
        {
          type: 'choice',
          prompt: 'Elegir',
          options: [{ label: 'A' }, { label: 'B' }],
        },
      ]);
      vi.spyOn(showCanvasIpc, 'listShowViews').mockResolvedValue([v1, v2]);

      const onOpenDock = vi.fn();
      const eventSpy = vi.fn();
      window.addEventListener(showCanvasIpc.OPEN_SHOW_PANE_EVENT, eventSpy);

      render(<ShowSidebarWidget threadId="thread-1" onOpenInDock={onOpenDock} />);

      await waitFor(() => {
        expect(screen.getByTestId('show-sidebar-row-decision-1')).toBeTruthy();
      });

      expect(screen.getByText('1 pending')).toBeTruthy();
      fireEvent.click(screen.getByTestId('show-sidebar-row-decision-1'));

      expect(onOpenDock).toHaveBeenCalledWith('decision-1');
      expect(eventSpy).toHaveBeenCalledTimes(1);
      window.removeEventListener(showCanvasIpc.OPEN_SHOW_PANE_EVENT, eventSpy);
    });

    it('returns null (auto-collapses to 0px) when thread has 0 canvases and 0 pending questions', async () => {
      vi.spyOn(showCanvasIpc, 'listShowViews').mockResolvedValue([]);

      const { container } = render(
        <ShowSidebarWidget threadId="thread-empty-sidebar" />
      );

      await waitFor(() => {
        expect(showCanvasIpc.listShowViews).toHaveBeenCalledWith('thread-empty-sidebar');
      });
      expect(container.firstChild).toBeNull();
    });

    it('returns null in code mode even when thread has active canvases and pending questions', () => {
      const listSpy = vi.spyOn(showCanvasIpc, 'listShowViews').mockResolvedValue([
        makeView('decision-code', 3000, [
          {
            type: 'choice',
            prompt: 'Elegir',
            options: [{ label: 'A' }, { label: 'B' }],
          },
        ]),
      ]);

      const { container } = render(
        <ShowSidebarWidget
          threadId="thread-1"
          effectiveMode="code"
        />
      );

      expect(container.firstChild).toBeNull();
      expect(listSpy).not.toHaveBeenCalled();
    });

    it('renders compact status-bar pending-question chip aggregating unread Show asks across open threads and auto-collapses when empty or in Code mode', async () => {
      vi.spyOn(showCanvasIpc, 'listShowViews').mockResolvedValue([]);
      const onOpenDock = vi.fn();
      const focusEvents: Array<{ threadId?: string }> = [];
      const onFocus = (ev: Event) => focusEvents.push((ev as CustomEvent).detail ?? {});
      window.addEventListener(MOD_FOCUS_THREAD_EVENT, onFocus);

      try {
        // 0 canvases and 0 Show asks -> returns null (0px collapse)
        const { container, rerender } = render(
          <ShowSidebarWidget
            region="status-bar"
            threadId="thread-current"
            effectiveMode="chat"
            onOpenInDock={onOpenDock}
          />
        );
        expect(container.firstChild).toBeNull();

        // Publish unread Show questions across 2 open threads (and 1 non-show approval that must be ignored)
        act(() => {
          publishModHostSlice('asks', [
            {
              id: 'show:thread-other-a:review-1',
              kind: 'show-question',
              title: 'Elegir arquitectura',
              summary: 'review-1',
              threadId: 'thread-other-a',
              threadTitle: 'Auth Refactor',
              createdAtMs: 1000,
              urgent: true,
            },
            {
              id: 'show:thread-other-b:confirm-2',
              kind: 'show-question',
              title: 'Confirmar deploy',
              summary: 'confirm-2',
              threadId: 'thread-other-b',
              threadTitle: 'Release',
              createdAtMs: 2000,
              urgent: true,
            },
            {
              id: 'appr-99',
              kind: 'approval',
              title: 'Tool approval (ignored by Show)',
              threadId: 'thread-other-a',
              createdAtMs: 3000,
            },
          ]);
        });

        const chip = await screen.findByTestId('show-statusbar-chip');
        expect(chip.textContent).toContain('Show');
        expect(chip.textContent).toContain('2');

        fireEvent.click(chip);
        expect(focusEvents).toEqual([expect.objectContaining({ threadId: 'thread-other-a' })]);
        expect(onOpenDock).toHaveBeenCalledWith('review-1');

        // Switching to Code mode auto-collapses to 0px even with pending Show questions
        rerender(
          <ShowSidebarWidget
            region="status-bar"
            threadId="thread-current"
            effectiveMode="code"
            onOpenInDock={onOpenDock}
          />
        );
        expect(container.firstChild).toBeNull();
      } finally {
        window.removeEventListener(MOD_FOCUS_THREAD_EVENT, onFocus);
      }
    });

    it('renders ShowInlineCard and opens target pane on click', () => {
      const onOpen = vi.fn();
      const eventSpy = vi.fn();
      window.addEventListener(showCanvasIpc.OPEN_SHOW_PANE_EVENT, eventSpy);

      render(
        <ShowInlineCard
          pane="perf-chart"
          title="Latencia API"
          blockTypes={['stats', 'chart']}
          blockCount={2}
          hasPendingQuestion
          threadId="thread-1"
          onOpen={onOpen}
        />
      );

      expect(screen.getByText('Latencia API')).toBeTruthy();
      expect(screen.getByText('Needs response')).toBeTruthy();
      fireEvent.click(screen.getByTestId('show-inline-open-btn'));

      expect(onOpen).toHaveBeenCalledTimes(1);
      expect(eventSpy).toHaveBeenCalledTimes(1);
      window.removeEventListener(showCanvasIpc.OPEN_SHOW_PANE_EVENT, eventSpy);
    });
  });

  describe('ShowPanel', () => {
    it('renders actionable empty state with quick-prompt chips when thread has no views', async () => {
      vi.spyOn(showCanvasIpc, 'listShowViews').mockResolvedValue([]);
      const composerEvents: Array<{ text?: string }> = [];
      const onComposer = (e: Event) => composerEvents.push((e as CustomEvent).detail ?? {});
      window.addEventListener('kite:insert-composer-text', onComposer);

      try {
        render(<ShowPanel threadId="thread-empty" />);

        await waitFor(() => {
          expect(screen.getByTestId('show-panel-empty')).toBeTruthy();
        });

        fireEvent.click(screen.getByTestId('show-empty-prompt-diagram'));
        expect(composerEvents).toHaveLength(1);
        expect(composerEvents[0].text).toContain('architecture diagram');
        expect(screen.getByTestId('show-panel-toast').textContent).toContain(
          'Prompt inserted into chat'
        );
      } finally {
        window.removeEventListener('kite:insert-composer-text', onComposer);
      }
    });

    it('switches view tabs, handles choice answers with undelivered fallback, and exports to browser', async () => {
      const viewNewest = makeView('release-choice', 5000, [
        {
          type: 'choice',
          prompt: '¿Publicar ahora?',
          options: [{ id: 'yes', label: 'Sí, publicar' }, { id: 'no', label: 'Esperar' }],
        },
        {
          type: 'stats',
          items: [{ label: 'Tests', value: 42, good: true }],
        },
      ]);
      const viewOlder = makeView('overview-md', 4000, [
        { type: 'markdown', body: 'Notas de versión' },
      ]);

      vi.spyOn(showCanvasIpc, 'listShowViews').mockResolvedValue([viewOlder, viewNewest]);
      vi.spyOn(showCanvasIpc, 'submitShowAnswer').mockResolvedValue({
        view: {
          ...viewNewest,
          blocks: [
            {
              type: 'choice',
              prompt: '¿Publicar ahora?',
              options: [{ id: 'yes', label: 'Sí, publicar' }, { id: 'no', label: 'Esperar' }],
              answered: { optionId: 'yes', label: 'Sí, publicar', answeredAt: 6000 },
            },
            viewNewest.blocks[1],
          ],
        },
        dispatched: false,
        formattedMessage: '[Show release-choice] Respuesta: Sí, publicar',
      });
      vi.spyOn(showCanvasIpc, 'exportShowBrowserPage').mockResolvedValue({
        pane: 'release-choice',
        threadId: 'thread-1',
        url: 'file:///tmp/release-choice.html',
      });

      const onOpenBrowserUrl = vi.fn();
      const insertSpy = vi.fn();
      window.addEventListener('kite:insert-prompt', insertSpy);

      render(<ShowPanel threadId="thread-1" onOpenBrowserUrl={onOpenBrowserUrl} />);

      await waitFor(() => {
        expect(screen.getByText('¿Publicar ahora?')).toBeTruthy();
      });

      // Keyboard navigation j -> block 1, k -> block 0, 1 -> select first option
      fireEvent.keyDown(window, { key: 'j' });
      expect(screen.getByTestId('show-block-frame-1').className).toContain('focused');
      fireEvent.keyDown(window, { key: 'k' });
      await act(async () => {
        fireEvent.keyDown(window, { key: '1' });
      });

      await waitFor(() => {
        expect(screen.getByTestId('show-choice-receipt')).toBeTruthy();
      });
      expect(screen.getByTestId('show-panel-toast')).toBeTruthy();

      fireEvent.click(screen.getByRole('button', { name: 'Insert into chat' }));
      expect(insertSpy).toHaveBeenCalledTimes(1);
      window.removeEventListener('kite:insert-prompt', insertSpy);

      await act(async () => {
        fireEvent.click(screen.getByTestId('show-open-browser-btn'));
      });
      expect(onOpenBrowserUrl).toHaveBeenCalledWith(
        'file:///tmp/release-choice.html',
        'Vista release-choice'
      );

      fireEvent.click(screen.getByRole('button', { name: /^Vista overview-md$/i }));
      expect(screen.getByText('Notas de versión')).toBeTruthy();
    });

    it('supports Focus Stage overlay, per-block collapse/focus, and j/k navigation auto-scroll', async () => {
      const scrollSpy = vi.fn();
      HTMLElement.prototype.scrollIntoView = scrollSpy;

      const view = makeView('stage-pane', 5000, [
        { type: 'stats', items: [{ label: 'Latency', value: '98 ms', good: true }] },
        { type: 'markdown', body: 'Detalle técnico del sistema.' },
      ]);
      vi.spyOn(showCanvasIpc, 'listShowViews').mockResolvedValue([view]);

      render(<ShowPanel threadId="thread-1" />);
      await waitFor(() => {
        expect(screen.getByTestId('show-stats-block')).toBeTruthy();
      });

      expect(screen.getByTestId('show-block-position').textContent).toBe('1 / 2');
      fireEvent.keyDown(window, { key: 'j' });
      expect(screen.getByTestId('show-block-position').textContent).toBe('2 / 2');
      expect(scrollSpy).toHaveBeenCalled();

      // Collapse first block, then expand again
      fireEvent.click(screen.getByTestId('show-block-collapse-0'));
      expect(screen.queryByTestId('show-stats-block')).toBeNull();
      fireEvent.click(screen.getByTestId('show-block-collapse-0'));
      expect(screen.getByTestId('show-stats-block')).toBeTruthy();

      // Focus single block in Focus Stage overlay, then close with Esc
      fireEvent.click(screen.getByTestId('show-block-focus-1'));
      const stage = screen.getByTestId('show-stage-overlay');
      expect(stage.textContent).toContain('Block 2 of 2');
      expect(stage.textContent).toContain('Detalle técnico del sistema.');
      fireEvent.keyDown(window, { key: 'Escape' });
      expect(screen.queryByTestId('show-stage-overlay')).toBeNull();

      // Full view Focus Stage via Ampliar button
      fireEvent.click(screen.getByTestId('show-expand-stage-btn'));
      expect(screen.getByTestId('show-stage-overlay')).toBeTruthy();
      fireEvent.click(screen.getByTestId('show-stage-close-btn'));
      expect(screen.queryByTestId('show-stage-overlay')).toBeNull();
    });

    it('loads pane version history, inspects read-only snapshots, returns to latest, and resets on live update', async () => {
      const v2View: ShowViewSpec = {
        ...makeView('metrics-pane', 6000, [
          {
            type: 'choice',
            prompt: '¿Aplicar límite v2?',
            options: [{ id: 'apply', label: 'Aplicar v2' }],
          },
        ]),
        version: 2,
        versionCount: 2,
      };
      const v1View: ShowViewSpec = {
        ...makeView('metrics-pane', 3000, [
          {
            type: 'choice',
            prompt: '¿Aplicar límite v1?',
            options: [{ id: 'legacy', label: 'Aplicar v1' }],
          },
        ]),
        version: 1,
        versionCount: 2,
      };

      vi.spyOn(showCanvasIpc, 'listShowViews').mockResolvedValue([v2View]);
      const listVersionsSpy = vi
        .spyOn(showCanvasIpc, 'listShowVersions')
        .mockResolvedValue([
          {
            version: 2,
            title: 'Vista metrics-pane',
            updatedAt: 6000,
            blockCount: 1,
            blockTypes: ['choice'],
          },
          {
            version: 1,
            title: 'Vista metrics-pane',
            updatedAt: 3000,
            blockCount: 1,
            blockTypes: ['choice'],
          },
        ]);
      const getVersionSpy = vi
        .spyOn(showCanvasIpc, 'getShowVersion')
        .mockResolvedValue(v1View);
      const submitSpy = vi.spyOn(showCanvasIpc, 'submitShowAnswer');

      render(<ShowPanel threadId="thread-1" />);

      await waitFor(() => {
        expect(screen.getByTestId('show-version-switcher')).toBeTruthy();
      });
      expect(listVersionsSpy).toHaveBeenCalledWith('thread-1', 'metrics-pane');
      expect(screen.getByTestId('show-version-pill-2').getAttribute('aria-pressed')).toBe('true');

      // Inspect v1 snapshot -> read-only historical banner and disabled interactive controls
      await act(async () => {
        fireEvent.click(screen.getByTestId('show-version-pill-1'));
      });
      expect(getVersionSpy).toHaveBeenCalledWith('thread-1', 'metrics-pane', 1);
      expect(screen.getByTestId('show-historical-banner').textContent).toContain('Read-only');
      expect(screen.getByText('¿Aplicar límite v1?')).toBeTruthy();
      const v1Btn = screen.getByRole('button', { name: /Aplicar v1/i }) as HTMLButtonElement;
      expect(v1Btn.disabled).toBe(true);
      fireEvent.keyDown(window, { key: '1' });
      expect(submitSpy).not.toHaveBeenCalled();

      // Return to latest v2
      fireEvent.click(screen.getByTestId('show-version-return-latest'));
      expect(screen.queryByTestId('show-historical-banner')).toBeNull();
      expect(screen.getByText('¿Aplicar límite v2?')).toBeTruthy();

      // Inspect v1 again, then emit live kite-show-updated v3 -> returns cleanly to latest
      await act(async () => {
        fireEvent.click(screen.getByTestId('show-version-pill-1'));
      });
      expect(screen.getByTestId('show-historical-banner')).toBeTruthy();

      const v3View: ShowViewSpec = {
        ...makeView('metrics-pane', 9000, [{ type: 'markdown', body: 'Versión v3 en vivo' }]),
        version: 3,
        versionCount: 3,
      };
      await act(async () => {
        window.dispatchEvent(
          new CustomEvent(showCanvasIpc.SHOW_UPDATED_EVENT, {
            detail: {
              threadId: 'thread-1',
              pane: 'metrics-pane',
              action: 'upsert',
              view: v3View,
              updatedAt: 9000,
            },
          })
        );
      });

      await waitFor(() => {
        expect(screen.queryByTestId('show-historical-banner')).toBeNull();
      });
      expect(screen.getByText('Versión v3 en vivo')).toBeTruthy();
    });

    it('switches ShowPanel empty state and ShowDiffBlock labels live between en and es', async () => {
      vi.spyOn(showCanvasIpc, 'listShowViews').mockResolvedValue([]);
      render(
        <>
          <ShowPanel threadId="thread-bilingual" />
          <ShowDiffBlock block={{ type: 'diff', patch: SAMPLE_PATCH }} />
        </>
      );

      await waitFor(() => {
        expect(screen.getByTestId('show-panel-empty')).toBeTruthy();
      });

      expect(screen.getByText('No canvases in this thread yet')).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Unified' })).toBeTruthy();

      act(() => {
        setAppLocale('es');
      });

      expect(screen.getByText('Sin lienzos en este hilo todavía')).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Unificado' })).toBeTruthy();

      act(() => {
        setAppLocale('en');
      });

      expect(screen.getByText('No canvases in this thread yet')).toBeTruthy();
    });

    it('auto-activates Focus mode with lazy image loading for multi-image views, syncs lightbox stepping, and toggles to List mode', async () => {
      const readImageSpy = vi
        .spyOn(showCanvasIpc, 'readShowLocalImage')
        .mockImplementation(async (src) => src);

      const multiImageView = makeView('logo-explorations', 8000, [
        { type: 'image', title: 'Concept A', src: 'https://example.com/a.png', caption: 'First' },
        { type: 'image', title: 'Concept B', src: 'https://example.com/b.png', caption: 'Second' },
        { type: 'image', title: 'Concept C', src: 'https://example.com/c.png', caption: 'Third' },
      ]);
      vi.spyOn(showCanvasIpc, 'listShowViews').mockResolvedValue([multiImageView]);

      render(<ShowPanel threadId="thread-1" />);

      // Defaults to Focus mode: only the first image is mounted & loaded lazily
      await waitFor(() => {
        expect(screen.getByAltText('Concept A')).toBeTruthy();
      });
      expect(screen.getByTestId('show-layout-mode-focus').getAttribute('aria-pressed')).toBe('true');
      expect(screen.getByTestId('show-block-position').textContent).toBe('1 / 3');
      expect(screen.queryByAltText('Concept B')).toBeNull();
      expect(readImageSpy).toHaveBeenCalledTimes(1);
      expect(readImageSpy).toHaveBeenCalledWith('https://example.com/a.png');

      // Step to second image via Next button -> lazily loads Concept B
      fireEvent.click(screen.getByTestId('show-focus-next'));
      await waitFor(() => {
        expect(screen.getByAltText('Concept B')).toBeTruthy();
      });
      expect(screen.getByTestId('show-block-position').textContent).toBe('2 / 3');
      expect(readImageSpy).toHaveBeenCalledWith('https://example.com/b.png');

      // Open synced lightbox on Concept B and step to Concept C inside lightbox
      fireEvent.click(screen.getByRole('button', { name: 'Enlarge image' }));
      await screen.findByTestId('show-image-lightbox');
      expect(screen.getByTestId('show-lightbox-counter').textContent).toBe('2 / 3');

      fireEvent.click(screen.getByTestId('show-lightbox-next'));
      await waitFor(() => {
        expect(screen.getByTestId('show-lightbox-counter').textContent).toBe('3 / 3');
      });
      // Underlying panel focus stays synchronized with lightbox stepping
      expect(screen.getByTestId('show-block-position').textContent).toBe('3 / 3');

      fireEvent.keyDown(window, { key: 'Escape' });
      expect(screen.queryByTestId('show-image-lightbox')).toBeNull();

      // Switch to List mode -> all 3 images render simultaneously
      fireEvent.click(screen.getByTestId('show-layout-mode-list'));
      expect(screen.getByTestId('show-layout-mode-list').getAttribute('aria-pressed')).toBe('true');
      await waitFor(() => {
        expect(screen.getByAltText('Concept A')).toBeTruthy();
        expect(screen.getByAltText('Concept B')).toBeTruthy();
        expect(screen.getByAltText('Concept C')).toBeTruthy();
      });
    });
  });
});
