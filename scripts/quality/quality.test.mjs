import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildPublicGitHubReleaseNotes,
  buildTauriBuildOverrideConfig,
  buildUpdaterManifest,
  extractReleaseBumpArg,
  formatSha256File,
  parseGitHubRepoSlug,
  parseReleaseChannelOptions,
  resolveCargoTargetDir,
  resolveTauriOverrideConfigPath,
  syncDirectoryExact,
  verifySignatureContent,
} from '../release-channel.mjs';
import {
  assertPublicSigningPolicy,
  buildSignToolArgs,
  parseAuthenticodeCheckOutput,
  resolveWindowsSigningConfig,
  verifyAuthenticodeSignature,
} from '../release-signing.mjs';
import {
  discoverReleaseScanTargets,
  parseMpCmdRunOutput,
  scanFilesWithDefender,
} from './verify-defender.mjs';
import { exportCdnBundle } from '../templates/export-cdn-bundle.mjs';
import { assertPreviewCoverage, computeLayoutStructuralSignature, computeSurfaceTreeSignature } from '../templates/layout-quality-checks.mjs';
import { assertValidSurfaceTree } from '../templates/build-template-catalog.mjs';
import { matchesAnyGlob, normalizeRelPath } from './git-diff-files.mjs';
import {
  extractRegisteredHandlers,
  extractRustCommandsFromSource,
  extractFrontendInvocationsFromSource,
  verifyIpcWorkspace,
} from './verify-ipc.mjs';
import { lintFileContent, verifyDesignWorkspace } from './verify-design.mjs';
import {
  planGateExecution,
  buildCargoStageCommands,
  buildVerifierHandoffMarkdown,
  computeGateVerdict,
  evaluateCargoWarningRatchet,
  extractE2eArtifactDirs,
  groupStagesForExecution,
  resolveAffectedVitestFiles,
} from './verify-gate.mjs';
import {
  auditCargoWorkspaceInvariants,
  auditVitestNodeDefaultInvariant,
  parseCargoWarningSummary,
} from './perf-hygiene-lint.mjs';
import { verifyTemplateBundle } from './verify-template-bundle.mjs';
import {
  parseE2eArgs,
  resolveE2eWorkerCount,
  runSpecsWithConcurrency,
} from '../e2e/run.mjs';
import {
  parseRustBundledSkills,
  parseRustTemplates,
  parseRustStarters,
  parseTsCatalog,
  auditAgentContracts,
  checkContractDiff,
  verifyAgentContractsWorkspace,
} from './verify-agent-contracts.mjs';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');

const CONFIG_PATH = path.resolve(import.meta.dirname, 'gate.config.json');
const GATE_CONFIG = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));

function createTempRepo(fileMap) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kite-quality-test-'));
  for (const [rel, content] of Object.entries(fileMap)) {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
  }
  return root;
}

test('matchesAnyGlob handles **, *, and {ext} brace alternations', () => {
  assert.equal(matchesAnyGlob('src/components/views/agents/Tab.tsx', ['src/components/views/**/*.tsx']), true);
  assert.equal(matchesAnyGlob('src/components/views/agents/Tab.css', ['src/**/*.{ts,tsx,css}']), true);
  assert.equal(matchesAnyGlob('src/motion/animate/demo.css', ['src/motion/animate/**']), true);
  assert.equal(matchesAnyGlob('src/components/views/chat/Chat.tsx', ['src/motion/animate/**']), false);
  assert.equal(normalizeRelPath('src\\components\\ui\\Button.tsx', process.cwd()), 'src/components/ui/Button.tsx');
});

test('verify-ipc extracts generate_handler![] entries including module paths and ignores comments', () => {
  const mainRs = `
    fn main() {
      builder
        .invoke_handler(tauri::generate_handler![
          bootstrap,
          // commented_out_cmd,
          agent_playbooks::run_agent_playbook,
          voice_audio::call_receipts::voice_call_receipt_save,
        ]);
    }
  `;
  const handlers = extractRegisteredHandlers(mainRs);
  assert.deepEqual([...handlers].sort(), [
    'bootstrap',
    'run_agent_playbook',
    'voice_call_receipt_save',
  ]);
});

test('verify-ipc extracts #[tauri::command] metadata including request wrapper and flat args', () => {
  const rustSrc = `
    #[tauri::command]
    pub async fn list_items(request: Option<serde_json::Value>) -> Value { Value::Null }

    #[tauri::command(rename_all = "snake_case")]
    pub fn rename_item(app: tauri::AppHandle, item_id: String) -> Result<(), String> { Ok(()) }

    #[tauri::command]
    pub fn zero_arg_ping() -> bool { true }
  `;
  const cmds = extractRustCommandsFromSource(rustSrc, 'src-tauri/src/sample.rs');
  assert.equal(cmds.length, 3);
  assert.equal(cmds[0].name, 'list_items');
  assert.equal(cmds[0].expectsRequestWrapper, true);
  assert.equal(cmds[0].hasNonInjectedParams, true);

  assert.equal(cmds[1].name, 'rename_item');
  assert.equal(cmds[1].expectsRequestWrapper, false);
  assert.equal(cmds[1].hasNonInjectedParams, true);

  assert.equal(cmds[2].name, 'zero_arg_ping');
  assert.equal(cmds[2].hasNonInjectedParams, false);
});

test('verify-ipc catches missing/unregistered commands and wrapper mismatches in fixture workspace', () => {
  const root = createTempRepo({
    'src-tauri/src/main.rs': `
      fn main() {
        builder.invoke_handler(tauri::generate_handler![
          list_items,
          flat_ping,
        ]);
      }
    `,
    'src-tauri/src/cmds.rs': `
      #[tauri::command]
      pub fn list_items(request: Value) -> Value { request }

      #[tauri::command]
      pub fn flat_ping(item_id: String) -> String { item_id }

      #[tauri::command]
      pub fn unregistered_secret() -> bool { true }
    `,
    'src/app.ts': `
      import { invoke } from '@tauri-apps/api/core';
      import { invokeCommand } from './lib/ipc';
      export async function run() {
        await invokeCommand('list_items', { id: 1 });
        await invoke('list_items', { id: 1 });
        await invokeCommand('flat_ping', { item_id: 'a' });
        await invoke('unregistered_secret');
        await invoke('does_not_exist');
        await invoke('plugin:event|listen', {});
      }
    `,
  });

  try {
    // With default gate.config.json (payloadCheckSeverity: 'error'), wrapper mismatches are hard errors.
    const strictResult = verifyIpcWorkspace(root, { ...GATE_CONFIG.ipc, legacyBaseline: [] });
    const strictCodes = strictResult.errors.map((e) => `${e.command}:${e.code}`).sort();
    assert.deepEqual(strictCodes, [
      'does_not_exist:command-not-found',
      'flat_ping:unexpected-request-wrapper',
      'list_items:missing-request-wrapper',
      'unregistered_secret:command-not-registered',
    ]);

    // With payloadCheckSeverity: 'warn', wrapper mismatches route to warnings while missing commands stay errors.
    const warnResult = verifyIpcWorkspace(root, {
      ...GATE_CONFIG.ipc,
      payloadCheckSeverity: 'warn',
      legacyBaseline: [],
    });
    assert.deepEqual(warnResult.errors.map((e) => e.command).sort(), ['does_not_exist', 'unregistered_secret']);
    const warningTypes = warnResult.warnings.map((w) => `${w.command}:${w.code}`).sort();
    assert.ok(warningTypes.includes('list_items:missing-request-wrapper'));
    assert.ok(warningTypes.includes('flat_ping:unexpected-request-wrapper'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('verify-ipc ignores string literals inside comments and extracts multiline generic invoke calls', () => {
  const tsSrc = `
    // invoke('commented_command')
    /* invokeCommand('block_comment_command') */
    export async function go() {
      return await invoke<{
        entries: string[];
      }>(
        'list_agent_audit_log',
        { request: { agentId: 'a1' } }
      );
    }
  `;
  const calls = extractFrontendInvocationsFromSource(tsSrc, 'src/demo.ts', ['invoke', 'invokeCommand']);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, 'list_agent_audit_log');
  assert.equal(calls[0].caller, 'invoke');
  assert.equal(calls[0].hasRequestKey, true);
});

test('verify-ipc handles Rust lifetimes before #[tauri::command] and hybrid Option<Value> request commands', () => {
  const rustSrc = `
    fn helper<'a>(input: &'a str) -> &'static str {
      let _ch = '\\n';
      let _raw = r#"not // a comment"#;
      let _ = input;
      "ok"
    }

    #[allow(non_snake_case)]
    #[tauri::command]
    pub async fn get_plugin_config(
      app: tauri::AppHandle,
      request: Option<Value>,
      plugin_id: Option<String>,
    ) -> Result<Value, String> { Ok(Value::Null) }

    #[tauri::command]
    pub fn start_agent_install(request: Option<Value>) -> Value { Value::Null }
  `;
  const cmds = extractRustCommandsFromSource(rustSrc, 'src-tauri/src/sample.rs');
  assert.deepEqual(cmds.map((c) => c.name), ['get_plugin_config', 'start_agent_install']);
  assert.equal(cmds[0].acceptsRequestWrapper, true);
  assert.equal(cmds[1].expectsRequestWrapper, true);
});

test('verify-ipc honors legacyBaseline ratchet and detects stale entries', () => {
  const root = createTempRepo({
    'src-tauri/src/main.rs': `fn main() { builder.invoke_handler(tauri::generate_handler![good_cmd]); }`,
    'src-tauri/src/cmds.rs': `#[tauri::command]\npub fn good_cmd() -> bool { true }`,
    'src/app.ts': `
      import { invoke } from '@tauri-apps/api/core';
      export async function run() {
        await invoke('good_cmd');
        await invoke('legacy_broken');
        await invoke('brand_new_broken');
      }
    `,
  });

  try {
    const cfg = {
      ...GATE_CONFIG.ipc,
      legacyBaseline: [
        { file: 'src/app.ts', command: 'legacy_broken', reason: 'known legacy' },
        { file: 'src/app.ts', command: 'good_cmd', reason: 'already fixed' },
      ],
    };
    const withBaseline = verifyIpcWorkspace(root, cfg);
    assert.deepEqual(withBaseline.errors.map((e) => e.command), ['brand_new_broken']);
    assert.deepEqual(withBaseline.baselinedErrors.map((e) => e.command), ['legacy_broken']);
    assert.deepEqual(withBaseline.staleBaselineEntries.map((e) => e.command), ['good_cmd']);

    const withoutBaseline = verifyIpcWorkspace(root, cfg, { ignoreBaseline: true });
    assert.deepEqual(withoutBaseline.errors.map((e) => e.command).sort(), ['brand_new_broken', 'legacy_broken']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('verify-design catches arbitrary CSS radius, raw select, silent IPC catch, and honors escape hatches', () => {
  const badCss = `
    .card {
      border-radius: 7px;
      color: #ff00aa;
    }
    .nested::before {
      border-radius: calc(var(--control-radius) - 1px);
    }
    .allowed-one {
      border-radius: 10px; /* kite-design-ok: matches native macOS bezel */
    }
  `;
  const cssFindings = lintFileContent('src/components/views/demo/demo.css', badCss, GATE_CONFIG.design, { isAdded: false });
  assert.ok(cssFindings.some((f) => f.ruleId === 'no-arbitrary-css-radius' && f.line === 3));
  assert.ok(cssFindings.some((f) => f.ruleId === 'no-hardcoded-hex-colors' && f.line === 4));
  // Optical nesting calc(...) and escaped line must NOT trigger
  assert.equal(cssFindings.some((f) => f.line === 7), false);
  assert.equal(cssFindings.some((f) => f.line === 10), false);

  const badTsx = `
    import { invoke } from '@tauri-apps/api/core';
    export function BadView() {
      async function load() {
        try {
          await invoke('list_items', { request: {} });
        } catch {
          // ignored
        }
      }
      return (
        <div className="rounded-[7px]" style={{ borderRadius: 10, '--dynamic-col': '1fr' }}>
          <select aria-label="Pick"><option>A</option></select>
        </div>
      );
    }
  `;
  const tsxFindings = lintFileContent('src/components/views/demo/BadView.tsx', badTsx, GATE_CONFIG.design, { isAdded: false });
  assert.ok(tsxFindings.some((f) => f.ruleId === 'no-silent-ipc-catch'));
  assert.ok(tsxFindings.some((f) => f.ruleId === 'no-tailwind-arbitrary-radius'));
  assert.ok(tsxFindings.some((f) => f.ruleId === 'no-raw-html-select'));
  assert.ok(tsxFindings.some((f) => f.ruleId === 'no-static-inline-style'));
});

test('verify-design validates escape-hatch reasons, rejects expired/invalid dates, and tracks active escapes', () => {
  const css = [
    '.valid-dated { border-radius: 10px; /* kite-design-ok: matches host bezel expires=2027-06-01 */ }',
    '.expired { border-radius: 10px; /* kite-design-ok: temporary legacy bezel expires=2025-01-15 */ }',
    '.bad-date { border-radius: 10px; /* kite-design-ok: temporary legacy bezel expires=2027-99-99 */ }',
    '.missing-reason { border-radius: 10px; /* kite-design-ok: expires=2027-06-01 */ }',
    '.trivial-reason { border-radius: 10px; /* kite-design-ok: ok */ }',
  ].join('\n');

  const findings = lintFileContent('src/components/views/demo/escapes.css', css, GATE_CONFIG.design, {
    isAdded: false,
    now: '2026-12-04',
  });

  // Line 1: valid reason + future expiry -> honored (no finding)
  assert.equal(findings.some((f) => f.line === 1), false);
  // Line 2: expired escape -> blocking expired-design-escape error
  assert.ok(findings.some((f) => f.line === 2 && f.ruleId === 'expired-design-escape' && f.severity === 'error'));
  // Line 3: invalid expiry date -> blocking invalid-design-escape error
  assert.ok(findings.some((f) => f.line === 3 && f.ruleId === 'invalid-design-escape' && f.severity === 'error'));
  // Lines 4 & 5: missing or trivial reason -> does NOT suppress the underlying violation
  assert.ok(findings.some((f) => f.line === 4 && f.ruleId === 'no-arbitrary-css-radius'));
  assert.ok(findings.some((f) => f.line === 5 && f.ruleId === 'no-arbitrary-css-radius'));

  const root = createTempRepo({
    'src/components/views/demo/tracked.css':
      '.ok { border-radius: 10px; /* kite-design-ok: matches host bezel expires=2027-06-01 */ }\n',
  });
  try {
    const res = verifyDesignWorkspace(root, GATE_CONFIG.design, {
      files: ['src/components/views/demo/tracked.css'],
      now: '2026-12-04',
    });
    assert.equal(res.errors.length, 0);
    assert.equal(res.escapeHatches.length, 1);
    assert.equal(res.escapeHatches[0].ruleId, 'no-arbitrary-css-radius');
    assert.equal(res.escapeHatches[0].expires, '2027-06-01');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('verify-design enforces max-file-lines ratchet across TS/CSS/Rust/scripts and skips excluded files', () => {
  const lines760 = Array.from({ length: 760 }, (_, i) => `export const x${i} = ${i};`).join('\n');
  const warnFindings = lintFileContent('src/components/views/demo/Warn.ts', lines760, GATE_CONFIG.design, { isAdded: false });
  assert.equal(warnFindings.some((f) => f.ruleId === 'max-file-lines' && f.severity === 'warn'), true);

  const lines1001Ts = Array.from({ length: 1001 }, (_, i) => `export const x${i} = ${i};`).join('\n');
  const errTs = lintFileContent('src/components/views/demo/TooBig.ts', lines1001Ts, GATE_CONFIG.design, { isAdded: false });
  const errTsFinding = errTs.find((f) => f.ruleId === 'max-file-lines');
  assert.equal(errTsFinding?.severity, 'error');
  assert.ok(errTsFinding?.fixHint?.includes('Decompose into cohesive submodules'));

  const lines1001Css = Array.from({ length: 1001 }, (_, i) => `.c${i} { opacity: 1; }`).join('\n');
  const errCss = lintFileContent('src/components/views/demo/TooBig.css', lines1001Css, GATE_CONFIG.design, { isAdded: false });
  assert.equal(errCss.some((f) => f.ruleId === 'max-file-lines' && f.severity === 'error'), true);

  const lines1001Rs = Array.from({ length: 1001 }, (_, i) => `pub const X${i}: usize = ${i};`).join('\n');
  const errRs = lintFileContent('src-tauri/src/demo/too_big.rs', lines1001Rs, GATE_CONFIG.design, { isAdded: false });
  assert.equal(errRs.some((f) => f.ruleId === 'max-file-lines' && f.severity === 'error'), true);

  // Excluded test files > 1000 lines must pass
  assert.equal(
    lintFileContent('src-tauri/src/demo/foo_tests.rs', lines1001Rs, GATE_CONFIG.design).some((f) => f.ruleId === 'max-file-lines'),
    false,
  );
  assert.equal(
    lintFileContent('src-tauri/src/demo/tests.rs', lines1001Rs, GATE_CONFIG.design).some((f) => f.ruleId === 'max-file-lines'),
    false,
  );
  assert.equal(
    lintFileContent('src/components/views/demo/TooBig.test.tsx', lines1001Ts, GATE_CONFIG.design).some((f) => f.ruleId === 'max-file-lines'),
    false,
  );

  // Legacy baseline ratchet: <= baseline passes, baseline + 1 errors, <= 1000 emits graduation warning
  const maxFileRule = GATE_CONFIG.design.rules.find((r) => r.id === 'max-file-lines');
  const customDesign = {
    ...GATE_CONFIG.design,
    rules: [
      {
        ...maxFileRule,
        legacyFileLineBaselines: {
          'src/components/views/demo/LegacyMega.ts': 1200,
        },
      },
    ],
  };
  const atBaseline = Array.from({ length: 1200 }, (_, i) => `export const x${i} = ${i};`).join('\n');
  assert.equal(lintFileContent('src/components/views/demo/LegacyMega.ts', atBaseline, customDesign).length, 0);

  const overBaseline = Array.from({ length: 1201 }, (_, i) => `export const x${i} = ${i};`).join('\n');
  const ratchetErr = lintFileContent('src/components/views/demo/LegacyMega.ts', overBaseline, customDesign);
  assert.equal(ratchetErr.length, 1);
  assert.equal(ratchetErr[0].severity, 'error');
  assert.ok(ratchetErr[0].message.includes('grew from 1200 to 1201'));

  const graduated = Array.from({ length: 1000 }, (_, i) => `export const x${i} = ${i};`).join('\n');
  const gradWarn = lintFileContent('src/components/views/demo/LegacyMega.ts', graduated, customDesign);
  assert.equal(gradWarn.length, 1);
  assert.equal(gradWarn[0].severity, 'warn');
  assert.ok(gradWarn[0].message.includes('Graduated to <= 1000 lines'));

  // Backwards compatibility: custom rule with onlyAddedFiles: true still skips non-added files
  const legacyAddedConfig = {
    excludePaths: [],
    rules: [
      {
        id: 'max-new-file-lines',
        enabled: true,
        severity: 'warn',
        onlyAddedFiles: true,
        include: ['src/**/*.ts'],
        warnLines: 600,
        errorLines: 1000,
        message: 'Legacy added-only rule.',
      },
    ],
  };
  assert.equal(lintFileContent('src/demo.ts', lines760, legacyAddedConfig, { isAdded: false }).length, 0);
  assert.equal(lintFileContent('src/demo.ts', lines760, legacyAddedConfig, { isAdded: true }).length, 1);

  const root = createTempRepo({
    'src/visual-language.css': '.x { border-radius: 7px; color: #112233; }\n',
    'src/components/views/clean/ok.css': '.x { border-radius: var(--control-radius); }\n',
  });
  try {
    const res = verifyDesignWorkspace(root, GATE_CONFIG.design, {
      files: ['src/visual-language.css', 'src/components/views/clean/ok.css'],
    });
    assert.equal(res.errors.length, 0);
    assert.equal(res.warnings.length, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('verify-gate routes changed areas to Vitest, Cargo, E2E specs, and flags Rust rebuild + visual review', () => {
  const plan = planGateExecution(
    GATE_CONFIG,
    ['src/components/views/chat/ChatComposer.tsx', 'src-tauri/src/voice_realtime.rs'],
    { profile: 'standard' },
  );

  assert.equal(plan.needsRustRebuild, true);
  assert.equal(plan.needsVisualReview, true);
  assert.ok(plan.matchedAreas.includes('chat-and-thread'));
  assert.ok(plan.matchedAreas.includes('voice-and-argos'));
  assert.ok(plan.vitestPaths.includes('src/components/views/chat'));
  assert.ok(plan.cargoFilters.includes('--bin kite-code voice_realtime'));
  assert.ok(plan.e2eSpecs.includes('thread-streaming'));
  assert.ok(plan.e2eSpecs.includes('voice-mode'));
});

test('verify-gate handoff markdown exposes INCOMPLETE verdict when E2E is skipped and lists screenshots', () => {
  const md = buildVerifierHandoffMarkdown({
    timestamp: '2026-11-25T10-00-00Z',
    profile: 'standard',
    verdict: 'INCOMPLETE',
    reason: 'Desktop CDP E2E skipped (--skip-e2e); cannot approve ODD closeout.',
    changedFiles: ['src/components/views/agents/AgentAuditTab.tsx'],
    matchedAreas: ['agents-and-routines'],
    needsVisualReview: true,
    stages: [
      { id: 'ipc', status: 'passed', durationMs: 120, summary: '0 errors' },
      { id: 'e2e', status: 'skipped', durationMs: 0, summary: 'Skipped via --skip-e2e' },
    ],
    screenshots: ['test-results/e2e/run-1/UI-LAYOUT-01/01-standard-closed-dock-1366x840.png'],
  });

  assert.ok(md.includes('INCOMPLETE'));
  assert.ok(md.includes('cannot approve ODD closeout'));
  assert.ok(md.includes('01-standard-closed-dock-1366x840.png'));
});

test('verify-ipc honors payloadCheckSeverity=error and JSX apostrophes do not blind comment stripping', () => {
  const root = createTempRepo({
    'src-tauri/src/main.rs': `fn main() { builder.invoke_handler(tauri::generate_handler![flat_cmd]); }`,
    'src-tauri/src/cmds.rs': `#[tauri::command]\npub fn flat_cmd(id: String) -> String { id }`,
    'src/View.tsx': `
      import { invokeCommand } from './lib/ipc';
      export function View() {
        // invoke('should_stay_ignored')
        const el = <p>It's working</p>;
        // invoke('still_ignored_after_apostrophe')
        void invokeCommand('flat_cmd', { id: 'x' });
        return el;
      }
    `,
  });

  try {
    const res = verifyIpcWorkspace(root, { ...GATE_CONFIG.ipc, payloadCheckSeverity: 'error', legacyBaseline: [] });
    assert.deepEqual(res.errors.map((e) => e.code), ['unexpected-request-wrapper']);
    assert.equal(res.warnings.length, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('verify-ipc validates invokeFlatCommand symmetrically against flat and request-wrapped Rust commands', () => {
  const root = createTempRepo({
    'src-tauri/src/main.rs': `fn main() { builder.invoke_handler(tauri::generate_handler![flat_cmd, wrapped_cmd]); }`,
    'src-tauri/src/cmds.rs': `
      #[tauri::command]
      pub fn flat_cmd(id: String) -> String { id }
      #[tauri::command]
      pub fn wrapped_cmd(request: Value) -> Value { request }
    `,
    'src/App.ts': `
      import { invokeFlatCommand, invokeCommand } from './lib/ipc';
      export async function run() {
        await invokeFlatCommand('flat_cmd', { id: 'ok' });
        await invokeCommand('wrapped_cmd', { id: 'ok' });
        await invokeFlatCommand('wrapped_cmd', { id: 'bad' });
      }
    `,
  });

  try {
    const res = verifyIpcWorkspace(root, { ...GATE_CONFIG.ipc, payloadCheckSeverity: 'error', legacyBaseline: [] });
    assert.deepEqual(res.errors.map((e) => `${e.command}:${e.code}`), ['wrapped_cmd:missing-request-wrapper']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('verify-gate computeGateVerdict enforces exit codes for FAILED, INCOMPLETE, FAST_ONLY, and PASS', () => {
  assert.equal(computeGateVerdict({ anyFailed: true }).exitCode, 1);
  assert.equal(computeGateVerdict({ anyFailed: false, incompleteReason: 'E2E skipped', allowIncomplete: false }).exitCode, 2);
  assert.equal(computeGateVerdict({ anyFailed: false, incompleteReason: 'E2E skipped', allowIncomplete: true }).exitCode, 0);
  const fast = computeGateVerdict({ anyFailed: false, profile: 'fast', needsVisualReview: true });
  assert.equal(fast.verdict, 'FAST_ONLY');
  assert.equal(fast.exitCode, 0);
  const pass = computeGateVerdict({ anyFailed: false, profile: 'standard', needsVisualReview: false });
  assert.equal(pass.verdict, 'PASS');
  assert.equal(pass.exitCode, 0);
});

test('verify-gate excludes test-only files from E2E and visual review while still running their Vitest paths', () => {
  const plan = planGateExecution(
    GATE_CONFIG,
    [
      'src/lib/themeCustomizations.ts',
      'src/lib/themeCustomizations.test.ts',
      'src/components/views/settings/CustomizationsTab.test.tsx',
    ],
    { profile: 'standard' },
  );

  assert.equal(plan.needsVisualReview, false);
  assert.deepEqual(plan.e2eSpecs, []);
  assert.equal(plan.visualReviewMode, 'none');
  assert.ok(plan.vitestPaths.includes('src/components/views/settings'));
  assert.ok(plan.vitestPaths.includes('src/lib/themeCustomizations.test.ts'));
});

test('verify-gate decoupled areas and excludePatterns prevent cross-area E2E explosion', () => {
  const voiceCssPlan = planGateExecution(
    GATE_CONFIG,
    ['src/components/views/settings/argos/VoicePickerModal.css'],
    { profile: 'standard' },
  );
  assert.deepEqual(voiceCssPlan.matchedAreas, ['voice-and-argos']);
  assert.deepEqual(voiceCssPlan.e2eSpecs, ['voice-mode']);

  const settingsPlan = planGateExecution(
    GATE_CONFIG,
    ['src/components/views/settings/CustomizationsTab.tsx'],
    { profile: 'standard' },
  );
  assert.deepEqual(settingsPlan.matchedAreas, ['settings']);
  assert.deepEqual(settingsPlan.e2eSpecs, ['settings-tasks']);

  const uiKitPlan = planGateExecution(
    GATE_CONFIG,
    ['src/components/ui/Button.tsx'],
    { profile: 'standard' },
  );
  assert.deepEqual(uiKitPlan.matchedAreas, ['ui-primitives']);
  assert.deepEqual(uiKitPlan.e2eSpecs, ['ui-kit']);
});

test('verify-gate supports Tier 1 micro, Tier 2 scoped --spec, and Tier 3 large modes', () => {
  const microPlan = planGateExecution(
    GATE_CONFIG,
    ['src/components/views/settings/CustomizationsTab.tsx'],
    { tier: 'micro' },
  );
  assert.equal(microPlan.profile, 'fast');
  assert.equal(microPlan.tier, 'micro');
  assert.deepEqual(microPlan.e2eSpecs, []);
  assert.equal(microPlan.needsVisualReview, false);
  assert.equal(microPlan.visualReviewMode, 'none');

  assert.deepEqual(
    computeGateVerdict({ anyFailed: false, profile: 'fast', tier: 'micro', needsVisualReview: false }),
    { verdict: 'PASS', reason: 'Tier 1 (micro) verified without Desktop CDP E2E.', exitCode: 0 },
  );
  assert.deepEqual(
    computeGateVerdict({ anyFailed: false, profile: 'fast', tier: 'micro', needsVisualReview: true }),
    { verdict: 'PASS', reason: 'Tier 1 (micro) verified without Desktop CDP E2E.', exitCode: 0 },
  );

  const scopedPlan = planGateExecution(
    GATE_CONFIG,
    ['src/components/views/chat/ChatComposer.tsx'],
    { tier: 'scoped', specs: ['thread-streaming'] },
  );
  assert.equal(scopedPlan.tier, 'scoped');
  assert.deepEqual(scopedPlan.e2eSpecs, ['thread-streaming']);
  assert.equal(scopedPlan.needsVisualReview, true);
  assert.equal(scopedPlan.visualReviewMode, 'inline');

  const largePlan = planGateExecution(
    GATE_CONFIG,
    ['src/components/views/chat/ChatComposer.tsx'],
    { tier: 'large' },
  );
  assert.equal(largePlan.tier, 'large');
  assert.equal(largePlan.visualReviewMode, 'independent-verifier');

  const implicitScopedPlan = planGateExecution(
    GATE_CONFIG,
    ['src/components/views/chat/ChatComposer.tsx'],
    { specs: ['thread-streaming'] },
  );
  assert.equal(implicitScopedPlan.tier, 'scoped');
  assert.equal(implicitScopedPlan.visualReviewMode, 'inline');
});

test('verify-gate extractE2eArtifactDirs isolates directories from current E2E stdout/stderr', () => {
  const repoRoot = path.resolve(os.tmpdir(), 'kite-e2e-scope-test');
  const dirA = path.join(repoRoot, 'test-results', 'e2e', 'run-A', 'SETTINGS-TASKS-01');
  const dirB = path.join(repoRoot, 'test-results', 'e2e', 'run-A', 'CODE-DIFFS-01');
  const output = [
    `[PASS] SETTINGS-TASKS-01 (1200ms) — artifacts: ${dirA}`,
    `[FAIL] CODE-DIFFS-01 (900ms): layout error`,
    `  Logs & artifacts: ${dirB}`,
    `[PASS] SETTINGS-TASKS-01 (1200ms) — artifacts: ${dirA}`,
  ].join('\n');

  assert.deepEqual(extractE2eArtifactDirs(output, repoRoot), [
    'test-results/e2e/run-A/SETTINGS-TASKS-01',
    'test-results/e2e/run-A/CODE-DIFFS-01',
  ]);
});

test('verify-gate handoff markdown differentiates Tier 2 inline review from Tier 3 independent verifier', () => {
  const inlineMd = buildVerifierHandoffMarkdown({
    timestamp: '2026-11-25T12-00-00Z',
    profile: 'standard',
    tier: 'scoped',
    visualReviewMode: 'inline',
    verdict: 'PASS',
    changedFiles: ['src/components/views/settings/CustomizationsTab.tsx'],
    matchedAreas: ['settings'],
    needsVisualReview: true,
    stages: [{ id: 'e2e', status: 'passed', durationMs: 25000, summary: '1/1 passed' }],
    screenshots: ['test-results/e2e/run-1/SETTINGS-TASKS-01/02-settings-customizations-1366x840.png'],
  });
  assert.ok(inlineMd.includes('Scoped Inline Visual Check (Tier 2)'));
  assert.equal(inlineMd.includes('## Independent Verifier Contract'), false);

  const verifierMd = buildVerifierHandoffMarkdown({
    timestamp: '2026-11-25T12-00-00Z',
    profile: 'standard',
    tier: 'large',
    visualReviewMode: 'independent-verifier',
    verdict: 'PASS',
    changedFiles: ['src/components/views/chat/ChatComposer.tsx'],
    matchedAreas: ['chat-and-thread'],
    needsVisualReview: true,
    stages: [{ id: 'e2e', status: 'passed', durationMs: 40000, summary: '2/2 passed' }],
    screenshots: ['test-results/e2e/run-1/UI-LAYOUT-01/01-standard-closed-dock-1366x840.png'],
  });
  assert.ok(verifierMd.includes('## Independent Verifier Contract'));
});

test('verify-design blocks raw Rust Command::new without CREATE_NO_WINDOW while allowing hidden helpers and cfg(not(windows))', () => {
  const rustSrc = `
    use std::process::Command;

    pub fn bad_prod() {
        let _ = Command::new("git").args(["status"]).output();
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        #[test]
        fn bad_test_spawn() {
            let _ = std::process::Command::new("cmd").args(["/C", "echo hi"]).output();
        }
    }

    pub fn good_with_flag() {
        let mut cmd = Command::new("git");
        cmd.creation_flags(0x0800_0000);
        let _ = cmd.output();
    }

    pub fn good_helper() {
        let _ = crate::hidden_exec::hidden_command("git").output();
        let _ = Command::new("explorer").arg(".").spawn();
    }

    #[cfg(not(windows))]
    pub fn good_unix_only() {
        let _ = Command::new("tailscale").output();
    }

    pub fn allowed_escape() {
        // kite-design-ok: intentional desktop GUI launch expires=2028-01-01
        let _ = Command::new("kite-code").spawn();
    }
  `;

  const findings = lintFileContent('src-tauri/src/demo.rs', rustSrc, GATE_CONFIG.design, {
    now: '2026-12-06',
  });
  const rustFindings = findings.filter((f) => f.ruleId === 'no-unhidden-rust-command');
  assert.deepEqual(
    rustFindings.map((f) => f.line),
    [5, 13],
  );
});

test('verify-design blocks Node child_process spawns missing windowsHide: true and honors escapes', () => {
  const nodeSrc = `
    import { execFile, execSync, spawn } from 'node:child_process';
    import { promisify } from 'node:util';
    const execFileAsync = promisify(execFile);

    export async function badCalls() {
      execSync('git status', { encoding: 'utf8' });
      await execFileAsync(
        'ffmpeg.exe',
        ['-y', '-i', 'in.mp4', 'out(1).mp4'],
        { maxBuffer: 1024 },
      );
      spawn('agy.exe', ['--version'], {
        stdio: 'inherit',
        windowsHide: false,
      });
    }

    export async function goodCalls() {
      execSync('git status', { encoding: 'utf8', windowsHide: true });
      await execFileAsync('git', ['init'], { windowsHide: true });
      const rx = /ok/.exec('ok');
      // kite-design-ok: Tauri desktop GUI window must show for WebView2 CDP capture expires=2028-01-01
      spawn('kite-code.exe', [], { windowsHide: false });
      return rx;
    }
  `;

  const findings = lintFileContent('scripts/demo-check.mjs', nodeSrc, GATE_CONFIG.design, {
    now: '2026-12-06',
  });
  const nodeFindings = findings.filter((f) => f.ruleId === 'no-unhidden-node-spawn');
  assert.deepEqual(
    nodeFindings.map((f) => f.line),
    [7, 8, 13],
  );

  // Non-child_process files must not trigger even if a helper is named exec(...)
  const plainJs = `export function run() { return /a/.exec('a'); }\n`;
  assert.equal(lintFileContent('scripts/plain.mjs', plainJs, GATE_CONFIG.design).length, 0);
});

test('verify-design blocks non-compositor infinite CSS animations and background-clip: text loops while allowing compositor-only and finite keyframes', () => {
  const css = `
    .bad-shimmer {
      -webkit-background-clip: text;
      background-clip: text;
      animation: shimmer-pos 2s linear infinite;
    }
    @keyframes shimmer-pos {
      0% { background-position: 100% 0; }
      100% { background-position: -100% 0; }
    }

    .bad-edge {
      animation: dash-flow 1.4s linear infinite;
    }
    @keyframes dash-flow {
      to { stroke-dashoffset: -18; }
    }

    .bad-longhand {
      animation-name: glow-pulse;
      animation-duration: 1.5s;
      animation-iteration-count: infinite;
    }
    @keyframes glow-pulse {
      0%, 100% { box-shadow: 0 0 0 transparent; }
      50% { box-shadow: 0 0 12px var(--accent); }
    }

    .bad-filter-width {
      animation: blur-grow 2s ease infinite;
    }
    @keyframes blur-grow {
      0% { filter: blur(0); width: 10px; }
      100% { backdrop-filter: blur(4px); height: 20px; }
    }

    .good-compositor {
      will-change: opacity, transform;
      animation: pulse-ok 1.8s ease-in-out infinite;
    }
    @keyframes pulse-ok {
      0%, 100% { opacity: 0.6; transform: scale(0.95); }
      50% { opacity: 1; transform: scale(1); }
    }

    .good-finite {
      animation: finite-expand 0.3s ease-out 1, pulse-ok 2s ease-in-out 0.3s infinite;
    }
    @keyframes finite-expand {
      from { width: 0; stroke-width: 1; }
      to { width: 100px; stroke-width: 2; }
    }

    .good-static-bgclip {
      -webkit-background-clip: text;
      background-clip: text;
    }

    .escaped-shimmer {
      /* kite-design-ok: intentional legacy test fixture expires=2028-01-01 */
      animation: escaped-move 2s linear infinite;
    }
    @keyframes escaped-move {
      from { background-position: 0 0; }
      to { background-position: 100% 0; }
    }
  `;

  const findings = lintFileContent('src/components/views/demo/anim.css', css, GATE_CONFIG.design, {
    now: '2026-12-06',
  });
  const animFindings = findings.filter((f) => f.ruleId === 'no-noncompositor-infinite-animation');

  // Expect:
  // - bad-shimmer: bg-clip+infinite (line 5) + background-position x2 (lines 8, 9)
  // - bad-edge: stroke-dashoffset (line 16)
  // - bad-longhand: box-shadow x2 (lines 25, 26)
  // - bad-filter-width: filter + width (line 33) + backdrop-filter + height (line 34)
  // Zero findings for good-compositor, good-finite (including stroke-width), good-static-bgclip, and escaped-shimmer!
  assert.ok(animFindings.some((f) => f.line === 5 && f.detail === undefined && f.message.includes('background-clip: text')));
  assert.ok(animFindings.some((f) => f.line === 8 && f.message.includes('background-position')));
  assert.ok(animFindings.some((f) => f.line === 9 && f.message.includes('background-position')));
  assert.ok(animFindings.some((f) => f.line === 16 && f.message.includes('stroke-dashoffset')));
  assert.ok(animFindings.some((f) => f.line === 25 && f.message.includes('box-shadow')));
  assert.ok(animFindings.some((f) => f.line === 26 && f.message.includes('box-shadow')));
  assert.ok(animFindings.filter((f) => f.line === 33).length === 2);
  assert.ok(animFindings.filter((f) => f.line === 34).length === 2);
  assert.equal(animFindings.length, 10);

  // Minified bundles stay excluded
  assert.equal(
    lintFileContent('src/bundle.css', css, GATE_CONFIG.design, { now: '2026-12-06' }).length,
    0,
  );
  assert.equal(
    lintFileContent('src/chunks.css', css, GATE_CONFIG.design, { now: '2026-12-06' }).length,
    0,
  );
});

test('verify-gate uses vitest related for scoped src/ code changes (excluding CSS) and falls back on --all', () => {
  const scoped = planGateExecution(
    GATE_CONFIG,
    ['src/components/code/treeUtils.ts', 'src/visual-language.css'],
    { tier: 'micro' },
  );
  assert.deepEqual(scoped.vitestRelatedFiles, [
    'src/components/code/treeUtils.ts',
  ]);
  assert.equal(scoped.shouldRunTsc, true);
  assert.equal(scoped.shouldRunQualityTests, false);

  const withSpecOverride = planGateExecution(
    GATE_CONFIG,
    ['src/components/views/chat/ChatComposer.tsx'],
    { tier: 'scoped', specs: ['thread-streaming'] },
  );
  assert.deepEqual(withSpecOverride.vitestRelatedFiles, [
    'src/components/views/chat/ChatComposer.tsx',
  ]);
  assert.ok(withSpecOverride.vitestPaths.includes('src/components/views/chat'));

  const withAllFlag = planGateExecution(
    GATE_CONFIG,
    ['src/components/code/treeUtils.ts'],
    { all: true },
  );
  assert.deepEqual(withAllFlag.vitestRelatedFiles, []);
  assert.equal(withAllFlag.shouldRunTsc, true);
  assert.equal(withAllFlag.shouldRunQualityTests, true);
});

test('verify-gate skips tsc without src/ or contracts/, runs quality.test.mjs only on scripts/quality/, and derives Rust module filters', () => {
  const rustOnly = planGateExecution(
    GATE_CONFIG,
    ['src-tauri/src/terminal_host/pty.rs'],
    { tier: 'micro' },
  );
  assert.equal(rustOnly.hasSrcChanges, false);
  assert.equal(rustOnly.hasContractChanges, false);
  assert.equal(rustOnly.shouldRunTsc, false);
  assert.equal(rustOnly.shouldRunQualityTests, false);
  assert.deepEqual(rustOnly.cargoFilters, ['--bin kite-code terminal_host::']);

  const crateOnly = planGateExecution(
    GATE_CONFIG,
    ['src-tauri/crates/kite-acp/src/stream.rs', 'src-tauri/crates/kite-exec/src/lib.rs'],
    { tier: 'micro' },
  );
  assert.deepEqual(crateOnly.cargoFilters, ['-p kite-acp', '-p kite-exec']);

  const showCrate = planGateExecution(
    GATE_CONFIG,
    ['src-tauri/crates/kite-show/src/store.rs'],
    { tier: 'micro' },
  );
  assert.ok(showCrate.cargoFilters.includes('-p kite-show'));

  const mixedDiff = planGateExecution(
    GATE_CONFIG,
    [
      'src-tauri/src/chat/threads.rs',
      'src-tauri/crates/kite-acp/src/stream.rs',
      'src-tauri/crates/kite-exec/src/lib.rs',
    ],
    { tier: 'micro' },
  );
  assert.ok(mixedDiff.cargoFilters.includes('--bin kite-code chat::'));
  assert.ok(mixedDiff.cargoFilters.includes('-p kite-acp'));
  assert.ok(mixedDiff.cargoFilters.includes('-p kite-exec'));

  const binOnly = planGateExecution(
    GATE_CONFIG,
    ['src-tauri/crates/kite-cli/src/main.rs'],
    { tier: 'micro' },
  );
  assert.equal(binOnly.hasRustChanges, true);
  assert.ok(binOnly.cargoFilters.includes('-p kite-cli'));

  const contractsOnly = planGateExecution(
    GATE_CONFIG,
    ['contracts/events.ts'],
    { tier: 'micro' },
  );
  assert.equal(contractsOnly.hasContractChanges, true);
  assert.equal(contractsOnly.shouldRunTsc, true);
  assert.equal(contractsOnly.shouldRunQualityTests, false);

  const qualityOnly = planGateExecution(
    GATE_CONFIG,
    ['scripts/quality/verify-gate.mjs'],
    { tier: 'micro' },
  );
  assert.equal(qualityOnly.shouldRunTsc, false);
  assert.equal(qualityOnly.shouldRunQualityTests, true);
});

test('verify-design blocks transform-box: fill-box + infinite transform keyframes while allowing HTML transform and opacity-only SVG animations', () => {
  const css = `
    .bad-same-rule {
      transform-box: fill-box;
      transform-origin: center;
      animation: bad-spin 1s linear infinite;
    }
    .bad-split-target {
      transform-box: fill-box;
    }
    .parent[data-active='true'] .bad-split-target {
      animation: bad-scale 1.2s ease-in-out infinite;
    }
    .good-html-transform {
      transform-origin: center;
      animation: good-scale 1s ease-in-out infinite;
    }
    .good-svg-opacity {
      transform-box: fill-box;
      animation: good-fade 1.5s ease-in-out infinite;
    }
    @keyframes bad-spin {
      from { transform: rotate(0deg); }
      to { transform: rotate(360deg); }
    }
    @keyframes bad-scale {
      0%, 100% { transform: scale(0.9); }
      50% { transform: scale(1.1); }
    }
    @keyframes good-scale {
      0%, 100% { transform: scale(0.9); }
      50% { transform: scale(1.1); }
    }
    @keyframes good-fade {
      0%, 100% { opacity: 0.4; }
      50% { opacity: 1; }
    }
  `;

  const findings = lintFileContent('src/components/ui/demo-svg.css', css, GATE_CONFIG.design, {
    now: '2026-12-06',
  });
  const fillBoxFindings = findings.filter((f) => f.ruleId === 'no-svg-fillbox-infinite-transform');
  assert.equal(fillBoxFindings.length, 2);
  assert.ok(fillBoxFindings.some((f) => f.message.includes('bad-spin')));
  assert.ok(fillBoxFindings.some((f) => f.message.includes('bad-scale')));
});

test('verify-gate batches monolith --bin kite-code filters and -p workspace crate filters into minimal cargo invocations', () => {
  // Every areaMapping cargoFilter must explicitly scope --bin kite-code or -p <crate>
  for (const area of GATE_CONFIG.gate.areaMapping) {
    for (const filter of area.cargoFilters || []) {
      assert.match(
        filter,
        /^(?:--bin\s+kite-code\s+\S+|-p\s+[A-Za-z0-9_-]+)$/,
        `area '${area.id}' has unscoped cargoFilter '${filter}'`,
      );
    }
  }

  const agentsPlan = planGateExecution(
    GATE_CONFIG,
    ['src-tauri/src/agents.rs', 'src-tauri/src/routines.rs'],
    { tier: 'micro' },
  );
  const agentsStages = buildCargoStageCommands(agentsPlan);
  assert.equal(agentsStages.length, 1);
  assert.equal(agentsStages[0].id, 'cargo:kite-code');
  assert.equal(
    agentsStages[0].command,
    'cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 agents agent_mind agent_playbooks routines local_autopilot',
  );

  const mixedPlan = planGateExecution(
    GATE_CONFIG,
    [
      'src-tauri/src/chat/threads.rs',
      'src-tauri/crates/kite-acp/src/stream.rs',
      'src-tauri/crates/kite-exec/src/lib.rs',
    ],
    { tier: 'micro' },
  );
  const mixedStages = buildCargoStageCommands(mixedPlan);
  assert.deepEqual(
    mixedStages.map((s) => ({ id: s.id, command: s.command })),
    [
      {
        id: 'cargo:crates',
        command: 'cargo test --manifest-path src-tauri/Cargo.toml -p kite-acp -p kite-exec',
      },
      {
        id: 'cargo:kite-code',
        command: 'cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 chat::',
      },
    ],
  );

  const wave1CratesPlan = planGateExecution(
    GATE_CONFIG,
    [
      'src-tauri/crates/kite-vt/src/parser.rs',
      'src-tauri/crates/kite-templates/src/store.rs',
      'src-tauri/crates/kite-native-agent/src/types.rs',
      'src-tauri/crates/kite-browser-core/src/policy.rs',
      'src-tauri/crates/kite-cli-core/src/user_path.rs',
    ],
    { tier: 'micro' },
  );
  const wave1Stages = buildCargoStageCommands(wave1CratesPlan);
  const cratesStage = wave1Stages.find((s) => s.id === 'cargo:crates');
  assert.ok(cratesStage, 'expected batched cargo:crates stage');
  for (const crateName of [
    'kite-vt',
    'kite-templates',
    'kite-native-agent',
    'kite-browser-core',
    'kite-cli-core',
  ]) {
    assert.ok(
      cratesStage.command.includes(`-p ${crateName}`),
      `expected -p ${crateName} in ${cratesStage.command}`,
    );
  }
});

test('verify-template-bundle allows hybrid .webp preview mappings and rejects catalogs, packs, archives, broad dirs, and public/dist leaks', () => {
  // (a) Hybrid .webp-only bundle.resources map passes cleanly
  const validRoot = createTempRepo({
    'public/index.html': '<html></html>',
    'dist/index.html': '<html></html>',
    'src-tauri/tauri.conf.json': JSON.stringify({
      bundle: {
        resources: {
          '../template-packs/previews/layouts/*.webp': 'template-packs/dist/previews/layouts/',
          '../template-packs/previews/mods/*.webp': 'template-packs/dist/previews/mods/',
          '../template-packs/dist/previews/layouts/default.webp':
            'template-packs/dist/previews/layouts/default.webp',
        },
      },
    }),
  });
  try {
    const validRes = verifyTemplateBundle(validRoot);
    assert.equal(validRes.ok, true, `expected valid hybrid bundle to pass: ${JSON.stringify(validRes.findings)}`);
    assert.equal(validRes.findings.length, 0);
  } finally {
    fs.rmSync(validRoot, { recursive: true, force: true });
  }

  // (b) Forbidden catalog.json, packs/*.json, .zip, broad template-packs/dist/ dir, and non-.webp in bundle.resources
  const forbiddenResourcesCases = [
    {
      label: 'catalog.json',
      resources: { '../template-packs/dist/catalog.json': 'template-packs/dist/' },
    },
    {
      label: 'packs/*.json',
      resources: { '../template-packs/packs/nord-slate/template.json': 'template-packs/packs/' },
    },
    {
      label: 'zip archive',
      resources: { '../downloads/nord-slate.zip': 'resources/' },
    },
    {
      label: 'broad template-packs/dist/ dir',
      resources: { '../template-packs/dist/': 'template-packs/dist/' },
    },
    {
      label: 'non-.webp under template-packs',
      resources: { '../template-packs/previews/layouts/*.png': 'template-packs/dist/previews/layouts/' },
    },
  ];

  for (const tc of forbiddenResourcesCases) {
    const badRoot = createTempRepo({
      'src-tauri/tauri.conf.json': JSON.stringify({ bundle: { resources: tc.resources } }),
    });
    try {
      const res = verifyTemplateBundle(badRoot);
      assert.equal(res.ok, false, `expected '${tc.label}' to fail verifyTemplateBundle`);
      assert.ok(
        res.findings.some((f) => f.scope === 'tauri.conf.json'),
        `expected tauri.conf.json finding for '${tc.label}'`,
      );
    } finally {
      fs.rmSync(badRoot, { recursive: true, force: true });
    }
  }

  // (c) Forbidden files in public/ or dist/ still fail
  const leakRoot = createTempRepo({
    'public/template-packs/previews/layouts/default.webp': 'fake',
    'dist/catalog.json': '{}',
    'src-tauri/tauri.conf.json': JSON.stringify({
      bundle: {
        resources: {
          '../template-packs/previews/layouts/*.webp': 'template-packs/dist/previews/layouts/',
        },
      },
    }),
  });
  try {
    const leakRes = verifyTemplateBundle(leakRoot);
    assert.equal(leakRes.ok, false);
    assert.ok(leakRes.findings.some((f) => f.scope === 'public'));
    assert.ok(leakRes.findings.some((f) => f.scope === 'dist'));
  } finally {
    fs.rmSync(leakRoot, { recursive: true, force: true });
  }
});

test('release-channel parses local/public channels, validates HTTPS endpoints, and builds non-mutating Tauri overrides', () => {
  const defaultLocal = parseReleaseChannelOptions([], {});
  assert.equal(defaultLocal.channel, 'local');
  assert.match(defaultLocal.feedBase, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.equal(defaultLocal.publicEndpoint, null);

  const explicitLocal = parseReleaseChannelOptions(['--channel', 'local', '--feed-url=http://127.0.0.1:9999/'], {});
  assert.equal(explicitLocal.channel, 'local');
  assert.equal(explicitLocal.feedBase, 'http://127.0.0.1:9999');

  const publicFromEnv = parseReleaseChannelOptions(['--channel=public'], {
    KITE_PUBLIC_UPDATER_ENDPOINT: 'https://releases.kitecode.dev/studio/latest.json',
  });
  assert.equal(publicFromEnv.channel, 'public');
  assert.equal(publicFromEnv.publicEndpoint, 'https://releases.kitecode.dev/studio/latest.json');
  assert.equal(publicFromEnv.publicAssetBase, 'https://releases.kitecode.dev/studio');

  const publicFromCli = parseReleaseChannelOptions(
    [
      '--channel',
      'public',
      '--public-endpoint=https://updates.example.com/feed.json',
      '--public-asset-base=https://cdn.example.com/builds/',
    ],
    {},
  );
  assert.equal(publicFromCli.publicEndpoint, 'https://updates.example.com/feed.json');
  assert.equal(publicFromCli.publicAssetBase, 'https://cdn.example.com/builds');

  assert.throws(() => parseReleaseChannelOptions(['--channel=staging'], {}), /Invalid --channel/);
  assert.throws(() => parseReleaseChannelOptions(['--channel=public'], {}), /is required/);
  assert.throws(
    () => parseReleaseChannelOptions(['--channel=public'], { KITE_PUBLIC_UPDATER_ENDPOINT: 'http://releases.kitecode.dev/latest.json' }),
    /must use https:\/\//,
  );
  for (const badHost of ['https://localhost/latest.json', 'https://127.0.0.1:9101/latest.json', 'https://[::1]/latest.json']) {
    assert.throws(
      () => parseReleaseChannelOptions(['--channel=public'], { KITE_PUBLIC_UPDATER_ENDPOINT: badHost }),
      /loopback or localhost/,
    );
  }

  assert.equal(extractReleaseBumpArg([]), 'patch');
  assert.equal(extractReleaseBumpArg(['--channel', 'public']), 'patch');
  assert.equal(extractReleaseBumpArg(['--channel', 'public', 'minor']), 'minor');
  assert.equal(extractReleaseBumpArg(['--public-endpoint', 'https://releases.kitecode.dev/latest.json', '1.2.3']), '1.2.3');
  assert.equal(extractReleaseBumpArg(['--channel=public', '--dry-run', 'major']), 'major');

  assert.equal(buildTauriBuildOverrideConfig({ channel: 'local', skipFrontend: false }), null);
  assert.deepEqual(buildTauriBuildOverrideConfig({ channel: 'local', skipFrontend: true }), {
    build: { beforeBuildCommand: '' },
  });
  assert.deepEqual(
    buildTauriBuildOverrideConfig({
      channel: 'local',
      localEndpoint: 'http://127.0.0.1:9101/studio/latest.json',
      skipFrontend: false,
    }),
    {
      plugins: {
        updater: {
          endpoints: ['http://127.0.0.1:9101/studio/latest.json'],
          dangerousInsecureTransportProtocol: true,
        },
      },
    },
  );
  assert.throws(
    () =>
      buildTauriBuildOverrideConfig({
        channel: 'local',
        localEndpoint: 'http://evil.example.com/studio/latest.json',
      }),
    /loopback\/localhost/,
  );
  assert.deepEqual(
    buildTauriBuildOverrideConfig({
      channel: 'public',
      publicEndpoint: 'https://releases.kitecode.dev/studio/latest.json',
      skipFrontend: true,
    }),
    {
      plugins: {
        updater: {
          endpoints: ['https://releases.kitecode.dev/studio/latest.json'],
          dangerousInsecureTransportProtocol: false,
        },
      },
      build: { beforeBuildCommand: '' },
    },
  );
});

test('release-channel verifies minisign base64 signatures and enforces HTTPS on public updater manifests', () => {
  const validSigPayload = 'untrusted comment: signature from tauri secret key\nRWTSU0RvRlpabFdi\ntrusted comment: timestamp:1700000000\nRWTSU0RvRlpabFdi';
  const validSigB64 = Buffer.from(validSigPayload, 'utf8').toString('base64');

  assert.equal(verifySignatureContent(`  ${validSigB64}\n`, 'Kite-Code_0.1.118_x64-setup.exe'), validSigB64);
  assert.throws(() => verifySignatureContent('', 'Kite-Code.exe'), /empty/i);
  assert.throws(() => verifySignatureContent('not-valid-base64!!!', 'Kite-Code.exe'), /valid base64/i);
  assert.throws(() => verifySignatureContent(Buffer.from('tiny', 'utf8').toString('base64'), 'Kite-Code.exe'), /short payload/i);

  const manifest = buildUpdaterManifest({
    version: '0.1.118',
    notes: 'Public release notes',
    pubDate: '2026-12-09T12:00:00.000Z',
    signature: validSigB64,
    assetUrl: 'https://releases.kitecode.dev/studio/Kite-Code_0.1.118_x64-setup.exe',
    channel: 'public',
  });
  assert.equal(manifest.version, '0.1.118');
  assert.equal(manifest.platforms['windows-x86_64'].signature, validSigB64);
  assert.equal(
    manifest.platforms['windows-x86_64'].url,
    'https://releases.kitecode.dev/studio/Kite-Code_0.1.118_x64-setup.exe',
  );

  assert.throws(
    () =>
      buildUpdaterManifest({
        version: '0.1.118',
        notes: 'Bad HTTP asset URL',
        signature: validSigB64,
        assetUrl: 'http://releases.kitecode.dev/studio/Kite-Code_0.1.118_x64-setup.exe',
        channel: 'public',
      }),
    /must use https:\/\//,
  );
});

test('release-channel parses GitHub remote slugs, Cargo target dirs, SHA-256 files, and public GitHub release notes', () => {
  assert.equal(parseGitHubRepoSlug('https://github.com/matiasts4/kite.git'), 'matiasts4/kite');
  assert.equal(parseGitHubRepoSlug('https://github.com/matiasts4/kite'), 'matiasts4/kite');
  assert.equal(parseGitHubRepoSlug('git@github.com:matiasts4/kite.git'), 'matiasts4/kite');
  assert.equal(parseGitHubRepoSlug('https://example.com/foo/bar.git'), '');

  const customTarget = resolveCargoTargetDir('/repo', { CARGO_TARGET_DIR: '/shared/cargo-target' });
  assert.equal(customTarget, path.resolve('/shared/cargo-target'));
  assert.equal(resolveCargoTargetDir('/repo', {}), path.join('/repo', 'src-tauri', 'target'));

  const hash = 'a'.repeat(64);
  assert.equal(
    formatSha256File(hash.toUpperCase(), 'Kite-Code_0.1.168_x64-setup.exe'),
    `${hash}  Kite-Code_0.1.168_x64-setup.exe\n`,
  );
  assert.throws(() => formatSha256File('not-a-hash', 'Kite-Code.exe'), /Invalid SHA-256/);

  const unsignedNotes = buildPublicGitHubReleaseNotes({
    version: '0.1.168',
    title: 'Kite Relay domain cutover',
    items: [{ kind: 'fixed', description: 'Expand QR pairing encoder to Version 15.' }],
    assets: [{ assetName: 'Kite-Code_0.1.168_x64-setup.exe', sha256: hash }],
    authenticodeEnabled: false,
  });
  assert.match(unsignedNotes, /Unsigned Windows Preview Build/);
  assert.match(unsignedNotes, /Windows SmartScreen/);
  assert.match(unsignedNotes, new RegExp(`${hash}  Kite-Code_0\\.1\\.168_x64-setup\\.exe`));

  const signedNotes = buildPublicGitHubReleaseNotes({
    version: '0.1.169',
    title: 'Signed launch',
    items: [],
    assets: [{ assetName: 'Kite-Code_0.1.169_x64-setup.exe', sha256: hash }],
    authenticodeEnabled: true,
  });
  assert.doesNotMatch(signedNotes, /Unsigned Windows Preview Build/);
  assert.match(signedNotes, /Authenticode-signed Windows 10\/11/);
});

test('export-cdn-bundle emits verified CDN catalog, SHA-256 manifest.json, and Cloudflare _headers into tmpdir', () => {
  const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'kite-cdn-export-test-'));
  try {
    assert.throws(
      () => exportCdnBundle({ baseUrl: 'http://templates.kitecode.dev/v1', outDir: tmpOut }),
      /must use https:\/\//,
    );

    const result = exportCdnBundle({ outDir: tmpOut });
    assert.equal(result.baseUrl, 'https://templates.kitecode.dev/v1');
    assert.ok(fs.existsSync(path.join(tmpOut, 'catalog.json')));
    assert.ok(fs.existsSync(path.join(tmpOut, 'mods-catalog.json')));
    assert.ok(fs.existsSync(path.join(tmpOut, 'manifest.json')));
    assert.ok(fs.existsSync(path.join(tmpOut, '_headers')));

    const catalog = JSON.parse(fs.readFileSync(path.join(tmpOut, 'catalog.json'), 'utf8'));
    const modsCatalog = JSON.parse(fs.readFileSync(path.join(tmpOut, 'mods-catalog.json'), 'utf8'));
    const manifest = JSON.parse(fs.readFileSync(path.join(tmpOut, 'manifest.json'), 'utf8'));

    assert.equal(manifest.schemaVersion, 1);
    assert.equal(manifest.channel, 'public');
    assert.equal(manifest.baseUrl, 'https://templates.kitecode.dev/v1');
    assert.equal(manifest.counts.templates, catalog.templates.length);
    assert.equal(manifest.counts.mods, modsCatalog.mods.length);
    assert.equal(manifest.counts.totalFiles, manifest.files.length);

    for (const tpl of catalog.templates) {
      assert.ok(tpl.downloadUrl.startsWith('https://templates.kitecode.dev/v1/packs/'));
      const rel = tpl.downloadUrl.slice('https://templates.kitecode.dev/v1/'.length);
      assert.ok(fs.existsSync(path.join(tmpOut, rel)));
    }
    for (const mod of modsCatalog.mods) {
      assert.ok(mod.downloadUrl.startsWith('https://templates.kitecode.dev/v1/mods/'));
      const rel = mod.downloadUrl.slice('https://templates.kitecode.dev/v1/'.length);
      assert.ok(fs.existsSync(path.join(tmpOut, rel)));
    }

    let computedTotalBytes = 0;
    for (const entry of manifest.files) {
      const fileAbs = path.join(tmpOut, ...entry.path.split('/'));
      assert.ok(fs.existsSync(fileAbs), `manifest file missing: ${entry.path}`);
      const bytes = fs.readFileSync(fileAbs);
      const actualSha = crypto.createHash('sha256').update(bytes).digest('hex');
      assert.equal(entry.sha256, actualSha);
      assert.equal(entry.bytes, bytes.length);
      computedTotalBytes += bytes.length;
    }
    assert.equal(manifest.totalBytes, computedTotalBytes);

    const headersText = fs.readFileSync(path.join(tmpOut, '_headers'), 'utf8');
    assert.ok(headersText.includes('Access-Control-Allow-Origin: *'));
    assert.ok(headersText.includes('/catalog.json'));
    assert.ok(headersText.includes('/previews/*'));

    const noHeadersOut = path.join(tmpOut, 'no-headers');
    const noHeadersRes = exportCdnBundle({ outDir: noHeadersOut, headers: false });
    assert.equal(noHeadersRes.headersPath, null);
    assert.equal(fs.existsSync(path.join(noHeadersOut, '_headers')), false);
  } finally {
    fs.rmSync(tmpOut, { recursive: true, force: true });
  }
});

function buildAlignedContractFixtures(overrides = {}) {
  const skillDesc = overrides.rustSkillDesc ?? 'Enforce clean-room hygiene and safe commit practices.';
  const fmDesc = overrides.frontmatterDesc ?? skillDesc;
  const skillBody = overrides.skillBody ?? '1. Run git diff --stat.\n2. Verify zero leaks.';
  const starterDesc = overrides.starterDesc ?? 'Save a durable preference or project fact across sessions.';
  const rustBrief = overrides.rustBrief ?? '## Job\nMonitor workspace health safely.\n\n## Deliverable\nConcise pulse report.';
  const rustPolicies =
    overrides.rustPolicies ??
    `("ctx", "allow"), ("memory", "allow"), ("routine", "allow"), ("shell", "deny")`;
  const rustPosture = overrides.rustPosture ?? 'proactive';
  const rustDefaultModel = overrides.rustDefaultModel ?? 'None';
  const rustMemoryBudget = overrides.rustMemoryBudget ?? 2800;
  const rustReflection = overrides.rustReflection ?? 'auto';
  const rustMemoryWriteApproval = overrides.rustMemoryWriteApproval ?? false;
  const rustGlobs = overrides.rustGlobs ?? '"README.md", "AGENTS.md"';
  const rustCronExpr = overrides.rustCronExpr ?? 'Some("0 9 * * 1-5")';
  const rustPermissionMode = overrides.rustPermissionMode ?? 'fullAccess';
  const rustRoutineMode = overrides.rustRoutineMode ?? 'look_around';
  const rustMissedRunPolicy = overrides.rustMissedRunPolicy ?? 'catch_up_once';

  const rustTemplatesRs = `
    pub const BUNDLED_SKILLS: &[BundledSkillSpec] = &[
      BundledSkillSpec {
        id: "clean-check",
        name: "Clean Check",
        description: "${skillDesc}",
        context_mode: "inline",
        version: 2,
        markdown: r#"---
name: Clean Check
description: ${fmDesc}
context_mode: inline
---

# Clean Check

${skillBody}
"#,
      },
    ];

    pub const AGENT_TEMPLATES: &[AgentTemplateSpec] = &[
      AgentTemplateSpec {
        id: "pulse-scout",
        name: "Pulse Scout",
        engine: "antigravity",
        role_badge: "Pulse Lead",
        category: "proactive",
        proactive_posture: "${rustPosture}",
        summary: "Monitors workspace pulse.",
        watches: "Branches and routines.",
        does: "Summarizes priorities.",
        reports: "Priority digest.",
        brief: "${rustBrief.replace(/\n/g, '\\n')}",
        soul_template: "## Identity\\nHelpful scout.",
        bundled_skill_ids: &["clean-check"],
        suggested_routines: &[
          SuggestedRoutineSpec {
            id: "pulse-morning",
            name: "Morning Pulse",
            prompt: "Prepare morning pulse.",
            trigger_type: "cron",
            interval_seconds: None,
            cron_expr: ${rustCronExpr},
            event_kind: None,
            permission_mode: "${rustPermissionMode}",
            default_enabled: true,
            routine_mode: "${rustRoutineMode}",
            missed_run_policy: "${rustMissedRunPolicy}",
            background_preset: None,
            precheck_command: None,
            precheck_expect: "zero",
            isolation_mode: None,
            commit_policy: None,
            output_actions: &["notify_desktop"],
          },
        ],
        suggested_events: &["on_git_commit"],
        example_prompts: ["Check workspace pulse.", "List blockers."],
        needs_setup: None,
        default_mode: "fullAccess",
        default_model: ${rustDefaultModel},
        memory_budget: ${rustMemoryBudget},
        reflection_mode: "${rustReflection}",
        memory_write_approval: ${rustMemoryWriteApproval},
        max_turns_per_run: 12,
        max_duration_secs: 600,
        linked_skill_refs: &["workspace:odd-workflow"],
        tool_policies: &[${rustPolicies}],
        knowledge_pack_globs: &[${rustGlobs}],
      },
    ];
  `;

  const rustTypesRs = `
    pub(crate) const STARTERS: &[Starter] = &[
      Starter {
        id: "keep-a-memory",
        title: "Keep a memory",
        summary: "Save a durable fact.",
        name: "Keep a memory",
        description: "${starterDesc}",
        body: "Write one concise line into agent memory.",
      },
    ];
  `;

  const tsSkillDesc = overrides.tsSkillDesc ?? skillDesc;
  const tsPosture = overrides.tsPosture ?? rustPosture;
  const tsDefaultModelProp =
    overrides.tsDefaultModelProp !== undefined ? overrides.tsDefaultModelProp : '';
  const tsMemoryBudget = overrides.tsMemoryBudget ?? rustMemoryBudget;
  const tsReflection = overrides.tsReflection ?? rustReflection;
  const tsMemoryWriteApprovalProp =
    overrides.tsMemoryWriteApprovalProp !== undefined ? overrides.tsMemoryWriteApprovalProp : '';
  const tsPolicies =
    overrides.tsPolicies ??
    `ctx: 'allow', memory: 'allow', routine: 'allow', shell: 'deny'`;
  const tsGlobs = overrides.tsGlobs ?? `'README.md', 'AGENTS.md'`;
  const tsCronExpr = overrides.tsCronExpr ?? '0 9 * * 1-5';
  const tsPermissionMode = overrides.tsPermissionMode ?? rustPermissionMode;
  const tsRoutineMode = overrides.tsRoutineMode ?? rustRoutineMode;
  const tsMissedRunPolicy = overrides.tsMissedRunPolicy ?? rustMissedRunPolicy;

  const tsCatalogTs = `
    const SKILL_MAP = {
      'clean-check': {
        id: 'clean-check',
        name: 'Clean Check',
        description: '${tsSkillDesc}',
        contextMode: 'inline',
        defaultEnabled: true,
      },
    };
    function skills(...ids: string[]) {
      return ids.map((id) => SKILL_MAP[id]).filter(Boolean);
    }
    function routine(id: string, name: string, triggerType: string, prompt: string, defaultEnabled = true, overrides: any = {}) {
      return {
        id,
        name,
        prompt,
        triggerType,
        cadence: overrides.cadence ?? { kind: 'cron', expr: '0 9 * * 1-5' },
        permissionMode: overrides.permissionMode ?? 'readOnly',
        defaultEnabled,
        ...(overrides.routineMode !== undefined ? { routineMode: overrides.routineMode } : {}),
        ...(overrides.missedRunPolicy !== undefined ? { missedRunPolicy: overrides.missedRunPolicy } : {}),
      };
    }
    export const FALLBACK_AGENT_TEMPLATES = [
      {
        id: 'pulse-scout',
        name: 'Pulse Scout',
        engine: 'antigravity',
        roleBadge: 'Pulse Lead',
        category: 'proactive',
        proactivePosture: '${tsPosture}',
        summary: 'Monitors workspace pulse.',
        watches: 'Branches and routines.',
        does: 'Summarizes priorities.',
        reports: 'Priority digest.',
        brief: '## Job\\nMonitor workspace health safely.\\n\\n## Deliverable\\nConcise pulse report.',
        soulTemplate: '## Identity\\nHelpful scout.',
        bundledSkills: skills('clean-check'),
        suggestedRoutines: [
          routine('pulse-morning', 'Morning Pulse', 'cron', 'Prepare morning pulse.', true, {
            permissionMode: '${tsPermissionMode}',
            routineMode: '${tsRoutineMode}',
            missedRunPolicy: '${tsMissedRunPolicy}',
            cadence: { kind: 'cron', expr: '${tsCronExpr}' },
          }),
        ],
        suggestedEvents: ['on_git_commit'],
        examplePrompts: ['Check workspace pulse.', 'List blockers.'],
        needsSetup: null,
        defaultMode: 'fullAccess',
        ${tsDefaultModelProp}
        memoryBudget: ${tsMemoryBudget},
        reflectionMode: '${tsReflection}',
        ${tsMemoryWriteApprovalProp}
        maxTurnsPerRun: 12,
        maxDurationSecs: 600,
        linkedSkillRefs: ['workspace:odd-workflow'],
        toolPolicies: { ${tsPolicies} },
        knowledgePackGlobs: [${tsGlobs}],
      },
    ];
  `;

  const tsPresetsTs =
    overrides.tsPresetsTs ??
    `
    import { FALLBACK_AGENT_TEMPLATES } from './agentTemplatesCatalog';
    export const SPECIALIST_AGENT_PRESETS = [
      {
        id: 'backend',
        name: 'Atlas',
        roleBadge: 'Backend & Systems',
        engine: 'codex',
        summary: 'Rust backend, API/IPC services, state persistence, and concurrency.',
        brief: 'Own backend modules and API/IPC services cleanly.',
      },
    ];
    export const RECOMMENDED_SPECIALIST_TEMPLATES = FALLBACK_AGENT_TEMPLATES
      .filter((tpl) => tpl.id === 'pulse-scout')
      .map((tpl) => ({
        id: tpl.id,
        name: tpl.name,
        roleBadge: tpl.roleBadge,
        engine: tpl.engine,
        summary: tpl.summary,
        brief: tpl.brief,
      }));
  `;

  return { rustTemplatesRs, rustTypesRs, tsCatalogTs, tsPresetsTs };
}

function runSyntheticAudit(overrides = {}) {
  const fx = buildAlignedContractFixtures(overrides);
  const rustSkills = parseRustBundledSkills(fx.rustTemplatesRs);
  const rustTemplates = parseRustTemplates(fx.rustTemplatesRs);
  const rustStarters = parseRustStarters(fx.rustTypesRs);
  const tsCatalog = parseTsCatalog(fx.tsCatalogTs);
  return auditAgentContracts({
    rustSkills,
    rustStarters,
    rustTemplates,
    tsSkills: tsCatalog.skills,
    tsTemplates: tsCatalog.templates,
    agentPresetsSource: fx.tsPresetsTs,
    requireConsolidatedTeam: Boolean(overrides.requireConsolidatedTeam),
  });
}

test('verify-agent-contracts passes on aligned synthetic Rust and TS catalog fixtures', () => {
  const res = runSyntheticAudit();
  assert.equal(res.ok, true, `unexpected errors: ${JSON.stringify(res.errors)}`);
  assert.equal(res.errors.length, 0);
  assert.equal(res.stats.rustSkills, 1);
  assert.equal(res.stats.rustStarters, 1);
  assert.equal(res.stats.rustTemplates, 1);
  assert.equal(res.stats.tsSkills, 1);
  assert.equal(res.stats.tsTemplates, 1);

  // Also check explicit null vs omitted undefined defaultModel & false memoryWriteApproval normalize cleanly
  const explicitNullRes = runSyntheticAudit({
    tsDefaultModelProp: 'defaultModel: null,',
    tsMemoryWriteApprovalProp: 'memoryWriteApproval: false,',
  });
  assert.equal(explicitNullRes.ok, true);
});

test('verify-agent-contracts rejects >80-char descriptions, frontmatter mismatch, and password=/secret= redaction hazards', () => {
  const longSkill = runSyntheticAudit({
    rustSkillDesc: 'X'.repeat(81),
    tsSkillDesc: 'X'.repeat(81),
  });
  assert.equal(longSkill.ok, false);
  assert.ok(longSkill.errors.some((e) => e.code === 'skill-description-too-long'));

  const longStarter = runSyntheticAudit({
    starterDesc: 'Y'.repeat(81),
  });
  assert.equal(longStarter.ok, false);
  assert.ok(longStarter.errors.some((e) => e.code === 'starter-description-too-long'));

  const fmMismatch = runSyntheticAudit({
    frontmatterDesc: 'Different frontmatter description.',
  });
  assert.equal(fmMismatch.ok, false);
  assert.ok(fmMismatch.errors.some((e) => e.code === 'skill-frontmatter-description-mismatch'));

  for (const literal of ['password=demo123', 'api_key=abc123', 'secret: "xyz"', 'token=tok_val']) {
    const hazardRes = runSyntheticAudit({
      skillBody: `1. Scan diffs for ${literal} leaks.`,
    });
    assert.equal(hazardRes.ok, false, `expected '${literal}' to trigger redaction error`);
    assert.ok(
      hazardRes.errors.some((e) => e.code === 'skill-secret-redaction-hazard'),
      `missing skill-secret-redaction-hazard for '${literal}'`,
    );
  }
});

test('verify-agent-contracts rejects hardcoded ## Autonomy in brief, missing memory/routine policies, and agentPresets leaks', () => {
  const autonomyRes = runSyntheticAudit({
    rustBrief: '## Job\nDo work.\n\n## Autonomy\nmaxTurnsPerRun: 12 | shell: deny',
  });
  assert.equal(autonomyRes.ok, false);
  assert.ok(autonomyRes.errors.some((e) => e.code === 'template-hardcoded-autonomy-in-brief'));

  const missingPolicies = runSyntheticAudit({
    rustPolicies: `("ctx", "allow"), ("shell", "deny")`,
    tsPolicies: `ctx: 'allow', shell: 'deny'`,
  });
  assert.equal(missingPolicies.ok, false);
  assert.equal(
    missingPolicies.errors.filter((e) => e.code === 'template-missing-tool-policy').length,
    2,
  );

  const badPresets = runSyntheticAudit({
    tsPresetsTs: `
      export const SPECIALIST_AGENT_PRESETS = [
        { id: 'backend', name: 'Atlas', roleBadge: 'Backend', engine: 'codex', summary: 'Rust and Tauri IPC commands.', brief: 'Own Tauri IPC commands.' }
      ];
      export const RECOMMENDED_SPECIALIST_TEMPLATES = [
        { id: 'ship-guard', name: 'Ship Guard', roleBadge: 'Release', engine: 'antigravity', summary: 'Gate', brief: 'Stale hardcoded brief.' }
      ];
    `,
  });
  assert.equal(badPresets.ok, false);
  assert.ok(badPresets.errors.some((e) => e.code === 'preset-kite-coupled-copy'));
  assert.ok(badPresets.errors.some((e) => e.code === 'preset-hardcoded-brief'));
  assert.ok(badPresets.errors.some((e) => e.code === 'preset-not-derived-from-catalog'));
});

test('verify-agent-contracts rejects full-access ask policies and contradictory reversible-approval clauses while allowing D2-only rules', () => {
  const askPolicyRes = runSyntheticAudit({
    rustPolicies: `("ctx", "allow"), ("memory", "allow"), ("routine", "allow"), ("shell", "ask"), ("filesystem_write", "ask")`,
    tsPolicies: `ctx: 'allow', memory: 'allow', routine: 'allow', shell: 'ask', filesystem_write: 'ask'`,
  });
  assert.equal(askPolicyRes.ok, false);
  assert.ok(askPolicyRes.errors.some((e) => e.code === 'template-full-access-ask-policy'));
  assert.ok(askPolicyRes.errors.some((e) => e.code === 'ts-template-full-access-ask-policy'));

  const charterContradiction = runSyntheticAudit({
    rustBrief:
      '## Job\nCoordinate specs.\n\n## Never-List\n- Never execute shell commands or mutate repository files without explicit builder approval.\n',
  });
  assert.equal(charterContradiction.ok, false);
  assert.ok(
    charterContradiction.errors.some((e) => e.code === 'template-charter-autonomy-contradiction'),
  );

  const d2Allowed = runSyntheticAudit({
    rustBrief:
      '## Job\nCoordinate specs.\n\n## Never-List\n- Never run git push or touch sensitive paths without explicit builder approval.\n',
    rustPolicies: `("ctx", "allow"), ("memory", "allow"), ("routine", "allow"), ("shell", "allow")`,
    tsPolicies: `ctx: 'allow', memory: 'allow', routine: 'allow', shell: 'allow'`,
  });
  assert.equal(d2Allowed.ok, true, `unexpected errors: ${JSON.stringify(d2Allowed.errors)}`);
});

test('verify-agent-contracts detects Rust vs TS routine cadence, posture, model, approval, and skill-description mismatches', () => {
  const cadenceMismatch = runSyntheticAudit({ tsCronExpr: '0 18 * * 1-5' });
  assert.equal(cadenceMismatch.ok, false);
  assert.ok(cadenceMismatch.errors.some((e) => e.code === 'routine-cadence-mismatch'));

  const routinePolicyMismatch = runSyntheticAudit({
    tsPermissionMode: 'readOnly',
    tsRoutineMode: 'standard',
    tsMissedRunPolicy: 'skip',
  });
  assert.equal(routinePolicyMismatch.ok, false);
  assert.equal(
    routinePolicyMismatch.errors.filter((e) => e.code === 'routine-field-mismatch').length,
    3,
  );

  const templateFieldMismatch = runSyntheticAudit({
    tsPosture: 'on_demand',
    tsDefaultModelProp: "defaultModel: 'gemini-4-neon',",
    tsMemoryBudget: 3200,
    tsReflection: 'ask',
    tsMemoryWriteApprovalProp: 'memoryWriteApproval: true,',
    tsGlobs: "'AGENTS.md'",
    tsSkillDesc: 'Different TS skill description.',
  });
  assert.equal(templateFieldMismatch.ok, false);
  assert.ok(templateFieldMismatch.errors.some((e) => e.code === 'skill-description-mismatch'));
  assert.ok(
    templateFieldMismatch.errors.some(
      (e) => e.code === 'template-field-mismatch' && e.message.includes('proactivePosture'),
    ),
  );
  assert.ok(
    templateFieldMismatch.errors.some(
      (e) => e.code === 'template-field-mismatch' && e.message.includes('defaultModel'),
    ),
  );
  assert.ok(
    templateFieldMismatch.errors.some(
      (e) => e.code === 'template-field-mismatch' && e.message.includes('memoryBudget'),
    ),
  );
  assert.ok(
    templateFieldMismatch.errors.some(
      (e) => e.code === 'template-field-mismatch' && e.message.includes('reflectionMode'),
    ),
  );
  assert.ok(
    templateFieldMismatch.errors.some(
      (e) => e.code === 'template-field-mismatch' && e.message.includes('memoryWriteApproval'),
    ),
  );
  assert.ok(
    templateFieldMismatch.errors.some((e) => e.code === 'template-knowledge-packs-mismatch'),
  );
});

test('verify-agent-contracts checkContractDiff warns or fails unless templates/reconcile, ODD Agent Impact, or kite-contract-ok is present', () => {
  assert.equal(checkContractDiff(['src/components/views/chat/Chat.tsx']).triggered, false);

  const unackWarn = checkContractDiff(['src-tauri/src/routines.rs'], {
    fileContents: { 'src-tauri/src/routines.rs': 'pub fn run() {}' },
  });
  assert.equal(unackWarn.triggered, true);
  assert.equal(unackWarn.acknowledged, false);
  assert.equal(unackWarn.warnings.length, 1);
  assert.equal(unackWarn.errors.length, 0);

  const unackStrict = checkContractDiff(['src-tauri/src/dispatch/mcp.rs'], {
    fileContents: { 'src-tauri/src/dispatch/mcp.rs': 'pub fn call() {}' },
    strict: true,
  });
  assert.equal(unackStrict.acknowledged, false);
  assert.equal(unackStrict.warnings.length, 0);
  assert.equal(unackStrict.errors.length, 1);

  const ackByTemplates = checkContractDiff([
    'src-tauri/src/agent_mind/memory.rs',
    'src-tauri/src/agent_templates.rs',
  ]);
  assert.equal(ackByTemplates.acknowledged, true);
  assert.equal(ackByTemplates.warnings.length, 0);

  const ackByReconcile = checkContractDiff([
    'src-tauri/src/estop.rs',
    'src-tauri/src/agent_reconcile.rs',
  ]);
  assert.equal(ackByReconcile.acknowledged, true);

  const ackByOdd = checkContractDiff(
    ['src-tauri/src/routines.rs', 'odd/tasks/routine-patch.md'],
    {
      fileContents: {
        'odd/tasks/routine-patch.md': '# Routine Patch\nAgent Impact: none — internal timer jitter tweak only.\n',
      },
      strict: true,
    },
  );
  assert.equal(ackByOdd.acknowledged, true);
  assert.equal(ackByOdd.errors.length, 0);

  const ackByEscape = checkContractDiff(['src-tauri/src/estop.rs'], {
    fileContents: {
      'src-tauri/src/estop.rs': '// kite-contract-ok: internal mutex cleanup\npub fn check() {}\n',
    },
    strict: true,
  });
  assert.equal(ackByEscape.acknowledged, true);
  assert.equal(ackByEscape.errors.length, 0);
});

test('verify-gate schedules agent-contracts stage for agent/routine/dispatch changes and full profile only', () => {
  const unrelatedPlan = planGateExecution(
    GATE_CONFIG,
    ['src/components/views/chat/ChatComposer.tsx'],
    { tier: 'micro' },
  );
  assert.ok(unrelatedPlan.stages.includes('agent-contracts'));
  assert.equal(unrelatedPlan.hasAgentContractChanges, false);
  assert.equal(unrelatedPlan.shouldRunAgentContracts, false);

  const routinePlan = planGateExecution(
    GATE_CONFIG,
    ['src-tauri/src/routines.rs'],
    { tier: 'micro' },
  );
  assert.equal(routinePlan.hasAgentContractChanges, true);
  assert.equal(routinePlan.shouldRunAgentContracts, true);

  const fullPlan = planGateExecution(
    GATE_CONFIG,
    ['src/components/views/chat/ChatComposer.tsx'],
    { profile: 'full' },
  );
  assert.equal(fullPlan.shouldRunAgentContracts, true);
});

test('verify-gate preserves vitest related --run under --tier scoped --spec excluding non-code CSS', () => {
  const scopedPlan = planGateExecution(
    GATE_CONFIG,
    ['src/components/views/chat/ChatItemRow.tsx', 'src/components/views/chat/styles/chat-core.css'],
    { tier: 'scoped', specs: ['ui-layout'] },
  );
  assert.equal(scopedPlan.tier, 'scoped');
  assert.equal(scopedPlan.visualReviewMode, 'inline');
  assert.deepEqual(scopedPlan.e2eSpecs, ['ui-layout']);
  assert.deepEqual(scopedPlan.vitestRelatedFiles, [
    'src/components/views/chat/ChatItemRow.tsx',
  ]);
});

test('repo .gitignore keeps .cargo/config.toml trackable and scalar-only so nested worktrees share Cargo hashes', () => {
  const repoRoot = path.resolve(import.meta.dirname, '..', '..');
  const gitignore = fs.readFileSync(path.join(repoRoot, '.gitignore'), 'utf8');
  assert.equal(
    /^\.cargo\/\s*$/m.test(gitignore),
    false,
    '.gitignore must not ignore the whole .cargo/ directory (use .cargo/* + !.cargo/config.toml)',
  );
  assert.match(gitignore, /^!\.cargo\/config\.toml\s*$/m);
  const cargoCfgPath = path.join(repoRoot, '.cargo', 'config.toml');
  assert.equal(
    fs.existsSync(cargoCfgPath),
    true,
    '.cargo/config.toml must exist so worktrees share identical linker and target hashes',
  );
  const cargoCfg = fs.readFileSync(cargoCfgPath, 'utf8');
  assert.match(cargoCfg, /^\s*linker\s*=\s*"rust-lld"\s*$/m);
  const hasArrayRustflags = cargoCfg
    .split(/\r?\n/)
    .some((line) => {
      const trimmed = line.trim();
      return !trimmed.startsWith('#') && /^rustflags\s*=\s*\[/.test(trimmed);
    });
  assert.equal(
    hasArrayRustflags,
    false,
    '.cargo/config.toml must not define array rustflags (Cargo duplicates array keys across nested .kite/worktrees/*)',
  );
});

test('verify-agent-contracts validates S6 consolidated team contract (argos, git-steward, spec-keeper, verifier, product-owner, evolution-architect)', () => {
  const singleRes = runSyntheticAudit({ requireConsolidatedTeam: true });
  assert.equal(singleRes.ok, false);
  assert.ok(
    singleRes.errors.some((e) => e.code === 'consolidated-team-missing-template'),
    `expected consolidated-team-missing-template, got: ${JSON.stringify(singleRes.errors)}`,
  );

  const repoResult = verifyAgentContractsWorkspace(REPO_ROOT);
  assert.equal(repoResult.ok, true, `repo verify-agent-contracts failed: ${JSON.stringify(repoResult.errors)}`);
});

test('assertPreviewCoverage enforces cross-mod primary uniqueness, within-mod secondary uniqueness, and titlebar variant coverage under strictPreviews', () => {
  const sha = (ch) => ch.repeat(64);
  const baseLayouts = {
    default: {
      previewImages: { default: 'previews/layouts/default.webp' },
      previewImageSha256: sha('0'),
    },
  };
  const baseBuiltinMods = {
    show: { previewImages: { default: 'previews/mods/show.webp' }, previewImageSha256: sha('1') },
    'odd-tracker': { previewImages: { default: 'previews/mods/odd-tracker.webp' }, previewImageSha256: sha('2') },
    'project-roadmap': { previewImages: { default: 'previews/mods/project-roadmap.webp' }, previewImageSha256: sha('3') },
    quotas: { previewImages: { default: 'previews/mods/quotas.webp' }, previewImageSha256: sha('4') },
    skills: { previewImages: { default: 'previews/mods/skills.webp' }, previewImageSha256: sha('5') },
  };

  // 1. Duplicate primary SHA-256 between two mods -> fails under strictPreviews: true
  assert.throws(
    () =>
      assertPreviewCoverage({
        templates: [],
        mods: [
          { id: 'context-radar', allowedRegions: ['status-bar'], defaultRegion: 'status-bar', defaultSlots: ['titlebar.pill'] },
        ],
        packagedPreviews: {
          layouts: baseLayouts,
          mods: {
            ...baseBuiltinMods,
            'context-radar': {
              previewImages: {
                default: 'previews/mods/context-radar.webp',
                'status-bar': 'previews/mods/context-radar--status-bar.webp',
                titlebar: 'previews/mods/context-radar--titlebar.webp',
              },
              previewImageSha256: sha('4'), // collides with quotas
              variantSha256: {
                default: sha('4'),
                'status-bar': sha('a'),
                titlebar: sha('4'),
              },
            },
          },
        },
        strictPreviews: true,
      }),
    /shares identical primary previewImageSha256/,
  );

  // 2. Duplicate secondary variant (status-bar == default on a right-dock mod) -> fails under strictPreviews: true
  assert.throws(
    () =>
      assertPreviewCoverage({
        templates: [],
        mods: [
          { id: 'git-timeline', allowedRegions: ['right-dock', 'status-bar'], defaultRegion: 'right-dock' },
        ],
        packagedPreviews: {
          layouts: baseLayouts,
          mods: {
            ...baseBuiltinMods,
            'git-timeline': {
              previewImages: {
                default: 'previews/mods/git-timeline.webp',
                'status-bar': 'previews/mods/git-timeline--status-bar.webp',
              },
              previewImageSha256: sha('6'),
              variantSha256: {
                default: sha('6'),
                'status-bar': sha('6'),
              },
            },
          },
        },
        strictPreviews: true,
      }),
    /secondary variant 'status-bar' is byte-identical to 'default'/,
  );

  // 3. Missing 'titlebar' variant on a titlebar.pill-default mod -> fails under strictPreviews: true
  assert.throws(
    () =>
      assertPreviewCoverage({
        templates: [],
        mods: [
          { id: 'mcp-hub', allowedRegions: ['status-bar'], defaultRegion: 'status-bar', defaultSlots: ['titlebar.pill'] },
        ],
        packagedPreviews: {
          layouts: baseLayouts,
          mods: {
            ...baseBuiltinMods,
            'mcp-hub': {
              previewImages: {
                default: 'previews/mods/mcp-hub.webp',
                'status-bar': 'previews/mods/mcp-hub--status-bar.webp',
              },
              previewImageSha256: sha('7'),
              variantSha256: {
                default: sha('7'),
                'status-bar': sha('8'),
              },
            },
          },
        },
        strictPreviews: true,
      }),
    /missing 'titlebar' preview variant/,
  );

  // 4. Intentional primary aliases (composer == default on composer.toolbar-default mod, titlebar == default on titlebar.pill-default mod) -> passes
  assert.doesNotThrow(() =>
    assertPreviewCoverage({
      templates: [],
      mods: [
        {
          id: 'prompt-deck',
          allowedRegions: ['status-bar'],
          allowedSlots: ['composer.toolbar'],
          defaultRegion: 'status-bar',
          defaultSlots: ['composer.toolbar'],
        },
        {
          id: 'mcp-hub',
          allowedRegions: ['status-bar'],
          allowedSlots: ['titlebar.pill', 'status-bar'],
          defaultRegion: 'status-bar',
          defaultSlots: ['titlebar.pill'],
        },
      ],
      packagedPreviews: {
        layouts: baseLayouts,
        mods: {
          ...baseBuiltinMods,
          'prompt-deck': {
            previewImages: {
              default: 'previews/mods/prompt-deck.webp',
              composer: 'previews/mods/prompt-deck--composer.webp',
            },
            previewImageSha256: sha('9'),
            variantSha256: {
              default: sha('9'),
              composer: sha('9'),
            },
          },
          'mcp-hub': {
            previewImages: {
              default: 'previews/mods/mcp-hub.webp',
              titlebar: 'previews/mods/mcp-hub--titlebar.webp',
              'status-bar': 'previews/mods/mcp-hub--status-bar.webp',
            },
            previewImageSha256: sha('a'),
            variantSha256: {
              default: sha('a'),
              titlebar: sha('a'),
              'status-bar': sha('b'),
            },
          },
        },
      },
      strictPreviews: true,
    }),
  );
});

test('verify-defender parses MpCmdRun threat output, discovers release targets, and enforces strict vs non-Windows skips', () => {
  const cleanOut = 'Scan starting...\nScan finished.\nScanning kite.exe found no threats.\n';
  const cleanParsed = parseMpCmdRunOutput(cleanOut, 0);
  assert.equal(cleanParsed.clean, true);
  assert.deepEqual(cleanParsed.threats, []);
  assert.equal(cleanParsed.summary, 'clean');

  const threatOut = [
    'Scan starting...',
    'Scan finished.',
    'Scanning C:\\repo\\kite.exe found 1 threats.',
    'Threat                  : Trojan:Win32/Bearfoos.B!ml',
    'Resources               : 1 total',
  ].join('\n');
  const threatParsed = parseMpCmdRunOutput(threatOut, 2);
  assert.equal(threatParsed.clean, false);
  assert.deepEqual(threatParsed.threats, ['Trojan:Win32/Bearfoos.B!ml']);
  assert.equal(threatParsed.summary, 'Trojan:Win32/Bearfoos.B!ml');

  const linuxSkip = scanFilesWithDefender(['a.exe'], { platform: 'linux', strict: false });
  assert.equal(linuxSkip.ok, true);
  assert.equal(linuxSkip.skipped, true);

  const linuxStrict = scanFilesWithDefender(['a.exe'], { platform: 'linux', strict: true });
  assert.equal(linuxStrict.ok, false);
  assert.equal(linuxStrict.skipped, true);

  const missingScanner = scanFilesWithDefender(['a.exe'], {
    platform: 'win32',
    mpCmdRunPath: null,
    strict: false,
  });
  assert.equal(missingScanner.ok, true);
  assert.equal(missingScanner.skipped, true);

  const mockScan = scanFilesWithDefender(['C:\\fake\\kite-code.exe', 'C:\\fake\\kite.exe'], {
    platform: 'win32',
    mpCmdRunPath: 'C:\\Program Files\\Windows Defender\\MpCmdRun.exe',
    existsSync: () => true,
    runner: (_scanner, filePath) =>
      filePath.endsWith('kite.exe')
        ? { exitCode: 2, output: threatOut, error: null }
        : { exitCode: 0, output: cleanOut, error: null },
  });
  assert.equal(mockScan.ok, false);
  assert.equal(mockScan.scanned, 2);
  assert.equal(mockScan.threatsFound, 1);
  assert.equal(mockScan.results[0].clean, true);
  assert.equal(mockScan.results[1].clean, false);
  assert.deepEqual(mockScan.results[1].threats, ['Trojan:Win32/Bearfoos.B!ml']);

  const repo = createTempRepo({
    'src-tauri/target/release/kite.exe': 'bin',
    'src-tauri/target/release/kite-code.exe': 'bin',
    'src-tauri/target/release/bundle/nsis/Kite Code_0.1.138_x64-setup.exe': 'setup',
  });
  try {
    const discovered = discoverReleaseScanTargets(repo);
    assert.equal(discovered.length, 3);
    assert.ok(discovered.some((p) => p.endsWith('kite.exe')));
    assert.ok(discovered.some((p) => p.endsWith('kite-code.exe')));
    assert.ok(discovered.some((p) => p.endsWith('Kite Code_0.1.138_x64-setup.exe')));
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test('release-signing resolves Trusted Signing, Thumbprint, PFX, and custom backends without leaking secrets', () => {
  const unsigned = resolveWindowsSigningConfig({}, []);
  assert.equal(unsigned.enabled, false);
  assert.equal(unsigned.mode, 'none');

  // Public Windows release blocks unsigned by default, permits explicit --allow-unsigned-public
  assert.throws(
    () => assertPublicSigningPolicy({ channel: 'public', signingConfig: unsigned, platform: 'win32' }),
    /require Authenticode code signing/i,
  );
  const overrideUnsigned = assertPublicSigningPolicy({
    channel: 'public',
    signingConfig: unsigned,
    allowUnsignedPublic: true,
    platform: 'win32',
  });
  assert.equal(overrideUnsigned.allowed, true);
  assert.match(overrideUnsigned.warning, /SmartScreen/);
  assert.equal(
    assertPublicSigningPolicy({ channel: 'local', signingConfig: unsigned, platform: 'win32' }).allowed,
    true,
  );

  // Microsoft Trusted Signing validation + args
  assert.throws(
    () => resolveWindowsSigningConfig({ KITE_TRUSTED_SIGNING_ACCOUNT: 'kite-acct' }, []),
    /missing: KITE_TRUSTED_SIGNING_ENDPOINT, KITE_TRUSTED_SIGNING_PROFILE/,
  );
  assert.throws(
    () =>
      resolveWindowsSigningConfig(
        {
          KITE_TRUSTED_SIGNING_ENDPOINT: 'http://insecure.example.com',
          KITE_TRUSTED_SIGNING_ACCOUNT: 'kite-acct',
          KITE_TRUSTED_SIGNING_PROFILE: 'kite-prof',
        },
        [],
      ),
    /must use https:\/\//,
  );
  const tsCfg = resolveWindowsSigningConfig(
    {
      KITE_TRUSTED_SIGNING_ENDPOINT: 'https://eus.codesigning.azure.net/',
      KITE_TRUSTED_SIGNING_ACCOUNT: 'kite-acct',
      KITE_TRUSTED_SIGNING_PROFILE: 'kite-public',
    },
    [],
    { scriptPath: 'C:\\repo\\scripts\\release-signing.mjs', nodeExecPath: 'node.exe' },
  );
  assert.equal(tsCfg.enabled, true);
  assert.equal(tsCfg.mode, 'trusted-signing');
  assert.equal(tsCfg.timestampUrl, 'http://timestamp.acs.microsoft.com');
  assert.ok(tsCfg.signCommand.includes('--sign-file "%1"'));
  const tsArgs = buildSignToolArgs(tsCfg, 'C:\\repo\\kite.exe', {
    dlibPath: 'C:\\sdk\\Azure.CodeSigning.Dlib.dll',
    metadataPath: 'C:\\tmp\\meta.json',
  });
  assert.ok(tsArgs.includes('/dlib'));
  assert.ok(tsArgs.includes('/dmdf'));
  assert.ok(tsArgs.includes('SHA256'));

  // Thumbprint validation + args
  assert.throws(
    () => resolveWindowsSigningConfig({ KITE_WIN_CERT_THUMBPRINT: 'not-hex!' }, []),
    /40-character SHA-1 or 64-character SHA-256/,
  );
  const sha1 = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
  const thumbCfg = resolveWindowsSigningConfig({ KITE_WIN_CERT_THUMBPRINT: sha1 }, []);
  assert.equal(thumbCfg.mode, 'thumbprint');
  assert.equal(thumbCfg.thumbprint, sha1.toUpperCase());
  const thumbArgs = buildSignToolArgs(thumbCfg, 'C:\\repo\\kite.exe');
  assert.ok(thumbArgs.includes('/sha1'));
  assert.ok(thumbArgs.includes(sha1.toUpperCase()));

  // PFX password must NEVER appear in Tauri override signCommand
  const pfxCfg = resolveWindowsSigningConfig(
    {
      KITE_WIN_PFX_PATH: 'C:\\certs\\kite.pfx',
      KITE_WIN_PFX_PASSWORD: 'SUPER_SECRET_PASSWORD_123',
    },
    [],
    { scriptPath: 'C:\\repo\\scripts\\release-signing.mjs', nodeExecPath: 'node.exe' },
  );
  assert.equal(pfxCfg.mode, 'pfx');
  assert.equal(pfxCfg.signCommand.includes('SUPER_SECRET_PASSWORD_123'), false);
  const override = buildTauriBuildOverrideConfig({
    channel: 'public',
    publicEndpoint: 'https://releases.kitecode.dev/studio/latest.json',
    windowsSignCommand: pfxCfg.signCommand,
  });
  assert.equal(JSON.stringify(override).includes('SUPER_SECRET_PASSWORD_123'), false);
  assert.equal(override.bundle.windows.signCommand, pfxCfg.signCommand);

  // Custom sign command requires %1 placeholder and skips bump arg cleanly
  assert.throws(
    () => resolveWindowsSigningConfig({ KITE_WIN_SIGN_COMMAND: 'my-signer.exe' }, []),
    /%1/,
  );
  const customCfg = resolveWindowsSigningConfig({}, ['--sign-command', 'custom-sign.exe "%1"']);
  assert.equal(customCfg.mode, 'custom');
  assert.equal(extractReleaseBumpArg(['--sign-command', 'custom-sign.exe "%1"', 'minor']), 'minor');

  // Authenticode PowerShell output parser
  const validSig = parseAuthenticodeCheckOutput(
    JSON.stringify({
      Status: 'Valid',
      StatusMessage: 'Signature verified.',
      Subject: 'CN=Kite Code',
      Thumbprint: 'ABCDEF1234',
      Timestamped: true,
    }),
  );
  assert.equal(validSig.valid, true);
  assert.equal(validSig.subject, 'CN=Kite Code');
  assert.equal(validSig.timestamped, true);

  const unsignedSig = parseAuthenticodeCheckOutput(
    JSON.stringify({ Status: 'NotSigned', StatusMessage: 'Not digitally signed', Subject: null, Timestamped: false }),
  );
  assert.equal(unsignedSig.valid, false);
  assert.equal(unsignedSig.status, 'NotSigned');

  // Verify PowerShell script emitted by verifyAuthenticodeSignature has valid hashtable syntax (no @{;)
  let capturedCmd = '';
  const stubbed = verifyAuthenticodeSignature("C:\\tmp\\o'reilly\\kite.exe", {
    execFile: (_bin, args) => {
      capturedCmd = args.join(' ');
      return JSON.stringify({
        Status: 'Valid',
        StatusMessage: 'OK',
        Subject: 'CN=Kite Code',
        Thumbprint: '1234',
        Timestamped: true,
      });
    },
  });
  assert.equal(stubbed.valid, true);
  assert.equal(capturedCmd.includes('@{;'), false);
  assert.equal(capturedCmd.includes("o''reilly"), true);
});

test('v3 surfaceTree validator enforces depth, unique ids, allowlisted targets, and single workspace', () => {
  const validTree = {
    kind: 'row',
    id: 'review-root',
    children: [
      { kind: 'surface', id: 'review-diffs', surface: 'diffs' },
      { kind: 'surface', id: 'review-workspace', surface: 'workspace' },
    ],
  };
  assert.doesNotThrow(() => assertValidSurfaceTree(validTree));

  assert.throws(
    () =>
      assertValidSurfaceTree({
        kind: 'row',
        id: 'no-ws',
        children: [{ kind: 'surface', id: 'only-files', surface: 'files' }],
      }),
    /exactly one 'workspace' surface/
  );

  assert.throws(
    () =>
      assertValidSurfaceTree({
        kind: 'row',
        id: 'dup-id',
        children: [
          { kind: 'surface', id: 'same-id', surface: 'files' },
          { kind: 'surface', id: 'same-id', surface: 'workspace' },
        ],
      }),
    /duplicate node id/
  );

  assert.throws(
    () =>
      assertValidSurfaceTree({
        kind: 'row',
        id: 'bad-target',
        children: [
          { kind: 'surface', id: 'x', surface: 'evil:widget' },
          { kind: 'surface', id: 'ws', surface: 'workspace' },
        ],
      }),
    /not an allowlisted target/
  );

  // Depth > 5 rejected
  const deepTree = {
    kind: 'row',
    id: 'd1',
    children: [{
      kind: 'column',
      id: 'd2',
      children: [{
        kind: 'row',
        id: 'd3',
        children: [{
          kind: 'column',
          id: 'd4',
          children: [{
            kind: 'row',
            id: 'd5',
            children: [{ kind: 'surface', id: 'd6', surface: 'workspace' }],
          }],
        }],
      }],
    }],
  };
  assert.throws(() => assertValidSurfaceTree(deepTree), /exceeds maximum depth of 5/);
});

test('computeLayoutStructuralSignature includes canonical surfaceTreeSignature axis', () => {
  const legacySig = computeLayoutStructuralSignature({ id: 'legacy', layout: {} });
  assert.equal(legacySig.surfaceTreeSignature, 'none');

  const v3Sig = computeLayoutStructuralSignature({
    id: 'review',
    layout: {
      surfaceTree: {
        kind: 'row',
        id: 'review-root',
        children: [
          { kind: 'surface', id: 'review-diffs', surface: 'diffs' },
          { kind: 'surface', id: 'review-workspace', surface: 'workspace' },
        ],
      },
    },
  });
  assert.equal(v3Sig.surfaceTreeSignature, 'row(surface:diffs,surface:workspace)');
  assert.equal(computeSurfaceTreeSignature(null), 'none');
});

test('no-unchecked-sidecar-start flags discarded start_sidecar() in production Rust and allows checked/test code', () => {
  const badRust = `
fn reveal_sidecar(sidecar_id: &str) {
    let _ = global_sidecar_supervisor().start_sidecar(sidecar_id);
}
`;
  const badFindings = lintFileContent('src-tauri/src/android_qa.rs', badRust, GATE_CONFIG.design);
  assert.equal(
    badFindings.some((f) => f.ruleId === 'no-unchecked-sidecar-start' && f.severity === 'error'),
    true,
  );

  const goodRust = `
fn reveal_sidecar(sidecar_id: &str) -> Result<(), String> {
    if let Err(diag) = crate::plugin_runtime::availability::ensure_sidecar_started_if_available(sidecar_id) {
        return Err(diag.reason);
    }
    let _ = supervisor.start_sidecar(sidecar_id)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    #[test]
    fn smoke() {
        let _ = supervisor.start_sidecar("demo/ui");
    }
}
`;
  const goodFindings = lintFileContent('src-tauri/src/android_qa.rs', goodRust, GATE_CONFIG.design);
  assert.equal(
    goodFindings.some((f) => f.ruleId === 'no-unchecked-sidecar-start'),
    false,
  );
});

test('verify-gate filters high-fan-in i18n/IPC hubs from vitest related while keeping targeted hub tests', () => {
  const hubOnly = planGateExecution(
    GATE_CONFIG,
    [
      'src/lib/i18n/messages/browserMarketplacePanels.en.ts',
      'src/lib/ipc/remote.ts',
      'src/components/views/sidecar-panel.css',
    ],
    { tier: 'micro' },
  );
  assert.deepEqual(hubOnly.vitestRelatedFiles, []);
  assert.equal(hubOnly.hubFilteredCount, 2);
  assert.ok(hubOnly.vitestPaths.includes('src/lib/i18n/i18n.test.ts'));
  assert.ok(hubOnly.vitestPaths.includes('src/lib/ipc/remote.test.ts'));

  const mixed = planGateExecution(
    GATE_CONFIG,
    [
      'src/components/views/SidecarPanelView.tsx',
      'src/lib/i18n/messages/browserMarketplacePanels.en.ts',
      'src/lib/ipc/remote.ts',
    ],
    { tier: 'micro' },
  );
  assert.deepEqual(mixed.vitestRelatedFiles, [
    'src/components/views/SidecarPanelView.tsx',
    'src/lib/i18n/i18n.test.ts',
    'src/lib/ipc/remote.test.ts',
  ]);
});

test('groupStagesForExecution batches static read-only stages concurrently while keeping heavy stages sequential', () => {
  const groups = groupStagesForExecution([
    { id: 'ipc', command: 'node verify-ipc.mjs' },
    { id: 'design', command: 'node verify-design.mjs' },
    { id: 'agent-contracts', command: null, notApplicableReason: 'n/a' },
    { id: 'sanitizer', command: 'node audit.mjs' },
    { id: 'quality-tests', command: null, notApplicableReason: 'n/a' },
    { id: 'tsc', command: 'npx tsc --noEmit' },
    { id: 'vitest', command: 'npx vitest run a.test.ts' },
    { id: 'cargo:crates', command: 'cargo test -p kite-ctx' },
  ]);
  assert.equal(groups.length, 3);
  assert.equal(groups[0].parallel, true);
  assert.deepEqual(
    groups[0].stages.map((s) => s.id),
    ['ipc', 'design', 'agent-contracts', 'sanitizer', 'quality-tests', 'tsc'],
  );
  assert.equal(groups[1].parallel, false);
  assert.deepEqual(groups[1].stages.map((s) => s.id), ['vitest']);
  assert.equal(groups[2].parallel, false);
  assert.deepEqual(groups[2].stages.map((s) => s.id), ['cargo:crates']);
});

test('resolveTauriOverrideConfigPath is deterministic for identical configs and distinct across payloads', () => {
  const cfgA = { plugins: { updater: { endpoints: ['http://127.0.0.1:4199/studio/latest.json'] } } };
  const cfgB = { plugins: { updater: { endpoints: ['https://updates.example.com/latest.json'] } } };
  const p1 = resolveTauriOverrideConfigPath('/tmp', 'studio', cfgA);
  const p2 = resolveTauriOverrideConfigPath('/tmp', 'studio', cfgA);
  const p3 = resolveTauriOverrideConfigPath('/tmp', 'studio', cfgB);
  assert.equal(p1, p2);
  assert.notEqual(p1, p3);
  assert.match(path.basename(p1), /^kite-tauri-override-studio-[0-9a-f]{12}\.json$/);
});

test('syncDirectoryExact copies updates, skips unchanged files, and prunes orphaned files/dirs', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kite-sync-exact-'));
  try {
    const src = path.join(root, 'src');
    const dst = path.join(root, 'dst');
    fs.mkdirSync(path.join(src, 'packs'), { recursive: true });
    fs.writeFileSync(path.join(src, 'index.json'), '{"v":2}', 'utf8');
    fs.writeFileSync(path.join(src, 'packs', 'a.zip'), 'AAA', 'utf8');

    fs.mkdirSync(path.join(dst, 'packs'), { recursive: true });
    fs.mkdirSync(path.join(dst, 'stale-dir'), { recursive: true });
    fs.writeFileSync(path.join(dst, 'index.json'), '{"v":1}', 'utf8');
    fs.writeFileSync(path.join(dst, 'packs', 'orphan.zip'), 'OLD', 'utf8');
    fs.writeFileSync(path.join(dst, 'stale-dir', 'old.txt'), 'X', 'utf8');

    const first = syncDirectoryExact(src, dst);
    assert.equal(first.copied, 2);
    assert.equal(first.pruned, 2);
    assert.equal(fs.existsSync(path.join(dst, 'packs', 'orphan.zip')), false);
    assert.equal(fs.existsSync(path.join(dst, 'stale-dir')), false);
    assert.equal(fs.readFileSync(path.join(dst, 'index.json'), 'utf8'), '{"v":2}');

    const second = syncDirectoryExact(src, dst);
    assert.equal(second.copied, 0);
    assert.equal(second.skipped, 2);
    assert.equal(second.pruned, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('resolveAffectedVitestFiles resolves direct and bounded transitive tests without shell fan-out', () => {
  const root = createTempRepo({
    'src/components/views/Leaf.tsx': 'export const Leaf = () => null;\n',
    'src/components/views/Leaf.test.tsx': "import { Leaf } from './Leaf';\n",
    'src/components/RightDock.tsx': "import { Leaf } from './views/Leaf';\nexport const RightDock = () => Leaf;\n",
    'src/components/RightDock.test.tsx': "import { RightDock } from './RightDock';\n",
    'src/App.tsx': "import { RightDock } from './components/RightDock';\nexport const App = () => RightDock;\n",
    'src/App.startup.test.tsx': "import { App } from './App';\n",
  });
  try {
    const leafTests = resolveAffectedVitestFiles(root, ['src/components/views/Leaf.tsx']);
    assert.deepEqual(leafTests, [
      'src/components/RightDock.test.tsx',
      'src/components/views/Leaf.test.tsx',
    ]);
    // Pure test-file seeds bypass graph scanning immediately.
    const testOnly = resolveAffectedVitestFiles(root, ['src/components/views/Leaf.test.tsx']);
    assert.deepEqual(testOnly, ['src/components/views/Leaf.test.tsx']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('e2e runner parses --workers, defaults to 2 for multi-spec background runs, and preserves deterministic order', async () => {
  const parsed = parseE2eArgs(['--spec', 'a', '--spec=b', '--workers=3', '--no-clean']);
  assert.deepEqual(parsed.specFilters, ['a', 'b']);
  assert.equal(parsed.workers, 3);
  assert.equal(parsed.noClean, true);

  assert.equal(resolveE2eWorkerCount({ specCount: 1, envWorkers: '' }), 1);
  assert.equal(resolveE2eWorkerCount({ specCount: 3, envWorkers: '' }), 2);
  assert.equal(resolveE2eWorkerCount({ specCount: 3, showWindow: true, envWorkers: '' }), 1);
  assert.equal(resolveE2eWorkerCount({ specCount: 3, sabotageMode: 'overlay', envWorkers: '' }), 1);
  assert.equal(resolveE2eWorkerCount({ specCount: 5, requestedWorkers: 9, envWorkers: '' }), 4);

  const completionOrder = [];
  const results = await runSpecsWithConcurrency([30, 5, 15], 2, async (delayMs, idx) => {
    await new Promise((r) => setTimeout(r, delayMs));
    completionOrder.push(idx);
    return { idx, delayMs };
  });
  assert.deepEqual(
    results.map((r) => r.idx),
    [0, 1, 2],
  );
  assert.equal(completionOrder[0], 1);
});

test('vite.config.ts enforces pure Node default for .test.ts with bounded legacy jsdom list', () => {
  const repoCheck = auditVitestNodeDefaultInvariant(REPO_ROOT);
  assert.equal(repoCheck.ok, true, `Vitest Node-default invariant failed: ${repoCheck.errors.join('; ')}`);

  // RED proof: reverting default to jsdom or bloating legacy list fails immediately.
  const badRoot = createTempRepo({
    'vite.config.ts': `export default defineConfig({ test: { environment: 'jsdom', environmentMatchGlobs: [] } });\n`,
  });
  try {
    const badCheck = auditVitestNodeDefaultInvariant(badRoot);
    assert.equal(badCheck.ok, false);
    assert.ok(badCheck.errors.some((e) => e.includes("default to 'node'")));
    assert.ok(badCheck.errors.some((e) => e.includes('**/*.test.tsx')));
  } finally {
    fs.rmSync(badRoot, { recursive: true, force: true });
  }
});

test('Cargo workspace invariants enforce [workspace.dependencies], release opt-level=2, clean-artifacts parity, and no duplicate versions', () => {
  const repoCheck = auditCargoWorkspaceInvariants(REPO_ROOT);
  assert.equal(repoCheck.ok, true, `Cargo workspace invariant failed:\n${repoCheck.errors.join('\n')}`);
  assert.ok(repoCheck.memberCrates.includes('kite-cli'));
  assert.ok(repoCheck.memberCrates.includes('kite-dispatch-core'));
  assert.ok(repoCheck.memberCrates.includes('kite-odd'));

  // RED proof: synthetic repo reproducing Waves 1-4 regressions must fail every invariant.
  const badRoot = createTempRepo({
    'src-tauri/Cargo.toml': `
[workspace]
members = [".", "crates/kite-demo"]

[package]
name = "kite-code"

[[bin]]
name = "kite"
path = "src/bin/kite.rs"

[dependencies]
reqwest = "0.13"

[features]
default = ["custom-protocol"]
`,
    'src-tauri/crates/kite-demo/Cargo.toml': `
[package]
name = "kite-demo"

[dependencies]
reqwest = "0.12"
`,
    'scripts/clean-artifacts.mjs': `const WORKSPACE_CODE_CRATES = new Set(['kite_code']); const WORKSPACE_BUILD_CRATES = new Set(['kite-code']);\n`,
  });
  try {
    const badCheck = auditCargoWorkspaceInvariants(badRoot);
    assert.equal(badCheck.ok, false);
    assert.ok(badCheck.errors.some((e) => e.includes('default = []')));
    assert.ok(badCheck.errors.some((e) => e.includes('profile.release-local')));
    assert.ok(badCheck.errors.some((e) => e.includes('name = "kite"')));
    assert.ok(badCheck.errors.some((e) => e.includes('[workspace.dependencies]')));
    assert.ok(badCheck.errors.some((e) => e.includes('profile.release.package.kite-demo')));
    assert.ok(badCheck.errors.some((e) => e.includes('WORKSPACE_BUILD_CRATES')));
    assert.ok(badCheck.errors.some((e) => e.includes("Duplicate workspace dependency version for 'reqwest'")));
  } finally {
    fs.rmSync(badRoot, { recursive: true, force: true });
  }
});

test('public-asset-budget blocks oversized assets, scratch concept folders, and duplicate raster siblings next to webp', () => {
  const root = createTempRepo({
    'public/assets/pack/busts/a1.webp': 'small-webp',
    'public/assets/pack/busts/a1.jpg': 'duplicate-jpg-original',
    'public/assets/pack/animations/walk.png': 'dead-animation',
    'public/assets/pack-concepts/sketch.png': 'concept',
    'public/wallpapers/clean.jpg': 'ok',
  });
  fs.writeFileSync(path.join(root, 'public/wallpapers/huge.png'), Buffer.alloc(400 * 1024, 1));
  try {
    const res = verifyDesignWorkspace(root, GATE_CONFIG.design, {
      files: [
        'public/assets/pack/busts/a1.webp',
        'public/assets/pack/busts/a1.jpg',
        'public/assets/pack/animations/walk.png',
        'public/assets/pack-concepts/sketch.png',
        'public/wallpapers/clean.jpg',
        'public/wallpapers/huge.png',
      ],
    });
    const budgetErrors = res.errors.filter((e) => e.ruleId === 'public-asset-budget');
    assert.equal(budgetErrors.length, 4, `Expected 4 public-asset-budget errors, got: ${JSON.stringify(budgetErrors)}`);
    assert.ok(budgetErrors.some((e) => e.file === 'public/assets/pack/busts/a1.jpg' && e.message.includes('WebP sibling')));
    assert.ok(budgetErrors.some((e) => e.file === 'public/assets/pack/animations/walk.png'));
    assert.ok(budgetErrors.some((e) => e.file === 'public/assets/pack-concepts/sketch.png'));
    assert.ok(budgetErrors.some((e) => e.file === 'public/wallpapers/huge.png' && e.message.includes('exceeds')));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }

  // Real repo public/ must pass with 0 public-asset-budget errors.
  const repoPublic = verifyDesignWorkspace(REPO_ROOT, GATE_CONFIG.design, {
    all: true,
    scanDirs: ['public'],
  });
  assert.equal(
    repoPublic.errors.filter((e) => e.ruleId === 'public-asset-budget').length,
    0,
    `Repo public/ failed public-asset-budget: ${JSON.stringify(repoPublic.errors)}`,
  );
});

test('no-test-setup-heavy-imports and no-raw-vitest-related catch Wave 4 test-graph regressions', () => {
  // RED: static ipc import in i18n/core.ts or setup.ts
  const badI18n = `import { setRemoteAppLocale } from '../ipc/remote';\nexport const x = setRemoteAppLocale;\n`;
  const badI18nFindings = lintFileContent('src/lib/i18n/core.ts', badI18n, GATE_CONFIG.design);
  assert.equal(badI18nFindings.some((f) => f.ruleId === 'no-test-setup-heavy-imports'), true);

  // GREEN: lazy dynamic import() and import type are allowed
  const goodI18n = `import type { RemoteLocale } from '../ipc/remote';\nexport async function sync() { return import('../ipc/remote'); }\n`;
  const goodI18nFindings = lintFileContent('src/lib/i18n/core.ts', goodI18n, GATE_CONFIG.design);
  assert.equal(goodI18nFindings.some((f) => f.ruleId === 'no-test-setup-heavy-imports'), false);

  // Real repo setup.ts & i18n/core.ts pass cleanly
  for (const rel of ['src/test/setup.ts', 'src/lib/i18n/core.ts']) {
    const src = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
    const res = lintFileContent(rel, src, GATE_CONFIG.design);
    assert.equal(res.some((f) => f.ruleId === 'no-test-setup-heavy-imports'), false, `${rel} failed hub import guard`);
  }

  // RED: raw vitest related call in scripts/
  const badScript = `const cmd = 'npx vitest related --run src/App.tsx';\n`;
  assert.equal(
    lintFileContent('scripts/release.mjs', badScript, GATE_CONFIG.design).some((f) => f.ruleId === 'no-raw-vitest-related'),
    true,
  );
  // GREEN: comments explaining why we replaced it do not trigger
  const goodScript = `// Replaces slow vitest related crawler\nconst cmd = 'npx vitest run a.test.ts';\n`;
  assert.equal(
    lintFileContent('scripts/release.mjs', goodScript, GATE_CONFIG.design).some((f) => f.ruleId === 'no-raw-vitest-related'),
    false,
  );
});

test('no-new-tauri-free-monolith-module flags newly added pure-Rust monolith files > 300 lines and allows Tauri/coupled/existing files', () => {
  const pureBody = Array.from({ length: 320 }, (_, i) => `pub fn step_${i}(v: usize) -> usize { v + ${i} }`).join('\n');
  // RED: newly added standalone 320-line zero-Tauri file under src-tauri/src/
  const redFindings = lintFileContent('src-tauri/src/new_engine/parser.rs', pureBody, GATE_CONFIG.design, { isAdded: true });
  assert.equal(redFindings.some((f) => f.ruleId === 'no-new-tauri-free-monolith-module'), true);

  // GREEN: modifying an existing file (isAdded: false) is not blocked by onlyAddedFiles rule
  const existingFindings = lintFileContent('src-tauri/src/new_engine/parser.rs', pureBody, GATE_CONFIG.design, { isAdded: false });
  assert.equal(existingFindings.some((f) => f.ruleId === 'no-new-tauri-free-monolith-module'), false);

  // GREEN: Tauri-coupled new command module passes
  const tauriBody = `use tauri::AppHandle;\n#[tauri::command]\npub fn cmd(_app: AppHandle) {}\n${pureBody}`;
  const tauriFindings = lintFileContent('src-tauri/src/new_engine/commands.rs', tauriBody, GATE_CONFIG.design, { isAdded: true });
  assert.equal(tauriFindings.some((f) => f.ruleId === 'no-new-tauri-free-monolith-module'), false);

  // GREEN: decomposition split referencing another monolith module (`crate::persist`) passes
  const coupledBody = `use crate::persist::load_state;\n${pureBody}`;
  const coupledFindings = lintFileContent('src-tauri/src/remote/helper.rs', coupledBody, GATE_CONFIG.design, { isAdded: true });
  assert.equal(coupledFindings.some((f) => f.ruleId === 'no-new-tauri-free-monolith-module'), false);
});

test('parseCargoWarningSummary and evaluateCargoWarningRatchet enforce warning budgets without RUSTFLAGS', () => {
  const crateOut = [
    'warning: unused import: `std::fs`',
    'warning: `kite-odd` (lib) generated 2 warnings',
    'warning: `kite-dispatch-core` (lib test) generated 1 warning',
  ].join('\n');
  const parsed = parseCargoWarningSummary(crateOut);
  assert.equal(parsed.totalWarnings, 3);
  assert.deepEqual(parsed.byCrate, { 'kite-odd': 2, 'kite-dispatch-core': 1 });

  const redCrate = evaluateCargoWarningRatchet('cargo:crates', crateOut, { crates: 0, monolith: 110 });
  assert.equal(redCrate.ok, false);
  assert.equal(redCrate.warningCount, 3);
  assert.match(redCrate.reason, /without mutating RUSTFLAGS/);

  const greenCrate = evaluateCargoWarningRatchet('cargo:crates', 'test result: ok. 17 passed; 0 failed', { crates: 0, monolith: 110 });
  assert.equal(greenCrate.ok, true);
  assert.equal(greenCrate.warningCount, 0);

  const monolithOver = evaluateCargoWarningRatchet('cargo:kite-code', 'warning: `kite-code` (bin "kite-code") generated 125 warnings', { crates: 0, monolith: 110 });
  assert.equal(monolithOver.ok, false);
  assert.equal(monolithOver.warningCount, 125);

  const monolithOk = evaluateCargoWarningRatchet('cargo:kite-code', 'warning: `kite-code` (bin "kite-code") generated 102 warnings', { crates: 0, monolith: 110 });
  assert.equal(monolithOk.ok, true);
  assert.equal(monolithOk.warningCount, 102);
});

test('verify-design enforces no-new-sync-tauri-command ratchet and locks converted commands as async', () => {
  const rustSrc = `
    #[tauri::command]
    pub fn brand_new_blocking_cmd() -> Value { Value::Null }

    #[tauri::command]
    pub async fn good_async_cmd() -> Result<Value, String> { Ok(Value::Null) }

    #[tauri::command]
    pub fn dispatch_send() -> Value { Value::Null }

    #[tauri::command]
    pub fn list_routines() -> Value { Value::Null }

    #[tauri::command]
    pub fn credits_balance() -> Value { Value::Null }
  `;

  const findings = lintFileContent('src-tauri/src/demo_ipc.rs', rustSrc, GATE_CONFIG.design, {
    now: '2026-12-26',
  });
  const syncFindings = findings.filter((f) => f.ruleId === 'no-new-sync-tauri-command');
  assert.deepEqual(
    syncFindings.map((f) => f.line),
    [3, 9, 12],
  );
  assert.ok(syncFindings.every((f) => f.fixHint?.includes('spawn_blocking')));
});

test('verify-design blocks MutationObserver observing .workspace-shell with subtree: true', () => {
  const badTsx = `
    export function BadObserver() {
      const shell = document.querySelector('.workspace-shell');
      const mo = new MutationObserver(() => {});
      if (shell) {
        mo.observe(shell, { childList: true, subtree: true });
      }
      mo.observe(document.querySelector('.workspace-shell')!, { attributes: true, subtree: true });
      return null;
    }
  `;
  const badFindings = lintFileContent(
    'src/components/status-bar/BadObserver.tsx',
    badTsx,
    GATE_CONFIG.design,
    { now: '2026-12-26' },
  ).filter((f) => f.ruleId === 'no-workspace-shell-subtree-observer');
  assert.deepEqual(
    badFindings.map((f) => f.line),
    [6, 8],
  );

  const goodTsx = `
    export function GoodObserver() {
      const shell = document.querySelector(':scope > .workspace-shell');
      const mo = new MutationObserver(() => {});
      if (shell) {
        mo.observe(shell, { attributes: true, attributeFilter: ['class'], subtree: false });
      }
      const leaf = document.querySelector('.leaf-panel');
      if (leaf) {
        mo.observe(leaf, { childList: true, subtree: true });
      }
      return null;
    }
  `;
  const goodFindings = lintFileContent(
    'src/components/status-bar/GoodObserver.tsx',
    goodTsx,
    GATE_CONFIG.design,
    { now: '2026-12-26' },
  ).filter((f) => f.ruleId === 'no-workspace-shell-subtree-observer');
  assert.equal(goodFindings.length, 0);
});
