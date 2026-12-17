import type { ModGitSlice, ModOddSpecItem } from '../../../lib/mods/modTypes';

export const INTERACTIVE_DOCS_AGENT_NOTES_BUS_KEY = 'interactive-docs.agent-notes';
export const INTERACTIVE_DOCS_GUIDED_TOUR_BUS_KEY = 'interactive-docs.guided-tour';
export const INTERACTIVE_DOCS_DOC_REVISION_BUS_KEY = 'interactive-docs.doc-revision';

export type DocBlockKind =
  | 'heading'
  | 'paragraph'
  | 'checklist'
  | 'code'
  | 'mermaid'
  | 'math'
  | 'quote';

export interface DocChecklistItem {
  checked: boolean;
  text: string;
  indent: number;
  marker: '-' | '*' | '+';
}

export interface DocBlock {
  id: string;
  index: number;
  kind: DocBlockKind;
  raw: string;
  text: string;
  level?: number;
  language?: string;
  items?: DocChecklistItem[];
  startLine: number;
  endLine: number;
}

export type AgentNoteTone = 'info' | 'warn' | 'accent';

export interface AgentDocNote {
  id: string;
  filePath?: string;
  blockIndex?: number;
  matchText?: string;
  tone: AgentNoteTone;
  note: string;
  author: string;
}

export interface GuidedTourStop {
  id: string;
  stepNumber: number;
  title: string;
  filePath: string;
  startLine: number;
  endLine: number;
  rationale: string;
  diffSnippet?: string;
  keyTakeaway: string;
}

export interface ExternalDocRevisionPayload {
  filePath: string;
  content: string;
  revision?: string;
  author?: string;
  updatedAtMs?: number;
}

export interface BlockEditSession {
  filePath: string;
  blockIndex: number;
  originalRaw: string;
  draftRaw: string;
  baseHash: string;
  baseRevision: string | null;
  startedAtMs: number;
}

export interface AgentConflictState {
  filePath: string;
  blockIndex: number;
  baseHash: string;
  latestHash: string;
  latestRevision: string | null;
  latestContent: string;
  proposedContent: string;
  diffText: string;
}

export interface WorkspaceDocEntry {
  path: string;
  title: string;
  group: 'root' | 'odd' | 'docs';
  badge?: string;
}

const HEADING_RE = /^(#{1,6})\s+(.*)$/;
const CHECKLIST_RE = /^(\s*)([-*+])\s+\[([ xX])\]\s*(.*)$/;
const FENCE_OPEN_RE = /^```([a-zA-Z0-9._+-]*)\s*$/;
const FENCE_CLOSE_RE = /^```\s*$/;
const QUOTE_RE = /^>\s?(.*)$/;
const MATH_DELIM_RE = /^\$\$\s*$/;
const SINGLE_LINE_MATH_RE = /^\$\$(.+)\$\$\s*$/;

function normalizeNewlines(input: string): string {
  return input.replace(/\r\n/g, '\n');
}

function normalizePath(value: string): string {
  return value.replace(/\\/g, '/').replace(/^\.\/+/, '').trim();
}

/**
 * Computes a deterministic FNV-1a 32-bit hex content hash for optimistic
 * conflict detection when editing Markdown blocks inline.
 */
export function computeContentHash(content: string): string {
  const normalized = normalizeNewlines(content);
  let hash = 0x811c9dc5;
  for (let i = 0; i < normalized.length; i += 1) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/**
 * Parses a Markdown document into structured blocks (`heading`, `paragraph`,
 * `checklist`, `code`, `mermaid`, `math`, `quote`) with 1-based line spans
 * suitable for double-click inline editing and round-trip reconstruction.
 */
export function parseMarkdownBlocks(markdown: string): DocBlock[] {
  const normalized = normalizeNewlines(markdown);
  if (!normalized.trim()) return [];

  const lines = normalized.split('\n');
  const blocks: DocBlock[] = [];
  let cursor = 0;

  const pushBlock = (
    kind: DocBlockKind,
    rawLines: string[],
    text: string,
    startLine: number,
    endLine: number,
    extra?: Partial<Pick<DocBlock, 'level' | 'language' | 'items'>>
  ) => {
    const index = blocks.length;
    blocks.push({
      id: `block-${index}`,
      index,
      kind,
      raw: rawLines.join('\n'),
      text,
      startLine,
      endLine,
      ...extra,
    });
  };

  while (cursor < lines.length) {
    const line = lines[cursor];
    if (!line.trim()) {
      cursor += 1;
      continue;
    }

    const startLine = cursor + 1;

    // 1. Fenced code / mermaid / math blocks
    const fenceMatch = line.match(FENCE_OPEN_RE);
    if (fenceMatch) {
      const lang = (fenceMatch[1] || '').trim().toLowerCase();
      const rawLines = [line];
      const innerLines: string[] = [];
      cursor += 1;
      while (cursor < lines.length) {
        const current = lines[cursor];
        rawLines.push(current);
        cursor += 1;
        if (FENCE_CLOSE_RE.test(current)) break;
        innerLines.push(current);
      }
      const kind: DocBlockKind =
        lang === 'mermaid'
          ? 'mermaid'
          : lang === 'math' || lang === 'latex' || lang === 'katex'
            ? 'math'
            : 'code';
      pushBlock(kind, rawLines, innerLines.join('\n'), startLine, cursor, {
        language: lang || (kind === 'code' ? 'text' : lang),
      });
      continue;
    }

    // 2. Display math blocks ($$ ... $$)
    const singleMath = line.match(SINGLE_LINE_MATH_RE);
    if (singleMath) {
      pushBlock('math', [line], singleMath[1].trim(), startLine, startLine, { language: 'math' });
      cursor += 1;
      continue;
    }

    if (MATH_DELIM_RE.test(line)) {
      const rawLines = [line];
      const innerLines: string[] = [];
      cursor += 1;
      while (cursor < lines.length) {
        const current = lines[cursor];
        rawLines.push(current);
        cursor += 1;
        if (MATH_DELIM_RE.test(current)) break;
        innerLines.push(current);
      }
      pushBlock('math', rawLines, innerLines.join('\n').trim(), startLine, cursor, {
        language: 'math',
      });
      continue;
    }

    // 3. ATX headings
    const headingMatch = line.match(HEADING_RE);
    if (headingMatch) {
      pushBlock('heading', [line], headingMatch[2].trim(), startLine, startLine, {
        level: headingMatch[1].length,
      });
      cursor += 1;
      continue;
    }

    // 4. Blockquotes
    if (QUOTE_RE.test(line)) {
      const rawLines: string[] = [];
      const textLines: string[] = [];
      while (cursor < lines.length && QUOTE_RE.test(lines[cursor])) {
        const current = lines[cursor];
        rawLines.push(current);
        const match = current.match(QUOTE_RE);
        textLines.push(match ? match[1] : current);
        cursor += 1;
      }
      pushBlock('quote', rawLines, textLines.join('\n').trim(), startLine, cursor);
      continue;
    }

    // 5. Checklists
    if (CHECKLIST_RE.test(line)) {
      const rawLines: string[] = [];
      const items: DocChecklistItem[] = [];
      while (cursor < lines.length && CHECKLIST_RE.test(lines[cursor])) {
        const current = lines[cursor];
        rawLines.push(current);
        const match = current.match(CHECKLIST_RE);
        if (match) {
          items.push({
            indent: match[1].length,
            marker: match[2] as '-' | '*' | '+',
            checked: match[3].toLowerCase() === 'x',
            text: match[4],
          });
        }
        cursor += 1;
      }
      pushBlock(
        'checklist',
        rawLines,
        items.map((item) => item.text).join('\n'),
        startLine,
        cursor,
        { items }
      );
      continue;
    }

    // 6. Paragraphs (consume until blank line or another structured block opener)
    const rawLines: string[] = [];
    while (cursor < lines.length) {
      const current = lines[cursor];
      if (!current.trim()) break;
      if (
        rawLines.length > 0 &&
        (FENCE_OPEN_RE.test(current) ||
          MATH_DELIM_RE.test(current) ||
          SINGLE_LINE_MATH_RE.test(current) ||
          HEADING_RE.test(current) ||
          QUOTE_RE.test(current) ||
          CHECKLIST_RE.test(current))
      ) {
        break;
      }
      rawLines.push(current);
      cursor += 1;
    }
    pushBlock('paragraph', rawLines, rawLines.join('\n'), startLine, cursor);
  }

  return blocks;
}

/**
 * Reconstructs clean Markdown from structured blocks.
 */
export function reconstructMarkdown(blocks: readonly DocBlock[]): string {
  if (blocks.length === 0) return '';
  return blocks
    .map((block) => block.raw)
    .filter((raw) => raw.length > 0)
    .join('\n\n');
}

/**
 * Replaces a single block's raw Markdown and returns the reconstructed document.
 */
export function replaceBlockInMarkdown(
  markdown: string,
  blockIndex: number,
  nextRaw: string
): string {
  const blocks = parseMarkdownBlocks(markdown);
  if (blockIndex < 0 || blockIndex >= blocks.length) return markdown;
  const trimmed = normalizeNewlines(nextRaw).trimEnd();
  const nextBlocks = blocks
    .map((block, idx) => (idx === blockIndex ? { ...block, raw: trimmed } : block))
    .filter((block) => block.raw.trim().length > 0);
  return reconstructMarkdown(nextBlocks);
}

/**
 * Toggles a single checkbox item inside a checklist block and returns the reconstructed Markdown.
 */
export function toggleChecklistItemInMarkdown(
  markdown: string,
  blockIndex: number,
  itemIndex: number
): string {
  const blocks = parseMarkdownBlocks(markdown);
  const target = blocks[blockIndex];
  if (!target || target.kind !== 'checklist' || !target.items) return markdown;
  if (itemIndex < 0 || itemIndex >= target.items.length) return markdown;

  const updatedLines = target.items.map((item, idx) => {
    const checked = idx === itemIndex ? !item.checked : item.checked;
    const prefix = ' '.repeat(item.indent);
    return `${prefix}${item.marker} [${checked ? 'x' : ' '}] ${item.text}`;
  });
  return replaceBlockInMarkdown(markdown, blockIndex, updatedLines.join('\n'));
}

/**
 * Builds a concise line-by-line unified diff between the latest agent version
 * and the user's proposed local edit.
 */
export function buildSimpleLineDiff(latestContent: string, proposedContent: string): string {
  const oldLines = normalizeNewlines(latestContent).split('\n');
  const newLines = normalizeNewlines(proposedContent).split('\n');
  const maxLen = Math.max(oldLines.length, newLines.length);
  const diffLines: string[] = ['--- agent-version', '+++ local-edit'];

  for (let i = 0; i < maxLen; i += 1) {
    const oldLine = oldLines[i];
    const newLine = newLines[i];
    if (oldLine === newLine) {
      if (oldLine !== undefined) diffLines.push(`  ${oldLine}`);
      continue;
    }
    if (oldLine !== undefined) diffLines.push(`- ${oldLine}`);
    if (newLine !== undefined) diffLines.push(`+ ${newLine}`);
  }
  return diffLines.join('\n');
}

/**
 * Checks whether the underlying document was modified externally (e.g., by an
 * autonomous agent) after the user entered inline block edit mode.
 * Returns null if safe to save, or an AgentConflictState describing the conflict.
 */
export function detectAgentConflict(params: {
  filePath: string;
  blockIndex: number;
  baseHash: string;
  baseRevision?: string | null;
  latestContent: string;
  latestRevision?: string | null;
  proposedContent: string;
}): AgentConflictState | null {
  const latestHash = computeContentHash(params.latestContent);
  const hashChanged = latestHash !== params.baseHash;
  const revisionChanged =
    Boolean(params.baseRevision) &&
    Boolean(params.latestRevision) &&
    params.baseRevision !== params.latestRevision;

  if (!hashChanged && !revisionChanged) {
    return null;
  }

  return {
    filePath: params.filePath,
    blockIndex: params.blockIndex,
    baseHash: params.baseHash,
    latestHash,
    latestRevision: params.latestRevision ?? null,
    latestContent: params.latestContent,
    proposedContent: params.proposedContent,
    diffText: buildSimpleLineDiff(params.latestContent, params.proposedContent),
  };
}

/**
 * Validates and normalizes agent-driven notes from `extensionSharedBus`
 * key `'interactive-docs.agent-notes'`.
 */
export function hydrateAgentNotes(raw: unknown): AgentDocNote[] {
  if (!Array.isArray(raw)) return [];
  const notes: AgentDocNote[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const entry = raw[i];
    if (!entry || typeof entry !== 'object') continue;
    const rec = entry as Record<string, unknown>;
    const note = typeof rec.note === 'string' ? rec.note.trim() : '';
    if (!note) continue;
    const tone: AgentNoteTone =
      rec.tone === 'warn' || rec.tone === 'accent' || rec.tone === 'info' ? rec.tone : 'info';
    const id = typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : `agent-note-${i}`;
    const author =
      typeof rec.author === 'string' && rec.author.trim() ? rec.author.trim() : 'Agent';
    const blockIndex =
      typeof rec.blockIndex === 'number' && Number.isInteger(rec.blockIndex) && rec.blockIndex >= 0
        ? rec.blockIndex
        : undefined;
    const matchText =
      typeof rec.matchText === 'string' && rec.matchText.trim() ? rec.matchText.trim() : undefined;
    const filePath =
      typeof rec.filePath === 'string' && rec.filePath.trim()
        ? normalizePath(rec.filePath)
        : undefined;
    notes.push({
      id,
      tone,
      note,
      author,
      ...(filePath ? { filePath } : {}),
      ...(blockIndex !== undefined ? { blockIndex } : {}),
      ...(matchText ? { matchText } : {}),
    });
  }
  return notes;
}

/**
 * Returns agent notes targeting a specific parsed block (by blockIndex or matchText).
 */
export function matchNotesForBlock(
  notes: readonly AgentDocNote[],
  block: DocBlock,
  activeFilePath?: string | null
): AgentDocNote[] {
  const normalizedActive = activeFilePath ? normalizePath(activeFilePath) : null;
  const haystacks = [block.raw.toLowerCase(), block.text.toLowerCase()];

  return notes.filter((note) => {
    if (note.filePath && normalizedActive && note.filePath !== normalizedActive) {
      return false;
    }
    if (note.blockIndex !== undefined && note.blockIndex === block.index) {
      return true;
    }
    if (note.matchText) {
      const needle = note.matchText.toLowerCase();
      return haystacks.some((h) => h.includes(needle));
    }
    return false;
  });
}

/**
 * Validates and normalizes an external document revision update published on
 * `extensionSharedBus` key `'interactive-docs.doc-revision'`.
 */
export function hydrateExternalDocRevision(raw: unknown): ExternalDocRevisionPayload | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Record<string, unknown>;
  if (typeof rec.filePath !== 'string' || !rec.filePath.trim()) return null;
  if (typeof rec.content !== 'string') return null;
  return {
    filePath: normalizePath(rec.filePath),
    content: rec.content,
    ...(typeof rec.revision === 'string' ? { revision: rec.revision } : {}),
    ...(typeof rec.author === 'string' ? { author: rec.author } : {}),
    ...(typeof rec.updatedAtMs === 'number' ? { updatedAtMs: rec.updatedAtMs } : {}),
  };
}

/**
 * Validates and normalizes Guided Code Tour stops from `extensionSharedBus`
 * key `'interactive-docs.guided-tour'`.
 */
export function hydrateGuidedTour(raw: unknown): GuidedTourStop[] {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && Array.isArray((raw as { stops?: unknown }).stops)
      ? (raw as { stops: unknown[] }).stops
      : null;
  if (!list) return [];

  const stops: GuidedTourStop[] = [];
  for (let i = 0; i < list.length; i += 1) {
    const entry = list[i];
    if (!entry || typeof entry !== 'object') continue;
    const rec = entry as Record<string, unknown>;
    const title = typeof rec.title === 'string' ? rec.title.trim() : '';
    const filePath = typeof rec.filePath === 'string' ? normalizePath(rec.filePath) : '';
    if (!title || !filePath) continue;

    const startLine =
      typeof rec.startLine === 'number' && Number.isFinite(rec.startLine) && rec.startLine >= 1
        ? Math.floor(rec.startLine)
        : 1;
    const endLine =
      typeof rec.endLine === 'number' && Number.isFinite(rec.endLine) && rec.endLine >= startLine
        ? Math.floor(rec.endLine)
        : startLine;
    const rationale =
      typeof rec.rationale === 'string' && rec.rationale.trim()
        ? rec.rationale.trim()
        : 'Inspect this change in context.';
    const keyTakeaway =
      typeof rec.keyTakeaway === 'string' && rec.keyTakeaway.trim()
        ? rec.keyTakeaway.trim()
        : title;
    const diffSnippet =
      typeof rec.diffSnippet === 'string' && rec.diffSnippet.trim()
        ? rec.diffSnippet
        : undefined;
    const stepNumber =
      typeof rec.stepNumber === 'number' && Number.isInteger(rec.stepNumber) && rec.stepNumber >= 1
        ? rec.stepNumber
        : stops.length + 1;
    const id = typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : `tour-stop-${i + 1}`;

    stops.push({
      id,
      stepNumber,
      title,
      filePath,
      startLine,
      endLine,
      rationale,
      ...(diffSnippet ? { diffSnippet } : {}),
      keyTakeaway,
    });
  }

  return stops.map((stop, idx) => ({ ...stop, stepNumber: idx + 1 }));
}

function describeGitStatus(status: string): string {
  const code = status.trim().toUpperCase();
  if (code.includes('A') || code === '??') return 'Added module';
  if (code.includes('D')) return 'Removed code';
  if (code.includes('R')) return 'Renamed file';
  return 'Modified implementation';
}

/**
 * Builds a structured stop-by-stop Guided Code Tour directly from active Git
 * branch diffs (and ODD specs as fallback) when no explicit tour is published on the bus.
 */
export function buildGuidedTourFromGitSlice(
  git: ModGitSlice | null | undefined,
  oddSpecs?: readonly ModOddSpecItem[]
): GuidedTourStop[] {
  const files = git?.modifiedFiles ?? [];
  if (files.length > 0) {
    const branchLabel = git?.branch?.trim() || 'current branch';
    return files.slice(0, 12).map((file, idx) => {
      const normalizedFile = normalizePath(file.path);
      const basename = normalizedFile.split('/').pop() || normalizedFile;
      const ins = typeof file.insertions === 'number' ? file.insertions : 0;
      const del = typeof file.deletions === 'number' ? file.deletions : 0;
      const statusLabel = describeGitStatus(file.status);
      const spanEnd = Math.max(1, Math.min(240, ins > 0 ? ins : 24));
      const diffLines = [
        `@@ -1,${Math.max(1, del)} +1,${Math.max(1, ins || 12)} @@ ${normalizedFile}`,
        `+ ${statusLabel} on ${branchLabel} (+${ins} / -${del})`,
      ];
      return {
        id: `git-stop-${idx + 1}-${basename}`,
        stepNumber: idx + 1,
        title: `${statusLabel}: ${basename}`,
        filePath: normalizedFile,
        startLine: 1,
        endLine: spanEnd,
        rationale: `${normalizedFile} changed (${file.status || 'M'}) on ${branchLabel} with +${ins} / -${del} lines. Review its public contract and callers in order.`,
        diffSnippet: diffLines.join('\n'),
        keyTakeaway:
          ins > del
            ? `Net +${ins - del} lines introduced in ${basename}`
            : `Refactored ${basename} (+${ins} / -${del})`,
      };
    });
  }

  if (oddSpecs && oddSpecs.length > 0) {
    return oddSpecs.slice(0, 6).map((spec, idx) => ({
      id: `odd-stop-${idx + 1}-${spec.slug}`,
      stepNumber: idx + 1,
      title: spec.title,
      filePath: normalizePath(spec.relativePath),
      startLine: 1,
      endLine: 40,
      rationale: `Active ODD specification (${spec.completedTasks}/${spec.totalTasks} tasks completed, ${spec.progressPct}%).`,
      keyTakeaway:
        spec.pendingTasks > 0
          ? `${spec.pendingTasks} remaining task${spec.pendingTasks === 1 ? '' : 's'} in ${spec.slug}`
          : `All ${spec.totalTasks} tasks completed in ${spec.slug}`,
    }));
  }

  return [];
}

/**
 * Discovers workspace Markdown docs (`README.md`, `odd/tasks/*.md`, `docs/*.md`)
 * and merges them with ODD specs in deterministic display order.
 */
export function discoverWorkspaceDocs(
  workspaceFiles: readonly string[],
  oddSpecs: readonly ModOddSpecItem[]
): WorkspaceDocEntry[] {
  const seen = new Set<string>();
  const rootDocs: WorkspaceDocEntry[] = [];
  const oddDocs: WorkspaceDocEntry[] = [];
  const generalDocs: WorkspaceDocEntry[] = [];

  const addEntry = (entry: WorkspaceDocEntry) => {
    const key = normalizePath(entry.path);
    if (!key || seen.has(key)) return;
    seen.add(key);
    const normalized = { ...entry, path: key };
    if (normalized.group === 'root') rootDocs.push(normalized);
    else if (normalized.group === 'odd') oddDocs.push(normalized);
    else generalDocs.push(normalized);
  };

  for (const spec of oddSpecs) {
    const rel = normalizePath(spec.relativePath);
    if (!rel.toLowerCase().endsWith('.md')) continue;
    addEntry({
      path: rel,
      title: spec.title || rel.split('/').pop() || rel,
      group: 'odd',
      badge: `${spec.completedTasks}/${spec.totalTasks}`,
    });
  }

  for (const rawFile of workspaceFiles) {
    const rel = normalizePath(rawFile);
    if (!rel.toLowerCase().endsWith('.md')) continue;
    if (/^readme\.md$/i.test(rel)) {
      addEntry({ path: rel, title: rel, group: 'root', badge: 'README' });
    } else if (/^odd\/tasks\/[^/]+\.md$/i.test(rel)) {
      const name = rel.split('/').pop() || rel;
      addEntry({ path: rel, title: name.replace(/\.md$/i, ''), group: 'odd', badge: 'ODD' });
    } else if (/^docs\/.+\.md$/i.test(rel)) {
      const name = rel.slice('docs/'.length);
      addEntry({ path: rel, title: name, group: 'docs', badge: 'Doc' });
    }
  }

  rootDocs.sort((a, b) => a.path.localeCompare(b.path));
  oddDocs.sort((a, b) => a.path.localeCompare(b.path));
  generalDocs.sort((a, b) => a.path.localeCompare(b.path));

  return [...rootDocs, ...oddDocs, ...generalDocs];
}

export function buildAskAgentAboutStopPrompt(stop: GuidedTourStop, totalStops: number): string {
  return [
    `Explain Guided Tour stop ${stop.stepNumber}/${totalStops}: "${stop.title}"`,
    `File: ${stop.filePath}:${stop.startLine}-${stop.endLine}`,
    `Key takeaway: ${stop.keyTakeaway}`,
    `Please walk me through the edge cases, invariants, and callers affected by this change.`,
  ].join('\n');
}

export function buildAskAgentRefineSectionPrompt(filePath: string, block: DocBlock): string {
  return [
    `Refine section in ${filePath} (lines ${block.startLine}-${block.endLine}):`,
    '```markdown',
    block.raw,
    '```',
    'Improve clarity, precision, and technical accuracy while preserving structure.',
  ].join('\n');
}

export const FALLBACK_WELCOME_DOC_PATH = 'README.md';
export const FALLBACK_WELCOME_DOC_CONTENT = [
  '# Interactive Docs & Guided Code Tour',
  '',
  'Double-click any Markdown block to edit inline with automatic agent-conflict protection.',
  '',
  '- [x] Structured Markdown blocks with round-trip editing',
  '- [x] Agent highlight callouts synced over the shared extension bus',
  '- [ ] Switch to Guided Tour to step through branch diffs stop by stop',
  '',
  '```mermaid',
  'flowchart LR',
  '  Spec[ODD Spec] --> Edit[Inline Block Edit]',
  '  Edit --> Guard[Conflict Guard]',
  '  Guard --> Tour[Guided Code Tour]',
  '```',
  '',
  '$$',
  '\\text{save}(b, h_0) = \\text{hash}(D_{\\text{disk}}) \\equiv h_0',
  '$$',
  '',
  '> Tip: Press Left/Right arrows in Guided Tour to step through every diff stop.',
].join('\n');
