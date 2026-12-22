import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronRight,
  ClipboardPaste,
  Copy,
  Hash,
  MessageSquarePlus,
  RotateCcw,
  Sparkles,
  Terminal,
  Zap,
} from 'lucide-react';
import type { QuickCommand } from '../../lib/terminalUx/quickCommandsStore';
import { formatTerminalContextMarkdown } from '../../lib/terminalUx/terminalContextExtract';
import './terminal-ux.css';

export interface MenuPosition {
  x: number;
  y: number;
}

export interface Size2D {
  width: number;
  height: number;
}

export interface TerminalContextMenuProps {
  open: boolean;
  position: MenuPosition;
  sessionId?: string | null;
  cwd?: string | null;
  selectedText?: string;
  scrollbackText?: string;
  quickCommands?: readonly QuickCommand[];
  onCopy: () => void;
  onPaste: () => void;
  onCopyContext?: (markdown: string) => void;
  onAddSelectionToChat?: (markdown: string) => void;
  onResetTerminal?: () => void;
  onRunQuickCommand?: (command: QuickCommand) => void;
  onCopySessionId?: (sessionId: string) => void;
  onContinueInChat?: (payload: {
    sessionId?: string | null;
    cwd?: string | null;
    markdown: string;
  }) => void;
  onClose: () => void;
}

interface MenuEntry {
  id: string;
  label: string;
  disabled: boolean;
  danger?: boolean;
  isSubmenu?: boolean;
  icon: React.ReactNode;
  run: () => void;
}

const DEFAULT_MENU_SIZE: Size2D = { width: 240, height: 300 };
const DEFAULT_SUBMENU_SIZE: Size2D = { width: 236, height: 220 };

export function clampMenuPosition(
  position: MenuPosition,
  menuSize: Size2D,
  viewport: Size2D,
  margin = 8,
): MenuPosition {
  const maxX = Math.max(margin, viewport.width - menuSize.width - margin);
  const maxY = Math.max(margin, viewport.height - menuSize.height - margin);
  return {
    x: Math.min(Math.max(margin, position.x), maxX),
    y: Math.min(Math.max(margin, position.y), maxY),
  };
}

export const TerminalContextMenu: React.FC<TerminalContextMenuProps> = ({
  open,
  position,
  sessionId,
  cwd,
  selectedText = '',
  scrollbackText = '',
  quickCommands = [],
  onCopy,
  onPaste,
  onCopyContext,
  onAddSelectionToChat,
  onResetTerminal,
  onRunQuickCommand,
  onCopySessionId,
  onContinueInChat,
  onClose,
}) => {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const submenuRef = useRef<HTMLDivElement | null>(null);
  const submenuTriggerRef = useRef<HTMLButtonElement | null>(null);

  const [activeIndex, setActiveIndex] = useState<number>(0);
  const [submenuOpen, setSubmenuOpen] = useState(false);
  const [submenuIndex, setSubmenuIndex] = useState(0);
  const [clampedPos, setClampedPos] = useState<MenuPosition>(position);
  const [submenuPos, setSubmenuPos] = useState<MenuPosition>({ x: position.x + 220, y: position.y });

  const hasSelection = selectedText.trim().length > 0;
  const hasContext = hasSelection || scrollbackText.trim().length > 0;

  const buildContextMarkdown = useCallback(
    (source: 'selection' | 'scrollback') => {
      const raw = source === 'selection' ? selectedText : scrollbackText || selectedText;
      return formatTerminalContextMarkdown({ text: raw, source, sessionId, cwd }).markdown;
    },
    [cwd, scrollbackText, selectedText, sessionId],
  );

  const entries = useMemo<MenuEntry[]>(
    () => [
      {
        id: 'copy',
        label: 'Copy',
        disabled: !hasSelection,
        icon: <Copy size={14} aria-hidden="true" />,
        run: () => {
          onCopy();
          onClose();
        },
      },
      {
        id: 'paste',
        label: 'Paste',
        disabled: false,
        icon: <ClipboardPaste size={14} aria-hidden="true" />,
        run: () => {
          onPaste();
          onClose();
        },
      },
      {
        id: 'copy-context',
        label: 'Copy Context',
        disabled: !hasContext,
        icon: <Terminal size={14} aria-hidden="true" />,
        run: () => {
          const md = buildContextMarkdown(hasSelection ? 'selection' : 'scrollback');
          onCopyContext?.(md);
          onClose();
        },
      },
      {
        id: 'add-selection-to-chat',
        label: 'Add Selection to Chat',
        disabled: !hasSelection,
        icon: <MessageSquarePlus size={14} aria-hidden="true" />,
        run: () => {
          const md = buildContextMarkdown('selection');
          onAddSelectionToChat?.(md);
          onClose();
        },
      },
      {
        id: 'continue-in-chat',
        label: 'Continue in Chat',
        disabled: false,
        icon: <Sparkles size={14} aria-hidden="true" />,
        run: () => {
          const md = hasContext ? buildContextMarkdown(hasSelection ? 'selection' : 'scrollback') : '';
          onContinueInChat?.({ sessionId, cwd, markdown: md });
          onClose();
        },
      },
      {
        id: 'quick-commands',
        label: 'Quick Commands',
        disabled: false,
        isSubmenu: true,
        icon: <Zap size={14} aria-hidden="true" />,
        run: () => {
          setSubmenuOpen(true);
          setSubmenuIndex(0);
        },
      },
      {
        id: 'copy-session-id',
        label: 'Copy Session ID',
        disabled: !sessionId,
        icon: <Hash size={14} aria-hidden="true" />,
        run: () => {
          if (sessionId) onCopySessionId?.(sessionId);
          onClose();
        },
      },
      {
        id: 'reset-terminal',
        label: 'Reset Terminal',
        disabled: false,
        danger: true,
        icon: <RotateCcw size={14} aria-hidden="true" />,
        run: () => {
          onResetTerminal?.();
          onClose();
        },
      },
    ],
    [
      buildContextMarkdown,
      cwd,
      hasContext,
      hasSelection,
      onAddSelectionToChat,
      onClose,
      onContinueInChat,
      onCopy,
      onCopyContext,
      onCopySessionId,
      onPaste,
      onResetTerminal,
      sessionId,
    ],
  );

  const enabledIndices = useMemo(
    () => entries.map((entry, idx) => (entry.disabled ? -1 : idx)).filter((idx) => idx >= 0),
    [entries],
  );

  useLayoutEffect(() => {
    if (!open) return;
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 720;
    const rect = menuRef.current?.getBoundingClientRect();
    const size =
      rect && rect.width > 0 && rect.height > 0
        ? { width: rect.width, height: rect.height }
        : DEFAULT_MENU_SIZE;
    setClampedPos(clampMenuPosition(position, size, { width: vw, height: vh }));
  }, [open, position]);

  useLayoutEffect(() => {
    if (!open || !submenuOpen) return;
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 720;
    const triggerRect = submenuTriggerRef.current?.getBoundingClientRect();
    const subRect = submenuRef.current?.getBoundingClientRect();
    const subSize =
      subRect && subRect.width > 0 && subRect.height > 0
        ? { width: subRect.width, height: subRect.height }
        : DEFAULT_SUBMENU_SIZE;
    const baseRight = triggerRect ? triggerRect.right + 4 : clampedPos.x + DEFAULT_MENU_SIZE.width;
    const baseLeft = triggerRect ? triggerRect.left - subSize.width - 4 : clampedPos.x - subSize.width;
    const desiredX = baseRight + subSize.width + 8 <= vw ? baseRight : baseLeft;
    const desiredY = triggerRect ? triggerRect.top - 4 : clampedPos.y;
    setSubmenuPos(clampMenuPosition({ x: desiredX, y: desiredY }, subSize, { width: vw, height: vh }));
  }, [clampedPos, open, submenuOpen]);

  useEffect(() => {
    if (!open) {
      setSubmenuOpen(false);
      return;
    }
    setActiveIndex(enabledIndices[0] ?? 0);
    setSubmenuOpen(false);
    setSubmenuIndex(0);
    menuRef.current?.focus();
  }, [open, enabledIndices]);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (menuRef.current?.contains(target) || submenuRef.current?.contains(target)) return;
      onClose();
    };
    document.addEventListener('mousedown', handlePointerDown);
    return () => document.removeEventListener('mousedown', handlePointerDown);
  }, [onClose, open]);

  if (!open) return null;

  const moveMainSelection = (delta: 1 | -1) => {
    if (enabledIndices.length === 0) return;
    const currentPos = enabledIndices.indexOf(activeIndex);
    const nextPos =
      currentPos === -1
        ? delta === 1
          ? 0
          : enabledIndices.length - 1
        : (currentPos + delta + enabledIndices.length) % enabledIndices.length;
    setActiveIndex(enabledIndices[nextPos]);
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      if (submenuOpen) {
        setSubmenuOpen(false);
        menuRef.current?.focus();
      } else {
        onClose();
      }
      return;
    }

    if (submenuOpen) {
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        setSubmenuOpen(false);
        return;
      }
      if (event.key === 'ArrowDown' && quickCommands.length > 0) {
        event.preventDefault();
        setSubmenuIndex((idx) => (idx + 1) % quickCommands.length);
        return;
      }
      if (event.key === 'ArrowUp' && quickCommands.length > 0) {
        event.preventDefault();
        setSubmenuIndex((idx) => (idx - 1 + quickCommands.length) % quickCommands.length);
        return;
      }
      if ((event.key === 'Enter' || event.key === ' ') && quickCommands[submenuIndex]) {
        event.preventDefault();
        onRunQuickCommand?.(quickCommands[submenuIndex]);
        onClose();
        return;
      }
      return;
    }

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      moveMainSelection(1);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      moveMainSelection(-1);
    } else if (event.key === 'Home' && enabledIndices.length > 0) {
      event.preventDefault();
      setActiveIndex(enabledIndices[0]);
    } else if (event.key === 'End' && enabledIndices.length > 0) {
      event.preventDefault();
      setActiveIndex(enabledIndices[enabledIndices.length - 1]);
    } else if (event.key === 'ArrowRight' && entries[activeIndex]?.isSubmenu) {
      event.preventDefault();
      setSubmenuOpen(true);
      setSubmenuIndex(0);
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      const entry = entries[activeIndex];
      if (entry && !entry.disabled) entry.run();
    }
  };

  const renderItem = (entry: MenuEntry, index: number) => (
    <button
      key={entry.id}
      ref={entry.isSubmenu ? submenuTriggerRef : undefined}
      type="button"
      role="menuitem"
      aria-haspopup={entry.isSubmenu ? 'menu' : undefined}
      aria-expanded={entry.isSubmenu ? submenuOpen : undefined}
      disabled={entry.disabled}
      data-active={activeIndex === index ? 'true' : undefined}
      className={`term-ux-menu__item${entry.danger ? ' term-ux-menu__item--danger' : ''}`}
      onMouseEnter={() => {
        if (!entry.disabled) setActiveIndex(index);
        if (entry.isSubmenu) setSubmenuOpen(true);
        else setSubmenuOpen(false);
      }}
      onClick={() => {
        if (!entry.disabled) entry.run();
      }}
    >
      <span className="term-ux-menu__icon">{entry.icon}</span>
      <span className="term-ux-menu__label">{entry.label}</span>
      {entry.isSubmenu ? (
        <ChevronRight size={14} className="term-ux-menu__meta" aria-hidden="true" />
      ) : null}
    </button>
  );

  return (
    <>
      <div
        ref={menuRef}
        role="menu"
        aria-label="Terminal context menu"
        tabIndex={-1}
        className="term-ux-menu"
        style={{ left: `${clampedPos.x}px`, top: `${clampedPos.y}px` }}
        onKeyDown={handleKeyDown}
      >
        {renderItem(entries[0], 0)}
        {renderItem(entries[1], 1)}
        <div role="separator" className="term-ux-menu__separator" />
        {renderItem(entries[2], 2)}
        {renderItem(entries[3], 3)}
        {renderItem(entries[4], 4)}
        <div role="separator" className="term-ux-menu__separator" />
        {renderItem(entries[5], 5)}
        <div role="separator" className="term-ux-menu__separator" />
        {renderItem(entries[6], 6)}
        {renderItem(entries[7], 7)}
      </div>

      {submenuOpen ? (
        <div
          ref={submenuRef}
          role="menu"
          aria-label="Quick commands submenu"
          className="term-ux-menu__submenu"
          style={{ left: `${submenuPos.x}px`, top: `${submenuPos.y}px` }}
          onKeyDown={handleKeyDown}
        >
          {quickCommands.length === 0 ? (
            <div className="term-ux-menu__empty">No quick commands configured.</div>
          ) : (
            quickCommands.map((cmd, idx) => (
              <button
                key={cmd.id}
                type="button"
                role="menuitem"
                data-active={submenuIndex === idx ? 'true' : undefined}
                className="term-ux-menu__item"
                onMouseEnter={() => setSubmenuIndex(idx)}
                onClick={() => {
                  onRunQuickCommand?.(cmd);
                  onClose();
                }}
              >
                <span className="term-ux-menu__label">{cmd.title}</span>
                <span className="term-ux-menu__meta">{cmd.kind}</span>
              </button>
            ))
          )}
        </div>
      ) : null}
    </>
  );
};
