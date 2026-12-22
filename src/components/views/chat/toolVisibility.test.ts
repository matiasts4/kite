import { describe, expect, it } from 'vitest';
import type { ChatItem } from '../../../types';
import { filterTranscriptForVisibility } from './toolVisibility';

function item(partial: Partial<ChatItem> & Pick<ChatItem, 'id' | 'kind'>): ChatItem {
  return {
    text: '',
    title: null,
    detail: null,
    status: null,
    streaming: false,
    exitCode: null,
    createdAtUnixMs: 0,
    attachments: [],
    ...partial,
  };
}

describe('filterTranscriptForVisibility', () => {
  const items = [
    item({ id: 'u', kind: 'user', text: 'go' }),
    item({ id: 'ok', kind: 'tool', status: 'completed', title: 'Read a.ts' }),
    item({ id: 'bad', kind: 'tool', status: 'failed', title: 'Write b.ts' }),
    item({ id: 'wait', kind: 'tool', status: 'pending', title: 'Run tests' }),
    item({ id: 'err', kind: 'error', text: 'quota' }),
    item({ id: 'mid', kind: 'assistant', text: 'working' }),
    item({ id: 'final', kind: 'assistant', text: 'done' }),
  ];

  it('keeps failed tools, pending approvals, and errors when successful tools are hidden', () => {
    const visible = filterTranscriptForVisibility(items, 'hide-successful').map((row) => row.id);
    expect(visible).toEqual(['u', 'bad', 'wait', 'err', 'mid', 'final']);
  });

  it('hides work rows in Hide all and still renders approvals and errors', () => {
    const visible = filterTranscriptForVisibility(items, 'hide-all').map((row) => row.id);
    expect(visible).toEqual(['u', 'bad', 'wait', 'err', 'mid', 'final']);
  });

  it('keeps only the final assistant reply in Zen', () => {
    const visible = filterTranscriptForVisibility(items, 'zen').map((row) => row.id);
    expect(visible).toContain('final');
    expect(visible).not.toContain('mid');
    expect(visible).toContain('err');
    expect(visible).toContain('wait');
  });

  it('filters internal dispatch envelopes across all tool visibility modes', () => {
    const envelope = [
      '[kite from="thread:child-1"]',
      'This is another agent, not the person.',
      'To reply: kite dispatch send thread:child-1 "<reply>"',
      'Irreversible and privileged actions still wait for the person.',
      'BODY:',
      'state: done',
    ].join('\n');
    const transcript = [
      ...items,
      item({ id: 'u-env', kind: 'user', text: envelope }),
      item({ id: 'u-tagged', kind: 'user', text: 'tagged', internalDispatch: true }),
    ];
    for (const mode of ['show-all', 'hide-successful', 'hide-all', 'zen'] as const) {
      const visibleIds = filterTranscriptForVisibility(transcript, mode).map((row) => row.id);
      expect(visibleIds).not.toContain('u-env');
      expect(visibleIds).not.toContain('u-tagged');
    }
  });

  it('keeps native inline kite_show surfaces visible across hide-successful and hide-all modes', () => {
    const showSurface = item({
      id: 'show-1',
      kind: 'tool',
      toolName: 'call_mcp_tool',
      title: 'MCP Tool kite_show',
      status: 'completed',
      text: JSON.stringify({
        surfaceKind: 'diagram',
        view: {
          pane: 'arch-flow',
          title: 'Architecture',
          surfaceKind: 'diagram',
          surfaceSpec: { direction: 'LR', nodes: [{ id: 'a', label: 'A', kind: 'service' }], edges: [] },
        },
      }),
    });
    const transcript = [...items, showSurface];
    for (const mode of ['show-all', 'hide-successful', 'hide-all', 'zen'] as const) {
      const visibleIds = filterTranscriptForVisibility(transcript, mode).map((row) => row.id);
      expect(visibleIds).toContain('show-1');
    }
  });
});
