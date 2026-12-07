import React from 'react';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import type {
  CampaignExecutionMode,
  FocusCharter,
  FocusReference,
} from '../../../lib/ipc/agentCampaigns';
import { SelectMenu, type SelectMenuRow } from '../../ui/SelectMenu';

export interface FocusCharterCardProps {
  focus: FocusCharter;
  index: number;
  totalCount: number;
  onChange: (patch: Partial<FocusCharter>) => void;
  onMove: (dir: -1 | 1) => void;
  onRemove?: () => void;
}

const SCOPE_PRESETS: Array<{ label: string; path: string }> = [
  { label: 'UI Views', path: 'src/components/views/' },
  { label: 'Backend Rust', path: 'src-tauri/src/' },
  { label: 'Remote Gateway', path: 'src-tauri/src/remote/' },
  { label: 'Tests & E2E', path: 'scripts/e2e/' },
];

function splitCsv(raw: string): string[] {
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export const FocusCharterCard: React.FC<FocusCharterCardProps> = ({
  focus,
  index,
  totalCount,
  onChange,
  onMove,
  onRemove,
}) => {
  const modeValue = focus.executionMode || 'inherit';
  const modeRows: SelectMenuRow[] = [
    {
      id: 'inherit',
      title: 'Inherit campaign mode',
      detail: 'Follow top-level campaign setting',
      selected: modeValue === 'inherit',
    },
    {
      id: 'autonomous',
      title: 'Autonomous (auto build)',
      detail: 'Build & verify immediately after blind debate',
      selected: modeValue === 'autonomous',
    },
    {
      id: 'propose_first',
      title: 'Propose First (approval gate)',
      detail: 'Pause for approval before worktree/build spend',
      selected: modeValue === 'propose_first',
    },
  ];

  const references = focus.references ?? [];

  const updateRef = (refIdx: number, patch: Partial<FocusReference>) => {
    const next = references.map((r, i) => (i === refIdx ? { ...r, ...patch } : r));
    onChange({ references: next });
  };

  return (
    <div className="campaigns-focus-card">
      <div className="campaigns-rail__head">
        <strong>Focus #{index + 1}</strong>
        <div className="campaigns-hero-card__actions">
          <button
            type="button"
            className="secondary-button campaigns-action-btn"
            onClick={() => onMove(-1)}
            disabled={index === 0}
            aria-label={`Move focus ${index + 1} up`}
          >
            <ArrowUp size={12} />
          </button>
          <button
            type="button"
            className="secondary-button campaigns-action-btn"
            onClick={() => onMove(1)}
            disabled={index === totalCount - 1}
            aria-label={`Move focus ${index + 1} down`}
          >
            <ArrowDown size={12} />
          </button>
          {onRemove && (
            <button
              type="button"
              className="secondary-button campaigns-action-btn"
              onClick={onRemove}
              aria-label={`Remove focus ${index + 1}`}
            >
              <Trash2 size={12} />
            </button>
          )}
        </div>
      </div>

      <div className="campaigns-form-grid">
        <label className="campaigns-field">
          <span>Focus title</span>
          <input
            type="text"
            className="campaigns-input"
            value={focus.title}
            onChange={(e) => onChange({ title: e.target.value })}
            placeholder="e.g. Thread Composer & Streaming Polish"
          />
        </label>

        <label className="campaigns-field">
          <span>Target slice range (max)</span>
          <input
            type="number"
            min={1}
            max={12}
            className="campaigns-input"
            value={focus.targetSlicesMax}
            onChange={(e) =>
              onChange({
                targetSlicesMax: Math.max(1, Number(e.target.value) || 3),
              })
            }
          />
        </label>
      </div>

      <div className="campaigns-field">
        <span>Focus mode override</span>
        <SelectMenu
          label="Focus execution mode"
          value={modeValue}
          rows={modeRows}
          triggerLabel={
            modeRows.find((r) => r.id === modeValue)?.title ?? 'Inherit campaign mode'
          }
          onSelect={(id) =>
            onChange({
              executionMode:
                id === 'inherit' ? null : (id as CampaignExecutionMode),
            })
          }
        />
      </div>

      <label className="campaigns-field">
        <span>Solid criteria & goal</span>
        <textarea
          className="campaigns-textarea"
          value={focus.goal}
          onChange={(e) => onChange({ goal: e.target.value })}
          placeholder="Describe what makes this area solid (ODD gaps, UX polish, test coverage)."
        />
      </label>

      <div className="campaigns-form-grid">
        <label className="campaigns-field">
          <span>Scope paths (comma separated)</span>
          <input
            type="text"
            className="campaigns-input"
            value={focus.scopePaths.join(', ')}
            onChange={(e) => onChange({ scopePaths: splitCsv(e.target.value) })}
          />
          <div className="campaigns-preset-chips">
            {SCOPE_PRESETS.map((preset) => {
              const active = focus.scopePaths.includes(preset.path);
              return (
                <button
                  key={preset.path}
                  type="button"
                  className={`campaigns-chip${active ? ' campaigns-chip--active' : ''}`}
                  onClick={() => {
                    const next = active
                      ? focus.scopePaths.filter((p) => p !== preset.path)
                      : [...focus.scopePaths, preset.path];
                    onChange({ scopePaths: next });
                  }}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>
        </label>
        <label className="campaigns-field">
          <span>ODD filters (comma separated)</span>
          <input
            type="text"
            className="campaigns-input"
            value={focus.oddFilters.join(', ')}
            onChange={(e) => onChange({ oddFilters: splitCsv(e.target.value) })}
          />
        </label>
      </div>

      <label className="campaigns-field">
        <span>Forbidden zones (comma separated · TitleBar.tsx always protected)</span>
        <input
          type="text"
          className="campaigns-input"
          value={focus.forbiddenZones.join(', ')}
          onChange={(e) => onChange({ forbiddenZones: splitCsv(e.target.value) })}
          placeholder="src/components/TitleBar.tsx, src-tauri/migrations/"
        />
      </label>

      <div className="campaigns-refs-box">
        <div className="campaigns-rail__head">
          <span>Internal Design References (clean-room only)</span>
          <button
            type="button"
            className="secondary-button campaigns-action-btn"
            onClick={() =>
              onChange({
                references: [...references, { label: '', urlOrPath: '', notes: '' }],
              })
            }
          >
            <Plus size={12} />
            <span>Add Reference</span>
          </button>
        </div>

        {references.length > 0 && (
          <div className="campaigns-focus-list">
            {references.map((refItem, refIdx) => (
              <div key={refIdx} className="campaigns-ref-row">
                <input
                  type="text"
                  className="campaigns-input"
                  value={refItem.label}
                  onChange={(e) => updateRef(refIdx, { label: e.target.value })}
                  placeholder="Reference label (e.g. OSS terminal layout)"
                  aria-label={`Reference ${refIdx + 1} label`}
                />
                <input
                  type="text"
                  className="campaigns-input"
                  value={refItem.urlOrPath}
                  onChange={(e) => updateRef(refIdx, { urlOrPath: e.target.value })}
                  placeholder="URL or local path"
                  aria-label={`Reference ${refIdx + 1} URL or path`}
                />
                <input
                  type="text"
                  className="campaigns-input"
                  value={refItem.notes}
                  onChange={(e) => updateRef(refIdx, { notes: e.target.value })}
                  placeholder="What to inspect (stays internal)"
                  aria-label={`Reference ${refIdx + 1} notes`}
                />
                <button
                  type="button"
                  className="secondary-button campaigns-action-btn"
                  onClick={() =>
                    onChange({
                      references: references.filter((_, i) => i !== refIdx),
                    })
                  }
                  aria-label={`Remove reference ${refIdx + 1}`}
                >
                  <Trash2 size={12} />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
