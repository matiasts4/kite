import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  deleteModState,
  hydrateInstalledModsIntoRegistry,
  installModPack,
  listInstalledMods,
  listInstalledModsWithWarnings,
  listModCatalog,
  normalizeBackendModManifest,
  readInstalledModManifest,
  readModState,
  sideloadLocalModPack,
  uninstallModPack,
  writeModState,
} from './modCatalog';
import {
  listInstalledModsInRegistry,
  resetModRegistryForTests,
} from '../mods/modRegistry';

const fsSpecifier = ['node', 'fs'].join(':');
const pathSpecifier = ['node', 'path'].join(':');
const fs = (await import(/* @vite-ignore */ fsSpecifier)) as {
  readFileSync: (filePath: string, encoding: 'utf8') => string;
};
const path = (await import(/* @vite-ignore */ pathSpecifier)) as {
  resolve: (...segments: string[]) => string;
  join: (...segments: string[]) => string;
};

describe('modCatalog IPC + pack validation', () => {
  const invokeMock = vi.fn();

  beforeEach(() => {
    resetModRegistryForTests();
    invokeMock.mockReset();
    delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  });

  afterEach(() => {
    delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    vi.restoreAllMocks();
  });

  it('validates all ten curated first-party downloadable v2 Region Mod packs under template-packs/mods/', () => {
    const modsDir = path.resolve('template-packs', 'mods');
    const expectedIds = [
      'agent-trail',
      'approvals-triage',
      'focus-timer',
      'git-timeline',
      'kite-verse',
      'local-ports-watcher',
      'prompt-deck',
      'scratchpad',
      'scripts-runner',
      'swarm-mini-tree',
    ] as const;

    for (const id of expectedIds) {
      const rawText = fs.readFileSync(path.join(modsDir, id, 'mod.json'), 'utf8');
      const raw = JSON.parse(rawText);
      const manifest = normalizeBackendModManifest({
        id,
        manifest: raw,
        diskSizeBytes: rawText.length,
      });
      expect(manifest, `mod pack ${id} should validate cleanly`).not.toBeNull();
      expect(manifest?.id).toBe(id);
      expect(manifest?.runtimeKind).toBe('declarative');
    }
  });

  it('validates optional previewImageUrl, previewImages, and previewImageSha256 on mod manifests and rejects unsafe inputs', () => {
    const rawFocusTimer = JSON.parse(
      fs.readFileSync(path.resolve('template-packs', 'mods', 'focus-timer', 'mod.json'), 'utf8')
    );
    const validSha = 'b'.repeat(64);
    const valid = normalizeBackendModManifest({
      id: 'focus-timer',
      diskSizeBytes: 2048,
      manifest: {
        ...rawFocusTimer,
        previewImageUrl: 'previews/mods/focus-timer.webp',
        previewImages: {
          default: 'previews/mods/focus-timer.webp',
          'right-dock': 'previews/mods/focus-timer.webp',
          sidebar: 'previews/mods/focus-timer--sidebar.webp',
          'status-bar': 'https://cdn.kitecode.dev/v1/previews/mods/focus-timer--status-bar.webp',
          composer: 'previews/mods/focus-timer--composer.webp',
          context: 'previews/mods/focus-timer--context.webp',
        },
        previewImageSha256: validSha.toUpperCase(),
      },
    });
    expect(valid).not.toBeNull();
    expect(valid?.previewImageUrl).toBe('previews/mods/focus-timer.webp');
    expect(valid?.previewImages?.sidebar).toBe('previews/mods/focus-timer--sidebar.webp');
    expect(valid?.previewImages?.composer).toBe('previews/mods/focus-timer--composer.webp');
    expect(valid?.previewImages?.context).toBe('previews/mods/focus-timer--context.webp');
    expect(valid?.previewImageSha256).toBe(validSha);

    // Reject unknown variant key, traversal, javascript:, data:, untrusted host, and bad sha256.
    expect(
      normalizeBackendModManifest({
        id: 'focus-timer',
        diskSizeBytes: 2048,
        manifest: {
          ...rawFocusTimer,
          previewImages: { 'bad-region': 'previews/mods/focus-timer.webp' },
        },
      })
    ).toBeNull();

    for (const badRef of [
      '../escape.webp',
      'javascript:alert(1)',
      'data:image/webp;base64,AA==',
      'https://untrusted.example/mod.webp',
    ]) {
      expect(
        normalizeBackendModManifest({
          id: 'focus-timer',
          diskSizeBytes: 2048,
          manifest: {
            ...rawFocusTimer,
            previewImages: { default: badRef },
          },
        }),
        `expected ${badRef} to fail validation`
      ).toBeNull();
    }

    expect(
      normalizeBackendModManifest({
        id: 'focus-timer',
        diskSizeBytes: 2048,
        manifest: {
          ...rawFocusTimer,
          previewImageSha256: 'short',
        },
      })
    ).toBeNull();
  });

  it('returns safe offline fallback when not running inside Tauri runtime', async () => {
    const catalog = await listModCatalog();
    expect(catalog.offlineFallback).toBe(true);
    expect(catalog.entries).toEqual([]);

    const installed = await listInstalledMods();
    expect(installed).toEqual([]);

    const inventory = await listInstalledModsWithWarnings();
    expect(inventory).toEqual({ mods: [], warnings: [] });

    const state = await readModState('odd-tracker');
    expect(state).toEqual({
      modId: 'odd-tracker',
      workspaceId: null,
      values: {},
      updatedAtMs: 0,
    });

    const written = await writeModState('odd-tracker', { includeInternal: true }, 'ws-1');
    expect(written.modId).toBe('odd-tracker');
    expect(written.workspaceId).toBe('ws-1');
    expect(written.values).toEqual({ includeInternal: true });

    const deleted = await deleteModState('odd-tracker', 'ws-1');
    expect(deleted).toEqual({ modId: 'odd-tracker', workspaceId: 'ws-1', removed: false });
  });

  it('invokes the 5 flat Tauri commands and hydrates installed mods into ModRegistry', async () => {
    const rawSwarmTree = JSON.parse(
      fs.readFileSync(path.resolve('template-packs', 'mods', 'swarm-mini-tree', 'mod.json'), 'utf8')
    );

    (window as unknown as { __TAURI_INTERNALS__: { invoke: typeof invokeMock } }).__TAURI_INTERNALS__ = {
      invoke: invokeMock,
    };

    invokeMock.mockImplementation(async (cmd: string) => {
      switch (cmd) {
        case 'list_mod_catalog':
          return {
            sourceUrl: 'template-packs/dist/mods-catalog.json',
            fetchedAtMs: 1700000000000,
            entries: [],
            offlineFallback: false,
            warning: null,
          };
        case 'list_installed_mods':
          return [
            {
              id: 'swarm-mini-tree',
              name: 'Árbol de Subagentes',
              version: '2.0.0',
              description: 'Live active hierarchy.',
              category: 'telemetry',
              runtimeKind: 'declarative',
              iconName: 'layers',
              allowedRegions: ['status-bar', 'right-dock'],
              defaultRegion: 'right-dock',
              dataSources: ['agents'],
              tags: ['agents'],
              diskSizeBytes: 900,
              sha256: 'abc',
              installedAtMs: 1700000000123,
            },
          ];
        case 'read_installed_mod_manifest':
          return {
            id: 'swarm-mini-tree',
            manifest: rawSwarmTree,
            diskSizeBytes: 900,
          };
        case 'install_mod_pack':
          return { id: 'swarm-mini-tree' };
        case 'uninstall_mod_pack':
          return { id: 'swarm-mini-tree', removed: true };
        default:
          throw new Error(`Unexpected command ${cmd}`);
      }
    });

    await listModCatalog('https://templates.kitecode.dev/v1/mods-catalog.json');
    expect(invokeMock).toHaveBeenCalledWith(
      'list_mod_catalog',
      {
        catalogUrl: 'https://templates.kitecode.dev/v1/mods-catalog.json',
      },
      undefined
    );

    await installModPack('swarm-mini-tree');
    expect(invokeMock).toHaveBeenCalledWith(
      'install_mod_pack',
      {
        id: 'swarm-mini-tree',
        catalogUrl: null,
      },
      undefined
    );

    const manifestDto = await readInstalledModManifest('swarm-mini-tree');
    expect(manifestDto.id).toBe('swarm-mini-tree');

    const hydrated = await hydrateInstalledModsIntoRegistry();
    expect(hydrated.map((m) => m.id)).toEqual(['swarm-mini-tree']);
    expect(listInstalledModsInRegistry().map((m) => m.manifest.id)).toEqual(['swarm-mini-tree']);

    const uninstalled = await uninstallModPack('swarm-mini-tree');
    expect(uninstalled).toEqual({ id: 'swarm-mini-tree', removed: true });
  });

  it('invokes v2 mod state, warnings inventory, and local sideload flat IPC commands', async () => {
    (window as unknown as { __TAURI_INTERNALS__: { invoke: typeof invokeMock } }).__TAURI_INTERNALS__ = {
      invoke: invokeMock,
    };

    invokeMock.mockImplementation(async (cmd: string) => {
      switch (cmd) {
        case 'read_mod_state':
          return {
            modId: 'odd-tracker',
            workspaceId: 'ws-kite',
            values: { includeInternal: true },
            updatedAtMs: 1700000000200,
          };
        case 'write_mod_state':
          return {
            modId: 'odd-tracker',
            workspaceId: 'ws-kite',
            values: { includeInternal: false },
            updatedAtMs: 1700000000300,
          };
        case 'delete_mod_state':
          return {
            modId: 'odd-tracker',
            workspaceId: null,
            removed: true,
          };
        case 'list_installed_mods_with_warnings':
          return {
            mods: [],
            warnings: [{ dirName: 'broken-mod', reason: 'Invalid mod.json manifest' }],
          };
        case 'sideload_local_mod_pack':
          return {
            id: 'local-pulse',
            name: 'Local Pulse',
            version: '1.0.0',
            description: 'Sideloaded local mod.',
            category: 'telemetry',
            runtimeKind: 'declarative',
            iconName: 'activity',
            allowedRegions: ['sidebar.mod-dock', 'status-bar'],
            defaultRegion: 'sidebar.mod-dock',
            dataSources: ['git'],
            tags: ['local'],
            diskSizeBytes: 512,
            sha256: 'deadbeef',
            installedAtMs: 1700000000400,
          };
        default:
          throw new Error(`Unexpected command ${cmd}`);
      }
    });

    const readRes = await readModState('odd-tracker', 'ws-kite');
    expect(readRes.values).toEqual({ includeInternal: true });
    expect(invokeMock).toHaveBeenCalledWith(
      'read_mod_state',
      { modId: 'odd-tracker', workspaceId: 'ws-kite' },
      undefined
    );

    const writeRes = await writeModState('odd-tracker', { includeInternal: false }, 'ws-kite');
    expect(writeRes.values).toEqual({ includeInternal: false });
    expect(invokeMock).toHaveBeenCalledWith(
      'write_mod_state',
      { modId: 'odd-tracker', values: { includeInternal: false }, workspaceId: 'ws-kite' },
      undefined
    );

    const deleteRes = await deleteModState('odd-tracker');
    expect(deleteRes.removed).toBe(true);
    expect(invokeMock).toHaveBeenCalledWith(
      'delete_mod_state',
      { modId: 'odd-tracker', workspaceId: null },
      undefined
    );

    const invRes = await listInstalledModsWithWarnings();
    expect(invRes.warnings).toHaveLength(1);
    expect(invRes.warnings[0].dirName).toBe('broken-mod');
    expect(invokeMock).toHaveBeenCalledWith('list_installed_mods_with_warnings', {}, undefined);

    const sideloadRes = await sideloadLocalModPack('C:/dev/my-mod');
    expect(sideloadRes.id).toBe('local-pulse');
    expect(invokeMock).toHaveBeenCalledWith(
      'sideload_local_mod_pack',
      { folderPath: 'C:/dev/my-mod' },
      undefined
    );
  });
});
