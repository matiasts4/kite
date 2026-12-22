import React, {
  createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef,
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
      window.dispatchEvent(
        new CustomEvent('kite:retained-surface-attached', { detail: { resourceKey } }),
      );
    };
    fire();
    if (typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(fire);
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
    return () => {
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

export interface RetainedSurfaceHostProps {
  resourceKeys: ReadonlyArray<string>;
  activeResourceKeys?: ReadonlySet<string> | ReadonlyArray<string>;
  renderSurface: (resourceKey: string, isActive: boolean) => React.ReactNode;
}

/** Renders one stable React portal per unique `resourceKey`; unmounts only on explicit close. */
export const RetainedSurfaceHost: React.FC<RetainedSurfaceHostProps> = ({
  resourceKeys, activeResourceKeys, renderSurface,
}) => {
  const { getOrCreateHost, syncMountedKeys } = useRetainedSurfaceContext();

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

  useEffect(() => {
    syncMountedKeys(uniqueKeySet);
  }, [syncMountedKeys, uniqueKeySet]);

  return (
    <>
      {uniqueKeys.map((resourceKey) =>
        createPortal(
          renderSurface(resourceKey, activeSet ? activeSet.has(resourceKey) : true),
          getOrCreateHost(resourceKey),
          resourceKey,
        ),
      )}
    </>
  );
};
