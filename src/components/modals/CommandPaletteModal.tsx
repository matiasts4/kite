import React, { useState, useMemo, useEffect, useRef } from 'react';
import {
  Bot,
  Columns2,
  Gauge,
  Kanban,
  LayoutGrid,
  Mic,
  PanelBottom,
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
import { useRegionMods, useRegionModsForSlot } from '../../lib/mods/useRegionMods';
import {
  listInstalledPlugins,
  type PluginRecordDto,
} from '../../lib/ipc/pluginRuntime';
import type { AgentProfile } from '../../types';
import { Icon } from '../ui/Icon';
import { BrandLogo } from '../ui/BrandLogo';
import { useMessages } from '../../lib/i18n';
import { rightDockChromeMessages } from '../../lib/i18n/messages/rightDockChrome';
import { readStatusBarPrefs, saveStatusBarPrefs } from '../status-bar/statusBarPrefs';
import './commandPalette.css';

export interface CommandPaletteItem {
  id: string;
  label: string;
  subtitle?: string;
  category: string;
  isSpawn?: boolean;
  shortcutId?: string;
  engineId?: string;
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
  const { t } = useMessages(rightDockChromeMessages);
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
  const { enabledMods: allEnabledMods } = useRegionMods();
  const [installedPlugins, setInstalledPlugins] = useState<PluginRecordDto[]>([]);

  useEffect(() => {
    if (!isOpen) return undefined;
    let cancelled = false;
    listInstalledPlugins({ workspaceId })
      .then((plugins) => {
        if (!cancelled && Array.isArray(plugins)) {
          setInstalledPlugins(plugins);
        }
      })
      .catch(() => {
        if (!cancelled) setInstalledPlugins([]);
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, workspaceId]);

  const allItems: CommandPaletteItem[] = useMemo(() => {
    const list: CommandPaletteItem[] = [];

    // 1. Engine Spawning
    for (const engine of CODE_LAUNCH_ENGINES) {
      const aliases = ENGINE_SEARCH_ALIASES[engine.wireId] || [];
      list.push({
        id: `spawn-${engine.wireId}`,
        label: t('paletteSpawnLabel', { name: engine.displayName }),
        subtitle: t('paletteSpawnSubtitle', { vendor: engine.vendor }),
        category: t('paletteCategorySpawn'),
        isSpawn: true,
        engineId: engine.wireId,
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
        label: t('paletteOpenAgentLabel', { name: agent.name }),
        subtitle: `${agent.engine} · ${agent.purpose || t('paletteSavedAgentFallback')}`,
        category: t('paletteCategoryAgents'),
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
        label: t('paletteModeAgentLabel'),
        subtitle: t('paletteModeAgentSubtitle'),
        category: t('paletteCategoryModes'),
        shortcutId: 'mode-agent',
        glyph: <Icon icon={Bot} size={14} strokeWidth={1.75} className="command-palette-item__glyph" />,
        keywords: ['agent', 'agents', 'mode', 'agente', 'agentes', 'modo'],
        run: () => onSelectMode?.('agent'),
      },
      {
        id: 'mode-code',
        label: t('paletteModeCodeLabel'),
        subtitle: t('paletteModeCodeSubtitle'),
        category: t('paletteCategoryModes'),
        shortcutId: 'mode-code',
        glyph: <Icon icon={Terminal} size={14} strokeWidth={1.75} className="command-palette-item__glyph" />,
        keywords: ['code', 'workspace', 'panes', 'terminals', 'código', 'espacio'],
        run: () => onSelectMode?.('code'),
      },
      {
        id: 'mode-chat',
        label: t('paletteModeChatLabel'),
        subtitle: t('paletteModeChatSubtitle'),
        category: t('paletteCategoryModes'),
        shortcutId: 'mode-chat',
        glyph: <Icon icon={Sparkles} size={14} strokeWidth={1.75} className="command-palette-item__glyph" />,
        keywords: ['chat', 'conversation', 'thread', 'conversación', 'hilo'],
        run: () => onSelectMode?.('chat'),
      },
      {
        id: 'stage-command-center',
        label: t('paletteStageCommandCenterLabel'),
        subtitle: t('paletteStageCommandCenterSubtitle'),
        category: t('paletteCategoryModes'),
        glyph: <Icon icon={Radar} size={14} strokeWidth={1.75} className="command-palette-item__glyph" />,
        keywords: ['command center', 'stage', 'mission', 'overview', 'subagents', 'quotas', 'centro de mando'],
        run: () => openWorkspaceStage('command-center'),
      },
      {
        id: 'stage-plans-board',
        label: t('paletteStagePlansBoardLabel'),
        subtitle: t('paletteStagePlansBoardSubtitle'),
        category: t('paletteCategoryModes'),
        glyph: <Icon icon={Kanban} size={14} strokeWidth={1.75} className="command-palette-item__glyph" />,
        keywords: ['plans', 'board', 'kanban', 'tasks', 'odd', 'stage', 'planes', 'tareas', 'tablero'],
        run: () => openWorkspaceStage('plans-board'),
      },
      {
        id: 'open-dock-quotas',
        label: t('paletteDockQuotasLabel'),
        subtitle: t('paletteDockQuotasSubtitle'),
        category: t('paletteCategoryNavigation'),
        glyph: <Icon icon={Gauge} size={14} strokeWidth={1.75} className="command-palette-item__glyph" />,
        keywords: ['quotas', 'cost', 'telemetry', 'usage', 'gauges', 'panel', 'cuotas', 'telemetría'],
        run: () => dispatchPanelCommand({ type: 'panel.open', panelId: 'quotas' }),
      },
      {
        id: 'open-dock-skills',
        label: t('paletteDockSkillsLabel'),
        subtitle: t('paletteDockSkillsSubtitle'),
        category: t('paletteCategoryNavigation'),
        glyph: <Icon icon={Sparkles} size={14} strokeWidth={1.75} className="command-palette-item__glyph" />,
        keywords: ['skills', 'quick actions', 'plugins', 'prompts', 'panel', 'habilidades'],
        run: () => dispatchPanelCommand({ type: 'panel.open', panelId: 'skills' }),
      },
      {
        id: 'toggle-sidebar',
        label: t('paletteToggleSidebarLabel'),
        subtitle: t('paletteToggleSidebarSubtitle'),
        category: t('paletteCategoryNavigation'),
        shortcutId: 'toggle-sidebar',
        glyph: <Icon icon={PanelLeft} size={14} strokeWidth={1.75} className="command-palette-item__glyph" />,
        keywords: ['sidebar', 'left', 'panel', 'lateral', 'barra lateral'],
        run: () => onToggleSidebar?.(),
      },
      {
        id: 'toggle-dock',
        label: t('paletteToggleDockLabel'),
        subtitle: t('paletteToggleDockSubtitle'),
        category: t('paletteCategoryModes'),
        shortcutId: 'toggle-dock',
        glyph: <Icon icon={PanelRight} size={14} strokeWidth={1.75} className="command-palette-item__glyph" />,
        keywords: ['dock', 'browser', 'right panel', 'navegador'],
        run: () => onToggleDock?.(),
      },
      {
        id: 'toggle-status-bar',
        label: t('paletteToggleStatusBarLabel'),
        subtitle: t('paletteToggleStatusBarSubtitle'),
        category: t('paletteCategoryNavigation'),
        glyph: <Icon icon={PanelBottom} size={14} strokeWidth={1.75} className="command-palette-item__glyph" />,
        keywords: ['status bar', 'footer', 'telemetry', 'quotas', 'barra de estado', 'cuotas'],
        run: () => {
          const current = readStatusBarPrefs();
          saveStatusBarPrefs({ visible: !current.visible });
        },
      },
      {
        id: 'toggle-operator',
        label: t('paletteToggleOperatorLabel'),
        subtitle: t('paletteToggleOperatorSubtitle'),
        category: t('paletteCategoryVoice'),
        shortcutId: 'toggle-operator',
        glyph: <Icon icon={Sparkles} size={14} strokeWidth={1.75} className="command-palette-item__glyph" />,
        keywords: ['zed', 'assistant', 'operator', 'voice', 'orb', 'voz', 'asistente'],
        run: () => onToggleOperator?.(),
      },
      {
        id: 'dictation-toggle',
        label: t('paletteToggleVoiceLabel'),
        subtitle: t('paletteToggleVoiceSubtitle'),
        category: t('paletteCategoryVoice'),
        shortcutId: 'dictation-toggle',
        glyph: <Icon icon={Mic} size={14} strokeWidth={1.75} className="command-palette-item__glyph" />,
        keywords: ['voice', 'dictation', 'microphone', 'voz', 'dictado', 'micrófono'],
        run: () => onToggleVoice?.(),
      },
      {
        id: 'open-marketplace',
        label: t('paletteOpenMarketplaceLabel'),
        subtitle: t('paletteOpenMarketplaceSubtitle'),
        category: t('paletteCategoryNavigation'),
        glyph: (
          <Icon
            icon={LayoutGrid}
            size={14}
            strokeWidth={1.75}
            className="command-palette-item__glyph"
          />
        ),
        keywords: ['galeria', 'galería', 'gallery', 'marketplace', 'layouts', 'mods', 'templates', 'themes'],
        run: () => openMarketplace(),
      },
      {
        id: 'open-settings',
        label: t('paletteOpenSettingsLabel'),
        subtitle: t('paletteOpenSettingsSubtitle'),
        category: t('paletteCategoryNavigation'),
        shortcutId: 'open-settings',
        glyph: <Icon icon={Settings} size={14} strokeWidth={1.75} className="command-palette-item__glyph" />,
        keywords: ['settings', 'preferences', 'options', 'configuración', 'preferencias'],
        run: () => onOpenSettings?.(),
      },
      {
        id: 'open-shortcuts',
        label: t('paletteOpenShortcutsLabel'),
        subtitle: t('paletteOpenShortcutsSubtitle'),
        category: t('paletteCategoryNavigation'),
        glyph: <Icon icon={Settings} size={14} strokeWidth={1.75} className="command-palette-item__glyph" />,
        keywords: ['shortcuts', 'keybindings', 'keyboard', 'keys', 'atajos', 'teclado'],
        run: () => onOpenSettings?.('keybindings'),
      },
      {
        id: 'new-terminal',
        label: t('paletteNewTerminalLabel'),
        subtitle: t('paletteNewTerminalSubtitle'),
        category: t('paletteCategoryTerminal'),
        shortcutId: 'new-terminal',
        glyph: <Icon icon={Terminal} size={14} strokeWidth={1.75} className="command-palette-item__glyph" />,
        keywords: ['terminal', 'console', 'shell', 'bash', 'powershell'],
        run: () => onNewTerminal?.(),
      },
      {
        id: 'split-vertical',
        label: t('paletteSplitVerticalLabel'),
        subtitle: t('paletteSplitVerticalSubtitle'),
        category: t('paletteCategoryTerminal'),
        shortcutId: 'split-vertical',
        glyph: <Icon icon={Columns2} size={14} strokeWidth={1.75} className="command-palette-item__glyph" />,
        keywords: ['split', 'vertical', 'column', 'dividir', 'columna'],
        run: () => onSplitPane?.('vertical'),
      },
      {
        id: 'split-horizontal',
        label: t('paletteSplitHorizontalLabel'),
        subtitle: t('paletteSplitHorizontalSubtitle'),
        category: t('paletteCategoryTerminal'),
        shortcutId: 'split-horizontal',
        glyph: <Icon icon={Rows2} size={14} strokeWidth={1.75} className="command-palette-item__glyph" />,
        keywords: ['split', 'horizontal', 'row', 'dividir', 'fila'],
        run: () => onSplitPane?.('horizontal'),
      },
      {
        id: 'close-pane',
        label: t('paletteClosePaneLabel'),
        subtitle: t('paletteClosePaneSubtitle'),
        category: t('paletteCategoryTerminal'),
        shortcutId: 'close-pane',
        glyph: <Icon icon={X} size={14} strokeWidth={1.75} className="command-palette-item__glyph" />,
        keywords: ['close', 'pane', 'panel', 'cerrar'],
        run: () => onClosePane?.(),
      },
      {
        id: 'save-file',
        label: t('paletteSaveFileLabel'),
        subtitle: t('paletteSaveFileSubtitle'),
        category: t('paletteCategoryTerminal'),
        shortcutId: 'save-file',
        glyph: <Icon icon={Save} size={14} strokeWidth={1.75} className="command-palette-item__glyph" />,
        keywords: ['save', 'file', 'guardar', 'archivo'],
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
            category: t('paletteCategoryMods'),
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
            label: t('paletteOpenModLabel', { name: manifest.name }),
            subtitle: `${manifest.name} · ${manifest.description}`,
            category: t('paletteCategoryMods'),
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

    // 5. Declarative v3 Mod paletteCommands & Overlay launchers across all enabled Mods
    const seenModCmdIds = new Set<string>(list.map((item) => item.id));
    for (const activeMod of allEnabledMods) {
      const { manifest } = activeMod;
      if (manifest.paletteCommands && manifest.paletteCommands.length > 0) {
        for (const cmd of manifest.paletteCommands) {
          if (
            typeof cmd.intent === 'object' &&
            cmd.intent.type === 'command.run' &&
            /^layout[.:_-]/i.test(cmd.intent.commandId)
          ) {
            continue;
          }
          const itemId = `mod-cmd-${manifest.id}-${cmd.id}`;
          if (seenModCmdIds.has(itemId)) continue;
          seenModCmdIds.add(itemId);
          list.push({
            id: itemId,
            label: cmd.title,
            subtitle: cmd.subtitle ?? `${manifest.name} · ${manifest.description}`,
            category: t('paletteCategoryMods'),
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
              ...(cmd.keywords ?? []).map((kw) => kw.toLowerCase()),
              ...manifest.tags.map((tag) => tag.toLowerCase()),
            ],
            run: () => {
              dispatchModIntent(cmd.intent, {
                explicitUserGesture: true,
                sourceModId: manifest.id,
              });
            },
          });
        }
      } else if (manifest.overlay) {
        const itemId = `mod-${manifest.id}-overlay`;
        if (!seenModCmdIds.has(itemId)) {
          seenModCmdIds.add(itemId);
          const overlaySpec = manifest.overlay;
          list.push({
            id: itemId,
            label: `Open ${manifest.name} overlay`,
            subtitle: `${manifest.name} · ${manifest.description}`,
            category: t('paletteCategoryMods'),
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
              'overlay',
              manifest.id,
              manifest.name.toLowerCase(),
              ...manifest.tags.map((tag) => tag.toLowerCase()),
            ],
            run: () => {
              dispatchModIntent(
                {
                  type: 'overlay.open',
                  modId: manifest.id,
                  title: manifest.name,
                  kind: overlaySpec.kind,
                  ...(overlaySpec.widthPx !== undefined ? { widthPx: overlaySpec.widthPx } : {}),
                  ...(overlaySpec.heightPx !== undefined ? { heightPx: overlaySpec.heightPx } : {}),
                  ...(overlaySpec.anchor ? { anchor: overlaySpec.anchor } : {}),
                  ...(overlaySpec.closeOnBackdrop !== undefined
                    ? { closeOnBackdrop: overlaySpec.closeOnBackdrop }
                    : {}),
                },
                { explicitUserGesture: true, sourceModId: manifest.id }
              );
            },
          });
        }
      }
    }

    // 6. Enabled UI-capable Installed Plugins (uiContributions & hasWebUi sidecars)
    for (const plugin of installedPlugins) {
      if (!plugin.enabled) continue;
      const coveredSidecarIds = new Set<string>();
      const rawContribs = (
        plugin as PluginRecordDto & {
          uiContributions?: Array<{
            id: string;
            title: string;
            kind?: string;
            target?: string;
            placement?: string;
            overlayWidthPx?: number;
            overlayHeightPx?: number;
            paletteKeywords?: string[];
          }>;
        }
      ).uiContributions;

      if (Array.isArray(rawContribs)) {
        for (const contrib of rawContribs) {
          if (!contrib?.id || !contrib?.title) continue;
          const overlayKind = contrib.placement === 'overlay-popup' ? 'popup' : 'dialog';
          const isMcp = contrib.kind === 'mcp-app' || contrib.target?.startsWith('ui://');
          if (contrib.target) coveredSidecarIds.add(contrib.target.toLowerCase());
          list.push({
            id: `plugin-ui-${plugin.dirId}-${contrib.id}`,
            label: contrib.title,
            subtitle: `${plugin.displayName} · ${plugin.description}`,
            category: 'Plugins',
            glyph: (
              <Icon
                icon={Puzzle}
                size={14}
                strokeWidth={1.75}
                className="command-palette-item__glyph"
              />
            ),
            keywords: [
              'plugin',
              'plugins',
              plugin.name.toLowerCase(),
              plugin.displayName.toLowerCase(),
              ...(contrib.paletteKeywords ?? []).map((kw) => kw.toLowerCase()),
              ...plugin.keywords.map((kw) => kw.toLowerCase()),
            ],
            run: () => {
              if (isMcp) {
                const mcpServer = plugin.mcpServers[0]?.serverName || plugin.name;
                dispatchModIntent(
                  {
                    type: 'overlay.open',
                    mcpServerName: mcpServer,
                    ...(contrib.target ? { mcpResourceUri: contrib.target } : {}),
                    title: contrib.title,
                    kind: overlayKind,
                    ...(contrib.overlayWidthPx ? { widthPx: contrib.overlayWidthPx } : {}),
                    ...(contrib.overlayHeightPx ? { heightPx: contrib.overlayHeightPx } : {}),
                  },
                  { explicitUserGesture: true }
                );
              } else {
                const matchingSidecar =
                  plugin.sidecars.find(
                    (s) =>
                      s.namespacedId === contrib.target ||
                      s.sidecarId === contrib.target
                  ) ?? plugin.sidecars[0];
                const sidecarId =
                  matchingSidecar?.namespacedId ||
                  matchingSidecar?.sidecarId ||
                  contrib.target ||
                  plugin.dirId;
                dispatchModIntent(
                  {
                    type: 'overlay.open',
                    pluginSidecarId: sidecarId,
                    ...(matchingSidecar?.views?.[0]?.path
                      ? { viewPath: matchingSidecar.views[0].path }
                      : {}),
                    title: contrib.title,
                    kind: overlayKind,
                    ...(contrib.overlayWidthPx ? { widthPx: contrib.overlayWidthPx } : {}),
                    ...(contrib.overlayHeightPx ? { heightPx: contrib.overlayHeightPx } : {}),
                  },
                  { explicitUserGesture: true }
                );
              }
            },
          });
        }
      }

      for (const sidecar of plugin.sidecars) {
        if (!sidecar.hasWebUi) continue;
        if (
          coveredSidecarIds.has(sidecar.namespacedId.toLowerCase()) ||
          coveredSidecarIds.has(sidecar.sidecarId.toLowerCase())
        ) {
          continue;
        }
        const label = sidecar.displayName || plugin.displayName;
        list.push({
          id: `plugin-sidecar-${plugin.dirId}-${sidecar.sidecarId}`,
          label,
          subtitle: `${plugin.displayName} · ${sidecar.description || plugin.description}`,
          category: 'Plugins',
          glyph: (
            <Icon
              icon={Puzzle}
              size={14}
              strokeWidth={1.75}
              className="command-palette-item__glyph"
            />
          ),
          keywords: [
            'plugin',
            'sidecar',
            plugin.name.toLowerCase(),
            sidecar.sidecarId.toLowerCase(),
            ...plugin.keywords.map((kw) => kw.toLowerCase()),
          ],
          run: () => {
            dispatchModIntent(
              {
                type: 'overlay.open',
                pluginSidecarId: sidecar.namespacedId || sidecar.sidecarId,
                ...(sidecar.views?.[0]?.path ? { viewPath: sidecar.views[0].path } : {}),
                title: label,
                kind: 'dialog',
              },
              { explicitUserGesture: true }
            );
          },
        });
      }
    }

    return list;
  }, [
    t,
    agents,
    isOpen,
    paletteMods,
    allEnabledMods,
    installedPlugins,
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
      aria-label={t('paletteDialogLabel')}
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
            placeholder={t('palettePlaceholder')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
          />
        </div>

        <div className="command-palette-list" ref={listRef} role="listbox">
          {filtered.length === 0 ? (
            <div className="px-4 py-6 text-center" style={{ color: 'var(--text-faint)' }}>
              {t('paletteNoResults', { query })}
            </div>
          ) : (
            filtered.map((item, idx) => {
              const shortcut = item.shortcutId
                ? shortcuts.find((s) => s.id === item.shortcutId)
                : undefined;
              const keys = shortcut ? shortcut.customKeys || shortcut.defaultKeys : [];
              const isSelected = idx === selectedIndex;
              const isSpawn = Boolean(item.isSpawn);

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
                      {item.engineId ? (
                        <BrandLogo engine={item.engineId} size={18} />
                      ) : item.iconUrl ? (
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
              <kbd className="command-palette-kbd">↑</kbd> <kbd className="command-palette-kbd">↓</kbd> {t('paletteHintNavigate')}
            </span>
            <span>
              <kbd className="command-palette-kbd">↵</kbd> {t('paletteHintRun')}
            </span>
            <span>
              <kbd className="command-palette-kbd">Esc</kbd> {t('paletteHintClose')}
            </span>
          </div>
          <span>{t('paletteFooterBrand')}</span>
        </div>
      </div>
    </div>
  );
};
