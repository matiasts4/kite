export interface UnregisteredWorkingDir {
  path: string;
  name: string;
}

/**
 * Extracts a clean display folder name from a local filesystem path
 * (handles Windows backslashes, POSIX slashes, extended `\\?\` prefixes, and trailing separators).
 */
export function folderBasenameFromPath(rawPath?: string | null): string | null {
  const trimmed = typeof rawPath === 'string' ? rawPath.trim() : '';
  if (!trimmed) return null;
  const withoutPrefix = trimmed.startsWith('\\\\?\\') ? trimmed.slice(4) : trimmed;
  const normalized = withoutPrefix.replace(/\\/g, '/').replace(/\/+$/, '');
  if (!normalized) return trimmed;
  const lastSlash = normalized.lastIndexOf('/');
  const segment = lastSlash >= 0 ? normalized.slice(lastSlash + 1) : normalized;
  return segment || normalized;
}

/**
 * Returns the unregistered working directory metadata for a thread that has no registered
 * `workspaceId` but executes in an explicit local folder (`workingDirectory` / `worktreePath`).
 */
export function unregisteredWorkingDirectoryOf(thread: {
  workspaceId?: string | null;
  workingDirectory?: string | null;
  worktreePath?: string | null;
}): UnregisteredWorkingDir | null {
  if (typeof thread.workspaceId === 'string' && thread.workspaceId.trim().length > 0) {
    return null;
  }
  const rawPath =
    (typeof thread.workingDirectory === 'string' && thread.workingDirectory.trim()) ||
    (typeof thread.worktreePath === 'string' && thread.worktreePath.trim()) ||
    '';
  if (!rawPath) return null;
  const name = folderBasenameFromPath(rawPath) ?? rawPath;
  return { path: rawPath, name };
}
