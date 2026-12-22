import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { describe, it } from 'node:test';
import {
  CANONICAL_FIGURES,
  CANONICAL_LIVE_STATES,
  MAX_ARGOS_BADGE_BYTES,
  MAX_TOTAL_ASSET_BYTES,
  PACKAGE_ROOT,
  packSprites,
} from '../scripts/pack-sprites.mjs';
import {
  HARD_RPK_CEILING_BYTES,
  buildRpk,
  parseZipArchive,
  validateVelaManifest,
} from '../scripts/build-rpk.mjs';

const require = createRequire(import.meta.url);

describe('Xiaomi Watch S4 packaging & manifest', () => {
  it('validates src/manifest.json for Watch S4 (M2425W1)', () => {
    const manifestPath = path.join(PACKAGE_ROOT, 'src/manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

    const res = validateVelaManifest(manifest, { requireAllPages: true });
    assert.equal(res.valid, true, res.errors.join('; '));
    assert.equal(manifest.package, 'dev.kite.mobile');
    assert.equal(manifest.config.designWidth, 466);
    assert.ok(manifest.minPlatformVersion >= 1000);
    assert.ok(manifest.deviceTypeList.includes('watch'));

    const featureNames = manifest.features.map((f) => f.name);
    assert.ok(featureNames.includes('system.interconnect'));
    assert.ok(manifest.router.pages['pages/index']);
    assert.ok(manifest.router.pages['pages/chat']);
    assert.ok(manifest.router.pages['pages/approvals']);
    assert.ok(manifest.router.pages['pages/voice']);
    assert.ok(manifest.router.pages['pages/smoke']);
  });

  it('rejects invalid manifests missing designWidth 466 or watch device type', () => {
    const bad = {
      package: 'com.kite.watch',
      name: 'Kite',
      minPlatformVersion: 100,
      deviceTypeList: ['phone'],
      config: { designWidth: 233 },
      features: [],
      router: { entry: 'pages/index', pages: {} },
    };
    const res = validateVelaManifest(bad);
    assert.equal(res.valid, false);
    assert.ok(res.errors.some((e) => e.includes('designWidth')));
    assert.ok(res.errors.some((e) => e.includes('watch')));
    assert.ok(res.errors.some((e) => e.includes('system.interconnect')));
    assert.ok(res.errors.some((e) => e.includes('minPlatformVersion')));
  });

  it('packs 49 base Pack sprites + compact argos-badge within 220 KB budget', async () => {
    const result = packSprites();
    assert.equal(result.baseSpriteCount, 49);
    assert.ok(result.totalBytes <= MAX_TOTAL_ASSET_BYTES);
    assert.equal(result.hasArgosBadge, true);
    assert.ok(result.argosBadgeBytes <= MAX_ARGOS_BADGE_BYTES);

    const spriteManifest = await import('../src/lib/spriteManifest.js');
    for (const fig of CANONICAL_FIGURES) {
      for (const state of CANONICAL_LIVE_STATES) {
        const p = spriteManifest.lookupSpritePath(fig, state);
        assert.ok(p.startsWith('/common/sprites/'), `bad path for ${fig}:${state}: ${p}`);
        const diskPath = path.join(PACKAGE_ROOT, 'src', p.slice(1));
        assert.ok(fs.existsSync(diskPath), `missing packed file: ${diskPath}`);
        const buf = fs.readFileSync(diskPath);
        assert.equal(buf.readUInt32BE(16), 144, `${p} must be 144px wide single frame`);
        assert.equal(buf.readUInt32BE(20), 144, `${p} must be 144px tall single frame`);
      }
    }
    assert.equal(
      spriteManifest.lookupSpritePath('scout', 'working'),
      '/common/sprites/arctic-working.png'
    );
    assert.equal(
      spriteManifest.lookupSpritePath('argos', 'needs_you'),
      '/common/sprites/coordinator-needs_you.png'
    );
    assert.equal(
      spriteManifest.ARGOS_BADGE_PATH,
      '/common/sprites/argos-badge.png'
    );
  });

  it('builds valid full & smoke .rpk ZIP archives strictly under 500 KB', () => {
    const buildManifest = buildRpk();

    const fullPath = path.join(PACKAGE_ROOT, 'dist', buildManifest.artifacts.full.file);
    const smokePath = path.join(PACKAGE_ROOT, 'dist', buildManifest.artifacts.smoke.file);

    const fullBuf = fs.readFileSync(fullPath);
    const smokeBuf = fs.readFileSync(smokePath);

    assert.ok(fullBuf.length < HARD_RPK_CEILING_BYTES, `full rpk too large: ${fullBuf.length}`);
    assert.ok(smokeBuf.length < HARD_RPK_CEILING_BYTES, `smoke rpk too large: ${smokeBuf.length}`);
    assert.equal(fullBuf.length, buildManifest.artifacts.full.bytes);
    assert.equal(smokeBuf.length, buildManifest.artifacts.smoke.bytes);

    // Parse & verify CRC32 + deflate/store integrity for every entry
    const fullEntries = parseZipArchive(fullBuf);
    const fullNames = new Set(fullEntries.map((e) => e.name));
    assert.ok(fullNames.has('manifest.json'));
    assert.ok(fullNames.has('app.ux'));
    assert.ok(fullNames.has('pages/index/index.ux'));
    assert.ok(fullNames.has('pages/chat/index.ux'));
    assert.ok(fullNames.has('pages/approvals/index.ux'));
    assert.ok(fullNames.has('pages/voice/index.ux'));
    assert.ok(fullNames.has('pages/smoke/index.ux'));
    assert.ok(fullNames.has('lib/protocol.js'));
    assert.ok(fullNames.has('lib/interconnect.js'));
    assert.ok(fullNames.has('lib/store.js'));
    assert.ok(fullNames.has('lib/spriteManifest.js'));

    const fullSprites = fullEntries.filter((e) =>
      e.name.startsWith('common/sprites/') && e.name.endsWith('.png')
    );
    assert.equal(fullSprites.length, 50); // 49 base + argos-badge.png

    // Smoke build launches directly into pages/smoke with 1 Pack sprite
    const smokeEntries = parseZipArchive(smokeBuf);
    const smokeManifestEntry = smokeEntries.find((e) => e.name === 'manifest.json');
    const smokeManifest = JSON.parse(smokeManifestEntry.data.toString('utf8'));
    assert.equal(smokeManifest.router.entry, 'pages/smoke');
    assert.deepEqual(Object.keys(smokeManifest.router.pages), ['pages/smoke']);

    const smokeSprites = smokeEntries.filter((e) =>
      e.name.startsWith('common/sprites/') && e.name.endsWith('.png')
    );
    assert.equal(smokeSprites.length, 1);
    assert.equal(smokeSprites[0].name, 'common/sprites/coordinator-working.png');

    // build-manifest.json persisted
    const manifestOut = JSON.parse(
      fs.readFileSync(path.join(PACKAGE_ROOT, 'dist/build-manifest.json'), 'utf8')
    );
    assert.equal(manifestOut.screen.designWidth, 466);
    assert.equal(manifestOut.spriteCount, 50);
  });

  it('enforces native 466x466 Watch S4 geometry and circular safe-zone padding on all pages', () => {
    for (const page of ['index', 'chat', 'approvals', 'voice', 'smoke']) {
      const content = fs.readFileSync(
        path.join(PACKAGE_ROOT, `src/pages/${page}/index.ux`),
        'utf8'
      );
      assert.ok(
        /\.screen\s*\{[^}]*width:\s*466px;[^}]*height:\s*466px;/s.test(content),
        `pages/${page} .screen must target native 466x466`
      );
      const match = content.match(/\.safe-zone\s*\{[^}]*padding:\s*(\d+)px/s);
      assert.ok(match, `pages/${page} missing .safe-zone padding`);
      const topPad = Number(match[1]);
      assert.ok(
        topPad >= 36,
        `pages/${page} safe-zone top padding ${topPad}px < 36px`
      );
    }
  });

  it('keeps v2 calm obsidian UI invariants across all watch pages', () => {
    const home = fs.readFileSync(path.join(PACKAGE_ROOT, 'src/pages/index/index.ux'), 'utf8');
    assert.ok(!home.includes('estop-chip'), 'home should not show screaming ESTOP chip');
    assert.ok(!home.includes('nav-arrow'), 'home should not regress to legacy side arrows');
    assert.ok(!home.includes('Hablar') && !home.includes('Llamar'), 'home uses English labels');
    assert.ok(home.includes('waiting'), 'home uses calm waiting indicator');
    assert.ok(home.includes('openChat'), 'home links to pages/chat');

    const chat = fs.readFileSync(path.join(PACKAGE_ROOT, 'src/pages/chat/index.ux'), 'utf8');
    assert.ok(chat.includes('<scroll'), 'chat uses scrollable container');
    assert.ok(chat.includes('scroll-track'), 'chat includes subtle scroll track cue');
    const assistantStyle = chat.match(/\.msg-text-assistant\s*\{[^}]*\}/s)?.[0] || '';
    const userStyle = chat.match(/\.msg-text-user\s*\{[^}]*\}/s)?.[0] || '';
    assert.ok(!assistantStyle.includes('lines: 1'), 'assistant messages must remain multi-line');
    assert.ok(!userStyle.includes('lines: 1'), 'user messages must remain multi-line');

    const approvals = fs.readFileSync(path.join(PACKAGE_ROOT, 'src/pages/approvals/index.ux'), 'utf8');
    assert.ok(approvals.includes('asks to run'), 'approvals shows requester context');
    assert.ok(approvals.includes('Hold for ESTOP'), 'approvals shows discreet idle ESTOP control');
    assert.ok(approvals.includes('Tap Confirm once more to allow'), 'approvals keeps 2-step hint');

    const voice = fs.readFileSync(path.join(PACKAGE_ROOT, 'src/pages/voice/index.ux'), 'utf8');
    assert.ok(voice.includes('Bluetooth audio'), 'voice shows calm audio subtitle');
    assert.ok(voice.includes('meter-bar'), 'voice shows monochrome meter bars');
  });

  it('Expo config plugin registers required Bluetooth/audio permissions and CallRedirectionService', () => {
    const plugin = require('../android-companion/plugins/withKiteWatchBridge.js');
    const mockManifest = {
      manifest: {
        'uses-permission': [],
        application: [{ service: [] }],
      },
    };
    plugin.ensurePermissions(mockManifest);
    plugin.ensurePermissions(mockManifest); // idempotent
    plugin.ensureCallRedirectionService(mockManifest);
    plugin.ensureCallRedirectionService(mockManifest); // idempotent

    const perms = mockManifest.manifest['uses-permission'].map(
      (p) => p.$['android:name']
    );
    for (const required of [
      'android.permission.BLUETOOTH_CONNECT',
      'android.permission.RECORD_AUDIO',
      'android.permission.MODIFY_AUDIO_SETTINGS',
      'android.permission.MANAGE_OWN_CALLS',
    ]) {
      assert.equal(perms.filter((p) => p === required).length, 1);
    }

    const services = mockManifest.manifest.application[0].service;
    assert.equal(services.length, 1);
    assert.equal(
      services[0].$['android:name'],
      'com.kite.mobile.watch.KiteWatchCallRedirectionService'
    );
  });
});
