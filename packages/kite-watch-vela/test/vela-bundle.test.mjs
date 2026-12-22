import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { describe, it } from 'node:test';
import { PACKAGE_ROOT } from '../scripts/pack-sprites.mjs';

const require = createRequire(import.meta.url);
const AdmZip = require('adm-zip');

const RELEASE_RPK = path.join(PACKAGE_ROOT, 'dist/dev.kite.mobile.release.0.2.0.rpk');

function evalVelaBundle(source, { appRequireImpl, aiotRecorder, sharedGlobal } = {}) {
  const transformed = source.replace(/^export default\s+/, 'module.exports = ');
  const requiredModules = [];
  const recordedNodes = [];
  const pushedUris = [];
  let backCount = 0;

  const appRequire = (modName) => {
    requiredModules.push(modName);
    if (typeof appRequireImpl === 'function') {
      return appRequireImpl(modName);
    }
    if (modName === '@app-module/system.router') {
      return {
        push(opts) {
          pushedUris.push(opts && opts.uri);
        },
        back() {
          backCount += 1;
        },
        replace(opts) {
          pushedUris.push(opts && opts.uri);
        },
      };
    }
    if (modName === '@app-module/system.interconnect') {
      return null;
    }
    throw new Error(`Unexpected $app_require$(${modName})`);
  };

  const evaluateOpts = (opts) => {
    if (!opts || typeof opts !== 'object') return {};
    const snapshot = {};
    for (const [k, v] of Object.entries(opts)) {
      if (k === 'events') {
        snapshot.events = v;
        continue;
      }
      snapshot[k] = typeof v === 'function' ? v() : v;
    }
    return snapshot;
  };

  const aiot = {
    __ce__: (tag, cfg, children) => {
      const evaluated = evaluateOpts(cfg?.__opts__);
      const node = {
        tag,
        opts: evaluated,
        children: Array.isArray(children) ? children : [],
      };
      recordedNodes.push(node);
      if (aiotRecorder) aiotRecorder.push(tag);
      return node;
    },
    __cf__: (cfg, factory) => {
      const list = typeof cfg?.__opts__?.exp === 'function' ? cfg.__opts__.exp() : [];
      if (Array.isArray(list)) {
        return list.map((item, idx) => factory(idx, item));
      }
      return [];
    },
    __ci__: (cfg, factory) => {
      const shown = typeof cfg?.__opts__?.shown === 'function' ? cfg.__opts__.shown() : false;
      return shown ? factory() : [];
    },
  };

  const timers = [];
  const gArg = sharedGlobal || {
    setTimeout: (fn, ms) => {
      const id = timers.length + 1;
      timers.push({ id, fn, ms, type: 'timeout', cleared: false });
      return id;
    },
    setInterval: (fn, ms) => {
      const id = timers.length + 1;
      timers.push({ id, fn, ms, type: 'interval', cleared: false });
      return id;
    },
    clearTimeout: (id) => {
      const t = timers.find((x) => x.id === id);
      if (t) t.cleared = true;
    },
    clearInterval: (id) => {
      const t = timers.find((x) => x.id === id);
      if (t) t.cleared = true;
    },
    $app_require$: appRequire,
  };
  gArg.$app_require$ = appRequire;

  const sandbox = {
    module: { exports: {} },
    $app_require$: appRequire,
    aiot,
    console,
    Date,
    Object,
    Array,
    Number,
    String,
    Boolean,
    Map,
    Set,
    Math,
    JSON,
    Symbol,
    Error,
    TypeError,
    RangeError,
    RegExp,
    parseInt,
    parseFloat,
    isNaN,
    isFinite,
  };

  vm.runInNewContext(transformed, sandbox);
  const entryFn = sandbox.module.exports;
  assert.equal(typeof entryFn, 'function', 'Vela bundle must export a default wrapper function');

  const appExports = {};
  const appEvaluate = {};
  entryFn(gArg, gArg, gArg, appExports, appEvaluate);

  return {
    appExports,
    requiredModules,
    recordedNodes,
    timers,
    sharedGlobal: gArg,
    pushedUris,
    getBackCount: () => backCount,
  };
}

describe('Compiled Xiaomi Vela .rpk runtime integrity', () => {
  it('contains zero raw CommonJS exports leaks or unbundled relative require() calls', () => {
    assert.ok(fs.existsSync(RELEASE_RPK), `Missing compiled release RPK: ${RELEASE_RPK}`);
    const zip = new AdmZip(RELEASE_RPK);

    const jsEntries = zip.getEntries().filter((e) => e.entryName.endsWith('.js'));
    assert.ok(jsEntries.length >= 6, `Expected >= 6 compiled JS entries, got ${jsEntries.length}`);

    for (const entry of jsEntries) {
      const code = entry.getData().toString('utf8');
      assert.equal(
        /Object\.defineProperty\(exports,/.test(code),
        false,
        `${entry.entryName} leaks undeclared "exports" (rspack ESM/CJS mismatch)`
      );
      assert.equal(
        /\brequire\(["']\.\.?\//.test(code),
        false,
        `${entry.entryName} leaves unbundled relative require() call`
      );
    }
  });

  it('uses canonical Watch S4 466x466 manifest fields and square 144x144 Pack sprites', () => {
    const zip = new AdmZip(RELEASE_RPK);
    const manifest = JSON.parse(zip.readAsText('manifest.json'));
    const watchManifest = JSON.parse(zip.readAsText('manifest-watch.json'));

    for (const [label, m] of [
      ['manifest.json', manifest],
      ['manifest-watch.json', watchManifest],
    ]) {
      assert.equal(m.package, 'dev.kite.mobile', `${label} package must match kite-mobile applicationId`);
      assert.ok(m.minPlatformVersion >= 1000, `${label} minPlatformVersion should be >= 1000`);
      assert.equal(m.config.designWidth, 466, `${label} designWidth must be 466 for Watch S4`);
      assert.deepEqual(m.deviceTypeList, ['watch'], `${label} deviceTypeList must be ["watch"]`);
      assert.equal(m.device, undefined, `${label} must not emit non-standard "device" key`);
      const featureNames = (m.features || []).map((f) => f.name).sort();
      assert.deepEqual(
        featureNames,
        ['system.interconnect', 'system.router'],
        `${label} should only declare features actually used by the watch app`
      );
    }

    const alphaSprite = zip.getEntry('common/sprites/alpha-waiting.png').getData();
    assert.equal(alphaSprite.readUInt32BE(16), 144, 'packed sprite width must be 144px single frame');
    assert.equal(alphaSprite.readUInt32BE(20), 144, 'packed sprite height must be 144px single frame');
  });

  it('executes compiled app.js, renders all 5 pages, and routes Chat/Mic/Call/Probe clicks in Vela VM', () => {
    const zip = new AdmZip(RELEASE_RPK);

    // 1. Evaluate app.js and invoke onCreate() + deferred connect timer
    const appCode = zip.readAsText('app.js');
    const appRun = evalVelaBundle(appCode);
    const appDef = appRun.appExports.default;
    assert.ok(appDef && typeof appDef === 'object', 'app.js must assign $app_exports$.default');
    assert.ok(appDef.manifest, 'app.js must attach manifest');
    assert.equal(typeof appDef.onCreate, 'function', 'app.js must define onCreate()');

    appDef.onCreate();
    for (const timer of appRun.timers) {
      if (timer.type === 'timeout' && !timer.cleared) {
        timer.fn();
      }
    }
    assert.ok(
      appRun.requiredModules.includes('@app-module/system.interconnect'),
      'app.js must resolve @app-module/system.interconnect via $app_require$ on Vela'
    );
    assert.ok(appDef.store, 'appDef.store must be initialized on $app.$def');
    assert.ok(appDef.transport, 'appDef.transport must be initialized on $app.$def');

    // 2. Evaluate, init, show, render template, and verify click handlers on all 5 pages
    const pageFiles = [
      'pages/index/index.js',
      'pages/chat/index.js',
      'pages/approvals/index.js',
      'pages/voice/index.js',
      'pages/smoke/index.js',
    ];

    for (const pageFile of pageFiles) {
      const code = zip.readAsText(pageFile);
      const pageRun = evalVelaBundle(code, { sharedGlobal: appRun.sharedGlobal });
      assert.equal(typeof pageRun.appExports.entry, 'function', `${pageFile} missing entry()`);

      const pageMod = {};
      pageRun.appExports.entry(pageMod);
      const pageDef = pageMod.default;
      assert.ok(pageDef, `${pageFile} entry() did not assign default`);
      assert.equal(typeof pageDef.template, 'function', `${pageFile} missing compiled template`);

      const vmInstance = {
        ...pageDef.data,
        $app: { $def: appDef },
      };
      for (const [k, v] of Object.entries(pageDef)) {
        if (typeof v === 'function' && k !== 'template') {
          vmInstance[k] = v.bind(vmInstance);
        }
      }

      if (typeof vmInstance.onInit === 'function') vmInstance.onInit();
      if (typeof vmInstance.onShow === 'function') vmInstance.onShow();

      const tree = pageDef.template(vmInstance);
      assert.ok(tree, `${pageFile} template returned empty tree`);
      assert.ok(
        pageRun.recordedNodes.length > 0,
        `${pageFile} template rendered zero Vela nodes`
      );

      // Verify Home button clicks actually route to /pages/chat, /pages/voice, /pages/smoke and cycle agents
      if (pageFile === 'pages/index/index.js') {
        const buttons = pageRun.recordedNodes.filter((n) => n.tag === 'input');
        const byValue = new Map(buttons.map((b) => [b.opts.value, b]));
        assert.ok(byValue.has('Chat'), 'Home must render Chat button');
        assert.ok(byValue.has('Mic'), 'Home must render Mic button');
        assert.ok(byValue.has('Call'), 'Home must render Call button');
        assert.ok(byValue.has('›'), 'Home must render next-agent button in multi-agent preview');

        const initialName = vmInstance.currentAgent.name;
        byValue.get('›').opts.events.click();
        assert.notEqual(vmInstance.currentAgent.name, initialName, 'Next button must cycle agent');

        byValue.get('Chat').opts.events.click();
        byValue.get('Mic').opts.events.click();
        byValue.get('Call').opts.events.click();
        vmInstance.openSmoke();
        assert.deepEqual(pageRun.pushedUris, [
          '/pages/chat',
          '/pages/voice',
          '/pages/voice',
          '/pages/smoke',
        ]);
      }

      if (typeof vmInstance.onHide === 'function') vmInstance.onHide();
      if (typeof vmInstance.onDestroy === 'function') vmInstance.onDestroy();
    }

    if (typeof appDef.onDestroy === 'function') appDef.onDestroy();
  });
});
