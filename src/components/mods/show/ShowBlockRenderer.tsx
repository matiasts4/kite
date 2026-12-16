import React from 'react';
import {
  BarChart3,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  Columns2,
  FileDiff,
  FileText,
  GitBranch,
  Image as ImageIcon,
  Layers,
  LayoutTemplate,
  ListChecks,
  Map as MapIcon,
  Maximize2,
  Table2,
  Terminal,
  Workflow,
} from 'lucide-react';
import { getAppLocale, translate, useMessages, type AppLocale } from '../../../lib/i18n';
import { modsPrimaryMessages } from '../../../lib/i18n/messages/modsPrimary';
import {
  type ShowAnswerRequest,
  type ShowBlock,
  type ShowBlockType,
  type ShowViewSpec,
} from '../../../lib/show/types';
import { ShowBlueprintBlock } from './ShowBlueprintBlock';
import { ShowChartBlock } from './ShowChartBlock';
import { ShowDiagramBlock } from './ShowDiagramBlock';
import { ShowDiffBlock } from './ShowDiffBlock';
import {
  ShowChoiceBlockView,
  ShowConfirmBlockView,
  ShowLogBlockView,
  type ShowChoiceAnswerPayload,
} from './ShowInteractiveBlock';
import { ShowCompareBlockView, ShowImageBlockView, ShowMarkdownBlockView } from './ShowMediaBlock';
import { ShowPrototypeBlock } from './ShowPrototypeBlock';
import { ShowStatsBlock } from './ShowStatsBlock';
import { ShowTableBlock } from './ShowTableBlock';

export const WIDE_STAGE_BLOCK_TYPES = new Set<ShowBlockType>([
  'blueprint',
  'flow',
  'sequence',
  'mermaid',
  'table',
  'diff',
  'log',
  'prototype',
]);

export function getLocalizedBlockTypeLabel(
  type: ShowBlockType,
  locale: AppLocale = getAppLocale()
): string {
  switch (type) {
    case 'markdown':
      return translate(modsPrimaryMessages, 'showBlockTypeMarkdown', undefined, locale);
    case 'stats':
      return translate(modsPrimaryMessages, 'showBlockTypeStats', undefined, locale);
    case 'table':
      return translate(modsPrimaryMessages, 'showBlockTypeTable', undefined, locale);
    case 'chart':
      return translate(modsPrimaryMessages, 'showBlockTypeChart', undefined, locale);
    case 'flow':
      return translate(modsPrimaryMessages, 'showBlockTypeFlow', undefined, locale);
    case 'sequence':
      return translate(modsPrimaryMessages, 'showBlockTypeSequence', undefined, locale);
    case 'mermaid':
      return translate(modsPrimaryMessages, 'showBlockTypeMermaid', undefined, locale);
    case 'blueprint':
      return translate(modsPrimaryMessages, 'showBlockTypeBlueprint', undefined, locale);
    case 'image':
      return translate(modsPrimaryMessages, 'showBlockTypeImage', undefined, locale);
    case 'compare':
      return translate(modsPrimaryMessages, 'showBlockTypeCompare', undefined, locale);
    case 'diff':
      return translate(modsPrimaryMessages, 'showBlockTypeDiff', undefined, locale);
    case 'log':
      return translate(modsPrimaryMessages, 'showBlockTypeLog', undefined, locale);
    case 'choice':
      return translate(modsPrimaryMessages, 'showBlockTypeChoice', undefined, locale);
    case 'confirm':
      return translate(modsPrimaryMessages, 'showBlockTypeConfirm', undefined, locale);
    case 'prototype':
      return translate(modsPrimaryMessages, 'showBlockTypePrototype', undefined, locale);
    default:
      return type;
  }
}

export function formatLocalizedRelativeTime(
  ms: number,
  locale: AppLocale = getAppLocale(),
  nowMs: number = Date.now()
): string {
  if (!Number.isFinite(ms) || ms <= 0) {
    return translate(modsPrimaryMessages, 'showRelativeJustNow', undefined, locale);
  }
  const deltaSec = Math.max(0, Math.floor((nowMs - ms) / 1000));
  if (deltaSec < 5) {
    return translate(modsPrimaryMessages, 'showRelativeJustNow', undefined, locale);
  }
  if (deltaSec < 60) {
    return translate(modsPrimaryMessages, 'showRelativeSecondsAgo', { count: deltaSec }, locale);
  }
  const deltaMin = Math.floor(deltaSec / 60);
  if (deltaMin < 60) {
    return translate(modsPrimaryMessages, 'showRelativeMinutesAgo', { count: deltaMin }, locale);
  }
  const deltaHours = Math.floor(deltaMin / 60);
  if (deltaHours < 24) {
    return translate(modsPrimaryMessages, 'showRelativeHoursAgo', { count: deltaHours }, locale);
  }
  const deltaDays = Math.floor(deltaHours / 24);
  return translate(modsPrimaryMessages, 'showRelativeDaysAgo', { count: deltaDays }, locale);
}

export function BlockTypeIcon({ type }: { type: ShowBlockType }): React.ReactElement {
  const size = 12;
  switch (type) {
    case 'stats':
      return <Layers size={size} aria-hidden="true" />;
    case 'chart':
      return <BarChart3 size={size} aria-hidden="true" />;
    case 'table':
      return <Table2 size={size} aria-hidden="true" />;
    case 'flow':
      return <Workflow size={size} aria-hidden="true" />;
    case 'sequence':
      return <GitBranch size={size} aria-hidden="true" />;
    case 'mermaid':
      return <Workflow size={size} aria-hidden="true" />;
    case 'blueprint':
      return <MapIcon size={size} aria-hidden="true" />;
    case 'diff':
      return <FileDiff size={size} aria-hidden="true" />;
    case 'image':
      return <ImageIcon size={size} aria-hidden="true" />;
    case 'compare':
      return <Columns2 size={size} aria-hidden="true" />;
    case 'markdown':
      return <FileText size={size} aria-hidden="true" />;
    case 'choice':
      return <ListChecks size={size} aria-hidden="true" />;
    case 'confirm':
      return <CheckSquare size={size} aria-hidden="true" />;
    case 'log':
      return <Terminal size={size} aria-hidden="true" />;
    case 'prototype':
      return <LayoutTemplate size={size} aria-hidden="true" />;
  }
}

export type ShowBlockAnswerDispatcher = (
  blockIndex: number,
  request: Omit<ShowAnswerRequest, 'threadId' | 'pane' | 'blockIndex'>
) => Promise<void>;

export interface ShowBlockFrameProps {
  block: ShowBlock;
  idx: number;
  displayedView: ShowViewSpec;
  displayedVersion: number;
  isFocused: boolean;
  isCollapsed: boolean;
  isHistorical: boolean;
  submittingKey: string | null;
  inStage?: boolean;
  frameRef?: (el: HTMLDivElement | null) => void;
  onFocusBlock: (idx: number) => void;
  onToggleCollapse: (idx: number) => void;
  onExpandBlockToStage: (idx: number) => void;
  onDispatchAnswer: ShowBlockAnswerDispatcher;
  onOpenBrowserUrl?: (url: string, title?: string) => void;
  onExportBrowser?: () => void;
  onOpenImageLightbox?: (idx: number) => void;
}

function ShowBlockContent({
  block,
  idx,
  displayedView,
  isHistorical,
  submittingKey,
  onDispatchAnswer,
  onOpenBrowserUrl,
  onExportBrowser,
  onOpenImageLightbox,
}: {
  block: ShowBlock;
  idx: number;
  displayedView: ShowViewSpec;
  isHistorical: boolean;
  submittingKey: string | null;
  onDispatchAnswer: ShowBlockAnswerDispatcher;
  onOpenBrowserUrl?: (url: string, title?: string) => void;
  onExportBrowser?: () => void;
  onOpenImageLightbox?: (idx: number) => void;
}): React.ReactNode {
  const isSubmittingThis = Boolean(
    submittingKey?.startsWith(`${displayedView.pane}:${idx}:`)
  );
  const disabledByHistory = isSubmittingThis || isHistorical;

  switch (block.type) {
    case 'stats':
      return <ShowStatsBlock block={block} />;
    case 'chart':
      return <ShowChartBlock block={block} />;
    case 'table':
      return <ShowTableBlock block={block} />;
    case 'flow':
    case 'sequence':
    case 'mermaid':
      return <ShowDiagramBlock block={block} />;
    case 'blueprint':
      return (
        <ShowBlueprintBlock
          block={block}
          viewTitle={displayedView.title}
          viewAt={displayedView.updatedAt}
          submitting={disabledByHistory}
          onSubmitNodeRequest={(nodeId, nodeLabel, changeRequest) =>
            onDispatchAnswer(idx, {
              kind: 'blueprint_change',
              nodeId,
              nodeLabel,
              changeRequest,
            })
          }
        />
      );
    case 'diff':
      return (
        <ShowDiffBlock
          block={block}
          submitting={disabledByHistory}
          onSubmitLineComment={(file, line, comment) =>
            onDispatchAnswer(idx, {
              kind: 'diff_comment',
              diffComments: [{ file, line, comment }],
            })
          }
          onSubmitReviewBatch={(summary) =>
            onDispatchAnswer(idx, {
              kind: 'diff_comment',
              note: summary,
            })
          }
        />
      );
    case 'image':
      return (
        <ShowImageBlockView
          block={block}
          onOpenLightbox={onOpenImageLightbox ? () => onOpenImageLightbox(idx) : undefined}
        />
      );
    case 'compare':
      return <ShowCompareBlockView block={block} />;
    case 'markdown':
      return <ShowMarkdownBlockView block={block} />;
    case 'choice':
      return (
        <ShowChoiceBlockView
          block={block}
          submitting={disabledByHistory}
          onAnswer={(payload: ShowChoiceAnswerPayload) =>
            onDispatchAnswer(idx, {
              kind: 'choice',
              optionIndex: payload.optionIndex,
              optionId: payload.optionId,
              optionLabel: payload.optionLabel,
              freeText: payload.freeText,
            })
          }
        />
      );
    case 'confirm':
      return (
        <ShowConfirmBlockView
          block={block}
          submitting={disabledByHistory}
          onAnswer={(confirmed, note) =>
            onDispatchAnswer(idx, {
              kind: 'confirm',
              confirmed,
              note,
            })
          }
        />
      );
    case 'log':
      return (
        <ShowLogBlockView
          block={block}
          threadId={displayedView.threadId}
          pane={displayedView.pane}
          blockIndex={idx}
          readOnly={isHistorical}
        />
      );
    case 'prototype':
      return (
        <ShowPrototypeBlock
          block={block}
          submitting={disabledByHistory}
          onSubmitAnswer={
            isHistorical ? undefined : (request) => onDispatchAnswer(idx, request)
          }
          onOpenBrowserUrl={onOpenBrowserUrl}
          onExportBrowser={onExportBrowser}
        />
      );
  }
}

export const ShowBlockFrame: React.FC<ShowBlockFrameProps> = ({
  block,
  idx,
  displayedView,
  displayedVersion,
  isFocused,
  isCollapsed,
  isHistorical,
  submittingKey,
  inStage,
  frameRef,
  onFocusBlock,
  onToggleCollapse,
  onExpandBlockToStage,
  onDispatchAnswer,
  onOpenBrowserUrl,
  onExportBrowser,
  onOpenImageLightbox,
}) => {
  const { locale, t } = useMessages(modsPrimaryMessages);
  const showFrameTitle =
    block.title &&
    block.type !== 'stats' &&
    block.type !== 'chart' &&
    block.type !== 'table' &&
    block.type !== 'blueprint' &&
    block.type !== 'diff' &&
    block.type !== 'log';
  const isWideInStage = Boolean(inStage && WIDE_STAGE_BLOCK_TYPES.has(block.type));

  return (
    <div
      key={`${displayedView.pane}-v${displayedVersion}-block-${idx}-${block.type}${inStage ? '-stage' : ''}`}
      ref={inStage ? undefined : frameRef}
      className={`show-card-frame${isFocused && !inStage ? ' show-card-frame--focused' : ''}${
        isCollapsed ? ' show-card-frame--collapsed' : ''
      }${isWideInStage ? ' show-stage__item--wide' : ''}`}
      onClick={() => onFocusBlock(idx)}
      data-testid={inStage ? `show-stage-block-${idx}` : `show-block-frame-${idx}`}
    >
      <div className="show-card-frame__bar">
        <div className="show-card-frame__left">
          <span className="show-card-frame__kind">
            <BlockTypeIcon type={block.type} />
            <span>{getLocalizedBlockTypeLabel(block.type, locale)}</span>
          </span>
          {showFrameTitle ? (
            <span className="show-card-frame__title" title={block.title}>
              {block.title}
            </span>
          ) : null}
        </div>

        {!inStage ? (
          <div className="show-card-frame__actions">
            <button
              type="button"
              className="show-btn show-btn--icon show-card-frame__icon-btn"
              aria-expanded={!isCollapsed}
              aria-label={isCollapsed ? t('showExpandBlock') : t('showCollapseBlock')}
              title={isCollapsed ? t('showExpandBlock') : t('showCollapseBlock')}
              onClick={(e) => {
                e.stopPropagation();
                onToggleCollapse(idx);
              }}
              data-testid={`show-block-collapse-${idx}`}
            >
              {isCollapsed ? (
                <ChevronRight size={12} aria-hidden="true" />
              ) : (
                <ChevronDown size={12} aria-hidden="true" />
              )}
            </button>
            <button
              type="button"
              className="show-btn show-btn--icon show-card-frame__icon-btn"
              aria-label={t('showFocusBlockFullScreen')}
              title={t('showFocusBlockFullScreen')}
              onClick={(e) => {
                e.stopPropagation();
                onExpandBlockToStage(idx);
              }}
              data-testid={`show-block-focus-${idx}`}
            >
              <Maximize2 size={11} aria-hidden="true" />
            </button>
          </div>
        ) : null}
      </div>

      {!isCollapsed ? (
        <ShowBlockContent
          block={block}
          idx={idx}
          displayedView={displayedView}
          isHistorical={isHistorical}
          submittingKey={submittingKey}
          onDispatchAnswer={onDispatchAnswer}
          onOpenBrowserUrl={onOpenBrowserUrl}
          onExportBrowser={onExportBrowser}
          onOpenImageLightbox={onOpenImageLightbox}
        />
      ) : null}
    </div>
  );
};
