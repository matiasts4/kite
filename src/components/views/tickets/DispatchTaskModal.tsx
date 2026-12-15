import React, { useState, useMemo } from 'react';
import { Sheet } from '../../ui/Sheet';
import { SelectMenu } from '../../ui/SelectMenu';
import { TicketIssue } from './types';
import { AgentProfile, Workspace } from '../../../types';
import { invokeCommand } from '../../../lib/ipc';
import { useMessages } from '../../../lib/i18n';
import { ticketsPromptsWorkspacesMessages } from '../../../lib/i18n/messages/ticketsPromptsWorkspaces';

export interface DispatchTaskModalProps {
  issue: TicketIssue;
  agents: AgentProfile[];
  workspaces: Workspace[];
  selectedWorkspaceId: string | null;
  onClose: () => void;
  onDispatched: (taskId: string, agentName: string) => void;
}

const SAME_AGENT_ID = 'same';

function supportsTaskExecution(engine?: string): boolean {
  return engine === 'claude-code' || engine === 'codex';
}

export const DispatchTaskModal: React.FC<DispatchTaskModalProps> = ({
  issue,
  agents,
  workspaces,
  selectedWorkspaceId,
  onClose,
  onDispatched,
}) => {
  const { t } = useMessages(ticketsPromptsWorkspacesMessages);
  const eligibleAgents = useMemo(
    () => agents.filter((a) => supportsTaskExecution(a.engine)),
    [agents]
  );

  const eligibleWorkspaces = useMemo(
    () => workspaces.filter((w) => !(w as any).ssh && w.available !== false),
    [workspaces]
  );

  const [agentId, setAgentId] = useState<string>(() => eligibleAgents[0]?.id ?? '');
  const [reviewerId, setReviewerId] = useState<string>(SAME_AGENT_ID);
  const [workspaceId, setWorkspaceId] = useState<string>(() => {
    const match = eligibleWorkspaces.find((w) => w.id === selectedWorkspaceId);
    return match?.id ?? eligibleWorkspaces[0]?.id ?? '';
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selectedAgent = eligibleAgents.find((a) => a.id === agentId) ?? null;
  const selectedReviewer =
    reviewerId === SAME_AGENT_ID
      ? null
      : eligibleAgents.find((a) => a.id === reviewerId) ?? null;
  const selectedWorkspace =
    eligibleWorkspaces.find((w) => w.id === workspaceId) ?? null;

  const agentRows = eligibleAgents.map((a) => ({
    id: a.id,
    title: a.name,
    engine: a.engine,
  }));

  const reviewerRows = [
    {
      id: SAME_AGENT_ID,
      title: selectedAgent
        ? t('ticketsDispatchSameAgentNamed', { name: selectedAgent.name })
        : t('ticketsDispatchSameAgent'),
    },
    ...eligibleAgents
      .filter((a) => a.id !== agentId)
      .map((a) => ({
        id: a.id,
        title: a.name,
        engine: a.engine,
      })),
  ];

  const workspaceRows = eligibleWorkspaces.map((w) => ({
    id: w.id,
    title: w.displayName,
  }));

  const blockerNote =
    eligibleAgents.length === 0
      ? t('ticketsDispatchNoAgentBlocker')
      : eligibleWorkspaces.length === 0
        ? t('ticketsDispatchNoWorkspaceBlocker')
        : null;

  const handleDispatch = async () => {
    if (busy || blockerNote !== null || !selectedAgent || !selectedWorkspace) return;
    setBusy(true);
    setError(null);

    const selection = {
      workspaceId: selectedWorkspace.id,
      agentId: selectedAgent.id,
      ...(selectedReviewer ? { reviewerId: selectedReviewer.id } : {}),
    };

    try {
      await invokeCommand('task_validate_selection', selection);
      await invokeCommand('task_execute', {
        ...selection,
        taskId: issue.id,
        receipt: `gui-${crypto.randomUUID()}`,
        newProject: false,
      });
      onDispatched(issue.id, selectedAgent.name);
    } catch (err: any) {
      const msg =
        err?.message && typeof err.message === 'string' && err.message.length <= 500
          ? err.message
          : t('ticketsDispatchErrorFallback', { id: issue.id });
      setError(msg);
      setBusy(false);
    }
  };

  return (
    <Sheet
      open={true}
      onCancel={() => {
        if (!busy) onClose();
      }}
      title={t('ticketsDispatchTitle', { id: issue.id })}
      description={t('ticketsDispatchDescription')}
      size="compact"
      className="ticket-sheet"
      primary={{
        label: t('ticketsDispatchButton'),
        onClick: () => void handleDispatch(),
        disabled: blockerNote !== null || !selectedAgent || !selectedWorkspace,
        loading: busy,
      }}
      secondary={{
        label: t('commonCancel'),
        onClick: onClose,
        disabled: busy,
      }}
    >
      <div className="task-dispatch">
        <p className="task-dispatch__task" title={issue.title}>
          {issue.title || t('untitledTask')}
        </p>

        {blockerNote === null ? (
          <>
            <div className="task-dispatch__field">
              <span className="task-dispatch__label">{t('ticketsAgentLabel')}</span>
              <SelectMenu
                disabled={busy}
                label={t('ticketsAgentLabel')}
                panelTitle={t('ticketsAgentLabel')}
                rows={agentRows}
                searchable={agentRows.length > 8}
                triggerEngine={selectedAgent?.engine}
                triggerLabel={selectedAgent?.name}
                value={agentId}
                onSelect={(id) => {
                  setAgentId(id);
                  if (id === reviewerId) setReviewerId(SAME_AGENT_ID);
                }}
              />
            </div>

            <div className="task-dispatch__field">
              <span className="task-dispatch__label">{t('ticketsDispatchReviewerLabel')}</span>
              <SelectMenu
                disabled={busy}
                label={t('ticketsDispatchReviewerLabel')}
                panelTitle={t('ticketsDispatchReviewerLabel')}
                rows={reviewerRows}
                triggerEngine={(selectedReviewer ?? selectedAgent)?.engine}
                triggerLabel={selectedReviewer?.name ?? reviewerRows[0]?.title}
                value={reviewerId}
                onSelect={setReviewerId}
              />
            </div>

            <div className="task-dispatch__field">
              <span className="task-dispatch__label">{t('ticketsDispatchFolderLabel')}</span>
              <SelectMenu
                disabled={busy}
                label={t('ticketsDispatchFolderLabel')}
                panelTitle={t('ticketsDispatchFolderLabel')}
                rows={workspaceRows}
                searchable={workspaceRows.length > 8}
                triggerLabel={selectedWorkspace?.displayName}
                value={workspaceId}
                onSelect={setWorkspaceId}
              />
            </div>

            <p className="task-dispatch__note">
              {t('ticketsDispatchGitNote')}
            </p>
          </>
        ) : (
          <p className="task-dispatch__note" role="status">
            {blockerNote}
          </p>
        )}

        {error !== null ? (
          <p className="task-dispatch__error" role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </Sheet>
  );
};
