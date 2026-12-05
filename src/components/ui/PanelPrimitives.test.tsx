import { createRef, useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  PanelShell,
  PanelHeader,
  PanelToolbar,
  PanelSection,
  PanelCard,
} from './PanelPrimitives';
import { Icon } from './Icon';
import { Button } from './Button';

describe('PanelPrimitives', () => {
  it('PanelShell renders semantic classes, surface tier, density, template hooks, and ref', () => {
    const ref = createRef<HTMLDivElement>();
    render(
      <PanelShell
        ref={ref}
        surface="elevated"
        density="compact"
        template="split-inspector"
        padded={false}
        data-testid="panel-shell"
      >
        <div>Shell content</div>
      </PanelShell>
    );

    const shell = screen.getByTestId('panel-shell');
    expect(ref.current).toBe(shell);
    expect(shell).toHaveClass(
      'ui-panel-shell',
      'ui-panel-shell--elevated',
      'ui-panel-shell--flush'
    );
    expect(shell).toHaveAttribute('data-surface', 'elevated');
    expect(shell).toHaveAttribute('data-density', 'compact');
    expect(shell).toHaveAttribute('data-layout-template', 'split-inspector');
    expect(screen.getByText('Shell content')).toBeInTheDocument();
  });

  it('PanelHeader renders icon, title, subtitle, actions, sticky and compact modifiers', () => {
    render(
      <PanelHeader
        icon={<Icon name="files" size="sm" />}
        title="Workspace Files"
        subtitle="3 modified"
        actions={<Button size="sm">Refresh</Button>}
        sticky
        compact
        data-testid="panel-header"
      />
    );

    const header = screen.getByTestId('panel-header');
    expect(header).toHaveClass(
      'ui-panel-header',
      'ui-panel-header--sticky',
      'ui-panel-header--compact'
    );
    expect(screen.getByText('Workspace Files')).toBeInTheDocument();
    expect(screen.getByText('3 modified')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeInTheDocument();
  });

  it('PanelToolbar exposes toolbar role and alignment/size modifiers', () => {
    render(
      <PanelToolbar align="end" size="md" wrap={false} aria-label="Diff controls">
        <Button size="sm">Split</Button>
        <Button size="sm">Unified</Button>
      </PanelToolbar>
    );

    const toolbar = screen.getByRole('toolbar', { name: 'Diff controls' });
    expect(toolbar).toHaveClass(
      'ui-panel-toolbar',
      'ui-panel-toolbar--align-end',
      'ui-panel-toolbar--md',
      'ui-panel-toolbar--nowrap'
    );
  });

  it('PanelSection supports static and collapsible controlled/uncontrolled sections', () => {
    const onCollapsedChange = vi.fn();
    const ControlledSection = () => {
      const [collapsed, setCollapsed] = useState(true);
      return (
        <PanelSection
          title="Controlled"
          collapsed={collapsed}
          onCollapsedChange={(next) => {
            setCollapsed(next);
            onCollapsedChange(next);
          }}
        >
          <span>Controlled body</span>
        </PanelSection>
      );
    };

    render(
      <div>
        <PanelSection title="Pinned" description="Always open" actions={<span>2</span>}>
          <span>Pinned body</span>
        </PanelSection>
        <PanelSection title="Logs" collapsible defaultCollapsed={false}>
          <span>Log output</span>
        </PanelSection>
        <ControlledSection />
      </div>
    );

    expect(screen.getByText('Pinned body')).toBeInTheDocument();
    expect(screen.getByText('Always open')).toBeInTheDocument();

    const logsToggle = screen.getByRole('button', { name: /Logs/i });
    expect(logsToggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('Log output')).toBeInTheDocument();

    fireEvent.click(logsToggle);
    expect(logsToggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('Log output')).not.toBeInTheDocument();

    const controlledToggle = screen.getByRole('button', { name: /Controlled/i });
    expect(controlledToggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('Controlled body')).not.toBeInTheDocument();

    fireEvent.click(controlledToggle);
    expect(onCollapsedChange).toHaveBeenCalledWith(false);
    expect(controlledToggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('Controlled body')).toBeInTheDocument();
  });

  it('PanelCard supports surface tier, padding, interactive/selected states, header and footer', () => {
    const onClick = vi.fn();
    render(
      <PanelCard
        title="Active Agent"
        subtitle="gemini-4-hydrogen"
        actions={<Button size="sm">Inspect</Button>}
        footer={<span>2m ago</span>}
        surface="nested"
        padding="md"
        interactive
        selected
        onClick={onClick}
        data-testid="panel-card"
      >
        <p>Card details</p>
      </PanelCard>
    );

    const card = screen.getByTestId('panel-card');
    expect(card).toHaveClass(
      'ui-panel-card',
      'ui-panel-card--nested',
      'ui-panel-card--pad-md',
      'ui-panel-card--interactive',
      'ui-panel-card--selected'
    );
    expect(card).toHaveAttribute('data-surface', 'nested');
    expect(card).toHaveAttribute('data-interactive', 'true');
    expect(card).toHaveAttribute('data-selected', 'true');
    expect(screen.getByText('Active Agent')).toBeInTheDocument();
    expect(screen.getByText('gemini-4-hydrogen')).toBeInTheDocument();
    expect(screen.getByText('Card details')).toBeInTheDocument();
    expect(screen.getByText('2m ago')).toBeInTheDocument();

    fireEvent.click(card);
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});
