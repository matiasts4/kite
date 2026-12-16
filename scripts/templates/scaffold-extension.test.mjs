import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { scaffoldExtension, validateSlug } from './scaffold-extension.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI_PATH = path.join(__dirname, 'scaffold-extension.mjs');

const tempDirs = [];
function makeTempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kite-scaffold-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('scaffold-extension CLI & generator', () => {
  it('rejects invalid slugs, reserved "default", and path traversal', () => {
    assert.throws(() => validateSlug('default'), /reserved/i);
    assert.throws(() => validateSlug('../escape'), /path traversal/i);
    assert.throws(() => validateSlug('foo/bar'), /path traversal/i);
    assert.throws(() => validateSlug('Invalid_Slug'), /must match/i);
    assert.throws(() => validateSlug(''), /required/i);
    assert.equal(validateSlug('my-instrument-1'), 'my-instrument-1');
  });

  it('scaffolds a schemaVersion 3 layout with surfaceTree, themeDefaults, options, and preview', () => {
    const outDir = makeTempDir();
    const res = scaffoldExtension({
      kind: 'layout',
      id: 'studio-focus',
      name: 'Studio Focus',
      outDir,
    });

    assert.equal(res.files.length, 1);
    const tplPath = path.join(outDir, 'studio-focus', 'template.json');
    assert.equal(fs.existsSync(tplPath), true);

    const tpl = JSON.parse(fs.readFileSync(tplPath, 'utf8'));
    assert.equal(tpl.schemaVersion, 3);
    assert.equal(tpl.id, 'studio-focus');
    assert.equal(tpl.layout.surfaceTree.kind, 'row');
    assert.ok(
      tpl.layout.surfaceTree.children.some(
        (c) => c.kind === 'surface' && c.surface === 'workspace'
      )
    );
    assert.equal(tpl.options.length, 2);
    assert.equal(tpl.themeDefaults.appearanceMode, 'dark');
    assert.ok(tpl.preview.wireframe);
  });

  it('scaffolds a schemaVersion 3 mod with overlay, paletteCommands, InstrumentPrimitives TSX, and test', () => {
    const outDir = makeTempDir();
    const res = scaffoldExtension({
      kind: 'mod',
      id: 'port-radar',
      name: 'Port Radar',
      outDir,
    });

    assert.equal(res.files.length, 3);
    const modDir = path.join(outDir, 'port-radar');
    const modJson = JSON.parse(fs.readFileSync(path.join(modDir, 'mod.json'), 'utf8'));
    assert.equal(modJson.schemaVersion, 3);
    assert.equal(modJson.overlay.kind, 'dialog');
    assert.equal(modJson.paletteCommands.length, 1);
    assert.equal(modJson.paletteCommands[0].intent.type, 'overlay.open');
    assert.ok(Array.isArray(modJson.configSchema));
    assert.ok(Array.isArray(modJson.dataSlices));

    const tsx = fs.readFileSync(path.join(modDir, 'PortRadarMod.tsx'), 'utf8');
    assert.match(tsx, /InstrumentShell/);
    assert.match(tsx, /InstrumentHeader/);
    assert.match(tsx, /export const PortRadarMod/);

    const testFile = fs.readFileSync(path.join(modDir, 'PortRadarMod.test.tsx'), 'utf8');
    assert.match(testFile, /describe\('PortRadarMod'/);
  });

  it('scaffolds a plugin with uiContributions, configSchema, sidecars, skills, and README.md', () => {
    const outDir = makeTempDir();
    const res = scaffoldExtension({
      kind: 'plugin',
      id: 'trace-viewer',
      name: 'Trace Viewer',
      outDir,
    });

    assert.equal(res.files.length, 2);
    const pluginDir = path.join(outDir, 'trace-viewer');
    const pluginJson = JSON.parse(fs.readFileSync(path.join(pluginDir, 'plugin.json'), 'utf8'));
    assert.equal(pluginJson.name, 'trace-viewer');
    assert.equal(pluginJson.uiContributions.length, 1);
    assert.equal(pluginJson.configSchema.length, 1);
    assert.equal(pluginJson.sidecars.length, 1);
    assert.equal(pluginJson.skills.length, 1);
    assert.equal(fs.existsSync(path.join(pluginDir, 'README.md')), true);
  });

  it('supports CLI execution with --dry-run without writing files to disk', () => {
    const outDir = makeTempDir();
    const run = spawnSync(
      process.execPath,
      [
        CLI_PATH,
        '--kind',
        'layout',
        '--id',
        'dry-layout',
        '--name',
        'Dry Layout',
        '--out',
        outDir,
        '--dry-run',
      ],
      { encoding: 'utf8', windowsHide: true }
    );

    assert.equal(run.status, 0, run.stderr);
    const output = JSON.parse(run.stdout);
    assert.equal(output.dryRun, true);
    assert.equal(fs.existsSync(path.join(outDir, 'dry-layout')), false);
  });
});
