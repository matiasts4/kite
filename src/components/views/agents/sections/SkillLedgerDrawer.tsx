import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  History,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  X,
} from 'lucide-react';
import {
  diffSkillLedgerEntry,
  listSkillLedger,
  rollbackSkillLedgerEntry,
  scanAgentSkillGuard,
} from '../../../../lib/ipc/learningGovernance';
import {
  formatRelativeAge,
  type SkillGuardReport,
  type SkillLedgerDiff,
  type SkillLedgerEntry,
} from '../types';
import './governance.css';

function formatErr(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim()) return err.message;
  if (typeof err === 'string' && err.trim()) return err;
  if (typeof err === 'object' && err !== null && 'message' in err) {
    const msg = (err as { message?: unknown }).message;
    if (typeof msg === 'string' && msg.trim()) return msg;
  }
  return fallback;
}

function renderUnifiedDiff(diffText: string): React.ReactNode {
  return diffText.split(/\r?\n/).map((line, idx) => {
    let cls = '';
    if (line.startsWith('+') && !line.startsWith('+++')) {
      cls = 'gov-diff__line--add';
    } else if (line.startsWith('-') && !line.startsWith('---')) {
      cls = 'gov-diff__line--del';
    } else if (line.startsWith('@@') || line.startsWith('---') || line.startsWith('+++')) {
      cls = 'gov-diff__line--meta';
    }
    return (
      <div key={`${idx}-${line.slice(0, 12)}`} className={cls}>
        {line || ' '}
      </div>
    );
  });
}

export const SkillLedgerDrawer: React.FC<{
  agentId: string;
  skillId: string | null;
  onClose: () => void;
  onRolledBack?: () => void;
}> = ({ agentId, skillId, onClose, onRolledBack }) => {
  const [entries, setEntries] = useState<SkillLedgerEntry[]>([]);
  const [selectedEntryId, setSelectedEntryId] = useState<string | null>(null);
  const [diff, setDiff] = useState<SkillLedgerDiff | null>(null);
  const [guardReport, setGuardReport] = useState<SkillGuardReport | null>(null);
  const [loadingList, setLoadingList] = useState<boolean>(false);
  const [loadingDiff, setLoadingDiff] = useState<boolean>(false);
  const [rollingBack, setRollingBack] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [guardError, setGuardError] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  const inspectEntry = useCallback(
    async (entryId: string, activeSkillId: string) => {
      setSelectedEntryId(entryId);
      setLoadingDiff(true);
      setError(null);
      setGuardError(null);
      setGuardReport(null);
      try {
        const diffRes = await diffSkillLedgerEntry(agentId, entryId);
        setDiff(diffRes);
        try {
          const guardRes = await scanAgentSkillGuard(activeSkillId, diffRes.after);
          setGuardReport(guardRes);
        } catch (gErr) {
          const gMsg = formatErr(gErr, 'Could not run security scan on snapshot.');
          console.error('[SkillLedgerDrawer] Guard scan failed:', gErr);
          setGuardError(gMsg);
        }
      } catch (err) {
        const msg = formatErr(err, 'Could not load ledger entry diff.');
        console.error('[SkillLedgerDrawer] Diff load failed:', err);
        setError(msg);
      } finally {
        setLoadingDiff(false);
      }
    },
    [agentId],
  );

  const loadLedger = useCallback(async () => {
    if (!skillId || !agentId.trim()) return;
    setLoadingList(true);
    setError(null);
    try {
      const res = await listSkillLedger(agentId, skillId, 50);
      const nextEntries = res.entries ?? [];
      setEntries(nextEntries);
      if (nextEntries.length > 0) {
        await inspectEntry(nextEntries[0].entryId, skillId);
      } else {
        setSelectedEntryId(null);
        setDiff(null);
        setGuardReport(null);
      }
    } catch (err) {
      const msg = formatErr(err, 'Could not load skill ledger history.');
      console.error('[SkillLedgerDrawer] Failed to list skill ledger:', err);
      setError(msg);
    } finally {
      setLoadingList(false);
    }
  }, [agentId, skillId, inspectEntry]);

  useEffect(() => {
    if (!skillId) {
      setEntries([]);
      setSelectedEntryId(null);
      setDiff(null);
      setGuardReport(null);
      setError(null);
      setGuardError(null);
      setStatusNotice(null);
      return;
    }
    void loadLedger();
  }, [skillId, loadLedger]);

  useEffect(() => {
    if (!skillId) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [skillId, onClose]);

  if (skillId === null) {
    return null;
  }

  const handleRollback = async (
    entry: SkillLedgerEntry,
    mode: 'revert_entry_change' | 'restore_entry_snapshot',
  ) => {
    setRollingBack(true);
    setError(null);
    setStatusNotice(null);
    try {
      await rollbackSkillLedgerEntry(agentId, entry.entryId, mode);
      setStatusNotice(`Rolled back ${skillId} (${entry.newHash.slice(0, 10)}).`);
      await loadLedger();
      onRolledBack?.();
    } catch (err) {
      const msg = formatErr(err, 'Rollback failed.');
      console.error('[SkillLedgerDrawer] Rollback failed:', err);
      setError(msg);
    } finally {
      setRollingBack(false);
    }
  };

  const selectedEntry = entries.find((e) => e.entryId === selectedEntryId) ?? null;

  return (
    <div
      className="gov-ledger__backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="gov-ledger__drawer"
        role="dialog"
        aria-modal="true"
        aria-label={`Skill Ledger for ${skillId}`}
      >
        <div className="gov-header">
          <div className="gov-header__title-group">
            <History size={15} aria-hidden="true" />
            <h3 className="gov-header__title">Skill Ledger</h3>
            <span className="gov-badge gov-badge--accent gov-mono">{skillId}</span>
          </div>
          <div className="gov-header__actions">
            <button
              type="button"
              className="gov-btn-sm"
              aria-label="Refresh skill ledger"
              disabled={loadingList || rollingBack}
              onClick={() => void loadLedger()}
            >
              <RefreshCw size={12} aria-hidden="true" />
              Refresh
            </button>
            <button
              type="button"
              className="gov-btn-sm"
              aria-label="Close ledger drawer"
              onClick={onClose}
            >
              <X size={13} aria-hidden="true" />
              Close
            </button>
          </div>
        </div>

        {error ? (
          <div className="gov-alert gov-alert--error" role="alert">
            <span className="gov-alert__msg">{error}</span>
            <div className="gov-header__actions">
              <button type="button" className="gov-btn-xs" onClick={() => void loadLedger()}>
                Retry
              </button>
              <button type="button" className="gov-btn-xs" onClick={() => setError(null)}>
                Dismiss
              </button>
            </div>
          </div>
        ) : null}

        {statusNotice ? (
          <div className="gov-alert gov-alert--clean" role="status">
            <span className="gov-alert__msg">{statusNotice}</span>
            <button type="button" className="gov-btn-xs" onClick={() => setStatusNotice(null)}>
              Dismiss
            </button>
          </div>
        ) : null}

        {loadingList && entries.length === 0 ? (
          <p className="gov-muted">Loading SHA-256 skill ledger...</p>
        ) : null}

        {!loadingList && entries.length === 0 ? (
          <p className="gov-muted">No recorded ledger revisions for this skill yet.</p>
        ) : null}

        {entries.length > 0 ? (
          <ul className="gov-ledger__entries" aria-label="Skill SHA-256 history">
            {entries.map((entry) => {
              const active = entry.entryId === selectedEntryId;
              return (
                <li key={entry.entryId}>
                  <button
                    type="button"
                    className={`gov-ledger__entry-btn${active ? ' gov-ledger__entry-btn--active' : ''}`}
                    onClick={() => void inspectEntry(entry.entryId, skillId)}
                  >
                    <div className="gov-ledger__entry-head">
                      <span className="gov-pending__meta">
                        <span className="gov-badge gov-badge--accent">{entry.op}</span>
                        <span className="gov-badge">{entry.actor}</span>
                        <span className="gov-badge gov-mono" title={entry.newHash}>
                          sha256:{entry.newHash.slice(0, 12)}
                        </span>
                      </span>
                      <span className="gov-muted">{formatRelativeAge(entry.timestampMs)}</span>
                    </div>
                    <span className="gov-muted">
                      {entry.reason || entry.diffSummary || 'Skill revision recorded'}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        ) : null}

        {loadingDiff ? <p className="gov-muted">Loading diff and guard report...</p> : null}

        {diff && selectedEntry ? (
          <div className="gov-ledger__diff-box">
            <div className="gov-header">
              <div className="gov-header__title-group">
                <strong className="gov-header__title">Revision Diff</strong>
                <span className="gov-badge gov-mono">
                  {diff.entry.prevHash ? `${diff.entry.prevHash.slice(0, 8)} → ` : 'init → '}
                  {diff.entry.newHash.slice(0, 8)}
                </span>
              </div>
              <div className="gov-header__actions">
                <button
                  type="button"
                  className="gov-btn-sm gov-btn--danger"
                  disabled={rollingBack}
                  onClick={() =>
                    void handleRollback(
                      selectedEntry,
                      selectedEntry.prevHash ? 'revert_entry_change' : 'restore_entry_snapshot',
                    )
                  }
                >
                  <RotateCcw size={12} aria-hidden="true" />
                  {rollingBack ? 'Rolling back...' : 'Rollback'}
                </button>
                {selectedEntry.prevHash ? (
                  <button
                    type="button"
                    className="gov-btn-sm"
                    disabled={rollingBack}
                    onClick={() => void handleRollback(selectedEntry, 'restore_entry_snapshot')}
                  >
                    Restore Snapshot
                  </button>
                ) : null}
              </div>
            </div>

            {guardError ? (
              <div className="gov-alert gov-alert--warn" role="alert">
                <span className="gov-alert__msg">{guardError}</span>
              </div>
            ) : null}

            {guardReport ? (
              <div
                className={`gov-alert ${
                  guardReport.blocked || guardReport.findings.length > 0
                    ? 'gov-alert--error'
                    : guardReport.warnings.length > 0 || guardReport.redacted || guardReport.strippedInvisibleChars > 0
                      ? 'gov-alert--warn'
                      : 'gov-alert--clean'
                }`}
                aria-label="Skill guard scan status"
              >
                <span className="gov-alert__msg">
                  {guardReport.blocked || guardReport.findings.length > 0 ? (
                    <>
                      <ShieldAlert size={13} aria-hidden="true" />
                      Guard blocked ({guardReport.findings.length} finding
                      {guardReport.findings.length === 1 ? '' : 's'})
                    </>
                  ) : guardReport.warnings.length > 0 ? (
                    <>
                      <AlertTriangle size={13} aria-hidden="true" />
                      {guardReport.warnings.length} guard warning
                      {guardReport.warnings.length === 1 ? '' : 's'}
                    </>
                  ) : (
                    <>
                      <ShieldCheck size={13} aria-hidden="true" />
                      Skill guard clean
                    </>
                  )}
                </span>
              </div>
            ) : null}

            {guardReport && (guardReport.findings.length > 0 || guardReport.warnings.length > 0) ? (
              <ul className="gov-graph__meta-list" aria-label="Skill guard findings">
                {guardReport.findings.map((finding, idx) => (
                  <li key={`f-${finding.code}-${idx}`}>
                    [BLOCK · {finding.code}] {finding.message}
                  </li>
                ))}
                {guardReport.warnings.map((warn, idx) => (
                  <li key={`w-${warn.code}-${idx}`}>
                    [WARN · {warn.code}] {warn.message}
                  </li>
                ))}
              </ul>
            ) : null}

            <pre className="gov-diff" aria-label="Ledger unified diff">
              {diff.unifiedDiff
                ? renderUnifiedDiff(diff.unifiedDiff)
                : diff.after || '(Empty snapshot)'}
            </pre>
          </div>
        ) : null}
      </div>
    </div>
  );
};
