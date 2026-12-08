import React, { useEffect, useState } from 'react';
import { Bookmark, CheckCircle2, Play } from 'lucide-react';
import { invokeCommand } from '../../lib/ipc';
import type { AgentEngineDescriptor } from './types';
import { BrandLogo, getEngineDisplayName } from '../views/agents/engineMetadata';
import { CloseIcon, FolderIcon, PlusIcon } from './codeIcons';
import { useMessages } from '../../lib/i18n';
import { codeTerminalMessages } from '../../lib/i18n/messages/codeTerminal';
import './code-workbench.css';

interface LaunchPreset {
  id: string;
  name: string;
  engine: string;
  count: number;
}

export interface NewSessionPaneProps {
  workspaceId: string;
  workspaceName: string;
  engines: AgentEngineDescriptor[];
  onCancel: () => void;
  onLaunch: (engineId: string, count: number) => void;
}

function presetKey(workspaceId: string) {
  return `kite.launchPresets.${workspaceId}`;
}

function readPresets(workspaceId: string): LaunchPreset[] {
  try {
    const raw = localStorage.getItem(presetKey(workspaceId));
    const parsed = raw ? (JSON.parse(raw) as LaunchPreset[]) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export const NewSessionPane: React.FC<NewSessionPaneProps> = ({
  workspaceId,
  workspaceName,
  engines,
  onCancel,
  onLaunch,
}) => {
  const { t } = useMessages(codeTerminalMessages);
  const [presets, setPresets] = useState<LaunchPreset[]>(() => readPresets(workspaceId));
  const [selectedPresetId, setSelectedPresetId] = useState<string | null>(null);
  const [engineId, setEngineId] = useState(engines[0]?.wireId || 'claude-code');
  const [count, setCount] = useState(1);
  const [installed, setInstalled] = useState<Record<string, boolean>>({});
  const [probed, setProbed] = useState(false);

  useEffect(() => {
    let alive = true;
    invokeCommand<{ teammates?: Array<{ engine?: string; installed?: boolean }> }>('get_agent_availability', {
      supportedSchemaVersion: 1,
    })
      .then((res) => {
        if (!alive) return;
        const next: Record<string, boolean> = {};
        for (const teammate of res?.teammates || []) {
          if (teammate.engine) next[teammate.engine] = teammate.installed !== false;
        }
        setInstalled(next);
        setProbed(true);
      })
      .catch(() => {
        if (alive) setProbed(true);
      });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        onCancel();
      } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        onLaunch(engineId, count);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onCancel, onLaunch, engineId, count]);

  const selectedName = getEngineDisplayName(engineId);
  const missing = probed
    ? engines.filter((engine) => installed[engine.wireId] === false).map((engine) => engine.displayName)
    : [];

  useEffect(() => {
    setPresets(readPresets(workspaceId));
    setSelectedPresetId(null);
  }, [workspaceId]);

  const savePreset = () => {
    const existing = presets.find((p) => p.engine === engineId && p.count === count);
    if (existing) {
      setSelectedPresetId(existing.id);
      return;
    }

    const preset: LaunchPreset = {
      id: globalThis.crypto.randomUUID(),
      name: count === 1 ? selectedName : `${selectedName} × ${count}`,
      engine: engineId,
      count,
    };
    const next = [...presets, preset].slice(-50);
    setPresets(next);
    setSelectedPresetId(preset.id);
    localStorage.setItem(presetKey(workspaceId), JSON.stringify(next));
  };

  const deletePreset = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const next = presets.filter((p) => p.id !== id);
    setPresets(next);
    if (selectedPresetId === id) setSelectedPresetId(null);
    localStorage.setItem(presetKey(workspaceId), JSON.stringify(next));
  };

  const applyPreset = (preset: LaunchPreset) => {
    if (selectedPresetId === preset.id) {
      setSelectedPresetId(null);
      return;
    }
    setSelectedPresetId(preset.id);
    setEngineId(preset.engine);
    setCount(preset.count);
  };

  const renderAgentChoice = (wireId: string, label: string) => {
    const isPressed = engineId === wireId;
    return (
      <button
        key={wireId}
        type="button"
        aria-pressed={isPressed}
        className="workspace-launcher__agent"
        onClick={() => {
          setSelectedPresetId(null);
          setEngineId(wireId);
        }}
      >
        <span className="workspace-launcher__logo">
          <BrandLogo engine={wireId} size={15} />
        </span>
        <span className="workspace-launcher__name">{label}</span>
        {isPressed ? <CheckCircle2 size={13} className="workspace-launcher__check" aria-hidden="true" /> : null}
      </button>
    );
  };

  return (
    <section className="pane workspace-launcher" aria-label={t('newSessionInAria', { workspaceName })}>
      <header className="workspace-launcher__header">
        <span className="workspace-pill">
          <FolderIcon size={12} />
          {workspaceName}
        </span>
        <span>{t('newSessionHeader')}</span>
        <span className="pane-titlebar__spacer" />
        <button
          type="button"
          className="chrome-button"
          aria-label={t('cancelNewSessionAria')}
          title={t('cancel')}
          onClick={onCancel}
        >
          <CloseIcon size={12} />
        </button>
      </header>

      <div className="workspace-launcher__scroll">
        <div className="workspace-launcher__form">
          <section className="workspace-launcher__section" aria-labelledby="workspace-launch-presets">
            <div className="workspace-launcher__section-head">
              <h2 className="ui-eyebrow" id="workspace-launch-presets">
                {t('presetHeading')}
              </h2>
            </div>
            <div className="workspace-launcher__presets">
              {presets.map((preset) => (
                <div key={preset.id} className="workspace-launcher__preset-wrap">
                  <button
                    type="button"
                    className="workspace-launcher__preset"
                    aria-pressed={selectedPresetId === preset.id}
                    onClick={() => applyPreset(preset)}
                  >
                    <span className="workspace-launcher__preset-title">
                      <Bookmark size={12} aria-hidden="true" />
                      <span>{preset.name}</span>
                      <b>{preset.count}</b>
                    </span>
                    <small>
                      {preset.count > 1
                        ? `${getEngineDisplayName(preset.engine)} ×${preset.count}`
                        : getEngineDisplayName(preset.engine)}
                    </small>
                  </button>
                  <button
                    type="button"
                    aria-label={t('deleteNamedPresetAria', { name: preset.name })}
                    title={t('deletePresetTitle')}
                    className="workspace-launcher__preset-delete"
                    onClick={(e) => deletePreset(preset.id, e)}
                  >
                    <CloseIcon size={10} />
                  </button>
                </div>
              ))}
              <button type="button" className="workspace-launcher__preset" onClick={savePreset}>
                <span className="workspace-launcher__preset-title">
                  <PlusIcon size={12} />
                  <span>{t('newPreset')}</span>
                </span>
                <small>{t('newPresetHelper')}</small>
              </button>
            </div>
            {missing.length > 0 ? (
              <small role="status">{t('notInstalledList', { list: missing.join(', ') })}</small>
            ) : null}
          </section>

          <fieldset className="workspace-launcher__section">
            <legend className="ui-eyebrow">{t('agentLegend')}</legend>
            <div className="workspace-launcher__agents">
              {engines.map((engine) => renderAgentChoice(engine.wireId, engine.displayName))}
              {renderAgentChoice('terminal', t('terminalLabel'))}
            </div>
          </fieldset>

          <fieldset className="workspace-launcher__section">
            <legend className="ui-eyebrow">{t('howManyLegend')}</legend>
            <div className="workspace-launcher__counts">
              {[1, 2, 3, 4, 5, 6].map((value) => (
                <button
                  key={value}
                  type="button"
                  aria-label={
                    value === 1
                      ? t('sessionCountOneAria')
                      : t('sessionCountManyAria', { count: value })
                  }
                  aria-pressed={count === value}
                  onClick={() => {
                    setSelectedPresetId(null);
                    setCount(value);
                  }}
                >
                  {value}
                </button>
              ))}
              <span>{count === 1 ? t('sessionSingular') : t('parallelSessionsPlural')}</span>
            </div>
          </fieldset>

          <section className="workspace-launcher__section" aria-labelledby="workspace-launch-lineup">
            <h2 className="ui-eyebrow" id="workspace-launch-lineup">
              {t('willLaunchHeading')}
            </h2>
            <div className="workspace-launcher__lineup">
              {Array.from({ length: count }, (_, index) => (
                <div
                  key={index}
                  className="workspace-launcher__slot"
                  title={t('startsWithNoPromptTitle')}
                >
                  <b>{index + 1}</b>
                  <BrandLogo engine={engineId} size={13} />
                  <span>{selectedName}</span>
                </div>
              ))}
            </div>
          </section>
        </div>
      </div>

      <footer className="workspace-launcher__footer">
        <span>
          {count === 1
            ? t('sessionsInWorkspaceOne', { workspaceName })
            : t('sessionsInWorkspaceMany', { count, workspaceName })}
        </span>
        <button type="button" className="secondary-button" onClick={onCancel}>
          {t('cancel')}
        </button>
        <button
          type="button"
          className="primary-button"
          onClick={() => onLaunch(engineId, count)}
        >
          <span aria-hidden="true" className="action-button__icon">
            <Play size={12} fill="currentColor" aria-hidden="true" />
          </span>
          {count === 1
            ? t('launchNamedOne', { name: selectedName })
            : t('launchCountSessions', { count })}
        </button>
      </footer>
    </section>
  );
};
