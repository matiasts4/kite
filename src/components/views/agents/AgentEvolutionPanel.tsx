import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  GitBranch,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Sparkles,
  X,
} from 'lucide-react';
import type { AgentProfile, Workspace } from '../../../types';
import {
  acceptAllReadyCampaignSlices,
  acceptCampaignSlice,
  draftCampaignFromRoadmap,
  listAgentCampaigns,
  listCampaignSlices,
  pauseAgentCampaign,
  rejectCampaignSlice,
  resumeAgentCampaign,
  saveAgentCampaign,
  startAgentCampaign,
  upsertCampaignFocus,
  type CampaignSlice,
  type EvolutionCampaign,
} from '../../../lib/ipc/agentCampaigns';
import { useMessages } from '../../../lib/i18n';
import { agentControlPanelMessages } from '../../../lib/i18n/messages/agentControlPanel';
import { SelectMenu, type SelectMenuRow } from '../../ui/SelectMenu';
import { createDefaultQuotaPolicy } from '../campaigns/types';
import './agent-evolution.css';

export interface AgentEvolutionSummary {
  readyCount: number;
  isRunning: boolean;
  campaignsCount: number;
}

export interface AgentEvolutionPanelProps {
  agent: AgentProfile;
  workspaces?: Workspace[];
  activeWorkspaceId?: string | null;
  onSummaryChange?: (summary: AgentEvolutionSummary) => void;
}

const PASS_OPTIONS = [1, 2, 3] as const;

const PHASE_STEPS = [
  { id: 'scout', labelKey: 'evolutionPhaseScout' },
  { id: 'odd_and_build', labelKey: 'evolutionPhaseBuild' },
  { id: 'verify_and_evidence', labelKey: 'evolutionPhaseCritique' },
  { id: 'refine', labelKey: 'evolutionPhaseRefine' },
  { id: 'settle', labelKey: 'evolutionPhaseReady' },
] as const;

function deriveCampaignName(rawGoal: string): string {
  const firstLine = rawGoal.trim().split(/\r?\n/)[0]?.trim() ?? '';
  if (firstLine.length <= 56) return firstLine;
  return `${firstLine.slice(0, 53).trimEnd()}…`;
}

function resolveStageIndex(stage: string): number {
  if (stage === 'blind_debate') return 0;
  return PHASE_STEPS.findIndex((step) => step.id === stage);
}

function getStatusPillTone(status: string): string {
  if (status === 'running') return 'agent-evolution-pill--running';
  if (status === 'paused') return 'agent-evolution-pill--warn';
  if (status === 'failed') return 'agent-evolution-pill--failed';
  if (status === 'completed') return 'agent-evolution-pill--accent';
  return '';
}

function getVerdictTone(verdict: string): string {
  if (verdict === 'APPROVE') return 'agent-evolution-pill--running';
  if (verdict === 'REFINE') return 'agent-evolution-pill--warn';
  if (verdict === 'REJECT') return 'agent-evolution-pill--failed';
  return '';
}

export const AgentEvolutionPanel: React.FC<AgentEvolutionPanelProps> = ({
  agent,
  workspaces = [],
  activeWorkspaceId = null,
  onSummaryChange,
}) => {
  const { t } = useMessages(agentControlPanelMessages);
  const [campaigns, setCampaigns] = useState<EvolutionCampaign[]>([]);
  const [selectedCampaignId, setSelectedCampaignId] = useState<string | null>(null);
  const [slices, setSlices] = useState<CampaignSlice[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [goalInput, setGoalInput] = useState('');
  const [maxPasses, setMaxPasses] = useState<number>(3);

  const [addingScope, setAddingScope] = useState(false);
  const [scopeTitle, setScopeTitle] = useState('');
  const [scopeGoal, setScopeGoal] = useState('');

  const [expandedHistory, setExpandedHistory] = useState<Record<string, boolean>>({});
  const [rejectingSliceId, setRejectingSliceId] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState('');

  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState<string | null>(
    activeWorkspaceId ?? workspaces[0]?.id ?? null,
  );
  const prevActiveWorkspaceIdRef = useRef<string | null>(activeWorkspaceId);

  useEffect(() => {
    const activeChanged = prevActiveWorkspaceIdRef.current !== activeWorkspaceId;
    prevActiveWorkspaceIdRef.current = activeWorkspaceId;
    setSelectedWorkspaceId((prev) => {
      if (activeChanged && activeWorkspaceId) {
        return activeWorkspaceId;
      }
      if (prev && workspaces.some((w) => w.id === prev)) {
        return prev;
      }
      return activeWorkspaceId ?? workspaces[0]?.id ?? null;
    });
  }, [activeWorkspaceId, workspaces]);

  const effectiveWorkspaceId =
    selectedWorkspaceId ?? activeWorkspaceId ?? workspaces[0]?.id ?? null;

  const selectedCampaign = useMemo(() => {
    if (campaigns.length === 0) return null;
    if (selectedCampaignId) {
      const match = campaigns.find((c) => c.id === selectedCampaignId);
      if (match) return match;
    }
    return campaigns.find((c) => c.status === 'running') ?? campaigns[0] ?? null;
  }, [campaigns, selectedCampaignId]);

  const loadData = useCallback(
    async (preferredId?: string | null) => {
      try {
        const res = await listAgentCampaigns(agent.id);
        const nextCampaigns = res?.campaigns ?? [];
        setCampaigns(nextCampaigns);

        const targetId =
          preferredId ??
          selectedCampaignId ??
          nextCampaigns.find((c) => c.status === 'running')?.id ??
          nextCampaigns[0]?.id ??
          null;

        if (targetId && nextCampaigns.some((c) => c.id === targetId)) {
          setSelectedCampaignId(targetId);
          const sliceRes = await listCampaignSlices(targetId);
          const nextSlices = sliceRes?.slices ?? [];
          setSlices(nextSlices);
          const readyCount = nextSlices.filter((s) => s.status === 'ready_for_review').length;
          onSummaryChange?.({
            readyCount,
            isRunning: nextCampaigns.some((c) => c.status === 'running'),
            campaignsCount: nextCampaigns.length,
          });
        } else {
          setSelectedCampaignId(null);
          setSlices([]);
          onSummaryChange?.({
            readyCount: 0,
            isRunning: nextCampaigns.some((c) => c.status === 'running'),
            campaignsCount: nextCampaigns.length,
          });
        }
        setError(null);
      } catch (err: unknown) {
        console.warn('[AgentEvolutionPanel] Failed to load evolution campaigns:', err);
        setError(err instanceof Error ? err.message : t('errorUnexpected'));
      } finally {
        setLoading(false);
      }
    },
    [agent.id, onSummaryChange, selectedCampaignId, t],
  );

  useEffect(() => {
    setLoading(true);
    void loadData();
  }, [agent.id]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onChanged = () => {
      void loadData(selectedCampaignId);
    };
    window.addEventListener('kite:agent-campaigns-changed', onChanged);
    return () => window.removeEventListener('kite:agent-campaigns-changed', onChanged);
  }, [loadData, selectedCampaignId]);

  const notifyCampaignsChanged = () => {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('kite:agent-campaigns-changed'));
    }
  };

  const handleLaunchCycle = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedGoal = goalInput.trim();
    if (!trimmedGoal) {
      setError(t('evolutionGoalRequired'));
      return;
    }
    const derivedName = deriveCampaignName(trimmedGoal);
    setBusyAction('launch');
    setError(null);
    try {
      const saved = await saveAgentCampaign({
        name: derivedName,
        goal: trimmedGoal,
        agentId: agent.id,
        workspaceId: effectiveWorkspaceId,
        executionMode: 'autonomous',
        debateMode: 'adaptive',
        maxRefinementPasses: maxPasses,
        quotaPolicy: createDefaultQuotaPolicy(),
        focuses: [
          {
            id: `focus-${Date.now().toString(36)}`,
            title: derivedName,
            goal: trimmedGoal,
            scopePaths: [],
            oddFilters: [],
            targetSlicesMin: 1,
            targetSlicesMax: 4,
            forbiddenZones: ['src/components/TitleBar.tsx'],
            priority: 1,
            status: 'queued',
            completedSlices: 0,
            executionMode: null,
            references: [],
          },
        ],
      });
      if (saved?.campaign?.id) {
        await startAgentCampaign(saved.campaign.id);
        setGoalInput('');
        await loadData(saved.campaign.id);
        notifyCampaignsChanged();
      }
    } catch (err: unknown) {
      console.warn('[AgentEvolutionPanel] Failed to launch evolution cycle:', err);
      setError(err instanceof Error ? err.message : t('errorUnexpected'));
    } finally {
      setBusyAction(null);
    }
  };

  const handleSeedFromRoadmap = async () => {
    setBusyAction('seed');
    setError(null);
    try {
      const res = await draftCampaignFromRoadmap({
        agentId: agent.id,
        workspaceId: effectiveWorkspaceId,
        maxRefinementPasses: maxPasses,
      });
      await loadData(res?.campaign?.id ?? null);
      notifyCampaignsChanged();
    } catch (err: unknown) {
      console.warn('[AgentEvolutionPanel] Failed to seed from roadmap:', err);
      setError(err instanceof Error ? err.message : t('errorUnexpected'));
    } finally {
      setBusyAction(null);
    }
  };

  const handleLifecycleAction = async (action: 'start' | 'pause' | 'resume') => {
    if (!selectedCampaign) return;
    setBusyAction(action);
    setError(null);
    try {
      if (action === 'start') {
        await startAgentCampaign(selectedCampaign.id);
      } else if (action === 'pause') {
        await pauseAgentCampaign(selectedCampaign.id);
      } else {
        await resumeAgentCampaign(selectedCampaign.id);
      }
      await loadData(selectedCampaign.id);
      notifyCampaignsChanged();
    } catch (err: unknown) {
      console.warn(`[AgentEvolutionPanel] Failed to ${action} campaign:`, err);
      setError(err instanceof Error ? err.message : t('errorUnexpected'));
    } finally {
      setBusyAction(null);
    }
  };

  const handleAddScope = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedCampaign) return;
    const title = scopeTitle.trim();
    if (!title) {
      setError(t('evolutionScopeRequired'));
      return;
    }
    setBusyAction('scope');
    setError(null);
    try {
      await upsertCampaignFocus(selectedCampaign.id, {
        title,
        goal: scopeGoal.trim() || title,
        priority: selectedCampaign.focuses.length + 1,
      });
      setScopeTitle('');
      setScopeGoal('');
      setAddingScope(false);
      await loadData(selectedCampaign.id);
      notifyCampaignsChanged();
    } catch (err: unknown) {
      console.warn('[AgentEvolutionPanel] Failed to add focus scope:', err);
      setError(err instanceof Error ? err.message : t('errorUnexpected'));
    } finally {
      setBusyAction(null);
    }
  };

  const handleAcceptSlice = async (sliceId: string) => {
    setBusyAction(`accept:${sliceId}`);
    setError(null);
    try {
      await acceptCampaignSlice(sliceId);
      await loadData(selectedCampaign?.id ?? null);
      notifyCampaignsChanged();
    } catch (err: unknown) {
      console.warn('[AgentEvolutionPanel] Failed to accept slice:', err);
      setError(err instanceof Error ? err.message : t('errorUnexpected'));
    } finally {
      setBusyAction(null);
    }
  };

  const handleAcceptAll = async () => {
    if (!selectedCampaign) return;
    setBusyAction('accept-all');
    setError(null);
    try {
      await acceptAllReadyCampaignSlices(selectedCampaign.id);
      await loadData(selectedCampaign.id);
      notifyCampaignsChanged();
    } catch (err: unknown) {
      console.warn('[AgentEvolutionPanel] Failed to accept all ready slices:', err);
      setError(err instanceof Error ? err.message : t('errorUnexpected'));
    } finally {
      setBusyAction(null);
    }
  };

  const handleRejectSlice = async (sliceId: string) => {
    setBusyAction(`reject:${sliceId}`);
    setError(null);
    try {
      const reason = rejectReason.trim() || t('evolutionDefaultRejectReason');
      await rejectCampaignSlice(sliceId, reason);
      setRejectingSliceId(null);
      setRejectReason('');
      await loadData(selectedCampaign?.id ?? null);
      notifyCampaignsChanged();
    } catch (err: unknown) {
      console.warn('[AgentEvolutionPanel] Failed to reject slice:', err);
      setError(err instanceof Error ? err.message : t('errorUnexpected'));
    } finally {
      setBusyAction(null);
    }
  };

  const handleOpenAllReview = () => {
    if (typeof window === 'undefined') return;
    window.dispatchEvent(
      new CustomEvent('kite:open-campaigns', {
        detail: { campaignId: selectedCampaign?.id ?? null },
      }),
    );
  };

  const readySlices = useMemo(
    () => slices.filter((s) => s.status === 'ready_for_review'),
    [slices],
  );

  const activeSlice = useMemo(
    () =>
      slices.find(
        (s) =>
          s.id === selectedCampaign?.currentSliceId ||
          s.status === 'building' ||
          s.status === 'verifying' ||
          s.status === 'refining',
      ) ?? null,
    [selectedCampaign?.currentSliceId, slices],
  );

  const workspaceRows: SelectMenuRow[] = workspaces.map((w) => ({
    id: w.id,
    title: w.displayName || w.id,
    detail: w.displayName && w.displayName !== w.id ? w.id : undefined,
    selected: w.id === effectiveWorkspaceId,
  }));

  const selectedWorkspace =
    workspaces.find((w) => w.id === effectiveWorkspaceId) ?? workspaces[0] ?? null;

  const cycleRows: SelectMenuRow[] = campaigns.map((c) => ({
    id: c.id,
    title: c.name,
    detail: c.status,
    selected: c.id === selectedCampaign?.id,
  }));

  const activeStageIdx = selectedCampaign
    ? resolveStageIndex(selectedCampaign.currentStage)
    : -1;

  return (
    <div
      className="agent-evolution-panel"
      data-testid="agent-evolution-panel"
      aria-label={t('evolutionPanelAriaLabel')}
    >
      {error && (
        <div className="agent-evolution-alert" role="alert">
          {error}
        </div>
      )}

      <form className="agent-evolution-card" onSubmit={(e) => void handleLaunchCycle(e)}>
        <div className="agent-evolution-card__head">
          <span className="agent-evolution-card__eyebrow">{t('evolutionGoalLabel')}</span>
          <button
            type="button"
            className="secondary-button agent-evolution-btn-sm"
            data-testid="agent-evolution-all-review"
            onClick={handleOpenAllReview}
          >
            <ExternalLink size={12} aria-hidden="true" />
            <span>{t('evolutionAllReviewBtn')}</span>
          </button>
        </div>

        <textarea
          className="agent-evolution-textarea"
          data-testid="agent-evolution-goal-input"
          rows={2}
          value={goalInput}
          onChange={(e) => setGoalInput(e.target.value)}
          placeholder={t('evolutionGoalPlaceholder')}
          aria-label={t('evolutionGoalLabel')}
        />

        <div className="agent-evolution-passes-row">
          <span className="agent-evolution-passes-label">{t('evolutionPassesLabel')}</span>
          <div
            className="agent-evolution-segmented"
            role="group"
            aria-label={t('evolutionPassesLabel')}
          >
            {PASS_OPTIONS.map((count) => {
              const active = maxPasses === count;
              return (
                <button
                  key={count}
                  type="button"
                  data-testid={`agent-evolution-passes-${count}`}
                  aria-pressed={active}
                  className={`agent-evolution-segmented__btn${
                    active ? ' agent-evolution-segmented__btn--active' : ''
                  }`}
                  onClick={() => setMaxPasses(count)}
                >
                  {t('evolutionPassCount', { count })}
                </button>
              );
            })}
          </div>
        </div>

        {workspaces.length > 0 && (
          <div className="agent-evolution-passes-row" data-testid="agent-evolution-workspace-row">
            <span className="agent-evolution-passes-label">{t('evolutionWorkspaceLabel')}</span>
            <SelectMenu
              label={t('evolutionWorkspaceSelectAria')}
              value={effectiveWorkspaceId}
              rows={workspaceRows}
              triggerLabel={selectedWorkspace?.displayName || selectedWorkspace?.id || ''}
              onSelect={(id) => setSelectedWorkspaceId(id)}
            />
          </div>
        )}

        <div className="agent-evolution-actions">
          <button
            type="submit"
            className="primary-button agent-evolution-btn-md"
            data-testid="agent-evolution-launch-cycle"
            disabled={busyAction !== null}
          >
            <Play size={13} aria-hidden="true" />
            <span>
              {busyAction === 'launch'
                ? t('evolutionLaunchingCycleBtn')
                : t('evolutionLaunchCycleBtn')}
            </span>
          </button>
          <button
            type="button"
            className="secondary-button agent-evolution-btn-md"
            data-testid="agent-evolution-seed-roadmap"
            disabled={busyAction !== null}
            onClick={() => void handleSeedFromRoadmap()}
          >
            <Sparkles size={13} aria-hidden="true" />
            <span>
              {busyAction === 'seed'
                ? t('evolutionSeedingRoadmapBtn')
                : t('evolutionSeedRoadmapBtn')}
            </span>
          </button>
        </div>
      </form>

      {loading ? (
        <div className="agent-evolution-empty">{t('evolutionLoading')}</div>
      ) : !selectedCampaign ? (
        <div className="agent-evolution-empty" data-testid="agent-evolution-empty">
          <strong>{t('evolutionEmptyTitle')}</strong>
          <span>{t('evolutionEmptyBody')}</span>
        </div>
      ) : (
        <>
          <section
            className="agent-evolution-card"
            data-testid="agent-evolution-active-cycle"
          >
            <div className="agent-evolution-card__head">
              <span className="agent-evolution-card__eyebrow">
                {t('evolutionActiveCycleHeading')}
              </span>
              <span className={`agent-evolution-pill ${getStatusPillTone(selectedCampaign.status)}`}>
                {selectedCampaign.status}
              </span>
            </div>

            {campaigns.length > 1 ? (
              <SelectMenu
                label={t('evolutionCycleSelectAria')}
                value={selectedCampaign.id}
                rows={cycleRows}
                triggerLabel={selectedCampaign.name}
                onSelect={(id) => {
                  setSelectedCampaignId(id);
                  void loadData(id);
                }}
              />
            ) : (
              <h3 className="agent-evolution-card__title" title={selectedCampaign.name}>
                {selectedCampaign.name}
              </h3>
            )}

            <div className="agent-evolution-phases" role="list">
              {PHASE_STEPS.map((step, idx) => {
                const isActive =
                  selectedCampaign.currentStage === step.id ||
                  (step.id === 'scout' && selectedCampaign.currentStage === 'blind_debate');
                const isDone = activeStageIdx > idx && selectedCampaign.currentStage !== 'idle';
                return (
                  <span
                    key={step.id}
                    role="listitem"
                    className={`agent-evolution-phase${
                      isActive ? ' agent-evolution-phase--active' : ''
                    }${isDone ? ' agent-evolution-phase--done' : ''}`}
                  >
                    {t(step.labelKey)}
                  </span>
                );
              })}
            </div>

            <div className="agent-evolution-actions">
              {activeSlice ? (
                <span
                  className="agent-evolution-pill agent-evolution-pill--accent"
                  data-testid="agent-evolution-active-pass"
                >
                  {t('evolutionPassBadge', {
                    current: activeSlice.refinementPass ?? 1,
                    max:
                      activeSlice.maxRefinementPasses ??
                      selectedCampaign.maxRefinementPasses ??
                      3,
                  })}
                </span>
              ) : (
                <span className="agent-evolution-pill">
                  {t('evolutionMaxPassesBadge', {
                    max: selectedCampaign.maxRefinementPasses ?? 3,
                  })}
                </span>
              )}

              {selectedCampaign.status === 'running' ? (
                <button
                  type="button"
                  className="secondary-button agent-evolution-btn-sm"
                  disabled={busyAction !== null}
                  onClick={() => void handleLifecycleAction('pause')}
                >
                  <Pause size={12} aria-hidden="true" />
                  <span>{t('evolutionPauseBtn')}</span>
                </button>
              ) : selectedCampaign.status === 'paused' ? (
                <button
                  type="button"
                  className="primary-button agent-evolution-btn-sm"
                  disabled={busyAction !== null}
                  onClick={() => void handleLifecycleAction('resume')}
                >
                  <RotateCcw size={12} aria-hidden="true" />
                  <span>{t('evolutionResumeBtn')}</span>
                </button>
              ) : (
                <button
                  type="button"
                  className="primary-button agent-evolution-btn-sm"
                  disabled={busyAction !== null}
                  onClick={() => void handleLifecycleAction('start')}
                >
                  <Play size={12} aria-hidden="true" />
                  <span>{t('evolutionStartBtn')}</span>
                </button>
              )}
            </div>

            <div className="agent-evolution-card__head">
              <span className="agent-evolution-passes-label">
                {t('evolutionFocusScopesHeading')}
              </span>
              {!addingScope && (
                <button
                  type="button"
                  className="secondary-button agent-evolution-btn-sm"
                  data-testid="agent-evolution-add-scope-toggle"
                  onClick={() => setAddingScope(true)}
                >
                  <Plus size={12} aria-hidden="true" />
                  <span>{t('evolutionAddScopeBtn')}</span>
                </button>
              )}
            </div>

            {selectedCampaign.focuses.length > 0 && (
              <div className="agent-evolution-scopes">
                {selectedCampaign.focuses.map((focus) => (
                  <span
                    key={focus.id}
                    className="agent-evolution-scope-chip"
                    title={focus.goal || focus.title}
                  >
                    {focus.title}
                  </span>
                ))}
              </div>
            )}

            {addingScope && (
              <form
                className="agent-evolution-scope-form"
                onSubmit={(e) => void handleAddScope(e)}
              >
                <input
                  type="text"
                  className="agent-evolution-input"
                  data-testid="agent-evolution-scope-title"
                  value={scopeTitle}
                  onChange={(e) => setScopeTitle(e.target.value)}
                  placeholder={t('evolutionScopeTitlePlaceholder')}
                />
                <input
                  type="text"
                  className="agent-evolution-input"
                  data-testid="agent-evolution-scope-goal"
                  value={scopeGoal}
                  onChange={(e) => setScopeGoal(e.target.value)}
                  placeholder={t('evolutionScopeGoalPlaceholder')}
                />
                <div className="agent-evolution-actions">
                  <button
                    type="submit"
                    className="primary-button agent-evolution-btn-sm"
                    data-testid="agent-evolution-scope-save"
                    disabled={busyAction !== null}
                  >
                    {t('evolutionSaveScopeBtn')}
                  </button>
                  <button
                    type="button"
                    className="secondary-button agent-evolution-btn-sm"
                    onClick={() => {
                      setAddingScope(false);
                      setScopeTitle('');
                      setScopeGoal('');
                    }}
                  >
                    {t('evolutionCancelBtn')}
                  </button>
                </div>
              </form>
            )}
          </section>

          <section
            className="agent-evolution-card"
            data-testid="agent-evolution-ready-section"
          >
            <div className="agent-evolution-card__head">
              <span className="agent-evolution-card__eyebrow">
                {t('evolutionReadyBranchesHeading', { count: readySlices.length })}
              </span>
              {readySlices.length >= 2 && (
                <button
                  type="button"
                  className="primary-button agent-evolution-btn-sm"
                  data-testid="agent-evolution-accept-all"
                  disabled={busyAction !== null}
                  onClick={() => void handleAcceptAll()}
                >
                  <Check size={12} aria-hidden="true" />
                  <span>{t('evolutionAcceptAllBtn', { count: readySlices.length })}</span>
                </button>
              )}
            </div>

            {readySlices.length === 0 ? (
              <div className="agent-evolution-empty">{t('evolutionNoReadySlices')}</div>
            ) : (
              <div className="agent-evolution-slice-list">
                {readySlices.map((slice) => {
                  const history = slice.refinementHistory ?? [];
                  const historyOpen = Boolean(expandedHistory[slice.id]);
                  const passCount = slice.refinementPass ?? (history.length > 0 ? history.length : 1);
                  const sliceMaxPasses =
                    slice.maxRefinementPasses ?? selectedCampaign.maxRefinementPasses ?? 3;

                  return (
                    <article
                      key={slice.id}
                      className="agent-evolution-slice"
                      data-testid={`agent-evolution-slice-${slice.id}`}
                    >
                      <div className="agent-evolution-slice__head">
                        <h4 className="agent-evolution-slice__title">{slice.title}</h4>
                        <span
                          className="agent-evolution-pill agent-evolution-pill--accent"
                          data-testid={`agent-evolution-slice-pass-${slice.id}`}
                        >
                          {t('evolutionPassBadge', {
                            current: passCount,
                            max: sliceMaxPasses,
                          })}
                        </span>
                      </div>

                      {slice.summary && (
                        <p className="agent-evolution-slice__summary">{slice.summary}</p>
                      )}

                      {slice.branchName && (
                        <span className="agent-evolution-pill">
                          <GitBranch size={11} aria-hidden="true" />
                          {slice.branchName}
                        </span>
                      )}

                      {history.length > 0 && (
                        <div className="agent-evolution-history">
                          <button
                            type="button"
                            className="secondary-button agent-evolution-btn-sm"
                            data-testid={`agent-evolution-history-toggle-${slice.id}`}
                            aria-expanded={historyOpen}
                            onClick={() =>
                              setExpandedHistory((prev) => ({
                                ...prev,
                                [slice.id]: !prev[slice.id],
                              }))
                            }
                          >
                            {historyOpen ? (
                              <ChevronDown size={12} aria-hidden="true" />
                            ) : (
                              <ChevronRight size={12} aria-hidden="true" />
                            )}
                            <span>
                              {t('evolutionPassHistoryToggle', { count: history.length })}
                            </span>
                          </button>

                          {historyOpen && (
                            <div className="agent-evolution-history__list">
                              {history.map((rec) => (
                                <div
                                  key={`${slice.id}-pass-${rec.pass}`}
                                  className="agent-evolution-history__item"
                                >
                                  <div className="agent-evolution-actions">
                                    <span
                                      className={`agent-evolution-pill ${getVerdictTone(
                                        rec.verdict,
                                      )}`}
                                    >
                                      {t('evolutionPassRecordLine', {
                                        pass: rec.pass,
                                        verdict: rec.verdict,
                                      })}
                                      {typeof rec.qualityScore === 'number'
                                        ? ` (${rec.qualityScore})`
                                        : ''}
                                    </span>
                                  </div>
                                  {rec.summary && <span>{rec.summary}</span>}
                                  {rec.findings.length > 0 && (
                                    <ul className="agent-evolution-history__findings">
                                      {rec.findings.map((finding, idx) => (
                                        <li key={idx}>{finding}</li>
                                      ))}
                                    </ul>
                                  )}
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}

                      {rejectingSliceId === slice.id ? (
                        <div className="agent-evolution-scope-form">
                          <input
                            type="text"
                            className="agent-evolution-input"
                            value={rejectReason}
                            onChange={(e) => setRejectReason(e.target.value)}
                            placeholder={t('evolutionRejectReasonPlaceholder')}
                          />
                          <div className="agent-evolution-actions">
                            <button
                              type="button"
                              className="secondary-button agent-evolution-btn-sm"
                              disabled={busyAction !== null}
                              onClick={() => void handleRejectSlice(slice.id)}
                            >
                              {t('evolutionRejectBtn')}
                            </button>
                            <button
                              type="button"
                              className="secondary-button agent-evolution-btn-sm"
                              onClick={() => {
                                setRejectingSliceId(null);
                                setRejectReason('');
                              }}
                            >
                              {t('evolutionCancelBtn')}
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="agent-evolution-actions">
                          <button
                            type="button"
                            className="primary-button agent-evolution-btn-sm"
                            data-testid={`agent-evolution-accept-${slice.id}`}
                            disabled={busyAction !== null}
                            onClick={() => void handleAcceptSlice(slice.id)}
                          >
                            <Check size={12} aria-hidden="true" />
                            <span>{t('evolutionAcceptBtn')}</span>
                          </button>
                          <button
                            type="button"
                            className="secondary-button agent-evolution-btn-sm"
                            data-testid={`agent-evolution-reject-${slice.id}`}
                            disabled={busyAction !== null}
                            onClick={() => {
                              setRejectingSliceId(slice.id);
                              setRejectReason('');
                            }}
                          >
                            <X size={12} aria-hidden="true" />
                            <span>{t('evolutionRejectBtn')}</span>
                          </button>
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
};
