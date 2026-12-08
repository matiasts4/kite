import React, { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { translate, useMessages, type AppLocale } from '../../lib/i18n';
import { modsPrimaryMessages } from '../../lib/i18n/messages/modsPrimary';
import { dispatchModIntent } from '../../lib/mods/modIntentDispatcher';
import { getRegisteredModById } from '../../lib/mods/modRegistry';
import {
  MOD_RENDERER_REGISTRY_CHANGED_EVENT,
  isInteractiveDockMod,
  resolveModRendererComponent,
} from '../../lib/mods/modRendererRegistry';
import { getModConfig } from '../../lib/mods/modRuntime';
import type {
  KiteModManifest,
  ModExtensionSlot,
  ModIntent,
  ModRegion,
  ModWidgetAction,
} from '../../lib/mods/modTypes';
import { useLegacyModRuntimeData } from '../../lib/mods/useModHostSlice';
import { useRegionMods } from '../../lib/mods/useRegionMods';
import { dispatchPanelCommand } from '../../lib/panels/panelCommands';
import { useThreadShowViews } from '../../lib/show/showStore';
import { countPendingQuestions, type ShowViewSpec } from '../../lib/show/types';
import {
  DeclarativeModRenderer,
  getModIconComponent,
  type ModRuntimeDataContext,
} from './DeclarativeModRenderer';
import { ShowPrefetchedViewsContext } from './registerBuiltInModRenderers';
import './mods.css';

export const OPEN_MOD_TAB_EVENT = 'kite:open-mod-tab';

const LazySidecarPanelView = React.lazy(() =>
  import('../views/SidecarPanelView').then((m) => ({
    default: m.SidecarPanelView,
  }))
);

const LazyMcpAppFrame = React.lazy(() =>
  import('../views/plugins/McpAppFrame').then((m) => ({
    default: m.McpAppFrame,
  }))
);

export function openInstalledModInDock(modId: string): void {
  if (typeof window === 'undefined') return;
  dispatchPanelCommand({
    type: 'dock.toggle',
    visible: true,
    region: 'right-dock',
    source: 'region-mod',
  });
  window.dispatchEvent(new CustomEvent(OPEN_MOD_TAB_EVENT, { detail: { modId } }));
}

export interface RegionModHostProps {
  region: ModRegion;
  slot?: ModExtensionSlot;
  data?: ModRuntimeDataContext;
  onAction?: (action: ModWidgetAction) => void;
  modId?: string;
  workspaceId?: string | null;
  threadId?: string | null;
  onOpenFile?: (relativePath: string, line?: number) => void;
  effectiveMode?: 'code' | 'chat';
  prefetchedShowViews?: readonly ShowViewSpec[];
}

function resolveMcpResourceUri(manifest: KiteModManifest): string {
  const ref = manifest.sandboxRef;
  const server = ref?.mcpServerName?.trim() || manifest.id;
  if (ref?.viewPath?.trim()) {
    const trimmed = ref.viewPath.trim();
    return trimmed.includes('://') ? trimmed : `ui://${server}/${trimmed.replace(/^\/+/, '')}`;
  }
  const tool = ref?.mcpToolName?.trim();
  return tool ? `ui://${server}/${tool}` : `ui://${server}`;
}

function renderSandboxedRuntimeMod(params: {
  manifest: KiteModManifest;
  region: ModRegion;
  workspaceId?: string | null;
  threadId?: string | null;
  onOpenFile?: (relativePath: string, line?: number) => void;
  locale: AppLocale;
}): React.ReactNode {
  const { manifest, region, workspaceId, threadId, onOpenFile, locale } = params;

  if (region === 'status-bar') {
    const Icon = getModIconComponent(manifest.iconName);
    return (
      <div
        key={manifest.id}
        className="kite-mod-statusbar-strip"
        data-testid={`sandboxed-mod-chip-${manifest.id}`}
        data-mod-region="status-bar"
        data-mod-runtime={manifest.runtimeKind}
      >
        <button
          type="button"
          className="kite-mod-statusbar-chip"
          onClick={() => openInstalledModInDock(manifest.id)}
          title={translate(modsPrimaryMessages, 'openModInDockTitle', { name: manifest.name }, locale)}
        >
          <ShieldCheck size={11} aria-hidden="true" />
          <Icon size={12} aria-hidden="true" />
          <span>{manifest.name}</span>
        </button>
      </div>
    );
  }

  if (manifest.runtimeKind === 'sandboxed-sidecar') {
    const sidecarId = manifest.sandboxRef?.sidecarId?.trim() || manifest.id;
    return (
      <Suspense fallback={null} key={manifest.id}>
        <LazySidecarPanelView
          sidecarId={sidecarId}
          viewPath={manifest.sandboxRef?.viewPath}
          title={manifest.name}
          workspaceId={workspaceId ?? null}
          selectedThreadId={threadId ?? null}
          onOpenFileInEditor={onOpenFile}
        />
      </Suspense>
    );
  }

  const serverName = manifest.sandboxRef?.mcpServerName?.trim() || manifest.id;
  return (
    <Suspense fallback={null} key={manifest.id}>
      <LazyMcpAppFrame
        serverName={serverName}
        resourceUri={resolveMcpResourceUri(manifest)}
        toolName={manifest.sandboxRef?.mcpToolName}
        title={manifest.name}
        mode={region === 'right-dock' ? 'dock' : 'inline'}
        workspaceId={workspaceId ?? null}
      />
    </Suspense>
  );
}

interface RenderItemParams {
  manifest: KiteModManifest;
  region: ModRegion;
  slot: ModExtensionSlot;
  data: ModRuntimeDataContext;
  onAction: (action: ModWidgetAction) => void;
  onIntent: (intent: ModIntent, opts?: { explicitUserGesture?: boolean }) => void;
  workspaceId?: string | null;
  threadId?: string | null;
  onOpenFile?: (relativePath: string, line?: number) => void;
  effectiveMode?: 'code' | 'chat';
  locale: AppLocale;
}

function renderRegionModItem(params: RenderItemParams): React.ReactNode {
  const {
    manifest,
    region,
    slot,
    data,
    onAction,
    onIntent,
    workspaceId,
    threadId,
    onOpenFile,
    effectiveMode,
    locale,
  } = params;

  const config = getModConfig(manifest.id, manifest, workspaceId);
  const RegisteredRenderer = resolveModRendererComponent(manifest.id, slot);

  if (RegisteredRenderer) {
    return (
      <Suspense fallback={null} key={manifest.id}>
        <RegisteredRenderer
          manifest={manifest}
          region={region}
          slot={slot}
          data={data}
          onAction={onAction}
          onIntent={onIntent}
          onOpenInDock={() => openInstalledModInDock(manifest.id)}
          workspaceId={workspaceId}
          threadId={threadId}
          onOpenFile={onOpenFile}
          effectiveMode={effectiveMode}
          config={config}
        />
      </Suspense>
    );
  }

  if (manifest.runtimeKind === 'sandboxed-sidecar' || manifest.runtimeKind === 'sandboxed-mcp') {
    return renderSandboxedRuntimeMod({
      manifest,
      region,
      workspaceId,
      threadId,
      onOpenFile,
      locale,
    });
  }

  return (
    <DeclarativeModRenderer
      key={manifest.id}
      manifest={manifest}
      region={region}
      slot={slot}
      data={data}
      config={config}
      onAction={onAction}
    />
  );
}

/**
 * Subscribes to enabled mods for a target shell region and renders them cleanly
 * via the dynamic `modRendererRegistry`, sandboxed `SidecarPanelView`/`McpAppFrame`,
 * or `DeclarativeModRenderer v2`. Returns null when no mods are active.
 */
export const RegionModHost: React.FC<RegionModHostProps> = ({
  region,
  slot,
  data,
  onAction,
  modId,
  workspaceId,
  threadId,
  onOpenFile,
  effectiveMode,
  prefetchedShowViews,
}) => {
  const { locale } = useMessages(modsPrimaryMessages);
  const { enabledMods } = useRegionMods(region);
  const liveLegacyData = useLegacyModRuntimeData();
  const resolvedData = data ?? liveLegacyData;
  const effectiveSlot: ModExtensionSlot = slot ?? (region === 'sidebar' ? 'sidebar.mod-dock' : region);

  const [, setRendererRevision] = useState(0);
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onRegistryChanged = () => setRendererRevision((rev) => rev + 1);
    window.addEventListener(MOD_RENDERER_REGISTRY_CHANGED_EVENT, onRegistryChanged);
    return () => {
      window.removeEventListener(MOD_RENDERER_REGISTRY_CHANGED_EVENT, onRegistryChanged);
    };
  }, []);

  const resolvedOnAction = useCallback(
    (action: ModWidgetAction) => {
      if (onAction) {
        onAction(action);
        return;
      }
      dispatchModIntent(action, { explicitUserGesture: true });
    },
    [onAction]
  );

  const handleIntent = useCallback(
    (intent: ModIntent, opts?: { explicitUserGesture?: boolean }) => {
      dispatchModIntent(intent, {
        explicitUserGesture: opts?.explicitUserGesture === true,
        onLegacyAction: onAction,
      });
    },
    [onAction]
  );

  const hasShowInSidebar =
    !modId &&
    region === 'sidebar' &&
    enabledMods.some((mod) => mod.manifest.id === 'show');
  const shouldFetchShow =
    hasShowInSidebar && effectiveMode !== 'code' && prefetchedShowViews === undefined;
  const { views: fetchedShowViews } = useThreadShowViews(shouldFetchShow ? threadId : null);
  const resolvedShowViews = prefetchedShowViews ?? fetchedShowViews;
  const showHasContent = useMemo(
    () =>
      effectiveMode !== 'code' &&
      (resolvedShowViews.length > 0 || countPendingQuestions(resolvedShowViews) > 0),
    [effectiveMode, resolvedShowViews]
  );

  const visibleMods = useMemo(
    () =>
      enabledMods.filter((mod) => {
        if (region === 'sidebar' && mod.manifest.id === 'show') {
          return showHasContent;
        }
        return true;
      }),
    [enabledMods, region, showHasContent]
  );

  if (modId) {
    const activeMatch = enabledMods.find((item) => item.manifest.id === modId);
    const entry = activeMatch?.entry ?? getRegisteredModById(modId);
    if (!entry) return null;

    if (region === 'sidebar' && entry.manifest.id === 'show' && effectiveMode === 'code') {
      return null;
    }

    const isInteractiveDock =
      region === 'right-dock' &&
      (isInteractiveDockMod(entry.manifest.id) || entry.manifest.runtimeKind !== 'declarative');

    return (
      <ShowPrefetchedViewsContext.Provider value={prefetchedShowViews}>
        <div
          className={`kite-region-mod-host kite-region-mod-host--${region}${
            isInteractiveDock ? ' kite-region-mod-host--interactive' : ''
          }`}
          data-testid={`region-mod-host-${region}-${modId}`}
        >
          {renderRegionModItem({
            manifest: entry.manifest,
            region,
            slot: effectiveSlot,
            data: resolvedData,
            onAction: resolvedOnAction,
            onIntent: handleIntent,
            workspaceId,
            threadId,
            onOpenFile,
            effectiveMode,
            locale,
          })}
        </div>
      </ShowPrefetchedViewsContext.Provider>
    );
  }

  if (visibleMods.length === 0) {
    return null;
  }

  return (
    <ShowPrefetchedViewsContext.Provider value={resolvedShowViews}>
      <div
        className={`kite-region-mod-host kite-region-mod-host--${region}`}
        data-testid={`region-mod-host-${region}`}
      >
        {visibleMods.map((mod) =>
          renderRegionModItem({
            manifest: mod.manifest,
            region,
            slot: effectiveSlot,
            data: resolvedData,
            onAction: resolvedOnAction,
            onIntent: handleIntent,
            workspaceId,
            threadId,
            onOpenFile,
            effectiveMode,
            locale,
          })
        )}
      </div>
    </ShowPrefetchedViewsContext.Provider>
  );
};
