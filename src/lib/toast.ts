import { createElement, useEffect, useRef, type ReactNode } from 'react';
import { LazyMotion, domMax } from 'motion/react';
import {
  IslandToastProvider,
  IslandToaster,
  useIslandToast,
  type IslandToastAction,
  type IslandToastItem,
  type IslandToastOptions,
  type IslandToastPosition,
  type IslandToastState,
  type IslandToasterProps,
} from '@canto-ui/ui';
import type { PaletteName } from '@canto-ui/tokens';
import { ShieldLockIcon } from '@canto-ui/icons';
import type { NotificationRecord } from '../types';
import {
  getNotificationToastContent,
  resolveNotificationModule,
  type NotificationDisplayLookups,
} from './notifications/presentation';
import './toast.css';

export const APPROVAL_TOAST_DURATION_MS = 12_000;
const DEFAULT_TOAST_DURATION_MS = 4500;
const WARNING_TOAST_DURATION_MS = 5000;
const ERROR_TOAST_DURATION_MS = 6000;
const MAX_VISIBLE_TOASTS = 4;

export type ToastPosition = IslandToastPosition;
export type ToastState = IslandToastState;
export type ToastOffset = NonNullable<IslandToasterProps['offset']>;

export interface ToastButton {
  title: string;
  onClick: () => void | Promise<void>;
}

export interface ToastOptions
  extends Omit<IslandToastOptions, 'title' | 'action' | 'state'> {
  title?: string;
  state?: ToastState;
  position?: ToastPosition;
  button?: ToastButton;
  action?: IslandToastAction;
  /** Compatibility fields ignored or mapped onto Canto IslandToaster tokens */
  fill?: string;
  roundness?: number;
  autopilot?: boolean | { expand?: number; collapse?: number };
  styles?: Record<string, string>;
}

export interface KiteToastOptions extends ToastOptions {}

export interface PromiseToastMessages<T = unknown> {
  loading: string | KiteToastOptions;
  success: string | KiteToastOptions | ((data: T) => string | KiteToastOptions);
  error: string | KiteToastOptions | ((err: unknown) => string | KiteToastOptions);
}

export interface ToastNavigationHandlers {
  onNavigateAgent?: (agentId: string) => void;
  onNavigateThread?: (threadId: string, agentId?: string | null) => void;
  onNavigateTerminal?: (sessionId: string, workspaceId?: string | null) => void;
  onNavigateMode?: (mode: 'agent' | 'code' | 'chat') => void;
}

export interface ToasterProps extends Omit<IslandToasterProps, 'position' | 'offset'> {
  position?: ToastPosition;
  theme?: 'light' | 'dark' | 'system';
  offset?: ToastOffset | number | string;
  maxVisible?: number;
  defaultDuration?: number;
}

interface StoredToastRecord {
  item: IslandToastItem;
  position?: ToastPosition;
}

interface NormalizedToastInput {
  id?: string;
  title: string;
  description?: ReactNode;
  state?: ToastState;
  palette?: PaletteName;
  action?: IslandToastAction;
  duration?: number;
  expanded?: boolean;
  dismissible?: boolean;
  icon?: ReactNode;
  position?: ToastPosition;
}

let activeNavigator: ToastNavigationHandlers | null = null;
let activeToasterPosition: ToastPosition = 'bottom-right';
let toastIdCounter = 0;
let storeRecords: StoredToastRecord[] = [];
const storeListeners = new Set<() => void>();

function nextToastId(): string {
  toastIdCounter += 1;
  return `kite-toast-${toastIdCounter}`;
}

function getDefaultPaletteForState(state: ToastState): PaletteName | undefined {
  switch (state) {
    case 'success':
      return 'jade';
    case 'error':
      return 'crimson';
    case 'warning':
      return 'ochre';
    default:
      return undefined;
  }
}

function toIslandAction(
  button?: ToastButton,
  action?: IslandToastAction
): IslandToastAction | undefined {
  if (action) {
    return {
      label: action.label,
      onClick: () => {
        void action.onClick();
      },
    };
  }
  if (button) {
    return {
      label: button.title,
      onClick: () => {
        void button.onClick();
      },
    };
  }
  return undefined;
}

function notifyStoreListeners(): void {
  for (const listener of Array.from(storeListeners)) {
    listener();
  }
}

function removeStoreToastSilently(id: string): void {
  const next = storeRecords.filter((entry) => entry.item.id !== id);
  if (next.length !== storeRecords.length) {
    storeRecords = next;
  }
}

function upsertStoreToast(input: NormalizedToastInput): string {
  const id = input.id ?? nextToastId();
  const state: ToastState = input.state ?? 'default';
  const duration =
    input.duration !== undefined
      ? input.duration
      : state === 'loading'
        ? 0
        : state === 'error'
          ? ERROR_TOAST_DURATION_MS
          : state === 'warning'
            ? WARNING_TOAST_DURATION_MS
            : DEFAULT_TOAST_DURATION_MS;

  const existingIndex = storeRecords.findIndex((entry) => entry.item.id === id);
  const existing = existingIndex !== -1 ? storeRecords[existingIndex] : undefined;

  const item: IslandToastItem = {
    id,
    title: input.title,
    description: input.description,
    state,
    palette: input.palette ?? getDefaultPaletteForState(state),
    action: input.action,
    duration,
    expanded: input.expanded,
    dismissible: input.dismissible ?? true,
    icon: input.icon,
    createdAt: existing ? existing.item.createdAt : Date.now(),
  };

  if (existingIndex !== -1) {
    const next = [...storeRecords];
    next[existingIndex] = {
      item,
      position: input.position ?? existing?.position,
    };
    storeRecords = next;
  } else {
    const appended = [...storeRecords, { item, position: input.position }];
    storeRecords =
      appended.length > MAX_VISIBLE_TOASTS
        ? appended.slice(appended.length - MAX_VISIBLE_TOASTS)
        : appended;
  }

  notifyStoreListeners();
  return id;
}

function resolveToastInput(
  title: string,
  description: ReactNode | string | undefined,
  state: ToastState,
  defaultDuration: number,
  options?: KiteToastOptions
): NormalizedToastInput {
  return {
    id: options?.id,
    title: options?.title ?? title,
    description: options?.description !== undefined ? options.description : description,
    state: options?.state ?? state,
    palette: options?.palette,
    action: toIslandAction(options?.button, options?.action),
    duration: options?.duration !== undefined ? options.duration : defaultDuration,
    expanded: options?.expanded,
    dismissible: options?.dismissible,
    icon: options?.icon,
    position: options?.position,
  };
}

function resolvePromiseStage<T>(
  stage: string | KiteToastOptions | ((arg: T) => string | KiteToastOptions),
  arg: T,
  baseOptions?: KiteToastOptions
): {
  id?: string;
  title: string;
  description?: ReactNode;
  palette?: PaletteName;
  action?: IslandToastAction;
  duration?: number;
  expanded?: boolean;
  dismissible?: boolean;
  icon?: ReactNode;
  position?: ToastPosition;
} {
  const resolved = typeof stage === 'function' ? stage(arg) : stage;
  if (typeof resolved === 'string') {
    return {
      id: baseOptions?.id,
      title: resolved,
      description: baseOptions?.description,
      palette: baseOptions?.palette,
      action: toIslandAction(baseOptions?.button, baseOptions?.action),
      duration: baseOptions?.duration,
      expanded: baseOptions?.expanded,
      dismissible: baseOptions?.dismissible,
      icon: baseOptions?.icon,
      position: baseOptions?.position,
    };
  }

  return {
    id: resolved.id ?? baseOptions?.id,
    title: resolved.title ?? baseOptions?.title ?? '',
    description:
      resolved.description !== undefined ? resolved.description : baseOptions?.description,
    palette: resolved.palette ?? baseOptions?.palette,
    action: toIslandAction(
      resolved.button ?? baseOptions?.button,
      resolved.action ?? baseOptions?.action
    ),
    duration: resolved.duration !== undefined ? resolved.duration : baseOptions?.duration,
    expanded: resolved.expanded !== undefined ? resolved.expanded : baseOptions?.expanded,
    dismissible:
      resolved.dismissible !== undefined ? resolved.dismissible : baseOptions?.dismissible,
    icon: resolved.icon !== undefined ? resolved.icon : baseOptions?.icon,
    position: resolved.position ?? baseOptions?.position,
  };
}

/**
 * Register global navigation handlers so that toasts can trigger in-app navigation
 * when their action buttons are clicked.
 */
export function registerToastNavigator(handlers: ToastNavigationHandlers | null): () => void {
  activeNavigator = handlers;
  return () => {
    if (activeNavigator === handlers) {
      activeNavigator = null;
    }
  };
}

function navigateToNotificationTarget(rec: NotificationRecord): void {
  const source = rec.target?.source;
  const targetId = rec.target?.id;

  if (source === 'terminal' || source === 'codeTerminal') {
    if (activeNavigator?.onNavigateTerminal && targetId) {
      activeNavigator.onNavigateTerminal(targetId, rec.workspaceId);
    } else if (activeNavigator?.onNavigateMode) {
      activeNavigator.onNavigateMode('code');
    }
    return;
  }

  const targetThreadId = targetId || rec.runId;
  if (activeNavigator?.onNavigateThread && targetThreadId) {
    activeNavigator.onNavigateThread(targetThreadId, rec.profileId);
  } else if (source === 'agentChat' && rec.profileId && activeNavigator?.onNavigateAgent) {
    activeNavigator.onNavigateAgent(rec.profileId);
  } else if (activeNavigator?.onNavigateMode) {
    activeNavigator.onNavigateMode(resolveNotificationModule(rec) ?? 'code');
  }
}

/**
 * Kite Toast API backed by Canto UI IslandToaster.
 */
export const toast = {
  /**
   * Display a success toast.
   */
  success(title: string, description?: ReactNode | string, options?: KiteToastOptions): string {
    return upsertStoreToast(
      resolveToastInput(title, description, 'success', DEFAULT_TOAST_DURATION_MS, options)
    );
  },

  /**
   * Display an error toast.
   */
  error(title: string, description?: ReactNode | string, options?: KiteToastOptions): string {
    return upsertStoreToast(
      resolveToastInput(title, description, 'error', ERROR_TOAST_DURATION_MS, options)
    );
  },

  /**
   * Display a warning toast.
   */
  warning(title: string, description?: ReactNode | string, options?: KiteToastOptions): string {
    return upsertStoreToast(
      resolveToastInput(title, description, 'warning', WARNING_TOAST_DURATION_MS, options)
    );
  },

  /**
   * Display an informational toast.
   */
  info(title: string, description?: ReactNode | string, options?: KiteToastOptions): string {
    return upsertStoreToast(
      resolveToastInput(title, description, 'default', DEFAULT_TOAST_DURATION_MS, options)
    );
  },

  /**
   * Display an interactive action toast.
   */
  action(
    title: string,
    button: ToastButton,
    description?: ReactNode | string,
    options?: KiteToastOptions
  ): string {
    return upsertStoreToast(
      resolveToastInput(title, description, options?.state ?? 'default', DEFAULT_TOAST_DURATION_MS, {
        ...options,
        button,
      })
    );
  },

  /**
   * Display a morphing promise toast transitioning from loading to success or error in place.
   */
  promise<T>(
    promiseOrFn: Promise<T> | (() => Promise<T>),
    messages: PromiseToastMessages<T>,
    options?: KiteToastOptions
  ): Promise<T> {
    const id = options?.id ?? nextToastId();
    const loadingOpts = resolvePromiseStage(messages.loading, undefined as never, options);

    upsertStoreToast({
      ...loadingOpts,
      id,
      state: 'loading',
      duration: loadingOpts.duration !== undefined ? loadingOpts.duration : 0,
    });

    let targetPromise: Promise<T>;
    try {
      targetPromise = typeof promiseOrFn === 'function' ? promiseOrFn() : promiseOrFn;
    } catch (err) {
      targetPromise = Promise.reject(err);
    }

    targetPromise.then(
      (value) => {
        const successOpts = resolvePromiseStage(messages.success, value, options);
        upsertStoreToast({
          ...successOpts,
          id,
          state: 'success',
          palette: successOpts.palette ?? 'jade',
          duration:
            successOpts.duration !== undefined ? successOpts.duration : DEFAULT_TOAST_DURATION_MS,
        });
      },
      (err) => {
        const errorOpts = resolvePromiseStage(messages.error, err, options);
        upsertStoreToast({
          ...errorOpts,
          id,
          state: 'error',
          palette: errorOpts.palette ?? 'crimson',
          duration:
            errorOpts.duration !== undefined ? errorOpts.duration : ERROR_TOAST_DURATION_MS,
        });
      }
    );

    return targetPromise;
  },

  /**
   * Copy text to clipboard and trigger a confirmation toast.
   */
  async copy(textToCopy: string, customLabel?: string): Promise<boolean> {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard) {
        await navigator.clipboard.writeText(textToCopy);
      }
      toast.success(
        customLabel || 'Copied to clipboard',
        textToCopy.length > 60 ? `${textToCopy.slice(0, 57)}...` : undefined,
        { duration: 2500 }
      );
      return true;
    } catch {
      toast.error('Failed to copy', 'Clipboard write permission was denied.');
      return false;
    }
  },

  /**
   * Trigger an ambient notification toast for an agent approval request.
   */
  agentApproval(
    rec: NotificationRecord,
    onAction?: () => void,
    lookups?: NotificationDisplayLookups
  ): string {
    const content = getNotificationToastContent(rec, lookups);
    let toastId = '';

    const handleNavigate = () => {
      if (toastId) {
        toast.dismiss(toastId);
      }
      if (onAction) {
        onAction();
        return;
      }
      navigateToNotificationTarget(rec);
    };

    toastId = upsertStoreToast({
      title: content.title,
      description: content.description,
      state: 'warning',
      palette: 'ochre',
      duration: APPROVAL_TOAST_DURATION_MS,
      dismissible: true,
      icon: createElement(ShieldLockIcon, {
        size: 16,
        className: 'kite-toast-approval__icon',
      }),
      action: {
        label: 'Review',
        onClick: handleNavigate,
      },
    });
    return toastId;
  },

  /**
   * Trigger an ambient notification toast for an agent run completion.
   */
  agentSettled(
    rec: NotificationRecord,
    onView?: () => void,
    lookups?: NotificationDisplayLookups
  ): string {
    const content = getNotificationToastContent(rec, lookups);
    let toastId = '';

    const handleView = () => {
      if (toastId) {
        toast.dismiss(toastId);
      }
      if (onView) {
        onView();
        return;
      }
      navigateToNotificationTarget(rec);
    };

    if (content.isError) {
      toastId = toast.error(content.title, content.description, {
        duration: 7000,
        button: {
          title: 'Inspect',
          onClick: handleView,
        },
      });
      return toastId;
    }

    toastId = toast.success(content.title, content.description, {
      duration: 5000,
      button: {
        title: 'Open',
        onClick: handleView,
      },
    });
    return toastId;
  },

  /**
   * Dismiss a specific toast by its ID.
   */
  dismiss(id: string): void {
    const next = storeRecords.filter((entry) => entry.item.id !== id);
    if (next.length === storeRecords.length) return;
    storeRecords = next;
    notifyStoreListeners();
  },

  /**
   * Clear all toasts or toasts matching a specific position.
   */
  clear(position?: ToastPosition): void {
    if (!position) {
      if (storeRecords.length === 0) return;
      storeRecords = [];
      notifyStoreListeners();
      return;
    }
    const next = storeRecords.filter(
      (entry) => (entry.position ?? activeToasterPosition) !== position
    );
    if (next.length === storeRecords.length) return;
    storeRecords = next;
    notifyStoreListeners();
  },
};

function ToastStoreBridge(): null {
  const { toasts, show, dismiss, clear } = useIslandToast();
  const providerRef = useRef({ show, dismiss, clear });
  providerRef.current = { show, dismiss, clear };

  const syncedItemsRef = useRef<Map<string, IslandToastItem>>(new Map());
  const observedInProviderRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    const syncFromStore = () => {
      const records = storeRecords;
      const nextMap = new Map<string, IslandToastItem>();
      for (const entry of records) {
        nextMap.set(entry.item.id, entry.item);
      }

      if (nextMap.size === 0 && syncedItemsRef.current.size > 0) {
        syncedItemsRef.current.clear();
        observedInProviderRef.current.clear();
        providerRef.current.clear();
        return;
      }

      for (const oldId of Array.from(syncedItemsRef.current.keys())) {
        if (!nextMap.has(oldId)) {
          syncedItemsRef.current.delete(oldId);
          observedInProviderRef.current.delete(oldId);
          providerRef.current.dismiss(oldId);
        }
      }

      for (const entry of records) {
        const prevItem = syncedItemsRef.current.get(entry.item.id);
        if (prevItem !== entry.item) {
          syncedItemsRef.current.set(entry.item.id, entry.item);
          providerRef.current.show(entry.item);
        }
      }
    };

    syncFromStore();
    storeListeners.add(syncFromStore);

    return () => {
      storeListeners.delete(syncFromStore);
      syncedItemsRef.current.clear();
      observedInProviderRef.current.clear();
    };
  }, []);

  useEffect(() => {
    const liveIds = new Set(toasts.map((item) => item.id));
    for (const id of liveIds) {
      observedInProviderRef.current.add(id);
    }

    for (const obsId of Array.from(observedInProviderRef.current)) {
      if (!liveIds.has(obsId)) {
        observedInProviderRef.current.delete(obsId);
        syncedItemsRef.current.delete(obsId);
        removeStoreToastSilently(obsId);
      }
    }
  }, [toasts]);

  return null;
}

function normalizeToastOffset(
  offset: ToastOffset | number | string | undefined
): ToastOffset | undefined {
  if (offset === undefined) return undefined;
  if (typeof offset === 'number') {
    return Number.isFinite(offset)
      ? { top: offset, right: offset, bottom: offset, left: offset }
      : undefined;
  }
  if (typeof offset === 'string') {
    const parsed = Number.parseFloat(offset);
    if (Number.isFinite(parsed)) {
      return { top: parsed, right: parsed, bottom: parsed, left: parsed };
    }
    return undefined;
  }
  return offset;
}

function resolveToasterMode(theme?: 'light' | 'dark' | 'system'): 'light' | 'dark' | undefined {
  if (theme === 'light' || theme === 'dark') {
    return theme;
  }
  if (typeof document !== 'undefined') {
    const docTheme = document.documentElement.dataset.theme;
    if (docTheme === 'light' || docTheme === 'dark') {
      return docTheme;
    }
  }
  return undefined;
}

/**
 * Mounts Canto's IslandToastProvider + IslandToaster synced with Kite's imperative toast store.
 */
export function Toaster({
  position = 'bottom-right',
  theme,
  offset,
  maxVisible = MAX_VISIBLE_TOASTS,
  defaultDuration = DEFAULT_TOAST_DURATION_MS,
  runtime = 'desktop',
  gooey = false,
  mode,
  ...restProps
}: ToasterProps) {
  useEffect(() => {
    activeToasterPosition = position;
  }, [position]);

  const resolvedMode = mode ?? resolveToasterMode(theme);
  const normalizedOffset = normalizeToastOffset(offset);

  return createElement(LazyMotion, {
    features: domMax,
    children: createElement(IslandToastProvider, {
      maxVisible,
      defaultDuration,
      children: [
        createElement(ToastStoreBridge, { key: 'kite-toast-bridge' }),
        createElement(IslandToaster, {
          key: 'kite-island-toaster',
          ...restProps,
          runtime,
          gooey,
          position,
          mode: resolvedMode,
          offset: normalizedOffset,
        }),
      ],
    }),
  });
}
