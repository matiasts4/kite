import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  MOD_REGISTRY_CHANGED_EVENT,
  getModsForRegion,
  getModsForSlot,
  listRegisteredMods,
} from './modRegistry';
import {
  REGION_MODS_CHANGED_EVENT,
  clearModConfig,
  disableMod,
  enableMod,
  getActiveModsForRegion,
  getActiveModsForSlot,
  getDockAvailableMods,
  getModAssignedRegion,
  getModAssignedRegions,
  getModConfig,
  getModScope,
  readRegionModsState,
  reorderRegionMod,
  resetRegionModsState,
  setModConfigValue,
  setModRegion,
  setModRegions,
  setModScope,
  toggleMod,
  toggleModRegion,
} from './modRuntime';
import type {
  ActiveRegionMod,
  ModExtensionSlot,
  ModRegion,
  ModScope,
  ModSlotQueryContext,
  RegionModsState,
  RegisteredModEntry,
} from './modTypes';

function useSyncedModsRuntimeState(): {
  state: RegionModsState;
  setState: React.Dispatch<React.SetStateAction<RegionModsState>>;
  registryRevision: number;
} {
  const [state, setState] = useState<RegionModsState>(() => readRegionModsState());
  const [registryRevision, setRegistryRevision] = useState(0);

  useEffect(() => {
    const syncState = () => {
      setState(readRegionModsState());
    };
    const syncRegistry = () => {
      setRegistryRevision((prev) => prev + 1);
      setState(readRegionModsState());
    };

    syncState();
    if (typeof window === 'undefined') return undefined;

    window.addEventListener(REGION_MODS_CHANGED_EVENT, syncState);
    window.addEventListener(MOD_REGISTRY_CHANGED_EVENT, syncRegistry);
    return () => {
      window.removeEventListener(REGION_MODS_CHANGED_EVENT, syncState);
      window.removeEventListener(MOD_REGISTRY_CHANGED_EVENT, syncRegistry);
    };
  }, []);

  return { state, setState, registryRevision };
}

export interface UseRegionModsReturn {
  region: ModRegion | null;
  availableMods: RegisteredModEntry[];
  enabledMods: ActiveRegionMod[];
  state: RegionModsState;
  isEnabled: (id: string) => boolean;
  getAssignedRegion: (id: string) => ModRegion | null;
  getAssignedRegions: (id: string) => ModExtensionSlot[];
  enable: (id: string, targetRegion?: ModRegion) => void;
  disable: (id: string) => void;
  toggle: (id: string, targetRegion?: ModRegion) => void;
  setRegion: (id: string, targetRegion: ModRegion) => void;
  toggleRegion: (id: string, targetRegion: ModExtensionSlot) => void;
  setRegions: (id: string, regions: ModExtensionSlot[]) => void;
  reorder: (
    targetRegion: ModExtensionSlot,
    modId: string,
    directionOrIndex: 'up' | 'down' | number
  ) => void;
  setScope: (id: string, scope: ModScope) => void;
  getScope: (id: string) => ModScope;
  setConfigValue: (id: string, key: string, value: unknown, workspaceId?: string | null) => void;
  getConfig: (id: string, workspaceId?: string | null) => Record<string, unknown>;
  clearConfig: (id: string, workspaceId?: string | null) => void;
  resetAll: () => void;
}

export function useRegionMods(region?: ModRegion): UseRegionModsReturn {
  const { state, setState, registryRevision } = useSyncedModsRuntimeState();

  const availableMods = useMemo(() => {
    void registryRevision;
    return region ? getModsForRegion(region) : listRegisteredMods();
  }, [region, registryRevision]);

  const enabledMods = useMemo(() => {
    void state;
    void registryRevision;
    return getActiveModsForRegion(region);
  }, [region, state, registryRevision]);

  const isEnabled = useCallback(
    (id: string) => Boolean(state.enabledById[id]?.enabled),
    [state]
  );

  const getAssignedRegion = useCallback(
    (id: string) => {
      void state;
      return getModAssignedRegion(id);
    },
    [state]
  );

  const getAssignedRegions = useCallback(
    (id: string) => {
      void state;
      return getModAssignedRegions(id);
    },
    [state]
  );

  const handleEnable = useCallback(
    (id: string, targetRegion?: ModRegion) => {
      setState(enableMod(id, targetRegion ?? region));
    },
    [region, setState]
  );

  const handleDisable = useCallback(
    (id: string) => {
      setState(disableMod(id));
    },
    [setState]
  );

  const handleToggle = useCallback(
    (id: string, targetRegion?: ModRegion) => {
      setState(toggleMod(id, targetRegion ?? region));
    },
    [region, setState]
  );

  const handleSetRegion = useCallback(
    (id: string, targetRegion: ModRegion) => {
      setState(setModRegion(id, targetRegion));
    },
    [setState]
  );

  const handleToggleRegion = useCallback(
    (id: string, targetRegion: ModExtensionSlot) => {
      setState(toggleModRegion(id, targetRegion));
    },
    [setState]
  );

  const handleSetRegions = useCallback(
    (id: string, regions: ModExtensionSlot[]) => {
      setState(setModRegions(id, regions));
    },
    [setState]
  );

  const handleReorder = useCallback(
    (
      targetRegion: ModExtensionSlot,
      modId: string,
      directionOrIndex: 'up' | 'down' | number
    ) => {
      setState(reorderRegionMod(targetRegion, modId, directionOrIndex));
    },
    [setState]
  );

  const handleSetScope = useCallback(
    (id: string, scope: ModScope) => {
      setState(setModScope(id, scope));
    },
    [setState]
  );

  const handleGetScope = useCallback(
    (id: string) => {
      void state;
      return getModScope(id);
    },
    [state]
  );

  const handleSetConfigValue = useCallback(
    (id: string, key: string, value: unknown, workspaceId?: string | null) => {
      setState(setModConfigValue(id, key, value, workspaceId));
    },
    [setState]
  );

  const handleGetConfig = useCallback(
    (id: string, workspaceId?: string | null) => {
      void state;
      return getModConfig(id, undefined, workspaceId);
    },
    [state]
  );

  const handleClearConfig = useCallback(
    (id: string, workspaceId?: string | null) => {
      setState(clearModConfig(id, workspaceId));
    },
    [setState]
  );

  const handleResetAll = useCallback(() => {
    setState(resetRegionModsState());
  }, [setState]);

  return {
    region: region ?? null,
    availableMods,
    enabledMods,
    state,
    isEnabled,
    getAssignedRegion,
    getAssignedRegions,
    enable: handleEnable,
    disable: handleDisable,
    toggle: handleToggle,
    setRegion: handleSetRegion,
    toggleRegion: handleToggleRegion,
    setRegions: handleSetRegions,
    reorder: handleReorder,
    setScope: handleSetScope,
    getScope: handleGetScope,
    setConfigValue: handleSetConfigValue,
    getConfig: handleGetConfig,
    clearConfig: handleClearConfig,
    resetAll: handleResetAll,
  };
}

/**
 * Returns every enabled mod whose allowed regions/slots include `'right-dock'`,
 * completely decoupled from ambient projections (`sidebar`, `status-bar`).
 */
export function useDockAvailableMods(): ActiveRegionMod[] {
  const { state, registryRevision } = useSyncedModsRuntimeState();
  return useMemo(() => {
    void state;
    void registryRevision;
    return getDockAvailableMods();
  }, [state, registryRevision]);
}

export interface UseRegionModsForSlotReturn {
  slot: ModExtensionSlot;
  availableMods: RegisteredModEntry[];
  enabledMods: ActiveRegionMod[];
  state: RegionModsState;
  isEnabled: (id: string) => boolean;
  reorder: (modId: string, directionOrIndex: 'up' | 'down' | number) => void;
  toggleRegion: (id: string, targetSlot: ModExtensionSlot) => void;
  setRegions: (id: string, slots: ModExtensionSlot[]) => void;
  setScope: (id: string, scope: ModScope) => void;
  getConfig: (id: string, workspaceId?: string | null) => Record<string, unknown>;
  setConfigValue: (id: string, key: string, value: unknown, workspaceId?: string | null) => void;
  clearConfig: (id: string, workspaceId?: string | null) => void;
}

export function useRegionModsForSlot(
  slot: ModExtensionSlot,
  context?: ModSlotQueryContext
): UseRegionModsForSlotReturn {
  const { state, setState, registryRevision } = useSyncedModsRuntimeState();
  const workspaceId = context?.workspaceId;
  const mode = context?.mode;
  const scope = context?.scope;

  const availableMods = useMemo(() => {
    void registryRevision;
    return getModsForSlot(slot);
  }, [slot, registryRevision]);

  const enabledMods = useMemo(() => {
    void state;
    void registryRevision;
    return getActiveModsForSlot(slot, { workspaceId, mode, scope });
  }, [slot, state, registryRevision, workspaceId, mode, scope]);

  const isEnabled = useCallback(
    (id: string) => Boolean(state.enabledById[id]?.enabled),
    [state]
  );

  const reorder = useCallback(
    (modId: string, directionOrIndex: 'up' | 'down' | number) => {
      setState(reorderRegionMod(slot, modId, directionOrIndex));
    },
    [slot, setState]
  );

  const handleToggleRegion = useCallback(
    (id: string, targetSlot: ModExtensionSlot) => {
      setState(toggleModRegion(id, targetSlot));
    },
    [setState]
  );

  const handleSetRegions = useCallback(
    (id: string, slots: ModExtensionSlot[]) => {
      setState(setModRegions(id, slots));
    },
    [setState]
  );

  const handleSetScope = useCallback(
    (id: string, nextScope: ModScope) => {
      setState(setModScope(id, nextScope));
    },
    [setState]
  );

  const handleGetConfig = useCallback(
    (id: string, targetWorkspaceId?: string | null) => {
      void state;
      return getModConfig(id, undefined, targetWorkspaceId ?? workspaceId);
    },
    [state, workspaceId]
  );

  const handleSetConfigValue = useCallback(
    (id: string, key: string, value: unknown, targetWorkspaceId?: string | null) => {
      setState(setModConfigValue(id, key, value, targetWorkspaceId ?? workspaceId));
    },
    [setState, workspaceId]
  );

  const handleClearConfig = useCallback(
    (id: string, targetWorkspaceId?: string | null) => {
      setState(clearModConfig(id, targetWorkspaceId ?? workspaceId));
    },
    [setState, workspaceId]
  );

  return {
    slot,
    availableMods,
    enabledMods,
    state,
    isEnabled,
    reorder,
    toggleRegion: handleToggleRegion,
    setRegions: handleSetRegions,
    setScope: handleSetScope,
    getConfig: handleGetConfig,
    setConfigValue: handleSetConfigValue,
    clearConfig: handleClearConfig,
  };
}
