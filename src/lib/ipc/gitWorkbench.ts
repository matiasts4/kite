import { invokeFlatCommand, isTauriEnvironment } from './core';

export type GitWorkbenchAction = 'checkout' | 'stash' | 'stash-pop' | 'merge' | 'rebase';

export interface GitCommitFileStatDto {
  path: string;
  additions: number;
  deletions: number;
  isBinary: boolean;
}

export interface GitCommitDetailDto {
  hash: string;
  shortHash: string;
  authorName: string;
  authorEmail: string;
  authoredIso: string;
  relativeTime: string;
  subject: string;
  body: string;
  parents: string[];
  files: GitCommitFileStatDto[];
  patch: string;
  patchTruncated: boolean;
}

export interface GitWorktreeDiffDto {
  branch: string | null;
  files: GitCommitFileStatDto[];
  patch: string;
  patchTruncated: boolean;
}

export interface GitWorkbenchActionResultDto {
  ok: boolean;
  action: string;
  targetRef: string | null;
  stdout: string;
  stderr: string;
  exitCode: number;
  summary: string;
}

export interface GitPrCheckDto {
  name: string;
  status: string;
  conclusion: string | null;
  detailsUrl: string | null;
}

export interface GitPrFileDto {
  path: string;
  additions: number;
  deletions: number;
}

export interface GitPrSummaryDto {
  available: boolean;
  unavailableReason: string | null;
  number: number | null;
  title: string | null;
  url: string | null;
  state: string | null;
  headRefName: string | null;
  baseRefName: string | null;
  authorLogin: string | null;
  body: string | null;
  commentCount: number;
  reviewThreadCount: number;
  unresolvedThreadCount: number;
  checks: GitPrCheckDto[];
  files: GitPrFileDto[];
}

export async function getGitCommitDetail(
  workspacePath: string,
  commitHash: string
): Promise<GitCommitDetailDto> {
  return invokeFlatCommand<GitCommitDetailDto>('git_workbench_commit_detail', {
    workspacePath,
    commitHash,
  });
}

export async function getGitWorktreeDiff(
  workspacePath: string,
): Promise<GitWorktreeDiffDto | null> {
  if (!isTauriEnvironment()) return null;
  const trimmed = workspacePath.trim();
  if (!trimmed) return null;
  return invokeFlatCommand<GitWorktreeDiffDto>('git_workbench_worktree_diff', {
    workspacePath: trimmed,
  });
}

export async function runGitWorkbenchAction(
  workspacePath: string,
  action: GitWorkbenchAction,
  targetRef?: string | null,
  message?: string | null
): Promise<GitWorkbenchActionResultDto> {
  return invokeFlatCommand<GitWorkbenchActionResultDto>('git_workbench_run_action', {
    workspacePath,
    action,
    targetRef: targetRef ?? null,
    message: message ?? null,
  });
}

export async function getGitPrSummary(workspacePath: string): Promise<GitPrSummaryDto> {
  if (!isTauriEnvironment()) {
    return {
      available: false,
      unavailableReason: 'Pull request inspection requires the desktop runtime.',
      number: null,
      title: null,
      url: null,
      state: null,
      headRefName: null,
      baseRefName: null,
      authorLogin: null,
      body: null,
      commentCount: 0,
      reviewThreadCount: 0,
      unresolvedThreadCount: 0,
      checks: [],
      files: [],
    };
  }
  return invokeFlatCommand<GitPrSummaryDto>('git_workbench_pr_summary', {
    workspacePath,
  });
}
