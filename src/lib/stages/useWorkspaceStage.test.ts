import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useWorkspaceStage } from './useWorkspaceStage';
import { openWorkspaceStage } from './stageRegistry';
import {
  applyTemplateToDocument,
  preseedTemplateOnBoot,
  resetTemplateRuntimeForTests,
  writeStoredActiveTemplate,
} from '../templates/templateRuntime';
import { DEFAULT_KITE_TEMPLATE, type KiteTemplateManifest } from '../templates/templateSchema';

function makeStageTemplate(
  id: string,
  stagePreset: 'default' | 'command-center' | 'plans-board'
): KiteTemplateManifest {
  return {
    ...DEFAULT_KITE_TEMPLATE,
    id,
    name: `Template ${id}`,
    layout: {
      ...DEFAULT_KITE_TEMPLATE.layout,
      stagePreset,
    },
  };
}

describe('useWorkspaceStage cold-start boot (S1 / T1)', () => {
  beforeEach(() => {
    localStorage.clear();
    resetTemplateRuntimeForTests();
    applyTemplateToDocument(DEFAULT_KITE_TEMPLATE);
  });

  afterEach(() => {
    resetTemplateRuntimeForTests();
    applyTemplateToDocument(DEFAULT_KITE_TEMPLATE);
    localStorage.clear();
  });

  it('boots in default stage with no regression when the active layout is default', () => {
    writeStoredActiveTemplate(DEFAULT_KITE_TEMPLATE);
    resetTemplateRuntimeForTests();
    preseedTemplateOnBoot();

    const { result } = renderHook(() => useWorkspaceStage());
    expect(result.current.activeStage).toBe('default');
  });

  it('derives initial stagePreset from preseeded command-center layout on cold start', () => {
    writeStoredActiveTemplate(makeStageTemplate('mission-control', 'command-center'));
    resetTemplateRuntimeForTests();
    preseedTemplateOnBoot();

    const { result } = renderHook(() => useWorkspaceStage());
    expect(result.current.activeStage).toBe('command-center');

    act(() => {
      result.current.closeStage();
    });
    expect(result.current.activeStage).toBe('default');
  });

  it('derives initial stagePreset from preseeded plans-board layout on cold start and still reacts to events', () => {
    writeStoredActiveTemplate(makeStageTemplate('plans-workspace', 'plans-board'));
    resetTemplateRuntimeForTests();
    preseedTemplateOnBoot();

    const { result } = renderHook(() => useWorkspaceStage());
    expect(result.current.activeStage).toBe('plans-board');

    act(() => {
      openWorkspaceStage('command-center');
    });
    expect(result.current.activeStage).toBe('command-center');

    act(() => {
      result.current.setActiveStage('default');
    });
    expect(result.current.activeStage).toBe('default');
  });
});
