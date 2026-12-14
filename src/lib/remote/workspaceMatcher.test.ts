import { describe, expect, it } from 'vitest';
import {
  buildRemoteThreadKey,
  matchRemoteWorkspaceToLocal,
  normalizeGitRemote,
  normalizeWorkspaceBasename,
  parseRemoteThreadKey,
} from './workspaceMatcher';

describe('workspaceMatcher', () => {
  it('normalizes HTTPS, SSH, SCP, and credential-bearing git remotes identically', () => {
    expect(normalizeGitRemote('https://github.com/Acme/Kite.git')).toBe('github.com/acme/kite');
    expect(normalizeGitRemote('https://user:secret_token@github.com/Acme/Kite.git/')).toBe(
      'github.com/acme/kite'
    );
    expect(normalizeGitRemote('git@github.com:Acme/Kite.git')).toBe('github.com/acme/kite');
    expect(normalizeGitRemote('ssh://git@github.com:22/Acme/Kite.git')).toBe(
      'github.com/acme/kite'
    );
    expect(normalizeGitRemote('http://gitlab.internal/team/app/')).toBe('gitlab.internal/team/app');
    expect(normalizeGitRemote('   ')).toBeNull();
    expect(normalizeGitRemote(null)).toBeNull();
  });

  it('normalizes Windows and POSIX workspace basenames', () => {
    expect(normalizeWorkspaceBasename('C:\\Users\\PC\\Desktop\\Proyectos\\Kite\\')).toBe('kite');
    expect(normalizeWorkspaceBasename('/srv/repos/kite/')).toBe('kite');
    expect(normalizeWorkspaceBasename('My-Project')).toBe('my-project');
    expect(normalizeWorkspaceBasename('')).toBeNull();
    expect(normalizeWorkspaceBasename(undefined)).toBeNull();
  });

  it('matches remote workspace to local by normalized gitRemote even when folder names differ', () => {
    const result = matchRemoteWorkspaceToLocal(
      {
        id: 'r-ws-1',
        name: 'vps-checkout',
        path: '/srv/builds/vps-checkout',
        gitRemote: 'git@github.com:KiteOrg/kite.git',
      },
      [
        {
          id: 'local-1',
          displayName: 'Kite Desktop',
          path: 'C:\\Users\\PC\\Desktop\\Proyectos\\kite-desktop',
          gitRemote: 'https://token@github.com/kiteorg/kite.git',
        },
      ]
    );

    expect(result).toEqual({
      localWorkspaceId: 'local-1',
      matchKind: 'git-remote',
      virtualKey: 'local:local-1',
    });
  });

  it('falls back to basename matching across Windows and Linux paths when gitRemote is absent', () => {
    const result = matchRemoteWorkspaceToLocal(
      {
        id: 'r-ws-2',
        name: 'canto-ui',
        path: '/home/ubuntu/src/canto-ui',
      },
      [
        {
          id: 'local-2',
          displayName: 'Canto UI',
          path: 'C:\\Users\\PC\\Desktop\\Proyectos\\canto-ui',
        },
      ]
    );

    expect(result).toEqual({
      localWorkspaceId: 'local-2',
      matchKind: 'basename',
      virtualKey: 'local:local-2',
    });
  });

  it('returns unmatched with a deterministic virtualKey for VPS-only repos', () => {
    const result = matchRemoteWorkspaceToLocal(
      {
        id: 'r-ws-vps',
        name: 'infra-runner',
        path: '/srv/infra-runner',
        gitRemote: 'git@github.com:acme/infra-runner.git',
      },
      [
        {
          id: 'local-1',
          displayName: 'kite',
          path: 'C:\\Users\\PC\\Desktop\\Proyectos\\kite',
          gitRemote: 'https://github.com/acme/kite.git',
        },
      ]
    );

    expect(result).toEqual({
      localWorkspaceId: null,
      matchKind: 'unmatched',
      virtualKey: 'remote:github.com/acme/infra-runner',
    });
  });

  it('builds and parses composite remote thread keys safely', () => {
    const key = buildRemoteThreadKey('node-1', 'th-42');
    expect(key).toBe('node-1::th-42');
    expect(parseRemoteThreadKey(key)).toEqual({ nodeId: 'node-1', threadId: 'th-42' });
    expect(parseRemoteThreadKey('node-1::th::with::colons')).toEqual({
      nodeId: 'node-1',
      threadId: 'th::with::colons',
    });
    expect(parseRemoteThreadKey('invalid')).toBeNull();
    expect(parseRemoteThreadKey('::th-1')).toBeNull();
    expect(parseRemoteThreadKey('node-1::')).toBeNull();
  });
});
