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
  onOpenCandidate?: (candidate: string) => void;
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
    async (req: { candidate: string }) => {
      onOpenCandidate?.(req.candidate);
      const tab = makeTab(req.candidate);
      setOpenFiles((prev) => (prev.some((t) => t.entryId === tab.entryId) ? prev : [...prev, tab]));
      setActiveFileId(tab.entryId);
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

  return <div data-testid="open-count">{openFiles.map((f) => f.relativePath).join(',')}</div>;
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
});
