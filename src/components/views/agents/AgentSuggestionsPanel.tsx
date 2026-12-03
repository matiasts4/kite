import React, { useCallback, useEffect, useState } from 'react';
import {
  acceptAgentSuggestion,
  clearDismissedSuggestions,
  dismissAgentSuggestion,
  listAgentSuggestions,
  type AgentSuggestion,
} from '../../../lib/ipc/agentSuggestions';
import './agent-suggestions.css';

export interface AgentSuggestionsPanelProps {
  agentId: string;
  onStartInChat?: (suggestion: AgentSuggestion) => void | Promise<void>;
  onOpenRoutines?: () => void;
}

function formatSuggestionError(err: unknown): string {
  if (err instanceof Error && err.message.trim()) return err.message;
  if (typeof err === 'string' && err.trim()) return err;
  if (typeof err === 'object' && err !== null && 'message' in err) {
    const msg = (err as { message?: unknown }).message;
    if (typeof msg === 'string' && msg.trim()) return msg;
  }
  return 'Unexpected suggestions error';
}

function formatCreatedAt(ts: number): string {
  if (!ts) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return 'Just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDays = Math.floor(diffHr / 24);
  return `${diffDays}d ago`;
}

export const AgentSuggestionsPanel: React.FC<AgentSuggestionsPanelProps> = ({
  agentId,
  onStartInChat,
  onOpenRoutines,
}) => {
  const [suggestions, setSuggestions] = useState<AgentSuggestion[]>([]);
  const [dismissedTitles, setDismissedTitles] = useState<string[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [clearingMemory, setClearingMemory] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const loadSuggestions = useCallback(async (silent = false) => {
    if (!agentId) return;
    if (!silent) {
      setLoading(true);
    }
    setError(null);
    try {
      const res = await listAgentSuggestions(agentId, 'pending');
      setSuggestions(Array.isArray(res?.suggestions) ? res.suggestions : []);
      setDismissedTitles(Array.isArray(res?.dismissedTitles) ? res.dismissedTitles : []);
    } catch (err: unknown) {
      console.warn('[AgentSuggestionsPanel] Failed to load suggestions:', err);
      setError(`Unable to load suggestions: ${formatSuggestionError(err)}`);
    } finally {
      if (!silent) {
        setLoading(false);
      }
    }
  }, [agentId]);

  useEffect(() => {
    void loadSuggestions();
  }, [loadSuggestions]);

  useEffect(() => {
    if (!agentId) return;
    const onSuggestionsChanged = (ev: Event) => {
      const detail = (ev as CustomEvent<{ agentId?: string }>).detail;
      if (!detail?.agentId || detail.agentId === agentId) {
        void loadSuggestions(true);
      }
    };
    const onTurnSettled = (ev: Event) => {
      const detail = (ev as CustomEvent<{ agentId?: string; profileId?: string }>).detail;
      const target = detail?.agentId || detail?.profileId;
      if (!target || target === agentId) {
        void loadSuggestions(true);
      }
    };
    const onWindowFocus = () => {
      void loadSuggestions(true);
    };
    window.addEventListener('kite:agent-suggestions-changed', onSuggestionsChanged);
    window.addEventListener('kite:agent-turn-settled', onTurnSettled);
    window.addEventListener('focus', onWindowFocus);
    return () => {
      window.removeEventListener('kite:agent-suggestions-changed', onSuggestionsChanged);
      window.removeEventListener('kite:agent-turn-settled', onTurnSettled);
      window.removeEventListener('focus', onWindowFocus);
    };
  }, [agentId, loadSuggestions]);

  const handleAccept = async (suggestion: AgentSuggestion) => {
    if (busyId || clearingMemory) return;
    setBusyId(suggestion.id);
    setError(null);
    try {
      await acceptAgentSuggestion(agentId, suggestion.id);
      setSuggestions((prev) => prev.filter((item) => item.id !== suggestion.id));
      if (onStartInChat) {
        await onStartInChat(suggestion);
      }
    } catch (err: unknown) {
      console.warn('[AgentSuggestionsPanel] Failed to accept suggestion:', err);
      setError(`Could not start suggestion: ${formatSuggestionError(err)}`);
    } finally {
      setBusyId(null);
    }
  };

  const handleDismiss = async (suggestion: AgentSuggestion) => {
    if (busyId || clearingMemory) return;
    setBusyId(suggestion.id);
    setError(null);
    try {
      const res = await dismissAgentSuggestion(agentId, suggestion.id);
      setSuggestions((prev) => prev.filter((item) => item.id !== suggestion.id));
      if (Array.isArray(res?.dismissedTitles)) {
        setDismissedTitles(res.dismissedTitles);
      } else {
        setDismissedTitles((prev) =>
          prev.includes(suggestion.title) ? prev : [...prev, suggestion.title],
        );
      }
    } catch (err: unknown) {
      console.warn('[AgentSuggestionsPanel] Failed to dismiss suggestion:', err);
      setError(`Could not dismiss suggestion: ${formatSuggestionError(err)}`);
    } finally {
      setBusyId(null);
    }
  };

  const handleClearDismissed = async () => {
    if (clearingMemory || busyId) return;
    setClearingMemory(true);
    setError(null);
    try {
      await clearDismissedSuggestions(agentId);
      setDismissedTitles([]);
    } catch (err: unknown) {
      console.warn('[AgentSuggestionsPanel] Failed to clear dismissed memory:', err);
      setError(`Could not clear dismissed memory: ${formatSuggestionError(err)}`);
    } finally {
      setClearingMemory(false);
    }
  };

  const pendingSuggestions = suggestions.filter((s) => s.status === 'pending');

  return (
    <section className="agent-suggestions" aria-label="Agent suggestions">
      <header className="agent-suggestions__header">
        <div className="agent-suggestions__heading">
          <div className="agent-suggestions__title-row">
            <h2 className="agent-suggestions__title">Suggestions</h2>
            <span className="agent-suggestions__count" aria-label="Pending suggestions count">
              {pendingSuggestions.length}
            </span>
          </div>
          <p className="agent-suggestions__subtitle">
            Proactive read-only findings queued by Look-Around sweeps for your review.
          </p>
        </div>

        <div className="agent-suggestions__header-actions">
          <button
            type="button"
            className="agent-suggestions__btn"
            onClick={() => void loadSuggestions()}
            disabled={loading || Boolean(busyId) || clearingMemory}
          >
            Refresh
          </button>
          <button
            type="button"
            className="agent-suggestions__btn"
            onClick={() => void handleClearDismissed()}
            disabled={clearingMemory || Boolean(busyId) || dismissedTitles.length === 0}
          >
            Clear dismissed memory{dismissedTitles.length > 0 ? ` (${dismissedTitles.length})` : ''}
          </button>
        </div>
      </header>

      {error && (
        <div className="agent-suggestions__error" role="alert">
          {error}
        </div>
      )}

      {loading && pendingSuggestions.length === 0 ? (
        <div className="agent-suggestions__empty">Loading suggestions…</div>
      ) : pendingSuggestions.length === 0 ? (
        <div className="agent-suggestions__empty">
          <p className="agent-suggestions__empty-title">No pending suggestions</p>
          <p className="agent-suggestions__empty-copy">
            Enable a Look-Around routine to let this agent surface non-intrusive ideas here.
          </p>
          {onOpenRoutines ? (
            <button
              type="button"
              className="agent-suggestions__btn agent-suggestions__empty-cta"
              onClick={onOpenRoutines}
            >
              Configure Look-Around Routine
            </button>
          ) : null}
        </div>
      ) : (
        <ul className="agent-suggestions__list">
          {pendingSuggestions.map((item) => {
            const itemBusy = busyId === item.id;
            const isExternalLink = Boolean(
              item.link && (item.link.startsWith('http://') || item.link.startsWith('https://')),
            );
            return (
              <li key={item.id} className="agent-suggestions__card">
                <div className="agent-suggestions__card-top">
                  <h3 className="agent-suggestions__card-title">{item.title}</h3>
                  {item.createdAtUnixMs > 0 && (
                    <span className="agent-suggestions__card-time">
                      {formatCreatedAt(item.createdAtUnixMs)}
                    </span>
                  )}
                </div>

                {item.why && <p className="agent-suggestions__why">{item.why}</p>}

                {item.link && (
                  <div className="agent-suggestions__meta">
                    {isExternalLink ? (
                      <a
                        className="agent-suggestions__link"
                        href={item.link}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {item.link}
                      </a>
                    ) : (
                      <span className="agent-suggestions__link">{item.link}</span>
                    )}
                  </div>
                )}

                <div className="agent-suggestions__card-actions">
                  <button
                    type="button"
                    className="agent-suggestions__btn agent-suggestions__btn--primary"
                    disabled={itemBusy || clearingMemory}
                    onClick={() => void handleAccept(item)}
                  >
                    Start in chat
                  </button>
                  <button
                    type="button"
                    className="agent-suggestions__btn"
                    disabled={itemBusy || clearingMemory}
                    onClick={() => void handleDismiss(item)}
                  >
                    Dismiss
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
};

export default AgentSuggestionsPanel;
