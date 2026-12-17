import React, { Suspense, lazy, useCallback, useEffect, useMemo, useState } from 'react';
import { useExtensionSharedState } from '../../lib/extensions/extensionSharedBus';
import { useNavigationHistory, type NavHistoryEntry } from '../../lib/navigation/navHistory';
import { subscribeNotificationFocus } from '../../lib/notificationsFocus';
import { useOmniSearchShortcut, type OmniSearchThreadItem } from '../modals/OmniSearchModal';
import { openModOverlay } from '../mods/ModOverlayHost';
import { AMBIENT_STRIP_BUS_KEY } from '../mods/apps/kiteVerseStudioModel';
import type { WorkMode } from '../Sidebar';
import type { AgentProfile, Workspace } from '../../types';

const OmniSearchModal = lazy(() =>
  import('../modals/OmniSearchModal').then((m) => ({ default: m.OmniSearchModal }))
);
const KiteVerseAmbientStrip = lazy(() =>
  import('../mods/apps/KiteVerseAmbientStrip').then((m) => ({ default: m.KiteVerseAmbientStrip }))
);

export interface AppCoreUpgradesHostProps {
  workspaces?: Workspace[];
  threads?: OmniSearchThreadItem[];
  agents?: AgentProfile[];
  workspaceId?: string | null;
  threadId?: string | null;
  workMode: WorkMode;
  onSelectThread?: (threadId: string) => void;
  onSelectWorkspace?: (workspaceId: string) => void;
  onSelectAgent?: (agentId: string) => void;
  onSelectMode?: (mode: WorkMode) => void;
  onOpenFile?: (relativePath: string, line?: number) => void;
}

export const AppCoreUpgradesHost: React.FC<AppCoreUpgradesHostProps> = ({
  workspaces = [],
  threads = [],
  agents = [],
  workspaceId = null,
  threadId = null,
  workMode,
  onSelectThread,
  onSelectWorkspace,
  onSelectAgent,
  onSelectMode,
  onOpenFile,
}) => {
  const [omniOpen, setOmniOpen] = useState(false);
  const [ambientStripOpen] = useExtensionSharedState<boolean>(AMBIENT_STRIP_BUS_KEY, false);

  useOmniSearchShortcut(
    useCallback(() => {
      setOmniOpen((prev) => !prev);
    }, [])
  );

  // Ctrl/Cmd+Shift+M opens Interactive Docs & Guided Code Tour overlay.
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === 'm') {
        event.preventDefault();
        openModOverlay({
          modId: 'interactive-docs',
          title: 'Interactive Docs & Guided Code Tour',
          kind: 'dialog',
          widthPx: 920,
          heightPx: 640,
          anchor: 'center',
        });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const handleNavNavigate = useCallback(
    (entry: NavHistoryEntry) => {
      if (entry.workspaceId && onSelectWorkspace) {
        onSelectWorkspace(entry.workspaceId);
      }
      if (entry.kind === 'thread' && onSelectThread) {
        onSelectThread(entry.id);
      } else if (entry.kind === 'agent' && onSelectAgent) {
        onSelectAgent(entry.id);
      } else if (entry.kind === 'workspace' && onSelectWorkspace) {
        onSelectWorkspace(entry.id);
      } else if (entry.kind === 'code' && onSelectMode) {
        onSelectMode('code');
      }
    },
    [onSelectAgent, onSelectMode, onSelectThread, onSelectWorkspace]
  );

  const navHistory = useNavigationHistory(handleNavNavigate);

  useEffect(() => {
    if (threadId) {
      navHistory.push({ kind: 'thread', id: threadId, workspaceId });
    } else if (workspaceId) {
      navHistory.push({
        kind: workMode === 'code' ? 'code' : 'workspace',
        id: workspaceId,
        workspaceId,
      });
    }
  }, [navHistory.push, threadId, workMode, workspaceId]);

  // OS Click-to-Focus Notification Routing.
  useEffect(() => {
    return subscribeNotificationFocus((target) => {
      if (target.workspaceId && onSelectWorkspace) {
        onSelectWorkspace(target.workspaceId);
      }
      if (target.agentId && onSelectAgent) {
        onSelectAgent(target.agentId);
      } else if (target.threadId && onSelectThread) {
        onSelectThread(target.threadId);
      }
      if (target.mode === 'code' || target.mode === 'chat' || target.mode === 'agent') {
        onSelectMode?.(target.mode);
      }
    });
  }, [onSelectAgent, onSelectMode, onSelectThread, onSelectWorkspace]);

  const normalizedThreads = useMemo<OmniSearchThreadItem[]>(
    () => threads.map((t) => ({ id: t.id, title: t.title, workspaceId: t.workspaceId })),
    [threads]
  );

  return (
    <>
      {omniOpen && (
        <Suspense fallback={null}>
          <OmniSearchModal
            isOpen={omniOpen}
            onClose={() => setOmniOpen(false)}
            activeWorkspaceId={workspaceId}
            workspaces={workspaces}
            threads={normalizedThreads}
            agents={agents}
            onSelectThread={(tid, wsId) => {
              if (wsId && onSelectWorkspace) onSelectWorkspace(wsId);
              onSelectThread?.(tid);
              setOmniOpen(false);
            }}
            onSelectWorkspace={(wsId) => {
              onSelectWorkspace?.(wsId);
              setOmniOpen(false);
            }}
            onOpenFile={(filePath, _wsId, line) => {
              onOpenFile?.(filePath, line);
              setOmniOpen(false);
            }}
            onSelectAgent={(aid) => {
              onSelectAgent?.(aid);
              setOmniOpen(false);
            }}
          />
        </Suspense>
      )}

      {ambientStripOpen && (
        <Suspense fallback={null}>
          <KiteVerseAmbientStrip dismissible />
        </Suspense>
      )}
    </>
  );
};
