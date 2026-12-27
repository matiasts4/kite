import React from 'react';
import {
  BarChart3,
  BookOpen,
  Crosshair,
  Database,
  Gauge,
  GitBranch,
  Layers,
  ListChecks,
  Map,
  MessageSquareQuote,
  Network,
  NotebookPen,
  Orbit,
  Plug,
  Presentation,
  Radar,
  Radio,
  Server,
  ShieldCheck,
  Terminal,
  Timer,
  Zap,
} from 'lucide-react';
import { getAppLocale, translate, type AppLocale } from '../../../lib/i18n';
import {
  settingsCustomizationMessages,
  type SettingsCustomizationMessageKey,
} from '../../../lib/i18n/messages/settingsCustomization';
import { hasModRenderer } from '../../../lib/mods/modRendererRegistry';
import type {
  ModCategory,
  ModDataSliceKey,
  ModDataSource,
  ModExtensionSlot,
  ModIconName,
  ModRuntimeKind,
} from '../../../lib/mods/modTypes';
import {
  GaugeIcon,
  PuzzleIcon,
  ScrollTextIcon,
  SparklesIcon,
  SquareTerminalIcon,
} from './icons';

export const SLOT_LABEL_KEYS: Record<ModExtensionSlot, SettingsCustomizationMessageKey> = {
  'right-dock': 'slotRightDock',
  'bottom-drawer': 'slotBottomDrawer',
  sidebar: 'slotSidebar',
  'status-bar': 'slotStatusBar',
  'sidebar.top-bar': 'slotSidebarTopBar',
  'sidebar.mod-dock': 'slotSidebarModDock',
  'sidebar.footer-slot': 'slotSidebarFooter',
  'thread-row.badge': 'slotThreadBadge',
  'workspace-row.badge': 'slotWorkspaceBadge',
  'agent-row.badge': 'slotAgentBadge',
  'composer.toolbar': 'slotComposerToolbar',
  'command-palette.commands': 'slotCommandPalette',
  'titlebar.pill': 'slotTitlebarPill',
};

export const SLOT_COMPACT_KEYS: Record<ModExtensionSlot, SettingsCustomizationMessageKey> = {
  'right-dock': 'slotCompactDock',
  'bottom-drawer': 'slotCompactBottomDrawer',
  sidebar: 'slotCompactSidebar',
  'status-bar': 'slotCompactStatusBar',
  'sidebar.top-bar': 'slotCompactSidebarTop',
  'sidebar.mod-dock': 'slotCompactSidebarDock',
  'sidebar.footer-slot': 'slotCompactSidebarFooter',
  'thread-row.badge': 'slotCompactThreadBadge',
  'workspace-row.badge': 'slotCompactWorkspaceBadge',
  'agent-row.badge': 'slotCompactAgentBadge',
  'composer.toolbar': 'slotCompactComposer',
  'command-palette.commands': 'slotCompactPalette',
  'titlebar.pill': 'slotCompactTitlebarPill',
};

export const PRIMARY_REGION_SET = new Set<ModExtensionSlot>([
  'right-dock',
  'bottom-drawer',
  'sidebar',
  'status-bar',
]);

export const CATEGORY_KEYS: Record<ModCategory, SettingsCustomizationMessageKey> = {
  telemetry: 'catTelemetry',
  workflow: 'catWorkflow',
  navigation: 'catNavigation',
  extension: 'catExtension',
};

export const SOURCE_KEYS: Record<ModDataSource | ModDataSliceKey, SettingsCustomizationMessageKey> = {
  agents: 'srcAgents',
  subagents: 'srcSubagents',
  threads: 'srcThreads',
  quotas: 'srcQuotas',
  tasks: 'srcTasks',
  diffs: 'srcDiffs',
  workspace: 'srcWorkspace',
  skills: 'srcSkills',
  oddSpecs: 'srcOddSpecs',
  git: 'srcGit',
  asks: 'srcAsks',
  ports: 'srcPorts',
  session: 'srcSession',
  mcp: 'srcMcp',
  context: 'srcContext',
};

export function getSlotLabel(
  slot: ModExtensionSlot,
  locale: AppLocale = getAppLocale()
): string {
  const key = SLOT_LABEL_KEYS[slot];
  return key ? translate(settingsCustomizationMessages, key, undefined, locale) : slot;
}

export function getSlotCompactLabel(
  slot: ModExtensionSlot,
  locale: AppLocale = getAppLocale()
): string {
  const key = SLOT_COMPACT_KEYS[slot];
  return key ? translate(settingsCustomizationMessages, key, undefined, locale) : slot;
}

export function getSourceLabel(
  source: ModDataSource | ModDataSliceKey,
  locale: AppLocale = getAppLocale()
): string {
  const key = SOURCE_KEYS[source];
  return key ? translate(settingsCustomizationMessages, key, undefined, locale) : source;
}

export function getModCategoryLabel(
  category: ModCategory,
  locale: AppLocale = getAppLocale()
): string {
  const key = CATEGORY_KEYS[category];
  return key ? translate(settingsCustomizationMessages, key, undefined, locale) : category;
}

export function runtimeBadgeLabel(
  kind: ModRuntimeKind,
  modId: string | undefined,
  locale: AppLocale
): string {
  if (kind === 'sandboxed-mcp') return translate(settingsCustomizationMessages, 'runtimeMcp', undefined, locale);
  if (kind === 'sandboxed-sidecar') return translate(settingsCustomizationMessages, 'runtimeSidecar', undefined, locale);
  if (modId && hasModRenderer(modId)) {
    return translate(settingsCustomizationMessages, 'runtimeInteractive', undefined, locale);
  }
  return translate(settingsCustomizationMessages, 'runtimeDeclarative', undefined, locale);
}

const GlyphSvg: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <svg
    aria-hidden="true"
    fill="none"
    height={15}
    stroke="currentColor"
    strokeLinecap="round"
    strokeLinejoin="round"
    strokeWidth={1.75}
    viewBox="0 0 24 24"
    width={15}
  >
    {children}
  </svg>
);

export const ModGlyph: React.FC<{ iconName: ModIconName; modId?: string }> = ({
  iconName,
  modId,
}) => {
  switch (modId) {
    case 'git-workbench':
    case 'git-timeline':
      return <GitBranch aria-hidden="true" size={15} strokeWidth={1.5} />;
    case 'plan-blueprint-map':
      return <Network aria-hidden="true" size={15} strokeWidth={1.5} />;
    case 'decisions-inbox':
    case 'approvals-triage':
      return <ShieldCheck aria-hidden="true" size={15} strokeWidth={1.5} />;
    case 'browser-annotator':
      return <Crosshair aria-hidden="true" size={15} strokeWidth={1.5} />;
    case 'interactive-docs':
      return <BookOpen aria-hidden="true" size={15} strokeWidth={1.5} />;
    case 'usage-insights':
    case 'quotas':
      return <BarChart3 aria-hidden="true" size={15} strokeWidth={1.5} />;
    case 'database-explorer':
      return <Database aria-hidden="true" size={15} strokeWidth={1.5} />;
    case 'services-hub':
      return <Server aria-hidden="true" size={15} strokeWidth={1.5} />;
    case 'quick-notes':
    case 'scratchpad':
      return <NotebookPen aria-hidden="true" size={15} strokeWidth={1.5} />;
    case 'kite-verse':
      return <Orbit aria-hidden="true" size={15} strokeWidth={1.5} />;
    case 'mcp-hub':
      return <Plug aria-hidden="true" size={15} strokeWidth={1.5} />;
    case 'kitespace-spaces':
      return <Layers aria-hidden="true" size={15} strokeWidth={1.5} />;
    case 'prompts':
    case 'prompt-deck':
      return <MessageSquareQuote aria-hidden="true" size={15} strokeWidth={1.5} />;
    case 'skills':
      return <Zap aria-hidden="true" size={15} strokeWidth={1.5} />;
    case 'context-radar':
      return <Gauge aria-hidden="true" size={15} strokeWidth={1.5} />;
    case 'agent-radar':
    case 'peer-radar-mini':
      return <Radar aria-hidden="true" size={15} strokeWidth={1.5} />;
    case 'local-ports-watcher':
      return <Radio aria-hidden="true" size={15} strokeWidth={1.5} />;
    case 'scripts-runner':
      return <Terminal aria-hidden="true" size={15} strokeWidth={1.5} />;
    case 'focus-timer':
      return <Timer aria-hidden="true" size={15} strokeWidth={1.5} />;
    case 'odd-tracker':
      return <ListChecks aria-hidden="true" size={15} strokeWidth={1.5} />;
    case 'project-roadmap':
      return <Map aria-hidden="true" size={15} strokeWidth={1.5} />;
    case 'show':
      return <Presentation aria-hidden="true" size={15} strokeWidth={1.5} />;
    default:
      break;
  }
  switch (iconName) {
    case 'gauge':
      return <GaugeIcon aria-hidden="true" size={15} />;
    case 'sparkles':
      return <SparklesIcon aria-hidden="true" size={15} />;
    case 'list-todo':
      return <ScrollTextIcon aria-hidden="true" size={15} />;
    case 'git-diff':
    case 'folder-git':
      return <SquareTerminalIcon aria-hidden="true" size={15} />;
    case 'radar':
    case 'activity':
      return <GlyphSvg><path d="M22 12h-4l-3 9L9 3l-3 9H2" /></GlyphSvg>;
    case 'timer':
      return (
        <GlyphSvg>
          <circle cx="12" cy="13" r="8" />
          <path d="M12 9v4l2 2" />
          <path d="M5 3 2 6" />
          <path d="m22 6-3-3" />
        </GlyphSvg>
      );
    case 'layers':
      return (
        <GlyphSvg>
          <polygon points="12 2 2 7 12 12 22 7 12 2" />
          <polyline points="2 17 12 22 22 17" />
          <polyline points="2 12 12 17 22 12" />
        </GlyphSvg>
      );
    case 'notebook-pen':
      return (
        <GlyphSvg>
          <path d="M13.4 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7.4" />
          <path d="M2 6h4" /><path d="M2 10h4" /><path d="M2 14h4" /><path d="M2 18h4" />
          <path d="M21.378 5.626a1 1 0 1 0-3.004-3.004l-5.01 5.012a2 2 0 0 0-.506.854l-.837 2.87a.5.5 0 0 0 .62.62l2.87-.837a2 2 0 0 0 .854-.506z" />
        </GlyphSvg>
      );
    case 'flame':
      return (
        <GlyphSvg>
          <path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z" />
        </GlyphSvg>
      );
    case 'presentation':
      return (
        <GlyphSvg>
          <path d="M2 3h20" />
          <path d="M21 3v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V3" />
          <path d="m7 21 5-5 5 5" />
        </GlyphSvg>
      );
    default:
      return <PuzzleIcon aria-hidden="true" size={15} />;
  }
};
