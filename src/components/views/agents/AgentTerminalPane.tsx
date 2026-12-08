import React, { useEffect, useState } from 'react';
import { TerminalView } from '../TerminalView';
import { SquareTerminalIcon } from '../../code/codeIcons';
import { invokeCommand } from '../../../lib/ipc';
import { useMessages } from '../../../lib/i18n';
import { agentMemoryAutopilotMessages } from '../../../lib/i18n/messages/agentMemoryAutopilot';
import {
  AGENT_AVAILABILITY_CHANGED_EVENT,
  getToolJobForEngine,
  useAgentUpdates,
} from '../../../lib/agentUpdates';
import { markTerminalExited } from '../../../lib/terminalRegistry';
import { suppressProactiveAnnouncement } from '../../../lib/operator/proactiveWatcher';
import {
  BrandLogo,
  getEngineDisplayName,
  getEngineInstallCommand,
  getEngineInstallHint,
  getEngineInstallSupport,
  normalizeEngineKey,
} from './engineMetadata';
import { AgentAutoPilot } from './AgentAutoPilot';
import { AgentPaneResumeModal } from '../../modals/AgentPaneResumeModal';

export {
  type EngineMeta,
  ENGINE_METADATA,
  BrandLogo,
  getEngineDisplayName,
  getEngineVendor,
  getEngineInstallHint,
  supportsAgentChat,
  isTerminalEngine,
} from './engineMetadata';

export interface AgentTerminalPaneProps {
  agentId?: string;
  agentName: string;
  engine: string;
  readOnly?: boolean;
  workspaceId?: string | null;
}

type Phase = 'suspended' | 'loading' | 'running' | 'exited' | 'error';

const sessions = new Map<string, string>();

const PlayIcon = () => (
  <svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="currentColor">
    <polygon points="6 4 20 12 6 20" />
  </svg>
);

const StopIcon = () => (
  <svg aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="currentColor">
    <rect x="5" y="5" width="14" height="14" rx="1.5" />
  </svg>
);

const AlertIcon = () => (
  <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75">
    <circle cx="12" cy="12" r="9" />
    <path d="M12 8v5" />
    <path d="M12 16h.01" />
  </svg>
);

export const AgentTerminalPane: React.FC<AgentTerminalPaneProps> = ({
  agentId,
  agentName,
  engine,
  readOnly = false,
  workspaceId,
}) => {
  const { t } = useMessages(agentMemoryAutopilotMessages);
  const key = agentId || agentName;
  const [sessionId, setSessionId] = useState<string | null>(() => sessions.get(key) ?? null);
  const [phase, setPhase] = useState<Phase>(sessionId ? 'loading' : 'suspended');
  const [stopping, setStopping] = useState(false);
  const [inlineError, setInlineError] = useState<string | null>(null);
  const [installed, setInstalled] = useState<boolean>(true);
  const [resumeOpen, setResumeOpen] = useState(false);
  const [startingInstall, setStartingInstall] = useState(false);
  const [installError, setInstallError] = useState<string | null>(null);
  const [copiedCommand, setCopiedCommand] = useState(false);
  const { activeJobs, triggerJob } = useAgentUpdates();
  const engineName = getEngineDisplayName(engine);

  useEffect(() => {
    const remembered = sessions.get(key) ?? null;
    setSessionId(remembered);
    setPhase(remembered ? 'loading' : 'suspended');
    setInlineError(null);
    setStopping(false);
    setStartingInstall(false);
    setInstallError(null);
    setCopiedCommand(false);
  }, [key]);

  useEffect(() => {
    let cancelled = false;
    const canonicalEngine = normalizeEngineKey(engine);
    const applyAvailability = (payload?: {
      teammates?: Array<{ engine?: string; installed?: boolean }>;
    } | null) => {
      const row = payload?.teammates?.find(
        (item) =>
          item.engine === engine ||
          (item.engine ? normalizeEngineKey(item.engine) === canonicalEngine : false),
      );
      if (row) {
        setInstalled(row.installed !== false);
      }
    };

    invokeCommand<{ teammates?: Array<{ engine?: string; installed?: boolean }> }>('get_agent_availability', {
      supportedSchemaVersion: 1,
    })
      .then((res) => {
        if (!cancelled) applyAvailability(res);
      })
      .catch((err) => {
        console.warn('[AgentTerminalPane] get_agent_availability notice:', err);
        if (!cancelled) setInstalled(true);
      });

    const handleAvailabilityChanged = (event: Event) => {
      const detail = (
        event as CustomEvent<{ teammates?: Array<{ engine?: string; installed?: boolean }> } | undefined>
      ).detail;
      if (detail?.teammates) {
        if (!cancelled) applyAvailability(detail);
        return;
      }
      invokeCommand<{ teammates?: Array<{ engine?: string; installed?: boolean }> }>('probe_agent_availability', {
        supportedSchemaVersion: 1,
        force: true,
      })
        .then((res) => {
          if (!cancelled) applyAvailability(res);
        })
        .catch((err) => {
          console.warn('[AgentTerminalPane] probe_agent_availability notice:', err);
        });
    };

    window.addEventListener(AGENT_AVAILABILITY_CHANGED_EVENT, handleAvailabilityChanged);
    return () => {
      cancelled = true;
      window.removeEventListener(AGENT_AVAILABILITY_CHANGED_EVENT, handleAvailabilityChanged);
    };
  }, [engine]);

  const launch = () => {
    if (readOnly || !installed) return;
    const next = globalThis.crypto.randomUUID();
    sessions.set(key, next);
    setInlineError(null);
    setPhase('loading');
    setSessionId(next);
  };

  const stop = async () => {
    if (!sessionId || stopping) return;
    setStopping(true);
    setInlineError(null);
    // A deliberate stop is not an agent finishing: never announce it (S6).
    suppressProactiveAnnouncement(sessionId);
    try {
      await invokeCommand('terminate_terminal', { sessionId, owner: 'user' });
      // S4: keep the registry synchronized only after the IPC confirms the exit.
      markTerminalExited(sessionId);
      if (sessions.get(key) === sessionId) sessions.delete(key);
      setSessionId(null);
      setPhase('suspended');
    } catch {
      setInlineError(t('terminalStopError'));
    } finally {
      setStopping(false);
    }
  };

  const startNewSession = async () => {
    if (readOnly || !sessionId) return;
    try {
      await invokeCommand('terminate_terminal', { sessionId, owner: 'user' });
    } catch {
      setInlineError(t('terminalRetireError'));
      return;
    }
    if (sessions.get(key) === sessionId) sessions.delete(key);
    launch();
  };

  const notice = (
    <div className="agent-terminal__notice">
      <SquareTerminalIcon size={14} />
      <p>
        {t('terminalNotice', { engineName, agentName })}
      </p>
    </div>
  );

  const handleCopyCommand = async (cmd: string) => {
    try {
      await navigator.clipboard?.writeText(cmd);
      setCopiedCommand(true);
      window.setTimeout(() => setCopiedCommand(false), 2000);
    } catch {
      setInstallError(t('terminalCopyError', { cmd }));
    }
  };

  const handleInstallEngine = async () => {
    setInstallError(null);
    setStartingInstall(true);
    try {
      const started = await triggerJob(engine, 'install');
      if (started?.status === 'failed') {
        setInstallError(started.error || t('terminalInstallFailed', { engineName }));
      } else if (started?.status === 'succeeded') {
        const probed = await invokeCommand<{
          teammates?: Array<{ engine?: string; installed?: boolean }>;
        }>('probe_agent_availability', {
          supportedSchemaVersion: 1,
          force: true,
        });
        const canonicalEngine = normalizeEngineKey(engine);
        const row = probed?.teammates?.find(
          (item) =>
            item.engine === engine ||
            (item.engine ? normalizeEngineKey(item.engine) === canonicalEngine : false),
        );
        if (row) {
          setInstalled(row.installed === true);
        }
      }
    } catch (err) {
      const message =
        err instanceof Error && err.message.trim()
          ? err.message
          : t('terminalInstallLaunchFailed', { engineName });
      setInstallError(message);
    } finally {
      setStartingInstall(false);
    }
  };

  if (!installed) {
    const installSupport = getEngineInstallSupport(engine);
    const installCmd = getEngineInstallCommand(engine);
    const job = getToolJobForEngine(activeJobs, engine);
    const isInstalling = startingInstall || job?.status === 'running';
    const errorMessage =
      installError ||
      (!isInstalling && job?.status === 'failed'
        ? job.error || t('terminalInstallFailed', { engineName })
        : null);

    return (
      <div className="agent-terminal" data-state="idle">
        {notice}
        <div className="agent-terminal__state agent-terminal__state--error" role="alert">
          <AlertIcon />
          <strong>{t('terminalUnavailableTitle', { engineName })}</strong>
          <span>{getEngineInstallHint(engine)}</span>
          <div className="agent-terminal__actions">
            {installSupport === 'auto' && (
              <button
                type="button"
                className="primary-button install-agent-button"
                disabled={isInstalling}
                onClick={() => void handleInstallEngine()}
              >
                {isInstalling
                  ? t('terminalInstalling')
                  : errorMessage
                    ? t('terminalRetryInstall')
                    : t('terminalInstall')}
              </button>
            )}
            {installCmd && (
              <button
                type="button"
                className="secondary-button"
                onClick={() => void handleCopyCommand(installCmd)}
              >
                {copiedCommand ? t('copied') : t('terminalCopyCommand')}
              </button>
            )}
          </div>
          {isInstalling && job?.lastLine ? <small>{job.lastLine}</small> : null}
          {errorMessage ? (
            <small className="agent-terminal__install-error" role="alert">
              {errorMessage}
            </small>
          ) : null}
        </div>
      </div>
    );
  }

  if (sessionId === null) {
    return (
      <div className="agent-terminal" data-state="idle">
        {notice}
        <div className="agent-terminal__state" role="status">
          <span aria-hidden="true" className="agent-terminal__logo">
            <BrandLogo engine={engine} size={28} />
          </span>
          <strong>{t('terminalNotRunningTitle', { agentName })}</strong>
          <span>{t('terminalNotRunningSubtitle')}</span>
          <button
            type="button"
            className="primary-button"
            disabled={readOnly}
            title={t('terminalLaunchTitle', { engineName, agentName })}
            onClick={launch}
          >
            {t('terminalLaunch')}
          </button>
          {readOnly ? <small role="note">{t('terminalReadOnlyLaunchNote')}</small> : null}
        </div>
      </div>
    );
  }

  const statusLabel =
    phase === 'loading'
      ? t('terminalStatusLoading')
      : phase === 'exited'
        ? t('terminalStatusExited')
        : phase === 'error'
          ? t('terminalStatusError')
          : t('terminalStatusRunning');

  return (
    <div className="agent-terminal" data-state={phase} data-session-id={sessionId || undefined}>
      {notice}
      <div className="agent-terminal__live">
        <div className="agent-terminal__toolbar">
          <span aria-live="polite">{statusLabel}</span>
          {agentId && sessionId ? (
            <AgentAutoPilot
              profile={{ id: agentId, name: agentName, engine }}
              paneId={`pane-${key}`}
              sessionId={sessionId}
              phase={phase}
              readOnly={readOnly}
              onSessionRestart={startNewSession}
            />
          ) : null}
          {phase === 'exited' ? (
            <button type="button" disabled={readOnly} onClick={() => void startNewSession()}>
              <PlayIcon />
              {t('terminalStartNewSession')}
            </button>
          ) : null}
          <button
            type="button"
            disabled={readOnly}
            onClick={() => setResumeOpen(true)}
            title={t('terminalResumeTitle')}
          >
            {t('terminalResume')}
          </button>
          <button type="button" disabled={stopping} onClick={() => void stop()}>
            <StopIcon />
            {stopping ? t('terminalStopping') : t('terminalStop')}
          </button>
        </div>
        {readOnly ? (
          <div className="agent-terminal__readonly" role="note">
            {t('terminalReadOnlyNote')}
          </div>
        ) : null}
        {inlineError ? (
          <div className="agent-terminal__inline-error" role="alert">
            {inlineError}
          </div>
        ) : null}
        <TerminalView
          chrome="pane"
          compact
          workspaceId={workspaceId}
          sessionId={sessionId}
          agentId={agentId}
          initialEngine={engine}
          title={agentName}
          isFocused={true}
          onStatusChange={(status) => {
            if (status === 'connecting' || status === 'idle') setPhase('loading');
            else if (status === 'running') setPhase('running');
            else if (status === 'exited' || status === 'terminated') setPhase('exited');
          }}
        />
        {resumeOpen && (
          <AgentPaneResumeModal
            isOpen={true}
            workspaceId={agentId || 'global-agents'}
            paneId={`pane-${key}`}
            engine={engine}
            title={agentName}
            onClose={() => setResumeOpen(false)}
            onResumeSelected={(resumedKey) => {
              sessions.set(key, resumedKey);
              setSessionId(resumedKey);
              setPhase('loading');
              setResumeOpen(false);
            }}
            onStartFresh={() => {
              void startNewSession();
              setResumeOpen(false);
            }}
          />
        )}
      </div>
    </div>
  );
};

export const AgentTerminalSurface = AgentTerminalPane;
export default AgentTerminalPane;
