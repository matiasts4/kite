import { describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ModPreviewMini, resolvePreviewRegions } from './ModPreviewMini';
import type { ModCategory, ModExtensionSlot, ModRegion, ModRuntimeKind } from '../../../lib/mods/modTypes';

interface CuratedCase {
  id: string;
  name: string;
  category: ModCategory;
  allowedRegions: ModRegion[];
  allowedSlots?: ModExtensionSlot[];
  expectedText: RegExp;
}

const CURATED_MOD_CASES: CuratedCase[] = [
  { id: 'approvals-triage', name: 'Cola de Aprobaciones', category: 'workflow', allowedRegions: ['sidebar', 'status-bar', 'right-dock'], allowedSlots: ['sidebar.top-bar', 'status-bar', 'right-dock'], expectedText: /Aprobar|aprobaciones/i },
  { id: 'git-worktree-pulse', name: 'Pulso Git y Worktrees', category: 'telemetry', allowedRegions: ['sidebar', 'status-bar', 'right-dock'], allowedSlots: ['sidebar.mod-dock', 'workspace-row.badge', 'status-bar', 'right-dock'], expectedText: /feat\/|worktree|\+/i },
  { id: 'swarm-mini-tree', name: 'Árbol de Subagentes', category: 'navigation', allowedRegions: ['sidebar', 'status-bar', 'right-dock'], allowedSlots: ['sidebar.mod-dock', 'agent-row.badge', 'status-bar', 'right-dock'], expectedText: /coord|worker|Swarm/i },
  { id: 'quality-gate-pulse', name: 'Pulso de Quality Gate', category: 'workflow', allowedRegions: ['sidebar', 'status-bar'], allowedSlots: ['sidebar.mod-dock', 'workspace-row.badge', 'status-bar', 'composer.toolbar'], expectedText: /Gate|PASS|IPC/i },
  { id: 'context-cost-meter', name: 'Medidor de Contexto', category: 'telemetry', allowedRegions: ['sidebar', 'status-bar'], allowedSlots: ['thread-row.badge', 'sidebar.footer-slot', 'status-bar'], expectedText: /64%|Ctx|compact/i },
  { id: 'local-ports-watcher', name: 'Puertos Locales', category: 'navigation', allowedRegions: ['sidebar', 'right-dock'], allowedSlots: ['sidebar.mod-dock', 'sidebar.footer-slot', 'right-dock'], expectedText: /:5173|Vite|puertos/i },
  { id: 'focus-timer', name: 'Temporizador de Enfoque', category: 'workflow', allowedRegions: ['right-dock', 'sidebar', 'status-bar'], expectedText: /25:00|Foco|Sprint/i },
  { id: 'scratchpad', name: 'Pinboard del Workspace', category: 'workflow', allowedRegions: ['right-dock', 'sidebar'], expectedText: /App\.tsx|Pin|Nota/i },
  { id: 'odd-tracker', name: 'ODD Tracker', category: 'workflow', allowedRegions: ['right-dock', 'sidebar', 'status-bar'], expectedText: /ODD|7\/10|T1/i },
  { id: 'show', name: 'Show Canvas', category: 'workflow', allowedRegions: ['right-dock', 'sidebar', 'status-bar'], expectedText: /Show|KPI|pregunta/i },
  { id: 'quotas', name: 'Cuotas y Costo', category: 'telemetry', allowedRegions: ['right-dock', 'status-bar'], expectedText: /78%|Cuota/i },
  { id: 'skills', name: 'Skills y Acciones', category: 'workflow', allowedRegions: ['right-dock', 'sidebar'], expectedText: /Diff|Gate|Skill/i },
  { id: 'kite-verse', name: 'KiteVerse', category: 'extension', allowedRegions: ['right-dock', 'sidebar'], expectedText: /pods|Observatorio/i },
];

describe('ModPreviewMini', () => {
  it('shows only supported region preview tabs and switches live across Dock, Barra lateral, and Estado', async () => {
    const user = userEvent.setup();
    render(
      <ModPreviewMini
        allowedRegions={['right-dock', 'sidebar', 'status-bar']}
        allowedSlots={['right-dock', 'sidebar.top-bar', 'status-bar']}
        category="workflow"
        defaultRegion="right-dock"
        modId="approvals-triage"
        name="Cola de Aprobaciones"
        runtimeKind="declarative"
      />
    );

    const preview = screen.getByTestId('mod-preview-mini-approvals-triage');
    expect(preview).toHaveAttribute('data-preview-region', 'right-dock');

    const tablist = within(preview).getByRole('tablist', { name: /Vista previa por región/i });
    const dockTab = within(tablist).getByRole('tab', { name: 'Dock' });
    const sidebarTab = within(tablist).getByRole('tab', { name: 'Barra lateral' });
    const statusTab = within(tablist).getByRole('tab', { name: 'Estado' });

    expect(dockTab).toHaveAttribute('aria-selected', 'true');
    expect(sidebarTab).toHaveAttribute('aria-selected', 'false');
    expect(statusTab).toHaveAttribute('aria-selected', 'false');

    await user.click(sidebarTab);
    expect(preview).toHaveAttribute('data-preview-region', 'sidebar');
    expect(sidebarTab).toHaveAttribute('aria-selected', 'true');
    expect(preview.querySelector('[data-preview-frame="sidebar"]')).not.toBeNull();

    await user.click(statusTab);
    expect(preview).toHaveAttribute('data-preview-region', 'status-bar');
    expect(statusTab).toHaveAttribute('aria-selected', 'true');
    expect(preview.querySelector('[data-preview-frame="status-bar"]')).not.toBeNull();
  });

  it('omits unsupported regions from the preview switcher (e.g. context-cost-meter has no Dock)', () => {
    expect(
      resolvePreviewRegions(['sidebar', 'status-bar'], ['thread-row.badge', 'sidebar.footer-slot', 'status-bar'])
    ).toEqual(['sidebar', 'status-bar']);

    render(
      <ModPreviewMini
        allowedRegions={['sidebar', 'status-bar']}
        allowedSlots={['thread-row.badge', 'sidebar.footer-slot', 'status-bar']}
        category="telemetry"
        defaultRegion="sidebar"
        modId="context-cost-meter"
        name="Medidor de Contexto"
        runtimeKind="declarative"
      />
    );

    const preview = screen.getByTestId('mod-preview-mini-context-cost-meter');
    expect(within(preview).queryByRole('tab', { name: 'Dock' })).toBeNull();
    expect(within(preview).getByRole('tab', { name: 'Barra lateral' })).toBeInTheDocument();
    expect(within(preview).getByRole('tab', { name: 'Estado' })).toBeInTheDocument();
  });

  it('renders realistic miniature previews for all 13 curated mods including SVG diorama for kite-verse', () => {
    for (const item of CURATED_MOD_CASES) {
      const { unmount } = render(
        <ModPreviewMini
          allowedRegions={item.allowedRegions}
          allowedSlots={item.allowedSlots}
          category={item.category}
          defaultRegion={item.allowedRegions[0]}
          modId={item.id}
          name={item.name}
          runtimeKind="declarative"
        />
      );
      const frame = screen.getByTestId(`mod-preview-mini-${item.id}`);
      expect(frame).toHaveTextContent(item.expectedText);
      if (item.id === 'kite-verse') {
        expect(frame.querySelector('svg[data-preview-diorama="kite-verse"]')).not.toBeNull();
      }
      unmount();
    }
  });

  it('renders tailored fallback previews for sandboxed sidecar/MCP and custom declarative mods', () => {
    const cases: Array<{ id: string; runtimeKind: ModRuntimeKind; expected: RegExp }> = [
      { id: 'custom-sidecar', runtimeKind: 'sandboxed-sidecar', expected: /Sidecar aislado/i },
      { id: 'custom-mcp', runtimeKind: 'sandboxed-mcp', expected: /App MCP aislada/i },
      { id: 'custom-decl', runtimeKind: 'declarative', expected: /Métrica activa/i },
    ];

    for (const entry of cases) {
      const { unmount } = render(
        <ModPreviewMini
          allowedRegions={['right-dock']}
          category="extension"
          defaultRegion="right-dock"
          modId={entry.id}
          name={entry.id}
          runtimeKind={entry.runtimeKind}
          widgets={
            entry.runtimeKind === 'declarative'
              ? [{ id: 'w1', kind: 'metric-row', label: 'Métrica activa', dataKey: 'workspace.changedCount' }]
              : []
          }
        />
      );
      expect(screen.getByTestId(`mod-preview-mini-${entry.id}`)).toHaveTextContent(entry.expected);
      unmount();
    }
  });
});
