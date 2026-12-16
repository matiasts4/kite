import React, { useState } from 'react';
import { loadAgentMind, writeAgentMemory } from '../../../lib/ipc/agents';
import { reviewAgentLearning } from '../../../lib/ipc/agentLearning';
import type { ReflectionCandidate } from './types';
import { useMessages } from '../../../lib/i18n';
import { chatViewCoreMessages } from '../../../lib/i18n/messages/chatViewCore';

export interface AgentReflectionCardProps {
  candidate: ReflectionCandidate;
  onDismiss: () => void;
}

export const AgentReflectionCard: React.FC<AgentReflectionCardProps> = ({
  candidate,
  onDismiss,
}) => {
  const { t } = useMessages(chatViewCoreMessages);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSave = async () => {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      if (candidate.learningId) {
        await reviewAgentLearning({
          agentId: candidate.agentId,
          learningId: candidate.learningId,
          action: 'approve',
          confirmedByBuilder: true,
        });
        window.dispatchEvent(
          new CustomEvent('kite:agent-learning-updated', {
            detail: {
              agentId: candidate.agentId,
              learningId: candidate.learningId,
              action: 'approve',
            },
          }),
        );
      } else {
        const mind = await loadAgentMind(candidate.agentId);
        const existing = mind.memory?.trimEnd() ?? '';
        const nextText = existing
          ? existing.includes(candidate.note.trim())
            ? existing
            : `${existing}\n${candidate.note}\n`
          : `${candidate.note}\n`;
        await writeAgentMemory(
          candidate.agentId,
          'memory',
          nextText,
          'structured',
          mind.memoryRevision ?? null,
          true
        );
      }
      onDismiss();
    } catch (err: unknown) {
      console.warn('[AgentReflectionCard] Failed to save learning:', err);
      setError(err instanceof Error ? err.message : t('reflectionSaveError'));
    } finally {
      setSaving(false);
    }
  };

  const handleDismiss = async () => {
    if (saving) return;
    if (!candidate.learningId) {
      onDismiss();
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await reviewAgentLearning({
        agentId: candidate.agentId,
        learningId: candidate.learningId,
        action: 'dismiss',
        confirmedByBuilder: true,
      });
      window.dispatchEvent(
        new CustomEvent('kite:agent-learning-updated', {
          detail: {
            agentId: candidate.agentId,
            learningId: candidate.learningId,
            action: 'dismiss',
          },
        }),
      );
      onDismiss();
    } catch (err: unknown) {
      console.warn('[AgentReflectionCard] Failed to dismiss learning:', err);
      setError(err instanceof Error ? err.message : t('reflectionDismissError'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="mt-3 flex flex-col gap-2 rounded-card border border-[var(--block-stroke)] bg-[var(--surface-elevated)] p-3 text-sm shadow-sm"
      role="region"
      aria-label={t('reflectionRegionAria')}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="font-medium text-[var(--text-primary)]">
            {t('reflectionSaveQuestion')}
          </div>
          <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
            {candidate.summary || candidate.note}
          </p>
          {(candidate.category || candidate.sourceKind) && (
            <p className="mt-1 text-xs text-[var(--text-secondary)]">
              {[candidate.category, candidate.sourceKind === 'prompt' ? t('reflectionFromPrompt') : candidate.sourceKind]
                .filter(Boolean)
                .join(' · ')}
            </p>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            className="secondary-button action-button--row h-7 rounded-control px-2.5 text-xs"
            disabled={saving}
            onClick={() => void handleDismiss()}
          >
            {t('dismiss')}
          </button>
          <button
            type="button"
            className="primary-button action-button--row h-7 rounded-control px-2.5 text-xs"
            disabled={saving}
            onClick={() => void handleSave()}
          >
            {saving ? t('saving') : t('saveToMemory')}
          </button>
        </div>
      </div>
      {error && (
        <p className="text-xs text-[var(--danger-ink,var(--status-failed))]" role="alert">
          {error}
        </p>
      )}
    </div>
  );
};
