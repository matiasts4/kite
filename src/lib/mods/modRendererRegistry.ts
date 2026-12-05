import React from 'react';
import {
  matchesExtensionSlot,
  type KiteModManifest,
  type ModExtensionSlot,
  type ModIntent,
  type ModRegion,
  type ModRuntimeDataContext,
  type ModWidgetAction,
} from './modTypes';

export const MOD_RENDERER_REGISTRY_CHANGED_EVENT = 'kite:mod-renderer-registry-changed';

export interface ModRendererProps {
  manifest: KiteModManifest;
  region: ModRegion;
  slot: ModExtensionSlot;
  data: ModRuntimeDataContext;
  onAction: (action: ModWidgetAction) => void;
  onIntent?: (intent: ModIntent, opts?: { explicitUserGesture?: boolean }) => void;
  onOpenInDock?: () => void;
  workspaceId?: string | null;
  threadId?: string | null;
  onOpenFile?: (relativePath: string, line?: number) => void;
  effectiveMode?: 'code' | 'chat';
  config?: Record<string, unknown>;
}

export type ModRendererComponent = React.ComponentType<ModRendererProps>;
export type ModRendererAsyncLoader = () => Promise<{ default: ModRendererComponent }>;

export interface ModRendererOptions {
  /** Optional subset of extension slots handled by this custom renderer (defaults to all allowed slots). */
  slots?: readonly ModExtensionSlot[];
  /** Marks full-bleed interactive container styling when mounted in RightDock/BottomDrawer. */
  interactiveInDock?: boolean;
}

export interface ModRendererRegistration {
  modId: string;
  component: ModRendererComponent;
  isLazy: boolean;
  slots?: readonly ModExtensionSlot[];
  interactiveInDock: boolean;
}

const MOD_ID_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
const rendererRegistry = new Map<string, ModRendererRegistration>();

function dispatchRendererRegistryChanged(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(MOD_RENDERER_REGISTRY_CHANGED_EVENT));
}

function isReactExoticComponent(value: unknown): value is ModRendererComponent {
  return typeof value === 'object' && value !== null && '$$typeof' in value;
}

function isReactLazyComponent(value: unknown): boolean {
  if (!isReactExoticComponent(value)) return false;
  const sym = (value as { $$typeof?: unknown }).$$typeof;
  return String(sym) === 'Symbol(react.lazy)';
}

function isClassComponent(value: unknown): value is ModRendererComponent {
  return (
    typeof value === 'function' &&
    Boolean((value as { prototype?: { isReactComponent?: unknown } }).prototype?.isReactComponent)
  );
}

/**
 * Registers a lazy async loader (`() => import(...)`) or a React exotic component
 * (`React.lazy`, `React.memo`, `React.forwardRef`) for a mod ID so `RegionModHost`
 * renders custom mod components dynamically without hardcoded `if` chains.
 */
export function registerModRenderer(
  modId: string,
  loader: ModRendererAsyncLoader | ModRendererComponent,
  options?: ModRendererOptions
): ModRendererRegistration {
  if (!MOD_ID_RE.test(modId)) {
    throw new Error(`Invalid mod renderer id "${modId}"`);
  }

  let component: ModRendererComponent;
  let isLazy: boolean;

  if (isReactExoticComponent(loader)) {
    component = loader;
    isLazy = isReactLazyComponent(loader);
  } else if (isClassComponent(loader)) {
    component = loader;
    isLazy = false;
  } else {
    component = React.lazy(loader as ModRendererAsyncLoader);
    isLazy = true;
  }

  const registration: ModRendererRegistration = {
    modId,
    component,
    isLazy,
    ...(options?.slots && options.slots.length > 0 ? { slots: [...options.slots] } : {}),
    interactiveInDock: Boolean(options?.interactiveInDock),
  };

  rendererRegistry.set(modId, registration);
  dispatchRendererRegistryChanged();
  return registration;
}

/**
 * Registers a synchronous React function/class component directly for a mod ID.
 */
export function registerModRendererComponent(
  modId: string,
  component: ModRendererComponent,
  options?: ModRendererOptions
): ModRendererRegistration {
  if (!MOD_ID_RE.test(modId)) {
    throw new Error(`Invalid mod renderer id "${modId}"`);
  }

  const registration: ModRendererRegistration = {
    modId,
    component,
    isLazy: isReactLazyComponent(component),
    ...(options?.slots && options.slots.length > 0 ? { slots: [...options.slots] } : {}),
    interactiveInDock: Boolean(options?.interactiveInDock),
  };

  rendererRegistry.set(modId, registration);
  dispatchRendererRegistryChanged();
  return registration;
}

export function getModRenderer(
  modId: string,
  slot?: ModExtensionSlot
): ModRendererRegistration | null {
  const reg = rendererRegistry.get(modId) ?? null;
  if (!reg) return null;
  if (slot && reg.slots && reg.slots.length > 0) {
    const allowed = reg.slots.some((candidate) => matchesExtensionSlot(candidate, slot));
    if (!allowed) return null;
  }
  return reg;
}

export function resolveModRendererComponent(
  modId: string,
  slot?: ModExtensionSlot
): ModRendererComponent | null {
  return getModRenderer(modId, slot)?.component ?? null;
}

export function hasModRenderer(modId: string, slot?: ModExtensionSlot): boolean {
  return getModRenderer(modId, slot) !== null;
}

export function isInteractiveDockMod(modId: string): boolean {
  return Boolean(rendererRegistry.get(modId)?.interactiveInDock);
}

export function unregisterModRenderer(modId: string): boolean {
  const removed = rendererRegistry.delete(modId);
  if (removed) {
    dispatchRendererRegistryChanged();
  }
  return removed;
}

export function listRegisteredModRenderers(): ModRendererRegistration[] {
  return Array.from(rendererRegistry.values());
}

export function resetModRendererRegistryForTests(): void {
  rendererRegistry.clear();
}
