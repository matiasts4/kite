import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  Compass,
  Edit3,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import type { AgentProfile, Workspace } from '../../types';
import {
  acceptCampaignSlice,
  approveCampaignProposal,
  deleteAgentCampaign,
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
import {
  formatCampaignStatusLabel,
  formatExecutionModeLabel,
  type DigestFilter,
} from './campaigns/types';
import './campaigns/campaigns.css';

export interface CampaignsViewProps {
  agents: AgentProfile[];
  workspaces: Workspace[];
  workspaceId?: string | null;
  onBack?: () => void;
  onDigestCountChange?: (readyCount: number) => void;
  onOpenThread?: (threadId: string) => void;
}

function errorMessage(err: unknown): string {
  if (err instanceof Error && err.message.trim()) return err.message;
  if (typeof err === 'string' && err.trim()) return err;
  return 'Unexpected campaign error.';
}

export const CampaignsView: React.FC<CampaignsViewProps> = ({
  agents,
  workspaces,
  workspaceId,
  onBack,
  onDigestCountChange,
  onOpenThread,
}) => {
  const [campaigns, setCampaigns] = useState<EvolutionCampaign[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [slices, setSlices] = useState<CampaignSlice[]>([]);
  const [digestFilter, setDigestFilter] = useState<DigestFilter>('ready_for_review');
  const [activeTab, setActiveTab] = useState<'digest' | 'focuses'>('digest');
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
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
      setErrorBanner(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [onDigestCountChange]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    const onChanged = () => {
      void loadData();
    };
    window.addEventListener('kite:agent-campaigns-changed', onChanged);
    return () => window.removeEventListener('kite:agent-campaigns-changed', onChanged);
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
      const msg = errorMessage(err);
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
      setErrorBanner(errorMessage(err));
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
      setErrorBanner(errorMessage(err));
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
      setErrorBanner(errorMessage(err));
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
      setErrorBanner(errorMessage(err));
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
      agentId: selectedCampaign.agentId,
      workspaceId: selectedCampaign.workspaceId ?? null,
      executionMode: nextMode,
      dryRun: Boolean(selectedCampaign.dryRun),
      quotaPolicy: selectedCampaign.quotaPolicy,
      focuses: selectedCampaign.focuses,
    });
  };

  const handleToggleDryRun = async () => {
    if (!selectedCampaign) return;
    await handleSave({
      id: selectedCampaign.id,
      name: selectedCampaign.name,
      agentId: selectedCampaign.agentId,
      workspaceId: selectedCampaign.workspaceId ?? null,
      executionMode: selectedCampaign.executionMode ?? 'autonomous',
      dryRun: !selectedCampaign.dryRun,
      quotaPolicy: selectedCampaign.quotaPolicy,
      focuses: selectedCampaign.focuses,
    });
  };

  return (
    <section
      className="pane destination-pane campaigns-pane select-none"
      aria-label="Autonomous Evolution Campaigns"
    >
      <header className="pane-titlebar pane-titlebar--large">
        {onBack && (
          <button
            type="button"
            onClick={onBack}
            className="secondary-button campaigns-titlebar__back"
            aria-label="Back to Agents"
          >
            <ArrowLeft size={13} />
            <span>Back</span>
          </button>
        )}
        <span aria-hidden="true" className="pane-titlebar__icon">
          <Compass size={16} />
        </span>
        <span className="pane-titlebar__copy">
          <strong>Evolution Campaigns</strong>
          <small>
            Continuous Focus loops with blind pre-build debate, isolated branches, and quota caps.
          </small>
        </span>

        <div className="campaigns-toolbar">
          <button
            type="button"
            className="secondary-button campaigns-toolbar__refresh"
            onClick={() => void loadData()}
            disabled={loading || busy}
          >
            <RefreshCw size={12} className={loading ? 'animate-spin' : ''} />
            <span>Refresh</span>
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
            <span>New campaign</span>
          </button>
        </div>
      </header>

      <div className="campaigns-body">
        <aside className="campaigns-rail" aria-label="Campaigns list">
          {campaigns.length === 0 ? (
            <div className="campaigns-empty">
              <strong>No campaigns yet</strong>
              <span>Create a Focus Campaign owned by Evolution Architect.</span>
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
                      {formatCampaignStatusLabel(camp.status)}
                    </span>
                  </div>
                  <div className="campaigns-rail__meta">
                    <span>{camp.focuses.length} Focuses</span>
                    {readyCount > 0 && (
                      <span className="campaigns-pill campaigns-pill--accent">
                        {readyCount} ready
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
                Dismiss
              </button>
            </div>
          )}

          {!selectedCampaign ? (
            <div className="campaigns-empty">
              <strong>Design your first overnight Focus Campaign</strong>
              <span>
                Define ordered Focus Charters, cap weekly quota at 20%, and inspect verified morning bundles before merging.
              </span>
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
                <span>Create Campaign</span>
              </button>
            </div>
          ) : (
            <>
              <div className="campaigns-hero-card">
                <div className="campaigns-hero-card__top">
                  <div className="campaigns-hero-card__title-group">
                    <h2 className="campaigns-hero-card__title">{selectedCampaign.name}</h2>
                    <span className="campaigns-hero-card__sub">
                      Owner:{' '}
                      {agents.find((a) => a.id === selectedCampaign.agentId)?.name ??
                        selectedCampaign.agentId}{' '}
                      · Mode: {formatExecutionModeLabel(selectedCampaign.executionMode)} · Status:{' '}
                      {formatCampaignStatusLabel(selectedCampaign.status)}
                      {selectedCampaign.dryRun && (
                        <>
                          {' '}
                          <span className="campaigns-pill campaigns-pill--warn">Dry-Run</span>
                        </>
                      )}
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
                          ? 'Switch to Autonomous'
                          : 'Switch to Propose First'}
                      </span>
                    </button>
                    <button
                      type="button"
                      className="secondary-button campaigns-action-btn"
                      disabled={busy}
                      onClick={() => void handleToggleDryRun()}
                    >
                      <span>
                        {selectedCampaign.dryRun ? 'Disable Dry-Run' : 'Enable Dry-Run'}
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
                        <span>Pause</span>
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
                          <span>Resume</span>
                        </button>
                        <button
                          type="button"
                          className="secondary-button campaigns-action-btn"
                          disabled={busy}
                          onClick={() => void handleControl('resume_plus10')}
                        >
                          <Play size={13} />
                          <span>Resume +10%</span>
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="primary-button campaigns-action-btn"
                        disabled={busy}
                        onClick={() => void handleControl('start')}
                      >
                        <Play size={13} />
                        <span>Start Campaign</span>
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
                      <span>Edit</span>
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
                          <span>Confirm Delete</span>
                        </button>
                        <button
                          type="button"
                          className="secondary-button campaigns-action-btn"
                          disabled={busy}
                          onClick={() => setConfirmingDeleteId(null)}
                        >
                          <span>Cancel</span>
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="secondary-button campaigns-action-btn"
                        disabled={busy}
                        onClick={() => setConfirmingDeleteId(selectedCampaign.id)}
                        aria-label="Delete campaign"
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
                    Morning Digest ({campaignSlices.length})
                  </button>
                  <button
                    type="button"
                    className={`campaigns-subtab${
                      activeTab === 'focuses' ? ' campaigns-subtab--active' : ''
                    }`}
                    onClick={() => setActiveTab('focuses')}
                  >
                    Focus Queue ({selectedCampaign.focuses.length})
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
                  onFilterChange={setDigestFilter}
                  onApproveProposal={handleApproveProposal}
                  onAcceptSlice={handleAcceptSlice}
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
                            {focus.status} ({focus.completedSlices}/{focus.targetSlicesMax} slices)
                          </span>
                        </div>
                        <p className="campaigns-slice-card__summary">{focus.goal}</p>
                        <div className="campaigns-slice-card__meta">
                          <span>
                            Mode:{' '}
                            {focus.executionMode
                              ? formatExecutionModeLabel(focus.executionMode)
                              : `Inherit (${formatExecutionModeLabel(selectedCampaign.executionMode)})`}
                          </span>
                          <span>Scope: {focus.scopePaths.join(', ') || 'All workspace'}</span>
                          <span>
                            References: {(focus.references ?? []).length} internal
                          </span>
                          <span>Protected: {focus.forbiddenZones.join(', ')}</span>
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
