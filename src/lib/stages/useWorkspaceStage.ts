import { useCallback, useEffect, useState } from 'react';
import {
  OPEN_WORKSPACE_STAGE_EVENT,
  type OpenWorkspaceStageEventDetail,
  type WorkspaceStageId,
  isCustomWorkspaceStageId,
} from './stageRegistry';
import { resolveEffectiveLayoutStructure } from '../templates/surfaceSlotRegistry';

export interface UseWorkspaceStageResult {
  activeStage: WorkspaceStageId;
  setActiveStage: (id: WorkspaceStageId) => void;
  closeStage: () => void;
}

function resolveInitialWorkspaceStage(): WorkspaceStageId {
  const preset = resolveEffectiveLayoutStructure().stagePreset;
  return preset === 'default' || isCustomWorkspaceStageId(preset) ? preset : 'default';
}

/**
 * Manages the active workspace stage, initializing from the preseeded effective
 * layout structure (`resolveEffectiveLayoutStructure().stagePreset`, falling back
 * to `'default'`) and reacting to `OPEN_WORKSPACE_STAGE_EVENT` dispatches.
 */
export function useWorkspaceStage(): UseWorkspaceStageResult {
  const [activeStage, setActiveStageState] = useState<WorkspaceStageId>(
    resolveInitialWorkspaceStage
  );

  const setActiveStage = useCallback((id: WorkspaceStageId) => {
    if (id === 'default' || isCustomWorkspaceStageId(id)) {
      setActiveStageState(id);
    }
  }, []);

  const closeStage = useCallback(() => {
    setActiveStageState('default');
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const handleOpenStage = (event: Event) => {
      const detail = (event as CustomEvent<OpenWorkspaceStageEventDetail | undefined>).detail;
      const nextStageId = detail?.stageId;
      if (nextStageId === 'default' || isCustomWorkspaceStageId(nextStageId)) {
        setActiveStageState(nextStageId);
      }
    };

    window.addEventListener(OPEN_WORKSPACE_STAGE_EVENT, handleOpenStage);
    return () => {
      window.removeEventListener(OPEN_WORKSPACE_STAGE_EVENT, handleOpenStage);
    };
  }, []);

  return {
    activeStage,
    setActiveStage,
    closeStage,
  };
}
