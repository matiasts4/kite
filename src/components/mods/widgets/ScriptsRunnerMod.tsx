import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Flame,
  MessageSquarePlus,
  Play,
  RefreshCw,
  Search,
  Star,
  Terminal,
} from 'lucide-react';
import {
  listWorkspaceScripts,
  type WorkspaceScriptCategory,
  type WorkspaceScriptEntry,
} from '../../../lib/ipc/workspaceMods';
import { useMessages } from '../../../lib/i18n';
import { modsSecondaryAndArgosUiMessages } from '../../../lib/i18n/messages/modsSecondaryAndArgosUi';
import { readModState, writeModState } from '../../../lib/ipc/modCatalog';
import { dispatchModIntent } from '../../../lib/mods/modIntentDispatcher';
import type { ModRendererProps } from '../../../lib/mods/modRendererRegistry';
import { useModHostSlice } from '../../../lib/mods/useModHostSlice';
import { PanelHeader, PanelShell } from '../../ui/PanelPrimitives';
import './high-utility-mods.css';
import './interactive-mods-v3.css';

type ScriptFilter = 'all' | WorkspaceScriptCategory;

const FILTER_LABEL_KEYS = [
  { id: 'all', labelKey: 'scriptsRunnerFilterAll' },
  { id: 'dev', labelKey: 'scriptsRunnerFilterDev' },
  { id: 'test', labelKey: 'scriptsRunnerFilterTest' },
  { id: 'build', labelKey: 'scriptsRunnerFilterBuild' },
  { id: 'lint', labelKey: 'scriptsRunnerFilterLint' },
] as const satisfies ReadonlyArray<{ id: ScriptFilter; labelKey: string }>;

const FALLBACK_SCRIPTS: readonly WorkspaceScriptEntry[] = [
  { id: 'npm:dev', name: 'dev', command: 'npm run dev', runner: 'npm', sourceFile: 'package.json', category: 'dev' },
  { id: 'npm:test', name: 'test', command: 'npm run test', runner: 'npm', sourceFile: 'package.json', category: 'test' },
  { id: 'npm:build', name: 'build', command: 'npm run build', runner: 'npm', sourceFile: 'package.json', category: 'build' },
  { id: 'npm:verify:gate', name: 'verify:gate', command: 'npm run verify:gate', runner: 'npm', sourceFile: 'package.json', category: 'lint' },
];

function resolveActiveWorkspacePath(gitWorktrees: ReadonlyArray<{ path: string; isMain?: boolean }>): string | null {
  const main = gitWorktrees.find((wt) => wt.isMain) ?? gitWorktrees[0];
  if (main?.path) return main.path;
  try {
    const raw = localStorage.getItem('kite.workspaces.v1');
    const selectedId = localStorage.getItem('kite.selectedWorkspaceId');
    if (raw) {
      const list = JSON.parse(raw) as Array<{ id?: string; path?: string }>;
      const match = (selectedId ? list.find((w) => w.id === selectedId) : list[0]) ?? list[0];
      if (match?.path) return match.path;
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

export const ScriptsRunnerMod: React.FC<ModRendererProps> = ({
  region,
  slot,
  config,
  workspaceId,
  onAction,
  onOpenInDock,
}) => {
  const { t } = useMessages(modsSecondaryAndArgosUiMessages);
  const git = useModHostSlice('git');
  const workspacePath = useMemo(() => resolveActiveWorkspacePath(git.worktrees), [git.worktrees]);
  const showCargo = config?.showCargoTargets !== false;

  const [scripts, setScripts] = useState<WorkspaceScriptEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState<ScriptFilter>('all');
  const [query, setQuery] = useState('');
  const [favorites, setFavorites] = useState<string[]>([]);
  const [lastTriggeredId, setLastTriggeredId] = useState<string | null>(null);

  const loadScripts = useCallback(async () => {
    if (!workspacePath) {
      setScripts([]);
      return;
    }
    setLoading(true);
    try {
      const res = await listWorkspaceScripts(workspacePath);
      setScripts(res.scripts ?? []);
    } catch {
      setScripts([]);
    } finally {
      setLoading(false);
    }
  }, [workspacePath]);

  useEffect(() => {
    void loadScripts();
  }, [loadScripts]);

  useEffect(() => {
    let cancelled = false;
    void readModState('scripts-runner', workspaceId ?? null)
      .then((dto) => {
        if (cancelled) return;
        const raw = dto?.values?.favorites;
        if (Array.isArray(raw)) {
          setFavorites(raw.filter((v): v is string => typeof v === 'string'));
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [workspaceId]);

  const effectiveScripts = useMemo(() => {
    const base = scripts.length > 0 ? scripts : [...FALLBACK_SCRIPTS];
    return showCargo ? base : base.filter((s) => s.runner !== 'cargo');
  }, [scripts, showCargo]);

  const normalizedQuery = query.trim().toLowerCase();
  const visibleScripts = useMemo(() => {
    const filtered = effectiveScripts.filter((s) => {
      if (filter !== 'all' && s.category !== filter) return false;
      if (!normalizedQuery) return true;
      return `${s.name} ${s.command} ${s.runner}`.toLowerCase().includes(normalizedQuery);
    });
    return [...filtered].sort((a, b) => {
      const fa = favorites.includes(a.id) ? 0 : 1;
      const fb = favorites.includes(b.id) ? 0 : 1;
      return fa - fb || a.name.localeCompare(b.name);
    });
  }, [effectiveScripts, filter, normalizedQuery, favorites]);

  const intentOpts = {
    explicitUserGesture: true,
    sourceModId: 'scripts-runner',
    onLegacyAction: onAction,
  } as const;

  const toggleFavorite = (scriptId: string) => {
    setFavorites((prev) => {
      const next = prev.includes(scriptId)
        ? prev.filter((id) => id !== scriptId)
        : [...prev, scriptId];
      void writeModState('scripts-runner', { favorites: next }, workspaceId ?? null).catch(() => {});
      return next;
    });
  };

  const handleRunInTerminal = (entry: WorkspaceScriptEntry) => {
    setLastTriggeredId(entry.id);
    dispatchModIntent('panel.open:terminal', intentOpts);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('kite:terminal-run-command', {
          detail: { command: entry.command, workspacePath },
        })
      );
    }
  };

  const handleAskAgentRun = (entry: WorkspaceScriptEntry) => {
    setLastTriggeredId(entry.id);
    dispatchModIntent(
      {
        type: 'prompt.insert',
        text: t('scriptsRunnerAskPrompt', { command: entry.command }),
      },
      intentOpts
    );
  };

  if (slot === 'composer.toolbar') {
    const quickList = visibleScripts.slice(0, 3);
    return (
      <div className="imv3-composer-row" data-testid="scripts-runner-composer">
        {quickList.map((entry) => (
          <button
            key={entry.id}
            className="imv3-composer-chip"
            onClick={() => handleAskAgentRun(entry)}
            title={t('scriptsRunnerAskTitle', { command: entry.command })}
            type="button"
          >
            <Play aria-hidden="true" size={10} />
            <span>{entry.name}</span>
          </button>
        ))}
      </div>
    );
  }

  if (region === 'sidebar' || slot === 'sidebar.mod-dock') {
    return (
      <div className="imv3-sidebar-card" data-testid="scripts-runner-sidebar">
        <div className="imv3-sidebar-head">
          <span className="imv3-sidebar-title">
            <Flame aria-hidden="true" size={12} />
            <span>{t('scriptsRunnerSidebarTitle', { count: effectiveScripts.length })}</span>
          </span>
          {onOpenInDock && (
            <button className="imv3-link-btn" onClick={onOpenInDock} type="button">
              {t('open')}
            </button>
          )}
        </div>
        <div className="imv3-sidebar-list">
          {visibleScripts.slice(0, 2).map((entry) => (
            <div key={entry.id} className="imv3-sidebar-row">
              <span className="imv3-runner-tag">{entry.runner}</span>
              <span className="imv3-row-label">{entry.name}</span>
              <button
                aria-label={t('scriptsRunnerRunAria', { name: entry.name })}
                className="imv3-mini-icon-btn"
                onClick={() => handleRunInTerminal(entry)}
                title={entry.command}
                type="button"
              >
                <Play size={11} />
              </button>
            </div>
          ))}
        </div>
      </div>
    );
  }

  return (
    <PanelShell className="hum-panel" data-testid="scripts-runner-dock">
      <PanelHeader
        actions={
          <button
            aria-label={t('scriptsRunnerRefreshAria')}
            className="hum-btn"
            disabled={loading}
            onClick={() => void loadScripts()}
            type="button"
          >
            <RefreshCw aria-hidden="true" size={12} />
          </button>
        }
        icon={<Terminal size={15} />}
        subtitle={t('scriptsRunnerSubtitle', {
          count: effectiveScripts.length,
          workspace: git.workspaceName || t('scriptsRunnerWorkspaceFallback'),
        })}
        title={t('scriptsRunnerTitle')}
      />

      <div className="imv3-toolbar">
        <label className="imv3-search">
          <Search aria-hidden="true" size={12} />
          <input
            aria-label={t('scriptsRunnerSearchAria')}
            className="imv3-search__input"
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('scriptsRunnerSearchPlaceholder')}
            type="search"
            value={query}
          />
        </label>
        <div className="hum-filter-row" role="group" aria-label={t('scriptsRunnerFilterAria')}>
          {FILTER_LABEL_KEYS.map((item) => (
            <button
              key={item.id}
              aria-pressed={filter === item.id}
              className={`hum-filter-chip${filter === item.id ? ' hum-filter-chip--active' : ''}`}
              onClick={() => setFilter(item.id)}
              type="button"
            >
              {t(item.labelKey)}
            </button>
          ))}
        </div>
      </div>

      <div className="hum-body">
        <ul className="hum-list">
          {visibleScripts.map((entry) => {
            const isFav = favorites.includes(entry.id);
            const isTriggered = lastTriggeredId === entry.id;
            return (
              <li
                key={entry.id}
                className={`hum-item${isTriggered ? ' imv3-item--highlight' : ''}`}
                data-testid={`scripts-runner-item-${entry.name}`}
              >
                <div className="hum-item__top">
                  <div className="hum-item__titles">
                    <span className="hum-item__title">{entry.name}</span>
                    <div className="hum-item__meta">
                      <span className="imv3-runner-tag">{entry.runner}</span>
                      <span className="hum-mono">{entry.command}</span>
                    </div>
                  </div>
                  <button
                    aria-label={
                      isFav
                        ? t('scriptsRunnerUnpinAria', { name: entry.name })
                        : t('scriptsRunnerPinAria', { name: entry.name })
                    }
                    aria-pressed={isFav}
                    className={`imv3-star-btn${isFav ? ' imv3-star-btn--active' : ''}`}
                    onClick={() => toggleFavorite(entry.id)}
                    type="button"
                  >
                    <Star size={12} />
                  </button>
                </div>
                <div className="hum-item__actions">
                  <button
                    className="hum-btn hum-btn--approve"
                    onClick={() => handleRunInTerminal(entry)}
                    type="button"
                  >
                    <Play aria-hidden="true" size={11} />
                    <span>{t('scriptsRunnerTerminalBtn')}</span>
                  </button>
                  <button
                    className="hum-btn hum-btn--accent"
                    onClick={() => handleAskAgentRun(entry)}
                    type="button"
                  >
                    <MessageSquarePlus aria-hidden="true" size={11} />
                    <span>{t('scriptsRunnerAskAgentBtn')}</span>
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      </div>
    </PanelShell>
  );
};
