import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Map as MapIcon, Send } from 'lucide-react';
import { useMessages } from '../../../lib/i18n';
import { modsPrimaryMessages } from '../../../lib/i18n/messages/modsPrimary';
import { layoutDiagramGraph, parseMermaidFlowchart } from '../../../lib/show/diagramLayout';
import type { ShowBlueprintBlock as ShowBlueprintBlockType } from '../../../lib/show/types';
import { formatLocalizedRelativeTime } from './ShowBlockRenderer';
import {
  DiagramToolbarControls,
  renderDiagramNodeShape,
  renderDiagramNodeStatusBadge,
  useDiagramCanvasControls,
} from './ShowDiagramBlock';
import './show-blocks-data.css';

export interface ShowBlueprintBlockProps {
  block: ShowBlueprintBlockType;
  viewTitle?: string;
  viewAt?: number;
  onSubmitNodeRequest?: (nodeId: string, nodeLabel: string, text: string) => Promise<void> | void;
  submitting?: boolean;
}

export const ShowBlueprintBlock: React.FC<ShowBlueprintBlockProps> = ({
  block,
  viewTitle,
  viewAt,
  onSubmitNodeRequest,
  submitting = false,
}) => {
  const { locale, t } = useMessages(modsPrimaryMessages);
  const uid = useId().replace(/:/g, '');
  const arrowId = `${uid}-bp-arrow`;
  const composerRef = useRef<HTMLFormElement | null>(null);
  const {
    zoom,
    zoomOut,
    zoomIn,
    resetZoom,
    copiedSvg,
    svgRef,
    handleCopySvg,
    canvasProps,
  } = useDiagramCanvasControls();
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [requestText, setRequestText] = useState('');
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [localSubmitting, setLocalSubmitting] = useState(false);

  const { layout, title, doneCount, totalCount, pct, activeNode } = useMemo(() => {
    const graph = parseMermaidFlowchart(block.code || '');
    const laidOut = layoutDiagramGraph(graph);
    const total = laidOut.nodes.length;
    const done = laidOut.nodes.filter((n) => n.status === 'done').length;
    const active = laidOut.nodes.find((n) => n.status === 'active') ?? null;
    const percent = total > 0 ? Math.round((done / total) * 100) : 0;
    return {
      layout: laidOut,
      title: block.title || graph.title || viewTitle || t('showBlockTypeBlueprint'),
      doneCount: done,
      totalCount: total,
      pct: percent,
      activeNode: active,
    };
  }, [block.code, block.title, t, viewTitle]);

  const selectedNode = useMemo(
    () => layout.nodes.find((n) => n.id === selectedNodeId) ?? null,
    [layout.nodes, selectedNodeId]
  );

  const relUpdated = formatLocalizedRelativeTime(block.updatedAt ?? viewAt ?? Date.now(), locale);
  const svgW = Math.max(240, Math.round(layout.width * zoom));
  const svgH = Math.max(120, Math.round(layout.height * zoom));
  const busy = submitting || localSubmitting;

  const handleSelectNode = (nodeId: string) => {
    setSelectedNodeId((prev) => (prev === nodeId ? null : nodeId));
    setSubmitError(null);
  };

  useEffect(() => {
    if (!selectedNodeId) return;
    const node = composerRef.current;
    if (node && typeof node.scrollIntoView === 'function') {
      node.scrollIntoView({ block: 'nearest' });
    }
  }, [selectedNodeId]);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!selectedNode || !requestText.trim() || busy) return;
    setSubmitError(null);
    setLocalSubmitting(true);
    try {
      await onSubmitNodeRequest?.(selectedNode.id, selectedNode.title, requestText.trim());
      setRequestText('');
      setSelectedNodeId(null);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : t('showBlueprintSubmitError'));
    } finally {
      setLocalSubmitting(false);
    }
  };

  return (
    <section className="show-block show-blueprint" data-testid="show-blueprint-block">
      <header className="show-block__header">
        <div className="show-block__title-row">
          <span className="show-blueprint__brand-icon" aria-hidden="true">
            <MapIcon size={14} />
          </span>
          <div>
            <h3 className="show-block__title">{title}</h3>
            <div className="show-blueprint__meta" data-testid="show-blueprint-meta">
              {t('showBlueprintMeta', { updated: relUpdated, done: doneCount, total: totalCount })}
              {activeNode ? t('showBlueprintNowSuffix', { title: activeNode.title }) : ''}
            </div>
          </div>
        </div>

        <DiagramToolbarControls
          zoom={zoom}
          onReset={resetZoom}
          onZoomOut={zoomOut}
          onZoomIn={zoomIn}
          onCopySvg={() => void handleCopySvg()}
          copiedSvg={copiedSvg}
          copyTestId="show-blueprint-copy-svg"
          groupLabel={t('showBlueprintZoomGroup')}
          outLabel={t('showBlueprintZoomOut')}
          inLabel={t('showBlueprintZoomIn')}
        />
      </header>

      <div className="show-blueprint__status-row">
        <div className="show-blueprint__legend">
          <span className="show-blueprint__legend-item">
            <span className="show-blueprint__dot show-blueprint__dot--done" />
            <span>{t('showBlueprintLegendDone')}</span>
          </span>
          <span className="show-blueprint__legend-item">
            <span className="show-blueprint__dot show-blueprint__dot--active" />
            <span>{t('showBlueprintLegendActive')}</span>
          </span>
          <span className="show-blueprint__legend-item">
            <span className="show-blueprint__dot show-blueprint__dot--todo" />
            <span>{t('showBlueprintLegendTodo')}</span>
          </span>
        </div>

        <div className="show-blueprint__progress-wrap">
          <div className="show-blueprint__progress-track" aria-hidden="true">
            <span
              className="show-blueprint__progress-fill"
              style={{ '--show-progress': `${pct}%` } as React.CSSProperties}
            />
          </div>
          <span className="show-blueprint__progress-pct" data-testid="show-blueprint-pct">
            {`${pct}%`}
          </span>
        </div>
      </div>

      <div {...canvasProps}>
        <svg
          ref={svgRef}
          className={`show-diagram__svg${zoom === 1 ? ' show-diagram__svg--fit' : ''}`}
          width={svgW}
          height={svgH}
          viewBox={`${layout.minX} ${layout.minY} ${Math.max(1, layout.width)} ${Math.max(1, layout.height)}`}
          preserveAspectRatio="xMidYMid meet"
          role="img"
          aria-label={title}
          data-testid="show-blueprint-svg"
        >
          <defs>
            <marker
              id={arrowId}
              viewBox="0 0 10 10"
              refX="8.5"
              refY="5"
              markerWidth="6.5"
              markerHeight="6.5"
              orient="auto-start-reverse"
            >
              <path d="M 1 1.5 L 9 5 L 1 8.5 z" className="show-diagram__arrow-head" />
            </marker>
          </defs>

          {layout.edges.map((edge) => {
            const labelW = edge.label ? Math.max(36, edge.label.length * 6.4 + 14) : 0;
            return (
              <g key={edge.id}>
                <path
                  d={edge.path}
                  className={`show-diagram__edge${edge.style === 'dashed' ? ' show-diagram__edge--dashed' : ''}`}
                  markerEnd={`url(#${arrowId})`}
                />
                {edge.label ? (
                  <g>
                    <rect
                      x={edge.labelX - labelW / 2}
                      y={edge.labelY - 10}
                      width={labelW}
                      height={20}
                      rx="6"
                      className="show-diagram__edge-pill"
                    />
                    <text x={edge.labelX} y={edge.labelY + 3.5} className="show-diagram__edge-label">
                      {edge.label}
                    </text>
                  </g>
                ) : null}
              </g>
            );
          })}

          {layout.nodes.map((node) => {
            const isSelected = node.id === selectedNodeId;
            const nodeCls = [
              'show-diagram__node-btn',
              `show-diagram__node--${node.status || 'default'}`,
              isSelected ? 'show-diagram__node--selected' : '',
            ]
              .filter(Boolean)
              .join(' ');

            return (
              <g
                key={node.id}
                role="button"
                tabIndex={0}
                aria-pressed={isSelected}
                aria-label={t('showBlueprintNodeAria', { title: node.title })}
                className={nodeCls}
                data-testid={`show-blueprint-node-${node.id}`}
                onClick={() => handleSelectNode(node.id)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    handleSelectNode(node.id);
                  }
                }}
              >
                {node.status === 'active' ? (
                  <rect
                    x={node.x - 3}
                    y={node.y - 3}
                    width={node.width + 6}
                    height={node.height + 6}
                    rx={node.shape === 'round' ? Math.round((node.height + 6) / 2) : 10}
                    className="show-diagram__node-halo"
                  />
                ) : null}
                {renderDiagramNodeShape(node)}
                {renderDiagramNodeStatusBadge(node)}
                <text
                  x={node.cx}
                  y={node.subtitle ? node.cy - 4 : node.cy + 4}
                  className="show-diagram__node-title"
                >
                  {node.title}
                </text>
                {node.subtitle ? (
                  <text x={node.cx} y={node.cy + 13} className="show-diagram__node-sub">
                    {node.subtitle}
                  </text>
                ) : null}
              </g>
            );
          })}
        </svg>
      </div>

      {selectedNode ? (
        <form
          ref={composerRef}
          className="show-blueprint__composer"
          onSubmit={(e) => void handleSubmit(e)}
          data-testid="show-blueprint-composer"
        >
          <label className="show-blueprint__composer-label" htmlFor={`${uid}-bp-input`}>
            {t('showBlueprintPromptLabel', { title: selectedNode.title })}
          </label>
          <div className="show-blueprint__composer-row">
            <input
              id={`${uid}-bp-input`}
              type="text"
              className="show-blueprint__composer-input"
              placeholder={t('showBlueprintInputPlaceholder')}
              value={requestText}
              onChange={(e) => setRequestText(e.target.value)}
              disabled={busy}
            />
            <button
              type="submit"
              className="show-blueprint__btn show-blueprint__btn--primary"
              disabled={busy || !requestText.trim()}
            >
              <Send size={13} aria-hidden="true" />
              <span>{t('send')}</span>
            </button>
            <button
              type="button"
              className="show-blueprint__btn"
              onClick={() => {
                setSelectedNodeId(null);
                setRequestText('');
                setSubmitError(null);
              }}
              disabled={busy}
            >
              {t('cancel')}
            </button>
          </div>
          {submitError ? <p className="show-blueprint__error">{submitError}</p> : null}
        </form>
      ) : null}
    </section>
  );
};
