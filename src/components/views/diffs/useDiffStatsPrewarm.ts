import { useEffect, useState } from 'react';
import { getDiffDataLineStat, type DiffLineStat } from '../../../lib/diffs/diffRendering';
import type { GitFileChange, WorkspaceGitService } from '../files/gitTypes';

const PREWARM_LIMIT = 6;
const PREWARM_CONCURRENCY = 2;

export interface UseDiffStatsPrewarmParams {
  workspaceId: string | null;
  files: ReadonlyArray<GitFileChange>;
  fileStatsMap: ReadonlyMap<string, DiffLineStat>;
  gitService: WorkspaceGitService;
  ignoreWhitespace: boolean;
  onStat: (filePath: string, stat: DiffLineStat) => void;
}

/**
 * Concurrency-bounded pre-warmer for the first few visible diff files so
 * `+N -M` stat badges populate rapidly without flooding IPC.
 */
export function useDiffStatsPrewarm({
  workspaceId,
  files,
  fileStatsMap,
  gitService,
  ignoreWhitespace,
  onStat,
}: UseDiffStatsPrewarmParams): void {
  const [attemptedKey, setAttemptedKey] = useState<string>('');

  useEffect(() => {
    if (!workspaceId || files.length === 0) return;
    const targets = files
      .slice(0, PREWARM_LIMIT)
      .filter((f) => !fileStatsMap.has(f.path));
    if (targets.length === 0) return;

    const batchKey = `${workspaceId}|${ignoreWhitespace ? 1 : 0}|${targets.map((t) => `${t.path}:${t.status}`).join(',')}`;
    if (batchKey === attemptedKey) return;
    setAttemptedKey(batchKey);

    let cancelled = false;
    let cursor = 0;

    const runWorker = async () => {
      while (!cancelled && cursor < targets.length) {
        const file = targets[cursor++];
        try {
          const data = await gitService.readWorkspaceFileDiff(
            workspaceId,
            file.path,
            file.status === 'untracked'
          );
          if (cancelled) return;
          const stat = getDiffDataLineStat(data, {
            ignoreWhitespace,
            filePath: file.path,
            oldPath: file.oldPath,
            status: file.status,
          });
          onStat(file.path, stat);
        } catch {
          // Individual card expand handles and surfaces read errors.
        }
      }
    };

    const workers = Math.min(PREWARM_CONCURRENCY, targets.length);
    for (let i = 0; i < workers; i += 1) {
      void runWorker();
    }

    return () => {
      cancelled = true;
    };
  }, [workspaceId, files, fileStatsMap, gitService, ignoreWhitespace, onStat, attemptedKey]);
}
