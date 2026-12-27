import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import dbExplorerManifestJson from '../../../../template-packs/mods/database-explorer/mod.json';
import { validateModManifest, type KiteModManifest } from '../../../lib/mods/modSchema';
import { MOD_INSERT_PROMPT_EVENT } from '../../../lib/mods/modIntentDispatcher';
import { DatabaseExplorerMod } from './DatabaseExplorerMod';

const mockDiscover = vi.fn();
const mockGetSchema = vi.fn();
const mockRunQuery = vi.fn();

vi.mock('../../../lib/ipc/dbExplorer', () => ({
  discoverWorkspaceDatabases: (...args: unknown[]) => mockDiscover(...args),
  getSqliteSchema: (...args: unknown[]) => mockGetSchema(...args),
  runSqliteQuery: (...args: unknown[]) => mockRunQuery(...args),
}));

vi.mock('../../../lib/mods/useModHostSlice', () => ({
  useModHostSlice: (key: string) => {
    if (key === 'git') {
      return {
        workspaceId: 'ws-1',
        workspaceName: 'Kite Repo',
        branch: 'main',
        ahead: 0,
        behind: 0,
        changedCount: 0,
        modifiedFiles: [],
        worktrees: [{ path: '/repo/kite', branch: 'main', isMain: true }],
      };
    }
    if (key === 'session') {
      return {
        workspaceId: 'ws-1',
        workspaceName: 'Kite Repo',
        activeThreadId: 't-1',
        activeThreadTitle: 'DB Audit',
        effectiveMode: 'code',
        elapsedMinutes: 5,
        elapsedLabel: '5m',
        startedAtMs: 0,
      };
    }
    return {};
  },
}));

const BASE_MANIFEST = dbExplorerManifestJson as unknown as KiteModManifest;

const BASE_DATA = {
  workspaceName: 'Kite Repo',
  workspaceChangedCount: 0,
  agentsTotalCount: 0,
  agentsRunningCount: 0,
  agentsNeedsYouCount: 0,
  threadsTotalCount: 1,
  threadsActiveTitle: 'DB Audit',
  quotasSummaryPct: null,
  quotasStatusTone: 'neutral' as const,
  quotasActiveLabel: '',
  tasksPendingCount: 0,
  tasksInProgressCount: 0,
  tasksCompletedCount: 0,
  sessionElapsedLabel: '5m',
  skillsTotalCount: 0,
};

describe('DatabaseExplorerMod', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDiscover.mockResolvedValue({
      workspacePath: '/repo/kite',
      files: [
        {
          name: 'app.sqlite',
          relativePath: 'data/app.sqlite',
          engine: 'sqlite',
          sizeBytes: 40960,
          modifiedMs: 1700000000000,
        },
        {
          name: 'analytics.duckdb',
          relativePath: 'data/analytics.duckdb',
          engine: 'duckdb',
          sizeBytes: 102400,
          modifiedMs: 1700000000000,
        },
      ],
      connectionHints: [
        {
          id: 'env:DATABASE_URL',
          envKey: 'DATABASE_URL',
          sourceFile: '.env',
          engine: 'postgres',
          redactedTarget: 'postgres://***@db.internal:5432/kite_prod',
        },
      ],
    });
    mockGetSchema.mockResolvedValue({
      relativePath: 'data/app.sqlite',
      tables: [
        {
          name: 'users',
          kind: 'table',
          rowCount: 120,
          rowCountCapped: false,
          columns: [
            { name: 'id', colType: 'INTEGER', notNull: true, defaultValue: null, isPrimaryKey: true },
            { name: 'email', colType: 'TEXT', notNull: true, defaultValue: null, isPrimaryKey: false },
          ],
        },
      ],
    });
    mockRunQuery.mockResolvedValue({
      columns: ['id', 'email', 'bio'],
      rows: [
        [1, 'ada@kite.dev', null],
        [2, 'grace@kite.dev', 'compiler'],
      ],
      elapsedMs: 4,
      truncated: true,
      affectedRows: 0,
      readOnly: true,
    });
  });

  it('validates template-packs/mods/database-explorer/mod.json as a v3 manifest', () => {
    const result = validateModManifest(dbExplorerManifestJson);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.manifest.schemaVersion).toBe(3);
    expect(result.manifest.version).toBe('1.1.0');
    expect(result.manifest.overlay?.kind).toBe('dialog');
    expect(result.manifest.overlay?.widthPx).toBe(980);
    expect(result.manifest.overlay?.heightPx).toBe(640);
    expect(result.manifest.paletteCommands?.[0]?.id).toBe('database-explorer-open');
  });

  it('auto-discovers databases, redacted Postgres hints, and runs SELECT on table click', async () => {
    render(
      <DatabaseExplorerMod
        manifest={BASE_MANIFEST}
        region="right-dock"
        slot="right-dock"
        data={BASE_DATA}
        onAction={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(mockDiscover).toHaveBeenCalledWith('/repo/kite');
      expect(mockGetSchema).toHaveBeenCalledWith('/repo/kite', 'data/app.sqlite');
    });

    expect(screen.getByText('app.sqlite')).toBeTruthy();
    expect(screen.getByText('analytics.duckdb')).toBeTruthy();
    expect(screen.getByText('DATABASE_URL')).toBeTruthy();
    expect(screen.getByText(/postgres:\/\/\*\*\*@db\.internal:5432\/kite_prod/)).toBeTruthy();

    fireEvent.click(screen.getByText('users'));

    await waitFor(() => {
      expect(mockRunQuery).toHaveBeenCalledWith(
        '/repo/kite',
        'data/app.sqlite',
        'SELECT * FROM "users" LIMIT 50;',
        true,
        200
      );
    });

    expect(screen.getByTestId('dbe-results-grid')).toBeTruthy();
    expect(screen.getByText('NULL')).toBeTruthy();
    expect(screen.getByTestId('dbe-truncated-badge')).toBeTruthy();
    expect(screen.getByTestId('dbe-result-meta').textContent).toContain('4 ms');
  });

  it('requires explicit confirmation before unlocking Write Mode and copies cell on click', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });

    render(
      <DatabaseExplorerMod
        manifest={BASE_MANIFEST}
        region="right-dock"
        slot="right-dock"
        data={BASE_DATA}
        onAction={vi.fn()}
      />
    );

    await waitFor(() => expect(screen.getByText('users')).toBeTruthy());

    const toggle = screen.getByTestId('dbe-readonly-toggle');
    expect(toggle.getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(toggle);
    expect(screen.getByTestId('dbe-write-confirm')).toBeTruthy();
    // Still read-only until confirmed
    expect(toggle.getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(screen.getByTestId('dbe-confirm-write-btn'));
    expect(toggle.getAttribute('aria-pressed')).toBe('false');

    fireEvent.change(screen.getByTestId('dbe-sql-input'), {
      target: { value: 'UPDATE users SET bio = "ok" WHERE id = 1;' },
    });
    fireEvent.click(screen.getByTestId('dbe-run-btn'));

    await waitFor(() => {
      expect(mockRunQuery).toHaveBeenCalledWith(
        '/repo/kite',
        'data/app.sqlite',
        'UPDATE users SET bio = "ok" WHERE id = 1;',
        false,
        200
      );
    });

    fireEvent.click(screen.getByText('ada@kite.dev'));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith('ada@kite.dev');
      expect(screen.getByTestId('dbe-copied-badge')).toBeTruthy();
    });
  });

  it('dispatches kite:insert-prompt when clicking Explain schema', async () => {
    const promptSpy = vi.fn();
    window.addEventListener(MOD_INSERT_PROMPT_EVENT, promptSpy);

    render(
      <DatabaseExplorerMod
        manifest={BASE_MANIFEST}
        region="right-dock"
        slot="right-dock"
        data={BASE_DATA}
        onAction={vi.fn()}
      />
    );

    await waitFor(() => expect(screen.getByText('users')).toBeTruthy());
    fireEvent.click(screen.getByTestId('dbe-explain-schema-btn'));

    expect(promptSpy).toHaveBeenCalledTimes(1);
    const detail = (promptSpy.mock.calls[0][0] as CustomEvent<{ text: string }>).detail;
    expect(detail.text).toContain('data/app.sqlite');
    expect(detail.text).toContain('users');

    window.removeEventListener(MOD_INSERT_PROMPT_EVENT, promptSpy);
  });

  it('renders compact sidebar summary when mounted in sidebar.mod-dock', async () => {
    render(
      <DatabaseExplorerMod
        manifest={BASE_MANIFEST}
        region="sidebar"
        slot="sidebar.mod-dock"
        data={BASE_DATA}
        onAction={vi.fn()}
      />
    );

    await waitFor(() => expect(screen.getByTestId('database-explorer-sidebar')).toBeTruthy());
    expect(screen.getByText('app.sqlite')).toBeTruthy();
  });

  it('switches databases via the header selector popover and filters tables', async () => {
    render(
      <DatabaseExplorerMod
        manifest={BASE_MANIFEST}
        region="right-dock"
        slot="right-dock"
        data={BASE_DATA}
        onAction={vi.fn()}
      />
    );

    await waitFor(() => expect(screen.getByText('users')).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: 'Filter tables' }));
    const filterInput = screen.getByTestId('dbe-table-filter');
    fireEvent.change(filterInput, { target: { value: 'missing' } });
    expect(screen.queryByText('users')).toBeNull();
    expect(screen.getByText('No matching tables')).toBeTruthy();

    fireEvent.click(screen.getByTestId('dbe-db-selector'));
    const duckOption = screen.getByRole('option', { name: /data\/analytics\.duckdb/ });
    fireEvent.click(duckOption);

    await waitFor(() => {
      expect(screen.getByText(/Detected duckdb file/i)).toBeTruthy();
    });
  });

  it('formats the muted footer summary and highlights the clicked row', async () => {
    render(
      <DatabaseExplorerMod
        manifest={BASE_MANIFEST}
        region="right-dock"
        slot="right-dock"
        data={BASE_DATA}
        onAction={vi.fn()}
      />
    );

    await waitFor(() => expect(screen.getByText('users')).toBeTruthy());
    fireEvent.click(screen.getByText('users'));

    await waitFor(() => expect(screen.getByTestId('dbe-results-grid')).toBeTruthy());
    const footer = screen.getByTestId('dbe-result-meta');
    expect(footer.textContent).toContain('2 rows · 4 ms · read-only');

    const cell = screen.getByText('ada@kite.dev');
    fireEvent.click(cell);
    expect(cell.closest('tr')?.getAttribute('data-selected')).toBe('true');
  });
});
