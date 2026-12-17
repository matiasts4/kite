import { describe, expect, it } from 'vitest';
import interactiveDocsManifest from '../../../../template-packs/mods/interactive-docs/mod.json';
import { isValidSharedKey } from '../../../lib/extensions/extensionSharedBus';
import { validateModManifest } from '../../../lib/mods/modSchema';
import {
  INTERACTIVE_DOCS_AGENT_NOTES_BUS_KEY,
  INTERACTIVE_DOCS_DOC_REVISION_BUS_KEY,
  INTERACTIVE_DOCS_GUIDED_TOUR_BUS_KEY,
  buildGuidedTourFromGitSlice,
  computeContentHash,
  detectAgentConflict,
  discoverWorkspaceDocs,
  hydrateAgentNotes,
  hydrateGuidedTour,
  matchNotesForBlock,
  parseMarkdownBlocks,
  reconstructMarkdown,
  replaceBlockInMarkdown,
  toggleChecklistItemInMarkdown,
} from './guidedTourStore';

describe('guidedTourStore', () => {
  it('uses strictly valid lowercase extensionSharedBus keys', () => {
    expect(isValidSharedKey(INTERACTIVE_DOCS_AGENT_NOTES_BUS_KEY)).toBe(true);
    expect(isValidSharedKey(INTERACTIVE_DOCS_GUIDED_TOUR_BUS_KEY)).toBe(true);
    expect(isValidSharedKey(INTERACTIVE_DOCS_DOC_REVISION_BUS_KEY)).toBe(true);
  });

  it('parses all 7 Markdown block types and reconstructs round-trip cleanly', () => {
    const sample = [
      '# Architecture Overview',
      '',
      'A concise paragraph with `inline` code.',
      '',
      '- [x] Parse headings',
      '- [ ] Support inline editing',
      '',
      '```ts',
      'export const ready = true;',
      '```',
      '',
      '```mermaid',
      'flowchart LR',
      '  A[Input] --> B[Output]',
      '```',
      '',
      '$$',
      'E = mc^2',
      '$$',
      '',
      '> Guard every edit with an optimistic hash check.',
    ].join('\n');

    const blocks = parseMarkdownBlocks(sample);
    expect(blocks.map((b) => b.kind)).toEqual([
      'heading',
      'paragraph',
      'checklist',
      'code',
      'mermaid',
      'math',
      'quote',
    ]);
    expect(blocks[0].level).toBe(1);
    expect(blocks[2].items).toHaveLength(2);
    expect(blocks[2].items?.[0].checked).toBe(true);
    expect(blocks[2].items?.[1].checked).toBe(false);
    expect(blocks[3].language).toBe('ts');
    expect(blocks[4].text).toContain('flowchart LR');
    expect(blocks[5].text).toBe('E = mc^2');
    expect(reconstructMarkdown(blocks)).toBe(sample);
  });

  it('supports single-block replacement and checklist toggling without disturbing other blocks', () => {
    const md = '# Title\n\n- [ ] Task A\n- [x] Task B\n\nFooter paragraph.';
    const toggled = toggleChecklistItemInMarkdown(md, 1, 0);
    expect(toggled).toContain('- [x] Task A');
    expect(toggled).toContain('- [x] Task B');
    expect(toggled).toContain('Footer paragraph.');

    const replaced = replaceBlockInMarkdown(toggled, 2, 'Updated footer.');
    expect(replaced).toContain('Updated footer.');
    expect(replaced).not.toContain('Footer paragraph.');
  });

  it('detects external agent modification via content hash or revision mismatch', () => {
    const original = '# Spec\n\nInitial line.';
    const baseHash = computeContentHash(original);
    const proposed = '# Spec\n\nUser edited line.';

    // No external change -> no conflict
    expect(
      detectAgentConflict({
        filePath: 'odd/tasks/spec.md',
        blockIndex: 1,
        baseHash,
        baseRevision: 'rev-1',
        latestContent: original,
        latestRevision: 'rev-1',
        proposedContent: proposed,
      })
    ).toBeNull();

    // Agent modified the document while user was editing -> conflict returned with diff
    const agentVersion = '# Spec\n\nAgent appended requirement.';
    const conflict = detectAgentConflict({
      filePath: 'odd/tasks/spec.md',
      blockIndex: 1,
      baseHash,
      baseRevision: 'rev-1',
      latestContent: agentVersion,
      latestRevision: 'rev-2',
      proposedContent: proposed,
    });

    expect(conflict).not.toBeNull();
    expect(conflict?.latestContent).toBe(agentVersion);
    expect(conflict?.proposedContent).toBe(proposed);
    expect(conflict?.diffText).toContain('- Agent appended requirement.');
    expect(conflict?.diffText).toContain('+ User edited line.');
  });

  it('hydrates and matches agent-driven notes by blockIndex, matchText, and filePath', () => {
    const notes = hydrateAgentNotes([
      { id: 'n1', blockIndex: 0, tone: 'accent', note: 'Verified heading', author: 'Sentinel' },
      {
        id: 'n2',
        matchText: 'conflict',
        tone: 'warn',
        note: 'Double check race condition',
        author: 'Architect',
      },
      {
        id: 'n3',
        filePath: 'docs/other.md',
        blockIndex: 0,
        tone: 'info',
        note: 'Other file note',
        author: 'Docs',
      },
    ]);

    const blocks = parseMarkdownBlocks('# Intro\n\nCheck conflict handling carefully.');
    expect(matchNotesForBlock(notes, blocks[0], 'README.md').map((n) => n.id)).toEqual(['n1']);
    expect(matchNotesForBlock(notes, blocks[1], 'README.md').map((n) => n.id)).toEqual(['n2']);
  });

  it('hydrates guided tour stops from bus and falls back to git modifiedFiles', () => {
    const busStops = hydrateGuidedTour([
      {
        id: 's1',
        stepNumber: 4,
        title: 'Entry point',
        filePath: 'src/App.tsx',
        startLine: 10,
        endLine: 40,
        rationale: 'Wires overlay host.',
        keyTakeaway: 'Single mount point for dialog overlays.',
      },
    ]);
    expect(busStops).toHaveLength(1);
    expect(busStops[0].stepNumber).toBe(1);

    const gitStops = buildGuidedTourFromGitSlice({
      workspaceId: 'ws-1',
      workspaceName: 'kite',
      branch: 'feat/interactive-docs',
      ahead: 2,
      behind: 0,
      changedCount: 2,
      modifiedFiles: [
        { path: 'src/components/mods/widgets/InteractiveDocsMod.tsx', status: 'A', insertions: 420, deletions: 0 },
        { path: 'src/components/mods/widgets/guidedTourStore.ts', status: 'M', insertions: 85, deletions: 12 },
      ],
      worktrees: [],
    });
    expect(gitStops).toHaveLength(2);
    expect(gitStops[0].stepNumber).toBe(1);
    expect(gitStops[0].filePath).toBe('src/components/mods/widgets/InteractiveDocsMod.tsx');
    expect(gitStops[0].diffSnippet).toContain('+420');
  });

  it('discovers README.md, odd/tasks/*.md, and docs/*.md in deterministic order', () => {
    const docs = discoverWorkspaceDocs(
      ['docs/guide.md', 'README.md', 'src/index.ts', 'odd/tasks/alpha.md'],
      [
        {
          id: 'odd-1',
          slug: 'alpha',
          title: 'Alpha Spec',
          relativePath: 'odd/tasks/alpha.md',
          totalTasks: 4,
          completedTasks: 2,
          pendingTasks: 2,
          progressPct: 50,
        },
      ]
    );
    expect(docs.map((d) => d.path)).toEqual(['README.md', 'odd/tasks/alpha.md', 'docs/guide.md']);
    expect(docs[1].badge).toBe('2/4');
  });

  it('validates template-packs/mods/interactive-docs/mod.json as a strict schemaVersion 3 manifest', () => {
    const result = validateModManifest(interactiveDocsManifest);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.manifest.schemaVersion).toBe(3);
      expect(result.manifest.id).toBe('interactive-docs');
      expect(result.manifest.overlay?.kind).toBe('dialog');
      expect(result.manifest.overlay?.widthPx).toBe(920);
      expect(result.manifest.overlay?.heightPx).toBe(640);
      expect(result.manifest.paletteCommands?.map((c) => c.id)).toEqual([
        'interactive-docs-open',
        'interactive-docs-tour',
      ]);
    }
  });
});
