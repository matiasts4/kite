import React, { useEffect, useMemo, useState } from 'react';
import { Check, Circle, FileText, MessageSquarePlus, X } from 'lucide-react';
import { useModHostSlice } from '../../lib/mods/useModHostSlice';
import {
  SELECT_LAYOUT_SPEC_EVENT,
  type SelectLayoutSpecDetail,
} from './layoutComposerTypes';
import { readWorkspaceRelativeFile } from './readWorkspaceRelativeFile';
import './plan-dag-surface.css';

export interface SpecPreviewCompanionProps {
  workspaceId: string | null;
  onCollapse?: () => void;
}

export const SpecPreviewCompanion: React.FC<SpecPreviewCompanionProps> = ({
  workspaceId,
  onCollapse,
}) => {
  const oddSpecs = useModHostSlice('oddSpecs');
  const [selected, setSelected] = useState<SelectLayoutSpecDetail | null>(null);
  const [content, setContent] = useState<string>('');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onSelectSpec = (event: Event) => {
      const detail = (event as CustomEvent<SelectLayoutSpecDetail | undefined>).detail;
      if (!detail) return;
      setSelected(detail);
    };
    window.addEventListener(SELECT_LAYOUT_SPEC_EVENT, onSelectSpec);
    return () => window.removeEventListener(SELECT_LAYOUT_SPEC_EVENT, onSelectSpec);
  }, []);

  // Fallback to first ODD spec slice item when nothing selected yet
  const effectiveSpec = useMemo<SelectLayoutSpecDetail | null>(() => {
    if (selected) return selected;
    const first = oddSpecs[0] as
      | (typeof oddSpecs[number] & { path?: string; completedCount?: number; totalCount?: number })
      | undefined;
    if (!first) return null;
    const specPath = first.relativePath || first.path || null;
    return {
      id: first.slug || specPath || first.title,
      title: first.title,
      path: specPath,
      source: 'spec',
      completedChecks: first.completedTasks ?? first.completedCount ?? 0,
      totalChecks: first.totalTasks ?? first.totalCount ?? 0,
    };
  }, [selected, oddSpecs]);

  useEffect(() => {
    const specPath = effectiveSpec?.path?.trim();
    if (!workspaceId || !specPath) {
      setContent('');
      return;
    }
    let cancelled = false;
    setLoading(true);
    void readWorkspaceRelativeFile(workspaceId, specPath)
      .then((res) => {
        if (!cancelled) setContent(res?.text ?? '');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [workspaceId, effectiveSpec?.path]);

  const lines = useMemo(() => (content ? content.split(/\r?\n/).slice(0, 180) : []), [content]);

  const handleContinueInThread = () => {
    if (!effectiveSpec || typeof window === 'undefined') return;
    const target = effectiveSpec.path || effectiveSpec.title;
    window.dispatchEvent(
      new CustomEvent('kite:insert-composer-text', {
        detail: { text: `Continue working on \`${target}\` and complete the next pending task.` },
      })
    );
  };

  return (
    <aside
      aria-label="Specification preview"
      className="lsc-spec lsc-spec--editorial"
      data-testid="layout-companion-spec-preview"
    >
      <header className="lsc-spec__head">
        <div className="lsc-spec__titles">
          <FileText size={14} strokeWidth={1.5} aria-hidden="true" />
          <span className="lsc-spec__title" title={effectiveSpec?.title || 'Spec preview'}>
            {effectiveSpec?.title || 'Spec preview'}
          </span>
        </div>
        <div className="lsc-spec__actions">
          {effectiveSpec && (
            <button
              className="lsc-action-btn lsc-action-btn--primary"
              onClick={handleContinueInThread}
              type="button"
            >
              <MessageSquarePlus size={14} strokeWidth={1.5} aria-hidden="true" />
              <span>Continue</span>
            </button>
          )}
          {onCollapse && (
            <button
              aria-label="Hide spec preview"
              className="lsc-icon-btn"
              onClick={onCollapse}
              type="button"
            >
              <X size={14} strokeWidth={1.5} aria-hidden="true" />
            </button>
          )}
        </div>
      </header>

      {effectiveSpec?.path && (
        <div className="lsc-spec__meta">
          <span className="lsc-spec__path">{effectiveSpec.path}</span>
          {typeof effectiveSpec.totalChecks === 'number' && effectiveSpec.totalChecks > 0 && (
            <span className="pds-spec__ratio">
              {effectiveSpec.completedChecks ?? 0}/{effectiveSpec.totalChecks} done
            </span>
          )}
        </div>
      )}

      <div className="lsc-spec__body">
        {loading ? (
          <div className="lsc-editor__empty">Loading spec...</div>
        ) : !effectiveSpec ? (
          <div className="lsc-editor__empty">
            Select a spec or task from the list to inspect it beside your live thread.
          </div>
        ) : lines.length === 0 ? (
          <div className="lsc-spec__task-card" data-testid="layout-spec-task-summary">
            <div className="lsc-spec__task-kicker">
              {effectiveSpec.source === 'ticket' ? 'Workspace Task' : 'Specification'}
            </div>
            <h3 className="lsc-spec__task-title">{effectiveSpec.title}</h3>
            {typeof effectiveSpec.totalChecks === 'number' && effectiveSpec.totalChecks > 0 ? (
              <div className="lsc-spec__task-progress">
                <div className="lsc-spec__task-progress-row">
                  <span>Checklist progress</span>
                  <span className="lsc-spec__task-ratio">
                    {effectiveSpec.completedChecks ?? 0}/{effectiveSpec.totalChecks}
                  </span>
                </div>
                <div className="lsc-plans__progress" aria-hidden="true">
                  <span
                    className="lsc-plans__progress-fill"
                    style={{
                      width: `${Math.round(((effectiveSpec.completedChecks ?? 0) / effectiveSpec.totalChecks) * 100)}%`,
                    }}
                  />
                </div>
              </div>
            ) : (
              <p className="lsc-spec__p">
                Tracked task without a separate markdown spec file. Continue execution directly in the adjacent live thread.
              </p>
            )}
            <button
              className="lsc-action-btn lsc-action-btn--primary"
              onClick={handleContinueInThread}
              type="button"
            >
              <MessageSquarePlus size={14} strokeWidth={1.5} aria-hidden="true" />
              <span>Send to live thread</span>
            </button>
          </div>
        ) : (
          <div className="lsc-spec__md">
            {lines.map((line, idx) => {
              if (line.startsWith('# ')) {
                return (
                  <h2 key={idx} className="lsc-spec__h1">
                    {line.slice(2)}
                  </h2>
                );
              }
              if (line.startsWith('## ')) {
                return (
                  <h3 key={idx} className="lsc-spec__h2">
                    {line.slice(3)}
                  </h3>
                );
              }
              if (/^\s*-\s*\[[xX]\]\s*/.test(line)) {
                return (
                  <div key={idx} className="lsc-spec__check lsc-spec__check--done">
                    <span className="lsc-spec__check-icon" aria-hidden="true">
                      <Check size={14} strokeWidth={1.5} />
                    </span>
                    <span className="lsc-spec__check-text">
                      {line.replace(/^\s*-\s*\[[xX]\]\s*/, '')}
                    </span>
                    <span className="pds-status-tag pds-status-tag--pass">pass</span>
                  </div>
                );
              }
              if (/^\s*-\s*\[\s\]\s*/.test(line)) {
                return (
                  <div key={idx} className="lsc-spec__check">
                    <span className="lsc-spec__check-icon" aria-hidden="true">
                      <Circle size={14} strokeWidth={1.5} />
                    </span>
                    <span className="lsc-spec__check-text">
                      {line.replace(/^\s*-\s*\[\s\]\s*/, '')}
                    </span>
                    <span className="pds-status-tag">next</span>
                  </div>
                );
              }
              if (!line.trim()) {
                return <div key={idx} className="lsc-spec__spacer" />;
              }
              return (
                <p key={idx} className="lsc-spec__p">
                  {line}
                </p>
              );
            })}
          </div>
        )}
      </div>
    </aside>
  );
};
