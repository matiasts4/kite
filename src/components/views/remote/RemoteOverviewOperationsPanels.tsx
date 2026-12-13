import React from 'react';
import { Cpu, Pause, Play, Square, Workflow } from 'lucide-react';
import type { RemoteCampaignInfo, RemoteSubagentRunInfo } from '../../../lib/ipc/remote';
import { AgentStatusIndicator } from '../../ui/AgentStatusIndicator';
import type { TranslateFn } from './remoteWorkspaceUtils';

export interface RemoteOverviewOperationsPanelsProps {
  subagentRuns: RemoteSubagentRunInfo[];
  activeSubagentCount: number;
  busySubagentId: string | null;
  campaigns: RemoteCampaignInfo[];
  busyCampaignId: string | null;
  isSubagentActive: (status: string | undefined) => boolean;
  onStopSubagent?: (threadId: string, subagentId: string) => Promise<void>;
  onControlCampaign?: (campaignId: string, action: 'start' | 'pause' | 'resume') => Promise<void>;
  t: TranslateFn;
}

export const RemoteOverviewOperationsPanels: React.FC<RemoteOverviewOperationsPanelsProps> = ({
  subagentRuns,
  activeSubagentCount,
  busySubagentId,
  campaigns,
  busyCampaignId,
  isSubagentActive,
  onStopSubagent,
  onControlCampaign,
  t,
}) => (
  <>
    {subagentRuns.length > 0 && (
      <section className="remote-ov__panel" data-testid="remote-overview-subagents">
        <div className="remote-ov__panel-head">
          <h2 className="remote-ov__panel-title">
            <Cpu size={14} strokeWidth={1.6} aria-hidden="true" />
            <span>{t('overviewSubagentsTitle')}</span>
          </h2>
          <span className="remote-ov__panel-count">
            {activeSubagentCount > 0
              ? t('overviewSubagentsActiveCount', { count: activeSubagentCount })
              : subagentRuns.length}
          </span>
        </div>

        <div className="remote-ov__list">
          {subagentRuns.map((run, idx) => {
            const sid = run.subagentId || run.id || `sub-${idx}`;
            const parentTid = run.parentThreadId || run.threadId;
            const active = isSubagentActive(run.status);
            const canStop = Boolean(
              onStopSubagent && active && parentTid && (run.subagentId || run.id)
            );

            return (
              <div key={sid} data-testid={`overview-subagent-${sid}`} className="remote-ov__row">
                <span className="remote-ov__row-icon" aria-hidden="true">
                  {active ? (
                    <AgentStatusIndicator status="running" size={12} />
                  ) : (
                    <Cpu size={13} strokeWidth={1.6} />
                  )}
                </span>
                <div className="remote-ov__row-copy">
                  <span className="remote-ov__row-title remote-ws__truncate">
                    {run.role || run.typeName || sid}
                  </span>
                  <span className="remote-ov__row-sub remote-ws__truncate">
                    {run.latestActivity || run.threadTitle || run.status || ''}
                  </span>
                </div>
                <div className="remote-ov__row-trail">
                  {run.status && <span className="remote-ov__mono-tag">{run.status}</span>}
                  {canStop && parentTid && (
                    <button
                      type="button"
                      disabled={busySubagentId === sid}
                      onClick={() =>
                        void onStopSubagent!(parentTid, run.subagentId || run.id || sid)
                      }
                      data-testid={`overview-stop-subagent-${sid}`}
                      className="remote-ws__chrome-btn remote-ws__chrome-btn--compact"
                    >
                      <Square size={11} aria-hidden="true" />
                      <span>{t('overviewSubagentStop')}</span>
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>
    )}

    {campaigns.length > 0 && (
      <section className="remote-ov__panel" data-testid="remote-overview-campaigns">
        <div className="remote-ov__panel-head">
          <h2 className="remote-ov__panel-title">
            <Workflow size={14} strokeWidth={1.6} aria-hidden="true" />
            <span>{t('overviewCampaignsTitle')}</span>
          </h2>
          <span className="remote-ov__panel-count">{campaigns.length}</span>
        </div>

        <div className="remote-ov__list">
          {campaigns.map((camp) => {
            const st = camp.status.toLowerCase();
            const isRunningCamp = st === 'running' || st === 'active';
            const isPausedCamp = st === 'paused';
            const action: 'start' | 'pause' | 'resume' | null = isRunningCamp
              ? 'pause'
              : isPausedCamp
                ? 'resume'
                : st === 'draft' || st === 'idle' || st === 'ready'
                  ? 'start'
                  : null;

            return (
              <div key={camp.id} data-testid={`overview-campaign-${camp.id}`} className="remote-ov__row">
                <div className="remote-ov__row-copy">
                  <span className="remote-ov__row-title remote-ws__truncate">{camp.name}</span>
                  <span className="remote-ov__row-sub remote-ws__truncate">
                    {[camp.currentStage, camp.pauseReason || camp.goal].filter(Boolean).join(' · ')}
                  </span>
                </div>
                <div className="remote-ov__row-trail">
                  <span className="remote-ov__mono-tag">{camp.status}</span>
                  {onControlCampaign && action && (
                    <button
                      type="button"
                      disabled={busyCampaignId === camp.id}
                      onClick={() => void onControlCampaign(camp.id, action)}
                      data-testid={`overview-campaign-action-${camp.id}`}
                      className="remote-ws__chrome-btn remote-ws__chrome-btn--compact"
                    >
                      {action === 'pause' ? (
                        <Pause size={11} aria-hidden="true" />
                      ) : (
                        <Play size={11} aria-hidden="true" />
                      )}
                      <span>
                        {action === 'pause'
                          ? t('overviewCampaignPause')
                          : action === 'resume'
                            ? t('overviewCampaignResume')
                            : t('overviewCampaignStart')}
                      </span>
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>
    )}
  </>
);
