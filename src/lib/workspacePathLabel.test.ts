import { describe, expect, it } from 'vitest';
import {
  folderBasenameFromPath,
  unregisteredWorkingDirectoryOf,
} from './workspacePathLabel';

describe('workspacePathLabel', () => {
  it('extracts folder basename cleanly from Windows, POSIX, and extended paths', () => {
    expect(folderBasenameFromPath('C:\\Users\\PC\\Desktop\\Proyectos\\kite-mobile')).toBe('kite-mobile');
    expect(folderBasenameFromPath('C:\\Users\\PC\\Desktop\\Proyectos\\kite-mobile\\')).toBe('kite-mobile');
    expect(folderBasenameFromPath('\\\\?\\C:\\Users\\PC\\Desktop\\Proyectos\\kite-mobile')).toBe('kite-mobile');
    expect(folderBasenameFromPath('/srv/repos/kite-mobile/')).toBe('kite-mobile');
    expect(folderBasenameFromPath('   ')).toBeNull();
    expect(folderBasenameFromPath(null)).toBeNull();
  });

  it('returns unregistered directory metadata only when workspaceId is empty and workingDirectory exists', () => {
    expect(
      unregisteredWorkingDirectoryOf({
        workspaceId: null,
        workingDirectory: 'C:\\Users\\PC\\Desktop\\Proyectos\\kite-mobile',
      }),
    ).toEqual({
      path: 'C:\\Users\\PC\\Desktop\\Proyectos\\kite-mobile',
      name: 'kite-mobile',
    });

    expect(
      unregisteredWorkingDirectoryOf({
        workspaceId: 'ws-kite',
        workingDirectory: 'C:\\Users\\PC\\Desktop\\Proyectos\\kite\\src-tauri',
      }),
    ).toBeNull();

    expect(
      unregisteredWorkingDirectoryOf({
        workspaceId: null,
        workingDirectory: null,
        worktreePath: '/tmp/wt-branch',
      }),
    ).toEqual({
      path: '/tmp/wt-branch',
      name: 'wt-branch',
    });
  });
});
