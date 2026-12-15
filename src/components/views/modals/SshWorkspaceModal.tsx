import React, { useState, useEffect, useCallback, useId } from 'react';
import { invokeCommand } from '../../../lib/ipc';
import type { Workspace } from '../../../types';
import { Sheet } from '../../ui/Sheet';
import { translate, useMessages } from '../../../lib/i18n';
import { ticketsPromptsWorkspacesMessages } from '../../../lib/i18n/messages/ticketsPromptsWorkspaces';

export interface SshWorkspaceModalProps {
  isOpen: boolean;
  onClose: () => void;
  onConnect?: (workspace: Workspace) => void;
  reconnectWorkspaceId?: string;
}

export interface SavedSshEndpoint {
  id: string;
  host: string;
  username: string;
  folder: string;
  port: number;
  lastConnectedAtUnixMs: number;
}

const STORAGE_KEY = 'kite.ssh_recent_workspaces';

function isRestrictedFolder(folder: string): boolean {
  const trimmed = folder.trim();
  return (
    trimmed === '/' ||
    trimmed === '~' ||
    trimmed === '/root' ||
    trimmed === '~/.ssh' ||
    trimmed === '/etc' ||
    trimmed.length === 0
  );
}

// Clean inline SVG components (zero Lucide, zero emojis)
const IconFolderGit: React.FC<{ size?: number }> = ({ size = 13 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z" />
    <circle cx="12" cy="13" r="2" />
    <path d="M12 15v3" />
  </svg>
);

const IconTrash: React.FC<{ size?: number }> = ({ size = 12 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M3 6h18" />
    <path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" />
    <path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" />
    <line x1="10" x2="10" y1="11" y2="17" />
    <line x1="14" x2="14" y1="11" y2="17" />
  </svg>
);

export const SshWorkspaceModal: React.FC<SshWorkspaceModalProps> = ({
  isOpen,
  onClose,
  onConnect,
  reconnectWorkspaceId,
}) => {
  const { t } = useMessages(ticketsPromptsWorkspacesMessages);
  const baseId = useId();
  const [host, setHost] = useState<string>('');
  const [username, setUsername] = useState<string>('');
  const [folder, setFolder] = useState<string>('');
  const [port, setPort] = useState<string>('22');
  const [chooseKey, setChooseKey] = useState<boolean>(false);
  const [isAdvancedOpen, setIsAdvancedOpen] = useState<boolean>(false);
  const [isConnecting, setIsConnecting] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [savedEndpoints, setSavedEndpoints] = useState<SavedSshEndpoint[]>([]);

  // Load saved endpoints from localStorage
  const loadSavedEndpoints = useCallback(() => {
    try {
      const data = localStorage.getItem(STORAGE_KEY);
      if (data) {
        const parsed = JSON.parse(data);
        if (Array.isArray(parsed)) {
          setSavedEndpoints(parsed);
        }
      }
    } catch {
      // LocalStorage fallback
    }
  }, []);

  const handleReconnect = useCallback(
    async (workspaceId: string) => {
      setIsConnecting(true);
      setErrorMessage(null);
      setStatusMessage(translate(ticketsPromptsWorkspacesMessages, 'sshReconnecting'));

      try {
        const result = await invokeCommand<Workspace | null>('reconnect_ssh_workspace', {
          workspaceId,
        });

        if (result && result.id) {
          if (onConnect) onConnect(result);
          onClose();
        } else {
          setErrorMessage(translate(ticketsPromptsWorkspacesMessages, 'sshReconnectFailedDetail'));
        }
      } catch (err: unknown) {
        console.warn('SSH reconnect error:', err);
        setErrorMessage(translate(ticketsPromptsWorkspacesMessages, 'sshReconnectFailed'));
      } finally {
        setIsConnecting(false);
      }
    },
    [onConnect, onClose]
  );

  useEffect(() => {
    if (isOpen) {
      loadSavedEndpoints();
      setErrorMessage(null);
      setStatusMessage(null);
      setIsConnecting(false);
    }
  }, [isOpen, loadSavedEndpoints]);

  // Attempt reconnect if reconnectWorkspaceId was provided on mount
  useEffect(() => {
    if (isOpen && reconnectWorkspaceId) {
      handleReconnect(reconnectWorkspaceId);
    }
  }, [isOpen, reconnectWorkspaceId, handleReconnect]);

  const handleConnect = async () => {
    if (isConnecting) return;

    setErrorMessage(null);
    setStatusMessage(null);

    const trimmedHost = host.trim();
    const trimmedFolder = folder.trim();
    const trimmedUser = username.trim() || 'builder';
    const parsedPort = port.trim() === '' ? 22 : Number(port);

    if (!trimmedHost) {
      setErrorMessage(t('sshValidationHost'));
      return;
    }

    if (!trimmedFolder) {
      setErrorMessage(t('sshValidationFolder'));
      return;
    }

    if (isRestrictedFolder(trimmedFolder)) {
      setErrorMessage(t('sshValidationRestricted'));
      return;
    }

    if (isNaN(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
      setErrorMessage(t('sshValidationPort'));
      return;
    }

    setIsConnecting(true);
    setStatusMessage(t('sshConnectingStatus'));

    try {
      const result = await invokeCommand<Workspace | null>('connect_ssh_workspace', {
        host: trimmedHost,
        username: trimmedUser,
        folder: trimmedFolder,
        port: parsedPort,
      });

      if (result && result.id) {
        const newRecord: SavedSshEndpoint = {
          id: result.id,
          host: trimmedHost,
          username: trimmedUser,
          folder: trimmedFolder,
          port: parsedPort,
          lastConnectedAtUnixMs: Date.now(),
        };

        const updated = [newRecord, ...savedEndpoints.filter((s) => s.id !== result.id)].slice(0, 10);
        try {
          localStorage.setItem(STORAGE_KEY, JSON.stringify(updated));
          setSavedEndpoints(updated);
        } catch {
          // ignore storage error
        }

        setStatusMessage(t('sshConnectedStatus'));
        if (onConnect) onConnect(result);
        onClose();
      } else {
        setErrorMessage(t('sshConnectFailed'));
      }
    } catch (err: unknown) {
      console.warn('SSH connect error:', err);
      setErrorMessage(t('sshConnectFailed'));
    } finally {
      setIsConnecting(false);
    }
  };

  const handleDeleteSaved = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const filtered = savedEndpoints.filter((s) => s.id !== id);
    setSavedEndpoints(filtered);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(filtered));
    } catch {
      // ignore
    }
  };

  const isFormValid = host.trim().length > 0 && folder.trim().length > 0 && !isConnecting;

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      void handleConnect();
    }
  };

  const handleCancel = () => {
    if (!isConnecting) onClose();
  };

  return (
    <Sheet
      className="ssh-workspace-dialog"
      description={t('sshDescription')}
      onCancel={handleCancel}
      open={isOpen}
      primary={{
        label: isConnecting ? t('sshConnectingBtn') : t('sshConnectBtn'),
        onClick: () => void handleConnect(),
        disabled: !isFormValid || isConnecting,
        loading: isConnecting,
      }}
      secondary={{
        label: t('commonCancel'),
        onClick: handleCancel,
        disabled: isConnecting,
      }}
      title={t('sshTitle')}
      size="standard"
    >
      <fieldset className="ssh-workspace-dialog__fields" disabled={isConnecting}>
        <label htmlFor={`${baseId}-host`}>{t('sshMachineLabel')}</label>
        <input
          id={`${baseId}-host`}
          type="text"
          autoComplete="off"
          autoFocus
          placeholder={t('sshMachinePlaceholder')}
          spellCheck={false}
          title={t('sshMachineTitle')}
          value={host}
          onChange={(e) => {
            setErrorMessage(null);
            setHost(e.target.value);
          }}
          onKeyDown={handleKeyDown}
        />
        <label htmlFor={`${baseId}-user`}>{t('sshUsernameLabel')}</label>
        <input
          id={`${baseId}-user`}
          type="text"
          autoComplete="off"
          placeholder={t('sshUsernamePlaceholder')}
          spellCheck={false}
          value={username}
          onChange={(e) => {
            setErrorMessage(null);
            setUsername(e.target.value);
          }}
          onKeyDown={handleKeyDown}
        />
        <label htmlFor={`${baseId}-folder`}>{t('sshFolderLabel')}</label>
        <input
          id={`${baseId}-folder`}
          type="text"
          autoComplete="off"
          placeholder="~/projects/app"
          spellCheck={false}
          value={folder}
          onChange={(e) => {
            setErrorMessage(null);
            setFolder(e.target.value);
          }}
          onKeyDown={handleKeyDown}
        />
        <button
          type="button"
          aria-controls={`${baseId}-advanced`}
          aria-expanded={isAdvancedOpen}
          className="ssh-workspace-dialog__disclosure"
          onClick={() => setIsAdvancedOpen(!isAdvancedOpen)}
        >
          <svg
            width={13}
            height={13}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="m9 18 6-6-6-6" />
          </svg>
          <span>{t('sshAdvancedLabel')}</span>
        </button>
        <div className="ssh-workspace-dialog__advanced" hidden={!isAdvancedOpen} id={`${baseId}-advanced`}>
          <label htmlFor={`${baseId}-port`}>{t('sshPortLabel')}</label>
          <input
            id={`${baseId}-port`}
            type="text"
            className="ssh-workspace-dialog__port"
            autoComplete="off"
            inputMode="numeric"
            maxLength={5}
            value={port}
            onChange={(e) => {
              setErrorMessage(null);
              setPort(e.target.value.replace(/[^0-9]/gu, ''));
            }}
            onKeyDown={handleKeyDown}
          />
          <div className="ssh-workspace-dialog__key">
            <input
              id={`${baseId}-key`}
              type="checkbox"
              checked={chooseKey}
              onChange={(e) => setChooseKey(e.target.checked)}
            />
            <label htmlFor={`${baseId}-key`}>{t('sshChooseKeyLabel')}</label>
          </div>
          <p className="ssh-workspace-dialog__hint">
            {t('sshChooseKeyHint')}
          </p>
        </div>
      </fieldset>

      {errorMessage && (
        <p className="ssh-workspace-dialog__error" role="alert">
          {errorMessage}
        </p>
      )}

      {statusMessage && (
        <p className="ssh-workspace-dialog__status" role="status">
          {statusMessage}
        </p>
      )}

      {savedEndpoints.length > 0 && (
        <div style={{ marginTop: 'var(--space-3)', paddingTop: 'var(--space-2)', borderTop: '1px solid var(--separator)' }}>
          <div
            style={{
              fontSize: 'var(--text-badge)',
              fontWeight: 'var(--weight-semibold)',
              letterSpacing: '0.08em',
              textTransform: 'uppercase',
              color: 'var(--text-secondary)',
              marginBottom: 'var(--space-1)',
            }}
          >
            {t('sshRecentHeading')}
          </div>
          <div style={{ display: 'grid', gap: '4px', maxHeight: '120px', overflowY: 'auto' }}>
            {savedEndpoints.map((ep) => (
              <div
                key={ep.id}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '6px 8px',
                  borderRadius: 'var(--radius-chip)',
                  background: 'var(--block-fill)',
                  border: '1px solid var(--block-stroke)',
                  cursor: 'pointer',
                  fontSize: 'var(--text-row)',
                }}
                onClick={() => {
                  setHost(ep.host);
                  setUsername(ep.username);
                  setFolder(ep.folder);
                  setPort(String(ep.port));
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0, overflow: 'hidden' }}>
                  <span style={{ color: 'var(--accent)', display: 'inline-flex', flex: 'none' }}>
                    <IconFolderGit size={13} />
                  </span>
                  <span style={{ fontWeight: 'var(--weight-medium)', color: 'var(--text-primary)', whiteSpace: 'nowrap' }}>
                    {ep.username}@{ep.host}
                  </span>
                  <span
                    style={{
                      color: 'var(--text-secondary)',
                      fontSize: 'var(--text-caption)',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {ep.folder}
                  </span>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flex: 'none' }}>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleReconnect(ep.id);
                    }}
                    disabled={isConnecting}
                    style={{
                      padding: '2px 8px',
                      borderRadius: 'var(--radius-pill)',
                      fontSize: 'var(--text-caption)',
                      background: 'var(--accent-tint)',
                      color: 'var(--accent)',
                      border: 'none',
                      cursor: 'pointer',
                    }}
                  >
                    {t('sshReconnectBtn')}
                  </button>
                  <button
                    type="button"
                    onClick={(e) => handleDeleteSaved(ep.id, e)}
                    style={{
                      background: 'none',
                      border: 'none',
                      color: 'var(--text-secondary)',
                      cursor: 'pointer',
                      padding: '2px 4px',
                    }}
                    title={t('sshRemoveRecentTitle')}
                  >
                    <IconTrash size={12} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </Sheet>
  );
};
