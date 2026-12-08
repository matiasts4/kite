import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { resetAppLocaleForTests, setAppLocale } from '../../lib/i18n';
import { SidebarQuickNav } from './SidebarQuickNav';

describe('SidebarQuickNav', () => {
  beforeEach(() => {
    resetAppLocaleForTests('en');
  });

  afterEach(() => {
    cleanup();
    resetAppLocaleForTests();
  });

  it('renders recessed command search trigger and fires onOpenCommandPalette', () => {
    const onOpenCommandPalette = vi.fn();
    render(<SidebarQuickNav mode="agent" onOpenCommandPalette={onOpenCommandPalette} />);

    const searchBtn = screen.getByTestId('sidebar-command-search');
    expect(searchBtn).toBeInTheDocument();
    expect(screen.getByText('Search…')).toBeInTheDocument();
    expect(screen.getByText(/Ctrl\+K|⌘K/)).toBeInTheDocument();

    fireEvent.click(searchBtn);
    expect(onOpenCommandPalette).toHaveBeenCalledTimes(1);
  });

  it('renders agent quick navigation items, badges, active Routines state, and callbacks', () => {
    const onOpenNeedsYou = vi.fn();
    const onOpenRoutines = vi.fn();
    const onOpenCampaigns = vi.fn();
    const onOpenTemplates = vi.fn();
    const onOpenRooms = vi.fn();

    render(
      <SidebarQuickNav
        mode="agent"
        needsYouCount={3}
        groupRoomsCount={2}
        campaignsReadyCount={4}
        routinesOpen={true}
        campaignsOpen={true}
        onOpenNeedsYou={onOpenNeedsYou}
        onOpenRoutines={onOpenRoutines}
        onOpenCampaigns={onOpenCampaigns}
        onOpenTemplates={onOpenTemplates}
        onOpenRooms={onOpenRooms}
      />,
    );

    const needsYouBtn = screen.getByRole('button', { name: /Needs You/i });
    expect(screen.getByTestId('quick-nav-needs-you-badge')).toHaveTextContent('3');
    fireEvent.click(needsYouBtn);
    expect(onOpenNeedsYou).toHaveBeenCalledTimes(1);

    const routinesBtn = screen.getByRole('button', { name: 'Routines' });
    expect(routinesBtn).toHaveAttribute('aria-pressed', 'true');
    expect(routinesBtn).toHaveClass('sidebar-quick-nav__item--active');
    fireEvent.click(routinesBtn);
    expect(onOpenRoutines).toHaveBeenCalledTimes(1);

    const campaignsBtn = screen.getByRole('button', { name: /Campaigns/i });
    expect(campaignsBtn).toHaveAttribute('aria-pressed', 'true');
    expect(campaignsBtn).toHaveClass('sidebar-quick-nav__item--active');
    expect(screen.getByTestId('quick-nav-campaigns-badge')).toHaveTextContent('4');
    fireEvent.click(campaignsBtn);
    expect(onOpenCampaigns).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: /Templates/i }));
    expect(onOpenTemplates).toHaveBeenCalledTimes(1);

    expect(screen.getByTestId('quick-nav-rooms-badge')).toHaveTextContent('2');
    fireEvent.click(screen.getByRole('button', { name: /Group Rooms/i }));
    expect(onOpenRooms).toHaveBeenCalledTimes(1);
  });

  it('hides agent badges when counts are zero', () => {
    render(<SidebarQuickNav mode="agent" needsYouCount={0} groupRoomsCount={0} />);

    expect(screen.queryByTestId('quick-nav-needs-you-badge')).not.toBeInTheDocument();
    expect(screen.queryByTestId('quick-nav-rooms-badge')).not.toBeInTheDocument();
  });

  it('renders nothing in code mode so Right Dock tools are not duplicated in left rail', () => {
    const { container } = render(
      <SidebarQuickNav
        mode="code"
        activeWorkspaceChangedCount={7}
        activeCodeNav="diffs"
        onOpenDiffs={vi.fn()}
        onOpenFiles={vi.fn()}
        onOpenTasks={vi.fn()}
      />,
    );

    expect(container.firstChild).toBeNull();
    expect(screen.queryByRole('button', { name: /Diffs/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Files/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Tasks/i })).not.toBeInTheDocument();
  });

  it('renders nothing in chat mode because ThreadRoster owns a single unified toolbar', () => {
    const { container } = render(
      <SidebarQuickNav
        mode="chat"
        threadFilter="all"
        onThreadFilterChange={vi.fn()}
      />,
    );

    expect(container.firstChild).toBeNull();
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
  });

  it('switches quick navigation labels live between en and es', () => {
    render(<SidebarQuickNav mode="agent" needsYouCount={1} groupRoomsCount={2} campaignsReadyCount={1} />);

    expect(screen.getByText('Search…')).toBeInTheDocument();
    expect(screen.getByText('Needs You')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Routines' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Campaigns' })).toBeInTheDocument();
    expect(screen.getByText('Templates')).toBeInTheDocument();
    expect(screen.getByText('Group Rooms')).toBeInTheDocument();

    act(() => {
      setAppLocale('es');
    });

    expect(screen.getByText('Buscar…')).toBeInTheDocument();
    expect(screen.getByText('Requiere tu atención')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Rutinas' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Campañas' })).toBeInTheDocument();
    expect(screen.getByText('Plantillas')).toBeInTheDocument();
    expect(screen.getByText('Salas grupales')).toBeInTheDocument();

    act(() => {
      setAppLocale('en');
    });

    expect(screen.getByText('Needs You')).toBeInTheDocument();
  });
});
