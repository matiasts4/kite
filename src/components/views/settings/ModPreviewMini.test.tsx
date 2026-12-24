import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';
import { ModPreviewMini, resolvePreviewRegions } from './ModPreviewMini';
import { clearGalleryPreviewImageCacheForTests } from './useGalleryPreviewImage';
import type { ModCategory, ModExtensionSlot, ModRegion, ModRuntimeKind } from '../../../lib/mods/modTypes';

const previewIpcMocks = vi.hoisted(() => ({
  readGalleryPreviewImage: vi.fn(),
}));

vi.mock('../../../lib/ipc/galleryPreviews', async () => {
  const actual = await vi.importActual<typeof import('../../../lib/ipc/galleryPreviews')>(
    '../../../lib/ipc/galleryPreviews'
  );
  const actualRecord = actual as Record<string, unknown>;
  return {
    ...actual,
    resolvePrimaryModPreviewVariant:
      actualRecord.resolvePrimaryModPreviewVariant ??
      (({ defaultRegion }: { defaultRegion?: string }) => defaultRegion ?? 'right-dock'),
    resolveExpectedPreviewSha256:
      actualRecord.resolveExpectedPreviewSha256 ??
      (({ variant, primaryVariant, previewImageSha256 }: { variant?: string; primaryVariant?: string; previewImageSha256?: string | null }) =>
        variant === primaryVariant ? (previewImageSha256 ?? null) : null),
    readGalleryPreviewImage: previewIpcMocks.readGalleryPreviewImage,
  };
});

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
  { id: 'agent-radar', name: 'Agent Radar', category: 'navigation', allowedRegions: ['sidebar', 'status-bar', 'right-dock'], allowedSlots: ['sidebar.mod-dock', 'agent-row.badge', 'status-bar', 'right-dock'], expectedText: /coord|worker|Radar/i },
  { id: 'local-ports-watcher', name: 'Puertos Locales', category: 'navigation', allowedRegions: ['sidebar', 'right-dock'], allowedSlots: ['sidebar.mod-dock', 'sidebar.footer-slot', 'right-dock'], expectedText: /:5173|Vite|puertos/i },
  { id: 'focus-timer', name: 'Temporizador de Enfoque', category: 'workflow', allowedRegions: ['right-dock', 'sidebar', 'status-bar'], expectedText: /25:00|Foco|Sprint/i },
  { id: 'scratchpad', name: 'Pinboard del Workspace', category: 'workflow', allowedRegions: ['right-dock', 'sidebar'], expectedText: /App\.tsx|Pin|Nota/i },
  { id: 'odd-tracker', name: 'ODD Tracker', category: 'workflow', allowedRegions: ['right-dock', 'sidebar', 'status-bar'], expectedText: /ODD|7\/10|T1/i },
  { id: 'project-roadmap', name: 'Project Roadmap', category: 'workflow', allowedRegions: ['right-dock', 'sidebar', 'status-bar'], expectedText: /Roadmap|WIP|Context/i },
  { id: 'show', name: 'Show Canvas', category: 'workflow', allowedRegions: ['right-dock', 'sidebar', 'status-bar'], expectedText: /Show|KPI|pregunta/i },
  { id: 'quotas', name: 'Cuotas y Costo', category: 'telemetry', allowedRegions: ['right-dock', 'sidebar'], expectedText: /78%|Cuota/i },
  { id: 'skills', name: 'Skills y Acciones', category: 'workflow', allowedRegions: ['right-dock', 'sidebar'], expectedText: /Diff|Gate|Skill/i },
  { id: 'kite-verse', name: 'KiteVerse', category: 'extension', allowedRegions: ['right-dock', 'sidebar'], expectedText: /Sprites|PixelFX/i },
];

describe('ModPreviewMini', () => {
  beforeEach(() => {
    resetAppLocaleForTests('es');
    clearGalleryPreviewImageCacheForTests();
    previewIpcMocks.readGalleryPreviewImage.mockReset();
    previewIpcMocks.readGalleryPreviewImage.mockResolvedValue(null);
  });

  afterEach(() => {
    cleanup();
    resetAppLocaleForTests();
  });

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

  it('omits unsupported regions from the preview switcher (e.g. quotas has no Status Bar)', () => {
    expect(
      resolvePreviewRegions(['right-dock', 'sidebar'], ['right-dock', 'sidebar.mod-dock'])
    ).toEqual(['right-dock', 'sidebar']);

    render(
      <ModPreviewMini
        allowedRegions={['right-dock', 'sidebar']}
        allowedSlots={['right-dock', 'sidebar.mod-dock']}
        category="telemetry"
        defaultRegion="right-dock"
        modId="quotas"
        name="Cuotas y Costo"
        runtimeKind="declarative"
      />
    );

    const preview = screen.getByTestId('mod-preview-mini-quotas');
    expect(within(preview).queryByRole('tab', { name: 'Estado' })).toBeNull();
    expect(within(preview).getByRole('tab', { name: 'Dock' })).toBeInTheDocument();
    expect(within(preview).getByRole('tab', { name: 'Barra lateral' })).toBeInTheDocument();
  });

  it('renders realistic miniature previews for all curated mods including SVG diorama for kite-verse', () => {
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
        expect(frame.querySelector('[data-preview-diorama="kite-verse"]')).not.toBeNull();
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

  it('renders real screenshot thumbnails per region, switches captures across tabs, falls back cleanly when missing, and triggers click-to-expand', async () => {
    const user = userEvent.setup();
    const onQuickPreview = vi.fn();

    previewIpcMocks.readGalleryPreviewImage.mockImplementation(
      async ({ variant }: { variant?: string }) => {
        if (variant === 'right-dock') {
          return {
            dataUrl: 'data:image/webp;base64,UklGRkYAAABXRUJQ',
            mimeType: 'image/webp',
            bytes: 1024,
            source: 'local-dist',
            variant: 'right-dock',
          };
        }
        if (variant === 'sidebar') {
          return {
            dataUrl: 'data:image/webp;base64,UklGRkYAAABTSURF',
            mimeType: 'image/webp',
            bytes: 980,
            source: 'local-dist',
            variant: 'sidebar',
          };
        }
        return null;
      }
    );

    render(
      <ModPreviewMini
        allowedRegions={['right-dock', 'sidebar', 'status-bar']}
        category="workflow"
        defaultRegion="right-dock"
        modId="show"
        name="Show Canvas"
        onQuickPreview={onQuickPreview}
        previewImages={{
          'right-dock': 'previews/mods/show-right-dock.webp',
          sidebar: 'previews/mods/show-sidebar.webp',
        }}
        runtimeKind="declarative"
      />
    );

    const preview = screen.getByTestId('mod-preview-mini-show');
    const dockImg = await within(preview).findByTestId('mod-preview-img-show');
    expect(dockImg).toHaveAttribute('src', 'data:image/webp;base64,UklGRkYAAABXRUJQ');
    expect(dockImg).toHaveAttribute('alt', 'Vista previa real de Show Canvas');
    expect(dockImg).toHaveAttribute('data-preview-region', 'right-dock');
    expect(preview).toHaveTextContent('Ampliar');

    // Clicking the preview stage opens Quick Preview
    await user.click(dockImg);
    expect(onQuickPreview).toHaveBeenCalledTimes(1);

    // Switching to Barra lateral swaps to sidebar screenshot without firing expand
    await user.click(within(preview).getByRole('tab', { name: 'Barra lateral' }));
    await waitFor(() => {
      const sideImg = within(preview).getByTestId('mod-preview-img-show');
      expect(sideImg).toHaveAttribute('src', 'data:image/webp;base64,UklGRkYAAABTSURF');
      expect(sideImg).toHaveAttribute('data-preview-region', 'sidebar');
    });
    expect(onQuickPreview).toHaveBeenCalledTimes(1);

    // Switching to Estado where no capture exists falls back seamlessly to schematic preview
    await user.click(within(preview).getByRole('tab', { name: 'Estado' }));
    await waitFor(() => {
      expect(within(preview).queryByTestId('mod-preview-img-show')).toBeNull();
    });
    expect(preview).toHaveTextContent(/Show · 1 pendiente/i);
  });

  it('falls back to schematic preview when a real mod screenshot fails to decode', async () => {
    previewIpcMocks.readGalleryPreviewImage.mockResolvedValueOnce({
      dataUrl: 'data:image/webp;base64,BROKEN',
      mimeType: 'image/webp',
      bytes: 64,
      source: 'local-dist',
      variant: 'right-dock',
    });

    render(
      <ModPreviewMini
        allowedRegions={['right-dock']}
        category="telemetry"
        defaultRegion="right-dock"
        modId="quotas"
        name="Cuotas y Costo"
        runtimeKind="declarative"
      />
    );

    const img = await screen.findByTestId('mod-preview-img-quotas');
    fireEvent.error(img);

    await waitFor(() => {
      expect(screen.queryByTestId('mod-preview-img-quotas')).toBeNull();
    });
    expect(screen.getByTestId('mod-preview-mini-quotas')).toHaveTextContent(/78%|Cuota/i);
  });

  it('maps composer.toolbar to composer ("Compositor") separately from status-bar and renders schematic fallback', async () => {
    const user = userEvent.setup();
    expect(
      resolvePreviewRegions(
        ['sidebar', 'status-bar'],
        ['sidebar.mod-dock', 'status-bar', 'composer.toolbar']
      )
    ).toEqual(['sidebar', 'composer', 'status-bar']);
    expect(
      resolvePreviewRegions(
        ['right-dock', 'sidebar', 'status-bar'],
        ['right-dock', 'bottom-drawer', 'sidebar.mod-dock', 'composer.toolbar']
      )
    ).toEqual(['right-dock', 'sidebar', 'composer']);

    expect(
      resolvePreviewRegions(['right-dock'], ['right-dock', 'composer.toolbar'])
    ).toEqual(['right-dock', 'composer']);

    render(
      <ModPreviewMini
        allowedRegions={['right-dock', 'sidebar']}
        allowedSlots={['right-dock', 'sidebar.mod-dock', 'composer.toolbar']}
        category="workflow"
        defaultRegion="right-dock"
        modId="prompt-deck"
        name="Prompt Deck"
        runtimeKind="declarative"
      />
    );

    const preview = screen.getByTestId('mod-preview-mini-prompt-deck');
    const composerTab = within(preview).getByRole('tab', { name: 'Compositor' });
    expect(composerTab).toBeInTheDocument();

    await user.click(composerTab);
    expect(preview).toHaveAttribute('data-preview-region', 'composer');
    expect(preview.querySelector('[data-preview-frame="composer"]')).not.toBeNull();
    expect(preview).toHaveTextContent(/4 macros/i);
  });

  it('renders curated miniature previews for all 4 v3 interactive mods', () => {
    const v3Cases: Array<{ id: string; name: string; expected: RegExp }> = [
      { id: 'scripts-runner', name: 'Ejecutor de Scripts', expected: /verify:gate|Gate \+ Scripts/i },
      { id: 'git-timeline', name: 'Línea de Tiempo Git', expected: /Worktrees|feat\/v4/i },
      { id: 'prompt-deck', name: 'Prompt Deck', expected: /4 macros|Auditar diff/i },
      { id: 'agent-radar', name: 'Agent Radar', expected: /3 activos|coord/i },
    ];

    for (const item of v3Cases) {
      const { unmount } = render(
        <ModPreviewMini
          allowedRegions={['right-dock', 'sidebar']}
          category="workflow"
          defaultRegion="right-dock"
          modId={item.id}
          name={item.name}
          runtimeKind="declarative"
        />
      );
      expect(screen.getByTestId(`mod-preview-mini-${item.id}`)).toHaveTextContent(item.expected);
      unmount();
    }
  });

  it('switches region tabs and curated preview text live between en and es', () => {
    resetAppLocaleForTests();
    render(
      <ModPreviewMini
        allowedRegions={['right-dock', 'sidebar', 'status-bar']}
        allowedSlots={['right-dock', 'sidebar.top-bar', 'composer.toolbar', 'status-bar']}
        category="workflow"
        defaultRegion="right-dock"
        modId="approvals-triage"
        name="Approvals Queue"
        onQuickPreview={vi.fn()}
        runtimeKind="declarative"
      />
    );

    const preview = screen.getByTestId('mod-preview-mini-approvals-triage');
    expect(within(preview).getByRole('tab', { name: 'Sidebar' })).toBeInTheDocument();
    expect(within(preview).getByRole('tab', { name: 'Status' })).toBeInTheDocument();
    expect(preview).toHaveTextContent('Expand');
    expect(preview).toHaveTextContent('2 pending');

    act(() => {
      setAppLocale('es');
    });

    expect(within(preview).getByRole('tab', { name: 'Barra lateral' })).toBeInTheDocument();
    expect(within(preview).getByRole('tab', { name: 'Estado' })).toBeInTheDocument();
    expect(preview).toHaveTextContent('Ampliar');
    expect(preview).toHaveTextContent('2 pendientes');
    expect(
      resolvePreviewRegions(
        ['right-dock', 'status-bar'],
        ['titlebar.pill', 'right-dock', 'status-bar'],
        'status-bar',
        ['titlebar.pill']
      )
    ).toEqual(['titlebar', 'right-dock', 'status-bar']);

    render(
      <ModPreviewMini
        allowedRegions={['right-dock', 'status-bar']}
        allowedSlots={['titlebar.pill', 'right-dock', 'status-bar']}
        category="extension"
        defaultRegion="status-bar"
        defaultSlots={['titlebar.pill']}
        modId="mcp-hub"
        name="MCP Hub"
        runtimeKind="declarative"
      />
    );
    const mcpPreview = screen.getByTestId('mod-preview-mini-mcp-hub');
    expect(mcpPreview).toHaveAttribute('data-preview-region', 'titlebar');
    expect(mcpPreview.querySelector('[data-preview-titlebar="mcp-hub"]')).not.toBeNull();

    for (const [id, name, expected] of [
      ['kitespace-spaces', 'Espacios', /2w\/1a|Warm Pool|Espacios/i],
      ['kitespace-slots', 'Slots KiteSpace', /3w\/2l|Warm Pool/i],
      ['peer-radar-mini', 'Radar de Pares Mini', /2tx|advisory/i],
      ['kitespace-bridge', 'Puente Space × Context', /KS × CTX|-34%/i],
    ] as const) {
      const { unmount } = render(
        <ModPreviewMini
          allowedRegions={['status-bar', 'right-dock', 'sidebar']}
          allowedSlots={['titlebar.pill', 'status-bar', 'right-dock', 'sidebar.mod-dock']}
          category="telemetry"
          defaultRegion="status-bar"
          defaultSlots={['titlebar.pill']}
          modId={id}
          name={name}
          runtimeKind="declarative"
        />
      );
      const ksPreview = screen.getByTestId(`mod-preview-mini-${id}`);
      expect(ksPreview).toHaveAttribute('data-preview-region', 'titlebar');
      expect(ksPreview).toHaveTextContent(expected);
      unmount();
    }
  });
});
