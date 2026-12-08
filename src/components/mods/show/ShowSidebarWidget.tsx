import React, { useMemo } from 'react';
import { Presentation } from 'lucide-react';
import { useMessages } from '../../../lib/i18n';
import { modsPrimaryMessages } from '../../../lib/i18n/messages/modsPrimary';
import { requestOpenShowPane } from '../../../lib/ipc/showCanvas';
import { dispatchModIntent } from '../../../lib/mods/modIntentDispatcher';
import type { ModRegion } from '../../../lib/mods/modTypes';
import { useModHostSlice } from '../../../lib/mods/useModHostSlice';
import { useThreadShowViews } from '../../../lib/show/showStore';
import {
  countPendingQuestions,
  hasPendingQuestion,
  summarizeBlockTypes,
  type ShowViewSpec,
} from '../../../lib/show/types';
import { getLocalizedBlockTypeLabel } from './ShowBlockRenderer';
import './show-panel.css';

export interface ShowSidebarWidgetProps {
  region?: ModRegion;
  threadId?: string | null;
  effectiveMode?: 'code' | 'chat';
  onOpenInDock?: (pane?: string) => void;
  prefetchedViews?: readonly ShowViewSpec[];
}

export const ShowSidebarWidget: React.FC<ShowSidebarWidgetProps> = ({
  region = 'sidebar',
  threadId,
  effectiveMode,
  onOpenInDock,
  prefetchedViews,
}) => {
  const { locale, t } = useMessages(modsPrimaryMessages);
  const isCodeMode = effectiveMode === 'code';
  const shouldFetch = !isCodeMode && prefetchedViews === undefined;
  const { views: fetchedViews } = useThreadShowViews(shouldFetch ? threadId : null);
  const views = prefetchedViews ?? fetchedViews;
  const asks = useModHostSlice('asks');

  const showAsks = useMemo(
    () => asks.filter((ask) => ask.kind === 'show-question'),
    [asks]
  );
  const currentThreadAsks = useMemo(
    () => showAsks.filter((ask) => Boolean(threadId) && ask.threadId === threadId),
    [showAsks, threadId]
  );
  const otherThreadAsks = useMemo(
    () => showAsks.filter((ask) => !threadId || ask.threadId !== threadId),
    [showAsks, threadId]
  );

  const localPendingCount = useMemo(() => countPendingQuestions(views), [views]);
  const pendingCount = Math.max(localPendingCount, currentThreadAsks.length) + otherThreadAsks.length;
  const previewViews = useMemo(() => views.slice(0, 4), [views]);

  if (isCodeMode || (views.length === 0 && pendingCount === 0)) {
    return null;
  }

  const openPane = (pane?: string, targetThreadId?: string) => {
    const resolvedThreadId = targetThreadId?.trim() || threadId?.trim() || undefined;
    if (targetThreadId && targetThreadId !== threadId) {
      dispatchModIntent(
        { type: 'thread.focus', threadId: targetThreadId },
        { explicitUserGesture: true, sourceModId: 'show' }
      );
    }
    requestOpenShowPane({
      threadId: resolvedThreadId,
      pane,
    });
    onOpenInDock?.(pane);
  };

  const handleOpenPrimary = () => {
    const localPendingView = views.find((view) => hasPendingQuestion(view));
    if (localPendingView) {
      openPane(localPendingView.pane);
      return;
    }
    const firstCrossAsk = otherThreadAsks[0];
    if (firstCrossAsk) {
      openPane(firstCrossAsk.summary, firstCrossAsk.threadId);
      return;
    }
    openPane(views[0]?.pane);
  };

  if (region === 'status-bar') {
    const statusTitle =
      pendingCount > 0
        ? t(pendingCount === 1 ? 'showStatusPendingOne' : 'showStatusPendingMany', {
            count: pendingCount,
          })
        : t(views.length === 1 ? 'showStatusCanvasOne' : 'showStatusCanvasMany', {
            count: views.length,
          });

    return (
      <button
        type="button"
        className={`kite-mod-statusbar-chip${pendingCount > 0 ? ' kite-mod-tone--warn' : ''}`}
        data-testid="show-statusbar-chip"
        onClick={handleOpenPrimary}
        title={statusTitle}
        aria-label={statusTitle}
      >
        {pendingCount > 0 ? <span className="show-pending-dot" aria-hidden="true" /> : null}
        <Presentation size={12} aria-hidden="true" />
        <span>Show</span>
        <span className="kite-mod-statusbar-chip__val">
          {pendingCount > 0 ? pendingCount : views.length}
        </span>
      </button>
    );
  }

  return (
    <section
      className="show-sidebar-widget"
      data-testid="show-sidebar-widget"
      aria-label={t('showThreadViewsAria')}
    >
      <button
        type="button"
        className="show-sidebar-widget__header"
        onClick={handleOpenPrimary}
      >
        <span className="show-row">
          <Presentation size={13} aria-hidden="true" />
          <span>Show</span>
          <span className="show-micro-chip">{views.length}</span>
        </span>
        {pendingCount > 0 ? (
          <span className="show-micro-chip show-micro-chip--warn">
            {t(pendingCount === 1 ? 'showPendingCountOne' : 'showPendingCountMany', {
              count: pendingCount,
            })}
          </span>
        ) : null}
      </button>

      {previewViews.map((view) => {
        const summary = summarizeBlockTypes(view.blocks);
        const pending = hasPendingQuestion(view);
        const summaryText = summary
          .map((item) => {
            const label = getLocalizedBlockTypeLabel(item.type, locale);
            return item.count > 1 ? `${item.count} ${label}` : label;
          })
          .join(' · ');

        return (
          <button
            key={view.pane}
            type="button"
            className="show-sidebar-widget__row"
            onClick={() => openPane(view.pane)}
            data-testid={`show-sidebar-row-${view.pane}`}
          >
            <span className="show-row--between">
              <span className="show-sidebar-widget__row-title" title={view.title}>
                {view.title}
              </span>
              {pending ? (
                <span className="show-pending-dot" aria-label={t('showPendingQuestionAria')} />
              ) : null}
            </span>
            <span className="show-muted-note">{summaryText || view.pane}</span>
          </button>
        );
      })}

      {otherThreadAsks.slice(0, 3).map((ask) => (
        <button
          key={ask.id}
          type="button"
          className="show-sidebar-widget__row"
          onClick={() => openPane(ask.summary, ask.threadId)}
          data-testid={`show-sidebar-ask-${ask.id}`}
        >
          <span className="show-row--between">
            <span className="show-sidebar-widget__row-title" title={ask.title}>
              {ask.title}
            </span>
            <span className="show-pending-dot" aria-label={t('showPendingQuestionOtherThreadAria')} />
          </span>
          <span className="show-muted-note">{ask.threadTitle || ask.threadId}</span>
        </button>
      ))}
    </section>
  );
};
