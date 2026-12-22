import { beforeEach, describe, expect, it, vi } from 'vitest';

const invokeFlatCommandMock = vi.fn();

vi.mock('./core', () => ({
  invokeCommand: vi.fn(),
  invokeFlatCommand: (...args: unknown[]) => invokeFlatCommandMock(...args),
  isTauriEnvironment: () => true,
}));

import {
  listBrowserProfiles,
  registerBrowserProfile,
  removeBrowserProfile,
  resolveBrowserProfile,
  type BrowserProfileSpecDto,
} from './browser';
import {
  getPluginV2InstallState,
  inspectPluginV2Capabilities,
  rollbackPluginV2,
  stageActivatePluginV2,
  validatePluginV2Manifest,
  type InspectPluginV2CapabilitiesResponseDto,
  type PluginInstallStateDto,
  type StageActivateOutcomeDto,
  type ValidatePluginV2ManifestResponseDto,
} from './pluginRuntime';

describe('v2 flat IPC contracts', () => {
  beforeEach(() => {
    invokeFlatCommandMock.mockReset();
  });

  describe('browser profile commands', () => {
    const sampleProfile: BrowserProfileSpecDto = {
      profileId: 'qa-staging',
      displayName: 'QA Staging',
      kind: 'persistent',
      webviewProfileName: 'kite-profile-qa-staging',
      dataDirRelative: 'browser_profiles/qa-staging',
    };

    it('listBrowserProfiles calls list_browser_profiles with no args', async () => {
      invokeFlatCommandMock.mockResolvedValueOnce([sampleProfile]);
      await expect(listBrowserProfiles()).resolves.toEqual([sampleProfile]);
      expect(invokeFlatCommandMock).toHaveBeenCalledTimes(1);
      expect(invokeFlatCommandMock).toHaveBeenCalledWith('list_browser_profiles');
    });

    it('registerBrowserProfile calls register_browser_profile with exact camelCase args', async () => {
      invokeFlatCommandMock.mockResolvedValueOnce(sampleProfile);
      const params = {
        profileId: 'qa-staging',
        displayName: 'QA Staging',
        kind: 'persistent' as const,
      };
      await expect(registerBrowserProfile(params)).resolves.toEqual(sampleProfile);
      expect(invokeFlatCommandMock).toHaveBeenCalledTimes(1);
      expect(invokeFlatCommandMock).toHaveBeenCalledWith('register_browser_profile', {
        profileId: 'qa-staging',
        displayName: 'QA Staging',
        kind: 'persistent',
      });
    });

    it('resolveBrowserProfile normalizes omitted optional fields to null', async () => {
      invokeFlatCommandMock.mockResolvedValueOnce(sampleProfile);
      await expect(resolveBrowserProfile({ isolated: true })).resolves.toEqual(sampleProfile);
      expect(invokeFlatCommandMock).toHaveBeenLastCalledWith('resolve_browser_profile', {
        profileId: null,
        isolated: true,
        displayName: null,
      });

      invokeFlatCommandMock.mockResolvedValueOnce(sampleProfile);
      await expect(
        resolveBrowserProfile({
          profileId: 'qa-staging',
          isolated: false,
          displayName: 'QA Staging',
        }),
      ).resolves.toEqual(sampleProfile);
      expect(invokeFlatCommandMock).toHaveBeenLastCalledWith('resolve_browser_profile', {
        profileId: 'qa-staging',
        isolated: false,
        displayName: 'QA Staging',
      });
    });

    it('removeBrowserProfile calls remove_browser_profile with profileId', async () => {
      invokeFlatCommandMock.mockResolvedValueOnce(true);
      await expect(removeBrowserProfile('qa-staging')).resolves.toBe(true);
      expect(invokeFlatCommandMock).toHaveBeenCalledTimes(1);
      expect(invokeFlatCommandMock).toHaveBeenCalledWith('remove_browser_profile', {
        profileId: 'qa-staging',
      });
    });
  });

  describe('plugin platform v2 commands', () => {
    const sampleInstallState: PluginInstallStateDto = {
      publisher: 'kite-labs',
      pluginId: 'demo-pack',
      activeHash: 'a'.repeat(64),
      previousHash: 'b'.repeat(64),
      installedHashes: ['b'.repeat(64), 'a'.repeat(64)],
      grantedCapabilities: ['workspace:read', 'storage:own'],
      consentFingerprint: 'c'.repeat(64),
    };

    const sampleAccessGrowth = {
      requiresReconsent: true,
      addedCapabilities: ['workspace:write'],
      removedCapabilities: [],
      addedNetworkHosts: ['api.example.com'],
      removedNetworkHosts: [],
    };

    it('validatePluginV2Manifest calls validate_plugin_v2_manifest with rawJson', async () => {
      const rawJson = JSON.stringify({
        schemaVersion: 2,
        publisher: 'kite-labs',
        id: 'demo-pack',
        name: 'Demo Pack',
        version: '1.0.0',
        executionTier: 'sandboxed-ui',
        capabilities: ['storage:own'],
      });
      const response: ValidatePluginV2ManifestResponseDto = {
        valid: true,
        manifest: {
          manifest: {
            schemaVersion: 2,
            id: 'demo-pack',
            publisher: 'kite-labs',
            name: 'Demo Pack',
            version: '1.0.0',
            executionTier: 'sandboxed-ui',
            capabilities: ['storage:own'],
            slots: [],
            statusBarItems: [],
            keybindings: [],
            tsxComponents: [],
            mcpServers: [],
            hooks: [],
          },
          qualifiedId: 'kite-labs.demo-pack',
          canonicalCapabilities: ['storage:own'],
          consentFingerprint: 'd'.repeat(64),
        },
        errors: [],
      };
      invokeFlatCommandMock.mockResolvedValueOnce(response);
      await expect(validatePluginV2Manifest(rawJson)).resolves.toEqual(response);
      expect(invokeFlatCommandMock).toHaveBeenCalledTimes(1);
      expect(invokeFlatCommandMock).toHaveBeenCalledWith('validate_plugin_v2_manifest', {
        rawJson,
      });
    });

    it('inspectPluginV2Capabilities calls inspect_plugin_v2_capabilities with exact args', async () => {
      const response: InspectPluginV2CapabilitiesResponseDto = {
        canonicalGranted: ['workspace:read'],
        canonicalRequested: ['workspace:read', 'workspace:write', 'network:hosts[api.example.com]'],
        consentFingerprint: 'e'.repeat(64),
        accessGrowth: sampleAccessGrowth,
      };
      invokeFlatCommandMock.mockResolvedValueOnce(response);
      await expect(
        inspectPluginV2Capabilities({
          pluginId: 'kite-labs.demo-pack',
          grantedCapabilities: ['workspace:read'],
          requestedCapabilities: [
            'workspace:read',
            'workspace:write',
            'network:hosts[api.example.com]',
          ],
        }),
      ).resolves.toEqual(response);
      expect(invokeFlatCommandMock).toHaveBeenCalledTimes(1);
      expect(invokeFlatCommandMock).toHaveBeenCalledWith('inspect_plugin_v2_capabilities', {
        pluginId: 'kite-labs.demo-pack',
        grantedCapabilities: ['workspace:read'],
        requestedCapabilities: [
          'workspace:read',
          'workspace:write',
          'network:hosts[api.example.com]',
        ],
      });
    });

    it('stageActivatePluginV2 calls stage_activate_plugin_v2 with exact args', async () => {
      const response: StageActivateOutcomeDto = {
        state: sampleInstallState,
        installDir: `/plugins/kite-labs.demo-pack/${'a'.repeat(64)}`,
        accessGrowth: sampleAccessGrowth,
      };
      invokeFlatCommandMock.mockResolvedValueOnce(response);
      await expect(
        stageActivatePluginV2({
          publisher: 'kite-labs',
          pluginId: 'demo-pack',
          sourceDir: '/tmp/demo-pack',
          requestedCapabilities: ['workspace:read', 'storage:own'],
          reconsentGranted: true,
        }),
      ).resolves.toEqual(response);
      expect(invokeFlatCommandMock).toHaveBeenCalledTimes(1);
      expect(invokeFlatCommandMock).toHaveBeenCalledWith('stage_activate_plugin_v2', {
        publisher: 'kite-labs',
        pluginId: 'demo-pack',
        sourceDir: '/tmp/demo-pack',
        requestedCapabilities: ['workspace:read', 'storage:own'],
        reconsentGranted: true,
      });
    });

    it('rollbackPluginV2 calls rollback_plugin_v2 with publisher and pluginId', async () => {
      invokeFlatCommandMock.mockResolvedValueOnce(sampleInstallState);
      await expect(
        rollbackPluginV2({ publisher: 'kite-labs', pluginId: 'demo-pack' }),
      ).resolves.toEqual(sampleInstallState);
      expect(invokeFlatCommandMock).toHaveBeenCalledTimes(1);
      expect(invokeFlatCommandMock).toHaveBeenCalledWith('rollback_plugin_v2', {
        publisher: 'kite-labs',
        pluginId: 'demo-pack',
      });
    });

    it('getPluginV2InstallState calls get_plugin_v2_install_state and handles null', async () => {
      invokeFlatCommandMock.mockResolvedValueOnce(null);
      await expect(
        getPluginV2InstallState({ publisher: 'kite-labs', pluginId: 'demo-pack' }),
      ).resolves.toBeNull();
      expect(invokeFlatCommandMock).toHaveBeenCalledTimes(1);
      expect(invokeFlatCommandMock).toHaveBeenCalledWith('get_plugin_v2_install_state', {
        publisher: 'kite-labs',
        pluginId: 'demo-pack',
      });

      invokeFlatCommandMock.mockResolvedValueOnce(sampleInstallState);
      await expect(
        getPluginV2InstallState({ publisher: 'kite-labs', pluginId: 'demo-pack' }),
      ).resolves.toEqual(sampleInstallState);
    });
  });
});
