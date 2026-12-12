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
import { translate, useMessages, type AppLocale } from '../../../lib/i18n';
import { subagentsCampaignsMessages } from '../../../lib/i18n/messages/subagentsCampaigns';
import { PIPELINE_STAGES } from './types';

function localizedStageLabel(stageId: string, fallback: string, locale: AppLocale): string {
  switch (stageId) {
    case 'scout':
      return translate(subagentsCampaignsMessages, 'stageScout', undefined, locale);
    case 'blind_debate':
      return translate(subagentsCampaignsMessages, 'stageBlindDebate', undefined, locale);
    case 'odd_and_build':
      return translate(subagentsCampaignsMessages, 'stageOddAndBuild', undefined, locale);
    case 'verify_and_evidence':
      return translate(subagentsCampaignsMessages, 'stageVerifyAndEvidence', undefined, locale);
    case 'refine':
      return translate(subagentsCampaignsMessages, 'stageRefine', undefined, locale);
    case 'settle':
      return translate(subagentsCampaignsMessages, 'stageSettle', undefined, locale);
    default:
      return fallback;
  }
}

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
  const { locale, t } = useMessages(subagentsCampaignsMessages);
  const [debateExpanded, setDebateExpanded] = useState(false);

  const stageOrder = PIPELINE_STAGES.map((s) => s.id);
  const activeStageIdx = stageOrder.indexOf(campaign.currentStage);

  const snap = campaign.quotaSnapshot;
  const pauseCap = Math.max(1, campaign.quotaPolicy.weeklyPausePercent);
  const delta = snap?.deltaPercent ?? 0;
  const fallbackMax = campaign.quotaPolicy.fallbackMaxSlicesPerCycle;
  const pctFill = snap?.fallbackActive
    ? fallbackMax > 0
      ? Math.min(100, Math.round(((snap?.slicesInCycle ?? 0) / fallbackMax) * 100))
      : 0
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
      <div className="campaigns-pipeline" role="list" aria-label={t('pipelineStagesAria')}>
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
              <span>{localizedStageLabel(stage.id, stage.label, locale)}</span>
            </div>
          );
        })}
      </div>

      <div className="campaigns-quota-row">
        <div className="campaigns-quota-row__head">
          <span>
            {snap?.fallbackActive ? (
              <>
                <strong>{t('fallbackActiveLabel')}</strong>{' '}
                {fallbackMax > 0
                  ? t('fallbackSlicesUsed', {
                      used: snap.slicesInCycle,
                      max: fallbackMax,
                    })
                  : t('fallbackSlicesUnlimited', {
                      used: snap.slicesInCycle,
                    })}
                {snap.windowName ? ` (${snap.windowName})` : ''}
              </>
            ) : (
              <>
                <strong>{t('weeklyQuotaBudgetLabel')}</strong>{' '}
                {t('weeklyQuotaCap', { delta: delta.toFixed(1), cap: pauseCap })}
                {snap?.windowName ? ` (${snap.windowName})` : ''}
              </>
            )}
          </span>
          <span>
            {t('quotaWarnAndBreaker', {
              warn: campaign.quotaPolicy.weeklyWarnPercent,
              fails: campaign.consecutiveFailures,
              max: campaign.quotaPolicy.maxConsecutiveFailures,
            })}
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
              <span>{t('openLiveThreadBtn')}</span>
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
              {t('blindPreBuildDebateSummary', {
                title: debate.proposalTitle,
                decision: debate.finalDecision,
                round: debate.round,
              })}
            </span>
          </button>

          {debateExpanded && (
            <div className="campaigns-debate-grid">
              {debate.judges.map((judge) => (
                <div key={judge.judgeRole} className="campaigns-judge-card">
                  <div className="campaigns-rail__head">
                    <strong>
                      {judge.judgeRole === 'product_value'
                        ? t('judgeProductValue')
                        : t('judgeSkepticFull')}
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
                    <small>
                      {t('objectionsPrefix', {
                        items: judge.blockingObjections.join(' · '),
                      })}
                    </small>
                  )}
                  {judge.requiredGuards.length > 0 && (
                    <small>
                      {t('guardsPrefix', { items: judge.requiredGuards.join(' · ') })}
                    </small>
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
