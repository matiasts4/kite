import React from 'react';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import type {
  CampaignExecutionMode,
  FocusCharter,
  FocusReference,
} from '../../../lib/ipc/agentCampaigns';
import { SelectMenu, type SelectMenuRow } from '../../ui/SelectMenu';
import { useMessages } from '../../../lib/i18n';
import { subagentsCampaignsMessages } from '../../../lib/i18n/messages/subagentsCampaigns';

export interface FocusCharterCardProps {
  focus: FocusCharter;
  index: number;
  totalCount: number;
  onChange: (patch: Partial<FocusCharter>) => void;
  onMove: (dir: -1 | 1) => void;
  onRemove?: () => void;
}

const SCOPE_PRESET_KEYS: Array<{
  labelKey: 'presetUiViews' | 'presetBackendRust' | 'presetRemoteGateway' | 'presetTestsE2e';
  path: string;
}> = [
  { labelKey: 'presetUiViews', path: 'src/components/views/' },
  { labelKey: 'presetBackendRust', path: 'src-tauri/src/' },
  { labelKey: 'presetRemoteGateway', path: 'src-tauri/src/remote/' },
  { labelKey: 'presetTestsE2e', path: 'scripts/e2e/' },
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
  const { t } = useMessages(subagentsCampaignsMessages);
  const modeValue = focus.executionMode || 'inherit';
  const modeRows: SelectMenuRow[] = [
    {
      id: 'inherit',
      title: t('inheritCampaignMode'),
      detail: t('inheritCampaignDetail'),
      selected: modeValue === 'inherit',
    },
    {
      id: 'autonomous',
      title: t('execModeAutonomousOption'),
      detail: t('focusAutonomousDetail'),
      selected: modeValue === 'autonomous',
    },
    {
      id: 'propose_first',
      title: t('execModeProposeFirstOption'),
      detail: t('focusProposeFirstDetail'),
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
        <strong>{t('focusCardHeading', { index: index + 1 })}</strong>
        <div className="campaigns-hero-card__actions">
          <button
            type="button"
            className="secondary-button campaigns-action-btn"
            onClick={() => onMove(-1)}
            disabled={index === 0}
            aria-label={t('moveFocusUpAria', { index: index + 1 })}
          >
            <ArrowUp size={12} />
          </button>
          <button
            type="button"
            className="secondary-button campaigns-action-btn"
            onClick={() => onMove(1)}
            disabled={index === totalCount - 1}
            aria-label={t('moveFocusDownAria', { index: index + 1 })}
          >
            <ArrowDown size={12} />
          </button>
          {onRemove && (
            <button
              type="button"
              className="secondary-button campaigns-action-btn"
              onClick={onRemove}
              aria-label={t('removeFocusAria', { index: index + 1 })}
            >
              <Trash2 size={12} />
            </button>
          )}
        </div>
      </div>

      <div className="campaigns-form-grid">
        <label className="campaigns-field">
          <span>{t('focusTitleLabel')}</span>
          <input
            type="text"
            className="campaigns-input"
            value={focus.title}
            onChange={(e) => onChange({ title: e.target.value })}
            placeholder={t('focusTitlePlaceholder')}
          />
        </label>

        <label className="campaigns-field">
          <span>{t('focusTargetRangeLabel')}</span>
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
        <span>{t('focusModeOverrideLabel')}</span>
        <SelectMenu
          label={t('focusModeAria')}
          value={modeValue}
          rows={modeRows}
          triggerLabel={
            modeRows.find((r) => r.id === modeValue)?.title ?? t('inheritCampaignMode')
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
        <span>{t('focusGoalLabel')}</span>
        <textarea
          className="campaigns-textarea"
          value={focus.goal}
          onChange={(e) => onChange({ goal: e.target.value })}
          placeholder={t('focusGoalPlaceholder')}
        />
      </label>

      <div className="campaigns-form-grid">
        <label className="campaigns-field">
          <span>{t('focusScopePathsLabel')}</span>
          <input
            type="text"
            className="campaigns-input"
            value={focus.scopePaths.join(', ')}
            onChange={(e) => onChange({ scopePaths: splitCsv(e.target.value) })}
          />
          <div className="campaigns-preset-chips">
            {SCOPE_PRESET_KEYS.map((preset) => {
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
                  {t(preset.labelKey)}
                </button>
              );
            })}
          </div>
        </label>
        <label className="campaigns-field">
          <span>{t('focusOddFiltersLabel')}</span>
          <input
            type="text"
            className="campaigns-input"
            value={focus.oddFilters.join(', ')}
            onChange={(e) => onChange({ oddFilters: splitCsv(e.target.value) })}
          />
        </label>
      </div>

      <label className="campaigns-field">
        <span>{t('focusForbiddenZonesLabel')}</span>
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
          <span>{t('internalRefsHeading')}</span>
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
            <span>{t('addReferenceBtn')}</span>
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
                  placeholder={t('refLabelPlaceholder')}
                  aria-label={t('refLabelAria', { index: refIdx + 1 })}
                />
                <input
                  type="text"
                  className="campaigns-input"
                  value={refItem.urlOrPath}
                  onChange={(e) => updateRef(refIdx, { urlOrPath: e.target.value })}
                  placeholder={t('refUrlPlaceholder')}
                  aria-label={t('refUrlAria', { index: refIdx + 1 })}
                />
                <input
                  type="text"
                  className="campaigns-input"
                  value={refItem.notes}
                  onChange={(e) => updateRef(refIdx, { notes: e.target.value })}
                  placeholder={t('refNotesPlaceholder')}
                  aria-label={t('refNotesAria', { index: refIdx + 1 })}
                />
                <button
                  type="button"
                  className="secondary-button campaigns-action-btn"
                  onClick={() =>
                    onChange({
                      references: references.filter((_, i) => i !== refIdx),
                    })
                  }
                  aria-label={t('removeRefAria', { index: refIdx + 1 })}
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
