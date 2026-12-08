import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Copy, FileJson } from 'lucide-react';
import { useMessages } from '../../../lib/i18n';
import { subagentsCampaignsMessages } from '../../../lib/i18n/messages/subagentsCampaigns';
import type { SwarmState } from '../../../types';
import './swarm-members-graph-raw.css';

export type SwarmRawArtifactKey = 'members' | 'board' | 'view';

export interface SwarmRawTabProps {
  swarmState: SwarmState;
}

const ARTIFACT_LABELS: Array<{ key: SwarmRawArtifactKey; label: string }> = [
  { key: 'members', label: 'members.json' },
  { key: 'board', label: 'board.jsonl' },
  { key: 'view', label: 'view.json' },
];

export const SwarmRawTab: React.FC<SwarmRawTabProps> = ({ swarmState }) => {
  const { t } = useMessages(subagentsCampaignsMessages);
  const [selectedArtifact, setSelectedArtifact] = useState<SwarmRawArtifactKey>('members');
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const rawText = useMemo(() => {
    if (selectedArtifact === 'members') {
      return JSON.stringify(swarmState.members ?? [], null, 2);
    }
    if (selectedArtifact === 'board') {
      const posts = swarmState.posts ?? [];
      if (posts.length === 0) return '';
      return posts.map((post) => JSON.stringify(post)).join('\n');
    }
    if (!swarmState.viewJson) {
      return '{}';
    }
    return JSON.stringify(swarmState.viewJson, null, 2);
  }, [selectedArtifact, swarmState.members, swarmState.posts, swarmState.viewJson]);

  const stats = useMemo(() => {
    const lineCount = rawText ? rawText.split('\n').length : 0;
    const byteCount = new TextEncoder().encode(rawText).length;
    const sizeLabel =
      byteCount >= 1024 ? `${(byteCount / 1024).toFixed(1)} KB` : `${byteCount} B`;
    return `${lineCount} ${lineCount === 1 ? t('lineSingular') : t('linePlural')} · ${sizeLabel}`;
  }, [rawText, t]);

  const handleCopy = async () => {
    setCopyError(null);
    try {
      if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
        throw new Error(t('clipboardUnavailable'));
      }
      await navigator.clipboard.writeText(rawText);
      setCopied(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopied(false);
      }, 1800);
    } catch (err) {
      console.warn('[SwarmRawTab] Failed to copy raw swarm artifact:', err);
      setCopyError(err instanceof Error ? err.message : t('errCopyRawArtifact'));
    }
  };

  return (
    <div className="swarm-board__scroll swarm-raw" data-testid="swarm-raw-tab">
      <div className="swarm-raw__toolbar">
        <div
          className="swarm-raw__file-tabs"
          role="tablist"
          aria-label={t('swarmRawFilesAria')}
        >
          {ARTIFACT_LABELS.map((item) => {
            const active = selectedArtifact === item.key;
            return (
              <button
                key={item.key}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`swarm-raw-tab-${item.key}`}
                className={`swarm-raw__file-tab${active ? ' swarm-raw__file-tab--active' : ''}`}
                onClick={() => {
                  setSelectedArtifact(item.key);
                  setCopied(false);
                  setCopyError(null);
                }}
              >
                <FileJson size={11} strokeWidth={1.75} aria-hidden="true" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>

        <div className="swarm-raw__actions">
          <span className="swarm-post-card__time">{stats}</span>
          <button
            type="button"
            className="swarm-raw__copy-btn"
            data-testid="swarm-raw-copy"
            aria-label={t('copyArtifactAria', {
              label: ARTIFACT_LABELS.find((a) => a.key === selectedArtifact)?.label ?? 'artifact',
            })}
            onClick={() => void handleCopy()}
          >
            {copied ? (
              <>
                <Check size={12} strokeWidth={2} aria-hidden="true" />
                <span>{t('copiedLabel')}</span>
              </>
            ) : (
              <>
                <Copy size={12} strokeWidth={1.75} aria-hidden="true" />
                <span>{t('copyLabel')}</span>
              </>
            )}
          </button>
        </div>
      </div>

      {copyError && (
        <div className="subagent-inspector__error" role="alert">
          {copyError}
        </div>
      )}

      {selectedArtifact === 'board' && rawText.length === 0 ? (
        <div className="subagent-inspector__empty" data-testid="swarm-raw-content">
          <strong>{t('boardJsonlEmptyTitle')}</strong>
          <span>{t('boardJsonlEmptyBody')}</span>
        </div>
      ) : (
        <pre className="swarm-raw__pre" data-testid="swarm-raw-content">
          <code>{rawText}</code>
        </pre>
      )}
    </div>
  );
};
