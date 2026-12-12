import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Database, Lock, Network, Pin, RefreshCw, X } from 'lucide-react';
import { getAgentPromptFootprint } from '../../../../lib/ipc/learningGovernance';
import type { LearnedSkillSummary, PromptFootprint } from '../types';
import './governance.css';

type GraphFilter = 'all' | 'active' | 'stale' | 'locked';

type SelectedGraphNode =
  | { kind: 'soul' }
  | { kind: 'memory' }
  | { kind: 'project-index' }
  | { kind: 'skill'; skill: LearnedSkillSummary };

function formatErr(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim()) return err.message;
  if (typeof err === 'string' && err.trim()) return err;
  if (typeof err === 'object' && err !== null && 'message' in err) {
    const msg = (err as { message?: unknown }).message;
    if (typeof msg === 'string' && msg.trim()) return msg;
  }
  return fallback;
}

function truncateLabel(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  return `${value.slice(0, Math.max(1, maxChars - 1))}…`;
}

export const AgentMemoryGraphView: React.FC<{
  agentId: string;
  skills: LearnedSkillSummary[];
  workspaceRoots?: string[];
}> = ({ agentId, skills, workspaceRoots = [] }) => {
  const [footprint, setFootprint] = useState<PromptFootprint | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<GraphFilter>('all');
  const [selectedNode, setSelectedNode] = useState<SelectedGraphNode | null>(null);

  const loadIndexStats = useCallback(async () => {
    if (!agentId.trim()) return;
    setLoading(true);
    setError(null);
    try {
      const fp = await getAgentPromptFootprint(agentId);
      setFootprint(fp);
    } catch (err) {
      const msg = formatErr(err, 'Could not load prompt index metrics.');
      console.error('[AgentMemoryGraphView] Failed to fetch prompt footprint:', err);
      setError(msg);
    } finally {
      setLoading(false);
    }
  }, [agentId]);

  useEffect(() => {
    let cancelled = false;
    if (!agentId.trim()) return undefined;
    setLoading(true);
    setError(null);
    getAgentPromptFootprint(agentId)
      .then((fp) => {
        if (!cancelled) setFootprint(fp);
      })
      .catch((err) => {
        if (cancelled) return;
        const msg = formatErr(err, 'Could not load prompt index metrics.');
        console.error('[AgentMemoryGraphView] Failed to fetch prompt footprint:', err);
        setError(msg);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [agentId]);

  const filteredSkills = useMemo(() => {
    return skills.filter((skill) => {
      if (filter === 'locked') return Boolean(skill.locked);
      if (filter === 'stale') return skill.state === 'stale' || skill.state === 'archived';
      if (filter === 'active') return !skill.state || skill.state === 'active';
      return true;
    });
  }, [skills, filter]);

  const skillPositions = useMemo(() => {
    const map = new Map<string, { x: number; y: number; w: number; h: number }>();
    filteredSkills.forEach((skill, idx) => {
      map.set(skill.id, {
        x: 224,
        y: 20 + idx * 72,
        w: 216,
        h: 58,
      });
    });
    return map;
  }, [filteredSkills]);

  const relatedEdges = useMemo(() => {
    const edges: Array<{ key: string; fromId: string; toId: string; d: string }> = [];
    const seen = new Set<string>();
    for (const skill of filteredSkills) {
      const fromPos = skillPositions.get(skill.id);
      if (!fromPos || !skill.relatedSkills) continue;
      for (const relId of skill.relatedSkills) {
        const toPos = skillPositions.get(relId);
        if (!toPos || relId === skill.id) continue;
        const pairKey = [skill.id, relId].sort().join('::');
        if (seen.has(pairKey)) continue;
        seen.add(pairKey);
        const y1 = fromPos.y + fromPos.h / 2;
        const y2 = toPos.y + toPos.h / 2;
        const xEdge = fromPos.x + fromPos.w;
        const curveOffset = 32 + (Math.abs(y2 - y1) > 100 ? 18 : 0);
        edges.push({
          key: pairKey,
          fromId: skill.id,
          toId: relId,
          d: `M ${xEdge} ${y1} C ${xEdge + curveOffset} ${y1}, ${xEdge + curveOffset} ${y2}, ${xEdge} ${y2}`,
        });
      }
    }
    return edges;
  }, [filteredSkills, skillPositions]);

  const svgHeight = Math.max(230, 28 + filteredSkills.length * 72 + 12);
  const soulPos = { x: 16, y: 28, w: 148, h: 62 };
  const memoryPos = { x: 16, y: 120, w: 148, h: 62 };
  const indexPos = { x: 496, y: 74, w: 168, h: 74 };

  const handleNodeKeyDown = (e: React.KeyboardEvent<SVGGElement>, node: SelectedGraphNode) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      setSelectedNode(node);
    }
  };

  const isSelected = (kind: SelectedGraphNode['kind'], skillId?: string): boolean => {
    if (!selectedNode) return false;
    if (selectedNode.kind !== kind) return false;
    if (kind === 'skill' && selectedNode.kind === 'skill') {
      return selectedNode.skill.id === skillId;
    }
    return true;
  };

  return (
    <section className="gov-card" aria-label="Knowledge and Learning Graph">
      <div className="gov-header">
        <div className="gov-header__title-group">
          <Network size={14} aria-hidden="true" />
          <h3 className="gov-header__title">Knowledge &amp; Learning Graph</h3>
          <span className="gov-badge">{skills.length} skill{skills.length === 1 ? '' : 's'}</span>
          {footprint ? (
            <span className="gov-badge gov-badge--clean">
              <Database size={11} aria-hidden="true" />
              {footprint.indexedProjectRecords} pull-only record{footprint.indexedProjectRecords === 1 ? '' : 's'}
            </span>
          ) : null}
        </div>
        <div className="gov-header__actions">
          {(['all', 'active', 'stale', 'locked'] as const).map((key) => (
            <button
              key={key}
              type="button"
              className={`gov-btn-xs${filter === key ? ' gov-btn--active' : ''}`}
              aria-pressed={filter === key}
              onClick={() => setFilter(key)}
            >
              {key === 'all' ? 'All' : key === 'active' ? 'Active' : key === 'stale' ? 'Stale' : 'Locked'}
            </button>
          ))}
          <button
            type="button"
            className="gov-btn-sm"
            aria-label="Refresh graph index stats"
            disabled={loading}
            onClick={() => void loadIndexStats()}
          >
            <RefreshCw size={12} aria-hidden="true" />
            {loading ? 'Syncing...' : 'Refresh'}
          </button>
        </div>
      </div>

      {error ? (
        <div className="gov-alert gov-alert--error" role="alert">
          <span className="gov-alert__msg">{error}</span>
          <div className="gov-header__actions">
            <button type="button" className="gov-btn-xs" onClick={() => void loadIndexStats()}>
              Retry
            </button>
            <button type="button" className="gov-btn-xs" onClick={() => setError(null)}>
              Dismiss
            </button>
          </div>
        </div>
      ) : null}

      <div className={`gov-graph__layout${selectedNode ? ' gov-graph__layout--with-inspector' : ''}`}>
        <div className="gov-graph__canvas-wrap">
          <svg
            className="gov-graph__svg"
            viewBox={`0 0 680 ${svgHeight}`}
            role="img"
            aria-label="Layered SVG graph linking SOUL.md, MEMORY.md, skills, and Pull-Only Project Index"
          >
            {/* Core -> Pull-Only Project Index baseline edge */}
            <path
              className="gov-graph__edge gov-graph__edge--index"
              d={`M ${memoryPos.x + memoryPos.w} ${memoryPos.y + memoryPos.h / 2} C 320 ${memoryPos.y + 40}, 420 ${indexPos.y + 40}, ${indexPos.x} ${indexPos.y + indexPos.h / 2}`}
            />

            {/* Core -> Skills & Skills -> Pull-Only Project Index */}
            {filteredSkills.map((skill) => {
              const pos = skillPositions.get(skill.id);
              if (!pos) return null;
              const cy = pos.y + pos.h / 2;
              const source = skill.alwaysInline ? soulPos : memoryPos;
              const sx = source.x + source.w;
              const sy = source.y + source.h / 2;
              return (
                <g key={`edges-${skill.id}`}>
                  <path
                    className="gov-graph__edge"
                    d={`M ${sx} ${sy} C ${sx + 32} ${sy}, ${pos.x - 32} ${cy}, ${pos.x} ${cy}`}
                  />
                  <path
                    className="gov-graph__edge gov-graph__edge--index"
                    d={`M ${pos.x + pos.w} ${cy} C ${pos.x + pos.w + 26} ${cy}, ${indexPos.x - 26} ${indexPos.y + indexPos.h / 2}, ${indexPos.x} ${indexPos.y + indexPos.h / 2}`}
                  />
                </g>
              );
            })}

            {/* Related Skills edges */}
            {relatedEdges.map((edge) => (
              <path
                key={edge.key}
                className="gov-graph__edge gov-graph__edge--related"
                d={edge.d}
              />
            ))}

            {/* SOUL.md Node */}
            <g
              className={`gov-graph__node gov-graph__node--core${isSelected('soul') ? ' gov-graph__node--selected' : ''}`}
              role="button"
              tabIndex={0}
              aria-label="Inspect SOUL.md"
              onClick={() => setSelectedNode({ kind: 'soul' })}
              onKeyDown={(e) => handleNodeKeyDown(e, { kind: 'soul' })}
            >
              <rect x={soulPos.x} y={soulPos.y} width={soulPos.w} height={soulPos.h} rx={8} className="gov-graph__node-rect" />
              <text x={soulPos.x + 12} y={soulPos.y + 24} className="gov-graph__node-title">SOUL.md</text>
              <text x={soulPos.x + 12} y={soulPos.y + 42} className="gov-graph__node-sub">Stable identity prefix</text>
            </g>

            {/* MEMORY.md Node */}
            <g
              className={`gov-graph__node gov-graph__node--core${isSelected('memory') ? ' gov-graph__node--selected' : ''}`}
              role="button"
              tabIndex={0}
              aria-label="Inspect MEMORY.md"
              onClick={() => setSelectedNode({ kind: 'memory' })}
              onKeyDown={(e) => handleNodeKeyDown(e, { kind: 'memory' })}
            >
              <rect x={memoryPos.x} y={memoryPos.y} width={memoryPos.w} height={memoryPos.h} rx={8} className="gov-graph__node-rect" />
              <text x={memoryPos.x + 12} y={memoryPos.y + 24} className="gov-graph__node-title">MEMORY.md</text>
              <text x={memoryPos.x + 12} y={memoryPos.y + 42} className="gov-graph__node-sub">
                {footprint ? `${footprint.memoryChars} chars` : 'Curated agent memory'}
              </text>
            </g>

            {/* Pull-Only Project Index Node */}
            <g
              className={`gov-graph__node gov-graph__node--index${isSelected('project-index') ? ' gov-graph__node--selected' : ''}`}
              role="button"
              tabIndex={0}
              aria-label="Inspect Pull-Only Project Index"
              onClick={() => setSelectedNode({ kind: 'project-index' })}
              onKeyDown={(e) => handleNodeKeyDown(e, { kind: 'project-index' })}
            >
              <rect x={indexPos.x} y={indexPos.y} width={indexPos.w} height={indexPos.h} rx={8} className="gov-graph__node-rect" />
              <text x={indexPos.x + 12} y={indexPos.y + 25} className="gov-graph__node-title">Pull-Only Project Index</text>
              <text x={indexPos.x + 12} y={indexPos.y + 43} className="gov-graph__node-sub">
                {footprint ? `${footprint.indexedProjectRecords} records indexed` : 'FTS5 pull-only store'}
              </text>
              <text x={indexPos.x + 12} y={indexPos.y + 58} className="gov-graph__node-sub">
                {workspaceRoots.length} workspace root{workspaceRoots.length === 1 ? '' : 's'}
              </text>
            </g>

            {/* Skill Nodes */}
            {filteredSkills.map((skill) => {
              const pos = skillPositions.get(skill.id);
              if (!pos) return null;
              const origin = skill.origin ?? 'agent';
              const state = skill.state ?? 'active';
              const staleClass = state === 'stale' || state === 'archived' ? ' gov-graph__node--stale' : '';
              const selClass = isSelected('skill', skill.id) ? ' gov-graph__node--selected' : '';
              const statusBits = [
                origin,
                state,
                skill.locked ? 'locked' : null,
                skill.alwaysInline ? 'inline' : null,
              ]
                .filter(Boolean)
                .join(' · ');
              return (
                <g
                  key={skill.id}
                  className={`gov-graph__node${staleClass}${selClass}`}
                  role="button"
                  tabIndex={0}
                  aria-label={`Inspect skill ${skill.name}`}
                  onClick={() => setSelectedNode({ kind: 'skill', skill })}
                  onKeyDown={(e) => handleNodeKeyDown(e, { kind: 'skill', skill })}
                >
                  <rect x={pos.x} y={pos.y} width={pos.w} height={pos.h} rx={8} className="gov-graph__node-rect" />
                  <text x={pos.x + 12} y={pos.y + 23} className="gov-graph__node-title">
                    {truncateLabel(skill.name || skill.id, 24)}
                  </text>
                  <text x={pos.x + 12} y={pos.y + 42} className="gov-graph__node-sub">
                    {truncateLabel(`${statusBits} · ${skill.uses} uses`, 34)}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>

        {selectedNode ? (
          <aside className="gov-graph__inspector" aria-label="Node Inspector">
            <div className="gov-header">
              <strong className="gov-header__title">
                {selectedNode.kind === 'soul'
                  ? 'SOUL.md'
                  : selectedNode.kind === 'memory'
                    ? 'MEMORY.md'
                    : selectedNode.kind === 'project-index'
                      ? 'Pull-Only Project Index'
                      : selectedNode.skill.name}
              </strong>
              <button
                type="button"
                className="gov-btn-xs"
                aria-label="Close inspector"
                onClick={() => setSelectedNode(null)}
              >
                <X size={12} aria-hidden="true" />
              </button>
            </div>

            {selectedNode.kind === 'soul' ? (
              <ul className="gov-graph__meta-list">
                <li>Layer: Stable Prompt Prefix</li>
                <li>Role: Core agent identity &amp; behavioral contract</li>
                <li>Always-inline skills bind directly to this prefix.</li>
              </ul>
            ) : null}

            {selectedNode.kind === 'memory' ? (
              <ul className="gov-graph__meta-list">
                <li>Layer: Stable Prompt Prefix (&lt;memory-context&gt;)</li>
                <li>Memory chars: {footprint ? footprint.memoryChars.toLocaleString() : 'n/a'}</li>
                <li>User chars: {footprint ? footprint.userChars.toLocaleString() : 'n/a'}</li>
                <li>Guardrails chars: {footprint ? footprint.guardrailsChars.toLocaleString() : 'n/a'}</li>
              </ul>
            ) : null}

            {selectedNode.kind === 'project-index' ? (
              <ul className="gov-graph__meta-list">
                <li>Mode: Pull-only FTS5 retrieval (kite_memory)</li>
                <li>Indexed records: {footprint ? footprint.indexedProjectRecords : 'n/a'}</li>
                <li>Prompt pointer chars: {footprint ? footprint.projectMemoryChars : 'n/a'}</li>
                <li>
                  Workspace roots:{' '}
                  {workspaceRoots.length > 0 ? workspaceRoots.join(', ') : 'None bound'}
                </li>
              </ul>
            ) : null}

            {selectedNode.kind === 'skill' ? (
              <>
                <div className="gov-pending__meta">
                  <span className="gov-badge gov-badge--accent">
                    origin: {selectedNode.skill.origin ?? 'agent'}
                  </span>
                  <span
                    className={`gov-badge ${
                      selectedNode.skill.state === 'stale' || selectedNode.skill.state === 'archived'
                        ? 'gov-badge--warn'
                        : 'gov-badge--clean'
                    }`}
                  >
                    {selectedNode.skill.state ?? 'active'}
                  </span>
                  {selectedNode.skill.locked ? (
                    <span className="gov-badge gov-badge--danger">
                      <Lock size={10} aria-hidden="true" /> Locked
                    </span>
                  ) : null}
                  {selectedNode.skill.pinned ? (
                    <span className="gov-badge">
                      <Pin size={10} aria-hidden="true" /> Pinned
                    </span>
                  ) : null}
                </div>
                <p className="gov-muted">
                  {selectedNode.skill.description || 'No description provided.'}
                </p>
                <ul className="gov-graph__meta-list">
                  <li>ID: <span className="gov-mono">{selectedNode.skill.id}</span></li>
                  <li>
                    Uses: {selectedNode.skill.uses} · Views: {selectedNode.skill.views ?? 0} · Patches:{' '}
                    {selectedNode.skill.patches ?? 0} · Friction: {selectedNode.skill.frictionCount ?? 0}
                  </li>
                  <li>Context mode: {selectedNode.skill.contextMode ?? 'inline'}</li>
                  <li>Always inline: {selectedNode.skill.alwaysInline ? 'Yes' : 'No (progressive index)'}</li>
                </ul>
                {selectedNode.skill.relatedSkills && selectedNode.skill.relatedSkills.length > 0 ? (
                  <div>
                    <span className="gov-footprint__kpi-label">Related skills</span>
                    <div className="gov-pending__meta">
                      {selectedNode.skill.relatedSkills.map((relId) => {
                        const match = skills.find((s) => s.id === relId);
                        return (
                          <button
                            key={relId}
                            type="button"
                            className="gov-btn-xs"
                            disabled={!match}
                            onClick={() => {
                              if (match) setSelectedNode({ kind: 'skill', skill: match });
                            }}
                          >
                            {match ? match.name : relId}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ) : null}
              </>
            ) : null}
          </aside>
        ) : null}
      </div>

      {filteredSkills.length === 0 ? (
        <p className="gov-muted">
          {skills.length === 0
            ? 'No learned skills yet. Core memory and Pull-Only Project Index links remain active.'
            : 'No skills match the active graph filter.'}
        </p>
      ) : null}
    </section>
  );
};
