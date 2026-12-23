import React, { useContext } from 'react';
import {
  registerModRenderer,
  type ModRendererComponent,
  type ModRendererProps,
} from '../../lib/mods/modRendererRegistry';
import type { ShowViewSpec } from '../../lib/show/types';

/**
 * Lightweight internal context carrying prefetched Show views from RegionModHost
 * into the lazily registered `show` renderer without polluting user mod config.
 */
export const ShowPrefetchedViewsContext = React.createContext<
  readonly ShowViewSpec[] | undefined
>(undefined);

interface InteractiveModViewProps {
  region: ModRendererProps['region'];
  data: ModRendererProps['data'];
  onAction: ModRendererProps['onAction'];
  onOpenInDock?: ModRendererProps['onOpenInDock'];
  workspaceId?: ModRendererProps['workspaceId'];
}

const INTERACTIVE_RENDERER_SPECS: ReadonlyArray<{
  id: string;
  load: () => Promise<{ default: React.ComponentType<InteractiveModViewProps> }>;
}> = [
  {
    id: 'focus-timer',
    load: () => import('./apps/FocusTimerMod').then((m) => ({ default: m.FocusTimerMod })),
  },
  {
    id: 'scratchpad',
    load: () => import('./apps/ScratchpadMod').then((m) => ({ default: m.ScratchpadMod })),
  },
  {
    id: 'kite-verse',
    load: () => import('./apps/KiteVerseMod').then((m) => ({ default: m.KiteVerseMod })),
  },
];

const HIGH_UTILITY_RENDERER_SPECS: ReadonlyArray<{
  id: string;
  load: () => Promise<{ default: ModRendererComponent }>;
}> = [
  {
    id: 'git-workbench',
    load: () =>
      import('./widgets/GitWorkbenchMod').then((m) => ({ default: m.GitWorkbenchMod })),
  },
  {
    id: 'plan-blueprint-map',
    load: () =>
      import('./widgets/PlanBlueprintMapMod').then((m) => ({ default: m.PlanBlueprintMapMod })),
  },
  {
    id: 'decisions-inbox',
    load: () =>
      import('./widgets/DecisionsInboxMod').then((m) => ({ default: m.DecisionsInboxMod })),
  },
  {
    id: 'quick-notes',
    load: () =>
      import('./widgets/QuickNotesMod').then((m) => ({ default: m.QuickNotesMod })),
  },
  {
    id: 'browser-annotator',
    load: () =>
      import('../views/browser/BrowserDomAnnotator').then((m) => ({
        default: m.BrowserDomAnnotator as unknown as ModRendererComponent,
      })),
  },
  {
    id: 'interactive-docs',
    load: () =>
      import('./widgets/InteractiveDocsMod').then((m) => ({ default: m.InteractiveDocsMod })),
  },
  {
    id: 'usage-insights',
    load: () =>
      import('./widgets/UsageInsightsMod').then((m) => ({ default: m.UsageInsightsMod })),
  },
  {
    id: 'database-explorer',
    load: () =>
      import('./widgets/DatabaseExplorerMod').then((m) => ({ default: m.DatabaseExplorerMod })),
  },
  {
    id: 'services-hub',
    load: () =>
      import('./widgets/ServicesHubMod').then((m) => ({ default: m.ServicesHubMod })),
  },
  {
    id: 'approvals-triage',
    load: () =>
      import('./widgets/ApprovalsTriageMod').then((m) => ({ default: m.ApprovalsTriageMod })),
  },
  {
    id: 'agent-radar',
    load: () =>
      import('./widgets/AgentRadarMod').then((m) => ({ default: m.AgentRadarMod })),
  },
  {
    id: 'local-ports-watcher',
    load: () =>
      import('./widgets/LocalPortsWatcherMod').then((m) => ({
        default: m.LocalPortsWatcherMod,
      })),
  },
  {
    id: 'scripts-runner',
    load: () =>
      import('./widgets/ScriptsRunnerMod').then((m) => ({
        default: m.ScriptsRunnerMod,
      })),
  },
  {
    id: 'git-timeline',
    load: () =>
      import('./widgets/GitTimelineMod').then((m) => ({
        default: m.GitTimelineMod,
      })),
  },
  {
    id: 'prompt-deck',
    load: () =>
      import('./widgets/PromptDeckMod').then((m) => ({
        default: m.PromptDeckMod,
      })),
  },
  {
    id: 'mcp-hub',
    load: () =>
      import('./widgets/McpHubMiniMod').then((m) => ({
        default: m.McpHubMiniMod,
      })),
  },
  {
    id: 'context-radar',
    load: () =>
      import('./widgets/ContextRadarMiniMod').then((m) => ({
        default: m.ContextRadarMiniMod,
      })),
  },
  {
    id: 'kitespace-slots',
    load: () =>
      import('./widgets/KiteSpaceSlotsMiniMod').then((m) => ({
        default: m.KiteSpaceSlotsMiniMod,
      })),
  },
  {
    id: 'peer-radar-mini',
    load: () =>
      import('./widgets/PeerRadarMiniMod').then((m) => ({
        default: m.PeerRadarMiniMod,
      })),
  },
  {
    id: 'kitespace-bridge',
    load: () =>
      import('./widgets/KiteSpaceBridgeMiniMod').then((m) => ({
        default: m.KiteSpaceBridgeMiniMod,
      })),
  },
];

/**
 * Registers all built-in, interactive, and high-utility React.lazy mod renderers
 * through `registerModRenderer` so `RegionModHost` resolves every renderer dynamically
 * with zero hardcoded `if (manifest.id === ...)` branches.
 */
export function registerBuiltInModRenderers(): void {
  registerModRenderer('odd-tracker', async () => {
    const { OddTrackerRegionWidget } = await import('./OddTrackerRegionWidget');
    const OddTrackerAdapter: ModRendererComponent = ({
      region,
      workspaceId,
      onAction,
      onOpenFile,
    }) =>
      React.createElement(OddTrackerRegionWidget, {
        region,
        workspaceId,
        onOpenFullPanel: () => onAction('panel.open:odd-tracker'),
        onOpenFile,
      });
    return { default: OddTrackerAdapter };
  });

  registerModRenderer('project-roadmap', async () => {
    const { ProjectRoadmapRegionWidget } = await import('./ProjectRoadmapRegionWidget');
    const ProjectRoadmapAdapter: ModRendererComponent = ({
      region,
      workspaceId,
      onAction,
      onOpenFile,
    }) =>
      React.createElement(ProjectRoadmapRegionWidget, {
        region,
        workspaceId,
        onOpenPanel: () => onAction('panel.open:project-roadmap'),
        onOpenFile,
      });
    return { default: ProjectRoadmapAdapter };
  });

  registerModRenderer('show', async () => {
    const { ShowSidebarWidget } = await import('./show/ShowSidebarWidget');
    const ShowWidgetCompat = ShowSidebarWidget as React.ComponentType<
      React.ComponentProps<typeof ShowSidebarWidget> & { region?: ModRendererProps['region'] }
    >;
    const ShowSidebarAdapter: ModRendererComponent = ({
      region,
      threadId,
      effectiveMode,
      onAction,
    }) => {
      const prefetchedViews = useContext(ShowPrefetchedViewsContext);
      if (region === 'sidebar' && effectiveMode === 'code') {
        return null;
      }
      return React.createElement(ShowWidgetCompat, {
        region,
        threadId,
        effectiveMode,
        prefetchedViews,
        onOpenInDock: () => onAction('panel.open:show'),
      });
    };
    return { default: ShowSidebarAdapter };
  });

  for (const spec of INTERACTIVE_RENDERER_SPECS) {
    registerModRenderer(
      spec.id,
      async () => {
        const mod = await spec.load();
        const InteractiveComp = mod.default;
        const Adapter: ModRendererComponent = ({
          region,
          data,
          onAction,
          onOpenInDock,
          workspaceId,
        }) =>
          React.createElement(InteractiveComp, {
            region,
            data,
            onAction,
            onOpenInDock,
            workspaceId,
          });
        return { default: Adapter };
      },
      { interactiveInDock: true }
    );
  }

  for (const spec of HIGH_UTILITY_RENDERER_SPECS) {
    registerModRenderer(spec.id, spec.load, { interactiveInDock: true });
  }
}

registerBuiltInModRenderers();
