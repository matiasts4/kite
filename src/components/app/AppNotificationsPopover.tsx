import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import { surfaceMotion } from '../../motion/standard/surfaces';
import { NotificationsView } from '../views/NotificationsView';
import { navigateToTerminalTarget } from '../dock/dockScopeStore';
import { writeKitePref } from '../../lib/kitePrefs';
import { useBrowserOverlayOcclusion } from '../../lib/browserOcclusion';
import { useMessages } from '../../lib/i18n';
import { rightDockChromeMessages } from '../../lib/i18n/messages/rightDockChrome';
import type { WorkMode } from '../Sidebar';
import type { AgentViewMode } from '../views/AgentsView';
import type { NotificationsSnapshot } from '../../types';

export type AgentViewSection = AgentViewMode;

export interface AppNotificationsPopoverProps {
  isOpen: boolean;
  anchor: DOMRect | null;
  notifSnapshot: NotificationsSnapshot | null;
  agents?: Array<{ id: string; name: string }>;
  threads?: Array<{ id: string; title?: string | null }>;
  onClose: () => void;
  setSelectedWorkspaceId?: (id: string | null) => void;
  setSelectedAgentId: (id: string | null) => void;
  setSelectedAgentThreadId?: (id: string | null) => void;
  setSelectedThreadId: (id: string | null) => void;
  setThreadSurface?: (surface: 'thread' | 'agent') => void;
  setAgentViewMode?: React.Dispatch<React.SetStateAction<AgentViewSection>>;
  setWorkMode: (mode: WorkMode) => void;
  setSettingsOpen: (open: boolean) => void;
  setRoutinesOpen?: (open: boolean) => void;
  setCampaignsOpen?: (open: boolean) => void;
  onMarkThreadRead?: (threadId: string) => void;
}

export const AppNotificationsPopover: React.FC<AppNotificationsPopoverProps> = ({
  isOpen,
  anchor,
  notifSnapshot,
  agents,
  threads,
  onClose,
  setSelectedWorkspaceId,
  setSelectedAgentId,
  setSelectedAgentThreadId,
  setSelectedThreadId,
  setThreadSurface,
  setAgentViewMode,
  setWorkMode,
  setSettingsOpen,
  setRoutinesOpen,
  setCampaignsOpen,
  onMarkThreadRead,
}) => {
  const { t } = useMessages(rightDockChromeMessages);
  const popoverRef = useRef<HTMLDivElement>(null);
  useBrowserOverlayOcclusion(isOpen, 'notifications');
  const [position, setPosition] = useState<{ top: number; right: number }>({
    top: 44,
    right: 16,
  });

  useEffect(() => {
    if (!isOpen) return;
    const updatePosition = () => {
      if (anchor) {
        const margin = 12;
        const top = Math.round(anchor.bottom + 6);
        const right = Math.max(margin, Math.round(window.innerWidth - anchor.right));
        setPosition({ top, right });
      } else {
        setPosition({ top: 44, right: 16 });
      }
    };
    updatePosition();
    window.addEventListener('resize', updatePosition);
    return () => window.removeEventListener('resize', updatePosition);
  }, [isOpen, anchor]);

  useEffect(() => {
    if (!isOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (popoverRef.current && target && !popoverRef.current.contains(target)) {
        if (!target.closest('.notification-bell')) {
          onClose();
        }
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, onClose]);

  const closeOverlaysAndPopover = () => {
    setSettingsOpen(false);
    setRoutinesOpen?.(false);
    setCampaignsOpen?.(false);
    onClose();
  };

  const popoverNode = (
    <motion.div
      {...surfaceMotion('popover')}
      ref={popoverRef}
      role="dialog"
      aria-label={t('notifications')}
      className="notification-center notification-center--popover"
      style={{
        position: 'fixed',
        top: `${position.top}px`,
        right: `${position.right}px`,
        transformOrigin: 'top right',
        zIndex: 10001,
      }}
      onClick={(e) => e.stopPropagation()}
    >
      <NotificationsView
        embedded
        externalSnapshot={notifSnapshot}
        agents={agents}
        threads={threads}
        onClose={onClose}
        onNavigateAgent={(id) => {
          setSelectedAgentId(id);
          setAgentViewMode?.('chats');
          setWorkMode('agent');
          closeOverlaysAndPopover();
        }}
        onNavigateThread={(threadId, agentId) => {
          if (agentId) {
            setSelectedAgentId(agentId);
            setAgentViewMode?.('chats');
            if (setSelectedAgentThreadId) {
              setSelectedAgentThreadId(threadId);
            } else {
              setSelectedThreadId(threadId);
            }
            setWorkMode('agent');
          } else {
            setSelectedThreadId(threadId);
            setWorkMode('chat');
          }
          onMarkThreadRead?.(threadId);
          closeOverlaysAndPopover();
        }}
        onNavigateTerminal={(sessionId, workspaceId) => {
          navigateToTerminalTarget(sessionId, workspaceId, {
            setSelectedWorkspaceId,
            setThreadSurface,
            setSelectedThreadId,
            setWorkMode,
          });
          closeOverlaysAndPopover();
        }}
        onNavigateMode={(m) => {
          setWorkMode(m);
          closeOverlaysAndPopover();
        }}
        onOpenCampaigns={() => {
          setRoutinesOpen?.(false);
          setSettingsOpen(false);
          setCampaignsOpen?.(true);
          onClose();
        }}
        onOpenSettings={() => {
          onClose();
          setRoutinesOpen?.(false);
          setCampaignsOpen?.(false);
          setSettingsOpen(true);
          try {
            writeKitePref('settingsTab', 'notifications');
          } catch (err) {
            console.warn('[AppNotificationsPopover] Failed to persist settingsTab:', err);
          }
        }}
      />
    </motion.div>
  );

  if (typeof document === 'undefined') return null;

  return createPortal(
    <AnimatePresence>{isOpen && popoverNode}</AnimatePresence>,
    document.body
  );
};
