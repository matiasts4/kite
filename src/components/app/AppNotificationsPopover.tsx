import React, { Suspense, lazy, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import { surfaceMotion } from '../../motion/standard/surfaces';
import { navigateToTerminalTarget } from '../dock/dockScopeStore';

const NotificationsView = lazy(() =>
  import('../views/NotificationsView').then((m) => ({ default: m.NotificationsView }))
);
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

type PopoverPosition = {
  top?: number;
  bottom?: number;
  left?: number;
  right?: number;
  transformOrigin: string;
};

function computeNotificationsPopoverPosition(anchor: DOMRect | null): PopoverPosition {
  const margin = 12;
  if (!anchor || typeof window === 'undefined') {
    return {
      top: 44,
      right: 16,
      transformOrigin: 'top right',
    };
  }

  const isLowerHalf = anchor.top > window.innerHeight * 0.5;
  const isLeftHalf = anchor.left < window.innerWidth * 0.5;
  const next: PopoverPosition = {
    transformOrigin: `${isLowerHalf ? 'bottom' : 'top'} ${isLeftHalf ? 'left' : 'right'}`,
  };

  if (isLowerHalf) {
    next.bottom = Math.max(34, Math.round(window.innerHeight - anchor.top + 6));
    next.top = undefined;
  } else {
    next.top = Math.round(anchor.bottom + 6);
    next.bottom = undefined;
  }

  if (isLeftHalf) {
    next.left = Math.max(
      margin,
      Math.min(Math.round(anchor.left), Math.max(margin, window.innerWidth - 392 - margin))
    );
    next.right = undefined;
  } else {
    next.right = Math.max(margin, Math.round(window.innerWidth - anchor.right));
    next.left = undefined;
  }

  return next;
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
  useBrowserOverlayOcclusion(isOpen, 'notifications', {
    elementRef: popoverRef,
    radius: 14,
  });
  const [position, setPosition] = useState<PopoverPosition>(() =>
    computeNotificationsPopoverPosition(anchor)
  );

  useEffect(() => {
    if (!isOpen) return;
    const updatePosition = () => {
      setPosition(computeNotificationsPopoverPosition(anchor));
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
        top: position.top !== undefined ? `${position.top}px` : 'auto',
        bottom: position.bottom !== undefined ? `${position.bottom}px` : 'auto',
        left: position.left !== undefined ? `${position.left}px` : 'auto',
        right: position.right !== undefined ? `${position.right}px` : 'auto',
        transformOrigin: position.transformOrigin,
      }}
      onClick={(e) => e.stopPropagation()}
    >
      <Suspense fallback={null}>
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
      </Suspense>
    </motion.div>
  );

  if (typeof document === 'undefined') return null;

  return createPortal(
    <AnimatePresence>{isOpen && popoverNode}</AnimatePresence>,
    document.body
  );
};
