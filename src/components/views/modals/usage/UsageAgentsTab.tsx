import React, { useMemo, useState } from 'react';
import { ArrowUpRight, MessageSquare } from 'lucide-react';
import type { AgentConsumptionEntry } from '../../../../lib/ipc/usage';
import { AgentAvatar } from '../../../AgentAvatar';
import { BrandLogo } from '../../agents/engineMetadata';
import { Icon } from '../../../ui/Icon';
import { useMessages } from '../../../../lib/i18n';
import { ticketsPromptsWorkspacesMessages } from '../../../../lib/i18n/messages/ticketsPromptsWorkspaces';
import {
  compactTokenLabel,
  formatDurationMs,
  formatPct,
  providerDisplayLabel,
} from './usageFormat';

export interface UsageAgentsTabProps {
  agents: AgentConsumptionEntry[];
  onOpenAgent?: (agentId: string) => void;
}

type AgentSortKey = 'tokens' | 'quota' | 'autonomous' | 'duration';

export const UsageAgentsTab: React.FC<UsageAgentsTabProps> = ({ agents, onOpenAgent }) => {
  const { t } = useMessages(ticketsPromptsWorkspacesMessages);
  const [sortBy, setSortBy] = useState<AgentSortKey>('tokens');

  const sorted = useMemo(() => {
    const list = [...agents];
    list.sort((a, b) => {
      switch (sortBy) {
        case 'quota':
          return b.quotaDeltaPct - a.quotaDeltaPct || b.totalTokens - a.totalTokens;
        case 'autonomous':
          return b.autonomousTokens - a.autonomousTokens || b.totalTokens - a.totalTokens;
        case 'duration':
          return b.totalDurationMs - a.totalDurationMs || b.totalTokens - a.totalTokens;
        default:
          return b.totalTokens - a.totalTokens;
      }
    });
    return list;
  }, [agents, sortBy]);

  return (
    <div className="usage-dash__tab-stack" data-testid="usage-tab-agents">
      <section className="usage-dash__card">
        <div className="usage-dash__card-head">
          <h2>
            {t('usageByAgent')} <span>{t('usageByAgentSub')}</span>
          </h2>

          <div className="usage-dash__seg-toggle" role="group" aria-label={t('usageSortLabel')}>
            {(
              [
                ['tokens', t('usageSortTokens')],
                ['quota', t('usageSortQuota')],
                ['autonomous', t('usageSortAutonomous')],
                ['duration', t('usageSortDuration')],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                className={`usage-dash__seg-btn${sortBy === key ? ' usage-dash__seg-btn--active' : ''}`}
                onClick={() => setSortBy(key)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {sorted.length === 0 ? (
          <p className="usage-dash__empty">{t('usageAgentEmpty')}</p>
        ) : (
          <ul className="usage-dash__agents">
            {sorted.map((entry) => {
              const displayName = entry.agentName || t('usageDirectChatName');
              const rowKey = entry.agentId ?? '__direct__';
              const autoPctOfRow = entry.autonomousSharePct;
              const manualPctOfRow = Math.max(0, 100 - autoPctOfRow);

              return (
                <li
                  key={rowKey}
                  className="usage-dash__agent-card"
                  data-testid={`usage-agent-row-${rowKey}`}
                >
                  <div className="usage-dash__agent-avatar">
                    {entry.agentId ? (
                      <AgentAvatar
                        id={entry.agentId}
                        name={displayName}
                        avatar={entry.avatar ?? undefined}
                        size={32}
                      />
                    ) : (
                      <span className="usage-dash__direct-avatar" aria-hidden="true">
                        <Icon icon={MessageSquare} size={14} />
                      </span>
                    )}
                  </div>

                  <div className="usage-dash__agent-body">
                    <div className="usage-dash__agent-head">
                      <div className="usage-dash__agent-title-group">
                        <span className="usage-dash__agent-name">{displayName}</span>
                        <span className="usage-dash__chip usage-dash__chip--provider">
                          <BrandLogo engine={entry.topProvider} size={12} />
                          <span>{providerDisplayLabel(entry.topProvider)}</span>
                        </span>
                        {entry.efficiencyTag === 'high_burn' && (
                          <span className="usage-dash__chip usage-dash__chip--danger">
                            {t('usageAgentTagHighBurn')}
                          </span>
                        )}
                        {entry.efficiencyTag === 'autonomous_heavy' && (
                          <span className="usage-dash__chip usage-dash__chip--warn">
                            {t('usageAgentTagAutonomousHeavy')}
                          </span>
                        )}
                        {entry.isEstimatedOnly && (
                          <span
                            className="usage-dash__chip"
                            title={t('usageEstimatedTooltip')}
                          >
                            {t('usageEstimatedBadge')}
                          </span>
                        )}
                      </div>

                      <div className="usage-dash__agent-metrics-right">
                        {entry.quotaDeltaPct > 0 && (
                          <span className="usage-dash__chip usage-dash__chip--accent">
                            {t('usageQuotaBurnChip', { pct: formatPct(entry.quotaDeltaPct) })}
                          </span>
                        )}
                        <span className="usage-dash__agent-share">
                          {formatPct(entry.sharePct)}
                        </span>
                        <span className="usage-dash__agent-total">
                          {compactTokenLabel(entry.totalTokens)}
                        </span>
                        {entry.agentId && onOpenAgent && (
                          <button
                            type="button"
                            className="usage-dash__jump-btn"
                            onClick={() => onOpenAgent(entry.agentId as string)}
                          >
                            <span>{t('usageAgentOpenBtn')}</span>
                            <Icon icon={ArrowUpRight} size={12} />
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Total share track with internal autonomous vs manual ratio */}
                    <div className="usage-dash__agent-track">
                      <div
                        className="usage-dash__agent-ratio-wrap"
                        style={{ width: `${Math.min(100, Math.max(2, entry.sharePct))}%` }}
                      >
                        {autoPctOfRow > 0 && (
                          <i
                            className="usage-dash__agent-ratio-auto"
                            style={{ width: `${autoPctOfRow}%` }}
                          />
                        )}
                        {manualPctOfRow > 0 && (
                          <i
                            className="usage-dash__agent-ratio-manual"
                            style={{ width: `${manualPctOfRow}%` }}
                          />
                        )}
                      </div>
                    </div>

                    <div className="usage-dash__agent-meta-row">
                      <span className="usage-dash__agent-breakdown">
                        {t('usageAgentStatsLine', {
                          turns: entry.turnCount,
                          threads: entry.threadCount,
                          duration: formatDurationMs(entry.totalDurationMs),
                          avg: compactTokenLabel(entry.avgTokensPerTurn),
                        })}
                      </span>
                      <span className="usage-dash__agent-breakdown">
                        {entry.autonomousTokens > 0
                          ? t('usageAgentAutoRatio', {
                              pct: formatPct(entry.autonomousSharePct),
                              routines: entry.routineCount,
                            })
                          : t('usageAgentBreakdown', {
                              input: compactTokenLabel(entry.inputTokens),
                              output: compactTokenLabel(entry.outputTokens),
                              cache: compactTokenLabel(entry.cachedTokens),
                              days: entry.activeDays,
                            })}
                      </span>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
};
