import React, { useMemo, useState } from 'react';
import { Pencil, Play, Plus, Trash2, X, Zap } from 'lucide-react';
import {
  addQuickCommand,
  deleteQuickCommand,
  listQuickCommands,
  loadQuickCommandsState,
  saveQuickCommandsState,
  updateQuickCommand,
  type QuickCommand,
  type QuickCommandKind,
  type QuickCommandScope,
  type QuickCommandsState,
} from '../../lib/terminalUx/quickCommandsStore';
import './terminal-ux.css';

export interface QuickCommandsPopoverProps {
  open: boolean;
  workspaceId?: string | null;
  state?: QuickCommandsState;
  initialState?: QuickCommandsState;
  onStateChange?: (next: QuickCommandsState) => void;
  onRunCommand: (command: QuickCommand) => void;
  onClose: () => void;
}

interface DraftState {
  id: string | null;
  title: string;
  body: string;
  kind: QuickCommandKind;
  tags: string;
  executeOnRun: boolean;
}

function emptyDraft(): DraftState {
  return { id: null, title: '', body: '', kind: 'command', tags: '', executeOnRun: true };
}

export const QuickCommandsPopover: React.FC<QuickCommandsPopoverProps> = ({
  open,
  workspaceId,
  state: controlledState,
  initialState,
  onStateChange,
  onRunCommand,
  onClose,
}) => {
  const [internalState, setInternalState] = useState<QuickCommandsState>(
    () => initialState ?? loadQuickCommandsState(),
  );
  const [activeTab, setActiveTab] = useState<QuickCommandScope>('global');
  const [query, setQuery] = useState('');
  const [draft, setDraft] = useState<DraftState | null>(null);
  const [error, setError] = useState<string | null>(null);

  const currentState = controlledState ?? internalState;

  const commitState = (next: QuickCommandsState) => {
    if (controlledState === undefined) {
      setInternalState(next);
      saveQuickCommandsState(next);
    }
    onStateChange?.(next);
  };

  const visibleCommands = useMemo(
    () =>
      listQuickCommands(currentState, {
        scope: activeTab,
        workspaceId,
        query,
      }),
    [activeTab, currentState, query, workspaceId],
  );

  if (!open) return null;

  const canAddInCurrentTab = activeTab === 'global' || Boolean(workspaceId);

  const startCreate = () => {
    setError(null);
    setDraft(emptyDraft());
  };

  const startEdit = (cmd: QuickCommand) => {
    setError(null);
    setDraft({
      id: cmd.id,
      title: cmd.title,
      body: cmd.body,
      kind: cmd.kind,
      tags: cmd.tags.join(', '),
      executeOnRun: cmd.executeOnRun,
    });
  };

  const handleSave = (event: React.FormEvent) => {
    event.preventDefault();
    if (!draft) return;

    const tags = draft.tags
      .split(',')
      .map((tag) => tag.trim())
      .filter(Boolean);

    try {
      if (draft.id) {
        const result = updateQuickCommand(
          currentState,
          draft.id,
          {
            title: draft.title,
            body: draft.body,
            kind: draft.kind,
            tags,
            executeOnRun: draft.executeOnRun,
          },
          workspaceId,
        );
        commitState(result.state);
      } else {
        const result = addQuickCommand(currentState, {
          title: draft.title,
          body: draft.body,
          kind: draft.kind,
          scope: activeTab,
          workspaceId: activeTab === 'workspace' ? workspaceId ?? undefined : undefined,
          tags,
          executeOnRun: draft.executeOnRun,
        });
        commitState(result.state);
      }
      setDraft(null);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save quick command.');
    }
  };

  const handleDelete = (cmd: QuickCommand) => {
    const result = deleteQuickCommand(currentState, cmd.id, workspaceId);
    if (result.removed) commitState(result.state);
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      if (draft) {
        setDraft(null);
        setError(null);
      } else {
        onClose();
      }
    }
  };

  return (
    <div
      role="dialog"
      aria-label="Quick Commands"
      className="term-ux-qc"
      onKeyDown={handleKeyDown}
    >
      <div className="term-ux-qc__header">
        <span className="term-ux-qc__title">
          <Zap size={14} aria-hidden="true" />
          Quick Commands
        </span>
        <div className="term-ux-qc__header-actions">
          {!draft ? (
            <button
              type="button"
              className="term-ux-btn term-ux-btn--compact"
              disabled={!canAddInCurrentTab}
              onClick={startCreate}
            >
              <Plus size={13} aria-hidden="true" />
              Add
            </button>
          ) : null}
          <button
            type="button"
            className="term-ux-icon-btn"
            aria-label="Close Quick Commands"
            onClick={onClose}
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className="term-ux-qc__controls">
        <div role="tablist" aria-label="Command scope" className="term-ux-qc__tabs">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'global'}
            className="term-ux-qc__tab"
            onClick={() => {
              setActiveTab('global');
              setDraft(null);
              setError(null);
            }}
          >
            Global
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'workspace'}
            className="term-ux-qc__tab"
            onClick={() => {
              setActiveTab('workspace');
              setDraft(null);
              setError(null);
            }}
          >
            Workspace
          </button>
        </div>

        {!draft ? (
          <input
            type="search"
            className="term-ux-qc__search"
            aria-label="Search quick commands"
            placeholder="Filter commands or prompts..."
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        ) : null}
      </div>

      {draft ? (
        <form className="term-ux-qc__form" onSubmit={handleSave}>
          <label className="term-ux-qc__label">
            Title
            <input
              type="text"
              className="term-ux-qc__input"
              aria-label="Command title"
              value={draft.title}
              onChange={(event) => setDraft({ ...draft, title: event.target.value })}
              placeholder="Run unit tests"
              autoFocus
            />
          </label>
          <label className="term-ux-qc__label">
            Type
            <select
              className="term-ux-qc__select"
              aria-label="Command type"
              value={draft.kind}
              onChange={(event) =>
                setDraft({ ...draft, kind: event.target.value as QuickCommandKind })
              }
            >
              <option value="command">Shell command</option>
              <option value="prompt">Agent prompt</option>
            </select>
          </label>
          <label className="term-ux-qc__label">
            Body
            <textarea
              className="term-ux-qc__textarea"
              aria-label="Command body"
              value={draft.body}
              onChange={(event) => setDraft({ ...draft, body: event.target.value })}
              placeholder={draft.kind === 'command' ? 'npm test' : 'Explain the failure above...'}
            />
          </label>
          <label className="term-ux-qc__label">
            Tags (comma-separated)
            <input
              type="text"
              className="term-ux-qc__input"
              aria-label="Command tags"
              value={draft.tags}
              onChange={(event) => setDraft({ ...draft, tags: event.target.value })}
              placeholder="git, test"
            />
          </label>
          <label className="term-ux-qc__checkbox">
            <input
              type="checkbox"
              checked={draft.executeOnRun}
              onChange={(event) => setDraft({ ...draft, executeOnRun: event.target.checked })}
            />
            Execute immediately on run
          </label>
          {error ? (
            <p role="alert" className="term-ux-qc__error">
              {error}
            </p>
          ) : null}
          <div className="term-ux-qc__form-footer">
            <button
              type="button"
              className="term-ux-btn term-ux-btn--compact"
              onClick={() => {
                setDraft(null);
                setError(null);
              }}
            >
              Cancel
            </button>
            <button type="submit" className="term-ux-btn term-ux-btn--primary term-ux-btn--compact">
              {draft.id ? 'Save Changes' : 'Create'}
            </button>
          </div>
        </form>
      ) : (
        <div className="term-ux-qc__list">
          {activeTab === 'workspace' && !workspaceId ? (
            <div className="term-ux-qc__empty">
              Select a workspace to manage workspace-scoped commands.
            </div>
          ) : visibleCommands.length === 0 ? (
            <div className="term-ux-qc__empty">
              {query.trim() ? 'No matching quick commands.' : 'No quick commands in this scope yet.'}
            </div>
          ) : (
            visibleCommands.map((cmd) => (
              <div key={cmd.id} className="term-ux-qc__row">
                <div className="term-ux-qc__row-main">
                  <div className="term-ux-qc__row-head">
                    <span className="term-ux-qc__row-title">{cmd.title}</span>
                    <span
                      className={`term-ux-qc__badge${cmd.kind === 'prompt' ? ' term-ux-qc__badge--prompt' : ''}`}
                    >
                      {cmd.kind}
                    </span>
                  </div>
                  <p className="term-ux-qc__preview">{cmd.body}</p>
                </div>
                <div className="term-ux-qc__row-actions">
                  <button
                    type="button"
                    className="term-ux-icon-btn"
                    aria-label={`Run ${cmd.title}`}
                    title={`Run ${cmd.title}`}
                    onClick={() => onRunCommand(cmd)}
                  >
                    <Play size={13} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="term-ux-icon-btn"
                    aria-label={`Edit ${cmd.title}`}
                    title={`Edit ${cmd.title}`}
                    onClick={() => startEdit(cmd)}
                  >
                    <Pencil size={13} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="term-ux-icon-btn term-ux-icon-btn--danger"
                    aria-label={`Delete ${cmd.title}`}
                    title={`Delete ${cmd.title}`}
                    onClick={() => handleDelete(cmd)}
                  >
                    <Trash2 size={13} aria-hidden="true" />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
};
