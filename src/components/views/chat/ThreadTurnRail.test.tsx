import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { buildThreadTurns, ThreadTurnRail } from './ThreadTurnRail';
import type { ChatItem } from '../../../types';

function mockItem(
  partial: Partial<ChatItem> & { id: string; kind: ChatItem['kind']; text: string },
): ChatItem {
  return {
    title: null,
    detail: null,
    status: null,
    streaming: false,
    exitCode: null,
    createdAtUnixMs: 1_762_900_080_000,
    attachments: [],
    ...partial,
  };
}

describe('ThreadTurnRail', () => {
  it('groups transcript items into user turns with assistant previews', () => {
    const items: ChatItem[] = [
      mockItem({ id: 'u1', kind: 'user', text: 'First question about Grok' }),
      mockItem({ id: 't1', kind: 'tool', text: '', title: 'Read src/main.ts', filePath: 'src/main.ts' }),
      mockItem({ id: 'a1', kind: 'assistant', text: '**First answer** with `code`.' }),
      mockItem({ id: 'u2', kind: 'user', text: 'Second question about tools' }),
      mockItem({ id: 't2', kind: 'tool', text: '', title: 'Read src/acp.rs', filePath: 'src/acp.rs' }),
    ];

    const turns = buildThreadTurns(items, true);
    expect(turns).toHaveLength(2);
    expect(turns[0]?.promptTitle).toBe('First question about Grok');
    expect(turns[0]?.assistantPreview).toBe('First answer with code.');
    expect(turns[1]?.promptTitle).toBe('Second question about tools');
    expect(turns[1]?.assistantPreview).toBe('Read 1 file');
  });

  it('renders one dot per user turn, shows preview card on hover, and scrolls on click', () => {
    const items: ChatItem[] = [
      mockItem({
        id: 'u1',
        kind: 'user',
        text: 'Primer mensaje de prueba',
        createdAtUnixMs: 1_762_900_080_000,
      }),
      mockItem({
        id: 'a1',
        kind: 'assistant',
        text: 'Respuesta del asistente al primer mensaje.',
      }),
      mockItem({
        id: 'u2',
        kind: 'user',
        text: 'Segundo mensaje de prueba',
        createdAtUnixMs: 1_762_900_140_000,
      }),
      mockItem({
        id: 'a2',
        kind: 'assistant',
        text: 'Segunda respuesta completa.',
      }),
      mockItem({
        id: 'u3',
        kind: 'user',
        text: 'Eh, ¿tenemos algunos errores actualmente? Por ejemplo, de los...',
        createdAtUnixMs: 1_762_900_200_000,
      }),
      mockItem({
        id: 'a3',
        kind: 'assistant',
        text: 'Sí, se puede revisar exactamente ese chat. La traza completa está persistida en kite.sqlite.',
      }),
      mockItem({
        id: 'u4',
        kind: 'user',
        text: 'Cuarto mensaje final',
        createdAtUnixMs: 1_762_900_260_000,
      }),
      mockItem({
        id: 'a4',
        kind: 'assistant',
        text: 'Cuarta respuesta lista.',
      }),
    ];

    const scrollSpy = vi.fn();
    const Wrapper: React.FC = () => {
      const ref = React.useRef<HTMLDivElement | null>(null);
      return (
        <div>
          <ThreadTurnRail items={items} transcriptRef={ref} />
          <div ref={ref}>
            {items
              .filter((it) => it.kind === 'user')
              .map((it) => (
                <article
                  key={it.id}
                  data-turn-user-id={it.id}
                  ref={(node) => {
                    if (node) {
                      node.scrollIntoView = scrollSpy;
                    }
                  }}
                >
                  {it.text}
                </article>
              ))}
          </div>
        </div>
      );
    };

    render(<Wrapper />);

    const nav = screen.getByRole('navigation', { name: 'Conversation turns' });
    expect(nav).toBeInTheDocument();

    const dots = screen.getAllByRole('listitem');
    expect(dots).toHaveLength(4);

    fireEvent.mouseEnter(dots[2]!);
    const tooltip = screen.getByRole('tooltip');
    expect(tooltip).toHaveTextContent('Eh, ¿tenemos algunos errores actualmente?');
    expect(tooltip).toHaveTextContent('Sí, se puede revisar exactamente ese chat.');
    expect(tooltip).toHaveTextContent('3 of 4');

    fireEvent.click(dots[2]!);
    expect(scrollSpy).toHaveBeenCalledWith({ behavior: 'smooth', block: 'start' });
  });

  it('grows turn dots incrementally and keeps the active dot scrolled into view on overflow', () => {
    const initialItems: ChatItem[] = [
      mockItem({ id: 'u1', kind: 'user', text: 'First turn' }),
      mockItem({ id: 'a1', kind: 'assistant', text: 'First answer' }),
    ];

    const Wrapper: React.FC<{ items: ChatItem[] }> = ({ items }) => {
      const ref = React.useRef<HTMLDivElement | null>(null);
      return (
        <div>
          <ThreadTurnRail items={items} transcriptRef={ref} />
          <div ref={ref} />
        </div>
      );
    };

    const { rerender } = render(<Wrapper items={initialItems} />);
    expect(screen.getAllByRole('listitem')).toHaveLength(1);

    const manyItems: ChatItem[] = [];
    for (let idx = 1; idx <= 20; idx += 1) {
      manyItems.push(mockItem({ id: `u${idx}`, kind: 'user', text: `Prompt ${idx}` }));
      manyItems.push(mockItem({ id: `a${idx}`, kind: 'assistant', text: `Reply ${idx}` }));
    }

    rerender(<Wrapper items={manyItems} />);
    const dots = screen.getAllByRole('listitem');
    expect(dots).toHaveLength(20);

    const list = screen.getByRole('list');
    Object.defineProperty(list, 'scrollHeight', { value: 420, configurable: true });
    Object.defineProperty(list, 'clientHeight', { value: 180, configurable: true });
    const firstDot = dots[0]!;
    const lastDot = dots[19]!;
    Object.defineProperty(firstDot, 'offsetTop', { value: 8, configurable: true });
    Object.defineProperty(firstDot, 'offsetHeight', { value: 14, configurable: true });
    Object.defineProperty(lastDot, 'offsetTop', { value: 360, configurable: true });
    Object.defineProperty(lastDot, 'offsetHeight', { value: 14, configurable: true });

    list.scrollTop = 200;
    fireEvent.click(firstDot);
    expect(firstDot).toHaveAttribute('aria-current', 'step');
    expect(list.scrollTop).toBe(4);

    fireEvent.click(lastDot);
    expect(lastDot).toHaveAttribute('aria-current', 'step');
    expect(list.scrollTop).toBe(198);
  });

  it('excludes internal dispatch envelopes and coordinator wakeups from turn rail entries', () => {
    const internalEnvelope = [
      '[kite from="thread:child-1"]',
      'This is another agent, not the person.',
      'To reply: kite dispatch send thread:child-1 "<reply>"',
      'Irreversible and privileged actions still wait for the person.',
      'BODY:',
      'state: done',
    ].join('\n');

    const turns = buildThreadTurns([
      mockItem({ id: 'u1', kind: 'user', text: 'Run two subagents' }),
      mockItem({ id: 'a1', kind: 'assistant', text: 'Initial table.' }),
      mockItem({ id: 'u-env', kind: 'user', text: internalEnvelope }),
      mockItem({ id: 'a2', kind: 'assistant', text: 'Final synthesis.' }),
    ]);

    expect(turns).toHaveLength(1);
    expect(turns[0]?.promptTitle).toBe('Run two subagents');
    expect(turns[0]?.assistantPreview).toBe('Initial table. Final synthesis.');
  });

  it('ignores whitespace and protocol-only assistant items when building turn previews', () => {
    const turns = buildThreadTurns([
      mockItem({ id: 'u1', kind: 'user', text: 'Check logs' }),
      mockItem({ id: 't1', kind: 'tool', text: '', title: 'Read app.log', filePath: 'app.log' }),
      mockItem({ id: 'a-proto', kind: 'assistant', text: '{"type":"step-finish","tokens":{"input":10}}' }),
      mockItem({ id: 'a-ws', kind: 'assistant', text: '  \n  ' }),
    ]);

    expect(turns).toHaveLength(1);
    expect(turns[0]?.assistantPreview).toBe('Read 1 file');
  });

  it('renders turn-rail hover preview card with an opaque solid surface and no glass-overlay translucency', async () => {
    const fsSpecifier = ['node', 'fs'].join(':');
    const fs = (await import(/* @vite-ignore */ fsSpecifier)) as {
      readFileSync: (filePath: string, encoding: 'utf8') => string;
    };
    const chatRailCss = fs.readFileSync('src/components/views/chat/styles/chat-rail.css', 'utf8');
    const visualLangCss = fs.readFileSync('src/visual-language.css', 'utf8');

    const cardBlock = chatRailCss.match(/\.chat-turn-rail__card\s*\{[^}]*\}/)?.[0] ?? '';
    expect(cardBlock).toContain('var(--menu-plate');
    expect(cardBlock).not.toContain('var(--glass-overlay-bg');
    expect(cardBlock).toContain('backdrop-filter: none;');

    const glassCardBlock =
      visualLangCss.match(
        /html\[data-surface-glass='true'\] body\.kite-app \.chat-turn-rail__card\s*\{[^}]*\}/,
      )?.[0] ?? '';
    expect(glassCardBlock).not.toContain('var(--glass-overlay-bg');
  });

  it('calls onBeforeNavigate before scrollIntoView when selecting a turn', () => {
    const order: string[] = [];
    const onBeforeNavigate = vi.fn(() => order.push('pause'));
    const scrollSpy = vi.fn(() => order.push('scroll'));

    const items: ChatItem[] = [
      mockItem({ id: 'u1', kind: 'user', text: 'First prompt' }),
      mockItem({ id: 'a1', kind: 'assistant', text: 'First reply' }),
      mockItem({ id: 'u2', kind: 'user', text: 'Second prompt' }),
    ];

    const Harness = () => {
      const ref = React.useRef<HTMLDivElement>(null);
      return (
        <div>
          <div ref={ref}>
            <div
              data-turn-user-id="u1"
              ref={(node) => {
                if (node) node.scrollIntoView = scrollSpy;
              }}
            />
            <div data-turn-user-id="u2" />
          </div>
          <ThreadTurnRail
            items={items}
            transcriptRef={ref}
            onBeforeNavigate={onBeforeNavigate}
          />
        </div>
      );
    };

    const { container } = render(<Harness />);
    const dots = container.querySelectorAll('.chat-turn-rail__dot');
    fireEvent.click(dots[0]!);

    expect(onBeforeNavigate).toHaveBeenCalledTimes(1);
    expect(scrollSpy).toHaveBeenCalledTimes(1);
    expect(order).toEqual(['pause', 'scroll']);
  });

  it('skips getBoundingClientRect() loop on items updates when pinned at bottom', () => {
    const rectSpy = vi.fn(() => ({
      top: 0,
      bottom: 40,
      left: 0,
      right: 100,
      width: 100,
      height: 40,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }));

    const baseItems: ChatItem[] = [
      mockItem({ id: 'u1', kind: 'user', text: 'First prompt' }),
      mockItem({ id: 'a1', kind: 'assistant', text: 'First reply' }),
      mockItem({ id: 'u2', kind: 'user', text: 'Second prompt' }),
      mockItem({ id: 'a2', kind: 'assistant', text: 'Streaming' }),
    ];

    const Harness: React.FC<{ items: ChatItem[] }> = ({ items }) => {
      const ref = React.useRef<HTMLDivElement | null>(null);
      return (
        <div>
          <div
            ref={(node) => {
              ref.current = node;
              if (node) {
                Object.defineProperty(node, 'scrollHeight', { value: 1000, configurable: true });
                Object.defineProperty(node, 'clientHeight', { value: 400, configurable: true });
                Object.defineProperty(node, 'scrollTop', { value: 570, configurable: true });
              }
            }}
          >
            {items
              .filter((it) => it.kind === 'user')
              .map((it) => (
                <div
                  key={it.id}
                  data-turn-user-id={it.id}
                  ref={(node) => {
                    if (node) {
                      node.getBoundingClientRect = rectSpy as any;
                    }
                  }}
                />
              ))}
          </div>
          <ThreadTurnRail items={items} transcriptRef={ref} running />
        </div>
      );
    };

    const { rerender } = render(<Harness items={baseItems} />);
    const updatedItems: ChatItem[] = [
      ...baseItems.slice(0, 3),
      mockItem({ id: 'a2', kind: 'assistant', text: 'Streaming more tokens...' }),
    ];
    rerender(<Harness items={updatedItems} />);

    expect(rectSpy).not.toHaveBeenCalled();
  });

  it('compresses routine prompts and humanizes HEARTBEAT_OK previews in turn rail summaries', () => {
    const routinePrompt = [
      'Inspect actionable pending Needs You items, due reminders, ready mandates, and unreviewed agent completions. Emit a concise priority digest or return HEARTBEAT_OK silently if nothing is actionable.',
      '',
      '[Look-Around Mode (Read-Only)]',
      'SILENCE BY DEFAULT: Returning HEARTBEAT_OK with ZERO suggestions is the expected outcome.',
    ].join('\n');

    const items: ChatItem[] = [
      mockItem({ id: 'u-r1', kind: 'user', text: routinePrompt }),
      mockItem({ id: 'a-r1', kind: 'assistant', text: 'HEARTBEAT_OK' }),
    ];

    const turnsEn = buildThreadTurns(items, false, 'en');
    expect(turnsEn).toHaveLength(1);
    expect(turnsEn[0]!.promptTitle).toBe(
      'Inspect actionable pending Needs You items, due reminders, ready mandates, and unreviewed agent completions.',
    );
    expect(turnsEn[0]!.assistantPreview).toBe('Nothing actionable to report');

    const turnsEs = buildThreadTurns(items, false, 'es');
    expect(turnsEs[0]!.assistantPreview).toBe('Sin novedades para reportar');
  });

  it('reuses cached turn offsets on unpinned streaming updates when turn IDs and container dimensions are unchanged', () => {
    const rafCallbacks: FrameRequestCallback[] = [];
    const origRaf = window.requestAnimationFrame;
    const origCancelRaf = window.cancelAnimationFrame;
    window.requestAnimationFrame = vi.fn((cb: FrameRequestCallback) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    window.cancelAnimationFrame = vi.fn();

    const rectSpy = vi.fn(() => ({
      top: 100,
      bottom: 140,
      left: 0,
      right: 100,
      width: 100,
      height: 40,
      x: 0,
      y: 100,
      toJSON: () => ({}),
    }));

    const baseItems: ChatItem[] = [
      mockItem({ id: 'u1', kind: 'user', text: 'First prompt' }),
      mockItem({ id: 'a1', kind: 'assistant', text: 'First reply' }),
      mockItem({ id: 'u2', kind: 'user', text: 'Second prompt' }),
      mockItem({ id: 'a2', kind: 'assistant', text: 'Streaming...' }),
    ];

    let scrollHeightVal = 1200;
    const Harness: React.FC<{ items: ChatItem[] }> = ({ items }) => {
      const ref = React.useRef<HTMLDivElement | null>(null);
      return (
        <div>
          <div
            ref={(node) => {
              ref.current = node;
              if (node) {
                Object.defineProperty(node, 'scrollHeight', { get: () => scrollHeightVal, configurable: true });
                Object.defineProperty(node, 'clientHeight', { value: 400, configurable: true });
                Object.defineProperty(node, 'clientWidth', { value: 800, configurable: true });
                // Unpinned: well above bottom (1200 - 100 - 400 = 700 > 48)
                Object.defineProperty(node, 'scrollTop', { value: 100, configurable: true });
              }
            }}
          >
            {items
              .filter((it) => it.kind === 'user')
              .map((it) => (
                <div
                  key={it.id}
                  data-turn-user-id={it.id}
                  ref={(node) => {
                    if (node) {
                      node.getBoundingClientRect = rectSpy as any;
                    }
                  }}
                />
              ))}
          </div>
          <ThreadTurnRail items={items} transcriptRef={ref} running />
        </div>
      );
    };

    try {
      const { rerender } = render(<Harness items={baseItems} />);
      // Flush initial measurement
      while (rafCallbacks.length > 0) rafCallbacks.shift()!(16);
      expect(rectSpy).toHaveBeenCalled();
      rectSpy.mockClear();

      // Simulate streaming growth: scrollHeight grows and last assistant item text updates
      scrollHeightVal = 1400;
      const streamingItems: ChatItem[] = [
        ...baseItems.slice(0, 3),
        mockItem({ id: 'a2', kind: 'assistant', text: 'Streaming even more tokens now...' }),
      ];
      rerender(<Harness items={streamingItems} />);
      while (rafCallbacks.length > 0) rafCallbacks.shift()!(32);

      expect(rectSpy).not.toHaveBeenCalled();
    } finally {
      window.requestAnimationFrame = origRaf;
      window.cancelAnimationFrame = origCancelRaf;
    }
  });

  it('renders all earlier collapsed user turns with hover previews, deduplicates overlap, and excludes internalCompaction markers', () => {
    const earlierTurnIndex = [
      {
        userItemId: 'u1',
        promptText: '**First** collapsed question',
        assistantPreview: 'First collapsed answer.',
        createdAtUnixMs: 1_762_900_010_000,
      },
      {
        userItemId: 'u2',
        promptText: '',
        hasAttachments: true,
        hasWorkItems: true,
        workPreview: 'Read src/app.tsx',
        createdAtUnixMs: 1_762_900_020_000,
      },
      // Overlap with loaded tail item u3 must be deduplicated cleanly
      {
        userItemId: 'u3',
        promptText: 'Stale duplicate u3',
        assistantPreview: 'Stale duplicate answer',
      },
    ];
    const tailItems: ChatItem[] = [
      mockItem({ id: 'u-compact', kind: 'user', text: '/compact', internalCompaction: true }),
      mockItem({ id: 'u3', kind: 'user', text: 'Loaded tail prompt 3', createdAtUnixMs: 1_762_900_030_000 }),
      mockItem({ id: 'a3', kind: 'assistant', text: 'Loaded tail answer 3.' }),
      mockItem({ id: 'u4', kind: 'user', text: 'Loaded tail prompt 4', createdAtUnixMs: 1_762_900_040_000 }),
      mockItem({ id: 'a4', kind: 'assistant', text: 'Loaded tail answer 4.' }),
    ];

    const Wrapper: React.FC = () => {
      const ref = React.useRef<HTMLDivElement | null>(null);
      return (
        <div>
          <ThreadTurnRail
            items={tailItems}
            earlierTurnIndex={earlierTurnIndex}
            hasEarlierItems
            displayedRowCount={4}
            transcriptRef={ref}
          />
          <div ref={ref}>
            <div data-turn-user-id="u3" />
            <div data-turn-user-id="u4" />
          </div>
        </div>
      );
    };

    render(<Wrapper />);
    const dots = screen.getAllByRole('listitem');
    expect(dots).toHaveLength(4);

    fireEvent.mouseEnter(dots[0]!);
    expect(screen.getByRole('tooltip')).toHaveTextContent('First collapsed question');
    expect(screen.getByRole('tooltip')).toHaveTextContent('First collapsed answer.');
    expect(screen.getByRole('tooltip')).toHaveTextContent('1 of 4');

    fireEvent.mouseEnter(dots[1]!);
    expect(screen.getByRole('tooltip')).toHaveTextContent('Attached files');
    expect(screen.getByRole('tooltip')).toHaveTextContent('Read src/app.tsx');
    expect(screen.getByRole('tooltip')).toHaveTextContent('2 of 4');

    fireEvent.mouseEnter(dots[2]!);
    expect(screen.getByRole('tooltip')).toHaveTextContent('Loaded tail prompt 3');
    expect(screen.getByRole('tooltip')).toHaveTextContent('3 of 4');
  });

  it('expands and scrolls to an unmounted earlier turn after async hydration or local unwindowing mounts the target node', () => {
    const scrollSpies: Record<string, ReturnType<typeof vi.fn>> = {
      u1: vi.fn(),
      u2: vi.fn(),
      u3: vi.fn(),
    };
    const onBeforeNavigate = vi.fn();
    const onEnsureAllVisible = vi.fn();

    const earlierTurnIndex = [
      { userItemId: 'u1', promptText: 'Collapsed turn 1', assistantPreview: 'Reply 1' },
      { userItemId: 'u2', promptText: 'Collapsed turn 2', assistantPreview: 'Reply 2' },
    ];
    const tailItems: ChatItem[] = [
      mockItem({ id: 'u3', kind: 'user', text: 'Visible tail turn 3' }),
      mockItem({ id: 'a3', kind: 'assistant', text: 'Reply 3' }),
    ];
    const fullItems: ChatItem[] = [
      mockItem({ id: 'u1', kind: 'user', text: 'Collapsed turn 1' }),
      mockItem({ id: 'a1', kind: 'assistant', text: 'Reply 1' }),
      mockItem({ id: 'u2', kind: 'user', text: 'Collapsed turn 2' }),
      mockItem({ id: 'a2', kind: 'assistant', text: 'Reply 2' }),
      ...tailItems,
    ];

    const Harness: React.FC<{
      items: ChatItem[];
      earlier?: typeof earlierTurnIndex;
      hasEarlier: boolean;
      mountedUserIds: string[];
      displayedRowCount: number;
    }> = ({ items, earlier, hasEarlier, mountedUserIds, displayedRowCount }) => {
      const ref = React.useRef<HTMLDivElement | null>(null);
      return (
        <div>
          <ThreadTurnRail
            items={items}
            earlierTurnIndex={earlier}
            hasEarlierItems={hasEarlier}
            displayedRowCount={displayedRowCount}
            transcriptRef={ref}
            onBeforeNavigate={onBeforeNavigate}
            onEnsureAllVisible={onEnsureAllVisible}
          />
          <div ref={ref}>
            {mountedUserIds.map((id) => (
              <div
                key={id}
                data-turn-user-id={id}
                ref={(node) => {
                  if (node) node.scrollIntoView = scrollSpies[id] as any;
                }}
              />
            ))}
          </div>
        </div>
      );
    };

    const { rerender } = render(
      <Harness
        items={tailItems}
        earlier={earlierTurnIndex}
        hasEarlier
        mountedUserIds={['u3']}
        displayedRowCount={2}
      />,
    );

    const dots = screen.getAllByRole('listitem');
    expect(dots).toHaveLength(3);

    // Clicking unmounted earlier turn 1 triggers pause + expansion, keeps dot 1 active while waiting.
    fireEvent.click(dots[0]!);
    expect(onBeforeNavigate).toHaveBeenCalledTimes(1);
    expect(onEnsureAllVisible).toHaveBeenCalledTimes(1);
    expect(dots[0]).toHaveAttribute('aria-current', 'step');
    expect(scrollSpies.u1).not.toHaveBeenCalled();

    // Async hydration completes and mounts u1..u3 -> automatically scrolls to u1!
    rerender(
      <Harness
        items={fullItems}
        earlier={undefined}
        hasEarlier={false}
        mountedUserIds={['u1', 'u2', 'u3']}
        displayedRowCount={6}
      />,
    );
    expect(scrollSpies.u1).toHaveBeenCalledWith({ behavior: 'smooth', block: 'start' });

    // Local unwindowing case: items stay identical, only mountedUserIds & displayedRowCount expand.
    rerender(
      <Harness
        items={fullItems}
        earlier={undefined}
        hasEarlier={false}
        mountedUserIds={['u3']}
        displayedRowCount={2}
      />,
    );
    fireEvent.click(screen.getAllByRole('listitem')[1]!);
    expect(scrollSpies.u2).not.toHaveBeenCalled();

    rerender(
      <Harness
        items={fullItems}
        earlier={undefined}
        hasEarlier={false}
        mountedUserIds={['u1', 'u2', 'u3']}
        displayedRowCount={6}
      />,
    );
    expect(scrollSpies.u2).toHaveBeenCalledWith({ behavior: 'smooth', block: 'start' });
  });

  it('clamps active dot to the first mounted turn when scrolled near the top of a collapsed tail and invalidates cached offsets after expansion', () => {
    const rafCallbacks: FrameRequestCallback[] = [];
    const origRaf = window.requestAnimationFrame;
    const origCancelRaf = window.cancelAnimationFrame;
    window.requestAnimationFrame = vi.fn((cb: FrameRequestCallback) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    window.cancelAnimationFrame = vi.fn();

    const earlierTurnIndex = [
      { userItemId: 'u1', promptText: 'Turn 1', assistantPreview: 'Reply 1' },
      { userItemId: 'u2', promptText: 'Turn 2', assistantPreview: 'Reply 2' },
    ];
    const tailItems: ChatItem[] = [
      mockItem({ id: 'u3', kind: 'user', text: 'Turn 3' }),
      mockItem({ id: 'a3', kind: 'assistant', text: 'Reply 3' }),
      mockItem({ id: 'u4', kind: 'user', text: 'Turn 4' }),
      mockItem({ id: 'a4', kind: 'assistant', text: 'Reply 4' }),
    ];
    const fullItems: ChatItem[] = [
      mockItem({ id: 'u1', kind: 'user', text: 'Turn 1' }),
      mockItem({ id: 'a1', kind: 'assistant', text: 'Reply 1' }),
      mockItem({ id: 'u2', kind: 'user', text: 'Turn 2' }),
      mockItem({ id: 'a2', kind: 'assistant', text: 'Reply 2' }),
      ...tailItems,
    ];

    const tops: Record<string, number> = { u1: 40, u2: 340, u3: 240, u4: 740 };
    let scrollTopVal = 0;

    const Harness: React.FC<{
      items: ChatItem[];
      earlier?: typeof earlierTurnIndex;
      hasEarlier: boolean;
      mountedUserIds: string[];
      displayedRowCount: number;
    }> = ({ items, earlier, hasEarlier, mountedUserIds, displayedRowCount }) => {
      const ref = React.useRef<HTMLDivElement | null>(null);
      return (
        <div>
          <div
            data-testid="scroller"
            ref={(node) => {
              ref.current = node;
              if (node) {
                Object.defineProperty(node, 'scrollHeight', { value: 1400, configurable: true });
                Object.defineProperty(node, 'clientHeight', { value: 400, configurable: true });
                Object.defineProperty(node, 'clientWidth', { value: 800, configurable: true });
                Object.defineProperty(node, 'scrollTop', { get: () => scrollTopVal, configurable: true });
                node.getBoundingClientRect = (() => ({
                  top: 0, bottom: 400, left: 0, right: 800, width: 800, height: 400, x: 0, y: 0, toJSON: () => ({}),
                })) as any;
              }
            }}
          >
            {mountedUserIds.map((id) => (
              <div
                key={id}
                data-turn-user-id={id}
                ref={(node) => {
                  if (node) {
                    node.getBoundingClientRect = (() => ({
                      top: (tops[id] ?? 0) - scrollTopVal,
                      bottom: (tops[id] ?? 0) - scrollTopVal + 40,
                      left: 0, right: 100, width: 100, height: 40, x: 0, y: (tops[id] ?? 0) - scrollTopVal,
                      toJSON: () => ({}),
                    })) as any;
                  }
                }}
              />
            ))}
          </div>
          <ThreadTurnRail
            items={items}
            earlierTurnIndex={earlier}
            hasEarlierItems={hasEarlier}
            displayedRowCount={displayedRowCount}
            transcriptRef={ref}
          />
        </div>
      );
    };

    try {
      const { rerender } = render(
        <Harness
          items={tailItems}
          earlier={earlierTurnIndex}
          hasEarlier
          mountedUserIds={['u3', 'u4']}
          displayedRowCount={4}
        />,
      );
      act(() => {
        while (rafCallbacks.length > 0) rafCallbacks.shift()!(16);
      });

      // Even though scrollTop=0 is above u3 (top=240 > threshold 160), active dot must clamp to first mounted turn (u3, index 2), NOT unmounted u1 (index 0).
      const dotsCollapsed = screen.getAllByRole('listitem');
      expect(dotsCollapsed[2]).toHaveAttribute('aria-current', 'step');

      // Expand chat (turn count=4, firstTurnId=u1, lastTurnId=u4 are unchanged, only displayedRowCount/hasEarlier change!)
      tops.u3 = 640;
      tops.u4 = 940;
      scrollTopVal = 20;
      rerender(
        <Harness
          items={fullItems}
          earlier={undefined}
          hasEarlier={false}
          mountedUserIds={['u1', 'u2', 'u3', 'u4']}
          displayedRowCount={8}
        />,
      );
      fireEvent.scroll(screen.getByTestId('scroller'));
      act(() => {
        while (rafCallbacks.length > 0) rafCallbacks.shift()!(32);
      });

      // Now u1 IS mounted at top=40 <= threshold, so cache must have invalidated and active dot becomes u1 (index 0).
      expect(screen.getAllByRole('listitem')[0]).toHaveAttribute('aria-current', 'step');
    } finally {
      window.requestAnimationFrame = origRaf;
      window.cancelAnimationFrame = origCancelRaf;
    }
  });
});
