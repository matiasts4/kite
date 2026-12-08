import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { InstallPluginModal } from './InstallPluginModal';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';
import * as pluginRuntime from '../../../lib/ipc/pluginRuntime';

vi.mock('../../../lib/ipc/pluginRuntime', () => ({
  pickPluginInstallPath: vi.fn(),
}));

describe('InstallPluginModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetAppLocaleForTests('en');
  });

  afterEach(() => {
    resetAppLocaleForTests();
  });

  it('renders 3 source tabs and validates empty input before submitting', async () => {
    const user = userEvent.setup();
    const onInstallFolder = vi.fn();

    render(
      <InstallPluginModal
        open={true}
        onClose={vi.fn()}
        onInstallFolder={onInstallFolder}
        onInstallGit={vi.fn()}
        onInstallArchive={vi.fn()}
      />
    );

    expect(screen.getByRole('tab', { name: 'Local folder' })).toHaveAttribute(
      'aria-selected',
      'true'
    );
    expect(screen.getByRole('tab', { name: 'Git repository' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: '.zip archive' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Install extension' }));
    expect(onInstallFolder).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent(/local folder/i);
  });

  it('picks local folder via pickPluginInstallPath("folder"), shows loading state, and closes on success', async () => {
    const user = userEvent.setup();
    vi.mocked(pluginRuntime.pickPluginInstallPath).mockResolvedValueOnce(
      'C:\\plugins\\my-extension'
    );

    let resolveInstall!: (val: unknown) => void;
    const onInstallFolder = vi.fn(
      () =>
        new Promise((resolve) => {
          resolveInstall = resolve;
        })
    );
    const onClose = vi.fn();

    render(
      <InstallPluginModal
        open={true}
        onClose={onClose}
        onInstallFolder={onInstallFolder}
        onInstallGit={vi.fn()}
        onInstallArchive={vi.fn()}
      />
    );

    await user.click(screen.getByRole('button', { name: 'Browse...' }));
    expect(pluginRuntime.pickPluginInstallPath).toHaveBeenCalledWith('folder');
    expect(screen.getByLabelText('Local folder path')).toHaveValue(
      'C:\\plugins\\my-extension'
    );

    await user.click(screen.getByRole('button', { name: 'Install extension' }));
    expect(onInstallFolder).toHaveBeenCalledWith('C:\\plugins\\my-extension');
    expect(screen.getByRole('button', { name: 'Installing...' })).toBeDisabled();

    resolveInstall({});
    await waitFor(() => {
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });

  it('installs from Git repository with optional branch/ref and subfolder', async () => {
    const user = userEvent.setup();
    const onInstallGit = vi.fn().mockResolvedValue({});
    const onClose = vi.fn();

    render(
      <InstallPluginModal
        open={true}
        onClose={onClose}
        onInstallFolder={vi.fn()}
        onInstallGit={onInstallGit}
        onInstallArchive={vi.fn()}
      />
    );

    await user.click(screen.getByRole('tab', { name: 'Git repository' }));
    await user.type(
      screen.getByLabelText('Git repository URL'),
      'https://github.com/example/plugin-repo.git'
    );
    await user.type(screen.getByLabelText('Branch or tag (optional)'), 'v2.0');
    await user.type(
      screen.getByLabelText('Subfolder (optional)'),
      'packages/device-hub'
    );

    await user.click(screen.getByRole('button', { name: 'Install extension' }));

    await waitFor(() => {
      expect(onInstallGit).toHaveBeenCalledWith(
        'https://github.com/example/plugin-repo.git',
        { gitRef: 'v2.0', subdir: 'packages/device-hub' }
      );
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });

  it('picks archive via pickPluginInstallPath("archive") and surfaces backend install errors', async () => {
    const user = userEvent.setup();
    vi.mocked(pluginRuntime.pickPluginInstallPath).mockResolvedValueOnce(
      'C:\\downloads\\bundle.zip'
    );
    const onInstallArchive = vi
      .fn()
      .mockRejectedValue(new Error('El archivo ZIP no contiene un manifiesto válido.'));
    const onClose = vi.fn();

    render(
      <InstallPluginModal
        open={true}
        onClose={onClose}
        onInstallFolder={vi.fn()}
        onInstallGit={vi.fn()}
        onInstallArchive={onInstallArchive}
      />
    );

    await user.click(screen.getByRole('tab', { name: '.zip archive' }));
    await user.click(screen.getByRole('button', { name: 'Browse...' }));
    expect(pluginRuntime.pickPluginInstallPath).toHaveBeenCalledWith('archive');

    await user.click(screen.getByRole('button', { name: 'Install extension' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'El archivo ZIP no contiene un manifiesto válido.'
    );
    expect(onClose).not.toHaveBeenCalled();
  });

  it('switches modal tabs and buttons live between en and es', () => {
    render(
      <InstallPluginModal
        open={true}
        onClose={vi.fn()}
        onInstallFolder={vi.fn()}
        onInstallGit={vi.fn()}
        onInstallArchive={vi.fn()}
      />
    );

    expect(screen.getByRole('tab', { name: 'Local folder' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Install extension' })).toBeInTheDocument();

    act(() => {
      setAppLocale('es');
    });

    expect(screen.getByRole('tab', { name: 'Carpeta local' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Repositorio Git' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Instalar extensión' })).toBeInTheDocument();

    act(() => {
      setAppLocale('en');
    });

    expect(screen.getByRole('tab', { name: 'Local folder' })).toBeInTheDocument();
  });
});
