import React, { useEffect, useState } from 'react';
import {
  listAgentJournalEntries,
  type AgentJournalEntry,
} from '../../../../lib/ipc/agentItems';
import './governance.css';
import './agent-journal.css';

export interface AgentJournalSectionProps {
  agentId: string;
  limit?: number;
}

function parseJournalLine(entry: AgentJournalEntry) {
  const raw = (entry.line ?? '').trim();
  const statusMatch = raw.match(/^\s*\[([^\]]+)\]\s*(.*)$/);
  const status = statusMatch ? statusMatch[1].trim() : null;
  const rest = statusMatch ? statusMatch[2].trim() : raw;
  const urlMatch = rest.match(/(https?:\/\/\S+)/);
  const branchMatch = !urlMatch ? rest.match(/\bbranch[:=]\s*([^\s,)]+)/i) : null;
  const branchOrUrl = urlMatch ? urlMatch[1] : branchMatch ? branchMatch[1] : null;
  const title = rest
    .replace(/(https?:\/\/\S+)/, '')
    .replace(/\bbranch[:=]\s*[^\s,)]+/i, '')
    .trim();
  return { date: entry.month || '', status, title: title || raw, branchOrUrl };
}

export const AgentJournalSection: React.FC<AgentJournalSectionProps> = ({
  agentId,
  limit = 20,
}) => {
  const [expanded, setExpanded] = useState(true);
  const [entries, setEntries] = useState<AgentJournalEntry[]>([]);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let cancelled = false;
    if (!agentId) {
      setEntries([]);
      setLoaded(true);
      return;
    }
    void Promise.resolve()
      .then(() => listAgentJournalEntries(agentId, limit))
      .then((res) => {
        if (cancelled) return;
        setEntries(Array.isArray(res?.entries) ? res.entries : []);
        setLoaded(true);
      })
      .catch(() => {
        if (cancelled) return;
        setEntries([]);
        setLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [agentId, limit]);

  return (
    <section
      className="gov-card"
      data-testid="agent-journal-section"
      aria-label="Monthly Work Journal"
    >
      <div className="gov-header">
        <div className="gov-header__title-group">
          <h3 className="gov-header__title">Monthly Work Journal</h3>
          {entries.length > 0 ? (
            <span className="gov-badge gov-badge--accent">{entries.length}</span>
          ) : null}
        </div>
        <button
          type="button"
          className="gov-btn-xs"
          data-testid="agent-journal-toggle"
          aria-expanded={expanded}
          onClick={() => setExpanded((prev) => !prev)}
        >
          {expanded ? 'Hide' : 'Show'}
        </button>
      </div>

      {expanded ? (
        entries.length === 0 ? (
          <p className="gov-muted" data-testid="agent-journal-empty">
            {loaded ? 'No monthly journal entries yet.' : 'Loading journal...'}
          </p>
        ) : (
          <ul className="agent-journal__list">
            {entries.map((entry, idx) => {
              const parsed = parseJournalLine(entry);
              const isExternalUrl = Boolean(parsed.branchOrUrl?.startsWith('http'));
              return (
                <li key={`${entry.month}-${entry.itemId ?? idx}`} className="agent-journal__row">
                  <div className="agent-journal__main">
                    {parsed.date ? <span className="agent-journal__meta">{parsed.date}</span> : null}
                    {parsed.status ? (
                      <span className="gov-badge gov-badge--accent">{parsed.status}</span>
                    ) : null}
                    <span className="agent-journal__title">{parsed.title}</span>
                  </div>
                  {parsed.branchOrUrl ? (
                    isExternalUrl ? (
                      <a
                        href={parsed.branchOrUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="agent-journal__link"
                      >
                        Link
                      </a>
                    ) : (
                      <span className="agent-journal__meta">{parsed.branchOrUrl}</span>
                    )
                  ) : null}
                </li>
              );
            })}
          </ul>
        )
      ) : null}
    </section>
  );
};
