import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  Check,
  GitBranch,
  X,
} from 'lucide-react';
import { useRemoteNodes } from '../../../../hooks/useRemoteNodes';
import {
  transferThreadToRemoteNode,
  type RemoteNodeInfo,
  type RemoteThreadTransferResult,
} from '../../../../lib/ipc/remote';
import { openRemoteWorkspace } from '../../../../lib/remoteNodeNav';
import { useMessages } from '../../../../lib/i18n';
import { chatViewCoreMessages } from '../../../../lib/i18n/messages/chatViewCore';

export interface PortThreadPopoverProps {
  threadId: string;
  /** Optional node list passed by parent to avoid duplicate store subscriptions. */
  nodes?: RemoteNodeInfo[];
  /** Optional hook invoked right before opening the popover (e.g., to close sibling menus). */
  onBeforeOpen?: () => void;
}

const MISSING_REPO_RE =
  /clone on node|missing.*repo|repo.*missing|not.*cloned|workspace.*not found|no matching.*workspace/i;

function pickDefaultNodeId(nodes: RemoteNodeInfo[]): string | null {
  if (nodes.length === 0) return null;
  const connected = nodes.find((node) => node.status === 'connected');
  return connected?.id ?? nodes[0].id;
}

function formatNodeOs(node: RemoteNodeInfo, fallback: string): string {
  const raw = node.hostProfile?.os?.trim();
  return raw || fallback;
}

function getStatusToneClass(status: RemoteNodeInfo['status']): string {
  if (status === 'connected') return 'chat-port-popover__status-dot--connected';
  if (status === 'connecting' || status === 'reconnecting') {
    return 'chat-port-popover__status-dot--connecting';
  }
  if (status === 'error') return 'chat-port-popover__status-dot--error';
  return '';
}

const PortThreadPopoverView: React.FC<{
  threadId: string;
  nodes: RemoteNodeInfo[];
  onBeforeOpen?: () => void;
}> = ({ threadId, nodes, onBeforeOpen }) => {
  const { t } = useMessages(chatViewCoreMessages);
  const [isOpen, setIsOpen] = useState(false);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(() =>
    pickDefaultNodeId(nodes)
  );
  const [includeDirty, setIncludeDirty] = useState(true);
  const [worktree, setWorktree] = useState(true);
  const [portMode, setPortMode] = useState<'auto' | 'raw'>('auto');
  const [kickoffPrompt, setKickoffPrompt] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [result, setResult] = useState<RemoteThreadTransferResult | null>(null);

  const wrapRef = useRef<HTMLDivElement>(null);

  const activeNodeId = useMemo(() => {
    if (selectedNodeId && nodes.some((n) => n.id === selectedNodeId)) {
      return selectedNodeId;
    }
    return pickDefaultNodeId(nodes);
  }, [nodes, selectedNodeId]);

  const activeNode = useMemo(
    () => nodes.find((n) => n.id === activeNodeId) ?? null,
    [nodes, activeNodeId]
  );

  useEffect(() => {
    setResult(null);
    setErrorMessage(null);
  }, [threadId]);

  useEffect(() => {
    if (!isOpen) return;
    const handleGlobalMouseDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (wrapRef.current && !wrapRef.current.contains(target)) {
        setIsOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsOpen(false);
      }
    };
    window.addEventListener('mousedown', handleGlobalMouseDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('mousedown', handleGlobalMouseDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen]);

  if (nodes.length === 0 || !threadId.trim()) {
    return null;
  }

  const handleToggleOpen = (event: React.MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    setIsOpen((prev) => {
      const next = !prev;
      if (next) {
        onBeforeOpen?.();
        setErrorMessage(null);
      }
      return next;
    });
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!activeNodeId || submitting) return;
    setSubmitting(true);
    setErrorMessage(null);
    try {
      const trimmedPrompt = kickoffPrompt.trim();
      const res = await transferThreadToRemoteNode({
        nodeId: activeNodeId,
        threadId,
        includeDirty,
        worktree,
        portMode,
        ...(trimmedPrompt ? { kickoffPrompt: trimmedPrompt } : {}),
      });
      setResult(res);
    } catch (err) {
      const msg =
        err instanceof Error && err.message.trim()
          ? err.message.trim()
          : typeof err === 'string' && err.trim()
            ? err.trim()
            : t('portThreadErrorFallback');
      setErrorMessage(msg);
    } finally {
      setSubmitting(false);
    }
  };

  const handleOpenOnNode = () => {
    if (!result) return;
    openRemoteWorkspace({
      nodeId: result.nodeId || activeNodeId || '',
      workspaceId: result.workspaceId,
      threadId: result.remoteThreadId,
      tab: 'thread',
    });
    setIsOpen(false);
  };

  const isMissingRepoError = errorMessage !== null && MISSING_REPO_RE.test(errorMessage);
  const warnings = result?.portReport?.warnings ?? [];
  const deferredChecks = result?.portReport?.deferredChecks ?? [];

  return (
    <div className="chat-thread-header__menu-wrap" ref={wrapRef}>
      <button
        type="button"
        className={`chrome-button chat-thread-header__port-btn${
          isOpen ? ' chat-thread-header__port-btn--active' : ''
        }`}
        data-testid="port-thread-trigger"
        aria-label={t('portThreadAction')}
        aria-expanded={isOpen}
        aria-haspopup="dialog"
        title={t('portThreadTitle')}
        onClick={handleToggleOpen}
      >
        <ArrowUpRight size={12} aria-hidden="true" />
        <span className="chat-thread-header__port-btn-label">
          {t('portThreadAction')}
        </span>
      </button>

      {isOpen && (
        <div
          className="chat-thread-header__menu chat-thread-header__menu--right chat-thread-header__menu--port"
          role="dialog"
          aria-label={t('portThreadHeading')}
          data-testid="port-thread-popover"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="chat-port-popover__header">
            <span className="chat-port-popover__title">{t('portThreadHeading')}</span>
            <button
              type="button"
              className="chat-port-popover__close"
              aria-label={t('close')}
              onClick={() => setIsOpen(false)}
            >
              <X size={13} aria-hidden="true" />
            </button>
          </div>

          {result ? (
            <div className="chat-port-popover__result" data-testid="port-thread-result">
              <div className="chat-port-popover__result-card">
                <div className="chat-port-popover__result-title">
                  <Check size={14} aria-hidden="true" />
                  <span>
                    {t('portThreadSuccess', {
                      node: result.nodeName || activeNode?.name || result.nodeId,
                    })}
                  </span>
                </div>

                <div className="chat-port-popover__result-meta">
                  {result.worktreeBranch && (
                    <span className="chat-port-popover__meta-pill">
                      <GitBranch size={11} aria-hidden="true" />
                      <span>{t('portThreadBranchLabel', { branch: result.worktreeBranch })}</span>
                    </span>
                  )}
                  <span className="chat-port-popover__meta-pill">
                    {result.dirtyPatchApplied
                      ? t('portThreadDirtyApplied')
                      : t('portThreadDirtyClean')}
                  </span>
                </div>

                {result.portReport?.crossOs && (
                  <div>
                    {t('portThreadCrossOsLabel', {
                      source: result.portReport.sourceOs,
                      target: result.portReport.targetOs,
                    })}
                  </div>
                )}

                {warnings.length > 0 && (
                  <div className="chat-port-popover__sublist">
                    <span className="chat-port-popover__sublist-title">
                      {t('portThreadWarningsLabel')}
                    </span>
                    <ul>
                      {warnings.map((warning, idx) => (
                        <li key={idx}>{warning}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {deferredChecks.length > 0 && (
                  <div className="chat-port-popover__sublist">
                    <span className="chat-port-popover__sublist-title">
                      {t('portThreadDeferredChecksLabel')}
                    </span>
                    <ul>
                      {deferredChecks.map((check, idx) => (
                        <li key={idx}>{check}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>

              <button
                type="button"
                className="primary-button chat-port-popover__submit"
                data-testid="port-thread-open-on-node"
                onClick={handleOpenOnNode}
              >
                <ArrowUpRight size={13} aria-hidden="true" />
                <span>{t('portThreadOpenOnNode')}</span>
              </button>

              <button
                type="button"
                className="secondary-button action-button--row"
                onClick={() => {
                  setResult(null);
                  setErrorMessage(null);
                }}
              >
                {t('portThreadAnother')}
              </button>
            </div>
          ) : (
            <form className="chat-port-popover__section" onSubmit={(e) => void handleSubmit(e)}>
              <div className="chat-port-popover__section">
                <span className="chat-port-popover__label">{t('portThreadTargetNode')}</span>
                <div
                  className="chat-port-popover__node-list"
                  role="radiogroup"
                  aria-label={t('portThreadTargetNode')}
                >
                  {nodes.map((node) => {
                    const isSelected = node.id === activeNodeId;
                    const osLabel = formatNodeOs(node, t('portThreadUnknownOs'));
                    return (
                      <button
                        key={node.id}
                        type="button"
                        role="radio"
                        aria-checked={isSelected}
                        data-testid={`port-node-option-${node.id}`}
                        className={`chat-port-popover__node-btn${
                          isSelected ? ' chat-port-popover__node-btn--selected' : ''
                        }`}
                        onClick={() => {
                          setSelectedNodeId(node.id);
                          setErrorMessage(null);
                        }}
                      >
                        <span
                          className={`chat-port-popover__status-dot ${getStatusToneClass(node.status)}`.trim()}
                          aria-hidden="true"
                        />
                        <span className="chat-port-popover__node-name">{node.name}</span>
                        <span className="chat-port-popover__os-badge">{osLabel}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="chat-port-popover__toggles">
                <label className="chat-port-popover__toggle-row">
                  <input
                    type="checkbox"
                    checked={includeDirty}
                    onChange={(e) => setIncludeDirty(e.target.checked)}
                  />
                  <span>{t('portThreadIncludeDirty')}</span>
                </label>
                <label className="chat-port-popover__toggle-row">
                  <input
                    type="checkbox"
                    checked={worktree}
                    onChange={(e) => setWorktree(e.target.checked)}
                  />
                  <span>{t('portThreadIsolatedWorktree')}</span>
                </label>
              </div>

              <div className="chat-port-popover__section">
                <span className="chat-port-popover__label">{t('portThreadModeLabel')}</span>
                <div
                  className="ui-segmented chat-port-popover__segmented"
                  role="group"
                  aria-label={t('portThreadModeLabel')}
                >
                  <button
                    type="button"
                    className="ui-segmented__item"
                    aria-pressed={portMode === 'auto'}
                    onClick={() => setPortMode('auto')}
                  >
                    {t('portThreadModeAuto')}
                  </button>
                  <button
                    type="button"
                    className="ui-segmented__item"
                    aria-pressed={portMode === 'raw'}
                    onClick={() => setPortMode('raw')}
                  >
                    {t('portThreadModeRaw')}
                  </button>
                </div>
              </div>

              <div className="chat-port-popover__section">
                <label
                  className="chat-port-popover__label"
                  htmlFor={`port-kickoff-${threadId}`}
                >
                  {t('portThreadKickoffLabel')}
                </label>
                <input
                  id={`port-kickoff-${threadId}`}
                  type="text"
                  className="ui-field chat-port-popover__input"
                  placeholder={t('portThreadKickoffPlaceholder')}
                  value={kickoffPrompt}
                  onChange={(e) => setKickoffPrompt(e.target.value)}
                />
              </div>

              {errorMessage && (
                <div className="chat-port-popover__error" role="alert">
                  <div className="chat-port-popover__result-meta">
                    <AlertTriangle size={13} aria-hidden="true" />
                    <span>{errorMessage}</span>
                  </div>
                  {isMissingRepoError && (
                    <span className="chat-port-popover__error-hint">
                      {t('portThreadRepoMissingHint')}
                    </span>
                  )}
                </div>
              )}

              <button
                type="submit"
                className="primary-button chat-port-popover__submit"
                data-testid="port-thread-submit"
                disabled={!activeNodeId || submitting}
                aria-busy={submitting}
              >
                {submitting ? t('portThreadSubmitting') : t('portThreadSubmit')}
              </button>
            </form>
          )}
        </div>
      )}
    </div>
  );
};

const PortThreadPopoverConnected: React.FC<Omit<PortThreadPopoverProps, 'nodes'>> = (props) => {
  const { nodes } = useRemoteNodes();
  return <PortThreadPopoverView {...props} nodes={nodes} />;
};

export const PortThreadPopover: React.FC<PortThreadPopoverProps> = ({ nodes, ...rest }) => {
  if (nodes !== undefined) {
    return <PortThreadPopoverView {...rest} nodes={nodes} />;
  }
  return <PortThreadPopoverConnected {...rest} />;
};
