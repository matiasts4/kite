import React, { useEffect, useState } from 'react';
import type { AgentProfile } from '../../../types';
import { AgentAvatar } from '../../AgentAvatar';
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
  const isEdit = Boolean(initialRoom);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setName(initialRoom?.name ?? '');
    setDescription(initialRoom?.description ?? '');
    setSelectedIds(initialRoom?.memberAgentIds ?? []);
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
      setError('Enter a room name.');
      return;
    }
    const distinctIds = Array.from(new Set(selectedIds));
    if (distinctIds.length < 2) {
      setError('Select at least 2 member agents for a group room.');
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
          })
        : await createAgentGroup({
            name: trimmedName,
            description: description.trim(),
            memberAgentIds: distinctIds,
            workspaceId,
          });
      onSaved?.(saved);
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save group room.');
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
        aria-label={isEdit ? 'Edit Agent Group Room' : 'Create Agent Group Room'}
      >
        <div className="agent-group-modal__header">
          <div>
            <h2 className="agent-group-modal__title">
              {isEdit ? 'Edit group room' : 'Create group room'}
            </h2>
            <p className="agent-group-modal__subtitle">
              Combine two or more specialists into a shared room with @mention routing.
            </p>
          </div>
          <button
            type="button"
            className="chrome-button"
            disabled={busy}
            onClick={onClose}
          >
            Close
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="agent-group-modal__field">
          <label className="agent-group-modal__field">
            <span className="agent-group-modal__label">Room name</span>
            <input
              type="text"
              aria-label="Room name"
              className="agent-group-modal__input"
              placeholder="Release War Room"
              value={name}
              onChange={(e) => {
                setName(e.currentTarget.value);
                setError(null);
              }}
            />
          </label>

          <label className="agent-group-modal__field">
            <span className="agent-group-modal__label">Description (optional)</span>
            <textarea
              aria-label="Room description"
              className="agent-group-modal__textarea"
              placeholder="What these specialists collaborate on..."
              value={description}
              onChange={(e) => setDescription(e.currentTarget.value)}
            />
          </label>

          <div className="agent-group-modal__field">
            <span className="agent-group-modal__label">
              Member agents ({selectedIds.length} selected · minimum 2)
            </span>
            <div className="agent-group-modal__members" role="group" aria-label="Member agents">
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
                      size={20}
                    />
                    <span className="agent-group-modal__member-name">{agent.name}</span>
                    <span className="agent-group-modal__member-engine">{agent.engine}</span>
                  </label>
                );
              })}
            </div>
            {selectedIds.length < 2 ? (
              <p className="agent-group-modal__hint">
                Select at least 2 agents to enable group routing.
              </p>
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
              Cancel
            </button>
            <button type="submit" className="primary-button" disabled={busy}>
              {busy ? 'Saving...' : isEdit ? 'Save Room' : 'Create Room'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
