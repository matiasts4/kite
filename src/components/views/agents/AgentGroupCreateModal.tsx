import React, { useEffect, useState } from 'react';
import type { AgentProfile } from '../../../types';
import { AgentAvatar } from '../../AgentAvatar';
import { SelectMenu } from '../../ui/SelectMenu';
import { translate, useMessages } from '../../../lib/i18n';
import { agentShellHubMessages } from '../../../lib/i18n/messages/agentShellHub';
import {
  createAgentGroup,
  updateAgentGroup,
  type AgentGroupRoom,
} from '../../../lib/ipc/agentGroups';
import './agent-groups.css';

export interface AgentGroupCreateModalProps {
  isOpen: boolean;
  agents: AgentProfile[];
  workspaceId?: string | null;
  initialRoom?: AgentGroupRoom | null;
  onClose: () => void;
  onSaved?: (room: AgentGroupRoom) => void;
}

export const AgentGroupCreateModal: React.FC<AgentGroupCreateModalProps> = ({
  isOpen,
  agents,
  workspaceId = null,
  initialRoom = null,
  onClose,
  onSaved,
}) => {
  const { t } = useMessages(agentShellHubMessages);
  const isEdit = Boolean(initialRoom);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [replyMode, setReplyMode] = useState<'mentions' | 'all' | 'lead'>('mentions');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setName(initialRoom?.name ?? '');
    setDescription(initialRoom?.description ?? '');
    setSelectedIds(initialRoom?.memberAgentIds ?? []);
    setReplyMode(
      ((initialRoom as (AgentGroupRoom & { replyMode?: 'mentions' | 'all' | 'lead' }) | null)
        ?.replyMode) ?? 'mentions'
    );
    setError(null);
    setBusy(false);
  }, [isOpen, initialRoom]);

  if (!isOpen) return null;

  const toggleMember = (agentId: string) => {
    setError(null);
    setSelectedIds((prev) =>
      prev.includes(agentId) ? prev.filter((id) => id !== agentId) : [...prev, agentId]
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName) {
      setError(translate(agentShellHubMessages, 'groupModalNameRequired'));
      return;
    }
    const distinctIds = Array.from(new Set(selectedIds));
    if (distinctIds.length < 2) {
      setError(translate(agentShellHubMessages, 'groupModalMinMembers'));
      return;
    }

    setBusy(true);
    setError(null);
    try {
      const saved = initialRoom
        ? await updateAgentGroup({
            groupId: initialRoom.id,
            name: trimmedName,
            description: description.trim(),
            memberAgentIds: distinctIds,
            workspaceId: initialRoom.workspaceId ?? workspaceId,
            replyMode,
          } as Parameters<typeof updateAgentGroup>[0])
        : await createAgentGroup({
            name: trimmedName,
            description: description.trim(),
            memberAgentIds: distinctIds,
            workspaceId,
            replyMode,
          } as Parameters<typeof createAgentGroup>[0]);
      onSaved?.(saved);
      onClose();
    } catch (err: unknown) {
      setError(
        err instanceof Error
          ? err.message
          : translate(agentShellHubMessages, 'groupModalSaveError')
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="agent-group-modal__backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div
        className="agent-group-modal__dialog"
        role="dialog"
        aria-modal="true"
        aria-label={isEdit ? t('groupModalEditAria') : t('groupModalCreateAria')}
      >
        <div className="agent-group-modal__header">
          <div>
            <h2 className="agent-group-modal__title">
              {isEdit ? t('groupModalEditTitle') : t('groupModalCreateTitle')}
            </h2>
            <p className="agent-group-modal__subtitle">{t('groupModalSubtitle')}</p>
          </div>
          <button
            type="button"
            className="chrome-button"
            disabled={busy}
            onClick={onClose}
          >
            {t('close')}
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="agent-group-modal__field">
          <label className="agent-group-modal__field">
            <span className="agent-group-modal__label">{t('groupModalNameLabel')}</span>
            <input
              type="text"
              aria-label={t('groupModalNameLabel')}
              className="agent-group-modal__input"
              placeholder={t('groupModalNamePlaceholder')}
              value={name}
              onChange={(e) => {
                setName(e.currentTarget.value);
                setError(null);
              }}
            />
          </label>

          <label className="agent-group-modal__field">
            <span className="agent-group-modal__label">{t('groupModalDescLabel')}</span>
            <textarea
              aria-label={t('groupModalDescAria')}
              className="agent-group-modal__textarea"
              placeholder={t('groupModalDescPlaceholder')}
              value={description}
              onChange={(e) => setDescription(e.currentTarget.value)}
            />
          </label>

          <div className="agent-group-modal__field" data-testid="group-reply-mode-select">
            <SelectMenu
              label="Reply mode"
              value={replyMode}
              rows={[
                { id: 'mentions', title: 'mentions', detail: 'Only respond when @mentioned' },
                { id: 'all', title: 'all', detail: 'All room members reply to builder messages' },
                { id: 'lead', title: 'lead', detail: 'Lead agent routes unmentioned messages' },
              ]}
              onSelect={(id) => setReplyMode(id as 'mentions' | 'all' | 'lead')}
            />
          </div>

          <div className="agent-group-modal__field">
            <span className="agent-group-modal__label">
              {t('groupModalMembersLabel', { count: selectedIds.length })}
            </span>
            <div className="agent-group-modal__members" role="group" aria-label={t('groupModalMembersAria')}>
              {agents.map((agent) => {
                const checked = selectedIds.includes(agent.id);
                return (
                  <label
                    key={agent.id}
                    className={`agent-group-modal__member-option${
                      checked ? ' agent-group-modal__member-option--selected' : ''
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleMember(agent.id)}
                    />
                    <AgentAvatar
                      id={agent.id}
                      name={agent.name}
                      avatar={agent.avatar}
                      size={28}
                    />
                    <span className="agent-group-modal__member-name">{agent.name}</span>
                    <span className="agent-group-modal__member-engine">{agent.engine}</span>
                  </label>
                );
              })}
            </div>
            {selectedIds.length < 2 ? (
              <p className="agent-group-modal__hint">{t('groupModalMembersHint')}</p>
            ) : null}
          </div>

          {error ? (
            <p className="agent-group-modal__error" role="alert">
              {error}
            </p>
          ) : null}

          <div className="agent-group-modal__footer">
            <button
              type="button"
              className="chrome-button"
              disabled={busy}
              onClick={onClose}
            >
              {t('cancel')}
            </button>
            <button type="submit" className="primary-button" disabled={busy}>
              {busy
                ? t('groupModalSaving')
                : isEdit
                  ? t('groupModalSaveRoom')
                  : t('groupModalCreateRoom')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
