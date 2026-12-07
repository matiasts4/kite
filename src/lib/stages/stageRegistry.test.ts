import { describe, it, expect, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import {
  CUSTOM_WORKSPACE_STAGES,
  OPEN_WORKSPACE_STAGE_EVENT,
  getWorkspaceStageDefinition,
  isCustomWorkspaceStageId,
  openWorkspaceStage,
} from './stageRegistry';
import { useWorkspaceStage } from './useWorkspaceStage';

describe('stageRegistry & useWorkspaceStage (S1)', () => {
  it('registers command-center, plans-board, agent-board, and review-studio definitions with expected metadata', () => {
    expect(CUSTOM_WORKSPACE_STAGES).toHaveLength(4);
    expect(CUSTOM_WORKSPACE_STAGES.map((s) => s.id)).toEqual([
      'command-center',
      'plans-board',
      'agent-board',
      'review-studio',
    ]);
    expect(getWorkspaceStageDefinition('command-center')?.title).toBe('Command Center');
    expect(getWorkspaceStageDefinition('plans-board')?.title).toBe('Plans Board');
    expect(getWorkspaceStageDefinition('agent-board')?.title).toBe('Agent Board');
    expect(getWorkspaceStageDefinition('review-studio')?.title).toBe('Review Studio');
    expect(getWorkspaceStageDefinition('default')).toBeNull();
    expect(getWorkspaceStageDefinition('unknown')).toBeNull();
  });

  it('validates custom workspace stage IDs accurately', () => {
    expect(isCustomWorkspaceStageId('command-center')).toBe(true);
    expect(isCustomWorkspaceStageId('plans-board')).toBe(true);
    expect(isCustomWorkspaceStageId('agent-board')).toBe(true);
    expect(isCustomWorkspaceStageId('review-studio')).toBe(true);
    expect(isCustomWorkspaceStageId('default')).toBe(false);
    expect(isCustomWorkspaceStageId('invalid')).toBe(false);
    expect(isCustomWorkspaceStageId(null)).toBe(false);
    expect(isCustomWorkspaceStageId(123)).toBe(false);
  });

  it('dispatches OPEN_WORKSPACE_STAGE_EVENT via openWorkspaceStage', () => {
    const handler = vi.fn();
    window.addEventListener(OPEN_WORKSPACE_STAGE_EVENT, handler);

    openWorkspaceStage('command-center');

    expect(handler).toHaveBeenCalledTimes(1);
    const event = handler.mock.calls[0][0] as CustomEvent<{ stageId: string }>;
    expect(event.detail).toEqual({ stageId: 'command-center' });

    window.removeEventListener(OPEN_WORKSPACE_STAGE_EVENT, handler);
  });

  it('throws when openWorkspaceStage receives an unregistered stage id', () => {
    expect(() => openWorkspaceStage('nonexistent' as never)).toThrow(
      'Unknown workspace stage'
    );
  });

  it('useWorkspaceStage boots as default, reacts to stage events, and resets on closeStage', () => {
    const { result, unmount } = renderHook(() => useWorkspaceStage());

    expect(result.current.activeStage).toBe('default');

    act(() => {
      openWorkspaceStage('plans-board');
    });
    expect(result.current.activeStage).toBe('plans-board');

    act(() => {
      result.current.setActiveStage('command-center');
    });
    expect(result.current.activeStage).toBe('command-center');

    act(() => {
      result.current.closeStage();
    });
    expect(result.current.activeStage).toBe('default');

    unmount();

    // Events dispatched after unmount should not throw or leak
    expect(() => openWorkspaceStage('command-center')).not.toThrow();
  });
});
