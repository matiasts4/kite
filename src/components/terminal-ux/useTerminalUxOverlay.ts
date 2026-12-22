import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MutableRefObject } from 'react';
import type {
  CellSnapshot,
  HoveredLinkSpan,
  SelectionPoint,
  TerminalMouseMode,
} from '../views/terminal/canvas/terminalCanvasTypes';
import {
  extractBoundedScrollback,
  formatTerminalContextMarkdown,
} from '../../lib/terminalUx/terminalContextExtract';
import {
  getOsc8LinkActions,
  validateOsc8Url,
  type Osc8ActionDescriptor,
  type Osc8ValidationResult,
} from '../../lib/terminalUx/osc8Links';
import {
  listQuickCommands,
  loadQuickCommandsState,
  type QuickCommand,
} from '../../lib/terminalUx/quickCommandsStore';
import type { MenuPosition, TerminalContextMenuProps } from './TerminalContextMenu';

export const CHAT_INSERT_DRAFT_EVENT = 'kite:chat-insert-draft';
export const CHAT_CONTINUE_FROM_TERMINAL_EVENT = 'kite:chat-continue-from-terminal';

export interface Osc8Inspection {
  validation: Osc8ValidationResult;
  actions: Osc8ActionDescriptor[];
}

export interface UseTerminalUxOverlayOptions {
  sessionId: string;
  workspaceId?: string | null;
  cwd?: string | null;
  matrixRef: MutableRefObject<CellSnapshot[][]>;
  rowCacheRef: MutableRefObject<Map<number, CellSnapshot[]>>;
  scrollbackOffsetRef: MutableRefObject<number>;
  selectionAnchorRef: MutableRefObject<SelectionPoint | null>;
  selectionStartRef: MutableRefObject<SelectionPoint | null>;
  selectionEndRef: MutableRefObject<SelectionPoint | null>;
  hoveredLinkRef: MutableRefObject<HoveredLinkSpan | null>;
  mouseModeRef: MutableRefObject<TerminalMouseMode>;
  sgrMouseRef: MutableRefObject<boolean>;
  sgrPixelsMouseRef: MutableRefObject<boolean>;
  focusReportingRef: MutableRefObject<boolean>;
  win32InputModeRef: MutableRefObject<boolean>;
  kittyKeyboardFlagsRef: MutableRefObject<number>;
  buttonsDownRef: MutableRefObject<number>;
  lastMouseReportRef: MutableRefObject<{ col: number; row: number; buttons: number } | null>;
  copySelectionToClipboard: () => boolean;
  pasteTextToTerminal: (raw: string) => void;
  sendInput: (data: string, clearSelection?: boolean) => void;
  scheduleRender: (rows?: number[]) => void;
  onFocusInput?: () => void;
}

function rowToText(row: CellSnapshot[] | undefined, startCol = 0, endCol?: number): string {
  if (!row) return '';
  const limit = endCol === undefined ? row.length : Math.min(endCol, row.length);
  let line = '';
  for (let c = Math.max(0, startCol); c < limit; c += 1) {
    const cell = row[c];
    if (!cell || cell.width === 0) continue;
    line += cell.ch || ' ';
  }
  return line.replace(/\s+$/, '');
}

function extractSelectionText(
  matrix: CellSnapshot[][],
  rowCache: Map<number, CellSnapshot[]>,
  scrollbackOffset: number,
  start: SelectionPoint | null,
  end: SelectionPoint | null,
): string {
  if (!start || !end || (start.row === end.row && start.col === end.col)) return '';
  let from = start;
  let to = end;
  if (from.row > to.row || (from.row === to.row && from.col > to.col)) {
    from = end;
    to = start;
  }
  const lines: string[] = [];
  for (let r = from.row; r <= to.row; r += 1) {
    const vRow = r + scrollbackOffset;
    const row = vRow >= 0 && vRow < matrix.length ? matrix[vRow] : rowCache.get(r);
    lines.push(rowToText(row, r === from.row ? from.col : 0, r === to.row ? to.col : undefined));
  }
  return lines.join('\n').trim();
}

function extractScrollbackText(matrix: CellSnapshot[][]): string {
  if (!matrix.length) return '';
  const raw = matrix.map((row) => rowToText(row)).join('\n');
  return extractBoundedScrollback(raw, { maxLines: 200, maxChars: 16_000 }).text;
}

function writeClipboardSafe(text: string): void {
  if (!text || typeof navigator === 'undefined' || !navigator.clipboard?.writeText) return;
  void navigator.clipboard.writeText(text).catch((err) => {
    console.warn('[useTerminalUxOverlay] Clipboard write failed:', err);
  });
}

export function inspectOsc8Link(rawUrl: string): Osc8Inspection {
  const validation = validateOsc8Url(rawUrl);
  return { validation, actions: validation.safe ? getOsc8LinkActions(rawUrl) : [] };
}

export function useTerminalUxOverlay(options: UseTerminalUxOverlayOptions) {
  const {
    sessionId, workspaceId = null, cwd = null,
    matrixRef, rowCacheRef, scrollbackOffsetRef,
    selectionAnchorRef, selectionStartRef, selectionEndRef, hoveredLinkRef,
    mouseModeRef, sgrMouseRef, sgrPixelsMouseRef, focusReportingRef,
    win32InputModeRef, kittyKeyboardFlagsRef, buttonsDownRef, lastMouseReportRef,
    copySelectionToClipboard, pasteTextToTerminal, sendInput, scheduleRender, onFocusInput,
  } = options;

  const [contextMenuPos, setContextMenuPos] = useState<MenuPosition | null>(null);
  const [quickCommandsOpen, setQuickCommandsOpen] = useState(false);
  const [selectedText, setSelectedText] = useState('');
  const [scrollbackText, setScrollbackText] = useState('');
  const [quickCommands, setQuickCommands] = useState<QuickCommand[]>([]);
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [useRegex, setUseRegex] = useState(false);

  const sessionIdRef = useRef(sessionId);
  sessionIdRef.current = sessionId;

  useEffect(() => {
    setContextMenuPos(null);
    setQuickCommandsOpen(false);
  }, [sessionId]);

  const refreshQuickCommands = useCallback(() => {
    setQuickCommands(listQuickCommands(loadQuickCommandsState(), { workspaceId }));
  }, [workspaceId]);

  const openContextMenu = useCallback((pos: MenuPosition) => {
    setSelectedText(extractSelectionText(
      matrixRef.current, rowCacheRef.current, scrollbackOffsetRef.current,
      selectionStartRef.current, selectionEndRef.current,
    ));
    setScrollbackText(extractScrollbackText(matrixRef.current));
    refreshQuickCommands();
    setContextMenuPos(pos);
  }, [matrixRef, refreshQuickCommands, rowCacheRef, scrollbackOffsetRef, selectionEndRef, selectionStartRef]);

  const closeContextMenu = useCallback(() => {
    setContextMenuPos(null);
    onFocusInput?.();
  }, [onFocusInput]);

  const handleCopy = useCallback(() => { copySelectionToClipboard(); }, [copySelectionToClipboard]);

  const handlePaste = useCallback(() => {
    if (typeof navigator === 'undefined' || !navigator.clipboard?.readText) return;
    void navigator.clipboard.readText()
      .then((txt) => { if (txt) pasteTextToTerminal(txt); })
      .catch((err) => { console.warn('[useTerminalUxOverlay] Clipboard read failed:', err); });
  }, [pasteTextToTerminal]);

  const handleCopyContext = useCallback((markdown: string) => {
    const content = markdown || formatTerminalContextMarkdown({
      text: extractScrollbackText(matrixRef.current),
      source: 'scrollback',
      sessionId: sessionIdRef.current,
      cwd,
    }).markdown;
    writeClipboardSafe(content);
  }, [cwd, matrixRef]);

  const handleAddSelectionToChat = useCallback((markdown: string) => {
    if (!markdown) return;
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(CHAT_INSERT_DRAFT_EVENT, {
        detail: { text: markdown, source: 'terminal', sessionId: sessionIdRef.current, workspaceId },
      }));
    }
    writeClipboardSafe(markdown);
  }, [workspaceId]);

  const handleContinueInChat = useCallback(
    (payload: { sessionId?: string | null; cwd?: string | null; markdown: string }) => {
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent(CHAT_CONTINUE_FROM_TERMINAL_EVENT, {
          detail: { ...payload, workspaceId },
        }));
      }
      if (payload.markdown) writeClipboardSafe(payload.markdown);
    },
    [workspaceId],
  );

  const handleCopySessionId = useCallback((id: string) => { writeClipboardSafe(id); }, []);

  const handleRunQuickCommand = useCallback((command: QuickCommand) => {
    if (command.kind === 'prompt') {
      handleAddSelectionToChat(command.body);
      return;
    }
    sendInput(command.executeOnRun ? `${command.body}\r` : command.body, true);
    onFocusInput?.();
  }, [handleAddSelectionToChat, onFocusInput, sendInput]);

  const handleResetTerminal = useCallback(() => {
    mouseModeRef.current = 'none';
    sgrMouseRef.current = false;
    sgrPixelsMouseRef.current = false;
    focusReportingRef.current = false;
    win32InputModeRef.current = false;
    kittyKeyboardFlagsRef.current = 0;
    buttonsDownRef.current = 0;
    lastMouseReportRef.current = null;
    selectionAnchorRef.current = null;
    selectionStartRef.current = null;
    selectionEndRef.current = null;
    hoveredLinkRef.current = null;
    scheduleRender();
    onFocusInput?.();
  }, [
    buttonsDownRef, focusReportingRef, hoveredLinkRef, kittyKeyboardFlagsRef, lastMouseReportRef,
    mouseModeRef, onFocusInput, scheduleRender, selectionAnchorRef, selectionEndRef,
    selectionStartRef, sgrMouseRef, sgrPixelsMouseRef, win32InputModeRef,
  ]);

  const toggleCaseSensitive = useCallback(() => { setCaseSensitive((prev) => !prev); }, []);
  const toggleUseRegex = useCallback(() => { setUseRegex((prev) => !prev); }, []);

  const contextMenuProps = useMemo<TerminalContextMenuProps>(() => ({
    open: contextMenuPos !== null,
    position: contextMenuPos ?? { x: 0, y: 0 },
    sessionId, cwd, selectedText, scrollbackText, quickCommands,
    onCopy: handleCopy, onPaste: handlePaste, onCopyContext: handleCopyContext,
    onAddSelectionToChat: handleAddSelectionToChat, onResetTerminal: handleResetTerminal,
    onRunQuickCommand: handleRunQuickCommand, onCopySessionId: handleCopySessionId,
    onContinueInChat: handleContinueInChat, onClose: closeContextMenu,
  }), [
    closeContextMenu, contextMenuPos, cwd, handleAddSelectionToChat, handleContinueInChat,
    handleCopy, handleCopyContext, handleCopySessionId, handlePaste, handleResetTerminal,
    handleRunQuickCommand, quickCommands, scrollbackText, selectedText, sessionId,
  ]);

  return {
    contextMenuPos, openContextMenu, closeContextMenu,
    quickCommandsOpen, setQuickCommandsOpen,
    caseSensitive, useRegex, toggleCaseSensitive, toggleUseRegex,
    inspectOsc8Link, handleRunQuickCommand, handleResetTerminal,
    contextMenuProps,
  };
}
