import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, BookOpen, Check, ChevronLeft, ChevronRight, Compass, Copy, Edit3, ExternalLink, FileCode2, GitBranch, RefreshCw, Sparkles, X } from 'lucide-react';
import { useExtensionSharedState } from '../../../lib/extensions/extensionSharedBus';
import { isTauriEnvironment } from '../../../lib/ipc/core';
import { ensureFilesResource, listWorkspaceEntries, readFilesText, saveFilesText } from '../../../lib/ipc/files';
import { dispatchModIntent } from '../../../lib/mods/modIntentDispatcher';
import type { ModRendererProps } from '../../../lib/mods/modRendererRegistry';
import { useModHostSlice } from '../../../lib/mods/useModHostSlice';
import { InstrumentEmpty, InstrumentHeader, InstrumentRow, InstrumentShell, InstrumentTabs, InstrumentTelemetryStrip, type InstrumentTabItem, type InstrumentTelemetryItem } from '../kit/InstrumentPrimitives';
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

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.tagName === 'INPUT' ||
    target.tagName === 'TEXTAREA' ||
    target.tagName === 'SELECT' ||
    target.isContentEditable ||
    Boolean(target.closest('[contenteditable="true"]'))
  );
}

function renderInlineMarkdown(text: string): React.ReactNode {
  return text.split(/(`[^`]+`|\*\*[^*]+\*\*)/g).map((part, idx) => {
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return <code key={idx} className="idocs-inline-code">{part.slice(1, -1)}</code>;
    }
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return <strong key={idx}>{part.slice(2, -2)}</strong>;
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

function extractMermaidLabels(source: string): string[] {
  const labels: string[] = [];
  const regex = /\[([^\]]{1,40})\]/g;
  for (let m = regex.exec(source); m && labels.length < 8; m = regex.exec(source)) {
    const label = m[1].trim();
    if (label && !labels.includes(label)) labels.push(label);
  }
  return labels;
}

export const InteractiveDocsMod: React.FC<ModRendererProps> = ({
  region,
  slot,
  workspaceId,
  threadId,
  onOpenFile,
  onOpenInDock,
}) => {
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

  const filesResourceIdRef = useRef<string | null>(null);
  const memoryDocsRef = useRef<Map<string, { content: string; revision: string }>>(
    new Map([
      [
        FALLBACK_WELCOME_DOC_PATH,
        {
          content: FALLBACK_WELCOME_DOC_CONTENT,
          revision: `mem-${computeContentHash(FALLBACK_WELCOME_DOC_CONTENT)}`,
        },
      ],
    ])
  );

  const agentNotes = useMemo(() => hydrateAgentNotes(rawNotes), [rawNotes]);
  const externalRev = useMemo(() => hydrateExternalDocRevision(rawExtRev), [rawExtRev]);
  const externalRevRef = useRef(externalRev);
  externalRevRef.current = externalRev;

  const docEntries = useMemo<WorkspaceDocEntry[]>(() => {
    const discovered = discoverWorkspaceDocs(workspaceFiles, oddSpecs);
    return discovered.length > 0
      ? discovered
      : [{ path: FALLBACK_WELCOME_DOC_PATH, title: FALLBACK_WELCOME_DOC_PATH, group: 'root', badge: 'README' }];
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
    let total = 0;
    let done = 0;
    for (const b of blocks) {
      if (b.kind === 'checklist' && b.items) {
        total += b.items.length;
        done += b.items.filter((i) => i.checked).length;
      }
    }
    return { done, total };
  }, [blocks]);

  useEffect(() => {
    if (!workspaceId || !isTauriEnvironment()) return;
    let cancelled = false;
    listWorkspaceEntries(workspaceId, { maxFiles: 1500 })
      .then((res) => {
        if (!cancelled && Array.isArray(res.files)) setWorkspaceFiles(res.files);
      })
      .catch((err) => console.warn('[InteractiveDocsMod] Failed to list workspace entries:', err));
    return () => {
      cancelled = true;
    };
  }, [workspaceId]);

  useEffect(() => {
    if (docEntries.length > 0 && !docEntries.some((e) => e.path === selectedPath)) {
      setSelectedPath(docEntries[0].path);
    }
  }, [docEntries, selectedPath]);

  const getOrInitResourceId = useCallback(async (): Promise<string | null> => {
    if (!workspaceId || !isTauriEnvironment()) return null;
    if (filesResourceIdRef.current) return filesResourceIdRef.current;
    const res = await ensureFilesResource(workspaceId);
    filesResourceIdRef.current = res.resourceId;
    return res.resourceId;
  }, [workspaceId]);

  const readLatestDoc = useCallback(
    async (filePath: string): Promise<{ content: string; revision: string | null }> => {
      if (workspaceId && isTauriEnvironment()) {
        const resourceId = await getOrInitResourceId();
        if (resourceId) {
          const textRes = await readFilesText(workspaceId, resourceId, filePath);
          return { content: textRes.text, revision: textRes.revision ?? null };
        }
      }
      const latestExternal = externalRevRef.current;
      if (latestExternal && latestExternal.filePath === filePath) {
        return {
          content: latestExternal.content,
          revision: latestExternal.revision ?? `bus-${computeContentHash(latestExternal.content)}`,
        };
      }
      const cached = memoryDocsRef.current.get(filePath);
      if (cached) return cached;
      const fallback = `# ${filePath}\n\nDouble-click this paragraph to start documenting ${filePath}.`;
      const rev = `mem-${computeContentHash(fallback)}`;
      memoryDocsRef.current.set(filePath, { content: fallback, revision: rev });
      return { content: fallback, revision: rev };
    },
    [getOrInitResourceId, workspaceId]
  );

  const loadDocument = useCallback(
    async (filePath: string) => {
      setLoadingDoc(true);
      setEditSession(null);
      setConflict(null);
      try {
        const latest = await readLatestDoc(filePath);
        setDocContent(latest.content);
        setDocRevision(latest.revision);
        setStatusMessage(null);
      } catch (err) {
        console.warn('[InteractiveDocsMod] Failed to read document:', err);
        setStatusMessage('Unable to read file from disk');
      } finally {
        setLoadingDoc(false);
      }
    },
    [readLatestDoc]
  );

  useEffect(() => {
    void loadDocument(selectedPath);
  }, [loadDocument, selectedPath]);

  useEffect(() => {
    if (!externalRev || externalRev.filePath !== selectedPath) return;
    const extRev = externalRev.revision ?? `bus-${computeContentHash(externalRev.content)}`;
    memoryDocsRef.current.set(selectedPath, { content: externalRev.content, revision: extRev });
    if (!editSession) {
      setDocContent(externalRev.content);
      setDocRevision(extRev);
      setStatusMessage(externalRev.author ? `Updated by ${externalRev.author}` : 'Updated by agent');
    }
  }, [editSession, externalRev, selectedPath]);

  useEffect(() => {
    if (activeTab !== 'tour' || tourStops.length <= 1 || typeof window === 'undefined') return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (isEditableTarget(event.target) || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        setActiveStopIndex((prev) => Math.max(0, prev - 1));
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        setActiveStopIndex((prev) => Math.min(tourStops.length - 1, prev + 1));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeTab, tourStops.length]);

  const persistContent = useCallback(
    async (filePath: string, nextContent: string, expectedRevision: string | null): Promise<string> => {
      if (workspaceId && isTauriEnvironment()) {
        const resourceId = await getOrInitResourceId();
        if (resourceId) {
          const saved = await saveFilesText(
            workspaceId,
            resourceId,
            filePath,
            expectedRevision ?? '',
            nextContent
          );
          return saved.revision ?? `disk-${computeContentHash(nextContent)}`;
        }
      }
      const nextRev = `mem-${computeContentHash(nextContent)}`;
      memoryDocsRef.current.set(filePath, { content: nextContent, revision: nextRev });
      return nextRev;
    },
    [getOrInitResourceId, workspaceId]
  );

  const commitDocumentChange = useCallback(
    async (params: {
      blockIndex: number;
      baseHash: string;
      baseRevision: string | null;
      proposedContent: string;
      forceOverwrite?: boolean;
      overrideRevision?: string | null;
    }) => {
      const { blockIndex, baseHash, baseRevision, proposedContent, forceOverwrite, overrideRevision } = params;
      const checkConflict = (latest: { content: string; revision: string | null }) =>
        detectAgentConflict({
          filePath: selectedPath,
          blockIndex,
          baseHash,
          baseRevision,
          latestContent: latest.content,
          latestRevision: latest.revision,
          proposedContent,
        });
      try {
        const latest = await readLatestDoc(selectedPath);
        if (!forceOverwrite) {
          const detected = checkConflict(latest);
          if (detected) {
            setConflict(detected);
            setStatusMessage('Conflict detected');
            return false;
          }
        }
        const nextRev = await persistContent(selectedPath, proposedContent, overrideRevision ?? latest.revision ?? baseRevision);
        setDocContent(proposedContent);
        setDocRevision(nextRev);
        setEditSession(null);
        setConflict(null);
        setStatusMessage('Saved');
        return true;
      } catch (err) {
        console.warn('[InteractiveDocsMod] Save failed, checking for external conflict:', err);
        try {
          const detected = checkConflict(await readLatestDoc(selectedPath));
          if (detected) {
            setConflict(detected);
            setStatusMessage('Conflict detected');
            return false;
          }
        } catch (readErr) {
          console.warn('[InteractiveDocsMod] Re-read after save error failed:', readErr);
        }
        setStatusMessage('Save failed');
        return false;
      }
    },
    [persistContent, readLatestDoc, selectedPath]
  );

  const handleStartEdit = useCallback(
    (block: DocBlock) => {
      setConflict(null);
      setEditSession({
        filePath: selectedPath,
        blockIndex: block.index,
        originalRaw: block.raw,
        draftRaw: block.raw,
        baseHash: computeContentHash(docContent),
        baseRevision: docRevision,
        startedAtMs: Date.now(),
      });
    },
    [docContent, docRevision, selectedPath]
  );

  const handleSaveEdit = useCallback(async () => {
    if (!editSession) return;
    await commitDocumentChange({
      blockIndex: editSession.blockIndex,
      baseHash: editSession.baseHash,
      baseRevision: editSession.baseRevision,
      proposedContent: replaceBlockInMarkdown(docContent, editSession.blockIndex, editSession.draftRaw),
    });
  }, [commitDocumentChange, docContent, editSession]);

  const handleToggleChecklist = useCallback(
    async (blockIndex: number, itemIndex: number) => {
      await commitDocumentChange({
        blockIndex,
        baseHash: computeContentHash(docContent),
        baseRevision: docRevision,
        proposedContent: toggleChecklistItemInMarkdown(docContent, blockIndex, itemIndex),
      });
    },
    [commitDocumentChange, docContent, docRevision]
  );

  const handleCopyText = useCallback(async (key: string, text: string) => {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      }
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((curr) => (curr === key ? null : curr)), 1500);
    } catch (err) {
      console.warn('[InteractiveDocsMod] Clipboard write failed:', err);
    }
  }, []);

  const handleOpenFileInEditor = useCallback(
    (filePath: string, line?: number) => {
      if (onOpenFile) {
        onOpenFile(filePath, line);
        return;
      }
      dispatchModIntent(
        { type: 'file.open', path: filePath, ...(line ? { line } : {}) },
        { explicitUserGesture: true, sourceModId: 'interactive-docs' }
      );
    },
    [onOpenFile]
  );

  const handleAskAgent = useCallback(
    (text: string) => {
      dispatchModIntent(
        { type: 'prompt.insert', text, submit: false, ...(threadId ? { threadId } : {}) },
        { explicitUserGesture: true, sourceModId: 'interactive-docs' }
      );
    },
    [threadId]
  );

  if (region === 'sidebar' || slot === 'sidebar.mod-dock') {
    return (
      <InstrumentShell surface="chrome" density="compact" className="idocs-root">
        <InstrumentHeader icon={<BookOpen size={13} />} title="Interactive Docs" badge={`${tourStops.length} stops`} tone="accent" />
        <div className="idocs-sidebar-card">
          <InstrumentRow
            leading={<FileCode2 size={13} />}
            primary={selectedPath}
            secondary={`${blocks.length} blocks · ${agentNotes.length} notes`}
            onClick={() => onOpenInDock?.()}
          />
          <button
            type="button"
            className="idocs-btn idocs-btn--primary"
            onClick={() =>
              dispatchModIntent(
                { type: 'overlay.open', modId: 'interactive-docs', overlayKind: 'dialog', widthPx: 920, heightPx: 640, anchor: 'center' },
                { explicitUserGesture: true, sourceModId: 'interactive-docs' }
              )
            }
          >
            <ExternalLink size={12} aria-hidden="true" />
            <span>Open Interactive Docs</span>
          </button>
        </div>
      </InstrumentShell>
    );
  }

  const tabs: InstrumentTabItem[] = [
    { id: 'docs', label: 'Docs & Specs', count: docEntries.length, icon: <BookOpen size={12} /> },
    { id: 'tour', label: 'Guided Tour', count: tourStops.length, icon: <Compass size={12} /> },
  ];

  const telemetryItems: InstrumentTelemetryItem[] = [
    { id: 'blocks', label: 'Blocks', value: blocks.length, tone: 'neutral' },
    {
      id: 'checks',
      label: 'Checklist',
      value: checklistStats.total > 0 ? `${checklistStats.done}/${checklistStats.total}` : '—',
      tone: checklistStats.total > 0 && checklistStats.done === checklistStats.total ? 'ok' : 'accent',
      sparkPct: checklistStats.total > 0 ? Math.round((checklistStats.done / checklistStats.total) * 100) : undefined,
    },
    { id: 'notes', label: 'Agent notes', value: agentNotes.length, tone: agentNotes.length > 0 ? 'accent' : 'neutral' },
    { id: 'rev', label: 'Hash', value: `#${currentHash.slice(0, 6)}`, tone: 'neutral' },
  ];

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
            <li
              key={`${block.id}-item-${itemIdx}`}
              className="idocs-checklist__item"
              data-checked={item.checked ? 'true' : 'false'}
              style={{ paddingLeft: `${Math.min(24, item.indent * 6)}px` }}
            >
              <input
                type="checkbox"
                className="idocs-checklist__checkbox"
                checked={item.checked}
                aria-label={`Toggle checklist item: ${item.text}`}
                onChange={() => void handleToggleChecklist(block.index, itemIdx)}
              />
              <span className="idocs-checklist__label">{renderInlineMarkdown(item.text)}</span>
            </li>
          ))}
        </ul>
      );
    }
    if (block.kind === 'quote') {
      return <blockquote className="idocs-quote">{renderInlineMarkdown(block.text)}</blockquote>;
    }
    if (block.kind === 'mermaid' || block.kind === 'math' || block.kind === 'code') {
      const label = block.kind === 'mermaid' ? 'Mermaid Diagram' : block.kind === 'math' ? 'Math Expression' : block.language || 'code';
      const mermaidNodes = block.kind === 'mermaid' ? extractMermaidLabels(block.text) : [];
      return (
        <div className="idocs-code-card" data-block-kind={block.kind}>
          <div className="idocs-code-card__head">
            <span>{label}</span>
            <button type="button" className="idocs-btn" onClick={() => void handleCopyText(block.id, block.text)}>
              {copiedKey === block.id ? <Check size={11} /> : <Copy size={11} />}
              <span>{copiedKey === block.id ? 'Copied' : 'Copy'}</span>
            </button>
          </div>
          {mermaidNodes.length > 0 ? (
            <div className="idocs-mermaid-nodes" aria-label="Diagram nodes">
              {mermaidNodes.map((n) => <span key={n} className="idocs-mermaid-chip">{n}</span>)}
            </div>
          ) : null}
          {block.kind === 'math' ? (
            <div className="idocs-math-display">{block.text}</div>
          ) : (
            <pre className="idocs-code-card__pre"><code>{block.text}</code></pre>
          )}
        </div>
      );
    }
    return <p className="idocs-paragraph">{renderInlineMarkdown(block.text)}</p>;
  };

  return (
    <InstrumentShell surface="canvas" density="compact" className="idocs-root">
      <InstrumentHeader
        icon={<BookOpen size={14} />}
        title="Interactive Docs"
        subtitle={activeTab === 'docs' ? selectedPath : git.branch || 'Guided walkthrough'}
        badge={activeTab === 'docs' ? `${blocks.length} blocks` : `${tourStops.length} stops`}
        tone="accent"
        actions={
          <>
            <button type="button" className="idocs-btn idocs-btn--icon" title="Reload active document" aria-label="Reload active document" onClick={() => void loadDocument(selectedPath)} disabled={loadingDoc}>
              <RefreshCw size={12} />
            </button>
            <button type="button" className="idocs-btn" onClick={() => handleOpenFileInEditor(activeTab === 'tour' && activeStop ? activeStop.filePath : selectedPath, activeTab === 'tour' && activeStop ? activeStop.startLine : 1)}>
              <ExternalLink size={11} aria-hidden="true" />
              <span>Open</span>
            </button>
          </>
        }
      />

      <InstrumentTabs tabs={tabs} activeId={activeTab} onChange={(id) => setActiveTab(id as InteractiveDocsTab)} ariaLabel="Interactive Docs views" />

      {activeTab === 'docs' ? (
        <>
          <div className="idocs-toolbar">
            <select aria-label="Select workspace document" className="idocs-select" value={selectedPath} onChange={(e) => setSelectedPath(e.target.value)}>
              {docEntries.map((entry) => (
                <option key={entry.path} value={entry.path}>{entry.path} {entry.badge ? `(${entry.badge})` : ''}</option>
              ))}
            </select>
            {statusMessage ? (
              <span className="idocs-status-pill" data-tone={conflict ? 'warn' : statusMessage === 'Saved' ? 'ok' : 'accent'}>{statusMessage}</span>
            ) : null}
          </div>

          <InstrumentTelemetryStrip items={telemetryItems} ariaLabel="Document summary" />

          {conflict ? (
            <div className="idocs-conflict-banner" role="alert" data-testid="agent-conflict-banner">
              <div className="idocs-conflict-banner__head">
                <AlertTriangle size={14} aria-hidden="true" />
                <span>Agent modified this file while you were editing</span>
              </div>
              <p className="idocs-conflict-banner__copy">
                Your edit was paused to prevent overwriting external changes to <strong>{conflict.filePath}</strong>. Choose how to resolve:
              </p>
              <div className="idocs-conflict-banner__actions">
                <button type="button" className="idocs-btn idocs-btn--warn" onClick={() => void commitDocumentChange({ blockIndex: conflict.blockIndex, baseHash: conflict.latestHash, baseRevision: conflict.latestRevision, proposedContent: conflict.proposedContent, forceOverwrite: true, overrideRevision: conflict.latestRevision })}>
                  Keep mine
                </button>
                <button type="button" className="idocs-btn idocs-btn--primary" onClick={() => { setDocContent(conflict.latestContent); setDocRevision(conflict.latestRevision); setEditSession(null); setConflict(null); setStatusMessage('Reloaded agent version'); }}>
                  Reload agent version
                </button>
                <button type="button" className="idocs-btn" onClick={() => void handleCopyText('conflict-diff', conflict.diffText)}>
                  <Copy size={11} aria-hidden="true" />
                  <span>{copiedKey === 'conflict-diff' ? 'Diff copied' : 'Copy diff'}</span>
                </button>
              </div>
            </div>
          ) : null}

          <div className="idocs-scroll" data-testid="interactive-docs-blocks">
            {blocks.length === 0 ? (
              <InstrumentEmpty icon={<BookOpen size={16} />} title="Empty document" hint="Select another Markdown spec or open this file in the editor to add content." />
            ) : (
              blocks.map((block) => {
                const isEditing = editSession?.blockIndex === block.index;
                const matchedNotes = matchNotesForBlock(agentNotes, block, selectedPath);
                return (
                  <article
                    key={block.id}
                    className={`idocs-block${isEditing ? ' idocs-block--editing' : ''}${matchedNotes.length > 0 ? ' idocs-block--noted' : ''}`}
                    data-testid={`doc-block-${block.index}`}
                    data-block-kind={block.kind}
                    onDoubleClick={() => { if (!isEditing) handleStartEdit(block); }}
                  >
                    {!isEditing ? (
                      <div className="idocs-block__tools">
                        <button type="button" className="idocs-btn" onClick={() => handleStartEdit(block)} aria-label={`Edit block ${block.index + 1}`}>
                          <Edit3 size={11} aria-hidden="true" /><span>Edit</span>
                        </button>
                        <button type="button" className="idocs-btn idocs-btn--primary" onClick={() => handleAskAgent(buildAskAgentRefineSectionPrompt(selectedPath, block))}>
                          <Sparkles size={11} aria-hidden="true" /><span>Ask agent to refine section</span>
                        </button>
                      </div>
                    ) : null}

                    {isEditing && editSession ? (
                      <div className="idocs-editor">
                        <textarea
                          className="idocs-editor__textarea"
                          aria-label={`Inline markdown editor for block ${block.index + 1}`}
                          value={editSession.draftRaw}
                          autoFocus
                          onChange={(e) => setEditSession((prev) => (prev ? { ...prev, draftRaw: e.target.value } : null))}
                          onKeyDown={(e) => {
                            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); void handleSaveEdit(); }
                            else if (e.key === 'Escape') { e.preventDefault(); setEditSession(null); setConflict(null); }
                          }}
                        />
                        <div className="idocs-editor__bar">
                          <span className="idocs-editor__hint">Ctrl/Cmd+Enter to save · Esc to cancel</span>
                          <div className="idocs-editor__actions">
                            <button type="button" className="idocs-btn" onClick={() => { setEditSession(null); setConflict(null); }}>
                              <X size={11} aria-hidden="true" /><span>Cancel</span>
                            </button>
                            <button type="button" className="idocs-btn idocs-btn--primary" onClick={() => void handleSaveEdit()}>
                              <Check size={11} aria-hidden="true" /><span>Save block</span>
                            </button>
                          </div>
                        </div>
                      </div>
                    ) : renderBlockContent(block)}

                    {matchedNotes.length > 0 ? (
                      <div className="idocs-agent-notes" aria-label="Agent notes">
                        {matchedNotes.map((note) => (
                          <div key={note.id} className="idocs-agent-note" data-tone={note.tone} data-testid={`agent-note-${note.id}`}>
                            <span className="idocs-agent-note__author">{note.author}</span>
                            <span>{note.note}</span>
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </article>
                );
              })
            )}
          </div>
        </>
      ) : activeStop ? (
        <>
          <div className="idocs-tour-nav">
            <span className="idocs-status-pill" data-tone="accent" data-testid="tour-progress-label">
              Stop {activeStop.stepNumber} / {tourStops.length}
            </span>
            <div className="idocs-tour-dots" role="navigation" aria-label="Tour stops">
              {tourStops.map((stop, idx) => (
                <button key={stop.id} type="button" className="idocs-tour-dot" aria-label={`Go to stop ${stop.stepNumber}: ${stop.title}`} aria-current={idx === safeStopIndex ? 'step' : undefined} onClick={() => setActiveStopIndex(idx)} />
              ))}
            </div>
            <div className="idocs-editor__actions">
              <button type="button" className="idocs-btn" disabled={safeStopIndex <= 0} onClick={() => setActiveStopIndex((p) => Math.max(0, p - 1))}>
                <ChevronLeft size={12} aria-hidden="true" /><span>Prev</span>
              </button>
              <button type="button" className="idocs-btn" disabled={safeStopIndex >= tourStops.length - 1} onClick={() => setActiveStopIndex((p) => Math.min(tourStops.length - 1, p + 1))}>
                <span>Next</span><ChevronRight size={12} aria-hidden="true" />
              </button>
            </div>
          </div>

          <div className="idocs-scroll">
            <section className="idocs-tour-card" data-testid="guided-tour-active-stop">
              <div className="idocs-tour-card__header">
                <h3 className="idocs-tour-card__title">{activeStop.title}</h3>
                <button type="button" className="idocs-file-badge" onClick={() => handleOpenFileInEditor(activeStop.filePath, activeStop.startLine)}>
                  <FileCode2 size={12} aria-hidden="true" />
                  <span>{activeStop.filePath}:{activeStop.startLine}{activeStop.endLine > activeStop.startLine ? `-${activeStop.endLine}` : ''}</span>
                </button>
              </div>
              <div className="idocs-tour-takeaway">{activeStop.keyTakeaway}</div>
              <p className="idocs-tour-rationale">{activeStop.rationale}</p>
              {activeStop.diffSnippet ? (
                <pre className="idocs-diff-snippet" aria-label="Diff snippet">
                  {activeStop.diffSnippet.split('\n').map((line, idx) => (
                    <span key={idx} className={`idocs-diff-line${line.startsWith('@@') ? ' idocs-diff-line--hunk' : line.startsWith('+') ? ' idocs-diff-line--add' : line.startsWith('-') ? ' idocs-diff-line--del' : ''}`}>{line}</span>
                  ))}
                </pre>
              ) : null}
              <div className="idocs-tour-actions">
                <button type="button" className="idocs-btn" onClick={() => handleOpenFileInEditor(activeStop.filePath, activeStop.startLine)}>
                  <ExternalLink size={12} aria-hidden="true" /><span>Open in Editor</span>
                </button>
                <button type="button" className="idocs-btn idocs-btn--primary" onClick={() => handleAskAgent(buildAskAgentAboutStopPrompt(activeStop, tourStops.length))}>
                  <Sparkles size={12} aria-hidden="true" /><span>Ask agent about this stop</span>
                </button>
              </div>
            </section>
            <div className="idocs-tour-list" aria-label="All tour stops">
              {tourStops.map((stop, idx) => (
                <InstrumentRow key={stop.id} leading={<GitBranch size={12} />} primary={`${stop.stepNumber}. ${stop.title}`} secondary={`${stop.filePath}:${stop.startLine}`} selected={idx === safeStopIndex} tone={idx === safeStopIndex ? 'accent' : 'neutral'} onClick={() => setActiveStopIndex(idx)} />
              ))}
            </div>
          </div>
        </>
      ) : (
        <InstrumentEmpty icon={<Compass size={16} />} title="No guided tour stops yet" hint="Modify files on your current branch or let an agent publish a walkthrough to interactive-docs.guided-tour." />
      )}
    </InstrumentShell>
  );
};

export default InteractiveDocsMod;
