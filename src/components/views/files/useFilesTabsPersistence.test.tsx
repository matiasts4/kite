import { describe, it, expect, beforeEach } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import React, { useState } from 'react';
import { useFilesTabsPersistence } from './useFilesTabsPersistence';
import type { OpenFileTab } from './CodeEditorPane';
import {
  deleteDockScopeState,
  resetDockScopeStoreForTest,
  type DockScopeKey,
} from '../../dock/dockScopeStore';

function makeTab(relativePath: string): OpenFileTab {
  return {
    entryId: `entry:${relativePath}`,
    relativePath,
    name: relativePath.split('/').pop() || relativePath,
    revision: 'rev-1',
    initialText: 'hello',
    draftText: 'hello',
    byteSize: 5,
  };
}

interface HarnessProps {
  workspaceId: string;
  scopeKey?: DockScopeKey;
  initialTabs?: OpenFileTab[];
  onOpenCandidate?: (
    candidate: string,
    options?: { recordHistory?: boolean; activate?: boolean }
  ) => void;
}

const PersistenceHarness: React.FC<HarnessProps> = ({
  workspaceId,
  scopeKey,
  initialTabs = [],
  onOpenCandidate,
}) => {
  const [openFiles, setOpenFiles] = useState<OpenFileTab[]>(initialTabs);
  const [activeFileId, setActiveFileId] = useState<string | null>(
    initialTabs[0]?.entryId ?? null
  );
  const [isEditMode, setIsEditMode] = useState(false);

  const openCandidate = React.useCallback(
    async (
      req: { candidate: string },
      options?: { recordHistory?: boolean; activate?: boolean }
    ) => {
      onOpenCandidate?.(req.candidate, options);
      const tab = makeTab(req.candidate);
      setOpenFiles((prev) => (prev.some((t) => t.entryId === tab.entryId) ? prev : [...prev, tab]));
      if (options?.activate !== false) {
        setActiveFileId(tab.entryId);
      }
    },
    [onOpenCandidate]
  );

  useFilesTabsPersistence({
    currentWsId: workspaceId,
    scopeKey,
    resourceId: 'res-1',
    openFiles,
    activeFileId,
    isEditMode,
    setIsEditMode,
    setOpenFiles,
    setActiveFileId,
    openCandidate,
  });

  return (
    <div>
      <div data-testid="open-count">{openFiles.map((f) => f.relativePath).join(',')}</div>
      <div data-testid="active-id">{activeFileId ?? ''}</div>
    </div>
  );
};

describe('useFilesTabsPersistence per-thread isolation', () => {
  beforeEach(() => {
    localStorage.clear();
    resetDockScopeStoreForTest();
  });

  it('stores open files separately for Thread A, Thread B, and Code mode in the same workspace', async () => {
    const openedA: string[] = [];
    const openedB: string[] = [];
    const openedCode: string[] = [];

    const viewA = render(
      <PersistenceHarness
        workspaceId="ws-shared"
        scopeKey="thread:t-a"
        initialTabs={[makeTab('src/alpha.ts')]}
      />
    );
    viewA.unmount();

    const viewB = render(
      <PersistenceHarness
        workspaceId="ws-shared"
        scopeKey="thread:t-b"
        initialTabs={[makeTab('src/beta.ts')]}
      />
    );
    viewB.unmount();

    const viewCode = render(
      <PersistenceHarness
        workspaceId="ws-shared"
        scopeKey="code"
        initialTabs={[makeTab('src/code-only.ts')]}
      />
    );
    viewCode.unmount();

    render(
      <PersistenceHarness
        workspaceId="ws-shared"
        scopeKey="thread:t-a"
        onOpenCandidate={(c) => openedA.push(c)}
      />
    );
    render(
      <PersistenceHarness
        workspaceId="ws-shared"
        scopeKey="thread:t-b"
        onOpenCandidate={(c) => openedB.push(c)}
      />
    );
    render(
      <PersistenceHarness
        workspaceId="ws-shared"
        scopeKey="code"
        onOpenCandidate={(c) => openedCode.push(c)}
      />
    );

    await waitFor(() => {
      expect(openedA).toEqual(['src/alpha.ts']);
      expect(openedB).toEqual(['src/beta.ts']);
      expect(openedCode).toEqual(['src/code-only.ts']);
    });

    // Deleting Thread A cleans up Thread A's persisted files without affecting Thread B or Code.
    deleteDockScopeState('thread:t-a');
    expect(localStorage.getItem('kite.files.viewState.thread:t-a.ws-shared')).toBeNull();
    expect(localStorage.getItem('kite.files.viewState.thread:t-b.ws-shared')).not.toBeNull();
    expect(localStorage.getItem('kite.files.viewState.ws-shared')).not.toBeNull();
  });

  it('restores the active file first and restores background tabs without hijacking focus or polluting nav history', async () => {
    localStorage.setItem(
      'kite.files.viewState.thread:t-order.ws-shared',
      JSON.stringify({
        activeRelativePath: 'docs/board.md',
        openRelativePaths: [
          'assets/img1.png',
          'assets/img2.png',
          'docs/board.md',
          'assets/img3.png',
        ],
        isEditMode: false,
      })
    );

    const calls: Array<{
      candidate: string;
      options?: { recordHistory?: boolean; activate?: boolean };
    }> = [];

    const view = render(
      <PersistenceHarness
        workspaceId="ws-shared"
        scopeKey="thread:t-order"
        onOpenCandidate={(candidate, options) => calls.push({ candidate, options })}
      />
    );

    await waitFor(() => {
      expect(calls).toHaveLength(4);
    });

    // Active file must be restored first so the user sees it immediately.
    expect(calls[0].candidate).toBe('docs/board.md');
    expect(calls[0].options?.activate).not.toBe(false);

    // Remaining background tabs must not pollute navigation history or steal focus.
    const backgroundCalls = calls.slice(1);
    expect(backgroundCalls.map((c) => c.candidate).sort()).toEqual([
      'assets/img1.png',
      'assets/img2.png',
      'assets/img3.png',
    ]);
    for (const bg of backgroundCalls) {
      expect(bg.options?.recordHistory).toBe(false);
      expect(bg.options?.activate).toBe(false);
    }
    expect(view.getByTestId('active-id')).toHaveTextContent('entry:docs/board.md');
  });
});
