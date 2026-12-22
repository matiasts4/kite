import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SPACE_KEY,
  getSpaceWorkbenchStorageId,
  normalizeWorktreePath,
  parseSpaceKey,
  resolveSpaceDockScopeKey,
  resolveSpaceKey,
  spaceKeyFromDockScopeKey,
} from './spaceScope';

describe('spaceScope', () => {
  it('normalizes worktree paths across platforms and handles empty inputs', () => {
    expect(normalizeWorktreePath(undefined)).toBeNull();
    expect(normalizeWorktreePath(null)).toBeNull();
    expect(normalizeWorktreePath('')).toBeNull();
    expect(normalizeWorktreePath('   ')).toBeNull();
    expect(normalizeWorktreePath('/')).toBe('/');
    expect(normalizeWorktreePath('///')).toBe('/');
    expect(normalizeWorktreePath('C:\\')).toBe('c:/');
    expect(normalizeWorktreePath('C:/')).toBe('c:/');
    expect(normalizeWorktreePath('  C:\\Users\\Dev\\repo\\  ')).toBe('c:/Users/Dev/repo');
    expect(normalizeWorktreePath('D:/Projects/kite///')).toBe('d:/Projects/kite');
    expect(normalizeWorktreePath('/srv/worktrees/feat-a/')).toBe('/srv/worktrees/feat-a');
  });

  it('resolves local default, local worktree, and remote host + workspace + worktree keys', () => {
    expect(resolveSpaceKey({})).toBe(DEFAULT_SPACE_KEY);
    expect(resolveSpaceKey({ hostId: '', workspaceId: '  ' })).toBe('ws:default');
    expect(resolveSpaceKey({ hostId: 'local', workspaceId: 'proj-1' })).toBe('ws:proj-1');
    expect(
      resolveSpaceKey({
        hostId: 'local',
        workspaceId: 'proj-1',
        worktreePath: 'C:\\Work\\proj-1-wt\\',
      })
    ).toBe('ws:proj-1::wt:c:/Work/proj-1-wt');
    expect(
      resolveSpaceKey({
        hostId: 'vps-eu',
        workspaceId: 'proj-1',
        worktreePath: '/srv/wt/feat-1/',
      })
    ).toBe('node:vps-eu::ws:proj-1::wt:/srv/wt/feat-1');
    expect(resolveSpaceKey({ hostId: 'vps-eu', workspaceId: '  ' })).toBe(
      'node:vps-eu::ws:default'
    );
  });

  it('preserves backward-compatible storage IDs for local non-worktree workspaces', () => {
    expect(getSpaceWorkbenchStorageId({})).toBeUndefined();
    expect(getSpaceWorkbenchStorageId({ hostId: 'local', workspaceId: '   ' })).toBeUndefined();
    expect(getSpaceWorkbenchStorageId({ workspaceId: 'ws-alpha' })).toBe('ws-alpha');
    expect(getSpaceWorkbenchStorageId({ hostId: 'local', workspaceId: 'ws-alpha' })).toBe(
      'ws-alpha'
    );
    expect(
      getSpaceWorkbenchStorageId({
        hostId: 'local',
        workspaceId: 'ws-alpha',
        worktreePath: 'C:\\wt\\branch-a\\',
      })
    ).toBe('ws:ws-alpha::wt:c:/wt/branch-a');
    expect(getSpaceWorkbenchStorageId({ hostId: 'node-1', workspaceId: 'ws-alpha' })).toBe(
      'node:node-1::ws:ws-alpha'
    );
    expect(
      getSpaceWorkbenchStorageId({
        hostId: 'node-1',
        workspaceId: 'ws-alpha',
        worktreePath: '/srv/wt/a/',
      })
    ).toBe('node:node-1::ws:ws-alpha::wt:/srv/wt/a');
  });

  it('builds and unwraps space dock scope keys idempotently without double prefixing', () => {
    expect(resolveSpaceDockScopeKey('')).toBe(`space:${DEFAULT_SPACE_KEY}`);
    expect(resolveSpaceDockScopeKey('   ')).toBe(`space:${DEFAULT_SPACE_KEY}`);
    expect(resolveSpaceDockScopeKey('space:')).toBe(`space:${DEFAULT_SPACE_KEY}`);
    expect(resolveSpaceDockScopeKey('ws:proj-1')).toBe('space:ws:proj-1');
    expect(resolveSpaceDockScopeKey('space:ws:proj-1')).toBe('space:ws:proj-1');
    expect(resolveSpaceDockScopeKey('space:space:node:vps::ws:p1')).toBe(
      'space:node:vps::ws:p1'
    );

    expect(spaceKeyFromDockScopeKey('code')).toBeNull();
    expect(spaceKeyFromDockScopeKey('thread:abc')).toBeNull();
    expect(spaceKeyFromDockScopeKey('space:')).toBeNull();
    expect(spaceKeyFromDockScopeKey('space:   ')).toBeNull();
    expect(spaceKeyFromDockScopeKey('space:ws:proj-1')).toBe('ws:proj-1');
    expect(spaceKeyFromDockScopeKey('space: node:vps::ws:p1::wt:/srv/a ')).toBe(
      'node:vps::ws:p1::wt:/srv/a'
    );
  });

  it('round-trips space keys through parseSpaceKey', () => {
    const localDefaultKey = resolveSpaceKey({});
    expect(parseSpaceKey(localDefaultKey)).toEqual({
      hostId: null,
      workspaceId: 'default',
      worktreePath: null,
    });

    const localWtKey = resolveSpaceKey({
      hostId: 'local',
      workspaceId: 'proj-2',
      worktreePath: 'C:\\Repo\\wt-2\\',
    });
    expect(parseSpaceKey(localWtKey)).toEqual({
      hostId: null,
      workspaceId: 'proj-2',
      worktreePath: 'c:/Repo/wt-2',
    });
    expect(resolveSpaceKey(parseSpaceKey(localWtKey))).toBe(localWtKey);

    const remoteKey = resolveSpaceKey({
      hostId: 'vps-prod',
      workspaceId: 'proj-3',
      worktreePath: '/opt/worktrees/hotfix/',
    });
    expect(parseSpaceKey(remoteKey)).toEqual({
      hostId: 'vps-prod',
      workspaceId: 'proj-3',
      worktreePath: '/opt/worktrees/hotfix',
    });
    expect(resolveSpaceKey(parseSpaceKey(remoteKey))).toBe(remoteKey);
    expect(parseSpaceKey(resolveSpaceDockScopeKey(remoteKey))).toEqual({
      hostId: 'vps-prod',
      workspaceId: 'proj-3',
      worktreePath: '/opt/worktrees/hotfix',
    });

    expect(parseSpaceKey('ws:proj-4::wt:/tmp/dir::extra')).toEqual({
      hostId: null,
      workspaceId: 'proj-4',
      worktreePath: '/tmp/dir::extra',
    });
    expect(parseSpaceKey('')).toEqual({ hostId: null, workspaceId: null, worktreePath: null });
    expect(parseSpaceKey('invalid')).toEqual({
      hostId: null,
      workspaceId: null,
      worktreePath: null,
    });
  });
});
