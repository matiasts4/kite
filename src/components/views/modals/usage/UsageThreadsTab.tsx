import React, { useMemo, useState } from 'react';
import { ArrowUpRight, Search } from 'lucide-react';
import type { ThreadConsumptionEntry } from '../../../../lib/ipc/usage';
import { BrandLogo } from '../../agents/engineMetadata';
import { Icon } from '../../../ui/Icon';
import { useMessages } from '../../../../lib/i18n';
import { ticketsPromptsWorkspacesMessages } from '../../../../lib/i18n/messages/ticketsPromptsWorkspaces';
import {
  compactTokenLabel,
  formatDurationMs,
  formatPct,
  isAutonomousOrigin,
  providerDisplayLabel,
} from './usageFormat';

export interface UsageThreadsTabProps {
  threads: ThreadConsumptionEntry[];
  onOpenThread?: (threadId: string) => void;
}

type ThreadSortKey = 'tokens' | 'duration' | 'recent';

export const UsageThreadsTab: React.FC<UsageThreadsTabProps> = ({ threads, onOpenThread }) => {
  const { t } = useMessages(ticketsPromptsWorkspacesMessages);
  const [query, setQuery] = useState('');
  const [sortBy, setSortBy] = useState<ThreadSortKey>('tokens');

  const originLabel = (origin: string): string => {
    switch (origin) {
      case 'routine':
        return t('usageOriginTagRoutine');
      case 'subagent':
        return t('usageOriginTagSubagent');
      case 'swarm':
        return t('usageOriginTagSwarm');
      case 'autonomous':
        return t('usageOriginTagAutonomous');
      default:
        return t('usageOriginTagManual');
    }
  };

  const heavyLabel = (reason: ThreadConsumptionEntry['heavyReason']): string | null => {
    switch (reason) {
      case 'autonomous_loop':
        return t('usageHeavyAutonomousLoop');
      case 'long_duration':
        return t('usageHeavyLongDuration');
      case 'high_tokens':
        return t('usageHeavyHighTokens');
      default:
        return null;
    }
  };

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = threads.filter((item) => {
      if (!q) return true;
      const hay = `${item.title} ${item.agentName ?? ''} ${item.provider} ${item.model ?? ''} ${item.origin}`.toLowerCase();
      return hay.includes(q);
    });
    list.sort((a, b) => {
      switch (sortBy) {
        case 'duration':
          return b.durationMs - a.durationMs || b.totalTokens - a.totalTokens;
        case 'recent':
          return b.lastActiveAtMs - a.lastActiveAtMs;
        default:
          return b.totalTokens - a.totalTokens;
      }
    });
    return list;
  }, [query, sortBy, threads]);

  return (
    <div className="usage-dash__tab-stack" data-testid="usage-tab-threads">
      <section className="usage-dash__card">
        <div className="usage-dash__card-head usage-dash__card-head--wrap">
          <h2>
            {t('usageThreadsTitle')} <span>{t('usageThreadsSub')}</span>
          </h2>

          <div className="usage-dash__thread-controls">
            <label className="usage-dash__search-box">
              <Icon icon={Search} size={13} />
              <input
                type="search"
                className="usage-dash__search-input"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t('usageThreadsSearchPlaceholder')}
                aria-label={t('usageThreadsSearchPlaceholder')}
              />
            </label>

            <div className="usage-dash__seg-toggle" role="group" aria-label={t('usageSortLabel')}>
              {(
                [
                  ['tokens', t('usageSortTokens')],
                  ['duration', t('usageSortDuration')],
                  ['recent', t('usageSortRecent')],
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
        </div>

        {filtered.length === 0 ? (
          <p className="usage-dash__empty">{t('usageThreadsEmpty')}</p>
        ) : (
          <ul className="usage-dash__threads-list">
            {filtered.map((item) => {
              const auto = isAutonomousOrigin(item.origin);
              const heavy = heavyLabel(item.heavyReason);
              return (
                <li
                  key={item.threadId}
                  className="usage-dash__thread-row"
                  data-testid={`usage-thread-row-${item.threadId}`}
                >
                  <div className="usage-dash__thread-main">
                    <div className="usage-dash__thread-head">
                      <span className="usage-dash__thread-title" title={item.title || t('usageThreadUntitled')}>
                        {item.title || t('usageThreadUntitled')}
                      </span>
                      <span
                        className={`usage-dash__chip ${
                          auto ? 'usage-dash__chip--warn' : 'usage-dash__chip--muted'
                        }`}
                      >
                        {originLabel(item.origin)}
                      </span>
                      {item.effort && (
                        <span
                          className={`usage-dash__chip ${
                            item.effort === 'xhigh' || item.effort === 'high'
                              ? 'usage-dash__chip--warn'
                              : 'usage-dash__chip--muted'
                          }`}
                        >
                          {item.effort}
                        </span>
                      )}
                      {typeof item.cacheHitPct === 'number' && (
                        <span className="usage-dash__chip usage-dash__chip--muted">
                          {t('usageThreadCacheChip', { pct: formatPct(item.cacheHitPct, 0) })}
                        </span>
                      )}
                      {heavy && (
                        <span className="usage-dash__chip usage-dash__chip--danger">{heavy}</span>
                      )}
                      {item.isEstimated && (
                        <span className="usage-dash__chip" title={t('usageEstimatedTooltip')}>
                          {t('usageEstimatedBadge')}
                        </span>
                      )}
                    </div>

                    <div className="usage-dash__thread-sub">
                      <span className="usage-dash__thread-provider">
                        <BrandLogo engine={item.provider} size={12} />
                        <span>{providerDisplayLabel(item.provider)}</span>
                        {item.model ? <span className="usage-dash__thread-model">· {item.model}</span> : null}
                      </span>
                      <span>·</span>
                      <span>{item.agentName || t('usageDirectChatName')}</span>
                      <span>·</span>
                      <span>
                        {t('usageThreadMeta', {
                          turns: item.turnCount,
                          duration: formatDurationMs(item.durationMs),
                        })}
                      </span>
                    </div>
                  </div>

                  <div className="usage-dash__thread-right">
                    <div className="usage-dash__thread-nums">
                      {item.quotaDeltaPct > 0 && (
                        <span className="usage-dash__chip usage-dash__chip--accent">
                          {t('usageQuotaBurnChip', { pct: formatPct(item.quotaDeltaPct) })}
                        </span>
                      )}
                      <span className="usage-dash__agent-share">{formatPct(item.sharePct)}</span>
                      <span className="usage-dash__agent-total">
                        {compactTokenLabel(item.totalTokens)}
                      </span>
                    </div>
                    {onOpenThread && (
                      <button
                        type="button"
                        className="usage-dash__jump-btn"
                        onClick={() => onOpenThread(item.threadId)}
                      >
                        <span>{t('usageThreadOpenBtn')}</span>
                        <Icon icon={ArrowUpRight} size={12} />
                      </button>
                    )}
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
