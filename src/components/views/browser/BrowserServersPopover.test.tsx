import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import type { DiscoveredBrowserServer } from '../../../lib/ipc';
import { BrowserServersPopover } from './BrowserServersPopover';

describe('BrowserServersPopover (Local & Remote Node Preview Discovery)', () => {
  it('renders local :5173 and remote Ubuntu VPS · :5173 with branch badge side by side and navigates via proxyUrl', () => {
    const onSelect = vi.fn();
    const onRescan = vi.fn();

    const servers: DiscoveredBrowserServer[] = [
      {
        url: 'http://localhost:5173',
        host: 'localhost',
        port: 5173,
        source: 'port-probe',
        frameworkHint: 'Vite',
        titleHint: 'Kite Local',
        reachable: true,
      },
      {
        url: 'http://127.0.0.1:5173',
        host: '127.0.0.1',
        port: 5173,
        source: 'remote_node',
        reachable: true,
        nodeId: 'node-ubuntu-vps',
        nodeName: 'Ubuntu VPS',
        branch: 'feat/auth-ui',
        routeName: 'feat-auth-ui',
        proxyUrl: 'https://vps.tailnet.ts.net:8443/api/v1/preview/5173/feat-auth-ui/',
      },
      {
        url: 'http://127.0.0.1:5173',
        host: '127.0.0.1',
        port: 5173,
        source: 'remote_node',
        reachable: true,
        nodeId: 'node-ubuntu-vps',
        nodeName: 'Ubuntu VPS',
        branch: 'main',
        proxyUrl: 'https://vps.tailnet.ts.net:8443/api/v1/preview/5173/',
      },
    ];

    render(
      <BrowserServersPopover
        servers={servers}
        discovering={false}
        onRescan={onRescan}
        onSelect={onSelect}
      />,
    );

    expect(screen.getByText('http://localhost:5173')).toBeInTheDocument();
    expect(screen.getByText('Kite Local · :5173')).toBeInTheDocument();
    expect(screen.getAllByText('Ubuntu VPS · :5173')).toHaveLength(2);
    expect(screen.getAllByTestId('browser-server-node-badge')).toHaveLength(2);
    expect(screen.getByText('feat/auth-ui')).toBeInTheDocument();
    expect(screen.getByText('feat-auth-ui')).toBeInTheDocument();
    expect(screen.getByText('main')).toBeInTheDocument();

    const buttons = screen.getAllByRole('button').filter((btn) =>
      btn.classList.contains('browser-servers-popover__item'),
    );
    expect(buttons).toHaveLength(3);

    fireEvent.click(buttons[1]);
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(
      'https://vps.tailnet.ts.net:8443/api/v1/preview/5173/feat-auth-ui/',
    );

    fireEvent.click(buttons[0]);
    expect(onSelect).toHaveBeenCalledWith('http://localhost:5173');
  });

  it('does not duplicate branch and route badges when routeName matches branch', () => {
    const onSelect = vi.fn();
    const servers: DiscoveredBrowserServer[] = [
      {
        url: 'https://vps.tailnet.ts.net/api/v1/preview/3000/',
        port: 3000,
        source: 'remote_node',
        nodeId: 'node-2',
        nodeName: 'Build Box',
        branch: 'billing',
        routeName: 'billing',
        proxyUrl: 'https://vps.tailnet.ts.net/api/v1/preview/3000/',
      },
    ];

    render(
      <BrowserServersPopover
        servers={servers}
        discovering={false}
        onRescan={vi.fn()}
        onSelect={onSelect}
      />,
    );

    expect(screen.getByTestId('browser-server-node-badge')).toHaveTextContent('Build Box');
    expect(screen.getByTestId('browser-server-branch-badge')).toHaveTextContent('billing');
    expect(screen.queryByTestId('browser-server-route-badge')).toBeNull();
  });
});
