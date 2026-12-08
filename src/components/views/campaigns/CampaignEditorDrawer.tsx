import React, { useEffect, useMemo, useState } from 'react';
import { Plus, ShieldCheck, X } from 'lucide-react';
import type { AgentProfile, Workspace } from '../../../types';
import { useMessages } from '../../../lib/i18n';
import { subagentsCampaignsMessages } from '../../../lib/i18n/messages/subagentsCampaigns';
import type {
  CampaignExecutionMode,
  EvolutionCampaign,
  FocusCharter,
  SaveCampaignParams,
} from '../../../lib/ipc/agentCampaigns';
import { SelectMenu, type SelectMenuRow } from '../../ui/SelectMenu';
import { FocusCharterCard } from './FocusCharterCard';
import { createEmptyCampaignDraft, createEmptyFocus } from './types';

export interface CampaignEditorDrawerProps {
  isOpen: boolean;
  editingCampaign: EvolutionCampaign | null;
  agents: AgentProfile[];
  workspaces: Workspace[];
  busy: boolean;
  error?: string | null;
  onClose: () => void;
  onSave: (draft: SaveCampaignParams) => Promise<boolean>;
}

export const CampaignEditorDrawer: React.FC<CampaignEditorDrawerProps> = ({
  isOpen,
  editingCampaign,
  agents,
  workspaces,
  busy,
  error,
  onClose,
  onSave,
}) => {
  const { t } = useMessages(subagentsCampaignsMessages);
  const defaultAgentId = useMemo(
    () =>
      agents.find((a) => a.name.toLowerCase().includes('evolution'))?.id ??
      agents[0]?.id ??
      '',
    [agents],
  );
  const defaultWorkspaceId = workspaces[0]?.id ?? null;

  const [name, setName] = useState('');
  const [agentId, setAgentId] = useState(defaultAgentId);
  const [workspaceId, setWorkspaceId] = useState<string>(defaultWorkspaceId ?? '');
  const [executionMode, setExecutionMode] = useState<CampaignExecutionMode>('autonomous');
  const [dryRun, setDryRun] = useState(false);
  const [weeklyWarnPercent, setWeeklyWarnPercent] = useState(15);
  const [weeklyPausePercent, setWeeklyPausePercent] = useState(20);
  const [fallbackMaxSlices, setFallbackMaxSlices] = useState(4);
  const [maxConsecutiveFailures, setMaxConsecutiveFailures] = useState(3);
  const [focuses, setFocuses] = useState<FocusCharter[]>([createEmptyFocus(1)]);
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setLocalError(null);
    if (editingCampaign) {
      setName(editingCampaign.name);
      setAgentId(editingCampaign.agentId);
      setWorkspaceId(editingCampaign.workspaceId ?? '');
      setExecutionMode(editingCampaign.executionMode || 'autonomous');
      setDryRun(Boolean(editingCampaign.dryRun));
      setWeeklyWarnPercent(editingCampaign.quotaPolicy.weeklyWarnPercent);
      setWeeklyPausePercent(editingCampaign.quotaPolicy.weeklyPausePercent);
      setFallbackMaxSlices(editingCampaign.quotaPolicy.fallbackMaxSlicesPerCycle);
      setMaxConsecutiveFailures(editingCampaign.quotaPolicy.maxConsecutiveFailures);
      setFocuses(
        editingCampaign.focuses.length > 0
          ? editingCampaign.focuses
          : [createEmptyFocus(1)],
      );
    } else {
      const draft = createEmptyCampaignDraft(defaultAgentId, defaultWorkspaceId);
      setName(draft.name);
      setAgentId(draft.agentId);
      setWorkspaceId(draft.workspaceId ?? '');
      setExecutionMode(draft.executionMode ?? 'autonomous');
      setDryRun(Boolean(draft.dryRun));
      setWeeklyWarnPercent(draft.quotaPolicy?.weeklyWarnPercent ?? 15);
      setWeeklyPausePercent(draft.quotaPolicy?.weeklyPausePercent ?? 20);
      setFallbackMaxSlices(draft.quotaPolicy?.fallbackMaxSlicesPerCycle ?? 4);
      setMaxConsecutiveFailures(draft.quotaPolicy?.maxConsecutiveFailures ?? 3);
      setFocuses(draft.focuses);
    }
  }, [isOpen, editingCampaign, defaultAgentId, defaultWorkspaceId]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [isOpen, busy, onClose]);

  if (!isOpen) return null;

  const agentRows: SelectMenuRow[] = agents.map((a) => ({
    id: a.id,
    title: a.name,
    detail: a.engine,
    engine: a.engine,
    selected: a.id === agentId,
  }));

  const workspaceRows: SelectMenuRow[] = [
    {
      id: '',
      title: t('noWorkspaceBound'),
      detail: t('readOnlyDefault'),
      selected: !workspaceId,
    },
    ...workspaces.map((w) => ({
      id: w.id,
      title: w.displayName || w.id,
      detail: w.id,
      selected: w.id === workspaceId,
    })),
  ];

  const executionModeRows: SelectMenuRow[] = [
    {
      id: 'autonomous',
      title: t('execModeAutonomousOption'),
      detail: t('execModeAutonomousDetail'),
      selected: executionMode === 'autonomous',
    },
    {
      id: 'propose_first',
      title: t('execModeProposeFirstOption'),
      detail: t('execModeProposeFirstDetail'),
      selected: executionMode === 'propose_first',
    },
  ];

  const updateFocus = (index: number, patch: Partial<FocusCharter>) => {
    setFocuses((prev) =>
      prev.map((item, idx) => (idx === index ? { ...item, ...patch } : item)),
    );
  };

  const moveFocus = (index: number, dir: -1 | 1) => {
    const next = index + dir;
    if (next < 0 || next >= focuses.length) return;
    setFocuses((prev) => {
      const copy = [...prev];
      const [moved] = copy.splice(index, 1);
      copy.splice(next, 0, moved);
      return copy.map((f, i) => ({ ...f, priority: i + 1 }));
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setLocalError(t('errCampaignNameRequired'));
      return;
    }
    if (!agentId.trim()) {
      setLocalError(t('errOwnerAgentRequired'));
      return;
    }
    if (weeklyWarnPercent >= weeklyPausePercent) {
      setLocalError(t('errWarnLowerThanPause'));
      return;
    }
    if (focuses.length === 0 || focuses.some((f) => !f.title.trim())) {
      setLocalError(t('errFocusTitleRequired'));
      return;
    }
    setLocalError(null);
    const utcOffsetMinutes = -new Date().getTimezoneOffset();
    const ok = await onSave({
      ...(editingCampaign ? { id: editingCampaign.id } : {}),
      name: name.trim(),
      agentId: agentId.trim(),
      workspaceId: workspaceId.trim() || null,
      executionMode,
      dryRun,
      quotaPolicy: {
        weeklyWarnPercent: Math.max(1, Math.min(99, Number(weeklyWarnPercent) || 15)),
        weeklyPausePercent: Math.max(2, Math.min(100, Number(weeklyPausePercent) || 20)),
        minWeeklyRemainingFloor: null,
        fallbackMaxSlicesPerCycle: Math.max(1, Number(fallbackMaxSlices) || 4),
        maxConsecutiveFailures: Math.max(1, Number(maxConsecutiveFailures) || 3),
        activeWindowStartHour: null,
        activeWindowEndHour: null,
        utcOffsetMinutes,
      },
      focuses: focuses.map((f, idx) => ({
        ...f,
        priority: idx + 1,
        targetSlicesMax: Math.max(f.targetSlicesMin, f.targetSlicesMax),
      })),
    });
    if (ok) {
      onClose();
    }
  };

  const applyCanaryPreset = () => {
    setExecutionMode('propose_first');
    setDryRun(false);
    setWeeklyWarnPercent(3);
    setWeeklyPausePercent(5);
    setFallbackMaxSlices(1);
    setFocuses((prev) => {
      const base = prev[0] ?? createEmptyFocus(1);
      return [
        {
          ...base,
          priority: 1,
          targetSlicesMin: 1,
          targetSlicesMax: 1,
        },
      ];
    });
    setLocalError(null);
  };

  const visibleError = localError || error;

  return (
    <div
      className="campaigns-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={editingCampaign ? t('editCampaignTitle') : t('newCampaignTitle')}
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <form className="campaigns-modal" onSubmit={(e) => void handleSubmit(e)}>
        <div className="campaigns-modal__header">
          <strong>
            {editingCampaign ? t('editCampaignTitle') : t('newCampaignTitle')}
          </strong>
          <div className="campaigns-hero-card__actions">
            <button
              type="button"
              className="secondary-button campaigns-action-btn"
              onClick={applyCanaryPreset}
              disabled={busy}
            >
              <ShieldCheck size={13} />
              <span>{t('applyCanaryPreset')}</span>
            </button>
            <button
              type="button"
              className="secondary-button campaigns-action-btn"
              onClick={onClose}
              aria-label={t('closeCampaignEditorAria')}
            >
              <X size={14} />
            </button>
          </div>
        </div>

        {visibleError && (
          <div className="campaigns-alert" role="alert">
            <span>{visibleError}</span>
          </div>
        )}

        <div className="campaigns-form-grid">
          <label className="campaigns-field">
            <span>{t('campaignNameLabel')}</span>
            <input
              type="text"
              className="campaigns-input"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t('campaignNamePlaceholder')}
            />
          </label>

          <div className="campaigns-field">
            <span>{t('ownerAgentLabel')}</span>
            <SelectMenu
              label={t('ownerAgentLabel')}
              value={agentId}
              rows={agentRows}
              triggerLabel={
                agentRows.find((r) => r.id === agentId)?.title ?? t('selectAgentPlaceholder')
              }
              triggerEngine={agentRows.find((r) => r.id === agentId)?.engine}
              onSelect={(id) => setAgentId(id)}
            />
          </div>

          <div className="campaigns-field">
            <span>{t('targetWorkspaceLabel')}</span>
            <SelectMenu
              label={t('targetWorkspaceLabel')}
              value={workspaceId}
              rows={workspaceRows}
              triggerLabel={
                workspaceRows.find((r) => r.id === workspaceId)?.title ??
                t('noWorkspaceBound')
              }
              onSelect={(id) => setWorkspaceId(id)}
            />
          </div>

          <div className="campaigns-field">
            <span>{t('executionModeLabel')}</span>
            <SelectMenu
              label={t('executionModeAria')}
              value={executionMode}
              rows={executionModeRows}
              triggerLabel={
                executionModeRows.find((r) => r.id === executionMode)?.title ??
                t('execModeAutonomousOption')
              }
              onSelect={(id) => setExecutionMode(id as CampaignExecutionMode)}
            />
          </div>

          <div className="campaigns-form-grid">
            <label className="campaigns-field">
              <span>{t('weeklyWarnLabel')}</span>
              <input
                type="number"
                min={1}
                max={99}
                className="campaigns-input"
                value={weeklyWarnPercent}
                onChange={(e) => setWeeklyWarnPercent(Number(e.target.value))}
              />
            </label>
            <label className="campaigns-field">
              <span>{t('weeklyHardPauseLabel')}</span>
              <input
                type="number"
                min={2}
                max={100}
                className="campaigns-input"
                value={weeklyPausePercent}
                onChange={(e) => setWeeklyPausePercent(Number(e.target.value))}
              />
            </label>
          </div>

          <label className="campaigns-field">
            <span>{t('fallbackMaxSlicesLabel')}</span>
            <input
              type="number"
              min={1}
              max={20}
              className="campaigns-input"
              value={fallbackMaxSlices}
              onChange={(e) => setFallbackMaxSlices(Number(e.target.value))}
            />
          </label>

          <label className="campaigns-field">
            <span>{t('circuitBreakerLabel')}</span>
            <input
              type="number"
              min={1}
              max={10}
              className="campaigns-input"
              value={maxConsecutiveFailures}
              onChange={(e) => setMaxConsecutiveFailures(Number(e.target.value))}
            />
          </label>
        </div>

        <label className="campaigns-checkbox-row">
          <input
            type="checkbox"
            checked={dryRun}
            onChange={(e) => setDryRun(e.target.checked)}
          />
          <span>{t('dryRunCheckboxLabel')}</span>
        </label>

        <div className="campaigns-focus-list">
          <div className="campaigns-modal__header">
            <strong>{t('focusChartersHeading')}</strong>
            <button
              type="button"
              className="secondary-button campaigns-action-btn"
              onClick={() =>
                setFocuses((prev) => [...prev, createEmptyFocus(prev.length + 1)])
              }
            >
              <Plus size={13} />
              <span>{t('addFocusBtn')}</span>
            </button>
          </div>

          {focuses.map((focus, idx) => (
            <FocusCharterCard
              key={focus.id}
              focus={focus}
              index={idx}
              totalCount={focuses.length}
              onChange={(patch) => updateFocus(idx, patch)}
              onMove={(dir) => moveFocus(idx, dir)}
              onRemove={
                focuses.length > 1
                  ? () => setFocuses((prev) => prev.filter((_, i) => i !== idx))
                  : undefined
              }
            />
          ))}
        </div>

        <div className="campaigns-hero-card__actions">
          <button
            type="button"
            className="secondary-button campaigns-action-btn"
            onClick={onClose}
            disabled={busy}
          >
            {t('cancelLabel')}
          </button>
          <button
            type="submit"
            className="primary-button campaigns-toolbar__create"
            disabled={busy}
          >
            <span>{busy ? t('savingBtn') : t('saveCampaignBtn')}</span>
          </button>
        </div>
      </form>
    </div>
  );
};
