import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  Compass,
  Edit3,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type { AgentProfile, Workspace } from '../../types';
import { getAppLocale, translate, useMessages, type AppLocale } from '../../lib/i18n';
import { subagentsCampaignsMessages } from '../../lib/i18n/messages/subagentsCampaigns';
import {
  acceptAllReadyCampaignSlices,
  acceptCampaignSlice,
  approveCampaignProposal,
  deleteAgentCampaign,
  draftCampaignFromRoadmap,
  listAgentCampaigns,
  listCampaignSlices,
  pauseAgentCampaign,
  rejectCampaignSlice,
  resumeAgentCampaign,
  saveAgentCampaign,
  startAgentCampaign,
  type CampaignSlice,
  type EvolutionCampaign,
  type SaveCampaignParams,
} from '../../lib/ipc/agentCampaigns';
import { CampaignEditorDrawer } from './campaigns/CampaignEditorDrawer';
import { CampaignPipelineStrip } from './campaigns/CampaignPipelineStrip';
import { MorningReviewDigest } from './campaigns/MorningReviewDigest';
import { type DigestFilter } from './campaigns/types';
import './campaigns/campaigns.css';

export interface CampaignsViewProps {
  agents: AgentProfile[];
  workspaces: Workspace[];
  workspaceId?: string | null;
  initialCampaignId?: string | null;
  onBack?: () => void;
  onDigestCountChange?: (readyCount: number) => void;
  onOpenThread?: (threadId: string) => void;
}

function localizeCampaignError(err: unknown, locale: AppLocale = getAppLocale()): string {
  if (err instanceof Error && err.message.trim()) return err.message;
  if (typeof err === 'string' && err.trim()) return err;
  return translate(subagentsCampaignsMessages, 'unexpectedCampaignError', undefined, locale);
}

function localizedExecutionModeLabel(mode: string | null | undefined, locale: AppLocale): string {
  return mode === 'propose_first'
    ? translate(subagentsCampaignsMessages, 'execModeProposeFirst', undefined, locale)
    : translate(subagentsCampaignsMessages, 'execModeAutonomous', undefined, locale);
}

function localizedDebateModeLabel(mode: string | null | undefined, locale: AppLocale): string {
  switch (mode) {
    case 'always':
      return translate(subagentsCampaignsMessages, 'debateModeAlways', undefined, locale);
    case 'skip':
      return translate(subagentsCampaignsMessages, 'debateModeSkip', undefined, locale);
    default:
      return translate(subagentsCampaignsMessages, 'debateModeAdaptive', undefined, locale);
  }
}

function localizedCampaignStatusLabel(status: string, locale: AppLocale): string {
  switch (status) {
    case 'running':
      return translate(subagentsCampaignsMessages, 'statusRunning', undefined, locale);
    case 'paused':
      return translate(subagentsCampaignsMessages, 'statusPaused', undefined, locale);
    case 'completed':
      return translate(subagentsCampaignsMessages, 'statusCompleted', undefined, locale);
    case 'failed':
      return translate(subagentsCampaignsMessages, 'statusFailed', undefined, locale);
    default:
      return translate(subagentsCampaignsMessages, 'statusIdle', undefined, locale);
  }
}

function localizedFocusStatusLabel(status: string, locale: AppLocale): string {
  switch (status) {
    case 'active':
      return translate(subagentsCampaignsMessages, 'focusStatusActive', undefined, locale);
    case 'queued':
      return translate(subagentsCampaignsMessages, 'focusStatusQueued', undefined, locale);
    case 'completed':
      return translate(subagentsCampaignsMessages, 'focusStatusCompleted', undefined, locale);
    case 'paused':
      return translate(subagentsCampaignsMessages, 'focusStatusPaused', undefined, locale);
    case 'skipped':
      return translate(subagentsCampaignsMessages, 'focusStatusSkipped', undefined, locale);
    default:
      return status;
  }
}

export const CampaignsView: React.FC<CampaignsViewProps> = ({
  agents,
  workspaces,
  workspaceId,
  initialCampaignId,
  onBack,
  onDigestCountChange,
  onOpenThread,
}) => {
  const { locale, t } = useMessages(subagentsCampaignsMessages);
  const [campaigns, setCampaigns] = useState<EvolutionCampaign[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(initialCampaignId ?? null);
  const [slices, setSlices] = useState<CampaignSlice[]>([]);
  const [digestFilter, setDigestFilter] = useState<DigestFilter>('ready_for_review');
  const [activeTab, setActiveTab] = useState<'digest' | 'focuses'>('digest');
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [draftingRoadmap, setDraftingRoadmap] = useState(false);
  const [busySliceId, setBusySliceId] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [editorError, setEditorError] = useState<string | null>(null);
  const [confirmingDeleteId, setConfirmingDeleteId] = useState<string | null>(null);
  const [isEditorOpen, setIsEditorOpen] = useState(false);
  const [editingCampaign, setEditingCampaign] = useState<EvolutionCampaign | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [campRes, sliceRes] = await Promise.all([
        listAgentCampaigns(),
        listCampaignSlices(),
      ]);
      const list = Array.isArray(campRes?.campaigns) ? campRes.campaigns : [];
      const allSlices = Array.isArray(sliceRes?.slices) ? sliceRes.slices : [];
      setCampaigns(list);
      setSlices(allSlices);
      setSelectedId((prev) =>
        prev && list.some((c) => c.id === prev) ? prev : list[0]?.id ?? null,
      );
      const readyTotal = allSlices.filter(
        (s) => s.status === 'ready_for_review' || s.status === 'awaiting_approval',
      ).length;
      onDigestCountChange?.(readyTotal);
      setErrorBanner(null);
    } catch (err) {
      setErrorBanner(localizeCampaignError(err));
    } finally {
      setLoading(false);
    }
  }, [onDigestCountChange]);

  useEffect(() => {
    if (initialCampaignId) {
      setSelectedId(initialCampaignId);
    }
  }, [initialCampaignId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    const onChanged = () => {
      void loadData();
    };
    const onOpenCampaigns = (e: Event) => {
      const detail = (e as CustomEvent<{ campaignId?: string }>).detail;
      if (detail?.campaignId) {
        setSelectedId(detail.campaignId);
      }
      void loadData();
    };
    window.addEventListener('kite:agent-campaigns-changed', onChanged);
    window.addEventListener('kite:open-campaigns', onOpenCampaigns);
    return () => {
      window.removeEventListener('kite:agent-campaigns-changed', onChanged);
      window.removeEventListener('kite:open-campaigns', onOpenCampaigns);
    };
  }, [loadData]);

  useEffect(() => {
    if (!onBack) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || isEditorOpen) return;
      onBack();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onBack, isEditorOpen]);

  const selectedCampaign = useMemo(
    () => campaigns.find((c) => c.id === selectedId) ?? campaigns[0] ?? null,
    [campaigns, selectedId],
  );

  const campaignSlices = useMemo(
    () =>
      selectedCampaign
        ? slices.filter((s) => s.campaignId === selectedCampaign.id)
        : [],
    [slices, selectedCampaign],
  );

  const activeSlice = useMemo(() => {
    if (!selectedCampaign?.currentSliceId) return null;
    return campaignSlices.find((s) => s.id === selectedCampaign.currentSliceId) ?? null;
  }, [campaignSlices, selectedCampaign]);

  const latestDebate = useMemo(
    () => campaignSlices.find((s) => Boolean(s.debate))?.debate ?? null,
    [campaignSlices],
  );

  const handleSave = async (draft: SaveCampaignParams): Promise<boolean> => {
    setBusy(true);
    setEditorError(null);
    try {
      const res = await saveAgentCampaign(draft);
      if (res?.campaign?.id) {
        setSelectedId(res.campaign.id);
      }
      await loadData();
      return true;
    } catch (err) {
      const msg = localizeCampaignError(err, locale);
      if (isEditorOpen) {
        setEditorError(msg);
      } else {
        setErrorBanner(msg);
      }
      return false;
    } finally {
      setBusy(false);
    }
  };

  const handleControl = async (action: 'start' | 'pause' | 'resume' | 'resume_plus10' | 'delete') => {
    if (!selectedCampaign) return;
    setBusy(true);
    try {
      if (action === 'start') {
        await startAgentCampaign(selectedCampaign.id);
      } else if (action === 'pause') {
        await pauseAgentCampaign(selectedCampaign.id);
      } else if (action === 'resume') {
        await resumeAgentCampaign(selectedCampaign.id);
      } else if (action === 'resume_plus10') {
        await resumeAgentCampaign(selectedCampaign.id, 10);
      } else if (action === 'delete') {
        await deleteAgentCampaign(selectedCampaign.id);
      }
      await loadData();
    } catch (err) {
      setErrorBanner(localizeCampaignError(err, locale));
    } finally {
      setBusy(false);
    }
  };

  const handleAcceptSlice = async (sliceId: string) => {
    setBusySliceId(sliceId);
    try {
      await acceptCampaignSlice(sliceId);
      await loadData();
    } catch (err) {
      setErrorBanner(localizeCampaignError(err, locale));
    } finally {
      setBusySliceId(null);
    }
  };

  const handleRejectSlice = async (sliceId: string, reason: string) => {
    setBusySliceId(sliceId);
    try {
      await rejectCampaignSlice(sliceId, reason);
      await loadData();
    } catch (err) {
      setErrorBanner(localizeCampaignError(err, locale));
    } finally {
      setBusySliceId(null);
    }
  };

  const handleApproveProposal = async (sliceId: string) => {
    setBusySliceId(sliceId);
    try {
      await approveCampaignProposal(sliceId, true);
      await loadData();
    } catch (err) {
      setErrorBanner(localizeCampaignError(err, locale));
    } finally {
      setBusySliceId(null);
    }
  };

  const handleToggleExecutionMode = async () => {
    if (!selectedCampaign) return;
    const nextMode =
      selectedCampaign.executionMode === 'propose_first'
        ? 'autonomous'
        : 'propose_first';
    await handleSave({
      id: selectedCampaign.id,
      name: selectedCampaign.name,
      goal: selectedCampaign.goal ?? null,
      agentId: selectedCampaign.agentId,
      workspaceId: selectedCampaign.workspaceId ?? null,
      executionMode: nextMode,
      debateMode: selectedCampaign.debateMode ?? 'adaptive',
      requireVisualPair: Boolean(selectedCampaign.requireVisualPair),
      dryRun: Boolean(selectedCampaign.dryRun),
      quotaPolicy: selectedCampaign.quotaPolicy,
      focuses: selectedCampaign.focuses,
    });
  };

  const handleDraftFromRoadmap = async () => {
    setDraftingRoadmap(true);
    setBusy(true);
    try {
      const targetWorkspaceId = workspaceId ?? workspaces[0]?.id ?? null;
      const res = await draftCampaignFromRoadmap({
        workspaceId: targetWorkspaceId,
        requestApproval: false,
      });
      if (res?.campaign?.id) {
        setSelectedId(res.campaign.id);
      }
      await loadData();
    } catch (err) {
      setErrorBanner(localizeCampaignError(err, locale));
    } finally {
      setDraftingRoadmap(false);
      setBusy(false);
    }
  };

  const handleAcceptAllReady = async () => {
    if (!selectedCampaign) return;
    setBusy(true);
    try {
      const res = await acceptAllReadyCampaignSlices(selectedCampaign.id);
      await loadData();
      if (res.failedCount > 0) {
        setErrorBanner(
          t('acceptAllPartialError', {
            accepted: res.acceptedCount,
            failed: res.failedCount,
            error: res.failed[0]?.error ?? '',
          }),
        );
      }
    } catch (err) {
      setErrorBanner(localizeCampaignError(err, locale));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      className="pane destination-pane campaigns-pane select-none"
      aria-label={t('campaignsViewAria')}
    >
      <header className="pane-titlebar pane-titlebar--large">
        {onBack && (
          <button
            type="button"
            onClick={onBack}
            className="secondary-button campaigns-titlebar__back"
            aria-label={t('backToAgentsAria')}
          >
            <ArrowLeft size={13} />
            <span>{t('backLabel')}</span>
          </button>
        )}
        <span aria-hidden="true" className="pane-titlebar__icon">
          <Compass size={16} />
        </span>
        <span className="pane-titlebar__copy">
          <strong>{t('campaignsTitle')}</strong>
          <small>{t('campaignsSubtitle')}</small>
        </span>

        <div className="campaigns-toolbar">
          <button
            type="button"
            className="secondary-button campaigns-toolbar__refresh"
            onClick={() => void loadData()}
            disabled={loading || busy}
          >
            <RefreshCw size={12} className={loading ? 'animate-spin' : ''} />
            <span>{t('refreshLabel')}</span>
          </button>
          <button
            type="button"
            data-testid="campaigns-draft-roadmap-btn"
            className="secondary-button campaigns-toolbar__refresh"
            onClick={() => void handleDraftFromRoadmap()}
            disabled={busy || draftingRoadmap}
          >
            <Sparkles size={12} />
            <span>{draftingRoadmap ? t('draftingFromRoadmapBtn') : t('draftFromRoadmapBtn')}</span>
          </button>
          <button
            type="button"
            className="primary-button campaigns-toolbar__create"
            onClick={() => {
              setEditingCampaign(null);
              setEditorError(null);
              setIsEditorOpen(true);
            }}
            disabled={busy}
          >
            <Plus size={13} />
            <span>{t('newCampaignBtn')}</span>
          </button>
        </div>
      </header>

      <div className="campaigns-body">
        <aside className="campaigns-rail" aria-label={t('campaignsListAria')}>
          {campaigns.length === 0 ? (
            <div className="campaigns-empty">
              <strong>{t('noCampaignsTitle')}</strong>
              <span>{t('noCampaignsBody')}</span>
            </div>
          ) : (
            campaigns.map((camp) => {
              const readyCount = slices.filter(
                (s) => s.campaignId === camp.id && s.status === 'ready_for_review',
              ).length;
              const pillTone =
                camp.status === 'running'
                  ? 'campaigns-pill--running'
                  : camp.status === 'paused'
                    ? 'campaigns-pill--paused'
                    : camp.status === 'failed'
                      ? 'campaigns-pill--failed'
                      : '';
              return (
                <button
                  key={camp.id}
                  type="button"
                  className={`campaigns-rail__card${
                    selectedCampaign?.id === camp.id ? ' campaigns-rail__card--selected' : ''
                  }`}
                  onClick={() => {
                    setSelectedId(camp.id);
                    setConfirmingDeleteId(null);
                  }}
                >
                  <div className="campaigns-rail__head">
                    <span className="campaigns-rail__name">{camp.name}</span>
                    <span className={`campaigns-pill ${pillTone}`}>
                      {localizedCampaignStatusLabel(camp.status, locale)}
                    </span>
                  </div>
                  <div className="campaigns-rail__meta">
                    <span>{t('focusesCountLabel', { count: camp.focuses.length })}</span>
                    {readyCount > 0 && (
                      <span className="campaigns-pill campaigns-pill--accent">
                        {t('readyCountPill', { count: readyCount })}
                      </span>
                    )}
                  </div>
                </button>
              );
            })
          )}
        </aside>

        <div className="campaigns-main">
          {errorBanner && (
            <div className="campaigns-alert" role="alert">
              <span>{errorBanner}</span>
              <button
                type="button"
                className="secondary-button campaigns-action-btn"
                onClick={() => setErrorBanner(null)}
              >
                {t('dismissBtn')}
              </button>
            </div>
          )}

          {!selectedCampaign ? (
            <div className="campaigns-empty">
              <strong>{t('emptyCampaignMainTitle')}</strong>
              <span>{t('emptyCampaignMainBody')}</span>
              <div className="campaigns-hero-card__actions">
                <button
                  type="button"
                  data-testid="campaigns-empty-draft-roadmap-btn"
                  className="secondary-button campaigns-toolbar__refresh"
                  onClick={() => void handleDraftFromRoadmap()}
                  disabled={busy || draftingRoadmap}
                >
                  <Sparkles size={13} />
                  <span>{draftingRoadmap ? t('draftingFromRoadmapBtn') : t('draftFromRoadmapBtn')}</span>
                </button>
                <button
                  type="button"
                  className="primary-button campaigns-toolbar__create"
                  onClick={() => {
                    setEditingCampaign(null);
                    setEditorError(null);
                    setIsEditorOpen(true);
                  }}
                >
                  <Plus size={13} />
                  <span>{t('createCampaignBtn')}</span>
                </button>
              </div>
            </div>
          ) : (
            <>
              <div className="campaigns-hero-card">
                <div className="campaigns-hero-card__top">
                  <div className="campaigns-hero-card__title-group">
                    <h2 className="campaigns-hero-card__title">{selectedCampaign.name}</h2>
                    {selectedCampaign.goal && (
                      <p className="campaigns-hero-card__goal">{selectedCampaign.goal}</p>
                    )}
                    <span className="campaigns-hero-card__sub">
                      {t('campaignMetaLine', {
                        owner:
                          agents.find((a) => a.id === selectedCampaign.agentId)?.name ??
                          selectedCampaign.agentId,
                        mode: localizedExecutionModeLabel(selectedCampaign.executionMode, locale),
                        debate: localizedDebateModeLabel(selectedCampaign.debateMode, locale),
                        status: localizedCampaignStatusLabel(selectedCampaign.status, locale),
                      })}
                      {selectedCampaign.dryRun && (
                        <>
                          {' '}
                          <span className="campaigns-pill campaigns-pill--warn">
                            {t('dryRunBadge')}
                          </span>
                        </>
                      )}
                      {Array.from(
                        new Set(
                          campaignSlices
                            .filter((s) => s.status === 'accepted' && s.evidence?.mergedBranch)
                            .map((s) => s.evidence!.mergedBranch as string),
                        ),
                      ).map((branch) => (
                        <React.Fragment key={branch}>
                          {' '}
                          <span
                            className="campaigns-pill campaigns-pill--running"
                            data-testid="campaign-accepted-merged-branch"
                          >
                            {locale === 'es' ? `Fusionada en ${branch}` : `Merged to ${branch}`}
                          </span>
                        </React.Fragment>
                      ))}
                    </span>
                  </div>

                  <div className="campaigns-hero-card__actions">
                    <button
                      type="button"
                      className="secondary-button campaigns-action-btn"
                      disabled={busy}
                      onClick={() => void handleToggleExecutionMode()}
                    >
                      <span>
                        {selectedCampaign.executionMode === 'propose_first'
                          ? t('switchToAutonomous')
                          : t('switchToProposeFirst')}
                      </span>
                    </button>
                    {selectedCampaign.status === 'running' ? (
                      <button
                        type="button"
                        className="secondary-button campaigns-action-btn"
                        disabled={busy}
                        onClick={() => void handleControl('pause')}
                      >
                        <Pause size={13} />
                        <span>{t('pauseBtn')}</span>
                      </button>
                    ) : selectedCampaign.status === 'paused' ? (
                      <>
                        <button
                          type="button"
                          className="primary-button campaigns-action-btn"
                          disabled={busy}
                          onClick={() => void handleControl('resume')}
                        >
                          <Play size={13} />
                          <span>{t('resumeBtn')}</span>
                        </button>
                        {(Boolean(selectedCampaign.quotaSnapshot?.warned) ||
                          /quota|limit|cuota|límite/i.test(
                            selectedCampaign.pauseReason ?? '',
                          )) && (
                          <button
                            type="button"
                            className="secondary-button campaigns-action-btn"
                            disabled={busy}
                            onClick={() => void handleControl('resume_plus10')}
                          >
                            <Play size={13} />
                            <span>{t('resumePlus10Btn')}</span>
                          </button>
                        )}
                      </>
                    ) : (
                      <button
                        type="button"
                        className="primary-button campaigns-action-btn"
                        disabled={busy}
                        onClick={() => void handleControl('start')}
                      >
                        <Play size={13} />
                        <span>{t('startCampaignBtn')}</span>
                      </button>
                    )}

                    <button
                      type="button"
                      className="secondary-button campaigns-action-btn"
                      disabled={busy}
                      onClick={() => {
                        setEditingCampaign(selectedCampaign);
                        setEditorError(null);
                        setIsEditorOpen(true);
                      }}
                    >
                      <Edit3 size={13} />
                      <span>{t('editLabel')}</span>
                    </button>

                    {confirmingDeleteId === selectedCampaign.id ? (
                      <>
                        <button
                          type="button"
                          className="secondary-button campaigns-action-btn"
                          disabled={busy}
                          onClick={async () => {
                            await handleControl('delete');
                            setConfirmingDeleteId(null);
                          }}
                        >
                          <span>{t('confirmDeleteBtn')}</span>
                        </button>
                        <button
                          type="button"
                          className="secondary-button campaigns-action-btn"
                          disabled={busy}
                          onClick={() => setConfirmingDeleteId(null)}
                        >
                          <span>{t('cancelLabel')}</span>
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="secondary-button campaigns-action-btn"
                        disabled={busy}
                        onClick={() => setConfirmingDeleteId(selectedCampaign.id)}
                        aria-label={t('deleteCampaignAria')}
                      >
                        <Trash2 size={13} />
                      </button>
                    )}
                  </div>
                </div>

                {selectedCampaign.pauseReason && (
                  <div className="campaigns-alert campaigns-alert--warn" role="status">
                    <span>{selectedCampaign.pauseReason}</span>
                  </div>
                )}

                <div className="campaigns-subtabs">
                  <button
                    type="button"
                    className={`campaigns-subtab${
                      activeTab === 'digest' ? ' campaigns-subtab--active' : ''
                    }`}
                    onClick={() => setActiveTab('digest')}
                  >
                    {t('morningDigestTab', { count: campaignSlices.length })}
                  </button>
                  <button
                    type="button"
                    className={`campaigns-subtab${
                      activeTab === 'focuses' ? ' campaigns-subtab--active' : ''
                    }`}
                    onClick={() => setActiveTab('focuses')}
                  >
                    {t('focusQueueTab', { count: selectedCampaign.focuses.length })}
                  </button>
                </div>
              </div>

              <CampaignPipelineStrip
                campaign={selectedCampaign}
                latestDebate={latestDebate}
                activeSlice={activeSlice}
                onOpenThread={onOpenThread}
              />

              {activeTab === 'digest' ? (
                <MorningReviewDigest
                  slices={campaignSlices}
                  focuses={selectedCampaign.focuses}
                  filter={digestFilter}
                  busySliceId={busySliceId}
                  busyAll={busy}
                  onFilterChange={setDigestFilter}
                  onApproveProposal={handleApproveProposal}
                  onAcceptSlice={handleAcceptSlice}
                  onAcceptAllReady={handleAcceptAllReady}
                  onRejectSlice={handleRejectSlice}
                  onOpenThread={onOpenThread}
                />
              ) : (
                <div className="campaigns-section-card">
                  <div className="campaigns-focus-list">
                    {selectedCampaign.focuses.map((focus, idx) => (
                      <div key={focus.id} className="campaigns-focus-card">
                        <div className="campaigns-rail__head">
                          <strong>
                            #{idx + 1} · {focus.title}
                          </strong>
                          <span className="campaigns-pill">
                            {t('focusSlicesBadge', {
                              status: localizedFocusStatusLabel(focus.status, locale),
                              completed: focus.completedSlices,
                              max: focus.targetSlicesMax,
                            })}
                          </span>
                        </div>
                        <p className="campaigns-slice-card__summary">{focus.goal}</p>
                        <div className="campaigns-slice-card__meta">
                          <span>
                            {t('focusModePrefix')}{' '}
                            {focus.executionMode
                              ? localizedExecutionModeLabel(focus.executionMode, locale)
                              : t('focusModeInherit', {
                                  mode: localizedExecutionModeLabel(
                                    selectedCampaign.executionMode,
                                    locale,
                                  ),
                                })}
                          </span>
                          <span>
                            {t('focusScopePrefix', {
                              paths: focus.scopePaths.join(', ') || t('focusAllWorkspace'),
                            })}
                          </span>
                          <span>
                            {t('focusRefsCount', { count: (focus.references ?? []).length })}
                          </span>
                          <span>
                            {t('focusProtectedPrefix', {
                              zones: focus.forbiddenZones.join(', '),
                            })}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      <CampaignEditorDrawer
        isOpen={isEditorOpen}
        editingCampaign={editingCampaign}
        agents={agents}
        workspaces={workspaces.length > 0 ? workspaces : workspaceId ? [{ id: workspaceId, displayName: workspaceId } as Workspace] : []}
        busy={busy}
        error={editorError}
        onClose={() => {
          setEditorError(null);
          setIsEditorOpen(false);
        }}
        onSave={handleSave}
      />
    </section>
  );
};
