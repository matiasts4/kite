import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle, ArrowRight, BookOpen, Check, ChevronDown, ChevronLeft, ChevronRight,
  Code2, Compass, Copy, ExternalLink, FileCode2, FileText, Pencil, RefreshCw, Sparkles, X,
} from 'lucide-react';
import { useExtensionSharedState } from '../../../lib/extensions/extensionSharedBus';
import { isTauriEnvironment } from '../../../lib/ipc/core';
import { ensureFilesResource, listWorkspaceEntries, readFilesText, saveFilesText } from '../../../lib/ipc/files';
import { dispatchModIntent } from '../../../lib/mods/modIntentDispatcher';
import type { ModRendererProps } from '../../../lib/mods/modRendererRegistry';
import { useModHostSlice } from '../../../lib/mods/useModHostSlice';
import { InstrumentEmpty, InstrumentShell } from '../kit/InstrumentPrimitives';
import {
  FALLBACK_WELCOME_DOC_CONTENT, FALLBACK_WELCOME_DOC_PATH,
  INTERACTIVE_DOCS_AGENT_NOTES_BUS_KEY, INTERACTIVE_DOCS_DOC_REVISION_BUS_KEY, INTERACTIVE_DOCS_GUIDED_TOUR_BUS_KEY,
  buildAskAgentAboutStopPrompt, buildAskAgentRefineSectionPrompt, buildGuidedTourFromGitSlice,
  computeContentHash, detectAgentConflict, discoverWorkspaceDocs, hydrateAgentNotes,
  hydrateExternalDocRevision, hydrateGuidedTour, matchNotesForBlock, parseMarkdownBlocks,
  replaceBlockInMarkdown, toggleChecklistItemInMarkdown,
  type AgentConflictState, type BlockEditSession, type DocBlock, type WorkspaceDocEntry,
} from './guidedTourStore';
import './interactive-docs-mod.css';

type InteractiveDocsTab = 'docs' | 'tour';
type MermaidNode = { id: string; label: string; tone: 'neutral' | 'ok' | 'warn' };
const ICON = { size: 14, strokeWidth: 1.5, 'aria-hidden': true as const };

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable || Boolean(target.closest('[contenteditable="true"]'));
}

function renderInlineMarkdown(text: string): React.ReactNode {
  return text.split(/(`[^`]+`|\*\*[^*]+\*\*)/g).map((part, idx) => {
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) return <code key={idx} className="idocs-inline-code">{part.slice(1, -1)}</code>;
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) return <strong key={idx}>{part.slice(2, -2)}</strong>;
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

function inferNodeTone(label: string): MermaidNode['tone'] {
  const lower = label.toLowerCase();
  if (/\b(allow|ok|pass|sync|synced|ready|done|success)\b/.test(lower)) return 'ok';
  if (/\b(429|retry|warn|error|fail|block|conflict|guard|reject|limit)\b/.test(lower)) return 'warn';
  return 'neutral';
}

function parseMermaidFlow(source: string): MermaidNode[][] {
  const map = new Map<string, MermaidNode>();
  const edges: Array<{ from: string; to: string }> = [];
  const tokenRe = /([A-Za-z0-9_-]+)(?:\s*\[([^\]]{1,40})\])?/;
  const upsert = (id: string, rawLabel?: string) => {
    const cleanId = id.trim();
    if (!cleanId) return null;
    const label = rawLabel?.trim();
    const prev = map.get(cleanId);
    if (prev) {
      if (label && prev.label === prev.id) { prev.label = label; prev.tone = inferNodeTone(label); }
      return prev;
    }
    const finalLabel = label || cleanId;
    const node: MermaidNode = { id: cleanId, label: finalLabel, tone: inferNodeTone(finalLabel) };
    map.set(cleanId, node);
    return node;
  };
  for (const rawLine of source.split('\n')) {
    const line = rawLine.trim();
    if (!line || /^(flowchart|graph|sequenceDiagram|subgraph|end|%%)\b/i.test(line)) continue;
    const parts = line.split(/\s*(?:-->|==>|-.->|->)\s*/);
    if (parts.length >= 2) {
      let prevId: string | null = null;
      for (const part of parts) {
        const match = part.replace(/^\|[^|]*\|\s*/, '').trim().match(tokenRe);
        if (!match) { prevId = null; continue; }
        const node = upsert(match[1], match[2]);
        if (node) {
          if (prevId && prevId !== node.id && edges.length < 12) edges.push({ from: prevId, to: node.id });
          prevId = node.id;
        }
      }
      continue;
    }
    const single = line.match(tokenRe);
    if (single?.[2]) upsert(single[1], single[2]);
  }
  const nodes = Array.from(map.values()).slice(0, 8);
  if (nodes.length === 0) return [];
  const inDeg = new Map<string, number>(nodes.map((n) => [n.id, 0]));
  const adj = new Map<string, string[]>(nodes.map((n) => [n.id, []]));
  for (const e of edges) {
    if (map.has(e.from) && map.has(e.to)) {
      adj.get(e.from)?.push(e.to);
      inDeg.set(e.to, (inDeg.get(e.to) ?? 0) + 1);
    }
  }
  const depth = new Map<string, number>();
  const queue = nodes.filter((n) => (inDeg.get(n.id) ?? 0) === 0).map((n) => n.id);
  queue.forEach((id) => depth.set(id, 0));
  for (let i = 0; i < queue.length; i += 1) {
    const nextD = (depth.get(queue[i]) ?? 0) + 1;
    for (const target of adj.get(queue[i]) ?? []) {
      if ((depth.get(target) ?? -1) < nextD) {
        depth.set(target, Math.min(nextD, 5));
        if (i < 32) queue.push(target);
      }
    }
  }
  const grouped = new Map<number, MermaidNode[]>();
  for (const n of nodes) {
    const col = depth.get(n.id) ?? 0;
    grouped.set(col, [...(grouped.get(col) ?? []), n]);
  }
  return Array.from(grouped.entries()).sort((a, b) => a[0] - b[0]).map(([, group]) => group);
}

function buildNumberedDiffLines(snippet: string, startLine: number) {
  let lineNum = startLine;
  return snippet.split('\n').map((raw, key) => {
    const isHunk = raw.startsWith('@@');
    const isAdd = !isHunk && raw.startsWith('+');
    const isDel = !isHunk && raw.startsWith('-');
    return { key, raw, isHunk, isAdd, isDel, num: isHunk ? '' : isDel ? '·' : String(lineNum++) };
  });
}

function formatShortDocName(path: string): string {
  const parts = path.split('/');
  return parts[parts.length - 1] || path;
}

export const InteractiveDocsMod: React.FC<ModRendererProps> = ({
  region, slot, workspaceId, threadId, onOpenFile, onOpenInDock,
}) => {
  const isSidebar = region === 'sidebar' || slot === 'sidebar.mod-dock';
  const oddSpecs = useModHostSlice('oddSpecs');
  const git = useModHostSlice('git');
  const [rawNotes] = useExtensionSharedState<unknown>(INTERACTIVE_DOCS_AGENT_NOTES_BUS_KEY, []);
  const [rawTour] = useExtensionSharedState<unknown>(INTERACTIVE_DOCS_GUIDED_TOUR_BUS_KEY, []);
  const [rawExtRev] = useExtensionSharedState<unknown>(INTERACTIVE_DOCS_DOC_REVISION_BUS_KEY, null);

  const [activeTab, setActiveTab] = useState<InteractiveDocsTab>('docs');
  const [workspaceFiles, setWorkspaceFiles] = useState<string[]>([]);
  const [selectedPath, setSelectedPath] = useState<string>(FALLBACK_WELCOME_DOC_PATH);
  const [docContent, setDocContent] = useState<string>(FALLBACK_WELCOME_DOC_CONTENT);
  const [docRevision, setDocRevision] = useState<string | null>(null);
  const [loadingDoc, setLoadingDoc] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [editSession, setEditSession] = useState<BlockEditSession | null>(null);
  const [conflict, setConflict] = useState<AgentConflictState | null>(null);
  const [activeStopIndex, setActiveStopIndex] = useState(0);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [expandedMermaid, setExpandedMermaid] = useState<Record<string, boolean>>({});

  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const filesResourceIdRef = useRef<string | null>(null);
  const memoryDocsRef = useRef<Map<string, { content: string; revision: string }>>(new Map([
    [FALLBACK_WELCOME_DOC_PATH, { content: FALLBACK_WELCOME_DOC_CONTENT, revision: `mem-${computeContentHash(FALLBACK_WELCOME_DOC_CONTENT)}` }],
  ]));

  const agentNotes = useMemo(() => hydrateAgentNotes(rawNotes), [rawNotes]);
  const externalRev = useMemo(() => hydrateExternalDocRevision(rawExtRev), [rawExtRev]);
  const externalRevRef = useRef(externalRev);
  externalRevRef.current = externalRev;

  const docEntries = useMemo<WorkspaceDocEntry[]>(() => {
    const discovered = discoverWorkspaceDocs(workspaceFiles, oddSpecs);
    return discovered.length > 0 ? discovered : [{ path: FALLBACK_WELCOME_DOC_PATH, title: FALLBACK_WELCOME_DOC_PATH, group: 'root', badge: 'README' }];
  }, [oddSpecs, workspaceFiles]);

  const tourStops = useMemo(() => {
    const fromBus = hydrateGuidedTour(rawTour);
    return fromBus.length > 0 ? fromBus : buildGuidedTourFromGitSlice(git, oddSpecs);
  }, [git, oddSpecs, rawTour]);

  const safeStopIndex = tourStops.length > 0 ? Math.min(activeStopIndex, tourStops.length - 1) : 0;
  const activeStop = tourStops[safeStopIndex] ?? null;
  const blocks = useMemo(() => parseMarkdownBlocks(docContent), [docContent]);
  const currentHash = useMemo(() => computeContentHash(docContent), [docContent]);
  const checklistStats = useMemo(() => {
    let total = 0; let done = 0;
    for (const b of blocks) if (b.kind === 'checklist' && b.items) { total += b.items.length; done += b.items.filter((i) => i.checked).length; }
    return { done, total };
  }, [blocks]);

  useEffect(() => {
    if (isSidebar || !workspaceId || !isTauriEnvironment()) return;
    let cancelled = false;
    listWorkspaceEntries(workspaceId, { maxFiles: 1500 })
      .then((res) => { if (!cancelled && Array.isArray(res.files)) setWorkspaceFiles(res.files); })
      .catch((err) => console.warn('[InteractiveDocsMod] Failed to list workspace entries:', err));
    return () => { cancelled = true; };
  }, [isSidebar, workspaceId]);

  useEffect(() => {
    if (docEntries.length > 0 && !docEntries.some((e) => e.path === selectedPath)) setSelectedPath(docEntries[0].path);
  }, [docEntries, selectedPath]);

  const getOrInitResourceId = useCallback(async (): Promise<string | null> => {
    if (!workspaceId || !isTauriEnvironment()) return null;
    if (filesResourceIdRef.current) return filesResourceIdRef.current;
    const res = await ensureFilesResource(workspaceId);
    filesResourceIdRef.current = res.resourceId;
    return res.resourceId;
  }, [workspaceId]);

  const readLatestDoc = useCallback(async (filePath: string): Promise<{ content: string; revision: string | null }> => {
    if (workspaceId && isTauriEnvironment()) {
      const resourceId = await getOrInitResourceId();
      if (resourceId) {
        const textRes = await readFilesText(workspaceId, resourceId, filePath);
        return { content: textRes.text, revision: textRes.revision ?? null };
      }
    }
    const ext = externalRevRef.current;
    if (ext && ext.filePath === filePath) return { content: ext.content, revision: ext.revision ?? `bus-${computeContentHash(ext.content)}` };
    const cached = memoryDocsRef.current.get(filePath);
    if (cached) return cached;
    const fallback = `# ${filePath}\n\nDouble-click this paragraph to start documenting ${filePath}.`;
    const rev = `mem-${computeContentHash(fallback)}`;
    memoryDocsRef.current.set(filePath, { content: fallback, revision: rev });
    return { content: fallback, revision: rev };
  }, [getOrInitResourceId, workspaceId]);

  const loadDocument = useCallback(async (filePath: string) => {
    setLoadingDoc(true); setEditSession(null); setConflict(null);
    try {
      const latest = await readLatestDoc(filePath);
      setDocContent(latest.content); setDocRevision(latest.revision); setStatusMessage(null);
    } catch (err) {
      console.warn('[InteractiveDocsMod] Failed to read document:', err);
      setStatusMessage('Read error');
    } finally { setLoadingDoc(false); }
  }, [readLatestDoc]);

  useEffect(() => {
    if (!isSidebar) void loadDocument(selectedPath);
  }, [isSidebar, loadDocument, selectedPath]);

  useEffect(() => {
    if (!externalRev || externalRev.filePath !== selectedPath) return;
    const extRev = externalRev.revision ?? `bus-${computeContentHash(externalRev.content)}`;
    memoryDocsRef.current.set(selectedPath, { content: externalRev.content, revision: extRev });
    if (!editSession) {
      setDocContent(externalRev.content); setDocRevision(extRev);
      setStatusMessage(externalRev.author ? `Updated by ${externalRev.author}` : 'Updated');
    }
  }, [editSession, externalRev, selectedPath]);

  useEffect(() => {
    if (isSidebar || activeTab !== 'tour' || tourStops.length <= 1 || typeof window === 'undefined') return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (isEditableTarget(event.target) || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === 'ArrowLeft') { event.preventDefault(); setActiveStopIndex((prev) => Math.max(0, prev - 1)); }
      else if (event.key === 'ArrowRight') { event.preventDefault(); setActiveStopIndex((prev) => Math.min(tourStops.length - 1, prev + 1)); }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeTab, isSidebar, tourStops.length]);

  const persistContent = useCallback(async (filePath: string, nextContent: string, expectedRevision: string | null): Promise<string> => {
    if (workspaceId && isTauriEnvironment()) {
      const resourceId = await getOrInitResourceId();
      if (resourceId) {
        const saved = await saveFilesText(workspaceId, resourceId, filePath, expectedRevision ?? '', nextContent);
        return saved.revision ?? `disk-${computeContentHash(nextContent)}`;
      }
    }
    const nextRev = `mem-${computeContentHash(nextContent)}`;
    memoryDocsRef.current.set(filePath, { content: nextContent, revision: nextRev });
    return nextRev;
  }, [getOrInitResourceId, workspaceId]);

  const commitDocumentChange = useCallback(async (params: {
    blockIndex: number; baseHash: string; baseRevision: string | null;
    proposedContent: string; forceOverwrite?: boolean; overrideRevision?: string | null;
  }) => {
    const checkConflict = (latest: { content: string; revision: string | null }) => detectAgentConflict({
      filePath: selectedPath, blockIndex: params.blockIndex, baseHash: params.baseHash,
      baseRevision: params.baseRevision, latestContent: latest.content, latestRevision: latest.revision,
      proposedContent: params.proposedContent,
    });
    try {
      const latest = await readLatestDoc(selectedPath);
      if (!params.forceOverwrite) {
        const detected = checkConflict(latest);
        if (detected) { setConflict(detected); setStatusMessage('Conflict'); return false; }
      }
      const nextRev = await persistContent(selectedPath, params.proposedContent, params.overrideRevision ?? latest.revision ?? params.baseRevision);
      setDocContent(params.proposedContent); setDocRevision(nextRev); setEditSession(null); setConflict(null); setStatusMessage('Saved');
      return true;
    } catch (err) {
      console.warn('[InteractiveDocsMod] Save failed, checking for external conflict:', err);
      try {
        const detected = checkConflict(await readLatestDoc(selectedPath));
        if (detected) { setConflict(detected); setStatusMessage('Conflict'); return false; }
      } catch (readErr) { console.warn('[InteractiveDocsMod] Re-read after save error failed:', readErr); }
      setStatusMessage('Save failed');
      return false;
    }
  }, [persistContent, readLatestDoc, selectedPath]);

  const handleStartEdit = useCallback((block: DocBlock) => {
    setConflict(null);
    setEditSession({ filePath: selectedPath, blockIndex: block.index, originalRaw: block.raw, draftRaw: block.raw, baseHash: computeContentHash(docContent), baseRevision: docRevision, startedAtMs: Date.now() });
  }, [docContent, docRevision, selectedPath]);

  const handleSaveEdit = useCallback(async () => {
    if (!editSession) return;
    await commitDocumentChange({ blockIndex: editSession.blockIndex, baseHash: editSession.baseHash, baseRevision: editSession.baseRevision, proposedContent: replaceBlockInMarkdown(docContent, editSession.blockIndex, editSession.draftRaw) });
  }, [commitDocumentChange, docContent, editSession]);

  const handleToggleChecklist = useCallback(async (blockIndex: number, itemIndex: number) => {
    await commitDocumentChange({ blockIndex, baseHash: computeContentHash(docContent), baseRevision: docRevision, proposedContent: toggleChecklistItemInMarkdown(docContent, blockIndex, itemIndex) });
  }, [commitDocumentChange, docContent, docRevision]);

  const handleCopyText = useCallback(async (key: string, text: string) => {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((curr) => (curr === key ? null : curr)), 1500);
    } catch (err) { console.warn('[InteractiveDocsMod] Clipboard write failed:', err); }
  }, []);

  const handleOpenFileInEditor = useCallback((filePath: string, line?: number) => {
    if (onOpenFile) { onOpenFile(filePath, line); return; }
    dispatchModIntent({ type: 'file.open', path: filePath, ...(line ? { line } : {}) }, { explicitUserGesture: true, sourceModId: 'interactive-docs' });
  }, [onOpenFile]);

  const handleAskAgent = useCallback((text: string) => {
    dispatchModIntent({ type: 'prompt.insert', text, submit: false, ...(threadId ? { threadId } : {}) }, { explicitUserGesture: true, sourceModId: 'interactive-docs' });
  }, [threadId]);

  const handleTabKeyDown = useCallback((event: React.KeyboardEvent<HTMLButtonElement>, idx: number) => {
    const order: InteractiveDocsTab[] = ['docs', 'tour'];
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      event.preventDefault();
      const nextIdx = (idx + 1) % order.length;
      tabRefs.current[nextIdx]?.focus();
      setActiveTab(order[nextIdx]);
    } else if (event.key === 'Home') { event.preventDefault(); tabRefs.current[0]?.focus(); setActiveTab('docs'); }
    else if (event.key === 'End') { event.preventDefault(); tabRefs.current[1]?.focus(); setActiveTab('tour'); }
  }, []);

  const syncTone = conflict || statusMessage === 'Read error' || statusMessage === 'Save failed' ? 'warn' : loadingDoc ? 'neutral' : 'ok';
  const syncLabel = conflict ? 'Conflict' : loadingDoc ? 'Loading' : statusMessage || 'Synced';

  if (isSidebar) {
    return (
      <InstrumentShell surface="chrome" density="compact" className="idocs-root idocs-root--sidebar" data-testid="interactive-docs-dock">
        <div className="idocs-sidebar-head">
          <div className="idocs-sidebar-head__title"><BookOpen {...ICON} /><span>Interactive Docs</span></div>
          <span className="idocs-sidebar-badge">{tourStops.length} stops</span>
        </div>
        <div className="idocs-sidebar-card">
          <button type="button" className="idocs-sidebar-doc" onClick={() => onOpenInDock?.()}>
            <FileCode2 {...ICON} />
            <div className="idocs-sidebar-doc__meta">
              <span className="idocs-sidebar-doc__path">{formatShortDocName(selectedPath)}</span>
              <span className="idocs-sidebar-doc__sub">{blocks.length} blocks · {agentNotes.length} notes · {syncLabel}</span>
            </div>
          </button>
          <button
            type="button"
            className="idocs-btn idocs-btn--subtle idocs-sidebar-cta"
            onClick={() => dispatchModIntent({ type: 'overlay.open', modId: 'interactive-docs', overlayKind: 'dialog', widthPx: 920, heightPx: 640, anchor: 'center' }, { explicitUserGesture: true, sourceModId: 'interactive-docs' })}
          >
            <ExternalLink {...ICON} /><span>Open interactive docs</span>
          </button>
        </div>
      </InstrumentShell>
    );
  }

  const renderBlockContent = (block: DocBlock) => {
    if (block.kind === 'heading') {
      const level = Math.min(6, Math.max(1, block.level ?? 2));
      const Tag = `h${level}` as 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6';
      return <Tag className={`idocs-heading idocs-heading--${level}`}>{renderInlineMarkdown(block.text)}</Tag>;
    }
    if (block.kind === 'checklist') {
      return (
        <ul className="idocs-checklist">
          {(block.items ?? []).map((item, itemIdx) => (
            <li key={`${block.id}-item-${itemIdx}`} className="idocs-checklist__item" data-checked={item.checked ? 'true' : 'false'} data-indent={item.indent >= 4 ? '2' : item.indent >= 2 ? '1' : '0'}>
              <input type="checkbox" className="idocs-checklist__checkbox" checked={item.checked} aria-label={`Toggle checklist item: ${item.text}`} onChange={() => void handleToggleChecklist(block.index, itemIdx)} />
              <span className="idocs-checklist__label">{renderInlineMarkdown(item.text)}</span>
            </li>
          ))}
        </ul>
      );
    }
    if (block.kind === 'quote') return <blockquote className="idocs-callout">{renderInlineMarkdown(block.text)}</blockquote>;
    if (block.kind === 'mermaid') {
      const columns = parseMermaidFlow(block.text);
      const showSource = Boolean(expandedMermaid[block.id]);
      return (
        <div className="idocs-diagram-card" data-block-kind="mermaid">
          {columns.length > 0 ? (
            <div className="idocs-flow-canvas" aria-label="Diagram nodes">
              {columns.map((col, colIdx) => (
                <React.Fragment key={`col-${colIdx}`}>
                  {colIdx > 0 ? <span className="idocs-flow-connector" aria-hidden="true"><ArrowRight {...ICON} /></span> : null}
                  <div className="idocs-flow-column">
                    {col.map((node) => (
                      <span key={node.id} className="idocs-mermaid-chip" data-tone={node.tone}>
                        {node.tone !== 'neutral' ? <span className="idocs-status-dot" data-tone={node.tone} aria-hidden="true" /> : null}
                        <span>{node.label}</span>
                      </span>
                    ))}
                  </div>
                </React.Fragment>
              ))}
            </div>
          ) : <pre className="idocs-code-card__pre"><code>{block.text}</code></pre>}
          <div className="idocs-diagram-card__bar">
            <span className="idocs-diagram-card__kind">Mermaid diagram</span>
            <div className="idocs-diagram-card__actions">
              {columns.length > 0 ? (
                <button type="button" className="idocs-btn idocs-btn--ghost" aria-expanded={showSource} onClick={() => setExpandedMermaid((p) => ({ ...p, [block.id]: !p[block.id] }))}>
                  <Code2 {...ICON} /><span>{showSource ? 'Hide source' : 'Source'}</span>
                </button>
              ) : null}
              <button type="button" className="idocs-btn idocs-btn--ghost" onClick={() => void handleCopyText(block.id, block.text)}>
                {copiedKey === block.id ? <Check {...ICON} /> : <Copy {...ICON} />}<span>{copiedKey === block.id ? 'Copied' : 'Copy'}</span>
              </button>
            </div>
          </div>
          {showSource && columns.length > 0 ? <pre className="idocs-code-card__pre idocs-code-card__pre--inset"><code>{block.text}</code></pre> : null}
        </div>
      );
    }
    if (block.kind === 'math') {
      return (
        <div className="idocs-formula-card" data-block-kind="math">
          <code className="idocs-formula-card__expr">{block.text}</code>
          <button type="button" className="idocs-btn idocs-btn--ghost idocs-formula-card__copy" aria-label="Copy formula" onClick={() => void handleCopyText(block.id, block.text)}>
            {copiedKey === block.id ? <Check {...ICON} /> : <Copy {...ICON} />}
          </button>
        </div>
      );
    }
    if (block.kind === 'code') {
      return (
        <div className="idocs-code-card" data-block-kind="code">
          <div className="idocs-code-card__head">
            <span>{block.language || 'code'}</span>
            <button type="button" className="idocs-btn idocs-btn--ghost" onClick={() => void handleCopyText(block.id, block.text)}>
              {copiedKey === block.id ? <Check {...ICON} /> : <Copy {...ICON} />}<span>{copiedKey === block.id ? 'Copied' : 'Copy'}</span>
            </button>
          </div>
          <pre className="idocs-code-card__pre"><code>{block.text}</code></pre>
        </div>
      );
    }
    return <p className="idocs-paragraph">{renderInlineMarkdown(block.text)}</p>;
  };

  return (
    <InstrumentShell surface="canvas" density="compact" className="idocs-root" data-testid="interactive-docs-dock">
      <header className="idocs-header">
        <div className="idocs-header__left">
          <div className="idocs-brand"><BookOpen {...ICON} /><span className="idocs-brand__title">Interactive Docs</span></div>
          <div role="tablist" aria-label="Interactive Docs views" className="idocs-tabs">
            <button ref={(el) => { tabRefs.current[0] = el; }} type="button" role="tab" aria-selected={activeTab === 'docs'} tabIndex={activeTab === 'docs' ? 0 : -1} className="idocs-tab" onClick={() => setActiveTab('docs')} onKeyDown={(e) => handleTabKeyDown(e, 0)}>
              <BookOpen {...ICON} /><span>Docs</span>
            </button>
            <button ref={(el) => { tabRefs.current[1] = el; }} type="button" role="tab" aria-selected={activeTab === 'tour'} tabIndex={activeTab === 'tour' ? 0 : -1} className="idocs-tab" onClick={() => setActiveTab('tour')} onKeyDown={(e) => handleTabKeyDown(e, 1)}>
              <Compass {...ICON} /><span>Guided Tour</span>
            </button>
          </div>
          {activeTab === 'docs' ? (
            <div className="idocs-select-wrap">
              <FileText {...ICON} className="idocs-select-wrap__lead" />
              <select aria-label="Select workspace document" className="idocs-select" value={selectedPath} onChange={(e) => setSelectedPath(e.target.value)}>
                {docEntries.map((entry) => <option key={entry.path} value={entry.path}>{entry.path}</option>)}
              </select>
              <ChevronDown {...ICON} className="idocs-select-wrap__trail" />
            </div>
          ) : null}
        </div>
        <div className="idocs-header__right">
          {activeTab === 'tour' && activeStop ? (
            <>
              <span className="idocs-tour-progress" data-testid="tour-progress-label">Stop {activeStop.stepNumber} / {tourStops.length}</span>
              <div className="idocs-nav-group">
                <button type="button" className="idocs-btn" disabled={safeStopIndex <= 0} onClick={() => setActiveStopIndex((p) => Math.max(0, p - 1))}><ChevronLeft {...ICON} /><span>Prev</span></button>
                <button type="button" className="idocs-btn" disabled={safeStopIndex >= tourStops.length - 1} onClick={() => setActiveStopIndex((p) => Math.min(tourStops.length - 1, p + 1))}><span>Next</span><ChevronRight {...ICON} /></button>
              </div>
            </>
          ) : (
            <span className="idocs-sync-pill" data-tone={syncTone} aria-live="polite" title={syncLabel}>
              <span className="idocs-status-dot" data-tone={syncTone} aria-hidden="true" />
              <span className="idocs-sync-pill__text">{syncLabel}</span>
            </span>
          )}
          <button type="button" className="idocs-btn idocs-btn--icon" title="Reload active document" aria-label="Reload active document" onClick={() => void loadDocument(selectedPath)} disabled={loadingDoc}><RefreshCw {...ICON} /></button>
        </div>
      </header>

      {activeTab === 'docs' ? (
        <div className="idocs-scroll">
          <div className="idocs-editorial">
            {conflict ? (
              <div className="idocs-conflict-banner" role="alert" data-testid="agent-conflict-banner">
                <div className="idocs-conflict-banner__head"><AlertTriangle {...ICON} /><span>Agent modified this file while you were editing</span></div>
                <p className="idocs-conflict-banner__copy">Your draft was paused so external edits to <strong>{conflict.filePath}</strong> are preserved.</p>
                <div className="idocs-conflict-banner__actions">
                  <button type="button" className="idocs-btn idocs-btn--warn" onClick={() => void commitDocumentChange({ blockIndex: conflict.blockIndex, baseHash: conflict.latestHash, baseRevision: conflict.latestRevision, proposedContent: conflict.proposedContent, forceOverwrite: true, overrideRevision: conflict.latestRevision })}>Keep mine</button>
                  <button type="button" className="idocs-btn idocs-btn--subtle" onClick={() => { setDocContent(conflict.latestContent); setDocRevision(conflict.latestRevision); setEditSession(null); setConflict(null); setStatusMessage('Reloaded'); }}>Reload agent version</button>
                  <button type="button" className="idocs-btn idocs-btn--ghost" onClick={() => void handleCopyText('conflict-diff', conflict.diffText)}><Copy {...ICON} /><span>{copiedKey === 'conflict-diff' ? 'Diff copied' : 'Copy diff'}</span></button>
                </div>
              </div>
            ) : null}

            <div className="idocs-blocks" data-testid="interactive-docs-blocks">
              {blocks.length === 0 ? (
                <InstrumentEmpty icon={<BookOpen {...ICON} />} title="Empty document" hint="Select another Markdown spec or open this file in the editor to add content." />
              ) : blocks.map((block) => {
                const isEditing = editSession?.blockIndex === block.index;
                const matchedNotes = matchNotesForBlock(agentNotes, block, selectedPath);
                return (
                  <article key={block.id} className={`idocs-block${isEditing ? ' idocs-block--editing' : ''}${matchedNotes.length > 0 ? ' idocs-block--noted' : ''}`} data-testid={`doc-block-${block.index}`} data-block-kind={block.kind} onDoubleClick={() => { if (!isEditing) handleStartEdit(block); }}>
                    {!isEditing ? (
                      <div className="idocs-block__tools">
                        <button type="button" className="idocs-edit-pill" aria-label={`Edit block ${block.index + 1}`} onClick={() => handleStartEdit(block)}><Pencil {...ICON} /><span>Edit block</span></button>
                        <button type="button" className="idocs-edit-pill idocs-edit-pill--icon" aria-label="Ask agent to refine section" title="Ask agent to refine section" onClick={() => handleAskAgent(buildAskAgentRefineSectionPrompt(selectedPath, block))}><Sparkles {...ICON} /></button>
                      </div>
                    ) : null}
                    {isEditing && editSession ? (
                      <div className="idocs-editor">
                        <textarea className="idocs-editor__textarea" aria-label={`Inline markdown editor for block ${block.index + 1}`} value={editSession.draftRaw} autoFocus onChange={(e) => setEditSession((p) => (p ? { ...p, draftRaw: e.target.value } : null))} onKeyDown={(e) => {
                          if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); void handleSaveEdit(); }
                          else if (e.key === 'Escape') { e.preventDefault(); setEditSession(null); setConflict(null); }
                        }} />
                        <div className="idocs-editor__bar">
                          <span className="idocs-editor__hint">Ctrl/Cmd+Enter to save · Esc to cancel</span>
                          <div className="idocs-editor__actions">
                            <button type="button" className="idocs-btn idocs-btn--ghost" onClick={() => { setEditSession(null); setConflict(null); }}><X {...ICON} /><span>Cancel</span></button>
                            <button type="button" className="idocs-btn idocs-btn--subtle" onClick={() => void handleSaveEdit()}><Check {...ICON} /><span>Save block</span></button>
                          </div>
                        </div>
                      </div>
                    ) : renderBlockContent(block)}
                    {matchedNotes.length > 0 ? (
                      <div className="idocs-agent-notes" aria-label="Agent notes">
                        {matchedNotes.map((note) => (
                          <div key={note.id} className="idocs-agent-note" data-tone={note.tone} data-testid={`agent-note-${note.id}`}>
                            <span className="idocs-agent-note__author">{note.author}</span><span>{note.note}</span>
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </article>
                );
              })}
            </div>
          </div>
        </div>
      ) : activeStop ? (
        <div className="idocs-scroll">
          <div className="idocs-tour-layout">
            <nav className="idocs-tour-rail" aria-label="Tour stops">
              {tourStops.map((stop, idx) => {
                const isActive = idx === safeStopIndex;
                const isDone = idx < safeStopIndex;
                return (
                  <button key={stop.id} type="button" className="idocs-tour-stop" data-state={isActive ? 'active' : isDone ? 'done' : 'pending'} aria-current={isActive ? 'step' : undefined} onClick={() => setActiveStopIndex(idx)}>
                    <span className="idocs-tour-stop__marker" aria-hidden="true">{isDone ? <Check {...ICON} /> : isActive ? <span className="idocs-tour-stop__dot" /> : null}</span>
                    <span className="idocs-tour-stop__label">{stop.stepNumber}. {stop.title}</span>
                  </button>
                );
              })}
            </nav>
            <section className="idocs-tour-card" data-testid="guided-tour-active-stop">
              <div className="idocs-tour-card__header">
                <h3 className="idocs-tour-card__title">{activeStop.stepNumber}. {activeStop.title}</h3>
                <button type="button" className="idocs-btn" onClick={() => handleOpenFileInEditor(activeStop.filePath, activeStop.startLine)}><ExternalLink {...ICON} /><span>Open in editor</span></button>
              </div>
              <p className="idocs-tour-rationale">{activeStop.rationale}</p>
              <div className="idocs-tour-takeaway">{activeStop.keyTakeaway}</div>
              <div className="idocs-snippet-frame">
                <button type="button" className="idocs-snippet-frame__head" onClick={() => handleOpenFileInEditor(activeStop.filePath, activeStop.startLine)}>
                  <FileCode2 {...ICON} />
                  <span className="idocs-snippet-frame__path">{activeStop.filePath}:{activeStop.startLine}{activeStop.endLine > activeStop.startLine ? `-${activeStop.endLine}` : ''}</span>
                </button>
                {activeStop.diffSnippet ? (
                  <pre className="idocs-diff-snippet" aria-label="Diff snippet">
                    {buildNumberedDiffLines(activeStop.diffSnippet, activeStop.startLine).map((line) => (
                      <span key={line.key} className={`idocs-diff-line${line.isHunk ? ' idocs-diff-line--hunk' : line.isAdd ? ' idocs-diff-line--add' : line.isDel ? ' idocs-diff-line--del' : ''}`}>
                        <span className="idocs-diff-line__num" aria-hidden="true">{line.num}</span>
                        <span className="idocs-diff-line__text">{line.raw}</span>
                      </span>
                    ))}
                  </pre>
                ) : null}
              </div>
              <div className="idocs-tour-card__foot">
                <button type="button" className="idocs-btn idocs-btn--subtle" onClick={() => handleAskAgent(buildAskAgentAboutStopPrompt(activeStop, tourStops.length))}><Sparkles {...ICON} /><span>Ask agent about this stop</span></button>
              </div>
            </section>
          </div>
        </div>
      ) : (
        <InstrumentEmpty icon={<Compass {...ICON} />} title="No guided tour stops yet" hint="Modify files on your current branch or publish stops to interactive-docs.guided-tour." />
      )}

      <footer className="idocs-footer" aria-label="Document summary">
        {activeTab === 'docs' ? (
          <>
            <span className="idocs-footer__item">{blocks.length} blocks</span>
            <span className="idocs-footer__item">{checklistStats.total > 0 ? `${checklistStats.done}/${checklistStats.total} checks` : 'No checks'}</span>
            <span className="idocs-footer__item">{agentNotes.length} notes</span>
            <span className="idocs-footer__item idocs-footer__item--end">#{currentHash.slice(0, 6)}</span>
          </>
        ) : (
          <>
            <span className="idocs-footer__item">{git.branch || 'Guided walkthrough'}</span>
            <span className="idocs-footer__item idocs-footer__item--end">Left / Right arrows to step</span>
          </>
        )}
      </footer>
    </InstrumentShell>
  );
};

export default InteractiveDocsMod;
