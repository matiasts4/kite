import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ExternalLink, Presentation } from 'lucide-react';
import type { ChatItem } from '../../types';
import { useMessages } from '../../lib/i18n';
import { modsPrimaryMessages } from '../../lib/i18n/messages/modsPrimary';
import {
  normalizeShowBlock,
  requestOpenShowPane,
  submitShowAnswer,
} from '../../lib/ipc/showCanvas';
import type { ShowAnswerRequest, ShowBlock, ShowViewSpec } from '../../lib/show/types';
import {
  defaultSurfaceTitle,
  isSurfaceKind,
  type SurfaceKind,
  type SurfaceSnapshot,
} from '../../lib/surfaces/types';
import {
  normalizeSurfaceSpec,
  serializeSurfaceSpecForBackend,
  viewSpecToSurfaceSnapshot,
} from '../../lib/surfaces/surfaceWireAdapter';
import {
  matchLiveViewForSpilledItem,
  useThreadSurfaceUi,
  type TranscriptSurfaceHome,
} from '../../lib/surfaces/surfaceStore';
import {
  extractShowCanvasPayload,
  isFailedShowCanvasToolItem,
  isStrictShowCanvasInvocation,
} from '../views/chat/chatItemHelpers';
import { ShowBlockFrame } from '../mods/show/ShowBlockRenderer';
import type { InteractiveSurfaceProps } from './CanvasMinimap';
import {
  DrawingSurfaceRow,
  ExpandedSurfaceRow,
  FailedSurfaceRow,
  PinnedSurfaceRow,
  SupersededSurfaceRow,
  SurfaceEventCard,
} from './SurfaceCardFrame';
import { DiagramCanvasSurface } from './DiagramCanvasSurface';
import { SequenceCanvasSurface } from './SequenceCanvasSurface';
import { ErdCanvasSurface } from './ErdCanvasSurface';
import { StateCanvasSurface } from './StateCanvasSurface';
import { TimelineCanvasSurface } from './TimelineCanvasSurface';
import { TableSurface } from './TableSurface';
import { FormSurface } from './FormSurface';
import { ChecklistSurface } from './ChecklistSurface';
import { KanbanSurface } from './KanbanSurface';
import { ChartSurface } from './ChartSurface';
import { ReviewSurface } from './ReviewSurface';
import { HtmlSandboxSurface } from './HtmlSandboxSurface';
import './surfaces.css';

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim().length > 0 ? v.trim() : undefined;
}

function parseRawPayload(detail?: string | null): Record<string, unknown> | null {
  if (!detail || !detail.trim()) return null;
  try {
    const parsed = JSON.parse(detail);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const rec = parsed as Record<string, unknown>;
    const nested = rec.Arguments ?? rec.arguments;
    if (nested && typeof nested === 'object' && !Array.isArray(nested)) {
      return nested as Record<string, unknown>;
    }
    return rec;
  } catch {
    return null;
  }
}

/** Switches cleanly over all 12 interactive surface kinds and renders the matching component. */
export function renderSurfaceByKind(
  props: InteractiveSurfaceProps<SurfaceKind>
): React.ReactElement {
  switch (props.snapshot.kind) {
    case 'diagram':
      return <DiagramCanvasSurface {...(props as InteractiveSurfaceProps<'diagram'>)} />;
    case 'sequence':
      return <SequenceCanvasSurface {...(props as InteractiveSurfaceProps<'sequence'>)} />;
    case 'erd':
      return <ErdCanvasSurface {...(props as InteractiveSurfaceProps<'erd'>)} />;
    case 'state':
      return <StateCanvasSurface {...(props as InteractiveSurfaceProps<'state'>)} />;
    case 'timeline':
      return <TimelineCanvasSurface {...(props as InteractiveSurfaceProps<'timeline'>)} />;
    case 'table':
      return <TableSurface {...(props as InteractiveSurfaceProps<'table'>)} />;
    case 'form':
      return <FormSurface {...(props as InteractiveSurfaceProps<'form'>)} />;
    case 'checklist':
      return <ChecklistSurface {...(props as InteractiveSurfaceProps<'checklist'>)} />;
    case 'kanban':
      return <KanbanSurface {...(props as InteractiveSurfaceProps<'kanban'>)} />;
    case 'chart':
      return <ChartSurface {...(props as InteractiveSurfaceProps<'chart'>)} />;
    case 'review':
      return <ReviewSurface {...(props as InteractiveSurfaceProps<'review'>)} />;
    case 'html':
      return <HtmlSandboxSurface {...(props as InteractiveSurfaceProps<'html'>)} />;
  }
}

/** Merges an updated `SurfaceSnapshot` back into a `ShowViewSpec` for live store parity. */
export function snapshotToShowViewSpec(
  snapshot: SurfaceSnapshot,
  existing?: ShowViewSpec | null
): ShowViewSpec {
  const base: ShowViewSpec = existing ?? {
    pane: snapshot.id,
    title: snapshot.title,
    threadId: snapshot.threadId,
    placement: 'right',
    at: snapshot.updatedAt,
    updatedAt: snapshot.updatedAt,
    version: snapshot.version,
    blocks: [],
  };
  return {
    ...base,
    pane: snapshot.id,
    title: snapshot.title,
    threadId: snapshot.threadId,
    version: snapshot.version,
    updatedAt: snapshot.updatedAt,
    ...(snapshot.cwd ? { cwd: snapshot.cwd } : {}),
    surfaceKind: snapshot.kind,
    surfaceSpec: serializeSurfaceSpecForBackend(snapshot.kind, snapshot.spec),
    closed: snapshot.closed,
    events: snapshot.events,
  } as ShowViewSpec;
}

/** Builds a fallback map of `pane -> SurfaceSnapshot` from transcript items for instant pin/expand resolution. */
export function extractTranscriptSurfaceSnapshots(
  items: readonly ChatItem[],
  threadId: string,
  locale: string = 'en'
): Map<string, SurfaceSnapshot> {
  const map = new Map<string, SurfaceSnapshot>();
  const versionCounts = new Map<string, number>();

  for (const item of items) {
    const payload = extractShowCanvasPayload(item);
    if (!payload) continue;
    const rawKind = payload.kind ?? payload.surfaceKind ?? payload.surface_kind;
    if (!isSurfaceKind(rawKind)) continue;
    const pane = str(payload.pane) ?? str(payload.id) ?? 'default';
    const nextVersion = (versionCounts.get(pane) ?? 0) + 1;
    versionCounts.set(pane, nextVersion);
    const closed = payload.action === 'close' || payload.closed === true;
    const rawSpec = payload.spec ?? payload.surfaceSpec ?? payload.patch;
    const prev = map.get(pane);
    const title = str(payload.title) ?? prev?.title ?? defaultSurfaceTitle(rawKind, locale);
    const spec =
      rawSpec !== undefined
        ? normalizeSurfaceSpec(rawKind, rawSpec)
        : prev?.spec ?? normalizeSurfaceSpec(rawKind, {});
    const versionFromPayload =
      typeof payload.version === 'number' && Number.isFinite(payload.version) && payload.version >= 1
        ? Math.floor(payload.version)
        : nextVersion;
    map.set(pane, {
      id: pane,
      threadId: threadId || 'default',
      kind: rawKind,
      title,
      version: versionFromPayload,
      spec,
      closed,
      events: prev?.events ?? [],
      updatedAt: item.createdAtUnixMs || Date.now(),
    });
  }
  return map;
}

interface LegacyInlineBlocksCardProps {
  view: ShowViewSpec;
  threadId: string;
  onViewUpdated?: (view: ShowViewSpec) => void;
}

const LegacyInlineBlocksCard: React.FC<LegacyInlineBlocksCardProps> = ({
  view,
  threadId,
  onViewUpdated,
}) => {
  const { t } = useMessages(modsPrimaryMessages);
  const [collapsed, setCollapsed] = useState<Record<number, boolean>>({});
  const [submittingKey, setSubmittingKey] = useState<string | null>(null);

  const handleOpenInShow = () => {
    requestOpenShowPane({
      threadId: threadId || undefined,
      pane: view.pane,
    });
  };

  const handleDispatchAnswer = useCallback(
    async (
      blockIndex: number,
      partial: Omit<ShowAnswerRequest, 'threadId' | 'pane' | 'blockIndex'>
    ) => {
      if (!threadId) return;
      const key = `${view.pane}:${blockIndex}`;
      setSubmittingKey(key);
      try {
        const res = await submitShowAnswer({
          threadId,
          pane: view.pane,
          blockIndex,
          ...partial,
        });
        if (res?.view && onViewUpdated) {
          onViewUpdated(res.view);
        }
      } catch (err) {
        console.warn('[InlineSurfaceEntry] Failed submitting legacy block answer:', err);
      } finally {
        setSubmittingKey(null);
      }
    },
    [onViewUpdated, threadId, view.pane]
  );

  return (
    <article className="ks-card" data-testid="show-inline-card">
      <header className="ks-header">
        <div className="ks-header__left">
          <span className="ks-header__icon">
            <Presentation size={13} aria-hidden="true" />
          </span>
          <h4 className="ks-header__title" title={view.title}>
            {view.title}
          </h4>
          <span className="ks-version-chip">{view.pane}</span>
        </div>

        <div className="ks-header__actions">
          <button
            type="button"
            className="ks-btn"
            onClick={handleOpenInShow}
            data-testid="show-inline-open-btn"
          >
            <ExternalLink size={12} aria-hidden="true" />
            <span>{t('showOpenInShow')}</span>
          </button>
        </div>
      </header>

      <div className="ks-body ks-body--panel ks-body--legacy">
        {view.blocks.map((block, idx) => (
          <ShowBlockFrame
            key={`${view.pane}-block-${idx}-${block.type}`}
            block={block}
            idx={idx}
            displayedView={view}
            displayedVersion={view.version ?? 1}
            isFocused={false}
            isCollapsed={Boolean(collapsed[idx])}
            isHistorical={false}
            submittingKey={submittingKey}
            inStage={false}
            onFocusBlock={() => undefined}
            onToggleCollapse={(i) =>
              setCollapsed((prev) => ({ ...prev, [i]: !prev[i] }))
            }
            onExpandBlockToStage={handleOpenInShow}
            onDispatchAnswer={handleDispatchAnswer}
          />
        ))}
      </div>
    </article>
  );
};

export interface InlineSurfaceEntryProps {
  item: ChatItem;
  threadId?: string | null;
  workspaceId?: string | null;
  workspacePath?: string | null;
  homeMeta?: TranscriptSurfaceHome | null;
  liveViews?: readonly ShowViewSpec[];
  onViewUpdated?: (view: ShowViewSpec) => void;
}

export const InlineSurfaceEntry: React.FC<InlineSurfaceEntryProps> = ({
  item,
  threadId = null,
  workspaceId = null,
  workspacePath = null,
  homeMeta = null,
  liveViews = [],
  onViewUpdated,
}) => {
  const { locale } = useMessages(modsPrimaryMessages);
  const strictShow = isStrictShowCanvasInvocation(item);
  const rawPayload = useMemo(() => parseRawPayload(item.detail), [item.detail]);
  const validPayload = useMemo(() => extractShowCanvasPayload(item), [item]);

  const effectiveThreadId = (threadId ?? '').trim();
  const surfaceUi = useThreadSurfaceUi(effectiveThreadId);

  const explicitPane =
    homeMeta?.pane ??
    str(validPayload?.pane) ??
    str(validPayload?.id) ??
    str(rawPayload?.pane) ??
    str(rawPayload?.id) ??
    null;

  const liveView = useMemo(() => {
    if (explicitPane) {
      return liveViews.find((v) => v.pane === explicitPane) ?? null;
    }
    if (validPayload?._spilledOutput === true) {
      return matchLiveViewForSpilledItem(item.createdAtUnixMs, liveViews);
    }
    return null;
  }, [explicitPane, item.createdAtUnixMs, liveViews, validPayload?._spilledOutput]);

  const pane = explicitPane ?? liveView?.pane ?? 'default';

  const liveSnapshot = useMemo(
    () => (liveView ? viewSpecToSurfaceSnapshot(liveView) : null),
    [liveView]
  );

  const payloadKindRaw =
    validPayload?.kind ??
    validPayload?.surfaceKind ??
    validPayload?.surface_kind ??
    rawPayload?.kind ??
    rawPayload?.surfaceKind;
  const surfaceKind: SurfaceKind | undefined =
    liveSnapshot?.kind ?? (isSurfaceKind(payloadKindRaw) ? payloadKindRaw : undefined);

  const title =
    liveSnapshot?.title ??
    str(validPayload?.title) ??
    str(rawPayload?.title) ??
    str(liveView?.title) ??
    (surfaceKind ? defaultSurfaceTitle(surfaceKind, locale) : pane);

  const [localSnapshot, setLocalSnapshot] = useState<SurfaceSnapshot | null>(null);
  useEffect(() => {
    setLocalSnapshot(null);
  }, [liveSnapshot?.id, liveSnapshot?.version]);

  const handleSnapshotUpdated = useCallback(
    (next: SurfaceSnapshot) => {
      setLocalSnapshot(next);
      if (onViewUpdated) {
        onViewUpdated(snapshotToShowViewSpec(next, liveView));
      }
    },
    [liveView, onViewUpdated]
  );

  // 1. Failed kite_show invocation (strict match only, never unrelated commands/tools)
  if (isFailedShowCanvasToolItem(item)) {
    if (!strictShow) return null;
    const errorText = (item.text ?? '').trim();
    return <FailedSurfaceRow title={title} error={errorText} kind={surfaceKind} />;
  }

  const hasLegacyBlocks =
    (liveView !== null && Array.isArray(liveView.blocks) && liveView.blocks.length > 0) ||
    (Array.isArray(validPayload?.blocks) && validPayload.blocks.length > 0);
  const hasUnifiedSpec =
    liveSnapshot !== null ||
    Boolean(
      surfaceKind &&
        (validPayload?.spec !== undefined ||
          validPayload?.surfaceSpec !== undefined ||
          validPayload?.patch !== undefined ||
          validPayload?.action === 'close')
    );

  // 2. Streaming / drawing before payload or blocks arrive
  if (item.streaming && strictShow && !hasUnifiedSpec && !hasLegacyBlocks) {
    return <DrawingSurfaceRow title={title} kind={surfaceKind} />;
  }

  // Nothing valid to render
  if (!validPayload && !liveSnapshot) {
    return null;
  }

  // 3. Superseded older version in transcript
  if (homeMeta && !homeMeta.isHome) {
    return (
      <SupersededSurfaceRow
        title={title}
        version={homeMeta.versionHint}
        kind={surfaceKind}
      />
    );
  }

  // 4. Closed surface
  const isClosed =
    validPayload?.action === 'close' ||
    validPayload?.closed === true ||
    liveSnapshot?.closed === true ||
    Boolean((liveView as { closed?: boolean } | null)?.closed);
  if (isClosed) {
    return (
      <SupersededSurfaceRow
        title={title}
        version={liveSnapshot?.version ?? homeMeta?.versionHint ?? 1}
        closed
        kind={surfaceKind}
      />
    );
  }

  // 5. Expanded in conversation overlay
  if (surfaceUi.isExpanded(pane)) {
    return (
      <ExpandedSurfaceRow
        title={title}
        kind={surfaceKind}
        onCollapse={surfaceUi.collapseSurface}
      />
    );
  }

  // 6. Pinned in side panel
  if (surfaceUi.isPinned(pane)) {
    return (
      <PinnedSurfaceRow
        title={title}
        kind={surfaceKind}
        onUnpin={() => surfaceUi.unpinSurface(pane)}
      />
    );
  }

  // 7. Live inline unified 12-kind interactive surface
  if (hasUnifiedSpec && surfaceKind) {
    const baseSnapshot: SurfaceSnapshot =
      localSnapshot ??
      liveSnapshot ?? {
        id: pane,
        threadId: effectiveThreadId || 'default',
        kind: surfaceKind,
        title,
        version:
          typeof validPayload?.version === 'number' &&
          Number.isFinite(validPayload.version) &&
          validPayload.version >= 1
            ? Math.floor(validPayload.version)
            : homeMeta?.versionHint ?? 1,
        spec: normalizeSurfaceSpec(
          surfaceKind,
          validPayload?.spec ?? validPayload?.surfaceSpec ?? validPayload?.patch ?? {}
        ),
        closed: false,
        events: [],
        updatedAt: item.createdAtUnixMs || Date.now(),
      };

    const latestEvent =
      baseSnapshot.events.length > 0
        ? baseSnapshot.events[baseSnapshot.events.length - 1]
        : null;

    return (
      <div className="ks-inline-entry" data-testid="inline-surface-entry" data-surface-pane={pane}>
        {renderSurfaceByKind({
          snapshot: baseSnapshot,
          workspaceId,
          workspacePath,
          pinned: false,
          expanded: false,
          presentation: 'inline',
          onTogglePin: () => surfaceUi.pinSurface(pane),
          onToggleExpand: () => surfaceUi.expandSurface(pane),
          onSnapshotUpdated: handleSnapshotUpdated,
        })}
        {latestEvent ? (
          <SurfaceEventCard title={baseSnapshot.title} event={latestEvent} />
        ) : null}
      </div>
    );
  }

  // 8. Live inline legacy blocks[] card (stats, image, compare, prototype, blueprint, choice, confirm)
  if (hasLegacyBlocks) {
    const blocks: ShowBlock[] =
      liveView && liveView.blocks.length > 0
        ? liveView.blocks
        : Array.isArray(validPayload?.blocks)
          ? validPayload.blocks.map(normalizeShowBlock)
          : [];
    const legacyView: ShowViewSpec = liveView ?? {
      pane,
      title,
      threadId: effectiveThreadId || 'default',
      placement: 'right',
      at: item.createdAtUnixMs || Date.now(),
      updatedAt: item.createdAtUnixMs || Date.now(),
      version: homeMeta?.versionHint ?? 1,
      blocks,
    };

    return (
      <LegacyInlineBlocksCard
        view={legacyView}
        threadId={effectiveThreadId}
        onViewUpdated={onViewUpdated}
      />
    );
  }

  return null;
};
