import React, { useEffect, useMemo, type MutableRefObject } from 'react';
import type { ChatItem } from '../../types';
import { useThreadShowViews } from '../../lib/show/showStore';
import type { ShowViewSpec } from '../../lib/show/types';
import {
  INSERT_COMPOSER_TEXT_EVENT,
  type InsertComposerTextDetail,
} from '../../lib/surfaces/surfaceIpc';
import {
  resolveTranscriptSurfaceHomes,
  useThreadSurfaceUi,
  type TranscriptSurfaceHome,
} from '../../lib/surfaces/surfaceStore';
import type { SurfaceSnapshot } from '../../lib/surfaces/types';
import { extractTranscriptSurfaceSnapshots } from './InlineSurfaceEntry';
import { ExpandedSurfaceOverlay, PinnedSurfacePanel } from './PinnedSurfacePanel';

export interface ThreadInlineSurfaceController {
  surfaceHomes: ReadonlyMap<number, TranscriptSurfaceHome>;
  liveShowViews: ShowViewSpec[];
  onShowViewUpdated: (view: ShowViewSpec) => void;
  pinnedIds: string[];
  activePinnedId: string | null;
  expandedId: string | null;
  fallbackSnapshots: ReadonlyMap<string, SurfaceSnapshot>;
  selectPinnedSurface: (id: string) => void;
  unpinSurface: (id: string) => void;
  pinSurface: (id: string) => void;
  expandSurface: (id: string) => void;
  collapseSurface: () => void;
  isPinned: (id: string) => boolean;
}

export function useThreadInlineSurfaces(params: {
  threadId: string;
  timelineItems: readonly ChatItem[];
  promptRef: MutableRefObject<string>;
  onChangePromptRef: MutableRefObject<(next: string) => void>;
  paneRef: MutableRefObject<HTMLElement | null>;
}): ThreadInlineSurfaceController {
  const { threadId, timelineItems, promptRef, onChangePromptRef, paneRef } = params;
  const showViews = useThreadShowViews(threadId);
  const surfaceUi = useThreadSurfaceUi(threadId);

  const surfaceHomes = useMemo(
    () => resolveTranscriptSurfaceHomes(timelineItems, showViews.views),
    [showViews.views, timelineItems]
  );
  const fallbackSnapshots = useMemo(
    () => extractTranscriptSurfaceSnapshots(timelineItems, threadId),
    [timelineItems, threadId]
  );

  useEffect(() => {
    const onInsertComposerText = (ev: Event) => {
      const detail = (ev as CustomEvent<InsertComposerTextDetail | undefined>).detail;
      if (!detail?.text) return;
      if (detail.threadId && detail.threadId !== threadId) return;
      const current = promptRef.current;
      onChangePromptRef.current(current ? `${current}\n${detail.text}` : detail.text);
      const el = paneRef.current?.querySelector(
        '.chat-composer textarea, textarea'
      ) as HTMLTextAreaElement | null;
      el?.focus();
    };
    window.addEventListener(INSERT_COMPOSER_TEXT_EVENT, onInsertComposerText);
    return () => window.removeEventListener(INSERT_COMPOSER_TEXT_EVENT, onInsertComposerText);
  }, [threadId, promptRef, onChangePromptRef, paneRef]);

  return {
    surfaceHomes,
    liveShowViews: showViews.views,
    onShowViewUpdated: showViews.updateViewLocal,
    pinnedIds: surfaceUi.pinnedIds,
    activePinnedId: surfaceUi.activePinnedId,
    expandedId: surfaceUi.expandedId,
    fallbackSnapshots,
    selectPinnedSurface: surfaceUi.selectPinnedSurface,
    unpinSurface: surfaceUi.unpinSurface,
    pinSurface: surfaceUi.pinSurface,
    expandSurface: surfaceUi.expandSurface,
    collapseSurface: surfaceUi.collapseSurface,
    isPinned: surfaceUi.isPinned,
  };
}

export const ThreadInlineSurfaceChrome: React.FC<{
  threadId: string;
  workspaceId: string | null;
  workspacePath: string | null;
  controller: ThreadInlineSurfaceController;
}> = ({ threadId, workspaceId, workspacePath, controller }) => (
  <>
    {controller.pinnedIds.length > 0 ? (
      <PinnedSurfacePanel
        threadId={threadId}
        workspaceId={workspaceId}
        workspacePath={workspacePath}
        pinnedIds={controller.pinnedIds}
        activePinnedId={controller.activePinnedId}
        liveViews={controller.liveShowViews}
        fallbackSnapshots={controller.fallbackSnapshots}
        onSelectPinned={controller.selectPinnedSurface}
        onUnpin={controller.unpinSurface}
        onExpand={controller.expandSurface}
        onViewUpdated={controller.onShowViewUpdated}
      />
    ) : null}
    {controller.expandedId ? (
      <ExpandedSurfaceOverlay
        threadId={threadId}
        workspaceId={workspaceId}
        workspacePath={workspacePath}
        expandedId={controller.expandedId}
        liveViews={controller.liveShowViews}
        fallbackSnapshots={controller.fallbackSnapshots}
        isPinned={controller.isPinned}
        onTogglePin={(id) =>
          controller.isPinned(id) ? controller.unpinSurface(id) : controller.pinSurface(id)
        }
        onCollapse={controller.collapseSurface}
        onViewUpdated={controller.onShowViewUpdated}
      />
    ) : null}
  </>
);
