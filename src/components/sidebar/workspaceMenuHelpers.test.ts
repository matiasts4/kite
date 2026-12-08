import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetAppLocaleForTests } from '../../lib/i18n';
import type { Workspace } from '../../types';
import {
  applyWorkspaceOptimisticOrder,
  buildWorkspaceContextMenuState,
  calculateWorkspaceDropSlot,
  resolveWorkspaceDropTargetIndex,
  splitWorkspacesByPin,
} from './workspaceMenuHelpers';

function makeWorkspace(id: string, pinned = false): Workspace {
  return {
    id,
    displayName: id,
    createdAtUnixMs: 1,
    lastOpenedAtUnixMs: 1,
    pinned,
    available: true,
  };
}

function simulateRustMoveWorkspace(list: readonly Workspace[], id: string, toIndex: number): string[] {
  const next = list.slice();
  const pos = next.findIndex((w) => w.id === id);
  if (pos >= 0) {
    const [item] = next.splice(pos, 1);
    const insertIdx = Math.min(toIndex, next.length);
    next.splice(insertIdx, 0, item);
  }
  return next.map((w) => w.id);
}

describe('workspaceMenuHelpers drag-reorder math', () => {
  beforeEach(() => {
    resetAppLocaleForTests('en');
  });

  afterEach(() => {
    resetAppLocaleForTests();
  });
  it('resolves exact raw move_workspace indices across interleaved pinned and unpinned lists', () => {
    const raw = [
      makeWorkspace('u1', false),
      makeWorkspace('p1', true),
      makeWorkspace('u2', false),
      makeWorkspace('p2', true),
      makeWorkspace('u3', false),
    ];
    const { pinnedWorkspaces, unpinnedWorkspaces } = splitWorkspacesByPin(raw);

    // Move u1 (g0) -> g1 (after u2): unpinned becomes [u2, u1, u3]
    const u1ToG1 = resolveWorkspaceDropTargetIndex(raw, unpinnedWorkspaces, 'u1', 1);
    expect(u1ToG1).toBe(2);
    const afterU1ToG1 = simulateRustMoveWorkspace(raw, 'u1', u1ToG1!);
    expect(afterU1ToG1.filter((id) => id.startsWith('u'))).toEqual(['u2', 'u1', 'u3']);

    // Move u1 (g0) -> g2 (after u3): unpinned becomes [u2, u3, u1]
    const u1ToG2 = resolveWorkspaceDropTargetIndex(raw, unpinnedWorkspaces, 'u1', 2);
    expect(u1ToG2).toBe(4);
    const afterU1ToG2 = simulateRustMoveWorkspace(raw, 'u1', u1ToG2!);
    expect(afterU1ToG2.filter((id) => id.startsWith('u'))).toEqual(['u2', 'u3', 'u1']);

    // Move u3 (g2) -> g0 (before u1): unpinned becomes [u3, u1, u2]
    const u3ToG0 = resolveWorkspaceDropTargetIndex(raw, unpinnedWorkspaces, 'u3', 0);
    expect(u3ToG0).toBe(0);
    const afterU3ToG0 = simulateRustMoveWorkspace(raw, 'u3', u3ToG0!);
    expect(afterU3ToG0.filter((id) => id.startsWith('u'))).toEqual(['u3', 'u1', 'u2']);

    // Move p2 (g1) -> g0 (before p1): pinned becomes [p2, p1]
    const p2ToG0 = resolveWorkspaceDropTargetIndex(raw, pinnedWorkspaces, 'p2', 0);
    expect(p2ToG0).toBe(1);
    const afterP2ToG0 = simulateRustMoveWorkspace(raw, 'p2', p2ToG0!);
    expect(afterP2ToG0.filter((id) => id.startsWith('p'))).toEqual(['p2', 'p1']);

    // No-op or out-of-bounds returns null
    expect(resolveWorkspaceDropTargetIndex(raw, unpinnedWorkspaces, 'u2', 1)).toBeNull();
    expect(resolveWorkspaceDropTargetIndex(raw, unpinnedWorkspaces, 'u2', -1)).toBeNull();
    expect(resolveWorkspaceDropTargetIndex(raw, unpinnedWorkspaces, 'u2', 3)).toBeNull();
  });

  it('computes vertical drop slot from header midpoints and clamps to group bounds', () => {
    const mids = new Map<string, number>([
      ['u1', 56],
      ['u2', 156],
      ['u3', 256],
    ]);

    expect(calculateWorkspaceDropSlot(['u1', 'u2', 'u3'], mids, 'u1', 165)).toBe(1);
    expect(calculateWorkspaceDropSlot(['u1', 'u2', 'u3'], mids, 'u1', 270)).toBe(2);
    expect(calculateWorkspaceDropSlot(['u1', 'u2', 'u3'], mids, 'u1', 80)).toBe(0);
    expect(calculateWorkspaceDropSlot(['u1', 'u2', 'u3'], mids, 'u3', 10)).toBe(0);
    expect(calculateWorkspaceDropSlot(['u1', 'u2', 'u3'], mids, 'u3', 150)).toBe(1);
    expect(calculateWorkspaceDropSlot(['u1'], mids, 'u1', 10)).toBeNull();
  });

  it('applies optimistic move identically to backend remove+insert order', () => {
    expect(applyWorkspaceOptimisticOrder(['p1', 'u1', 'u2', 'u3'], 'u1', 'u2')).toEqual([
      'p1',
      'u2',
      'u1',
      'u3',
    ]);
    expect(applyWorkspaceOptimisticOrder(['p1', 'u1', 'u2', 'u3'], 'u3', 'u1')).toEqual([
      'p1',
      'u3',
      'u1',
      'u2',
    ]);
    expect(applyWorkspaceOptimisticOrder(['p1', 'u1'], 'u1', 'u1')).toBeNull();
  });

  it('builds localized workspace context menus for en and es', () => {
    const ws = makeWorkspace('ws-1', true);
    const noop = vi.fn();

    const enMenu = buildWorkspaceContextMenuState({
      workspace: { ...ws, available: false },
      x: 0,
      y: 0,
      groupIndex: 0,
      groupLength: 1,
      primaryActionTitle: 'New Session…',
      pinNoun: 'Workspace',
      onPrimaryAction: noop,
      onTogglePin: noop,
      onMove: noop,
      onReveal: noop,
      onCopyPath: noop,
      onStartRename: noop,
      onRemoveFromList: noop,
      locale: 'en',
    });
    expect(enMenu.header?.subtitle).toBe('Folder unavailable');
    expect(enMenu.sections.flat().find((i) => i.id === 'pin')?.title).toBe('Unpin Workspace');
    expect(enMenu.sections.flat().find((i) => i.id === 'copy-path')?.title).toBe('Copy Path');

    const esMenu = buildWorkspaceContextMenuState({
      workspace: { ...ws, available: false },
      x: 0,
      y: 0,
      groupIndex: 0,
      groupLength: 1,
      primaryActionTitle: 'Nueva sesión…',
      pinNoun: 'Workspace',
      onPrimaryAction: noop,
      onTogglePin: noop,
      onMove: noop,
      onReveal: noop,
      onCopyPath: noop,
      onStartRename: noop,
      onRemoveFromList: noop,
      locale: 'es',
    });
    expect(esMenu.header?.subtitle).toBe('Carpeta no disponible');
    expect(esMenu.sections.flat().find((i) => i.id === 'pin')?.title).toBe('Desfijar espacio de trabajo');
    expect(esMenu.sections.flat().find((i) => i.id === 'copy-path')?.title).toBe('Copiar ruta');
  });
});
