import React, {
  createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState,
} from 'react';
import { createPortal } from 'react-dom';

export interface RetainedSurfaceContextValue {
  getOrCreateHost: (resourceKey: string) => HTMLDivElement;
  attachSlot: (resourceKey: string, slotEl: HTMLElement, isActive: boolean) => void;
  setSlotActive: (resourceKey: string, slotEl: HTMLElement, isActive: boolean) => void;
  detachSlot: (resourceKey: string, slotEl: HTMLElement) => void;
  syncMountedKeys: (activeKeys: ReadonlySet<string>) => void;
}

const RetainedSurfaceContext = createContext<RetainedSurfaceContextValue | null>(null);

const FILL_STYLE: React.CSSProperties = {
  display: 'flex', flexDirection: 'column', flex: '1 1 auto',
  width: '100%', height: '100%', minWidth: 0, minHeight: 0,
};

function setHostActiveState(host: HTMLElement, isActive: boolean) {
  host.dataset.retainedActive = isActive ? 'true' : 'false';
  host.setAttribute('aria-hidden', isActive ? 'false' : 'true');
}

function createSurfaceHostElement(resourceKey: string): HTMLDivElement {
  const host = document.createElement('div');
  host.className = 'workbench-retained-surface';
  host.dataset.resourceKey = resourceKey;
  setHostActiveState(host, false);
  Object.assign(host.style, {
    display: 'flex', flexDirection: 'column', flex: '1 1 auto',
    width: '100%', height: '100%', minWidth: '0', minHeight: '0',
  });
  return host;
}

export interface RetainedSurfaceProviderProps {
  children: React.ReactNode;
}

/**
 * Holds persistent portal host elements and a connected hidden parking bin so
 * ConPTY terminals, threads, and browser views survive tab switches and splits.
 */
export const RetainedSurfaceProvider: React.FC<RetainedSurfaceProviderProps> = ({ children }) => {
  const parkingRef = useRef<HTMLDivElement | null>(null);
  const hostMapRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const ownerMapRef = useRef<Map<string, HTMLElement>>(new Map());
  const attachRafIdsRef = useRef<Map<string, number>>(new Map());

  const getOrCreateHost = useCallback((resourceKey: string): HTMLDivElement => {
    const existing = hostMapRef.current.get(resourceKey);
    if (existing) return existing;
    const host = createSurfaceHostElement(resourceKey);
    hostMapRef.current.set(resourceKey, host);
    return host;
  }, []);

  const emitSurfaceAttached = useCallback((resourceKey: string, isActive: boolean) => {
    if (!isActive || typeof window === 'undefined') return;
    const fire = () => {
      attachRafIdsRef.current.delete(resourceKey);
      window.dispatchEvent(
        new CustomEvent('kite:retained-surface-attached', { detail: { resourceKey } }),
      );
    };
    if (typeof window.requestAnimationFrame === 'function') {
      const pending = attachRafIdsRef.current.get(resourceKey);
      if (pending !== undefined && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(pending);
      }
      const rafId = window.requestAnimationFrame(fire);
      attachRafIdsRef.current.set(resourceKey, rafId);
    } else {
      fire();
    }
  }, []);

  const attachSlot = useCallback(
    (resourceKey: string, slotEl: HTMLElement, isActive: boolean) => {
      const host = getOrCreateHost(resourceKey);
      ownerMapRef.current.set(resourceKey, slotEl);
      setHostActiveState(host, isActive);
      const moved = host.parentElement !== slotEl;
      if (moved) slotEl.appendChild(host);
      if (moved || isActive) emitSurfaceAttached(resourceKey, isActive);
    },
    [emitSurfaceAttached, getOrCreateHost],
  );

  const setSlotActive = useCallback(
    (resourceKey: string, slotEl: HTMLElement, isActive: boolean) => {
      if (ownerMapRef.current.get(resourceKey) !== slotEl) return;
      const host = hostMapRef.current.get(resourceKey);
      if (!host) return;
      const wasActive = host.dataset.retainedActive === 'true';
      setHostActiveState(host, isActive);
      if (isActive && !wasActive) emitSurfaceAttached(resourceKey, true);
    },
    [emitSurfaceAttached],
  );

  const detachSlot = useCallback((resourceKey: string, slotEl: HTMLElement) => {
    if (ownerMapRef.current.get(resourceKey) !== slotEl) return;
    ownerMapRef.current.delete(resourceKey);
    const host = hostMapRef.current.get(resourceKey);
    if (!host) return;
    setHostActiveState(host, false);
    const parking = parkingRef.current;
    if (parking && host.parentElement !== parking) parking.appendChild(host);
  }, []);

  const syncMountedKeys = useCallback((activeKeys: ReadonlySet<string>) => {
    const parking = parkingRef.current;
    for (const [key, host] of hostMapRef.current.entries()) {
      if (!activeKeys.has(key)) {
        const pendingRaf = attachRafIdsRef.current.get(key);
        if (pendingRaf !== undefined) {
          if (typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
            window.cancelAnimationFrame(pendingRaf);
          }
          attachRafIdsRef.current.delete(key);
        }
        ownerMapRef.current.delete(key);
        host.remove();
        hostMapRef.current.delete(key);
      } else if (!ownerMapRef.current.has(key) && parking && host.parentElement !== parking) {
        setHostActiveState(host, false);
        parking.appendChild(host);
      }
    }
  }, []);

  useEffect(() => {
    const hosts = hostMapRef.current;
    const owners = ownerMapRef.current;
    const rafIds = attachRafIdsRef.current;
    return () => {
      if (typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
        for (const id of rafIds.values()) window.cancelAnimationFrame(id);
      }
      rafIds.clear();
      for (const host of hosts.values()) host.remove();
      hosts.clear();
      owners.clear();
    };
  }, []);

  const value = useMemo<RetainedSurfaceContextValue>(
    () => ({ getOrCreateHost, attachSlot, setSlotActive, detachSlot, syncMountedKeys }),
    [getOrCreateHost, attachSlot, setSlotActive, detachSlot, syncMountedKeys],
  );

  return (
    <RetainedSurfaceContext.Provider value={value}>
      {children}
      <div
        ref={parkingRef}
        hidden
        aria-hidden="true"
        data-testid="retained-surface-parking"
        style={{ display: 'none' }}
      />
    </RetainedSurfaceContext.Provider>
  );
};

export function useRetainedSurfaceContext(): RetainedSurfaceContextValue {
  const ctx = useContext(RetainedSurfaceContext);
  if (!ctx) {
    throw new Error('RetainedSurfaceSlot and RetainedSurfaceHost must be used within RetainedSurfaceProvider.');
  }
  return ctx;
}

export interface RetainedSurfaceSlotProps {
  resourceKey: string;
  isActive?: boolean;
  className?: string;
}

/** Placeholder slot inside a tab pane that claims its retained surface host without remounting. */
export const RetainedSurfaceSlot: React.FC<RetainedSurfaceSlotProps> = ({
  resourceKey, isActive = true, className,
}) => {
  const { attachSlot, setSlotActive, detachSlot } = useRetainedSurfaceContext();
  const slotRef = useRef<HTMLDivElement | null>(null);
  const activeRef = useRef(isActive);
  activeRef.current = isActive;

  useLayoutEffect(() => {
    const slotEl = slotRef.current;
    if (!slotEl || !resourceKey) return undefined;
    attachSlot(resourceKey, slotEl, activeRef.current);
    return () => detachSlot(resourceKey, slotEl);
  }, [attachSlot, detachSlot, resourceKey]);

  useLayoutEffect(() => {
    const slotEl = slotRef.current;
    if (slotEl && resourceKey) setSlotActive(resourceKey, slotEl, isActive);
  }, [isActive, resourceKey, setSlotActive]);

  return (
    <div
      ref={slotRef}
      className={className ? `workbench-retained-slot ${className}` : 'workbench-retained-slot'}
      data-testid={`retained-slot-${resourceKey}`}
      data-resource-key={resourceKey}
      style={FILL_STYLE}
    />
  );
};

const SECONDARY_MOUNT_IDLE_TIMEOUT_MS = 120;

export interface RetainedSurfaceHostProps {
  resourceKeys: ReadonlyArray<string>;
  activeResourceKeys?: ReadonlySet<string> | ReadonlyArray<string>;
  /** Keys that must mount immediately in frame 1 (e.g. primary chat surface). */
  priorityKeys?: ReadonlyArray<string>;
  /**
   * When true, frame 1 mounts only `priorityKeys` (plus already-mounted retained surfaces);
   * active companion panes mount post-paint via rAF + short idle timeout (<= 120ms),
   * and inactive background tabs stay unmounted until focused.
   */
  deferSecondary?: boolean;
  renderSurface: (resourceKey: string, isActive: boolean) => React.ReactNode;
}

/** Renders one stable React portal per unique `resourceKey`; unmounts only on explicit close. */
export const RetainedSurfaceHost: React.FC<RetainedSurfaceHostProps> = ({
  resourceKeys, activeResourceKeys, priorityKeys, deferSecondary = false, renderSurface,
}) => {
  const { getOrCreateHost, syncMountedKeys } = useRetainedSurfaceContext();
  const [revealedKeys, setRevealedKeys] = useState<ReadonlySet<string>>(() => new Set());

  const uniqueKeys = useMemo(() => {
    const seen = new Set<string>();
    return resourceKeys.filter((key) => {
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }, [resourceKeys]);

  const uniqueKeySet = useMemo(() => new Set(uniqueKeys), [uniqueKeys]);
  const activeSet = useMemo(
    () => (activeResourceKeys ? (activeResourceKeys instanceof Set ? activeResourceKeys : new Set(activeResourceKeys)) : null),
    [activeResourceKeys],
  );
  const prioritySet = useMemo(
    () => (priorityKeys && priorityKeys.length > 0 ? new Set(priorityKeys) : null),
    [priorityKeys],
  );

  const { keysToRender, pendingSecondaryKeys } = useMemo(() => {
    if (!deferSecondary) {
      return { keysToRender: uniqueKeys, pendingSecondaryKeys: [] as string[] };
    }
    const immediate: string[] = [];
    const pending: string[] = [];
    for (const key of uniqueKeys) {
      const isAlreadyMounted = revealedKeys.has(key);
      const isPriority = prioritySet ? prioritySet.has(key) : false;
      const isActive = activeSet ? activeSet.has(key) : true;
      if (isAlreadyMounted || isPriority) {
        immediate.push(key);
      } else if (isActive) {
        pending.push(key);
      }
      // Inactive background tabs stay unmounted until focused.
    }
    return { keysToRender: immediate, pendingSecondaryKeys: pending };
  }, [activeSet, deferSecondary, prioritySet, revealedKeys, uniqueKeys]);

  const pendingSignature = pendingSecondaryKeys.join('\0');

  useEffect(() => {
    if (!deferSecondary || pendingSecondaryKeys.length === 0) return undefined;
    if (typeof window === 'undefined') {
      setRevealedKeys((prev) => {
        const next = new Set(prev);
        let changed = false;
        for (const key of pendingSecondaryKeys) {
          if (!next.has(key)) {
            next.add(key);
            changed = true;
          }
        }
        return changed ? next : prev;
      });
      return undefined;
    }

    let cancelled = false;
    let rafId: number | null = null;
    let idleId: number | null = null;
    let timeoutId: number | null = null;

    const reveal = () => {
      if (cancelled) return;
      setRevealedKeys((prev) => {
        const next = new Set(prev);
        let changed = false;
        for (const key of pendingSecondaryKeys) {
          if (!next.has(key)) {
            next.add(key);
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    };

    const schedulePostPaint = () => {
      if (cancelled) return;
      if (typeof window.requestIdleCallback === 'function') {
        idleId = window.requestIdleCallback(reveal, { timeout: SECONDARY_MOUNT_IDLE_TIMEOUT_MS });
      } else {
        timeoutId = window.setTimeout(reveal, 0);
      }
    };

    if (typeof window.requestAnimationFrame === 'function') {
      rafId = window.requestAnimationFrame(schedulePostPaint);
    } else {
      schedulePostPaint();
    }

    return () => {
      cancelled = true;
      if (rafId !== null && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(rafId);
      }
      if (idleId !== null && typeof window.cancelIdleCallback === 'function') {
        window.cancelIdleCallback(idleId);
      }
      if (timeoutId !== null) {
        window.clearTimeout(timeoutId);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deferSecondary, pendingSignature]);

  useEffect(() => {
    syncMountedKeys(uniqueKeySet);
  }, [keysToRender, syncMountedKeys, uniqueKeySet]);

  useEffect(() => {
    setRevealedKeys((prev) => {
      let changed = false;
      for (const key of prev) {
        if (!uniqueKeySet.has(key)) {
          changed = true;
          break;
        }
      }
      if (!changed) return prev;
      const next = new Set<string>();
      for (const key of prev) {
        if (uniqueKeySet.has(key)) next.add(key);
      }
      return next;
    });
  }, [uniqueKeySet]);

  return (
    <>
      {keysToRender.map((resourceKey) =>
        createPortal(
          renderSurface(resourceKey, activeSet ? activeSet.has(resourceKey) : true),
          getOrCreateHost(resourceKey),
          resourceKey,
        ),
      )}
    </>
  );
};
