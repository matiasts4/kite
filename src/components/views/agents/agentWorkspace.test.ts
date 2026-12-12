import { describe, expect, it } from 'vitest';
import {
  isPlaceResolved,
  matchWorkspaceForPlace,
  normalizeComparableFsPath,
  resolveAgentDefaultWorkspaceId,
  workspaceLabel,
  workspacePathValue,
} from './agentWorkspace';

describe('agentWorkspace helpers', () => {
  const workspaces = [
    {
      id: 'ws-kite',
      displayName: 'kite',
      path: 'C:\\Users\\PC\\Desktop\\Proyectos\\kite',
    },
    {
      id: 'ws-crm',
      displayName: 'crm-conecta',
      path: 'C:\\Users\\PC\\Desktop\\Proyectos\\crm-conecta',
    },
  ];

  it('normalizes slashes, trailing separators, casing, and Windows verbatim prefixes', () => {
    expect(normalizeComparableFsPath('\\\\?\\C:\\Users\\PC\\Desktop\\Proyectos\\kite\\')).toBe(
      'c:/users/pc/desktop/proyectos/kite'
    );
    expect(normalizeComparableFsPath('c:/users/pc/desktop/proyectos/kite/')).toBe(
      'c:/users/pc/desktop/proyectos/kite'
    );
  });

  it('matches workspaces by id, displayName, or canonical path', () => {
    expect(matchWorkspaceForPlace('ws-kite', workspaces)?.id).toBe('ws-kite');
    expect(matchWorkspaceForPlace('KITE', workspaces)?.id).toBe('ws-kite');
    expect(matchWorkspaceForPlace('c:/users/pc/desktop/proyectos/kite/', workspaces)?.id).toBe('ws-kite');
    expect(matchWorkspaceForPlace('\\\\?\\C:\\Users\\PC\\Desktop\\Proyectos\\crm-conecta', workspaces)?.id).toBe(
      'ws-crm'
    );
    expect(matchWorkspaceForPlace('HackatonSolana', workspaces)).toBeUndefined();
  });

  it('resolves primary Place workspace ahead of fallback, and falls back cleanly when unmatched', () => {
    expect(
      resolveAgentDefaultWorkspaceId(
        { placeDisplayNames: ['C:\\Users\\PC\\Desktop\\Proyectos\\kite'] },
        workspaces,
        'ws-crm'
      )
    ).toBe('ws-kite');

    expect(
      resolveAgentDefaultWorkspaceId({ placeDisplayNames: ['Workspace Alpha'] }, workspaces, 'ws-crm')
    ).toBe('ws-crm');

    expect(resolveAgentDefaultWorkspaceId({ placeDisplayNames: [] }, workspaces, null)).toBeNull();
  });

  it('identifies resolved workspaces and filesystem paths vs bare unresolved labels', () => {
    expect(isPlaceResolved('kite', workspaces)).toBe(true);
    expect(isPlaceResolved('C:\\Custom\\Repo', workspaces)).toBe(true);
    expect(isPlaceResolved('/Users/dev/repo', workspaces)).toBe(true);
    expect(isPlaceResolved('HackatonSolana', workspaces)).toBe(false);
    expect(isPlaceResolved('   ', workspaces)).toBe(false);
  });

  it('extracts workspace labels and paths cleanly', () => {
    expect(workspaceLabel(workspaces[0])).toBe('kite');
    expect(workspacePathValue(workspaces[0])).toBe('C:\\Users\\PC\\Desktop\\Proyectos\\kite');
    expect(workspacePathValue({ id: 'ws-id-only', displayName: 'Only Name' })).toBe('Only Name');
  });
});
