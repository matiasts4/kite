import React, { useState, useMemo, useEffect, useRef } from 'react';
import {
  Bot,
  Columns2,
  Gauge,
  Kanban,
  LayoutGrid,
  Mic,
  PanelLeft,
  PanelRight,
  Puzzle,
  Radar,
  Rows2,
  Save,
  Search,
  Settings,
  Sparkles,
  Terminal,
  X,
} from 'lucide-react';
import { getShortcuts, getPlatform } from '../../lib/shortcuts/shortcutsRegistry';
import { SupportedPlatform } from '../../lib/shortcuts/types';
import { CODE_LAUNCH_ENGINES, engineLogo } from '../code/engineCatalog';
import { openWorkspaceStage } from '../../lib/stages/stageRegistry';
import { openMarketplace } from '../../lib/marketplaceNav';
import { dispatchPanelCommand } from '../../lib/panels/panelCommands';
import {
  evaluateModShowWhen,
  getModHostSnapshot,
} from '../../lib/mods/modHostContext';
import { dispatchModIntent } from '../../lib/mods/modIntentDispatcher';
import { modAllowsDock } from '../../lib/mods/modRegistry';
import { useRegionModsForSlot } from '../../lib/mods/useRegionMods';
import type { AgentProfile } from '../../types';
import { Icon } from '../ui/Icon';
import './commandPalette.css';

export interface CommandPaletteItem {
  id: string;
  label: string;
  subtitle?: string;
  category: 'Spawn Agent' | 'Agents' | 'Modes' | 'Navigation' | 'Terminal' | 'Voice' | 'Mods';
  shortcutId?: string;
  iconUrl?: string | null;
  glyph?: React.ReactNode;
  keywords?: string[];
  run: () => void;
}

export interface CommandPaletteModalProps {
  isOpen: boolean;
  onClose: () => void;
  workspaceId?: string | null;
  agents?: AgentProfile[];
  onLaunchAgent?: (engineId: string, displayName: string) => void;
  onSelectAgent?: (agentId: string) => void;
  onSelectMode?: (mode: 'agent' | 'code' | 'chat') => void;
  onToggleSidebar?: () => void;
  onToggleDock?: () => void;
  onToggleOperator?: () => void;
  onToggleVoice?: () => void;
  onOpenSettings?: (tab?: string) => void;
  onNewTerminal?: () => void;
  onSplitPane?: (axis: 'vertical' | 'horizontal') => void;
  onClosePane?: () => void;
  onSaveFile?: () => void;
  platform?: SupportedPlatform;
}

const ENGINE_SEARCH_ALIASES: Record<string, string[]> = {
  'claude-code': ['cloud', 'claude', 'anthropic', 'sonnet', 'opus'],
  codex: ['codex', 'openai', 'chatgpt', 'gpt'],
  cursor: ['cursor', 'anysphere'],
  gemini: ['gemini', 'google', 'deepmind'],
  'github-copilot': ['copilot', 'github', 'microsoft'],
  droid: ['droid', 'factory'],
  'open-code': ['opencode', 'open code', 'free'],
  'deep-seek': ['deepseek', 'deep seek', 'r1'],
  grok: ['grok', 'xai', 'elon', 'twitter'],
  kimi: ['kimi', 'moonshot'],
  amp: ['amp', 'sourcegraph'],
  antigravity: ['antigravity', 'anti gravity', 'google', 'deepmind', 'agy'],
  'gentle-shell': ['gentle', 'gentle shell', 'terminal'],
  aider: ['aider', 'cli'],
  muse: ['muse'],
};

export const CommandPaletteModal: React.FC<CommandPaletteModalProps> = ({
  isOpen,
  onClose,
  workspaceId,
  agents = [],
  onLaunchAgent,
  onSelectAgent,
  onSelectMode,
  onToggleSidebar,
  onToggleDock,
  onToggleOperator,
  onToggleVoice,
  onOpenSettings,
  onNewTerminal,
  onSplitPane,
  onClosePane,
  onSaveFile,
  platform: propPlatform,
}) => {
  const platform = propPlatform || getPlatform();
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const shortcuts = useMemo(() => getShortcuts(platform), [platform, isOpen]);
  const { enabledMods: paletteMods, getConfig: getPaletteModConfig } = useRegionModsForSlot(
    'command-palette.commands',
    { workspaceId }
  );

  const allItems: CommandPaletteItem[] = useMemo(() => {
    const list: CommandPaletteItem[] = [];

    // 1. Engine Spawning
    for (const engine of CODE_LAUNCH_ENGINES) {
      const aliases = ENGINE_SEARCH_ALIASES[engine.wireId] || [];
      list.push({
        id: `spawn-${engine.wireId}`,
        label: `Spawn ${engine.displayName}`,
        subtitle: `${engine.vendor} · Start agent session in workspace`,
        category: 'Spawn Agent',
        iconUrl: engineLogo(engine.wireId),
        keywords: [
          engine.wireId,
          engine.displayName.toLowerCase(),
          engine.shortDisplayName.toLowerCase(),
          engine.vendor.toLowerCase(),
          ...aliases,
        ],
        run: () => {
          onLaunchAgent?.(engine.wireId, engine.displayName);
        },
      });
    }

    // 2. Existing Custom Saved Agents
    for (const agent of agents) {
      list.push({
        id: `agent-${agent.id}`,
        label: `Open agent ${agent.name}`,
        subtitle: `${agent.engine} · ${agent.purpose || 'Saved agent'}`,
        category: 'Agents',
        iconUrl: agent.avatar || engineLogo(agent.engine),
        keywords: [agent.name.toLowerCase(), agent.engine.toLowerCase(), (agent.purpose || '').toLowerCase()],
        run: () => {
          onSelectAgent?.(agent.id);
        },
      });
    }

    // 3. Navigation & Mode Switchers
    list.push(
      {
        id: 'mode-agent',
        label: 'Switch to Agent Mode',
        subtitle: 'Agents and orchestration inside Thread mode',
        category: 'Modes',
        shortcutId: 'mode-agent',
        glyph: <Icon icon={Bot} size={14} strokeWidth={1.75} className="command-palette-item__glyph" />,
        keywords: ['agent', 'agents', 'mode'],
        run: () => onSelectMode?.('agent'),
      },
      {
        id: 'mode-code',
        label: 'Switch to Code Workspace Mode',
        subtitle: 'Multi-pane workspace with terminals and editor',
        category: 'Modes',
        shortcutId: 'mode-code',
        glyph: <Icon icon={Terminal} size={14} strokeWidth={1.75} className="command-palette-item__glyph" />,
        keywords: ['code', 'workspace', 'panes', 'terminals'],
        run: () => onSelectMode?.('code'),
      },
      {
        id: 'mode-chat',
        label: 'Switch to Chat Mode',
        subtitle: 'Conversational thread and model query mode',
        category: 'Modes',
        shortcutId: 'mode-chat',
        glyph: <Icon icon={Sparkles} size={14} strokeWidth={1.75} className="command-palette-item__glyph" />,
        keywords: ['chat', 'conversation', 'thread'],
        run: () => onSelectMode?.('chat'),
      },
      {
        id: 'stage-command-center',
        label: 'Open Command Center Stage',
        subtitle: 'Live subagents, provider quotas, and active threads overview',
        category: 'Modes',
        glyph: <Icon icon={Radar} size={14} strokeWidth={1.75} className="command-palette-item__glyph" />,
        keywords: ['command center', 'stage', 'mission', 'overview', 'subagents', 'quotas'],
        run: () => openWorkspaceStage('command-center'),
      },
      {
        id: 'stage-plans-board',
        label: 'Open Plans & Tasks Board Stage',
        subtitle: 'Kanban board over workspace tasks and ODD specifications',
        category: 'Modes',
        glyph: <Icon icon={Kanban} size={14} strokeWidth={1.75} className="command-palette-item__glyph" />,
        keywords: ['plans', 'board', 'kanban', 'tasks', 'odd', 'stage'],
        run: () => openWorkspaceStage('plans-board'),
      },
      {
        id: 'open-dock-quotas',
        label: 'Open Quotas & Cost Telemetry Panel',
        subtitle: 'Inspect provider quota gauges and reset countdowns in Dock',
        category: 'Navigation',
        glyph: <Icon icon={Gauge} size={14} strokeWidth={1.75} className="command-palette-item__glyph" />,
        keywords: ['quotas', 'cost', 'telemetry', 'usage', 'gauges', 'panel'],
        run: () => dispatchPanelCommand({ type: 'panel.open', panelId: 'quotas' }),
      },
      {
        id: 'open-dock-skills',
        label: 'Open Skills & Quick Actions Panel',
        subtitle: 'Search installed plugin skills and quick workspace actions in Dock',
        category: 'Navigation',
        glyph: <Icon icon={Sparkles} size={14} strokeWidth={1.75} className="command-palette-item__glyph" />,
        keywords: ['skills', 'quick actions', 'plugins', 'prompts', 'panel'],
        run: () => dispatchPanelCommand({ type: 'panel.open', panelId: 'skills' }),
      },
      {
        id: 'toggle-sidebar',
        label: 'Toggle Lateral Sidebar',
        subtitle: 'Show or hide the left sidebar',
        category: 'Navigation',
        shortcutId: 'toggle-sidebar',
        glyph: <Icon icon={PanelLeft} size={14} strokeWidth={1.75} className="command-palette-item__glyph" />,
        keywords: ['sidebar', 'left', 'panel', 'lateral'],
        run: () => onToggleSidebar?.(),
      },
      {
        id: 'toggle-dock',
        label: 'Toggle Right Dock / Browser',
        subtitle: 'Show or hide the right dock and web browser',
        category: 'Modes',
        shortcutId: 'toggle-dock',
        glyph: <Icon icon={PanelRight} size={14} strokeWidth={1.75} className="command-palette-item__glyph" />,
        keywords: ['dock', 'browser', 'right panel'],
        run: () => onToggleDock?.(),
      },
      {
        id: 'toggle-operator',
        label: 'Toggle Voice & Operations Assistant',
        subtitle: 'Open or minimize the floating voice and operations assistant',
        category: 'Voice',
        shortcutId: 'toggle-operator',
        glyph: <Icon icon={Sparkles} size={14} strokeWidth={1.75} className="command-palette-item__glyph" />,
        keywords: ['zed', 'assistant', 'operator', 'voice', 'orb'],
        run: () => onToggleOperator?.(),
      },
      {
        id: 'dictation-toggle',
        label: 'Toggle Voice Dictation',
        subtitle: 'Start or stop voice-to-text recording',
        category: 'Voice',
        shortcutId: 'dictation-toggle',
        glyph: <Icon icon={Mic} size={14} strokeWidth={1.75} className="command-palette-item__glyph" />,
        keywords: ['voice', 'dictation', 'microphone'],
        run: () => onToggleVoice?.(),
      },
      {
        id: 'open-marketplace',
        label: 'Abrir Galería de Layouts y Mods',
        subtitle: 'Explorar e instalar layouts y mods interactivos para tu espacio',
        category: 'Navigation',
        glyph: (
          <Icon
            icon={LayoutGrid}
            size={14}
            strokeWidth={1.75}
            className="command-palette-item__glyph"
          />
        ),
        keywords: ['galeria', 'galería', 'marketplace', 'layouts', 'mods', 'templates', 'themes'],
        run: () => openMarketplace(),
      },
      {
        id: 'open-settings',
        label: 'Open Settings',
        subtitle: 'Open the global settings panel',
        category: 'Navigation',
        shortcutId: 'open-settings',
        glyph: <Icon icon={Settings} size={14} strokeWidth={1.75} className="command-palette-item__glyph" />,
        keywords: ['settings', 'preferences', 'options'],
        run: () => onOpenSettings?.(),
      },
      {
        id: 'open-shortcuts',
        label: 'Open Keyboard Shortcuts',
        subtitle: 'View and customize all keyboard shortcuts',
        category: 'Navigation',
        glyph: <Icon icon={Settings} size={14} strokeWidth={1.75} className="command-palette-item__glyph" />,
        keywords: ['shortcuts', 'keybindings', 'keyboard', 'keys'],
        run: () => onOpenSettings?.('keybindings'),
      },
      {
        id: 'new-terminal',
        label: 'Open New Terminal Session',
        subtitle: 'Open a new PowerShell/Bash terminal in the active workspace',
        category: 'Terminal',
        shortcutId: 'new-terminal',
        glyph: <Icon icon={Terminal} size={14} strokeWidth={1.75} className="command-palette-item__glyph" />,
        keywords: ['terminal', 'console', 'shell', 'bash', 'powershell'],
        run: () => onNewTerminal?.(),
      },
      {
        id: 'split-vertical',
        label: 'Split Pane Vertically',
        subtitle: 'Split the focused pane into two side-by-side columns',
        category: 'Terminal',
        shortcutId: 'split-vertical',
        glyph: <Icon icon={Columns2} size={14} strokeWidth={1.75} className="command-palette-item__glyph" />,
        keywords: ['split', 'vertical', 'column'],
        run: () => onSplitPane?.('vertical'),
      },
      {
        id: 'split-horizontal',
        label: 'Split Pane Horizontally',
        subtitle: 'Split the focused pane into top and bottom rows',
        category: 'Terminal',
        shortcutId: 'split-horizontal',
        glyph: <Icon icon={Rows2} size={14} strokeWidth={1.75} className="command-palette-item__glyph" />,
        keywords: ['split', 'horizontal', 'row'],
        run: () => onSplitPane?.('horizontal'),
      },
      {
        id: 'close-pane',
        label: 'Close Active Pane',
        subtitle: 'Close the focused terminal or editor pane',
        category: 'Terminal',
        shortcutId: 'close-pane',
        glyph: <Icon icon={X} size={14} strokeWidth={1.75} className="command-palette-item__glyph" />,
        keywords: ['close', 'pane', 'panel'],
        run: () => onClosePane?.(),
      },
      {
        id: 'save-file',
        label: 'Save Active File',
        subtitle: 'Save changes to the active file in FilesView',
        category: 'Terminal',
        shortcutId: 'save-file',
        glyph: <Icon icon={Save} size={14} strokeWidth={1.75} className="command-palette-item__glyph" />,
        keywords: ['save', 'file'],
        run: () => onSaveFile?.(),
      }
    );

    // 4. Contributed Mod Commands (`command-palette.commands`, zero layout-switching commands)
    if (paletteMods.length > 0) {
      const hostSnapshot = getModHostSnapshot();
      for (const activeMod of paletteMods) {
        const { manifest } = activeMod;
        const modConfig = getPaletteModConfig(manifest.id, workspaceId);
        let contributed = 0;
        let hiddenByShowWhen = false;

        for (const widget of manifest.widgets) {
          if (
            widget.slots &&
            widget.slots.length > 0 &&
            !widget.slots.includes('command-palette.commands')
          ) {
            continue;
          }
          if (widget.showWhen && !evaluateModShowWhen(widget.showWhen, hostSnapshot, modConfig)) {
            hiddenByShowWhen = true;
            continue;
          }
          const intent = widget.intent ?? widget.action;
          if (!intent) continue;
          if (
            typeof intent === 'object' &&
            intent.type === 'command.run' &&
            /^layout[.:_-]/i.test(intent.commandId)
          ) {
            continue;
          }
          const cmdLabel = widget.actionLabel ?? widget.label;
          contributed += 1;
          list.push({
            id: `mod-${manifest.id}-${widget.id}`,
            label: cmdLabel,
            subtitle: `${manifest.name} · ${widget.label !== cmdLabel ? widget.label : manifest.description}`,
            category: 'Mods',
            glyph: (
              <Icon
                icon={Puzzle}
                size={14}
                strokeWidth={1.75}
                className="command-palette-item__glyph"
              />
            ),
            keywords: [
              'mod',
              'mods',
              manifest.id,
              manifest.name.toLowerCase(),
              widget.id,
              widget.label.toLowerCase(),
              ...manifest.tags.map((t) => t.toLowerCase()),
            ],
            run: () => {
              dispatchModIntent(intent, {
                explicitUserGesture: true,
                sourceModId: manifest.id,
              });
            },
          });
        }

        if (contributed === 0 && !hiddenByShowWhen && modAllowsDock(manifest)) {
          list.push({
            id: `mod-${manifest.id}-open`,
            label: `Open ${manifest.name}`,
            subtitle: `${manifest.name} · ${manifest.description}`,
            category: 'Mods',
            glyph: (
              <Icon
                icon={Puzzle}
                size={14}
                strokeWidth={1.75}
                className="command-palette-item__glyph"
              />
            ),
            keywords: [
              'mod',
              'mods',
              manifest.id,
              manifest.name.toLowerCase(),
              ...manifest.tags.map((t) => t.toLowerCase()),
            ],
            run: () => {
              dispatchModIntent(
                { type: 'mod.openDock', modId: manifest.id },
                { explicitUserGesture: true, sourceModId: manifest.id }
              );
            },
          });
        }
      }
    }

    return list;
  }, [
    agents,
    isOpen,
    paletteMods,
    getPaletteModConfig,
    workspaceId,
    onLaunchAgent,
    onSelectAgent,
    onSelectMode,
    onToggleSidebar,
    onToggleDock,
    onToggleOperator,
    onToggleVoice,
    onOpenSettings,
    onNewTerminal,
    onSplitPane,
    onClosePane,
    onSaveFile,
  ]);

  const filtered = useMemo(() => {
    if (!query.trim()) return allItems;
    const rawQ = query.toLowerCase().trim();
    // Normalize spaces and hyphens for flexible queries (e.g. "anti gravity" -> "antigravity")
    const collapsedQ = rawQ.replace(/[\s\-_]+/g, '');

    return allItems.filter((item) => {
      const rawLabel = item.label.toLowerCase();
      const rawSubtitle = (item.subtitle || '').toLowerCase();
      const rawCategory = item.category.toLowerCase();

      const collapsedLabel = rawLabel.replace(/[\s\-_]+/g, '');
      const collapsedSubtitle = rawSubtitle.replace(/[\s\-_]+/g, '');

      // Check standard inclusion
      if (
        rawLabel.includes(rawQ) ||
        rawSubtitle.includes(rawQ) ||
        rawCategory.includes(rawQ) ||
        collapsedLabel.includes(collapsedQ) ||
        collapsedSubtitle.includes(collapsedQ)
      ) {
        return true;
      }

      // Check keywords
      if (item.keywords) {
        return item.keywords.some((kw) => {
          const kwLow = kw.toLowerCase();
          const kwCollapsed = kwLow.replace(/[\s\-_]+/g, '');
          return kwLow.includes(rawQ) || kwCollapsed.includes(collapsedQ);
        });
      }

      return false;
    });
  }, [allItems, query]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [filtered]);

  useEffect(() => {
    if (isOpen) {
      setQuery('');
      setSelectedIndex(0);
      setTimeout(() => inputRef.current?.focus(), 50);
    }
  }, [isOpen]);

  // Scroll selected element into view smoothly
  useEffect(() => {
    if (!listRef.current) return;
    const selectedElement = listRef.current.querySelector(
      `[data-index="${selectedIndex}"]`
    ) as HTMLElement | null;
    if (selectedElement && typeof selectedElement.scrollIntoView === 'function') {
      selectedElement.scrollIntoView({ block: 'nearest' });
    }
  }, [selectedIndex]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedIndex((prev) => (prev + 1) % Math.max(1, filtered.length));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIndex((prev) => (prev - 1 + filtered.length) % Math.max(1, filtered.length));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const selected = filtered[selectedIndex];
      if (selected) {
        selected.run();
        onClose();
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    }
  };

  if (!isOpen) return null;

  return (
    <div
      className="command-palette-overlay"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-label="Command palette and agent launcher"
    >
      <div className="command-palette-card">
        <div className="command-palette-search-wrapper">
          <Icon
            icon={Search}
            size={18}
            strokeWidth={1.75}
            className="command-palette-search-icon"
          />
          <input
            ref={inputRef}
            type="text"
            className="command-palette-input"
            placeholder="Type a command or agent provider (e.g. antigravity, claude, opencode)…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
          />
        </div>

        <div className="command-palette-list" ref={listRef} role="listbox">
          {filtered.length === 0 ? (
            <div className="px-4 py-6 text-center" style={{ color: 'var(--text-faint)' }}>
              No agents or commands found for &ldquo;{query}&rdquo;.
            </div>
          ) : (
            filtered.map((item, idx) => {
              const shortcut = item.shortcutId
                ? shortcuts.find((s) => s.id === item.shortcutId)
                : undefined;
              const keys = shortcut ? shortcut.customKeys || shortcut.defaultKeys : [];
              const isSelected = idx === selectedIndex;
              const isSpawn = item.category === 'Spawn Agent';

              return (
                <button
                  key={item.id}
                  data-index={idx}
                  type="button"
                  className={`command-palette-item ${isSelected ? 'command-palette-item--selected' : ''}`}
                  onClick={() => {
                    item.run();
                    onClose();
                  }}
                  onMouseEnter={() => setSelectedIndex(idx)}
                  role="option"
                  aria-selected={isSelected}
                >
                  <div className="command-palette-item__label-group">
                    <div className="command-palette-item__icon-container">
                      {item.iconUrl ? (
                        <img
                          src={item.iconUrl}
                          alt=""
                          className="command-palette-item__logo"
                          onError={(e) => {
                            // Hide broken image and fall back to clean glyph
                            (e.target as HTMLElement).style.display = 'none';
                          }}
                        />
                      ) : item.glyph ? (
                        item.glyph
                      ) : (
                        <Icon
                          icon={Terminal}
                          size={14}
                          strokeWidth={1.75}
                          className="command-palette-item__glyph"
                        />
                      )}
                    </div>

                    <div className="command-palette-item__text-group">
                      <span className="command-palette-item__label">{item.label}</span>
                      {item.subtitle && (
                        <span className="command-palette-item__subtitle">{item.subtitle}</span>
                      )}
                    </div>
                  </div>

                  <div className="command-palette-item__meta">
                    <span
                      className={`command-palette-item__category ${
                        isSpawn ? 'command-palette-item__category--spawn' : ''
                      }`}
                    >
                      {item.category}
                    </span>

                    {keys.length > 0 && (
                      <div className="command-palette-item__shortcut">
                        {keys.map((k, kIdx) => (
                          <kbd key={kIdx} className="command-palette-kbd">
                            {k}
                          </kbd>
                        ))}
                      </div>
                    )}
                  </div>
                </button>
              );
            })
          )}
        </div>

        <div className="command-palette-footer">
          <div className="command-palette-footer-hints">
            <span>
              <kbd className="command-palette-kbd">↑</kbd> <kbd className="command-palette-kbd">↓</kbd> Navigate
            </span>
            <span>
              <kbd className="command-palette-kbd">↵</kbd> Run / Spawn
            </span>
            <span>
              <kbd className="command-palette-kbd">Esc</kbd> Close
            </span>
          </div>
          <span>Kite Command & Agent Dispatcher</span>
        </div>
      </div>
    </div>
  );
};
