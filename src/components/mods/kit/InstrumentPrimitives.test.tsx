import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  InstrumentEmpty,
  InstrumentHeader,
  InstrumentRow,
  InstrumentSection,
  InstrumentShell,
  InstrumentTabs,
  InstrumentTelemetryStrip,
} from './InstrumentPrimitives';

describe('Studio Instrument UI Kit (InstrumentPrimitives)', () => {
  it('renders InstrumentShell with surface and density data attributes', () => {
    const { container } = render(
      <InstrumentShell surface="elevated" density="comfortable" data-testid="shell">
        <span>Body</span>
      </InstrumentShell>
    );

    const shell = screen.getByTestId('shell');
    expect(shell.getAttribute('data-surface')).toBe('elevated');
    expect(shell.getAttribute('data-density')).toBe('comfortable');
    expect(container.querySelector('.instrument-shell')).toBeTruthy();
  });

  it('renders InstrumentHeader with icon, title, subtitle, tone badge, and actions', () => {
    render(
      <InstrumentHeader
        icon={<svg data-testid="hdr-icon" />}
        title="Process Watcher"
        subtitle="Workspace"
        count={4}
        tone="ok"
        actions={<button type="button">Refresh</button>}
      />
    );

    expect(screen.getByTestId('hdr-icon')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Process Watcher' })).toBeTruthy();
    expect(screen.getByText('Workspace')).toBeTruthy();
    const badge = screen.getByText('4');
    expect(badge.getAttribute('data-tone')).toBe('ok');
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeTruthy();
  });

  it('supports InstrumentTabs click and keyboard arrow/Home/End navigation skipping disabled tabs', () => {
    const onChange = vi.fn();
    render(
      <InstrumentTabs
        variant="segmented"
        ariaLabel="Inspector tabs"
        activeId="ports"
        onChange={onChange}
        tabs={[
          { id: 'ports', label: 'Ports', count: 3 },
          { id: 'env', label: 'Env', disabled: true },
          { id: 'logs', label: 'Logs', count: 12 },
        ]}
      />
    );

    const tablist = screen.getByRole('tablist', { name: 'Inspector tabs' });
    expect(tablist.className).toContain('instrument-tabs--segmented');

    const portsTab = screen.getByRole('tab', { name: /Ports/ });
    const envTab = screen.getByRole('tab', { name: /Env/ });
    const logsTab = screen.getByRole('tab', { name: /Logs/ });

    expect(portsTab.getAttribute('aria-selected')).toBe('true');
    expect(portsTab.tabIndex).toBe(0);
    expect(logsTab.tabIndex).toBe(-1);
    expect((envTab as HTMLButtonElement).disabled).toBe(true);

    // ArrowRight from Ports skips disabled Env and lands on Logs
    fireEvent.keyDown(portsTab, { key: 'ArrowRight' });
    expect(onChange).toHaveBeenLastCalledWith('logs');

    // ArrowLeft from Ports wraps around to Logs
    fireEvent.keyDown(portsTab, { key: 'ArrowLeft' });
    expect(onChange).toHaveBeenLastCalledWith('logs');

    // Home / End
    fireEvent.keyDown(logsTab, { key: 'Home' });
    expect(onChange).toHaveBeenLastCalledWith('ports');
    fireEvent.keyDown(portsTab, { key: 'End' });
    expect(onChange).toHaveBeenLastCalledWith('logs');

    fireEvent.click(logsTab);
    expect(onChange).toHaveBeenLastCalledWith('logs');
  });

  it('renders InstrumentTelemetryStrip with semantic tones and clamped spark-bars', () => {
    const { container } = render(
      <InstrumentTelemetryStrip
        items={[
          { label: 'CPU', value: '14%', tone: 'ok', sparkPct: 14 },
          { label: 'RAM', value: '82%', tone: 'warn', sparkPct: 140 },
          { label: 'Errors', value: '2', tone: 'danger' },
          { label: 'Mode', value: 'local', tone: 'accent' },
        ]}
      />
    );

    expect(screen.getByRole('region', { name: 'Telemetry summary' })).toBeTruthy();
    const items = container.querySelectorAll('.instrument-telemetry__item');
    expect(items).toHaveLength(4);
    expect(items[0]?.getAttribute('data-tone')).toBe('ok');
    expect(items[1]?.getAttribute('data-tone')).toBe('warn');
    expect(items[2]?.getAttribute('data-tone')).toBe('danger');
    expect(items[3]?.getAttribute('data-tone')).toBe('accent');

    const sparks = container.querySelectorAll('.instrument-telemetry__spark');
    expect(sparks).toHaveLength(2);
    expect((sparks[0] as HTMLElement).style.getPropertyValue('--ik-spark-pct')).toBe('14%');
    expect((sparks[1] as HTMLElement).style.getPropertyValue('--ik-spark-pct')).toBe('100%');
  });

  it('renders InstrumentSection with sentence-case micro-label and optional divider', () => {
    const { container } = render(
      <InstrumentSection title="Active listeners" divider={false}>
        <div>Row content</div>
      </InstrumentSection>
    );

    expect(screen.getByRole('heading', { name: 'Active listeners' })).toBeTruthy();
    expect(screen.getByText('Row content')).toBeTruthy();
    const section = container.querySelector('.instrument-section');
    expect(section?.className).not.toContain('instrument-section--divided');
  });

  it('renders InstrumentRow with interactive keyboard support and hover-revealed actions slot', () => {
    const onSelect = vi.fn();
    const onKill = vi.fn();
    const { container } = render(
      <InstrumentRow
        leading={<span>●</span>}
        primary="vite dev server"
        secondary="localhost:5173"
        trailing="PID 4210"
        tone="ok"
        selected
        onClick={onSelect}
        actions={
          <button type="button" onClick={onKill}>
            Stop
          </button>
        }
      />
    );

    const row = screen.getByRole('button', { name: /vite dev server/ });
    expect(row.getAttribute('data-selected')).toBe('true');
    expect(row.getAttribute('data-tone')).toBe('ok');

    fireEvent.keyDown(row, { key: 'Enter' });
    expect(onSelect).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(row, { key: ' ' });
    expect(onSelect).toHaveBeenCalledTimes(2);

    const actionsWrap = container.querySelector('.instrument-row__actions');
    expect(actionsWrap).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(onKill).toHaveBeenCalledTimes(1);
  });

  it('renders InstrumentEmpty with icon, title, hint, and single action', () => {
    render(
      <InstrumentEmpty
        icon={<svg data-testid="empty-icon" />}
        title="No listening ports"
        hint="Start a dev server or background task to inspect live ports."
        action={<button type="button">Scan ports</button>}
      />
    );

    expect(screen.getByTestId('empty-icon')).toBeTruthy();
    expect(screen.getByText('No listening ports')).toBeTruthy();
    expect(
      screen.getByText('Start a dev server or background task to inspect live ports.')
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Scan ports' })).toBeTruthy();
  });
});
