import React, { useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  FolderGit2,
  ShieldAlert,
} from 'lucide-react';
import type {
  CampaignSlice,
  DebateRecord,
  EvolutionCampaign,
} from '../../../lib/ipc/agentCampaigns';
import { PIPELINE_STAGES } from './types';

export interface CampaignPipelineStripProps {
  campaign: EvolutionCampaign;
  latestDebate?: DebateRecord | null;
  activeSlice?: CampaignSlice | null;
  onOpenThread?: (threadId: string) => void;
}

export const CampaignPipelineStrip: React.FC<CampaignPipelineStripProps> = ({
  campaign,
  latestDebate,
  activeSlice,
  onOpenThread,
}) => {
  const [debateExpanded, setDebateExpanded] = useState(false);

  const stageOrder = PIPELINE_STAGES.map((s) => s.id);
  const activeStageIdx = stageOrder.indexOf(campaign.currentStage);

  const snap = campaign.quotaSnapshot;
  const pauseCap = Math.max(1, campaign.quotaPolicy.weeklyPausePercent);
  const delta = snap?.deltaPercent ?? 0;
  const pctFill = snap?.fallbackActive
    ? Math.min(
        100,
        Math.round(
          ((snap?.slicesInCycle ?? 0) /
            Math.max(1, campaign.quotaPolicy.fallbackMaxSlicesPerCycle)) *
            100,
        ),
      )
    : Math.min(100, Math.round((delta / pauseCap) * 100));

  const fillTone =
    pctFill >= 95
      ? 'campaigns-quota-fill--danger'
      : pctFill >= 75
        ? 'campaigns-quota-fill--warn'
        : '';

  const debate = activeSlice?.debate ?? latestDebate ?? null;

  return (
    <div className="campaigns-section-card" data-testid="campaign-pipeline-strip">
      <div className="campaigns-pipeline" role="list" aria-label="Campaign pipeline stages">
        {PIPELINE_STAGES.map((stage, idx) => {
          const isActive = campaign.currentStage === stage.id;
          const isDone = activeStageIdx > idx && campaign.currentStage !== 'idle';
          return (
            <div
              key={stage.id}
              role="listitem"
              className={`campaigns-stage${isActive ? ' campaigns-stage--active' : ''}${
                isDone ? ' campaigns-stage--done' : ''
              }`}
            >
              <CheckCircle2 size={13} aria-hidden="true" />
              <span>{stage.label}</span>
            </div>
          );
        })}
      </div>

      <div className="campaigns-quota-row">
        <div className="campaigns-quota-row__head">
          <span>
            {snap?.fallbackActive ? (
              <>
                <strong>5h / Slice Fallback Active:</strong>{' '}
                {snap.slicesInCycle}/{campaign.quotaPolicy.fallbackMaxSlicesPerCycle} slices used
                {snap.windowName ? ` (${snap.windowName})` : ''}
              </>
            ) : (
              <>
                <strong>Weekly Quota Budget:</strong> {delta.toFixed(1)}% / {pauseCap}% cap
                {snap?.windowName ? ` (${snap.windowName})` : ''}
              </>
            )}
          </span>
          <span>
            Warn at {campaign.quotaPolicy.weeklyWarnPercent}% · Circuit breaker{' '}
            {campaign.consecutiveFailures}/{campaign.quotaPolicy.maxConsecutiveFailures}
          </span>
        </div>
        <div className="campaigns-quota-track" aria-hidden="true">
          <div className={`campaigns-quota-fill ${fillTone}`} style={{ width: `${pctFill}%` }} />
        </div>
      </div>

      {(activeSlice?.worktreePath || (activeSlice?.activeThreadId && onOpenThread)) && (
        <div className="campaigns-live-row">
          {activeSlice?.worktreePath && (
            <span className="campaigns-pill" title={activeSlice.worktreePath}>
              <FolderGit2 size={11} aria-hidden="true" />
              <span>{activeSlice.worktreePath}</span>
            </span>
          )}
          {activeSlice?.activeThreadId && onOpenThread && (
            <button
              type="button"
              className="secondary-button campaigns-action-btn"
              onClick={() => onOpenThread(activeSlice.activeThreadId!)}
            >
              <ExternalLink size={12} aria-hidden="true" />
              <span>Open Live Thread</span>
            </button>
          )}
        </div>
      )}

      {debate && (
        <div className="campaigns-debate-box">
          <button
            type="button"
            className="secondary-button campaigns-action-btn"
            onClick={() => setDebateExpanded((prev) => !prev)}
            aria-expanded={debateExpanded}
          >
            {debateExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            <ShieldAlert size={13} />
            <span>
              Blind Pre-Build Debate: {debate.proposalTitle} — {debate.finalDecision} (Round{' '}
              {debate.round})
            </span>
          </button>

          {debateExpanded && (
            <div className="campaigns-debate-grid">
              {debate.judges.map((judge) => (
                <div key={judge.judgeRole} className="campaigns-judge-card">
                  <div className="campaigns-rail__head">
                    <strong>
                      {judge.judgeRole === 'product_value'
                        ? 'Judge A · Product Value'
                        : 'Judge B · Skeptic & Blast-Radius'}
                    </strong>
                    <span
                      className={`campaigns-pill ${
                        judge.verdict === 'APPROVE'
                          ? 'campaigns-pill--running'
                          : judge.verdict === 'REJECT'
                            ? 'campaigns-pill--failed'
                            : 'campaigns-pill--warn'
                      }`}
                    >
                      {judge.verdict} ({Math.round(judge.confidence * 100)}%)
                    </span>
                  </div>
                  <span>{judge.rationale}</span>
                  {judge.blockingObjections.length > 0 && (
                    <small>Objections: {judge.blockingObjections.join(' · ')}</small>
                  )}
                  {judge.requiredGuards.length > 0 && (
                    <small>Guards: {judge.requiredGuards.join(' · ')}</small>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
