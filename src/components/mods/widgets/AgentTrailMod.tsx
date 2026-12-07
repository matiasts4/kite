import React, { useMemo } from 'react';
import {
  Activity,
  Bot,
  CheckCircle2,
  Clock,
  FileCode2,
  AlertTriangle,
  ArrowUpRight,
} from 'lucide-react';
import { dispatchModIntent } from '../../../lib/mods/modIntentDispatcher';
import type { ModRendererProps } from '../../../lib/mods/modRendererRegistry';
import type { ModAgentItem } from '../../../lib/mods/modTypes';
import { useModHostSlice } from '../../../lib/mods/useModHostSlice';
import { PanelHeader, PanelShell } from '../../ui/PanelPrimitives';
import './high-utility-mods.css';
import './interactive-mods-v3.css';

function formatElapsed(elapsedMs?: number): string {
  if (!elapsedMs || elapsedMs <= 0) return '0s';
  const sec = Math.floor(elapsedMs / 1000);
  if (sec < 60) return `${sec}s`;
  const mins = Math.floor(sec / 60);
  return `${mins}m ${sec % 60}s`;
}

function statusTone(status: ModAgentItem['status']): 'accent' | 'ok' | 'warn' | 'danger' | 'neutral' {
  if (status === 'running') return 'accent';
  if (status === 'completed') return 'ok';
  if (status === 'needs-you') return 'warn';
  if (status === 'error') return 'danger';
  return 'neutral';
}

export const AgentTrailMod: React.FC<ModRendererProps> = ({
  region,
  slot,
  config,
  onAction,
  onOpenFile,
  onOpenInDock,
}) => {
  const agents = useModHostSlice('agents');
  const git = useModHostSlice('git');
  const showCompleted = config?.showCompletedAgents !== false;
  const maxEntries = typeof config?.maxTrailEntries === 'number' ? config.maxTrailEntries : 12;

  const visibleAgents = useMemo(() => {
    const filtered = showCompleted ? agents : agents.filter((a) => a.status !== 'completed');
    return filtered.slice(0, maxEntries);
  }, [agents, showCompleted, maxEntries]);

  const runningCount = useMemo(
    () => agents.filter((a) => a.status === 'running').length,
    [agents]
  );
  const touchedFiles = git.modifiedFiles.slice(0, 6);

  const intentOpts = {
    explicitUserGesture: true,
    sourceModId: 'agent-trail',
    onLegacyAction: onAction,
  } as const;

  const handleFocusAgent = (agent: ModAgentItem) => {
    if (agent.threadId) {
      dispatchModIntent({ type: 'thread.focus', threadId: agent.threadId }, intentOpts);
    } else {
      dispatchModIntent({ type: 'agent.focus', agentId: agent.id }, intentOpts);
    }
  };

  const handleOpenFile = (path: string) => {
    if (onOpenFile) {
      onOpenFile(path);
      return;
    }
    dispatchModIntent({ type: 'file.open', path }, intentOpts);
  };

  if (region === 'status-bar') {
    return (
      <button
        className={`imv3-status-pill hum-tone--${runningCount > 0 ? 'accent' : 'ok'}`}
        data-testid="agent-trail-statusbar"
        onClick={() =>
          onOpenInDock
            ? onOpenInDock()
            : dispatchModIntent({ type: 'mod.openDock', modId: 'agent-trail' }, intentOpts)
        }
        type="button"
      >
        <Activity aria-hidden="true" size={11} />
        <span>
          {runningCount > 0
            ? `${runningCount} en curso · ${touchedFiles.length} archivos`
            : `Trail · ${touchedFiles.length} archivos`}
        </span>
      </button>
    );
  }

  if (region === 'sidebar' || slot === 'sidebar.mod-dock') {
    return (
      <div className="imv3-sidebar-card" data-testid="agent-trail-sidebar">
        <div className="imv3-sidebar-head">
          <span className="imv3-sidebar-title">
            <Activity aria-hidden="true" size={12} />
            <span>Actividad ({agents.length})</span>
          </span>
          {onOpenInDock && (
            <button className="imv3-link-btn" onClick={onOpenInDock} type="button">
              Mapa
            </button>
          )}
        </div>
        <div className="imv3-sidebar-list">
          {visibleAgents.slice(0, 3).map((agent) => (
            <button
              key={agent.id}
              className="imv3-sidebar-row imv3-sidebar-row--btn"
              onClick={() => handleFocusAgent(agent)}
              type="button"
            >
              <span className={`hum-dot hum-tone--${statusTone(agent.status)}`} aria-hidden="true" />
              <span className="imv3-row-label">{agent.name}</span>
              <span className="hum-clock">{formatElapsed(agent.elapsedMs)}</span>
            </button>
          ))}
        </div>
      </div>
    );
  }

  return (
    <PanelShell className="hum-panel" data-testid="agent-trail-dock">
      <PanelHeader
        icon={<Activity size={15} />}
        subtitle={`${runningCount} activos · ${touchedFiles.length} archivos modificados`}
        title="Mapa de Actividad"
      />

      <div className="hum-body">
        <div className="imv3-subbox">
          <span className="imv3-subbox__label">Pasos y subagentes</span>
          <ol className="imv3-timeline" data-testid="agent-trail-steps">
            {visibleAgents.length === 0 ? (
              <li className="imv3-empty-line">
                <Bot aria-hidden="true" size={14} />
                <span>Sin ejecuciones activas en esta sesión.</span>
              </li>
            ) : (
              visibleAgents.map((agent, idx) => {
                const tone = statusTone(agent.status);
                return (
                  <li key={agent.id} className="imv3-commit-row">
                    <div className="imv3-commit-rail" aria-hidden="true">
                      <span className={`imv3-trail-node hum-tone--${tone}`} />
                      {idx < visibleAgents.length - 1 && <span className="imv3-commit-stem" />}
                    </div>
                    <div className="imv3-commit-card">
                      <div className="imv3-commit-top">
                        <span className="imv3-commit-subject">{agent.name}</span>
                        <span className="hum-clock">
                          <Clock aria-hidden="true" size={10} /> {formatElapsed(agent.elapsedMs)}
                        </span>
                      </div>
                      <div className="imv3-commit-meta">
                        <span className={`hum-badge hum-tone--${tone}`}>
                          {agent.status === 'completed' && <CheckCircle2 aria-hidden="true" size={10} />}
                          {agent.status === 'needs-you' && <AlertTriangle aria-hidden="true" size={10} />}
                          <span>{agent.tool || agent.status}</span>
                        </span>
                        {agent.model && <span className="hum-mono">{agent.model}</span>}
                        <button
                          className="imv3-inline-action"
                          onClick={() => handleFocusAgent(agent)}
                          type="button"
                        >
                          <span>Foco</span>
                          <ArrowUpRight aria-hidden="true" size={10} />
                        </button>
                      </div>
                    </div>
                  </li>
                );
              })
            )}
          </ol>
        </div>

        <div className="imv3-subbox">
          <span className="imv3-subbox__label">Archivos tocados ({touchedFiles.length})</span>
          {touchedFiles.length === 0 ? (
            <div className="imv3-empty-line">Sin archivos editados todavía.</div>
          ) : (
            <div className="imv3-file-chips">
              {touchedFiles.map((file) => (
                <button
                  key={file.path}
                  className="imv3-file-chip"
                  onClick={() => handleOpenFile(file.path)}
                  type="button"
                >
                  <FileCode2 aria-hidden="true" size={12} />
                  <span className="hum-mono imv3-row-label">{file.path}</span>
                  {(file.insertions || file.deletions) && (
                    <span className="imv3-diff-delta">
                      +{file.insertions ?? 0}/-{file.deletions ?? 0}
                    </span>
                  )}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </PanelShell>
  );
};
