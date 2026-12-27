import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Circle,
  Edit3,
  GitBranch,
  LayoutGrid,
  Maximize2,
  Minus,
  Play,
  Plus,
  RefreshCw,
  Save,
  Sparkles,
  X,
} from 'lucide-react';
import { scanOddSpecs, type OddSpecItemDto } from '../../lib/ipc/oddTracker';
import {
  ensureFilesResource,
  listFilesDirectory,
  readFilesText,
  saveFilesText,
} from '../../lib/ipc/files';
import { isTauriEnvironment } from '../../lib/ipc';
import { useModHostSlice } from '../../lib/mods/useModHostSlice';
import {
  openLayoutsSettings,
  SELECT_LAYOUT_SPEC_EVENT,
  type LayoutBandBaseProps,
  type SelectLayoutSpecDetail,
} from './layoutComposerTypes';
import './plan-dag-surface.css';

export interface PlanDagSurfaceProps extends LayoutBandBaseProps {
  orientation?: 'top' | 'side';
}

export type PlanDagNodeTone = 'completed' | 'in_progress' | 'planned';

export interface PlanDagNode {
  id: string;
  slug: string;
  title: string;
  relativePath: string;
  tone: PlanDagNodeTone;
  completedTasks: number;
  totalTasks: number;
  moduleLabel: string | null;
  x: number;
  y: number;
  width: number;
  height: number;
  spec: OddSpecItemDto;
}

export interface PlanDagEdge {
  id: string;
  fromId: string;
  toId: string;
  kind: 'dependency' | 'phase';
}

export interface PlanDagGraph {
  nodes: PlanDagNode[];
  edges: PlanDagEdge[];
  width: number;
  height: number;
}

interface EditableFileHandle {
  workspaceId: string;
  resourceId: string;
  entryId: string;
  revision: string;
}

type MarkdownBlock =
  | { kind: 'h1' | 'h2' | 'h3' | 'p' | 'quote'; text: string }
  | { kind: 'check'; done: boolean; text: string }
  | { kind: 'list'; items: string[] }
  | { kind: 'code'; lang: string; code: string };

const NODE_W_TOP = 196;
const NODE_W_SIDE = 228;
const NODE_H = 68;
const COL_GAP = 56;
const ROW_GAP_TOP = 22;
const ROW_GAP_SIDE = 30;
const PAD_TOP = 24;
const PAD_SIDE = 20;
const MIN_ZOOM = 0.5;
const MAX_ZOOM = 2.0;
const ZOOM_STEP = 0.2;

const TONE_STATE_LABEL: Record<PlanDagNodeTone, string> = {
  completed: 'done',
  in_progress: 'active',
  planned: 'next',
};

export function mapSpecTone(spec: OddSpecItemDto): PlanDagNodeTone {
  if (spec.status === 'completed' || (spec.totalTasks > 0 && spec.completedTasks >= spec.totalTasks)) {
    return 'completed';
  }
  if (spec.status === 'in-progress' || spec.completedTasks > 0) return 'in_progress';
  return 'planned';
}

function truncateText(text: string, maxChars: number): string {
  const trimmed = text.trim();
  return trimmed.length <= maxChars ? trimmed : `${trimmed.slice(0, Math.max(1, maxChars - 1))}…`;
}

/** Builds a layered horizontal (top) or vertical rail (side) DAG layout from ODD specs. */
export function buildPlanDagLayout(
  specs: readonly OddSpecItemDto[],
  orientation: 'top' | 'side' = 'top'
): PlanDagGraph {
  if (specs.length === 0) {
    return { nodes: [], edges: [], width: orientation === 'side' ? 268 : 420, height: 180 };
  }

  const bySlug = new Map(specs.map((s) => [s.slug, s]));
  const edges: PlanDagEdge[] = [];
  const seen = new Set<string>();
  const addEdge = (fromId: string, toId: string, kind: 'dependency' | 'phase') => {
    if (fromId === toId || !bySlug.has(fromId) || !bySlug.has(toId)) return;
    const key = `${fromId}->${toId}`;
    if (seen.has(key)) return;
    seen.add(key);
    edges.push({ id: key, fromId, toId, kind });
  };

  for (const spec of specs) {
    for (const dep of spec.supersedes ?? []) addEdge(dep, spec.slug, 'dependency');
    for (const dep of spec.fixes ?? []) addEdge(dep, spec.slug, 'dependency');
    for (const next of spec.supersededBy ?? []) addEdge(spec.slug, next, 'dependency');
  }

  const colBySlug = new Map<string, number>();
  const hasExplicitDeps = edges.length > 0;
  if (hasExplicitDeps) {
    const incoming = new Map<string, string[]>(specs.map((s) => [s.slug, []]));
    for (const e of edges) incoming.get(e.toId)?.push(e.fromId);
    const visiting = new Set<string>();
    const computeCol = (slug: string): number => {
      const cached = colBySlug.get(slug);
      if (cached !== undefined) return cached;
      if (visiting.has(slug)) return 0;
      visiting.add(slug);
      const parents = incoming.get(slug) ?? [];
      const col = parents.length === 0 ? 0 : Math.max(...parents.map((p) => computeCol(p) + 1));
      visiting.delete(slug);
      colBySlug.set(slug, col);
      return col;
    };
    for (const s of specs) computeCol(s.slug);
  } else {
    const toneCol: Record<PlanDagNodeTone, number> = { completed: 0, in_progress: 1, planned: 2 };
    for (const s of specs) colBySlug.set(s.slug, toneCol[mapSpecTone(s)]);
  }

  const usedCols = Array.from(new Set(colBySlug.values())).sort((a, b) => a - b);
  const compactIdx = new Map(usedCols.map((c, idx) => [c, idx]));
  const columns: OddSpecItemDto[][] = usedCols.map(() => []);
  for (const s of specs) columns[compactIdx.get(colBySlug.get(s.slug) ?? 0) ?? 0].push(s);

  const nodes: PlanDagNode[] = [];
  if (orientation === 'side') {
    const ordered = columns.flat();
    if (!hasExplicitDeps && ordered.length > 1) {
      for (let i = 0; i < ordered.length - 1; i += 1) {
        addEdge(ordered[i].slug, ordered[i + 1].slug, 'phase');
      }
    }
    ordered.forEach((spec, idx) => {
      nodes.push({
        id: spec.slug,
        slug: spec.slug,
        title: spec.title,
        relativePath: spec.relativePath,
        tone: mapSpecTone(spec),
        completedTasks: spec.completedTasks,
        totalTasks: spec.totalTasks,
        moduleLabel: spec.module ?? null,
        x: PAD_SIDE,
        y: PAD_SIDE + idx * (NODE_H + ROW_GAP_SIDE),
        width: NODE_W_SIDE,
        height: NODE_H,
        spec,
      });
    });
    const width = Math.max(268, PAD_SIDE * 2 + NODE_W_SIDE);
    const height = Math.max(
      200,
      PAD_SIDE * 2 + ordered.length * NODE_H + Math.max(0, ordered.length - 1) * ROW_GAP_SIDE
    );
    return { nodes, edges, width, height };
  }

  if (!hasExplicitDeps && columns.length > 1) {
    for (let c = 0; c < columns.length - 1; c += 1) {
      if (columns[c][0] && columns[c + 1][0]) addEdge(columns[c][0].slug, columns[c + 1][0].slug, 'phase');
    }
  }

  let maxRows = 1;
  columns.forEach((colSpecs, colIdx) => {
    maxRows = Math.max(maxRows, colSpecs.length);
    colSpecs.forEach((spec, rowIdx) => {
      nodes.push({
        id: spec.slug,
        slug: spec.slug,
        title: spec.title,
        relativePath: spec.relativePath,
        tone: mapSpecTone(spec),
        completedTasks: spec.completedTasks,
        totalTasks: spec.totalTasks,
        moduleLabel: spec.module ?? null,
        x: PAD_TOP + colIdx * (NODE_W_TOP + COL_GAP),
        y: PAD_TOP + rowIdx * (NODE_H + ROW_GAP_TOP),
        width: NODE_W_TOP,
        height: NODE_H,
        spec,
      });
    });
  });

  const width = Math.max(420, PAD_TOP * 2 + columns.length * NODE_W_TOP + Math.max(0, columns.length - 1) * COL_GAP);
  const height = Math.max(180, PAD_TOP * 2 + maxRows * NODE_H + Math.max(0, maxRows - 1) * ROW_GAP_TOP);
  return { nodes, edges, width, height };
}

function buildEdgePath(from: PlanDagNode, to: PlanDagNode, orientation: 'top' | 'side'): string {
  if (orientation === 'side') {
    const x1 = from.x + from.width / 2;
    const y1 = from.y + from.height;
    const x2 = to.x + to.width / 2;
    const y2 = to.y;
    const dist = Math.abs(y2 - y1);
    if (dist > NODE_H + ROW_GAP_SIDE * 1.5) {
      const arcX = Math.max(x1, x2) + from.width / 2 + 18;
      return `M ${x1} ${y1} C ${arcX} ${y1 + 16}, ${arcX} ${y2 - 16}, ${x2} ${y2}`;
    }
    const ctrl = Math.max(18, dist * 0.48);
    return `M ${x1} ${y1} C ${x1} ${y1 + ctrl}, ${x2} ${y2 - ctrl}, ${x2} ${y2}`;
  }
  const x1 = from.x + from.width;
  const y1 = from.y + from.height / 2;
  const x2 = to.x;
  const y2 = to.y + to.height / 2;
  const ctrl = Math.max(24, Math.abs(x2 - x1) * 0.46);
  return `M ${x1} ${y1} C ${x1 + ctrl} ${y1}, ${x2 - ctrl} ${y2}, ${x2} ${y2}`;
}

function synthesizeSpecMarkdown(spec: OddSpecItemDto): string {
  const lines = [`# ${spec.title}`, ''];
  if (spec.objective) lines.push(spec.objective, '');
  lines.push(`Status: \`${spec.status}\` · Progress: **${spec.completedTasks}/${spec.totalTasks}**`, '');
  if (spec.tasks.length > 0) {
    lines.push('## Tasks', '');
    for (const t of spec.tasks) {
      const ref = t.specs.length > 0 ? ` (${t.specs.join(', ')})` : '';
      lines.push(`- [${t.completed ? 'x' : ' '}] **${t.id}**${ref}: ${t.description}`);
    }
  }
  return lines.join('\n');
}

function renderInlineMarkdown(text: string): React.ReactNode[] {
  const tokens: React.ReactNode[] = [];
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let k = 0;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) tokens.push(text.slice(lastIndex, match.index));
    const raw = match[0];
    if (raw.startsWith('**')) {
      tokens.push(<strong key={`b-${k++}`} className="pds-md__strong">{raw.slice(2, -2)}</strong>);
    } else if (raw.startsWith('`')) {
      tokens.push(<code key={`c-${k++}`} className="pds-md__code">{raw.slice(1, -1)}</code>);
    } else {
      tokens.push(<em key={`i-${k++}`} className="pds-md__em">{raw.slice(1, -1)}</em>);
    }
    lastIndex = match.index + raw.length;
  }
  if (lastIndex < text.length) tokens.push(text.slice(lastIndex));
  return tokens;
}

function parseMermaidPreviewTokens(code: string): string[] {
  const nodes: string[] = [];
  const seen = new Set<string>();
  for (const line of code.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || /^(?:graph|flowchart|sequenceDiagram|stateDiagram|classDiagram|erDiagram)\b/i.test(trimmed)) {
      continue;
    }
    for (const part of trimmed.split(/-->|->|==>|-.->|---/)) {
      const cleaned = part
        .replace(/\|[^|]*\|/g, '')
        .replace(/^[^a-zA-Z0-9]*([a-zA-Z0-9_-]+)\s*[\[(]([^\])]+)[\])].*$/, '$2')
        .trim();
      if (cleaned && !seen.has(cleaned) && nodes.length < 8) {
        seen.add(cleaned);
        nodes.push(cleaned);
      }
    }
  }
  return nodes;
}

function parseMarkdownBlocks(markdown: string): MarkdownBlock[] {
  const lines = markdown.split(/\r?\n/);
  const blocks: MarkdownBlock[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed) { i += 1; continue; }
    if (trimmed.startsWith('```')) {
      const lang = trimmed.slice(3).trim().toLowerCase();
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push({ kind: 'code', lang, code: codeLines.join('\n') });
      continue;
    }
    if (trimmed.startsWith('### ')) { blocks.push({ kind: 'h3', text: trimmed.slice(4) }); i += 1; continue; }
    if (trimmed.startsWith('## ')) { blocks.push({ kind: 'h2', text: trimmed.slice(3) }); i += 1; continue; }
    if (trimmed.startsWith('# ')) { blocks.push({ kind: 'h1', text: trimmed.slice(2) }); i += 1; continue; }
    if (/^\s*-\s*\[[xX]\]\s+/.test(line)) {
      blocks.push({ kind: 'check', done: true, text: line.replace(/^\s*-\s*\[[xX]\]\s+/, '') });
      i += 1;
      continue;
    }
    if (/^\s*-\s*\[\s\]\s+/.test(line)) {
      blocks.push({ kind: 'check', done: false, text: line.replace(/^\s*-\s*\[\s\]\s+/, '') });
      i += 1;
      continue;
    }
    if (trimmed.startsWith('> ')) { blocks.push({ kind: 'quote', text: trimmed.slice(2) }); i += 1; continue; }
    if (/^\s*(?:[-*]|\d+\.)\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*(?:[-*]|\d+\.)\s+/.test(lines[i]) && !/^\s*-\s*\[[ xX]\]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*(?:[-*]|\d+\.)\s+/, ''));
        i += 1;
      }
      blocks.push({ kind: 'list', items });
      continue;
    }
    blocks.push({ kind: 'p', text: trimmed });
    i += 1;
  }
  return blocks;
}

async function resolveEditableSpecFile(
  workspaceId: string,
  relativePath: string
): Promise<{ text: string; handle: EditableFileHandle } | null> {
  if (!workspaceId || !isTauriEnvironment()) return null;
  const cleaned = relativePath.replace(/\\/g, '/').replace(/^\/+/, '').trim();
  if (!cleaned || cleaned.includes('..')) return null;
  const segments = cleaned.split('/').filter(Boolean);
  if (segments.length === 0) return null;

  const resource = await ensureFilesResource(workspaceId);
  let parentId = resource.root.entryId;
  let targetEntryId: string | null = null;
  for (let i = 0; i < segments.length; i += 1) {
    const isLast = i === segments.length - 1;
    const dirRes = await listFilesDirectory(workspaceId, resource.resourceId, parentId);
    const match = (dirRes.entries ?? []).find(
      (entry) => entry.displayName === segments[i] && (isLast ? entry.kind === 'file' : entry.kind === 'directory')
    );
    if (!match) return null;
    if (isLast) targetEntryId = match.entryId;
    else parentId = match.entryId;
  }
  if (!targetEntryId) return null;
  const textRes = await readFilesText(workspaceId, resource.resourceId, targetEntryId);
  return {
    text: textRes.text ?? '',
    handle: { workspaceId, resourceId: resource.resourceId, entryId: targetEntryId, revision: textRes.revision ?? '' },
  };
}

const FormattedMarkdownView: React.FC<{ markdown: string }> = ({ markdown }) => {
  const blocks = useMemo(() => parseMarkdownBlocks(markdown), [markdown]);
  return (
    <div className="pds-md" data-testid="plan-dag-markdown">
      {blocks.map((block, idx) => {
        if (block.kind === 'h1') return <h2 key={idx} className="pds-md__h1">{renderInlineMarkdown(block.text)}</h2>;
        if (block.kind === 'h2') return <h3 key={idx} className="pds-md__h2">{renderInlineMarkdown(block.text)}</h3>;
        if (block.kind === 'h3') return <h4 key={idx} className="pds-md__h3">{renderInlineMarkdown(block.text)}</h4>;
        if (block.kind === 'quote') return <blockquote key={idx} className="pds-md__quote">{renderInlineMarkdown(block.text)}</blockquote>;
        if (block.kind === 'check') {
          return (
            <div key={idx} className={`pds-md__check${block.done ? ' pds-md__check--done' : ''}`}>
              <span className="pds-md__check-icon" aria-hidden="true">
                {block.done ? <Check size={14} strokeWidth={1.5} /> : <Circle size={14} strokeWidth={1.5} />}
              </span>
              <span className="pds-md__check-text">{renderInlineMarkdown(block.text)}</span>
              <span className={`pds-status-tag${block.done ? ' pds-status-tag--pass' : ''}`}>
                {block.done ? 'pass' : 'next'}
              </span>
            </div>
          );
        }
        if (block.kind === 'list') {
          return (
            <ul key={idx} className="pds-md__list">
              {block.items.map((item, j) => <li key={j}>{renderInlineMarkdown(item)}</li>)}
            </ul>
          );
        }
        if (block.kind === 'code') {
          if (block.lang === 'mermaid') {
            const tokens = parseMermaidPreviewTokens(block.code);
            return (
              <div key={idx} className="pds-mermaid" data-testid="plan-dag-mermaid">
                <div className="pds-mermaid__head">
                  <span>Mermaid diagram</span>
                  <span>{tokens.length} nodes</span>
                </div>
                {tokens.length > 0 && (
                  <div className="pds-mermaid__flow">
                    {tokens.map((tok, tIdx) => (
                      <React.Fragment key={`${tok}-${tIdx}`}>
                        <span className="pds-mermaid__node">{tok}</span>
                        {tIdx < tokens.length - 1 && <span className="pds-mermaid__arrow" aria-hidden="true">→</span>}
                      </React.Fragment>
                    ))}
                  </div>
                )}
                <pre className="pds-md__pre"><code>{block.code}</code></pre>
              </div>
            );
          }
          return <pre key={idx} className="pds-md__pre"><code>{block.code}</code></pre>;
        }
        return <p key={idx} className="pds-md__p">{renderInlineMarkdown(block.text)}</p>;
      })}
    </div>
  );
};

export const PlanDagSurface: React.FC<PlanDagSurfaceProps> = ({
  orientation = 'top',
  workspaces,
  selectedWorkspaceId,
}) => {
  const activeWorkspace = useMemo(
    () => workspaces.find((ws) => ws.id === selectedWorkspaceId) ?? workspaces[0] ?? null,
    [workspaces, selectedWorkspaceId]
  );
  const liveOddSpecs = useModHostSlice('oddSpecs');

  const [scannedSpecs, setScannedSpecs] = useState<OddSpecItemDto[]>([]);
  const [loadingSpecs, setLoadingSpecs] = useState(false);
  const [selectedSlug, setSelectedSlug] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [isPanning, setIsPanning] = useState(false);
  const panOriginRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);

  const [markdown, setMarkdown] = useState('');
  const [draftMarkdown, setDraftMarkdown] = useState('');
  const [isEditing, setIsEditing] = useState(false);
  const [loadingDoc, setLoadingDoc] = useState(false);
  const [savingDoc, setSavingDoc] = useState(false);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const fileHandleRef = useRef<EditableFileHandle | null>(null);

  const loadSpecs = useCallback(async () => {
    setLoadingSpecs(true);
    try {
      const snapshot = await scanOddSpecs(activeWorkspace?.id ?? null);
      setScannedSpecs(snapshot.specs ?? []);
    } catch (err) {
      console.warn('[PlanDagSurface] Failed to scan ODD specs:', err);
      setScannedSpecs([]);
    } finally {
      setLoadingSpecs(false);
    }
  }, [activeWorkspace?.id]);

  useEffect(() => { void loadSpecs(); }, [loadSpecs]);

  const specs = useMemo<OddSpecItemDto[]>(() => {
    if (scannedSpecs.length > 0) return scannedSpecs;
    return liveOddSpecs.map((item) => {
      const completed = item.completedTasks ?? 0;
      const total = item.totalTasks ?? 0;
      const status: OddSpecItemDto['status'] =
        total > 0 && completed >= total ? 'completed' : completed > 0 ? 'in-progress' : 'pending';
      return {
        slug: item.slug,
        title: item.title,
        objective: null,
        tier: 'public',
        relativePath: item.relativePath,
        status,
        module: null,
        specsCount: 0,
        totalTasks: total,
        completedTasks: completed,
        pendingTasks: Math.max(0, total - completed),
        progressPct: total > 0 ? Math.round((completed / total) * 100) : 0,
        modifiedAtUnixMs: 0,
        tasks: [],
      };
    });
  }, [scannedSpecs, liveOddSpecs]);

  const graph = useMemo(() => buildPlanDagLayout(specs, orientation), [specs, orientation]);

  useEffect(() => {
    if (specs.length === 0) { setSelectedSlug(null); return; }
    if (selectedSlug && specs.some((s) => s.slug === selectedSlug)) return;
    const preferred =
      specs.find((s) => mapSpecTone(s) === 'in_progress') ??
      specs.find((s) => mapSpecTone(s) === 'planned') ??
      specs[0];
    setSelectedSlug(preferred.slug);
  }, [specs, selectedSlug]);

  const selectedSpec = useMemo(() => specs.find((s) => s.slug === selectedSlug) ?? null, [specs, selectedSlug]);

  useEffect(() => {
    if (!selectedSpec) {
      setMarkdown('');
      setDraftMarkdown('');
      setIsEditing(false);
      fileHandleRef.current = null;
      return;
    }
    let cancelled = false;
    setLoadingDoc(true);
    setIsEditing(false);
    setStatusNotice(null);
    fileHandleRef.current = null;

    const loadDoc = async () => {
      if (activeWorkspace?.id && selectedSpec.relativePath) {
        try {
          const loaded = await resolveEditableSpecFile(activeWorkspace.id, selectedSpec.relativePath);
          if (!cancelled && loaded) {
            fileHandleRef.current = loaded.handle;
            setMarkdown(loaded.text);
            setDraftMarkdown(loaded.text);
            setLoadingDoc(false);
            return;
          }
        } catch (err) {
          console.warn('[PlanDagSurface] Failed to read spec file, falling back to summary:', err);
        }
      }
      if (!cancelled) {
        const fallbackMd = synthesizeSpecMarkdown(selectedSpec);
        setMarkdown(fallbackMd);
        setDraftMarkdown(fallbackMd);
        setLoadingDoc(false);
      }
    };
    void loadDoc();
    return () => { cancelled = true; };
  }, [activeWorkspace?.id, selectedSpec]);

  const handleSelectNode = (node: PlanDagNode) => {
    setSelectedSlug(node.slug);
    if (typeof window === 'undefined') return;
    const detail: SelectLayoutSpecDetail = {
      id: `spec:${node.slug}`,
      title: node.title,
      path: node.relativePath,
      source: 'spec',
      completedChecks: node.completedTasks,
      totalChecks: node.totalTasks,
    };
    window.dispatchEvent(new CustomEvent<SelectLayoutSpecDetail>(SELECT_LAYOUT_SPEC_EVENT, { detail }));
  };

  const handleZoom = (delta: number) => {
    setZoom((prev) => Math.round(Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, prev + delta)) * 100) / 100);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('.pds-node')) return;
    setIsPanning(true);
    panOriginRef.current = { startX: e.clientX, startY: e.clientY, origX: pan.x, origY: pan.y };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isPanning || !panOriginRef.current) return;
    setPan({
      x: panOriginRef.current.origX + (e.clientX - panOriginRef.current.startX),
      y: panOriginRef.current.origY + (e.clientY - panOriginRef.current.startY),
    });
  };

  const handleSaveEdit = async () => {
    if (!selectedSpec) return;
    setSavingDoc(true);
    setStatusNotice(null);
    const handle = fileHandleRef.current;
    try {
      if (handle && isTauriEnvironment()) {
        const res = await saveFilesText(handle.workspaceId, handle.resourceId, handle.entryId, handle.revision, draftMarkdown);
        fileHandleRef.current = { ...handle, revision: res.revision ?? handle.revision };
        setMarkdown(draftMarkdown);
        setIsEditing(false);
        setStatusNotice('Saved to workspace');
      } else {
        setMarkdown(draftMarkdown);
        setIsEditing(false);
        setStatusNotice('Updated spec preview');
      }
    } catch (err) {
      console.warn('[PlanDagSurface] Failed to save spec file:', err);
      setStatusNotice('Could not save file — check file permissions');
    } finally {
      setSavingDoc(false);
    }
  };

  const handleDispatchNextTask = () => {
    if (!selectedSpec || typeof window === 'undefined') return;
    window.dispatchEvent(
      new CustomEvent('kite:insert-prompt', {
        detail: { text: `Implement next task from ${selectedSpec.slug}`, source: 'plan-dag-surface' },
      })
    );
    setStatusNotice(`Dispatched "${selectedSpec.slug}" to active thread`);
  };

  const nodeMap = useMemo(() => new Map(graph.nodes.map((n) => [n.id, n])), [graph.nodes]);

  return (
    <section
      aria-label="Architecture and Plans DAG surface"
      className={`pds-root${orientation === 'side' ? ' pds-root--side' : ''}`}
      data-orientation={orientation}
      data-testid="plan-dag-surface"
    >
      <header className="pds-header">
        <div className="pds-header__left">
          <GitBranch size={14} strokeWidth={1.5} className="pds-header__icon" aria-hidden="true" />
          <span className="pds-header__title">Plan DAG</span>
          <span className="pds-header__badge" data-testid="plan-dag-count">
            {specs.length} {specs.length === 1 ? 'plan' : 'plans'}
          </span>
        </div>

        <div className="pds-header__right">
          <div className="pds-zoom-group" role="group" aria-label="DAG canvas zoom controls">
            <button aria-label="Zoom out" className="pds-icon-btn" data-testid="plan-dag-zoom-out" disabled={zoom <= MIN_ZOOM} onClick={() => handleZoom(-ZOOM_STEP)} title="Zoom out" type="button">
              <Minus size={14} strokeWidth={1.5} aria-hidden="true" />
            </button>
            <span className="pds-zoom-readout" data-testid="plan-dag-zoom-level">{Math.round(zoom * 100)}%</span>
            <button aria-label="Zoom in" className="pds-icon-btn" data-testid="plan-dag-zoom-in" disabled={zoom >= MAX_ZOOM} onClick={() => handleZoom(ZOOM_STEP)} title="Zoom in" type="button">
              <Plus size={14} strokeWidth={1.5} aria-hidden="true" />
            </button>
            <span className="pds-zoom-divider" aria-hidden="true" />
            <button aria-label="Reset zoom and pan" className="pds-fit-btn" data-testid="plan-dag-zoom-reset" onClick={() => { setZoom(1); setPan({ x: 0, y: 0 }); }} title="Fit view" type="button">
              <Maximize2 size={14} strokeWidth={1.5} aria-hidden="true" />
              {orientation === 'top' && <span>Fit</span>}
            </button>
          </div>
          <button aria-label="Refresh plans" className="pds-icon-btn" disabled={loadingSpecs} onClick={() => void loadSpecs()} title="Refresh ODD plans" type="button">
            <RefreshCw size={14} strokeWidth={1.5} aria-hidden="true" />
          </button>
          <button aria-label="Layouts & Mods" className="pds-icon-btn" data-testid="layout-open-settings-btn" onClick={openLayoutsSettings} title="Switch layout or open Layouts & Mods" type="button">
            <LayoutGrid size={14} strokeWidth={1.5} aria-hidden="true" />
          </button>
        </div>
      </header>

      <div className="pds-body">
        <div
          className={`pds-canvas-wrap${isPanning ? ' pds-canvas-wrap--panning' : ''}`}
          data-testid="plan-dag-canvas"
          onPointerCancel={() => { setIsPanning(false); panOriginRef.current = null; }}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={() => { setIsPanning(false); panOriginRef.current = null; }}
        >
          {specs.length === 0 ? (
            <div className="pds-empty" data-testid="plan-dag-empty">
              <Sparkles size={14} strokeWidth={1.5} aria-hidden="true" />
              <span>No ODD plans found in this workspace yet.</span>
            </div>
          ) : (
            <svg aria-label="Plan dependency graph" className="pds-svg" role="img" viewBox={`0 0 ${graph.width} ${graph.height}`}>
              <defs>
                <marker id="pds-arrowhead" markerHeight="6" markerWidth="6" orient="auto" refX="5" refY="3">
                  <path className="pds-arrow-head" d="M 0 0 L 6 3 L 0 6 z" />
                </marker>
                <marker id="pds-arrowhead-active" markerHeight="6" markerWidth="6" orient="auto" refX="5" refY="3">
                  <path className="pds-arrow-head--active" d="M 0 0 L 6 3 L 0 6 z" />
                </marker>
              </defs>
              <g data-testid="plan-dag-viewport" transform={`translate(${pan.x} ${pan.y}) scale(${zoom})`}>
                {graph.edges.map((edge) => {
                  const from = nodeMap.get(edge.fromId);
                  const to = nodeMap.get(edge.toId);
                  if (!from || !to) return null;
                  const isActive = selectedSlug === from.slug || selectedSlug === to.slug;
                  const isDashed = isActive || to.tone === 'planned';
                  return (
                    <path
                      key={edge.id}
                      className={`pds-edge${isDashed ? ' pds-edge--dashed' : ''}${isActive ? ' pds-edge--active' : ''}`}
                      data-edge-style={isDashed ? 'dashed' : 'solid'}
                      d={buildEdgePath(from, to, orientation)}
                      markerEnd={isActive ? 'url(#pds-arrowhead-active)' : 'url(#pds-arrowhead)'}
                    />
                  );
                })}
                {graph.nodes.map((node) => {
                  const isSelected = node.slug === selectedSlug;
                  const pct = node.totalTasks > 0 ? Math.min(1, node.completedTasks / node.totalTasks) : node.tone === 'completed' ? 1 : 0;
                  const barW = node.width - 28;
                  const pillW = node.tone === 'in_progress' ? 42 : 34;
                  const titleMax = orientation === 'side' ? 20 : 17;
                  return (
                    <g
                      key={node.id}
                      aria-label={`${node.title} (${node.completedTasks}/${node.totalTasks})`}
                      aria-pressed={isSelected}
                      className={`pds-node pds-node--${node.tone}${isSelected ? ' pds-node--selected' : ''}`}
                      data-node-tone={node.tone}
                      data-testid={`plan-dag-node-${node.slug}`}
                      onClick={() => handleSelectNode(node)}
                      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); handleSelectNode(node); } }}
                      role="button"
                      tabIndex={0}
                      transform={`translate(${node.x} ${node.y})`}
                    >
                      <rect className="pds-node__card" height={node.height} rx="12" width={node.width} x="0" y="0" />
                      <circle className="pds-node__dot" cx="16" cy="22" r="3.5" />
                      <text className="pds-node__title" x="26" y="26">{truncateText(node.title, titleMax)}</text>
                      <rect className="pds-node__state-pill" height="16" rx="4" width={pillW} x={node.width - pillW - 12} y="14" />
                      <text className="pds-node__state-label" textAnchor="middle" x={node.width - pillW / 2 - 12} y="25">
                        {TONE_STATE_LABEL[node.tone]}
                      </text>
                      <text className="pds-node__meta" x="14" y="45">{truncateText(node.moduleLabel || node.slug, 18)}</text>
                      <text className="pds-node__meta" textAnchor="end" x={node.width - 14} y="45">{node.completedTasks}/{node.totalTasks}</text>
                      <rect className="pds-node__progress-track" height="2" rx="1" width={barW} x="14" y="55" />
                      <rect className="pds-node__progress-fill" height="2" rx="1" width={Math.round(barW * pct)} x="14" y="55" />
                    </g>
                  );
                })}
              </g>
            </svg>
          )}
          <div className="pds-canvas-legend" aria-hidden="true">
            <span className="pds-legend-item"><span className="pds-legend-dot pds-legend-dot--completed" />Done</span>
            <span className="pds-legend-item"><span className="pds-legend-dot pds-legend-dot--in_progress" />Active</span>
            <span className="pds-legend-item"><span className="pds-legend-dot" />Planned</span>
          </div>
        </div>

        <aside aria-label="Selected plan specification" className="pds-spec" data-testid="plan-dag-spec-pane">
          <header className="pds-spec__head">
            <div className="pds-spec__identity">
              <span className="pds-spec__title" title={selectedSpec?.title ?? 'Select a plan'}>{selectedSpec?.title ?? 'Select a plan'}</span>
            </div>
            {selectedSpec && (
              <div className="pds-spec__actions">
                {isEditing ? (
                  <>
                    <button className="pds-btn pds-btn--primary" data-testid="plan-dag-save-btn" disabled={savingDoc} onClick={() => void handleSaveEdit()} type="button">
                      <Save size={14} strokeWidth={1.5} aria-hidden="true" /><span>{savingDoc ? 'Saving…' : 'Save'}</span>
                    </button>
                    <button aria-label="Cancel edit" className="pds-icon-btn" data-testid="plan-dag-cancel-btn" onClick={() => { setDraftMarkdown(markdown); setIsEditing(false); }} type="button">
                      <X size={14} strokeWidth={1.5} aria-hidden="true" />
                    </button>
                  </>
                ) : (
                  <>
                    <button className="pds-btn" data-testid="plan-dag-edit-btn" onClick={() => { setDraftMarkdown(markdown); setIsEditing(true); }} type="button">
                      <Edit3 size={14} strokeWidth={1.5} aria-hidden="true" /><span>Edit</span>
                    </button>
                    <button className="pds-btn pds-btn--primary" data-testid="plan-dag-dispatch-btn" onClick={handleDispatchNextTask} type="button">
                      <Play size={14} strokeWidth={1.5} aria-hidden="true" /><span>Implement next</span>
                    </button>
                  </>
                )}
              </div>
            )}
          </header>

          {selectedSpec?.relativePath && (
            <div className="pds-spec__subbar">
              <span className="pds-spec__path">{selectedSpec.relativePath}</span>
              <span className="pds-spec__ratio">{selectedSpec.completedTasks}/{selectedSpec.totalTasks}</span>
            </div>
          )}

          {statusNotice && <div className="pds-spec__notice" role="status">{statusNotice}</div>}

          <div className="pds-spec__body">
            {loadingDoc ? (
              <div className="pds-empty">Loading specification…</div>
            ) : !selectedSpec ? (
              <div className="pds-empty">Select any node in the Plan DAG to read, edit, or dispatch its next task.</div>
            ) : isEditing ? (
              <div className="pds-editor">
                <textarea aria-label="Edit specification markdown" className="pds-editor__textarea" data-testid="plan-dag-editor" onChange={(e) => setDraftMarkdown(e.target.value)} value={draftMarkdown} />
              </div>
            ) : (
              <FormattedMarkdownView markdown={markdown} />
            )}
          </div>
        </aside>
      </div>
    </section>
  );
};
