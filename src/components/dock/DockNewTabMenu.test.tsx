import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import {
  DockNewTabMenu,
  filterPanelMcpAppEntrypoints,
  groupMcpAppEntrypointsByPlugin,
} from './DockNewTabMenu';
import { useWindowDragHandlers } from '../chrome/useWindowDragHandlers';
import { windowControls } from '../../lib/ipc';
import type { McpAppEntrypointDto } from '../../lib/ipc/pluginRuntime';

function makeEntry(overrides: Partial<McpAppEntrypointDto>): McpAppEntrypointDto {
  return {
    id: 'plugin:srv:tool',
    pluginId: 'google-stitch',
    pluginName: 'Google Stitch',
    serverName: 'google-stitch_stitch',
    toolName: 'get_project',
    title: 'Get project',
    description: null,
    resourceUri: 'ui://stitch/project.html',
    surface: 'inline',
    requiresInput: false,
    ...overrides,
  };
}

describe('DockNewTabMenu — MCP Apps filtering and plugin grouping', () => {
  it('excludes inline-only and required-input tools (such as Stitch actions) from panel MCP Apps', () => {
    const stitchInlineTools: McpAppEntrypointDto[] = [
      makeEntry({ id: 'stitch:1', toolName: 'get_project', title: 'Get project', surface: 'inline', requiresInput: true }),
      makeEntry({ id: 'stitch:2', toolName: 'list_screens', title: 'List screens', surface: 'inline', requiresInput: true }),
      makeEntry({ id: 'stitch:3', toolName: 'edit_screens', title: 'Edit screens', surface: 'aux_pane', requiresInput: true }),
      makeEntry({ id: 'stitch:4', toolName: 'title_badge', title: 'Title badge', surface: 'title', requiresInput: false }),
    ];

    expect(filterPanelMcpAppEntrypoints(stitchInlineTools)).toEqual([]);

    render(
      <DockNewTabMenu
        isOpen
        onClose={vi.fn()}
        highlightedMenuId={null}
        setHighlightedMenuId={vi.fn()}
        onOpenStandardTab={vi.fn()}
        mcpAppEntrypoints={stitchInlineTools}
      />,
    );

    expect(screen.queryByText('MCP APPS')).not.toBeInTheDocument();
    expect(screen.queryByText('Get project')).not.toBeInTheDocument();
    expect(screen.queryByText('List screens')).not.toBeInTheDocument();
    expect(screen.queryByText('Edit screens')).not.toBeInTheDocument();
  });

  it('groups standalone panel-eligible MCP Apps by plugin and dispatches selection', () => {
    const onOpenMcpAppTab = vi.fn();
    const entrypoints: McpAppEntrypointDto[] = [
      makeEntry({
        id: 'alpha:dash',
        pluginId: 'alpha-studio',
        pluginName: 'Alpha Studio',
        serverName: 'alpha_srv',
        toolName: 'open_dashboard',
        title: 'Design Dashboard',
        surface: 'aux_pane',
        requiresInput: false,
      }),
      makeEntry({
        id: 'alpha:tokens',
        pluginId: 'alpha-studio',
        pluginName: 'Alpha Studio',
        serverName: 'alpha_srv',
        toolName: 'open_tokens',
        title: 'Token Inspector',
        surface: 'global',
        requiresInput: false,
      }),
      makeEntry({
        id: 'stitch:inline',
        pluginId: 'google-stitch',
        pluginName: 'Google Stitch',
        toolName: 'generate_screen_from_text',
        title: 'Generate screen from text',
        surface: 'inline',
        requiresInput: true,
      }),
    ];

    const grouped = groupMcpAppEntrypointsByPlugin(filterPanelMcpAppEntrypoints(entrypoints));
    expect(grouped).toHaveLength(1);
    expect(grouped[0].pluginId).toBe('alpha-studio');
    expect(grouped[0].entries).toHaveLength(2);

    render(
      <DockNewTabMenu
        isOpen
        onClose={vi.fn()}
        highlightedMenuId={null}
        setHighlightedMenuId={vi.fn()}
        onOpenStandardTab={vi.fn()}
        mcpAppEntrypoints={entrypoints}
        onOpenMcpAppTab={onOpenMcpAppTab}
      />,
    );

    expect(screen.getByTestId('dock-mcp-app-group-alpha-studio')).toHaveTextContent('Alpha Studio');
    expect(screen.getByText('Design Dashboard')).toBeInTheDocument();
    expect(screen.getByText('Token Inspector')).toBeInTheDocument();
    expect(screen.queryByText('Generate screen from text')).not.toBeInTheDocument();

    fireEvent.click(screen.getByText('Design Dashboard'));
    expect(onOpenMcpAppTab).toHaveBeenCalledTimes(1);
    expect(onOpenMcpAppTab).toHaveBeenCalledWith(entrypoints[0]);
  });
});

describe('DockNewTabMenu — drag-region pointer isolation', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function DragRegionHarness({
    onClose,
    onOpenStandardTab,
  }: {
    onClose: () => void;
    onOpenStandardTab: (kind: string) => void;
  }) {
    const dragHandlers = useWindowDragHandlers();
    return (
      <div data-tauri-drag-region onMouseDown={dragHandlers.onMouseDown}>
        <DockNewTabMenu
          isOpen={true}
          onClose={onClose}
          highlightedMenuId={null}
          setHighlightedMenuId={vi.fn()}
          onOpenStandardTab={onOpenStandardTab as any}
        />
      </div>
    );
  }

  it('opens a standard menu item on mousedown+click without starting a window drag', () => {
    const startDragging = vi
      .spyOn(windowControls, 'startDragging')
      .mockResolvedValue(undefined);
    const onOpenStandardTab = vi.fn();

    render(
      <DragRegionHarness
        onClose={vi.fn()}
        onOpenStandardTab={onOpenStandardTab}
      />,
    );

    const [firstItem] = screen.getAllByRole('menuitem');
    fireEvent.mouseDown(firstItem, { buttons: 1 });
    fireEvent.click(firstItem);

    expect(onOpenStandardTab).toHaveBeenCalledTimes(1);
    expect(startDragging).not.toHaveBeenCalled();
  });

  it('closes on backdrop mousedown+click without starting a window drag', () => {
    const startDragging = vi
      .spyOn(windowControls, 'startDragging')
      .mockResolvedValue(undefined);
    const onClose = vi.fn();

    const { container } = render(
      <DragRegionHarness onClose={onClose} onOpenStandardTab={vi.fn()} />,
    );

    const backdrop = container.querySelector('[data-dock-menu-backdrop="true"]');
    expect(backdrop).not.toBeNull();
    fireEvent.mouseDown(backdrop!, { buttons: 1 });
    fireEvent.click(backdrop!);

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(startDragging).not.toHaveBeenCalled();
  });
});
