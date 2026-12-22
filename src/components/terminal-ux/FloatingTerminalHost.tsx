import React, { useCallback, useEffect, useRef, useState } from 'react';
import { TerminalView } from '../views/TerminalView';
import { releaseTerminal } from '../views/terminal/terminalSessionRegistry';
import { FloatingTerminalDrawer, type FloatingTerminalTab } from './FloatingTerminalDrawer';

export const FLOATING_TERMINAL_TOGGLE_EVENT = 'kite:toggle-floating-terminal';

export interface FloatingTerminalHostProps {
  workspaceId?: string | null;
  onOpenChange?: (open: boolean) => void;
  onDockToCenter?: (tab: FloatingTerminalTab) => void;
}

export const FloatingTerminalHost: React.FC<FloatingTerminalHostProps> = ({
  workspaceId = null,
  onOpenChange,
  onDockToCenter,
}) => {
  const [open, setOpen] = useState(false);
  const [minimized, setMinimized] = useState(false);
  const [tabs, setTabs] = useState<FloatingTerminalTab[]>([]);
  const [activeTabId, setActiveTabId] = useState<string | null>(null);

  const nextTabSeqRef = useRef(1);
  const openRef = useRef(open);
  const minimizedRef = useRef(minimized);
  const tabsRef = useRef(tabs);
  const lastReportedOpenRef = useRef(false);
  const onOpenChangeRef = useRef(onOpenChange);
  const paneSlotRefs = useRef<Map<string, HTMLDivElement>>(new Map());

  openRef.current = open;
  minimizedRef.current = minimized;
  tabsRef.current = tabs;
  onOpenChangeRef.current = onOpenChange;

  useEffect(() => {
    if (lastReportedOpenRef.current === open) return;
    lastReportedOpenRef.current = open;
    onOpenChangeRef.current?.(open);
  }, [open]);

  const createTab = useCallback((): FloatingTerminalTab => {
    const seq = nextTabSeqRef.current++;
    return {
      id: `floating-term-${seq}`,
      title: `Terminal ${seq}`,
    };
  }, []);

  const openOrToggle = useCallback(() => {
    if (openRef.current && minimizedRef.current) {
      setMinimized(false);
      return;
    }
    if (openRef.current) {
      setOpen(false);
      return;
    }
    if (tabsRef.current.length === 0) {
      const first = createTab();
      setTabs([first]);
      setActiveTabId(first.id);
    }
    setMinimized(false);
    setOpen(true);
  }, [createTab]);

  useEffect(() => {
    const handleToggleEvent = () => {
      openOrToggle();
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        event.ctrlKey &&
        event.altKey &&
        !event.shiftKey &&
        !event.metaKey &&
        event.key.toLowerCase() === 'a'
      ) {
        event.preventDefault();
        openOrToggle();
      }
    };
    window.addEventListener(FLOATING_TERMINAL_TOGGLE_EVENT, handleToggleEvent);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener(FLOATING_TERMINAL_TOGGLE_EVENT, handleToggleEvent);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [openOrToggle]);

  const handleNewTab = useCallback(() => {
    const next = createTab();
    setTabs((prev) => [...prev, next]);
    setActiveTabId(next.id);
    setMinimized(false);
  }, [createTab]);

  const handleCloseTab = useCallback((tabId: string) => {
    const closingTab = tabsRef.current.find((tab) => tab.id === tabId);
    const slot = paneSlotRefs.current.get(tabId);
    const liveSessionId = slot?.querySelector('[data-session-id]')?.getAttribute('data-session-id');
    const sessionIds = new Set(
      [liveSessionId, closingTab?.sessionId].filter(
        (id): id is string => typeof id === 'string' && id.trim().length > 0,
      ),
    );
    for (const sid of sessionIds) {
      releaseTerminal(sid);
    }
    paneSlotRefs.current.delete(tabId);

    const prevTabs = tabsRef.current;
    const idx = prevTabs.findIndex((tab) => tab.id === tabId);
    if (idx === -1) return;
    const nextTabs = prevTabs.filter((tab) => tab.id !== tabId);
    setTabs(nextTabs);
    if (nextTabs.length === 0) {
      setActiveTabId(null);
      setMinimized(false);
      setOpen(false);
      return;
    }
    setActiveTabId((current) => {
      if (current !== tabId) return current;
      const fallback = nextTabs[Math.max(0, idx - 1)] ?? nextTabs[0];
      return fallback?.id ?? null;
    });
  }, []);

  const handleOpenChange = useCallback(
    (nextOpen: boolean) => {
      if (nextOpen && tabsRef.current.length === 0) {
        const first = createTab();
        setTabs([first]);
        setActiveTabId(first.id);
      }
      setOpen(nextOpen);
    },
    [createTab],
  );

  const handleDock = useCallback(
    (tab: FloatingTerminalTab | null) => {
      if (tab && onDockToCenter) onDockToCenter(tab);
    },
    [onDockToCenter],
  );

  const renderPane = useCallback(
    (tab: FloatingTerminalTab) => (
      <div
        className="term-ux-float__terminal-slot"
        ref={(el) => {
          if (el) paneSlotRefs.current.set(tab.id, el);
          else paneSlotRefs.current.delete(tab.id);
        }}
      >
        <TerminalView
          key={tab.id}
          paneId={tab.id}
          workspaceId={workspaceId ?? null}
          chrome="pane"
          compact
          isFocused={open && !minimized && tab.id === activeTabId}
        />
      </div>
    ),
    [workspaceId, open, minimized, activeTabId],
  );

  return (
    <FloatingTerminalDrawer
      tabs={tabs}
      activeTabId={activeTabId}
      open={open}
      minimized={minimized}
      enableGlobalHotkey={false}
      keepMountedWhenClosed
      onOpenChange={handleOpenChange}
      onMinimizedChange={setMinimized}
      onSelectTab={setActiveTabId}
      onNewTab={handleNewTab}
      onCloseTab={handleCloseTab}
      onDockToCenter={onDockToCenter ? handleDock : undefined}
      renderPane={renderPane}
    />
  );
};
