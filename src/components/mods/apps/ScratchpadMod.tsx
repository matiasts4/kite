import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  AtSign,
  Bookmark,
  Check,
  CheckSquare,
  Copy,
  Download,
  Eraser,
  FileCode2,
  NotebookPen,
  Pencil,
  Plus,
  Send,
  Square,
  X,
} from 'lucide-react';
import { getAppLocale, translate, useMessages, type AppLocale } from '../../../lib/i18n';
import { modsPrimaryMessages } from '../../../lib/i18n/messages/modsPrimary';
import { readModState, writeModState } from '../../../lib/ipc/modCatalog';
import { dispatchModIntent } from '../../../lib/mods/modIntentDispatcher';
import type { ModRegion, ModWidgetAction } from '../../../lib/mods/modTypes';
import type { ModRuntimeDataContext } from '../DeclarativeModRenderer';
import { Icon } from '../../ui/Icon';
import { PanelHeader, PanelShell, PanelToolbar } from '../../ui/PanelPrimitives';
import './scratchpad-mod.css';

export interface InteractiveModProps {
  region: ModRegion;
  data: ModRuntimeDataContext;
  onAction: (action: ModWidgetAction) => void;
  onOpenInDock?: () => void;
  workspaceId?: string | null;
}

export interface ScratchpadNote {
  id: string;
  title: string;
  content: string;
  updatedAt: number;
}

export interface PinboardBookmark {
  id: string;
  path: string;
  line?: number;
  label?: string;
  createdAt: number;
}

export interface ScratchpadStorageState {
  activeNoteId: string;
  notes: ScratchpadNote[];
  bookmarks: PinboardBookmark[];
}

export const SCRATCHPAD_STORAGE_KEY = 'kite.mod.scratchpad.v1';
export const MAX_SCRATCHPAD_NOTES = 5;
export const MAX_PINBOARD_BOOKMARKS = 16;
const COPY_FEEDBACK_MS = 1800;

type EditorViewMode = 'write' | 'preview';
type PinboardScope = 'workspace' | 'global';

function storageKeyForScope(scopeKey: string): string {
  return scopeKey === 'global' ? SCRATCHPAD_STORAGE_KEY : `${SCRATCHPAD_STORAGE_KEY}:${scopeKey}`;
}

function createDefaultNote(index = 1, locale: AppLocale = getAppLocale()): ScratchpadNote {
  return {
    id: `note-${Date.now()}-${index}`,
    title: translate(modsPrimaryMessages, 'scratchpadNoteTitle', { index }, locale),
    content: '',
    updatedAt: Date.now(),
  };
}

function createDefaultScratchpadState(locale: AppLocale = getAppLocale()): ScratchpadStorageState {
  const fallback: ScratchpadNote = {
    id: 'note-1',
    title: translate(modsPrimaryMessages, 'scratchpadNoteTitle', { index: 1 }, locale),
    content: '',
    updatedAt: Date.now(),
  };
  return { activeNoteId: fallback.id, notes: [fallback], bookmarks: [] };
}

function sanitizeBookmarks(raw: unknown): PinboardBookmark[] {
  if (!Array.isArray(raw)) return [];
  const clean: PinboardBookmark[] = [];
  for (const entry of raw.slice(0, MAX_PINBOARD_BOOKMARKS)) {
    if (!entry || typeof entry !== 'object') continue;
    const item = entry as Partial<PinboardBookmark>;
    if (typeof item.path !== 'string' || !item.path.trim()) continue;
    const line =
      typeof item.line === 'number' && Number.isInteger(item.line) && item.line >= 1
        ? item.line
        : undefined;
    clean.push({
      id: typeof item.id === 'string' && item.id.trim() ? item.id : `bm-${clean.length + 1}`,
      path: item.path.trim(),
      ...(line !== undefined ? { line } : {}),
      ...(typeof item.label === 'string' && item.label.trim() ? { label: item.label.trim() } : {}),
      createdAt: typeof item.createdAt === 'number' ? item.createdAt : Date.now(),
    });
  }
  return clean;
}

function sanitizeScratchpadObject(
  parsed: Partial<ScratchpadStorageState>,
  locale: AppLocale = getAppLocale()
): ScratchpadStorageState {
  const notes = Array.isArray(parsed.notes)
    ? parsed.notes
        .filter(
          (n): n is ScratchpadNote =>
            Boolean(n) &&
            typeof n.id === 'string' &&
            typeof n.title === 'string' &&
            typeof n.content === 'string'
        )
        .slice(0, MAX_SCRATCHPAD_NOTES)
        .map((n, idx) => ({
          id: n.id || `note-${idx + 1}`,
          title: n.title.trim() || translate(modsPrimaryMessages, 'scratchpadNoteTitle', { index: idx + 1 }, locale),
          content: n.content,
          updatedAt: typeof n.updatedAt === 'number' ? n.updatedAt : Date.now(),
        }))
    : [];
  const bookmarks = sanitizeBookmarks(parsed.bookmarks);
  if (notes.length === 0) {
    return { ...createDefaultScratchpadState(locale), bookmarks };
  }
  const activeNoteId = notes.some((n) => n.id === parsed.activeNoteId)
    ? (parsed.activeNoteId as string)
    : notes[0].id;
  return { activeNoteId, notes, bookmarks };
}

function readScratchpadStorageRaw(scopeKey: string): string | null {
  if (typeof window === 'undefined' || !window.localStorage) return null;
  try {
    return window.localStorage.getItem(storageKeyForScope(scopeKey));
  } catch {
    return null;
  }
}

function parseScratchpadRaw(raw: string | null): ScratchpadStorageState {
  if (!raw) return createDefaultScratchpadState();
  try {
    return sanitizeScratchpadObject(JSON.parse(raw) as Partial<ScratchpadStorageState>);
  } catch (err) {
    console.warn('[ScratchpadMod] Failed to load notes from localStorage:', err);
    return createDefaultScratchpadState();
  }
}

interface ScopedStoreSlot {
  lastSyncedRaw: string | null;
  state: ScratchpadStorageState;
}

const scopedStoreCache = new Map<string, ScopedStoreSlot>();
const scratchpadListeners = new Set<() => void>();
let scratchpadStorageListening = false;

function emitScratchpadStore(): void {
  for (const listener of scratchpadListeners) {
    listener();
  }
}

function getOrSyncScopeSlot(scopeKey: string): ScopedStoreSlot {
  const raw = readScratchpadStorageRaw(scopeKey);
  const existing = scopedStoreCache.get(scopeKey);
  if (!existing) {
    const slot: ScopedStoreSlot = { lastSyncedRaw: raw, state: parseScratchpadRaw(raw) };
    scopedStoreCache.set(scopeKey, slot);
    return slot;
  }
  if (raw !== existing.lastSyncedRaw) {
    existing.lastSyncedRaw = raw;
    existing.state = parseScratchpadRaw(raw);
  }
  return existing;
}

function handleScratchpadStorageEvent(event: StorageEvent): void {
  if (event.key !== null && !event.key.startsWith(SCRATCHPAD_STORAGE_KEY)) return;
  let changed = false;
  for (const [scopeKey, slot] of scopedStoreCache.entries()) {
    const raw = readScratchpadStorageRaw(scopeKey);
    if (raw !== slot.lastSyncedRaw) {
      slot.lastSyncedRaw = raw;
      slot.state = parseScratchpadRaw(raw);
      changed = true;
    }
  }
  if (changed) emitScratchpadStore();
}

function persistScratchpadState(
  scopeKey: string,
  state: ScratchpadStorageState,
  workspaceScopeId: string | null,
  syncIpc: boolean
): void {
  const slot = scopedStoreCache.get(scopeKey) ?? { lastSyncedRaw: null, state };
  slot.state = state;
  scopedStoreCache.set(scopeKey, slot);
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      const serialized = JSON.stringify(state);
      window.localStorage.setItem(storageKeyForScope(scopeKey), serialized);
      slot.lastSyncedRaw = serialized;
    } catch (err) {
      console.warn('[ScratchpadMod] Failed to save notes to localStorage:', err);
      slot.lastSyncedRaw = readScratchpadStorageRaw(scopeKey);
    }
  }
  if (syncIpc) {
    void writeModState(
      'scratchpad',
      {
        activeNoteId: state.activeNoteId,
        notes: state.notes,
        bookmarks: state.bookmarks,
      },
      workspaceScopeId
    ).catch((err) => {
      console.warn('[ScratchpadMod] Failed to sync pinboard state via IPC:', err);
    });
  }
}

function subscribeScratchpadStore(listener: () => void): () => void {
  scratchpadListeners.add(listener);
  if (typeof window !== 'undefined' && !scratchpadStorageListening) {
    window.addEventListener('storage', handleScratchpadStorageEvent);
    scratchpadStorageListening = true;
  }
  return () => {
    scratchpadListeners.delete(listener);
    if (scratchpadListeners.size === 0 && typeof window !== 'undefined' && scratchpadStorageListening) {
      window.removeEventListener('storage', handleScratchpadStorageEvent);
      scratchpadStorageListening = false;
    }
  };
}

function updateScratchpadStore(
  scopeKey: string,
  workspaceScopeId: string | null,
  updater: (prev: ScratchpadStorageState) => ScratchpadStorageState,
  syncIpc = true
): void {
  const current = getOrSyncScopeSlot(scopeKey).state;
  const next = updater(current);
  if (next === current) return;
  persistScratchpadState(scopeKey, next, workspaceScopeId, syncIpc);
  emitScratchpadStore();
}

export function useScratchpadStore(scopeKey = 'global'): ScratchpadStorageState {
  const getSnapshot = useCallback(() => getOrSyncScopeSlot(scopeKey).state, [scopeKey]);
  return useSyncExternalStore(subscribeScratchpadStore, getSnapshot, getSnapshot);
}

export function resetScratchpadStoreForTests(): void {
  scopedStoreCache.clear();
  emitScratchpadStore();
}

function parseBookmarkInput(raw: string): { path: string; line?: number } | null {
  const trimmed = raw.trim().replace(/^@+/, '').replace(/\\/g, '/');
  if (!trimmed || trimmed.length > 260 || trimmed.includes('..') || trimmed.startsWith('/')) {
    return null;
  }
  const match = trimmed.match(/^(.+?):(\d+)$/);
  if (match) {
    const filePath = match[1].trim();
    const line = Number.parseInt(match[2], 10);
    if (!filePath || !Number.isInteger(line) || line < 1) return null;
    return { path: filePath, line };
  }
  return { path: trimmed };
}

function formatBookmarkRef(bm: Pick<PinboardBookmark, 'path' | 'line'>): string {
  return bm.line !== undefined ? `${bm.path}:${bm.line}` : bm.path;
}

function toggleMarkdownCheckboxAtLine(content: string, targetLineIdx: number): string {
  const lines = content.split(/\r?\n/);
  const line = lines[targetLineIdx];
  if (line === undefined) return content;
  const match = line.match(/^([-*]\s+\[)([xX\s])(\]\s+.*)$/);
  if (!match) return content;
  const nextMark = match[2].toLowerCase() === 'x' ? ' ' : 'x';
  lines[targetLineIdx] = `${match[1]}${nextMark}${match[3]}`;
  return lines.join('\n');
}

function renderInlineMarkdown(text: string): React.ReactNode[] {
  return text.split(/(`[^`]+`|\*\*[^*]+\*\*)/g).map((part, idx) => {
    if (part.startsWith('`') && part.endsWith('`') && part.length >= 2) {
      return <code key={idx} className="sp-md__code">{part.slice(1, -1)}</code>;
    }
    if (part.startsWith('**') && part.endsWith('**') && part.length >= 4) {
      return <strong key={idx}>{part.slice(2, -2)}</strong>;
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

function renderMarkdownBlocks(
  content: string,
  onToggleCheckbox: (lineIdx: number) => void,
  locale: AppLocale
): React.ReactNode {
  if (!content.trim()) {
    return (
      <p className="sp-md__empty">
        {translate(modsPrimaryMessages, 'scratchpadPreviewEmpty', undefined, locale)}
      </p>
    );
  }
  const lines = content.split(/\r?\n/);
  const nodes: React.ReactNode[] = [];
  let listItems: React.ReactNode[] = [];
  let checklistItems: React.ReactNode[] = [];
  let inFence = false;
  let fenceLang = '';
  let fenceLines: string[] = [];
  let fenceStart = 0;

  const flushLists = (keyPrefix: number) => {
    if (listItems.length > 0) {
      nodes.push(<ul key={`ul-${keyPrefix}`} className="sp-md__list">{listItems}</ul>);
      listItems = [];
    }
    if (checklistItems.length > 0) {
      nodes.push(<ul key={`cl-${keyPrefix}`} className="sp-md__checklist">{checklistItems}</ul>);
      checklistItems = [];
    }
  };

  const flushFence = (keyIdx: number) => {
    nodes.push(
      <div key={`code-${keyIdx}`} className="sp-md__codeblock">
        <div className="sp-md__codebar">
          {fenceLang || translate(modsPrimaryMessages, 'scratchpadCodeLabel', undefined, locale)}
        </div>
        <pre className="sp-md__pre">
          <code>{fenceLines.join('\n')}</code>
        </pre>
      </div>
    );
    inFence = false;
    fenceLang = '';
    fenceLines = [];
  };

  lines.forEach((line, idx) => {
    const trimmed = line.trim();
    if (trimmed.startsWith('```')) {
      if (!inFence) {
        flushLists(idx);
        inFence = true;
        fenceStart = idx;
        fenceLang = trimmed.slice(3).trim();
        fenceLines = [];
      } else {
        flushFence(fenceStart);
      }
      return;
    }
    if (inFence) {
      fenceLines.push(line);
      return;
    }

    const checkMatch = line.match(/^[-*]\s+\[([xX\s])\]\s+(.*)$/);
    if (checkMatch) {
      if (listItems.length > 0) flushLists(idx);
      const checked = checkMatch[1].toLowerCase() === 'x';
      checklistItems.push(
        <li key={`c-${idx}`} className={`sp-md__check-item${checked ? ' sp-md__check-item--done' : ''}`}>
          <button
            type="button"
            role="checkbox"
            aria-checked={checked}
            className="sp-md__check-btn"
            data-testid={`sp-preview-checkbox-${idx}`}
            onClick={() => onToggleCheckbox(idx)}
          >
            {checked ? (
              <CheckSquare size={13} className="sp-md__check-icon" aria-hidden="true" />
            ) : (
              <Square size={13} className="sp-md__check-icon" aria-hidden="true" />
            )}
            <span>{renderInlineMarkdown(checkMatch[2])}</span>
          </button>
        </li>
      );
      return;
    }
    const bulletMatch = line.match(/^[-*]\s+(.*)$/);
    if (bulletMatch) {
      if (checklistItems.length > 0) flushLists(idx);
      listItems.push(<li key={`li-${idx}`}>{renderInlineMarkdown(bulletMatch[1])}</li>);
      return;
    }
    flushLists(idx);
    if (!trimmed) nodes.push(<div key={`sp-${idx}`} className="sp-md__spacer" aria-hidden="true" />);
    else if (line.startsWith('### ')) nodes.push(<h3 key={`h3-${idx}`} className="sp-md__h3">{renderInlineMarkdown(line.slice(4))}</h3>);
    else if (line.startsWith('## ')) nodes.push(<h2 key={`h2-${idx}`} className="sp-md__h2">{renderInlineMarkdown(line.slice(3))}</h2>);
    else if (line.startsWith('# ')) nodes.push(<h1 key={`h1-${idx}`} className="sp-md__h1">{renderInlineMarkdown(line.slice(2))}</h1>);
    else nodes.push(<p key={`p-${idx}`} className="sp-md__p">{renderInlineMarkdown(line)}</p>);
  });

  if (inFence) flushFence(fenceStart);
  flushLists(lines.length);
  return nodes;
}

export const ScratchpadMod: React.FC<InteractiveModProps> = ({ region, onOpenInDock, workspaceId }) => {
  const { locale, t } = useMessages(modsPrimaryMessages);
  const trimmedWsId = workspaceId?.trim() || null;
  const [scope, setScope] = useState<PinboardScope>(() => (trimmedWsId ? 'workspace' : 'global'));
  const effectiveScope: PinboardScope = trimmedWsId ? scope : 'global';
  const scopeKey = effectiveScope === 'workspace' && trimmedWsId ? `ws:${trimmedWsId}` : 'global';
  const workspaceScopeId = effectiveScope === 'workspace' ? trimmedWsId : null;

  const store = useScratchpadStore(scopeKey);
  const [viewMode, setViewMode] = useState<EditorViewMode>('write');
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [bookmarkDraft, setBookmarkDraft] = useState('');
  const [quickCaptureDraft, setQuickCaptureDraft] = useState('');
  const [copied, setCopied] = useState(false);
  const [exported, setExported] = useState(false);

  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const exportTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const renameInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setScope(trimmedWsId ? 'workspace' : 'global');
  }, [trimmedWsId]);

  useEffect(() => {
    let cancelled = false;
    void readModState('scratchpad', workspaceScopeId)
      .then((dto) => {
        if (cancelled || !dto?.values || Object.keys(dto.values).length === 0) return;
        const hydrated = sanitizeScratchpadObject(dto.values as Partial<ScratchpadStorageState>);
        persistScratchpadState(scopeKey, hydrated, workspaceScopeId, false);
        emitScratchpadStore();
      })
      .catch((err) => {
        if (!cancelled) console.warn('[ScratchpadMod] Failed to hydrate mod state:', err);
      });
    return () => {
      cancelled = true;
    };
  }, [scopeKey, workspaceScopeId]);

  useEffect(
    () => () => {
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
      if (exportTimerRef.current !== null) clearTimeout(exportTimerRef.current);
    },
    []
  );
  useEffect(() => {
    if (renamingId) {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
    }
  }, [renamingId]);

  const activeNote = useMemo(
    () => store.notes.find((n) => n.id === store.activeNoteId) ?? store.notes[0],
    [store.activeNoteId, store.notes]
  );

  const stats = useMemo(() => {
    const content = activeNote?.content ?? '';
    const trimmed = content.trim();
    return {
      words: trimmed ? trimmed.split(/\s+/).length : 0,
      lines: content.length === 0 ? 0 : content.split(/\r?\n/).length,
      chars: content.length,
    };
  }, [activeNote?.content]);

  const handleSelectNote = useCallback(
    (id: string) => {
      setRenamingId(null);
      updateScratchpadStore(scopeKey, workspaceScopeId, (prev) => ({ ...prev, activeNoteId: id }));
    },
    [scopeKey, workspaceScopeId]
  );

  const handleCreateNote = useCallback(() => {
    updateScratchpadStore(scopeKey, workspaceScopeId, (prev) => {
      if (prev.notes.length >= MAX_SCRATCHPAD_NOTES) return prev;
      let suffix = prev.notes.length + 1;
      const existingTitles = new Set(prev.notes.map((n) => n.title));
      while (existingTitles.has(translate(modsPrimaryMessages, 'scratchpadNoteTitle', { index: suffix }, locale))) {
        suffix += 1;
      }
      const nextNote = createDefaultNote(suffix, locale);
      return { ...prev, activeNoteId: nextNote.id, notes: [...prev.notes, nextNote] };
    });
    setViewMode('write');
  }, [locale, scopeKey, workspaceScopeId]);

  const handleDeleteNote = useCallback(
    (id: string) => {
      setRenamingId((curr) => (curr === id ? null : curr));
      updateScratchpadStore(scopeKey, workspaceScopeId, (prev) => {
        if (prev.notes.length <= 1) return prev;
        const idx = prev.notes.findIndex((n) => n.id === id);
        if (idx === -1) return prev;
        const nextNotes = prev.notes.filter((n) => n.id !== id);
        const nextActive =
          prev.activeNoteId === id
            ? (nextNotes[Math.min(idx, nextNotes.length - 1)]?.id ?? nextNotes[0].id)
            : prev.activeNoteId;
        return { ...prev, activeNoteId: nextActive, notes: nextNotes };
      });
    },
    [scopeKey, workspaceScopeId]
  );

  const startRenaming = useCallback((note: ScratchpadNote) => {
    setRenamingId(note.id);
    setRenameDraft(note.title);
  }, []);

  const commitRename = useCallback(() => {
    if (!renamingId) return;
    const trimmed = renameDraft.trim();
    updateScratchpadStore(scopeKey, workspaceScopeId, (prev) => ({
      ...prev,
      notes: prev.notes.map((n) =>
        n.id === renamingId ? { ...n, title: trimmed || n.title, updatedAt: Date.now() } : n
      ),
    }));
    setRenamingId(null);
  }, [renameDraft, renamingId, scopeKey, workspaceScopeId]);

  const updateActiveContent = useCallback(
    (nextContent: string) => {
      updateScratchpadStore(scopeKey, workspaceScopeId, (prev) => ({
        ...prev,
        notes: prev.notes.map((n) =>
          n.id === prev.activeNoteId ? { ...n, content: nextContent, updatedAt: Date.now() } : n
        ),
      }));
    },
    [scopeKey, workspaceScopeId]
  );

  const handleTogglePreviewCheckbox = useCallback(
    (lineIdx: number) => {
      updateScratchpadStore(scopeKey, workspaceScopeId, (prev) => ({
        ...prev,
        notes: prev.notes.map((n) =>
          n.id === prev.activeNoteId
            ? { ...n, content: toggleMarkdownCheckboxAtLine(n.content, lineIdx), updatedAt: Date.now() }
            : n
        ),
      }));
    },
    [scopeKey, workspaceScopeId]
  );

  const handleAddBookmark = useCallback(() => {
    const parsed = parseBookmarkInput(bookmarkDraft);
    if (!parsed) return;
    updateScratchpadStore(scopeKey, workspaceScopeId, (prev) => {
      const exists = prev.bookmarks.some((b) => b.path === parsed.path && b.line === parsed.line);
      if (exists || prev.bookmarks.length >= MAX_PINBOARD_BOOKMARKS) return prev;
      const nextBookmark: PinboardBookmark = {
        id: `bm-${Date.now()}-${prev.bookmarks.length + 1}`,
        path: parsed.path,
        ...(parsed.line !== undefined ? { line: parsed.line } : {}),
        createdAt: Date.now(),
      };
      return { ...prev, bookmarks: [nextBookmark, ...prev.bookmarks] };
    });
    setBookmarkDraft('');
  }, [bookmarkDraft, scopeKey, workspaceScopeId]);

  const handleRemoveBookmark = useCallback(
    (id: string) => {
      updateScratchpadStore(scopeKey, workspaceScopeId, (prev) => ({
        ...prev,
        bookmarks: prev.bookmarks.filter((b) => b.id !== id),
      }));
    },
    [scopeKey, workspaceScopeId]
  );

  const handleOpenBookmark = useCallback((bm: PinboardBookmark) => {
    dispatchModIntent(
      { type: 'file.open', path: bm.path, ...(bm.line !== undefined ? { line: bm.line } : {}) },
      { explicitUserGesture: true, sourceModId: 'scratchpad' }
    );
  }, []);

  const handleAttachBookmark = useCallback((bm: PinboardBookmark) => {
    dispatchModIntent(
      { type: 'prompt.insert', text: `@${formatBookmarkRef(bm)} ` },
      { explicitUserGesture: true, sourceModId: 'scratchpad' }
    );
  }, []);

  const handleCopy = useCallback(async () => {
    if (!activeNote?.content) return;
    const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
    if (clipboard && typeof clipboard.writeText === 'function') {
      try {
        await clipboard.writeText(activeNote.content);
      } catch (err) {
        console.warn('[ScratchpadMod] Failed to copy note to clipboard:', err);
      }
    }
    if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
    setCopied(true);
    copyTimerRef.current = setTimeout(() => {
      setCopied(false);
      copyTimerRef.current = null;
    }, COPY_FEEDBACK_MS);
  }, [activeNote?.content]);

  const handleExportMarkdown = useCallback(() => {
    if (!activeNote || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return;
    const sections: string[] = [`# ${activeNote.title}`];
    if (store.bookmarks.length > 0) {
      sections.push(
        `## ${t('scratchpadBookmarksHeading')}\n${store.bookmarks.map((bm) => `- \`${formatBookmarkRef(bm)}\``).join('\n')}`
      );
    }
    if (activeNote.content.trim()) {
      sections.push(activeNote.content);
    }
    const markdown = `${sections.join('\n\n')}\n`;
    const slug =
      activeNote.title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'pinboard-note';
    const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
    const objectUrl = URL.createObjectURL(blob);
    try {
      const link = document.createElement('a');
      link.href = objectUrl;
      link.download = `${slug}.md`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
    if (exportTimerRef.current !== null) clearTimeout(exportTimerRef.current);
    setExported(true);
    exportTimerRef.current = setTimeout(() => {
      setExported(false);
      exportTimerRef.current = null;
    }, COPY_FEEDBACK_MS);
  }, [activeNote, store.bookmarks, t]);

  const handleSendToThread = useCallback(() => {
    if (!activeNote?.content.trim() || typeof window === 'undefined') return;
    window.dispatchEvent(
      new CustomEvent('kite:insert-prompt', {
        detail: { text: activeNote.content, source: 'scratchpad', title: activeNote.title },
      })
    );
  }, [activeNote?.content, activeNote?.title]);

  const handleQuickCaptureSubmit = useCallback(
    (event: React.FormEvent) => {
      event.preventDefault();
      event.stopPropagation();
      const text = quickCaptureDraft.trim();
      if (!text) return;
      if (text.startsWith('pin:') || text.startsWith('@')) {
        const parsed = parseBookmarkInput(text.replace(/^pin:/i, ''));
        if (parsed) {
          updateScratchpadStore(scopeKey, workspaceScopeId, (prev) => ({
            ...prev,
            bookmarks: [
              { id: `bm-${Date.now()}`, path: parsed.path, ...(parsed.line ? { line: parsed.line } : {}), createdAt: Date.now() },
              ...prev.bookmarks,
            ].slice(0, MAX_PINBOARD_BOOKMARKS),
          }));
          setQuickCaptureDraft('');
          return;
        }
      }
      updateScratchpadStore(scopeKey, workspaceScopeId, (prev) => ({
        ...prev,
        notes: prev.notes.map((n) =>
          n.id === prev.activeNoteId
            ? { ...n, content: n.content.trim() ? `${n.content}\n${text}` : text, updatedAt: Date.now() }
            : n
        ),
      }));
      setQuickCaptureDraft('');
    },
    [quickCaptureDraft, scopeKey, workspaceScopeId]
  );

  if (region === 'sidebar') {
    const snippet = activeNote?.content.trim() || t('scratchpadEmptySnippet');
    return (
      <div
        className="sp-sidebar-card"
        data-testid="mod-scratchpad-sidebar"
        role="group"
        aria-label={t('scratchpadWorkspaceAria')}
        onClick={() => onOpenInDock?.()}
        title={t('scratchpadOpenInPanelTitle')}
      >
        <div className="sp-sidebar-card__header">
          <span className="sp-sidebar-card__brand">
            <NotebookPen size={12} aria-hidden="true" />
            <span className="sp-sidebar-card__title">{activeNote?.title ?? t('scratchpadShortTitle')}</span>
          </span>
          <span className="sp-sidebar-card__count">{store.notes.length}/{MAX_SCRATCHPAD_NOTES}</span>
        </div>
        <p className="sp-sidebar-card__preview">{snippet}</p>
        <form
          className="sp-sidebar-quick"
          onClick={(e) => e.stopPropagation()}
          onSubmit={handleQuickCaptureSubmit}
        >
          <input
            type="text"
            className="sp-sidebar-quick__input"
            value={quickCaptureDraft}
            onChange={(e) => setQuickCaptureDraft(e.target.value)}
            placeholder={t('scratchpadQuickCapturePlaceholder')}
            aria-label={t('scratchpadQuickCaptureAria')}
            data-testid="scratchpad-sidebar-quick-input"
            spellCheck={false}
          />
          <button
            type="submit"
            className="sp-sidebar-quick__btn"
            aria-label={t('scratchpadAddQuickNote')}
            title={t('scratchpadAddQuickNote')}
          >
            <Plus size={11} aria-hidden="true" />
          </button>
        </form>
      </div>
    );
  }

  return (
    <PanelShell surface="nested" padded className="sp-mod" data-testid="mod-scratchpad" data-workspace-id={workspaceId ?? undefined}>
      <PanelHeader
        compact
        className="sp-mod__header"
        icon={<span className="sp-mod__brand-icon" aria-hidden="true"><Icon name="scratchpad" size="sm" /></span>}
        title={t('scratchpadTitle')}
        subtitle={t('scratchpadSubtitle', {
          notes: store.notes.length,
          maxNotes: MAX_SCRATCHPAD_NOTES,
          bookmarks: store.bookmarks.length,
        })}
        actions={
          <div className="sp-header-actions">
            {trimmedWsId && (
              <div className="sp-scope-tabs" role="tablist" aria-label={t('scratchpadScopeAria')}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={effectiveScope === 'workspace'}
                  className="sp-mode-tab"
                  onClick={() => setScope('workspace')}
                >
                  {t('scratchpadScopeWorkspace')}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={effectiveScope === 'global'}
                  className="sp-mode-tab"
                  onClick={() => setScope('global')}
                >
                  {t('scratchpadScopeGlobal')}
                </button>
              </div>
            )}
            <span className="sp-saved-pill" data-testid="scratchpad-saved-pill">
              <Check size={11} aria-hidden="true" />
              <span>{t('saved')}</span>
            </span>
          </div>
        }
      />

      <section className="sp-bookmarks" aria-label={t('scratchpadBookmarksAria')}>
        <div className="sp-bookmarks__form">
          <Bookmark size={12} className="sp-bookmarks__icon" aria-hidden="true" />
          <input
            type="text"
            className="sp-bookmarks__input"
            value={bookmarkDraft}
            onChange={(e) => setBookmarkDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                handleAddBookmark();
              }
            }}
            placeholder={t('scratchpadPinPlaceholder')}
            aria-label={t('scratchpadPinAria')}
            data-testid="pinboard-bookmark-input"
            spellCheck={false}
          />
          <button
            type="button"
            className="sp-action-btn"
            onClick={handleAddBookmark}
            disabled={!bookmarkDraft.trim() || store.bookmarks.length >= MAX_PINBOARD_BOOKMARKS}
            data-testid="pinboard-add-bookmark-btn"
          >
            <Plus size={11} aria-hidden="true" />
            <span>{t('scratchpadPinBtn')}</span>
          </button>
        </div>

        {store.bookmarks.length > 0 && (
          <div className="sp-bookmarks__list" role="list">
            {store.bookmarks.map((bm) => {
              const refText = formatBookmarkRef(bm);
              return (
                <div key={bm.id} className="sp-bookmark-chip" role="listitem" data-testid={`pinboard-bookmark-${bm.id}`}>
                  <button
                    type="button"
                    className="sp-bookmark-chip__open"
                    data-testid={`pinboard-open-${bm.id}`}
                    onClick={() => handleOpenBookmark(bm)}
                    title={t('openNamedItem', { name: refText })}
                  >
                    <FileCode2 size={11} aria-hidden="true" />
                    <span className="sp-bookmark-chip__path">{refText}</span>
                  </button>
                  <button
                    type="button"
                    className="sp-note-tab__action"
                    data-testid={`pinboard-attach-${bm.id}`}
                    onClick={() => handleAttachBookmark(bm)}
                    aria-label={t('scratchpadAttachToThread', { ref: refText })}
                    title={t('scratchpadAttachToThread', { ref: refText })}
                  >
                    <AtSign size={10} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="sp-note-tab__action"
                    onClick={() => handleRemoveBookmark(bm.id)}
                    aria-label={t('scratchpadRemoveBookmarkAria', { ref: refText })}
                    title={t('scratchpadRemoveBookmarkTitle')}
                  >
                    <X size={10} aria-hidden="true" />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </section>

      <div className="sp-tabs-bar" role="tablist" aria-label={t('scratchpadNotesTablistAria')}>
        <div className="sp-tabs-scroll">
          {store.notes.map((note) => {
            const isActive = note.id === activeNote?.id;
            const isRenaming = renamingId === note.id;
            return (
              <div key={note.id} className={`sp-note-tab${isActive ? ' sp-note-tab--active' : ''}`}>
                {isRenaming ? (
                  <input
                    ref={renameInputRef}
                    type="text"
                    className="sp-note-tab__input"
                    value={renameDraft}
                    maxLength={28}
                    aria-label={t('scratchpadRenameInputAria')}
                    onChange={(e) => setRenameDraft(e.target.value)}
                    onBlur={commitRename}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') { e.preventDefault(); commitRename(); }
                      else if (e.key === 'Escape') { e.preventDefault(); setRenamingId(null); }
                    }}
                  />
                ) : (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    className="sp-note-tab__btn"
                    onClick={() => handleSelectNote(note.id)}
                    onDoubleClick={() => startRenaming(note)}
                    title={t('scratchpadTabTooltip')}
                  >
                    <span className="sp-note-tab__label">{note.title}</span>
                  </button>
                )}
                {isActive && !isRenaming && (
                  <button type="button" className="sp-note-tab__action" onClick={() => startRenaming(note)} aria-label={t('scratchpadRenameNoteAria', { title: note.title })} title={t('scratchpadRenameTitle')}>
                    <Pencil size={10} aria-hidden="true" />
                  </button>
                )}
                {store.notes.length > 1 && !isRenaming && (
                  <button type="button" className="sp-note-tab__action" onClick={() => handleDeleteNote(note.id)} aria-label={t('scratchpadDeleteNoteAria', { title: note.title })} title={t('scratchpadDeleteTitle')}>
                    <X size={10} aria-hidden="true" />
                  </button>
                )}
              </div>
            );
          })}
        </div>

        <button
          type="button"
          className="sp-new-btn"
          onClick={handleCreateNote}
          disabled={store.notes.length >= MAX_SCRATCHPAD_NOTES}
          data-testid="scratchpad-new-note-btn"
          title={
            store.notes.length >= MAX_SCRATCHPAD_NOTES
              ? t('scratchpadMaxNotesTitle', { max: MAX_SCRATCHPAD_NOTES })
              : t('scratchpadCreateNoteTitle')
          }
        >
          <Plus size={12} aria-hidden="true" />
          <span>{t('scratchpadNewNoteBtn')}</span>
        </button>
      </div>

      <PanelToolbar align="between" size="sm" wrap className="sp-mod__toolbar">
        <div className="sp-mode-tabs" role="tablist" aria-label={t('scratchpadEditorModeAria')}>
          <button type="button" role="tab" aria-selected={viewMode === 'write'} className="sp-mode-tab" onClick={() => setViewMode('write')}>
            {t('scratchpadWriteTab')}
          </button>
          <button type="button" role="tab" aria-selected={viewMode === 'preview'} className="sp-mode-tab" onClick={() => setViewMode('preview')}>
            {t('scratchpadPreviewTab')}
          </button>
        </div>

        <div className="sp-actions-group">
          <button type="button" className={`sp-action-btn${copied ? ' sp-action-btn--ok' : ''}`} onClick={() => void handleCopy()} disabled={!activeNote?.content} data-testid="scratchpad-copy-btn">
            {copied ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
            <span>{copied ? t('copied') : t('copy')}</span>
          </button>
          <button type="button" className={`sp-action-btn${exported ? ' sp-action-btn--ok' : ''}`} onClick={handleExportMarkdown} disabled={!activeNote?.content && store.bookmarks.length === 0} data-testid="scratchpad-export-md-btn" title={t('scratchpadExportMdTitle')}>
            {exported ? <Check size={12} aria-hidden="true" /> : <Download size={12} aria-hidden="true" />}
            <span>{exported ? t('saved') : t('scratchpadSaveAsMd')}</span>
          </button>
          <button type="button" className="sp-action-btn sp-action-btn--accent" onClick={handleSendToThread} disabled={!activeNote?.content.trim()} data-testid="scratchpad-send-btn" title={t('scratchpadSendToThreadTitle')}>
            <Send size={12} aria-hidden="true" />
            <span>{t('scratchpadSendToThreadBtn')}</span>
          </button>
          <button type="button" className="sp-action-btn" onClick={() => updateActiveContent('')} disabled={!activeNote?.content} data-testid="scratchpad-clear-btn" title={t('scratchpadClearTitle')}>
            <Eraser size={12} aria-hidden="true" />
            <span>{t('scratchpadClearBtn')}</span>
          </button>
        </div>
      </PanelToolbar>

      <div className="sp-mod__body">
        {viewMode === 'write' ? (
          <textarea
            className="sp-editor"
            value={activeNote?.content ?? ''}
            onChange={(e) => updateActiveContent(e.target.value)}
            placeholder={t('scratchpadTextareaPlaceholder')}
            aria-label={t('scratchpadTextareaAria', { title: activeNote?.title ?? t('scratchpadFallbackNoteName') })}
            spellCheck={false}
            data-testid="scratchpad-textarea"
          />
        ) : (
          <div className="sp-preview" data-testid="scratchpad-preview">
            {renderMarkdownBlocks(activeNote?.content ?? '', handleTogglePreviewCheckbox, locale)}
          </div>
        )}
      </div>

      <footer className="sp-footer" data-testid="scratchpad-counters">
        <span>
          {t('scratchpadCounters', {
            words: stats.words,
            wordsLabel: t(stats.words === 1 ? 'scratchpadWordOne' : 'scratchpadWordMany'),
            lines: stats.lines,
            linesLabel: t(stats.lines === 1 ? 'scratchpadLineOne' : 'scratchpadLineMany'),
            chars: stats.chars,
            charsLabel: t(stats.chars === 1 ? 'scratchpadCharOne' : 'scratchpadCharMany'),
          })}
        </span>
      </footer>
    </PanelShell>
  );
};

export default ScratchpadMod;
