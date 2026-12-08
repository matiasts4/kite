import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { useMessages } from '../../../lib/i18n';
import { modsPrimaryMessages } from '../../../lib/i18n/messages/modsPrimary';
import {
  buildFlowGraph,
  detectMermaidKind,
  layoutDiagramGraph,
  layoutSequenceDiagram,
  parseMermaidFlowchart,
  parseMermaidSequence,
  type LaidOutEdge,
  type LaidOutGraph,
  type LaidOutNode,
  type LaidOutSequenceDiagram,
} from '../../../lib/show/diagramLayout';
import type { ShowFlowBlock, ShowMermaidBlock, ShowSequenceBlock } from '../../../lib/show/types';
import './show-blocks-data.css';

export interface ShowDiagramBlockProps {
  block: ShowFlowBlock | ShowSequenceBlock | ShowMermaidBlock;
}

export const DIAGRAM_MIN_ZOOM = 0.5;
export const DIAGRAM_MAX_ZOOM = 2.0;

export function clampDiagramZoom(z: number): number {
  return Math.max(DIAGRAM_MIN_ZOOM, Math.min(DIAGRAM_MAX_ZOOM, Math.round(z * 100) / 100));
}

export function renderDiagramNodeShape(node: LaidOutNode): React.ReactNode {
  if (node.shape === 'decision') {
    const pts = `${node.cx},${node.y} ${node.x + node.width},${node.cy} ${node.cx},${node.y + node.height} ${node.x},${node.cy}`;
    return <polygon points={pts} className="show-diagram__node-shape" />;
  }
  const rx = node.shape === 'round' ? Math.round(node.height / 2) : 8;
  return (
    <rect
      x={node.x}
      y={node.y}
      width={node.width}
      height={node.height}
      rx={rx}
      className="show-diagram__node-shape"
    />
  );
}

export function renderDiagramNodeStatusBadge(node: LaidOutNode): React.ReactNode {
  if (node.shape === 'decision') return null;
  const bx = node.x + node.width - 10;
  const by = node.y + 10;
  if (node.status === 'done') {
    return (
      <g className="show-diagram__status-badge show-diagram__status-badge--done" aria-hidden="true">
        <circle cx={bx} cy={by} r="6.5" className="show-diagram__status-circle" />
        <path
          d={`M ${bx - 2.8} ${by + 0.2} L ${bx - 0.8} ${by + 2.2} L ${bx + 3} ${by - 2}`}
          className="show-diagram__status-check"
        />
      </g>
    );
  }
  if (node.status === 'active') {
    return (
      <g className="show-diagram__status-badge show-diagram__status-badge--active" aria-hidden="true">
        <circle cx={bx} cy={by} r="4" className="show-diagram__status-dot" />
      </g>
    );
  }
  return null;
}

export function useDiagramCanvasControls() {
  const [zoom, setZoom] = useState(1);
  const [panning, setPanning] = useState(false);
  const [copiedSvg, setCopiedSvg] = useState(false);

  const canvasRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const suppressClickRef = useRef(false);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return undefined;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const step = event.deltaY < 0 ? 0.1 : -0.1;
      setZoom((prev) => clampDiagramZoom(prev + step));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const handlePointerDown = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const el = canvasRef.current;
    if (!el) return;

    const startX = event.clientX;
    const startY = event.clientY;
    const startLeft = el.scrollLeft;
    const startTop = el.scrollTop;
    let dragged = false;

    const onMove = (moveEvent: PointerEvent) => {
      const dx = moveEvent.clientX - startX;
      const dy = moveEvent.clientY - startY;
      if (!dragged && Math.hypot(dx, dy) > 4) {
        dragged = true;
        setPanning(true);
      }
      if (dragged) {
        el.scrollLeft = startLeft - dx;
        el.scrollTop = startTop - dy;
      }
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', cleanup);
      window.removeEventListener('pointercancel', cleanup);
      setPanning(false);
      if (dragged) {
        suppressClickRef.current = true;
        window.setTimeout(() => {
          suppressClickRef.current = false;
        }, 0);
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', cleanup);
    window.addEventListener('pointercancel', cleanup);
  }, []);

  const handleClickCapture = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      event.stopPropagation();
      event.preventDefault();
    }
  }, []);

  const handleCopySvg = useCallback(async () => {
    const svgEl = svgRef.current;
    if (!svgEl) return;
    let serialized = '';
    try {
      serialized =
        typeof XMLSerializer !== 'undefined'
          ? new XMLSerializer().serializeToString(svgEl)
          : svgEl.outerHTML;
    } catch (err) {
      console.warn('[ShowDiagram] Failed serializing SVG:', err);
      serialized = svgEl.outerHTML;
    }
    try {
      await navigator.clipboard?.writeText(serialized);
      setCopiedSvg(true);
    } catch (err) {
      console.warn('[ShowDiagram] Failed copying SVG to clipboard:', err);
      setCopiedSvg(true);
    }
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => setCopiedSvg(false), 1800);
  }, []);

  return {
    zoom,
    setZoom,
    zoomOut: () => setZoom((z) => clampDiagramZoom(z - 0.15)),
    zoomIn: () => setZoom((z) => clampDiagramZoom(z + 0.15)),
    resetZoom: () => setZoom(1),
    panning,
    copiedSvg,
    canvasRef,
    svgRef,
    handleCopySvg,
    canvasProps: {
      ref: canvasRef,
      className: `show-diagram__canvas${panning ? ' show-diagram__canvas--panning' : ''}`,
      onPointerDown: handlePointerDown,
      onClickCapture: handleClickCapture,
    },
  };
}

export const DiagramToolbarControls: React.FC<{
  zoom: number;
  onReset: () => void;
  onZoomOut: () => void;
  onZoomIn: () => void;
  onCopySvg: () => void;
  copiedSvg: boolean;
  copyTestId: string;
  groupLabel: string;
  outLabel: string;
  inLabel: string;
}> = ({
  zoom,
  onReset,
  onZoomOut,
  onZoomIn,
  onCopySvg,
  copiedSvg,
  copyTestId,
  groupLabel,
  outLabel,
  inLabel,
}) => {
  const { t } = useMessages(modsPrimaryMessages);
  return (
    <div className="show-row show-row--wrap">
      <div className="show-zoom-group" role="group" aria-label={groupLabel}>
        <button type="button" className="show-zoom-btn" onClick={onReset} disabled={zoom === 1}>
          {t('showDiagramFit')}
        </button>
        <button
          type="button"
          className="show-zoom-btn"
          onClick={onZoomOut}
          disabled={zoom <= DIAGRAM_MIN_ZOOM}
          aria-label={outLabel}
        >
          −
        </button>
        <span className="show-zoom-pct">{Math.round(zoom * 100)}%</span>
        <button
          type="button"
          className="show-zoom-btn"
          onClick={onZoomIn}
          disabled={zoom >= DIAGRAM_MAX_ZOOM}
          aria-label={inLabel}
        >
          +
        </button>
      </div>

      <button
        type="button"
        className={`show-table__btn show-diagram__copy-btn${copiedSvg ? ' show-table__btn--ok' : ''}`}
        onClick={onCopySvg}
        data-testid={copyTestId}
        title={t('showDiagramCopySvgTitle')}
      >
        {copiedSvg ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
        <span>{copiedSvg ? t('copied') : t('showDiagramCopySvg')}</span>
      </button>
    </div>
  );
};

const FlowDiagramSvg: React.FC<{
  layout: LaidOutGraph;
  zoom: number;
  uid: string;
  svgRef: React.RefObject<SVGSVGElement>;
}> = ({ layout, zoom, uid, svgRef }) => {
  const { t } = useMessages(modsPrimaryMessages);
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const arrowId = `${uid}-arrow`;
  const svgW = Math.max(240, Math.round(layout.width * zoom));
  const svgH = Math.max(120, Math.round(layout.height * zoom));

  const isEdgeHighlighted = (edge: LaidOutEdge) =>
    hoveredNodeId !== null && (edge.from === hoveredNodeId || edge.to === hoveredNodeId);

  return (
    <svg
      ref={svgRef}
      className="show-diagram__svg"
      width={svgW}
      height={svgH}
      viewBox={`${layout.minX} ${layout.minY} ${Math.max(1, layout.width)} ${Math.max(1, layout.height)}`}
      role="img"
      aria-label={layout.title || t('showDiagramFlowAria')}
      data-testid="show-diagram-flow-svg"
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
        const active = isEdgeHighlighted(edge);
        const dim = hoveredNodeId !== null && !active;
        const edgeClass = [
          'show-diagram__edge',
          edge.style === 'dashed' ? 'show-diagram__edge--dashed' : '',
          active ? 'show-diagram__edge--active' : '',
          dim ? 'show-diagram__edge--dim' : '',
        ]
          .filter(Boolean)
          .join(' ');

        const labelW = edge.label ? Math.max(36, edge.label.length * 6.4 + 14) : 0;

        return (
          <g key={edge.id} data-testid="show-diagram-edge">
            <path d={edge.path} className={edgeClass} markerEnd={`url(#${arrowId})`} />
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
        const statusCls = `show-diagram__node--${node.status || 'default'}`;
        return (
          <g
            key={node.id}
            className={statusCls}
            data-testid={`show-diagram-node-${node.id}`}
            onMouseEnter={() => setHoveredNodeId(node.id)}
            onMouseLeave={() => setHoveredNodeId(null)}
          >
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
  );
};

const SequenceDiagramSvg: React.FC<{
  layout: LaidOutSequenceDiagram;
  zoom: number;
  uid: string;
  svgRef: React.RefObject<SVGSVGElement>;
}> = ({ layout, zoom, uid, svgRef }) => {
  const { t } = useMessages(modsPrimaryMessages);
  const arrowId = `${uid}-seq-arrow`;
  const svgW = Math.max(280, Math.round(layout.width * zoom));
  const svgH = Math.max(140, Math.round(layout.height * zoom));

  return (
    <svg
      ref={svgRef}
      className="show-diagram__svg"
      width={svgW}
      height={svgH}
      viewBox={`0 0 ${Math.max(1, layout.width)} ${Math.max(1, layout.height)}`}
      role="img"
      aria-label={layout.title || t('showDiagramSequenceAria')}
      data-testid="show-diagram-sequence-svg"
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

      {layout.actors.map((actor) => (
        <g key={actor.id} data-testid={`show-seq-actor-${actor.id}`}>
          <line
            x1={actor.centerX}
            y1={layout.lifelineTop}
            x2={actor.centerX}
            y2={layout.lifelineBottom}
            className="show-seq__lifeline"
          />
          <rect
            x={actor.x}
            y={actor.y}
            width={actor.width}
            height={actor.height}
            rx="8"
            className="show-seq__actor-box"
          />
          <text x={actor.centerX} y={actor.y + actor.height / 2 + 4} className="show-diagram__node-title">
            {actor.label}
          </text>
        </g>
      ))}

      {layout.messages.map((msg) => {
        const cls = `show-seq__msg-line${msg.kind === 'reply' ? ' show-seq__msg-line--reply' : ''}`;
        if (msg.isSelf) {
          const loopPath = `M ${msg.fromX} ${msg.y} C ${msg.fromX + 46} ${msg.y}, ${msg.fromX + 46} ${msg.y + 24}, ${msg.fromX} ${msg.y + 24}`;
          return (
            <g key={msg.index} data-testid="show-seq-message">
              <path d={loopPath} className={cls} markerEnd={`url(#${arrowId})`} />
              <text x={msg.fromX + 28} y={msg.y - 6} className="show-diagram__edge-label">
                {msg.label}
              </text>
            </g>
          );
        }

        const midX = (msg.fromX + msg.toX) / 2;
        const labelW = msg.label ? Math.max(40, msg.label.length * 6.2 + 14) : 0;

        return (
          <g key={msg.index} data-testid="show-seq-message">
            <line
              x1={msg.fromX}
              y1={msg.y}
              x2={msg.toX}
              y2={msg.y}
              className={cls}
              markerEnd={`url(#${arrowId})`}
            />
            {msg.label ? (
              <g>
                <rect
                  x={midX - labelW / 2}
                  y={msg.y - 22}
                  width={labelW}
                  height={18}
                  rx="4"
                  className="show-diagram__edge-pill"
                />
                <text x={midX} y={msg.y - 9.5} className="show-diagram__edge-label">
                  {msg.label}
                </text>
              </g>
            ) : null}
          </g>
        );
      })}

      {layout.notes.map((note, idx) => (
        <g key={`${note.actor}-${idx}`} data-testid="show-seq-note">
          <rect
            x={note.x}
            y={note.y}
            width={note.width}
            height={note.height}
            rx="6"
            className="show-seq__note-box"
          />
          <text
            x={note.x + note.width / 2}
            y={note.y + note.height / 2 + 3.5}
            className="show-diagram__edge-label"
          >
            {note.text}
          </text>
        </g>
      ))}
    </svg>
  );
};

export const ShowDiagramBlock: React.FC<ShowDiagramBlockProps> = ({ block }) => {
  const { t } = useMessages(modsPrimaryMessages);
  const uid = useId().replace(/:/g, '');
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

  const resolved = useMemo(() => {
    if (block.type === 'flow') {
      const graph = buildFlowGraph(block);
      return { kind: 'flow' as const, flow: layoutDiagramGraph(graph), title: block.title || graph.title };
    }
    if (block.type === 'sequence') {
      const seq = layoutSequenceDiagram(block);
      return { kind: 'sequence' as const, seq, title: block.title || seq.title };
    }
    const mermaidKind = detectMermaidKind(block.code);
    if (mermaidKind === 'flowchart') {
      const graph = parseMermaidFlowchart(block.code);
      return { kind: 'flow' as const, flow: layoutDiagramGraph(graph), title: block.title || graph.title };
    }
    if (mermaidKind === 'sequence') {
      const parsed = parseMermaidSequence(block.code);
      const seq = layoutSequenceDiagram(parsed);
      return { kind: 'sequence' as const, seq, title: block.title || seq.title };
    }
    return { kind: 'unsupported' as const, title: block.title, code: block.code };
  }, [block]);

  const badgeLabel =
    block.type === 'flow'
      ? t('showBlockTypeFlow')
      : block.type === 'sequence'
        ? t('showBlockTypeSequence')
        : t('showBlockTypeMermaid');

  return (
    <section className="show-block show-diagram" data-testid="show-diagram-block">
      <header className="show-block__header">
        <div className="show-block__title-row">
          {resolved.title ? <h3 className="show-block__title">{resolved.title}</h3> : null}
          <span className="show-block__badge">{badgeLabel}</span>
        </div>

        {resolved.kind !== 'unsupported' ? (
          <DiagramToolbarControls
            zoom={zoom}
            onReset={resetZoom}
            onZoomOut={zoomOut}
            onZoomIn={zoomIn}
            onCopySvg={() => void handleCopySvg()}
            copiedSvg={copiedSvg}
            copyTestId="show-diagram-copy-svg"
            groupLabel={t('showDiagramZoomGroup')}
            outLabel={t('showDiagramZoomOut')}
            inLabel={t('showDiagramZoomIn')}
          />
        ) : null}
      </header>

      {resolved.kind === 'unsupported' ? (
        <div className="show-diagram__fallback" data-testid="show-diagram-fallback">
          <span>{t('showDiagramUnsupported')}</span>
          <pre className="show-diagram__fallback-code">{resolved.code}</pre>
        </div>
      ) : (
        <div {...canvasProps}>
          {resolved.kind === 'flow' ? (
            <FlowDiagramSvg layout={resolved.flow} zoom={zoom} uid={uid} svgRef={svgRef} />
          ) : (
            <SequenceDiagramSvg layout={resolved.seq} zoom={zoom} uid={uid} svgRef={svgRef} />
          )}
        </div>
      )}
    </section>
  );
};
