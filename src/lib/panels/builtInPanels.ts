import React from 'react';
import {
  LayoutGridGlyph,
  GlobeGlyph,
  FolderGlyph,
  GitDiffGlyph,
  ListTodoGlyph,
  MessageSquareQuoteGlyph,
  SparklesGlyph,
  TimerGlyph,
  NotebookPenGlyph,
  FlameGlyph,
  SubagentsGlyph,
  TerminalGlyph,
  PresentationGlyph,
  SmartphoneGlyph,
} from '../../components/dockIcons';
import { PuzzleIcon } from '../../components/views/plugins/pluginIcons';
import {
  createPanelRegistry,
  type DockTabItem,
  type McpAppTabSpec,
  type PanelDefinition,
  type PanelIconName,
} from './panelRegistry';
import { getRegisteredModById } from '../mods/modRegistry';
import type { ModIconName } from '../mods/modTypes';

export type BuiltInPanelId =
  | 'agents'
  | 'browser'
  | 'mobile'
  | 'files'
  | 'diffs'
  | 'terminal'
  | 'tasks'
  | 'prompts'
  | 'voice-transcript'
  | 'quotas'
  | 'skills'
  | 'odd-tracker'
  | 'project-roadmap'
  | 'show'
  | 'sidecar'
  | 'mcp-app'
  | 'mod';

export function renderModIconGlyph(iconName?: ModIconName | null): React.ReactElement {
  switch (iconName) {
    case 'timer':
      return React.createElement(TimerGlyph);
    case 'notebook-pen':
      return React.createElement(NotebookPenGlyph);
    case 'flame':
      return React.createElement(FlameGlyph);
    case 'sparkles':
      return React.createElement(SparklesGlyph);
    case 'gauge':
      return renderQuotasGaugeGlyph();
    case 'list-todo':
      return renderOddTrackerGlyph();
    case 'presentation':
      return React.createElement(PresentationGlyph);
    case 'git-diff':
    case 'folder-git':
      return React.createElement(GitDiffGlyph);
    case 'layers':
      return React.createElement(LayoutGridGlyph);
    case 'activity':
    case 'radar':
      return React.createElement(SubagentsGlyph);
    default:
      return React.createElement(PuzzleIcon, { size: 12, strokeWidth: 1.65 });
  }
}

function renderVoiceTranscriptGlyph(): React.ReactElement {
  return React.createElement(
    'svg',
    {
      width: 13,
      height: 13,
      viewBox: '0 0 24 24',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 2,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
      'aria-hidden': 'true',
    },
    React.createElement('path', { d: 'M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z' }),
    React.createElement('path', { d: 'M19 10v2a7 7 0 0 1-14 0v-2' }),
    React.createElement('line', { x1: 12, y1: 19, x2: 12, y2: 22 })
  );
}

function renderQuotasGaugeGlyph(): React.ReactElement {
  return React.createElement(
    'svg',
    {
      width: 13,
      height: 13,
      viewBox: '0 0 24 24',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 2,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
      'aria-hidden': 'true',
    },
    React.createElement('path', { d: 'M12 14l4-4' }),
    React.createElement('path', { d: 'M3.34 19a10 10 0 1 1 17.32 0' })
  );
}

function renderSkillsSparklesGlyph(): React.ReactElement {
  return React.createElement(
    'svg',
    {
      width: 13,
      height: 13,
      viewBox: '0 0 24 24',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 2,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
      'aria-hidden': 'true',
    },
    React.createElement('path', {
      d: 'M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z',
    }),
    React.createElement('path', { d: 'M20 3v4' }),
    React.createElement('path', { d: 'M22 5h-4' })
  );
}

function renderOddTrackerGlyph(): React.ReactElement {
  return React.createElement(
    'svg',
    {
      width: 13,
      height: 13,
      viewBox: '0 0 24 24',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 2,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
      'aria-hidden': 'true',
    },
    React.createElement('path', { d: 'm3 17 2 2 4-4' }),
    React.createElement('path', { d: 'm3 7 2 2 4-4' }),
    React.createElement('path', { d: 'M13 6h8' }),
    React.createElement('path', { d: 'M13 12h8' }),
    React.createElement('path', { d: 'M13 18h8' })
  );
}

function renderProjectRoadmapGlyph(): React.ReactElement {
  return React.createElement(
    'svg',
    {
      width: 13,
      height: 13,
      viewBox: '0 0 24 24',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 2,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
      'aria-hidden': 'true',
    },
    React.createElement('circle', { cx: 6, cy: 19, r: 3 }),
    React.createElement('path', { d: 'M9 19h8.5a3.5 3.5 0 0 0 0-7h-11a3.5 3.5 0 0 1 0-7H15' }),
    React.createElement('circle', { cx: 18, cy: 5, r: 3 })
  );
}

function isValidMcpAppSpec(spec: unknown): spec is McpAppTabSpec {
  if (!spec || typeof spec !== 'object') return false;
  const candidate = spec as Record<string, unknown>;
  return (
    typeof candidate.serverName === 'string' &&
    candidate.serverName.trim().length > 0 &&
    typeof candidate.toolName === 'string' &&
    candidate.toolName.trim().length > 0 &&
    typeof candidate.resourceUri === 'string' &&
    candidate.resourceUri.trim().length > 0
  );
}

const RAW_BUILT_IN_PANELS: readonly PanelDefinition<BuiltInPanelId>[] = [
  {
    id: 'agents',
    kind: 'agents',
    title: 'Agents',
    tooltip: 'Agents & Subagents (Ctrl+Alt+S)',
    iconName: 'waypoints',
    category: 'workspace',
    allowMultiple: false,
    allowedRegions: ['right-dock', 'bottom-drawer'],
    defaultRegion: 'right-dock',
    pinned: true,
    closable: false,
    shortcut: 'Ctrl+Alt+S',
    showInNewTabMenu: false,
    legacyKinds: ['dashboard', 'subagents'],
    renderIcon: () => React.createElement(SubagentsGlyph),
  },
  {
    id: 'browser',
    kind: 'browser',
    title: 'Browser',
    tooltip: 'Browser',
    iconName: 'globe',
    category: 'tool',
    allowMultiple: false,
    allowedRegions: ['main-stage', 'bottom-drawer'],
    defaultRegion: 'main-stage',
    closable: true,
    showInNewTabMenu: false,
    renderIcon: () => React.createElement(GlobeGlyph),
  },
  {
    id: 'files',
    kind: 'files',
    title: 'Files',
    tooltip: 'Files',
    iconName: 'folder',
    category: 'workspace',
    allowMultiple: false,
    allowedRegions: ['right-dock', 'bottom-drawer'],
    defaultRegion: 'right-dock',
    closable: true,
    shortcut: 'Ctrl+Alt+F',
    showInNewTabMenu: true,
    lazyComponent: () => import('../../components/views/FilesView'),
    renderIcon: () => React.createElement(FolderGlyph),
  },
  {
    id: 'diffs',
    kind: 'diffs',
    title: 'Diffs',
    tooltip: 'Diffs & Changes',
    iconName: 'git-diff',
    category: 'workspace',
    allowMultiple: false,
    allowedRegions: ['right-dock', 'bottom-drawer'],
    defaultRegion: 'right-dock',
    closable: true,
    shortcut: 'Ctrl+Alt+D',
    showInNewTabMenu: true,
    lazyComponent: () => import('../../components/views/diffs/DiffsView'),
    renderIcon: () => React.createElement(GitDiffGlyph),
  },
  {
    id: 'terminal',
    kind: 'terminal',
    title: 'Terminal',
    tooltip: 'Terminal (Ctrl+Alt+T)',
    iconName: 'terminal',
    category: 'tool',
    allowMultiple: true,
    allowedRegions: ['right-dock', 'bottom-drawer'],
    defaultRegion: 'right-dock',
    closable: true,
    shortcut: 'Ctrl+Alt+T',
    showInNewTabMenu: true,
    lazyComponent: () => import('../../components/views/DockTerminalView'),
    renderIcon: () => React.createElement(TerminalGlyph),
    validateStoredTab: (raw: Record<string, unknown>): DockTabItem | null => {
      if (typeof raw.id !== 'string' || !raw.id.trim()) return null;
      const sessionId =
        typeof raw.terminalSessionId === 'string' && raw.terminalSessionId.trim()
          ? raw.terminalSessionId.trim()
          : null;
      if (!sessionId) return null;
      const engine =
        typeof raw.terminalEngine === 'string' && raw.terminalEngine.trim()
          ? raw.terminalEngine.trim()
          : 'powershell';
      const title =
        typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim() : null;
      return {
        id: raw.id,
        kind: 'terminal',
        url: null,
        title,
        terminalSessionId: sessionId,
        terminalEngine: engine,
      };
    },
    resolveTitle: (tab: DockTabItem): string => tab.title?.trim() || 'Terminal',
    resolveTooltip: (tab: DockTabItem): string => {
      const label = tab.title?.trim() || 'Terminal';
      const engine = tab.terminalEngine?.trim();
      if (engine && engine !== 'powershell') {
        return `${label} (${engine}) · Ctrl+Alt+T`;
      }
      return `${label} (Ctrl+Alt+T)`;
    },
  },
  {
    id: 'mobile',
    kind: 'mobile',
    title: 'Mobile',
    tooltip: 'Mobile Emulator (Ctrl+Alt+M)',
    iconName: 'smartphone',
    category: 'tool',
    allowMultiple: false,
    allowedRegions: ['right-dock', 'main-stage', 'bottom-drawer'],
    defaultRegion: 'right-dock',
    closable: true,
    shortcut: 'Ctrl+Alt+M',
    showInNewTabMenu: true,
    lazyComponent: () => import('../../components/views/mobile/MobileEmulatorView'),
    renderIcon: () => React.createElement(SmartphoneGlyph),
  },
  {
    id: 'tasks',
    kind: 'tasks',
    title: 'Tasks',
    tooltip: 'Tasks',
    iconName: 'list-todo',
    category: 'workspace',
    allowMultiple: false,
    allowedRegions: ['right-dock', 'bottom-drawer'],
    defaultRegion: 'right-dock',
    closable: true,
    showInNewTabMenu: false,
    renderIcon: () => React.createElement(ListTodoGlyph),
  },
  {
    id: 'prompts',
    kind: 'prompts',
    title: 'Prompts',
    tooltip: 'Prompts',
    iconName: 'message-square-quote',
    category: 'tool',
    allowMultiple: false,
    allowedRegions: ['right-dock'],
    defaultRegion: 'right-dock',
    closable: true,
    showInNewTabMenu: false,
    renderIcon: () => React.createElement(MessageSquareQuoteGlyph),
  },
  {
    id: 'voice-transcript',
    kind: 'voice-transcript',
    title: 'Voz',
    menuLabel: 'Transcripción de voz',
    tooltip: 'Transcripción de voz',
    iconName: 'mic',
    category: 'tool',
    allowMultiple: false,
    allowedRegions: ['overlay'],
    defaultRegion: 'overlay',
    closable: true,
    shortcut: '',
    showInNewTabMenu: false,
    renderIcon: renderVoiceTranscriptGlyph,
  },
  {
    id: 'quotas',
    kind: 'quotas',
    title: 'Cuotas y Costo',
    tooltip: 'Telemetría de Cuotas y Costo',
    iconName: 'gauge' as PanelIconName,
    category: 'tool',
    allowMultiple: false,
    allowedRegions: ['right-dock', 'bottom-drawer'],
    defaultRegion: 'right-dock',
    closable: true,
    showInNewTabMenu: false,
    renderIcon: renderQuotasGaugeGlyph,
  },
  {
    id: 'skills',
    kind: 'skills',
    title: 'Skills',
    tooltip: 'Skills & Quick Actions',
    iconName: 'sparkles',
    category: 'tool',
    allowMultiple: false,
    allowedRegions: ['right-dock'],
    defaultRegion: 'right-dock',
    closable: true,
    showInNewTabMenu: false,
    renderIcon: renderSkillsSparklesGlyph,
  },
  {
    id: 'odd-tracker',
    kind: 'odd-tracker',
    title: 'ODD Tracker',
    tooltip: 'ODD Progress Tracker',
    iconName: 'list-todo',
    category: 'workspace',
    allowMultiple: false,
    allowedRegions: ['right-dock', 'bottom-drawer'],
    defaultRegion: 'right-dock',
    closable: true,
    showInNewTabMenu: false,
    renderIcon: renderOddTrackerGlyph,
  },
  {
    id: 'project-roadmap',
    kind: 'project-roadmap',
    title: 'Roadmap',
    tooltip: 'Project Roadmap & Base Memory',
    iconName: 'waypoints',
    category: 'workspace',
    allowMultiple: false,
    allowedRegions: ['right-dock', 'bottom-drawer'],
    defaultRegion: 'right-dock',
    closable: true,
    showInNewTabMenu: false,
    renderIcon: renderProjectRoadmapGlyph,
  },
  {
    id: 'show',
    kind: 'show',
    title: 'Show',
    tooltip: 'Show Canvas — Interactive Visuals',
    iconName: 'presentation',
    category: 'tool',
    allowMultiple: false,
    allowedRegions: ['right-dock', 'bottom-drawer'],
    defaultRegion: 'right-dock',
    closable: true,
    showInNewTabMenu: false,
    renderIcon: () => React.createElement(PresentationGlyph),
  },
  {
    id: 'sidecar',
    kind: 'sidecar',
    title: 'Extension',
    iconName: 'puzzle',
    category: 'extension',
    allowMultiple: true,
    allowedRegions: ['right-dock', 'bottom-drawer'],
    defaultRegion: 'right-dock',
    closable: true,
    showInNewTabMenu: false,
    lazyComponent: () => import('../../components/views/SidecarPanelView'),
    renderIcon: () => React.createElement(PuzzleIcon, { size: 12, strokeWidth: 1.65 }),
    validateStoredTab: (raw: Record<string, unknown>): DockTabItem | null => {
      if (typeof raw.id !== 'string' || !raw.id.trim()) return null;
      if (typeof raw.sidecarId !== 'string' || !raw.sidecarId.trim()) return null;
      return {
        id: raw.id,
        kind: 'sidecar',
        url: null,
        sidecarId: raw.sidecarId.trim(),
        viewPath: typeof raw.viewPath === 'string' ? raw.viewPath : null,
        title: typeof raw.title === 'string' ? raw.title : null,
      };
    },
    resolveTitle: (tab: DockTabItem): string =>
      tab.title?.trim() || tab.sidecarId?.split('/').pop()?.trim() || 'Extension',
    resolveTooltip: (tab: DockTabItem): string => {
      const label = tab.title?.trim() || tab.sidecarId?.split('/').pop()?.trim() || 'Extension';
      return tab.title?.trim() && tab.sidecarId
        ? `${tab.title.trim()} (${tab.sidecarId})`
        : tab.sidecarId || label;
    },
  },
  {
    id: 'mcp-app',
    kind: 'mcp-app',
    title: 'MCP App',
    iconName: 'layout-grid',
    category: 'extension',
    allowMultiple: true,
    allowedRegions: ['right-dock', 'bottom-drawer'],
    defaultRegion: 'right-dock',
    closable: true,
    showInNewTabMenu: false,
    lazyComponent: () => import('../../components/views/plugins/McpAppFrame'),
    renderIcon: () => React.createElement(LayoutGridGlyph),
    validateStoredTab: (raw: Record<string, unknown>): DockTabItem | null => {
      if (typeof raw.id !== 'string' || !raw.id.trim()) return null;
      if (!isValidMcpAppSpec(raw.mcpAppSpec)) return null;
      return {
        id: raw.id,
        kind: 'mcp-app',
        url: null,
        title: typeof raw.title === 'string' ? raw.title : raw.mcpAppSpec.title ?? null,
        mcpAppSpec: {
          serverName: raw.mcpAppSpec.serverName,
          toolName: raw.mcpAppSpec.toolName,
          resourceUri: raw.mcpAppSpec.resourceUri,
          ...(typeof raw.mcpAppSpec.title === 'string' ? { title: raw.mcpAppSpec.title } : {}),
        },
      };
    },
    resolveTitle: (tab: DockTabItem): string =>
      tab.title?.trim() ||
      tab.mcpAppSpec?.title?.trim() ||
      tab.mcpAppSpec?.toolName ||
      'MCP App',
    resolveTooltip: (tab: DockTabItem): string => {
      const label =
        tab.title?.trim() ||
        tab.mcpAppSpec?.title?.trim() ||
        tab.mcpAppSpec?.toolName ||
        'MCP App';
      return tab.mcpAppSpec?.serverName ? `${label} (${tab.mcpAppSpec.serverName})` : label;
    },
  },
  {
    id: 'mod',
    kind: 'mod',
    title: 'Mod',
    iconName: 'sparkles',
    category: 'extension',
    allowMultiple: true,
    allowedRegions: ['right-dock', 'bottom-drawer'],
    defaultRegion: 'right-dock',
    closable: true,
    showInNewTabMenu: false,
    renderIcon: () => React.createElement(SparklesGlyph),
    resolveIcon: (tab: DockTabItem) => {
      const entry = tab.modId ? getRegisteredModById(tab.modId) : null;
      return renderModIconGlyph(entry?.manifest.iconName);
    },
    validateStoredTab: (raw: Record<string, unknown>): DockTabItem | null => {
      if (typeof raw.id !== 'string' || !raw.id.trim()) return null;
      if (typeof raw.modId !== 'string' || !raw.modId.trim()) return null;
      return {
        id: raw.id,
        kind: 'mod',
        url: null,
        modId: raw.modId.trim(),
        title: typeof raw.title === 'string' ? raw.title : null,
      };
    },
    resolveTitle: (tab: DockTabItem): string => {
      if (tab.title?.trim()) return tab.title.trim();
      if (tab.modId) {
        const entry = getRegisteredModById(tab.modId);
        if (entry?.manifest.name) return entry.manifest.name;
        return tab.modId;
      }
      return 'Mod';
    },
    resolveTooltip: (tab: DockTabItem): string => {
      const entry = tab.modId ? getRegisteredModById(tab.modId) : null;
      const title = tab.title?.trim() || entry?.manifest.name || tab.modId || 'Mod';
      return entry?.manifest.description ? `${title} — ${entry.manifest.description}` : title;
    },
  },
];

export const builtInPanelRegistry = createPanelRegistry(
  RAW_BUILT_IN_PANELS,
  () => React.createElement(SparklesGlyph)
);

export const BUILT_IN_PANELS: readonly PanelDefinition<BuiltInPanelId>[] =
  builtInPanelRegistry.list() as readonly PanelDefinition<BuiltInPanelId>[];
