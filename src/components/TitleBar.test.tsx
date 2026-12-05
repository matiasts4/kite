import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { TitleBar } from './TitleBar';
import {
  DEFAULT_THEME_CUSTOMIZATIONS,
  applyThemeCustomizationsToDocument,
  sanitizeThemeCustomizations,
} from '../lib/themeCustomizations';

// Mock ipc windowControls
vi.mock('../lib/ipc', () => ({
  windowControls: {
    minimize: vi.fn(),
    toggleMaximize: vi.fn(),
    close: vi.fn(),
    isMaximized: vi.fn().mockResolvedValue(false),
    startDragging: vi.fn(),
  },
  getSubscriptionQuotas: vi.fn().mockResolvedValue({}),
  getSystemMetrics: vi.fn().mockResolvedValue({
    timestampMs: Date.now(),
    pid: 4242,
    uptimeSeconds: 180,
    memory: {
      appTotalBytes: 420 * 1024 * 1024,
      appCoreBytes: 340 * 1024 * 1024,
      appTerminalsBytes: 80 * 1024 * 1024,
      systemTotalBytes: 16 * 1024 * 1024 * 1024,
      systemUsedBytes: 7 * 1024 * 1024 * 1024,
      systemAvailableBytes: 9 * 1024 * 1024 * 1024,
      systemUsagePercent: 43.8,
      appShareOfSystemPercent: 2.6,
      pressure: 'normal',
    },
    cpu: {
      appUsagePercent: 2.3,
      systemUsagePercent: 11.4,
      logicalCores: 12,
      model: '12-Core Processor',
    },
    disk: {
      mountPoint: 'E:\\',
      totalBytes: 512 * 1024 * 1024 * 1024,
      usedBytes: 200 * 1024 * 1024 * 1024,
      availableBytes: 312 * 1024 * 1024 * 1024,
      usagePercent: 39.1,
      appCacheBytes: 12 * 1024 * 1024,
    },
    runtime: {
      activeTerminals: 2,
      processCount: 4,
      breakdown: [
        { id: 'core', label: 'Núcleo Rust (Tauri Host)', memoryBytes: 80 * 1024 * 1024, processCount: 1 },
        { id: 'webview', label: 'Motor UI (WebView2 / GPU)', memoryBytes: 260 * 1024 * 1024, processCount: 1 },
        { id: 'terminals', label: 'Terminales PTY & Agentes', memoryBytes: 80 * 1024 * 1024, processCount: 2 },
      ],
    },
  }),
  isTauriEnvironment: vi.fn().mockReturnValue(true),
}));

import { windowControls } from '../lib/ipc';

describe('TitleBar - Behavioral Tests', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders brand lockup and 2-mode switcher options (Code | Thread)', () => {
    render(<TitleBar activeMode="chat" />);

    expect(screen.getByText('Kite')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^agent$/i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /code/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /thread/i })).toBeInTheDocument();
  });

  it('normalizes legacy agent activeMode to Thread and supports click and arrow key switching', async () => {
    const user = userEvent.setup();
    const onModeChange = vi.fn();

    const { rerender, container } = render(
      <TitleBar activeMode="agent" onModeChange={onModeChange} />
    );

    const stadium = container.querySelector('.mode-toggle--stadium');
    expect(stadium).toHaveAttribute('data-mode', 'chat');
    expect(stadium?.querySelector('.mode-toggle__track-glow')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /thread/i })).toHaveAttribute('aria-pressed', 'true');

    const codeBtn = screen.getByRole('button', { name: /code/i });
    await user.click(codeBtn);
    expect(onModeChange).toHaveBeenCalledWith('code');

    rerender(<TitleBar activeMode="code" onModeChange={onModeChange} />);
    expect(stadium).toHaveAttribute('data-mode', 'code');
    expect(stadium).toHaveAttribute('data-direction', 'backward');
    expect(container.querySelector('.mode-toggle__stadium-aura')).toBeInTheDocument();
    expect(container.querySelector('.mode-toggle__stadium-edge')).toBeInTheDocument();
    expect(container.querySelector('.mode-toggle__stadium-sheen')).toBeInTheDocument();

    codeBtn.focus();
    await user.keyboard('{ArrowRight}');
    expect(onModeChange).toHaveBeenCalledWith('chat');

    rerender(<TitleBar activeMode="chat" onModeChange={onModeChange} />);
    expect(stadium).toHaveAttribute('data-direction', 'forward');

    await user.keyboard('{ArrowLeft}');
    expect(onModeChange).toHaveBeenCalledWith('code');
  });

  it('calls onToggleSidebar when left rail toggle is clicked', async () => {
    const user = userEvent.setup();
    const onToggleSidebar = vi.fn();

    render(
      <TitleBar
        activeMode="code"
        sidebarVisible={true}
        onToggleSidebar={onToggleSidebar}
      />
    );

    const toggleBtn = screen.getByRole('button', { name: /hide sidebar/i });
    await user.click(toggleBtn);

    expect(onToggleSidebar).toHaveBeenCalledTimes(1);
  });

  it('calls onToggleBrowser when right side panel toggle is clicked', async () => {
    const user = userEvent.setup();
    const onToggleBrowser = vi.fn();

    render(
      <TitleBar
        activeMode="code"
        browserVisible={false}
        onToggleBrowser={onToggleBrowser}
      />
    );

    const dockToggleBtn = screen.getByTestId('side-panel-toggle');
    await user.click(dockToggleBtn);

    expect(onToggleBrowser).toHaveBeenCalledTimes(1);
  });

  it('triggers window caption actions (minimize, maximize, close)', async () => {
    const user = userEvent.setup();

    render(<TitleBar platform="windows" />);

    const minBtn = screen.getByRole('button', { name: /minimize/i });
    const maxBtn = screen.getByRole('button', { name: /maximize/i });
    const closeBtn = screen.getByRole('button', { name: /close/i });

    await user.click(minBtn);
    expect(windowControls.minimize).toHaveBeenCalledTimes(1);

    await user.click(maxBtn);
    expect(windowControls.toggleMaximize).toHaveBeenCalledTimes(1);

    await user.click(closeBtn);
    expect(windowControls.close).toHaveBeenCalledTimes(1);
  });

  it('preserves TitleBar stadium mode switcher structure and tokens under frosted glass and contrast customization', () => {
    const glassState = sanitizeThemeCustomizations({
      ...DEFAULT_THEME_CUSTOMIZATIONS,
      darkThemeId: 'aurora-studio',
      surface: {
        translucent: true,
        opacity: 72,
        blur: 24,
        contrast: 85,
      },
    });
    applyThemeCustomizationsToDocument(glassState);

    const { container } = render(<TitleBar activeMode="code" />);
    expect(document.documentElement.getAttribute('data-surface-glass')).toBe('true');
    expect(document.documentElement.style.getPropertyValue('--theme-surface-opacity')).toBe('72%');
    expect(document.documentElement.style.getPropertyValue('--theme-surface-blur')).toBe('24px');
    expect(document.documentElement.style.getPropertyValue('--theme-contrast')).toBe('85');

    const stadium = container.querySelector('.mode-toggle--stadium');
    expect(stadium).toBeInTheDocument();
    expect(stadium).toHaveAttribute('data-mode', 'code');
    expect(container.querySelectorAll('.mode-toggle--stadium .mode-toggle__item')).toHaveLength(2);
    expect(container.querySelectorAll('.mode-toggle__item .mode-toggle__icon svg')).toHaveLength(2);
    expect(container.querySelector('.mode-toggle__item .mode-toggle__icon svg[data-icon="code"]')).toBeInTheDocument();
    expect(container.querySelector('.mode-toggle__item .mode-toggle__icon svg[data-icon="thread"]')).toBeInTheDocument();
    expect(container.querySelectorAll('.mode-toggle__item .mode-toggle__icon svg[data-icon="thread"] rect')).toHaveLength(4);
    expect(container.querySelector('.mode-toggle__track-glow')).toBeInTheDocument();
    expect(container.querySelector('.mode-toggle__stadium-aura')).toBeInTheDocument();
    expect(container.querySelector('.mode-toggle__stadium-edge')).toBeInTheDocument();
  });

  it('renders clean Lucide icons across titlebar chrome controls and English Voice & Operations Assistant label', () => {
    const { container } = render(
      <TitleBar
        activeMode="agent"
        platform="windows"
        onToggleSidebar={vi.fn()}
        onToggleBrowser={vi.fn()}
      />
    );

    const operatorBtn = screen.getByTestId('operator-toggle');
    expect(operatorBtn).toHaveAttribute('aria-label', 'Voice & Operations Assistant');
    expect(operatorBtn).toHaveAttribute('title', expect.stringContaining('Voice & Operations Assistant'));

    const railIcon = container.querySelector('[data-rail-toggle] svg.lucide');
    const bellIcon = container.querySelector('.notification-bell svg.lucide');
    const dockIcon = container.querySelector('[data-testid="side-panel-toggle"] svg.lucide');
    const winIcons = container.querySelectorAll('.window-controls svg.lucide');

    expect(railIcon).toBeInTheDocument();
    expect(bellIcon).toBeInTheDocument();
    expect(dockIcon).toBeInTheDocument();
    expect(winIcons).toHaveLength(3);
  });

  it('defines high-specificity capsule pill styling for the minimized assistant orb outranking .chrome-button', async () => {
    const fsSpecifier = ['node', 'fs'].join(':');
    const pathSpecifier = ['node', 'path'].join(':');
    const fs = (await import(/* @vite-ignore */ fsSpecifier)) as {
      readFileSync: (filePath: string, encoding: 'utf8') => string;
    };
    const path = (await import(/* @vite-ignore */ pathSpecifier)) as {
      resolve: (...segments: string[]) => string;
    };
    const cwd = (globalThis as unknown as { process: { cwd: () => string } }).process.cwd();
    const argosCss = fs.readFileSync(path.resolve(cwd, 'src/components/argosFloat.css'), 'utf8');

    expect(argosCss).toMatch(
      /button\.chrome-button\.zed-toggle-button\s*\{[^}]*height:\s*var\(--control-chrome\)/,
    );
    expect(argosCss).toMatch(
      /button\.chrome-button\.zed-toggle-button\s*\{[^}]*border-radius:\s*var\(--pill-radius\)/,
    );
    expect(argosCss).toMatch(
      /button\.chrome-button\.zed-toggle-button:hover:not\(:disabled\):not\(\.chrome-button--selected\)/,
    );
  });

  it('switches sidebar and dock toggle icons based on region position without altering stadium mode switcher', () => {
    const { container, rerender } = render(
      <TitleBar
        activeMode="chat"
        sidebarVisible={true}
        onToggleSidebar={vi.fn()}
        browserVisible={false}
        onToggleBrowser={vi.fn()}
        sidebarPosition="left"
        dockPosition="right"
      />
    );

    const railBtn = container.querySelector('[data-rail-toggle]');
    const dockBtn = screen.getByTestId('side-panel-toggle');
    expect(railBtn).toHaveAttribute('data-sidebar-position', 'left');
    expect(railBtn?.querySelector('svg.lucide-panel-left')).toBeInTheDocument();
    expect(dockBtn).toHaveAttribute('data-dock-position', 'right');
    expect(dockBtn.querySelector('svg.lucide-panel-right')).toBeInTheDocument();

    rerender(
      <TitleBar
        activeMode="chat"
        sidebarVisible={true}
        onToggleSidebar={vi.fn()}
        browserVisible={false}
        onToggleBrowser={vi.fn()}
        sidebarPosition="right"
        dockPosition="bottom"
      />
    );

    expect(railBtn).toHaveAttribute('data-sidebar-position', 'right');
    expect(railBtn?.querySelector('svg.lucide-panel-right')).toBeInTheDocument();
    expect(dockBtn).toHaveAttribute('data-dock-position', 'bottom');
    expect(dockBtn.querySelector('svg.lucide-panel-bottom')).toBeInTheDocument();

    // Protected Zone: stadium mode switcher stays completely intact
    const stadium = container.querySelector('.mode-toggle--stadium');
    expect(stadium).toBeInTheDocument();
    expect(container.querySelectorAll('.mode-toggle--stadium .mode-toggle__item')).toHaveLength(2);
  });
});
