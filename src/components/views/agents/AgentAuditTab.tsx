import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { SelectMenu } from '../../ui/SelectMenu';
import { translate, useMessages } from '../../../lib/i18n';
import { agentMemoryAutopilotMessages } from '../../../lib/i18n/messages/agentMemoryAutopilot';
import type { AgentAuditLogEntry } from './types';

export interface AgentAuditTabProps {
  agentId: string;
  onOpenThread?: (threadId: string) => void;
}

const TOOL_FAMILY_IDS = [
  'thread',
  'memory',
  'routine',
  'teammate',
  'tasks',
  'ctx',
  'diff',
  'subagents',
  'filesystem_write',
  'shell',
] as const;

export const AgentAuditTab: React.FC<AgentAuditTabProps> = ({ agentId, onOpenThread }) => {
  const { t } = useMessages(agentMemoryAutopilotMessages);
  const [entries, setEntries] = useState<AgentAuditLogEntry[]>([]);
  const [verdictFilter, setVerdictFilter] = useState<'all' | 'allowed' | 'asked' | 'denied'>('all');
  const [familyFilter, setFamilyFilter] = useState<string>('all');
  const [searchText, setSearchText] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const verdictOptions = [
    { id: 'all', title: t('auditVerdictAll') },
    { id: 'allowed', title: t('auditVerdictAllowed') },
    { id: 'asked', title: t('auditVerdictAsked') },
    { id: 'denied', title: t('auditVerdictDenied') },
  ];

  const toolFamilyOptions = [
    { id: 'all', title: t('auditFamilyAll') },
    ...TOOL_FAMILY_IDS.map((id) => ({ id, title: id })),
  ];

  const formatVerdictBadge = (verdict: string) => {
    if (verdict === 'allowed') return t('auditBadgeAllowed');
    if (verdict === 'asked') return t('auditBadgeAsked');
    if (verdict === 'denied') return t('auditBadgeDenied');
    return verdict;
  };

  const loadAudit = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await invoke<{ entries?: AgentAuditLogEntry[] }>('list_agent_audit_log', {
        request: {
          agentId,
          verdict: verdictFilter === 'all' ? null : verdictFilter,
          toolFamily: familyFilter === 'all' ? null : familyFilter,
          limit: 100,
        },
      });
      setEntries(res?.entries ?? []);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn('[AgentAuditTab] Failed to load tool audit log:', err);
      if (typeof window !== 'undefined' && Boolean((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__)) {
        setLoadError(
          translate(agentMemoryAutopilotMessages, 'auditLoadError', { message: msg })
        );
      }
    } finally {
      setLoading(false);
    }
  }, [agentId, verdictFilter, familyFilter]);

  useEffect(() => {
    void loadAudit();
  }, [loadAudit]);

  const filtered = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter(
      (e) =>
        e.toolName.toLowerCase().includes(q) ||
        e.toolFamily.toLowerCase().includes(q) ||
        (e.reason ?? '').toLowerCase().includes(q)
    );
  }, [entries, searchText]);

  return (
    <div className="agent-face agent-audit">
      <div className="agent-mind-column">
        <p className="agent-mind-lede">
          {t('auditLedePrefix')}
          <code>allow</code>, <code>ask</code>, <code>deny</code>
          {t('auditLedeSuffix')}
        </p>

        {loadError && (
          <p className="agent-mind-error" role="alert">
            {loadError}
          </p>
        )}

        <div className="agent-memory__toolbar">
          <input
            type="search"
            className="ui-field agent-memory__filter-input"
            aria-label={t('auditSearchAria')}
            placeholder={t('auditSearchPlaceholder')}
            value={searchText}
            onChange={(e) => setSearchText(e.currentTarget.value)}
          />
          <SelectMenu
            variant="toolbar"
            label={t('auditVerdictFilterLabel')}
            value={verdictFilter}
            triggerLabel={
              verdictOptions.find((v) => v.id === verdictFilter)?.title || t('auditVerdictAll')
            }
            rows={verdictOptions}
            onSelect={(id) => setVerdictFilter(id as typeof verdictFilter)}
          />
          <SelectMenu
            variant="toolbar"
            label={t('auditFamilyFilterLabel')}
            value={familyFilter}
            triggerLabel={
              toolFamilyOptions.find((f) => f.id === familyFilter)?.title || t('auditFamilyAll')
            }
            rows={toolFamilyOptions}
            onSelect={(id) => setFamilyFilter(id)}
          />
          <button
            type="button"
            className="chrome-button"
            disabled={loading}
            onClick={() => void loadAudit()}
          >
            {t('refresh')}
          </button>
        </div>

        {filtered.length === 0 ? (
          <div className="ui-card agent-knowledge__empty">
            {t('auditEmpty')}
          </div>
        ) : (
          <div className="agent-knowledge__list">
            {filtered.map((item) => (
              <div key={item.id} className="ui-card agent-knowledge__item">
                <div className="agent-knowledge__item-info">
                  <div>
                    <strong>{item.toolName}</strong>{' '}
                    <span className="agent-memory__badge">{formatVerdictBadge(item.verdict)}</span>{' '}
                    <span className="agent-knowledge__meta">
                      {item.toolFamily} · {item.durationMs}ms
                    </span>
                  </div>
                  {item.reason ? (
                    <span className="agent-knowledge__meta">{item.reason}</span>
                  ) : null}
                </div>
                {item.threadId && onOpenThread ? (
                  <button
                    type="button"
                    className="chrome-button"
                    onClick={() => onOpenThread(item.threadId!)}
                  >
                    {t('auditOpenThread')}
                  </button>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
