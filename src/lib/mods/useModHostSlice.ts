import { useCallback, useMemo, useSyncExternalStore } from 'react';
import {
  deriveLegacyModRuntimeData,
  getModHostSlice,
  getModHostSnapshot,
  getRequiredModDataSlices,
  subscribeModHostSlice,
  subscribeModHostSnapshot,
  subscribeRequiredModDataSlices,
} from './modHostContext';
import type {
  ModDataSliceKey,
  ModHostSliceMap,
  ModHostSnapshot,
  ModRuntimeDataContext,
} from './modTypes';

/**
 * Lazily subscribes a component to ONE specific domain slice of ModHostContext v2.
 * Updates to unrelated slices trigger zero re-renders.
 */
export function useModHostSlice<K extends ModDataSliceKey>(sliceKey: K): ModHostSliceMap[K] {
  const subscribe = useCallback(
    (onStoreChange: () => void) => subscribeModHostSlice(sliceKey, onStoreChange),
    [sliceKey]
  );
  const getSnapshot = useCallback(() => getModHostSlice(sliceKey), [sliceKey]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/**
 * Subscribes to the full ModHostContext v2 snapshot.
 * Prefer `useModHostSlice(key)` inside individual mods to minimize re-renders.
 */
export function useModHostSnapshot(): ModHostSnapshot {
  return useSyncExternalStore(subscribeModHostSnapshot, getModHostSnapshot, getModHostSnapshot);
}

/**
 * Subscribes to the set of ModDataSliceKey values currently required by active slice hooks
 * or enabled mods so host collectors stay completely idle when unused.
 */
export function useRequiredModDataSlices(): ReadonlySet<ModDataSliceKey> {
  const subscribe = useCallback((onStoreChange: () => void) => {
    return subscribeRequiredModDataSlices(() => onStoreChange());
  }, []);
  return useSyncExternalStore(subscribe, getRequiredModDataSlices, getRequiredModDataSlices);
}

/**
 * Returns the live 15-key legacy ModRuntimeDataContext derived from ModHostContext v2.
 */
export function useLegacyModRuntimeData(): ModRuntimeDataContext {
  const snapshot = useModHostSnapshot();
  return useMemo(() => deriveLegacyModRuntimeData(snapshot), [snapshot]);
}
