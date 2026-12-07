import { invokeFlatCommand, isTauriEnvironment } from './index';

export type WorkspaceScriptRunner = 'npm' | 'cargo' | 'make';

export type WorkspaceScriptCategory = 'dev' | 'test' | 'build' | 'lint' | 'other';

export interface WorkspaceScriptEntry {
  id: string;
  name: string;
  command: string;
  runner: WorkspaceScriptRunner;
  sourceFile: string;
  category: WorkspaceScriptCategory;
}

export interface WorkspaceScriptsDto {
  workspacePath: string;
  scripts: WorkspaceScriptEntry[];
}

export interface GitBranchSummary {
  name: string;
  isCurrent: boolean;
  commitShortHash?: string | null;
  upstream?: string | null;
}

export interface GitWorktreeSummary {
  path: string;
  branch?: string | null;
  headShortHash?: string | null;
  isBare: boolean;
  isDetached: boolean;
}

export interface GitCommitNode {
  hash: string;
  shortHash: string;
  subject: string;
  author: string;
  relativeTime: string;
  refs: string[];
  parents: string[];
}

export interface GitTimelineSnapshotDto {
  workspacePath: string;
  isGitRepo: boolean;
  branch: string | null;
  ahead: number;
  behind: number;
  dirtyCount: number;
  branches: GitBranchSummary[];
  worktrees: GitWorktreeSummary[];
  commits: GitCommitNode[];
}

export async function listWorkspaceScripts(workspacePath: string): Promise<WorkspaceScriptsDto> {
  if (!isTauriEnvironment()) {
    return {
      workspacePath,
      scripts: [],
    };
  }
  return invokeFlatCommand<WorkspaceScriptsDto>('list_workspace_scripts', {
    workspacePath,
  });
}

export async function listGitTimelineSnapshot(
  workspacePath: string,
  limit?: number
): Promise<GitTimelineSnapshotDto> {
  if (!isTauriEnvironment()) {
    return {
      workspacePath,
      isGitRepo: false,
      branch: null,
      ahead: 0,
      behind: 0,
      dirtyCount: 0,
      branches: [],
      worktrees: [],
      commits: [],
    };
  }
  return invokeFlatCommand<GitTimelineSnapshotDto>('list_git_timeline_snapshot', {
    workspacePath,
    limit: limit ?? null,
  });
}
