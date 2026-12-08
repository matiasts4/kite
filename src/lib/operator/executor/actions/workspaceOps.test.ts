import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as ipc from '../../../ipc';
import { ctxClient } from '../../context/ctxClient';
import { ActionSchema } from '../../contract';
import { executePlan } from '../index';
import { executeRunCheckAction } from './workspaceOps';
import { sendUiAck, type UiBusRequestPayload } from '../ui-bus';

vi.mock('../../../ipc', () => ({
  isTauriEnvironment: vi.fn(() => true),
  invokeCommand: vi.fn().mockResolvedValue({}),
  readWorkspaceChanges: vi.fn(),
  readWorkspaceFileDiff: vi.fn(),
}));

describe('S5 / T5 — Diff Inspection, Allowlisted Verification Checks & App Navigation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    ctxClient.resetForTests();
    vi.mocked(ipc.isTauriEnvironment).mockReturnValue(true);
  });

  it('read_diff fetches file diff, stores full patch in CcrStore, and returns added/removed summary', async () => {
    vi.mocked(ipc.readWorkspaceChanges).mockResolvedValue({
      isRepo: true,
      branch: 'feat/response-thread',
      workspacePrefix: '',
      upstream: null,
      files: [
        {
          path: 'src-tauri/src/dispatch/hook.rs',
          status: 'modified',
          oldPath: null,
          staged: false,
          unstaged: true,
        },
      ],
    });
    vi.mocked(ipc.readWorkspaceFileDiff).mockResolvedValue({
      truncated: false,
      lines: [
        { kind: 'hunk', oldNumber: null, newNumber: null, text: '@@ -40,2 +40,5 @@' },
        { kind: 'removed', oldNumber: 40, newNumber: null, text: 'let allow = true;' },
        { kind: 'added', oldNumber: null, newNumber: 40, text: 'if is_settled { return Err("settled"); }' },
        { kind: 'added', oldNumber: null, newNumber: 41, text: 'let allow = false;' },
      ],
    });

    const res = await executePlan(
      {
        strategy: 'llm',
        actions: [{ type: 'read_diff', path: 'hook.rs' }],
      },
      { workspaceId: 'ws-1' }
    );

    expect(res.overallSuccess).toBe(true);
    const receipt = res.receipts[0];
    expect(receipt.type).toBe('read_diff');
    const data = receipt.data as any;
    expect(data.diffs[0].added).toBe(2);
    expect(data.diffs[0].removed).toBe(1);
    expect(data.ccrHash).toBeTruthy();
    expect(await ctxClient.ccrRetrieve(data.ccrHash)).toContain('is_settled');
    expect(receipt.spokenSummaryEs).toContain('hook.rs');
    expect(receipt.spokenSummaryEs).toContain('2 líneas agregadas');
    expect(data.envelopeText).toContain('+2/-1');
  });

  it('run_check executes strictly allowlisted presets, rejects invalid presets/filters, and stores output in CcrStore', async () => {
    // Zod rejects non-allowlisted presets
    expect(
      ActionSchema.safeParse({ type: 'run_check', preset: 'rm_rf' }).success
    ).toBe(false);

    // Rejects shell injection in targetFilter
    const injectedRes = await executePlan(
      {
        strategy: 'llm',
        actions: [
          {
            type: 'run_check',
            preset: 'vitest',
            targetFilter: 'src/lib/operator; rm -rf /',
          },
        ],
      },
      { workspaceId: 'ws-1' }
    );
    expect(injectedRes.overallSuccess).toBe(false);
    expect(injectedRes.receipts[0].error).toBe('unsafe_target_filter');
    expect(ipc.invokeCommand).not.toHaveBeenCalledWith('ctx_exec', expect.anything());

    vi.mocked(ipc.invokeCommand).mockImplementation(async (cmd: string) => {
      if (cmd === 'ctx_exec') {
        return {
          ok: true,
          exitCode: 0,
          passed: 18,
          failed: 0,
          output: 'Test Files  3 passed (3)\nTests  18 passed (18)',
        };
      }
      return {};
    });

    const okRes = await executePlan(
      {
        strategy: 'llm',
        actions: [
          {
            type: 'run_check',
            preset: 'vitest',
            targetFilter: 'src/lib/operator',
          },
        ],
      },
      { workspaceId: 'ws-1' }
    );
    expect(okRes.overallSuccess).toBe(true);
    expect(ipc.invokeCommand).toHaveBeenCalledWith('ctx_exec', {
      preset: 'vitest',
      targetFilter: 'src/lib/operator',
      workspaceId: 'ws-1',
    });
    const data = okRes.receipts[0].data as any;
    expect(data.ccrHash).toBeTruthy();
    expect(await ctxClient.ccrRetrieve(data.ccrHash)).toContain('18 passed');
    expect(okRes.receipts[0].spokenSummaryEs).toContain('18');
  });

  it('sends exact allowlisted ctx_exec payload shape for all 7 presets and strips targetFilter when unsupported', async () => {
    vi.mocked(ipc.invokeCommand).mockResolvedValue({
      ok: true,
      exitCode: 0,
      output: 'ok',
    });

    const cases = [
      { preset: 'tsc' as const, targetFilter: 'ignored-filter', expectFilter: false },
      { preset: 'vitest' as const, targetFilter: 'src/lib/operator', expectFilter: true },
      { preset: 'cargo_check' as const, targetFilter: 'ignored-filter', expectFilter: false },
      { preset: 'cargo_test' as const, targetFilter: 'ctx_bridge::tests', expectFilter: true },
      { preset: 'sanitizer' as const, targetFilter: 'ignored-filter', expectFilter: false },
      { preset: 'verify_ipc' as const, targetFilter: 'ignored-filter', expectFilter: false },
      { preset: 'verify_design' as const, targetFilter: 'ignored-filter', expectFilter: false },
    ];

    for (const testCase of cases) {
      vi.mocked(ipc.invokeCommand).mockClear();
      const receipt = await executeRunCheckAction(
        {
          type: 'run_check',
          preset: testCase.preset,
          targetFilter: testCase.targetFilter,
        },
        0,
        { workspaceId: 'ws-ctx-1' }
      );

      expect(receipt.ok).toBe(true);
      expect(ipc.invokeCommand).toHaveBeenCalledTimes(1);
      expect(ipc.invokeCommand).toHaveBeenCalledWith(
        'ctx_exec',
        testCase.expectFilter
          ? {
              preset: testCase.preset,
              targetFilter: testCase.targetFilter,
              workspaceId: 'ws-ctx-1',
            }
          : {
              preset: testCase.preset,
              workspaceId: 'ws-ctx-1',
            }
      );
    }
  });

  it('surfaces ctx_exec rejections, non-zero exit codes, timeouts, and disallowed presets without crashing', async () => {
    // Runtime disallowed preset check (bypassing Zod)
    const disallowed = await executeRunCheckAction({
      type: 'run_check',
      preset: 'rm_rf' as any,
    });
    expect(disallowed.ok).toBe(false);
    expect(disallowed.error).toBe('disallowed_preset');
    expect(ipc.invokeCommand).not.toHaveBeenCalled();

    // Unsafe filter characters rejected client-side before IPC
    for (const badFilter of ['../secret', '-flag', 'foo|bar', 'foo&bar', 'foo`id`', 'foo$HOME']) {
      const unsafe = await executeRunCheckAction({
        type: 'run_check',
        preset: 'vitest',
        targetFilter: badFilter,
      });
      expect(unsafe.ok).toBe(false);
      expect(unsafe.error).toBe('unsafe_target_filter');
    }
    expect(ipc.invokeCommand).not.toHaveBeenCalled();

    // IPC rejection from Rust ctx_bridge
    vi.mocked(ipc.invokeCommand).mockRejectedValueOnce(
      new Error('ctx_exec rejected disallowed preset')
    );
    const rejected = await executeRunCheckAction(
      { type: 'run_check', preset: 'tsc' },
      0,
      { workspaceId: 'ws-ctx-1' }
    );
    expect(rejected.ok).toBe(false);
    expect(rejected.error).toBe('ctx_exec rejected disallowed preset');
    expect(rejected.summaryEs).toContain('TypeScript (tsc)');

    // Non-zero exit code stores stderr in CcrStore and returns check_failed
    vi.mocked(ipc.invokeCommand).mockResolvedValueOnce({
      ok: false,
      exitCode: 2,
      passed: 10,
      failed: 1,
      stderr: 'error TS2322: Type string is not assignable to number',
    });
    const failed = await executeRunCheckAction(
      { type: 'run_check', preset: 'tsc' },
      0,
      { workspaceId: 'ws-ctx-1' }
    );
    expect(failed.ok).toBe(false);
    expect(failed.error).toBe('check_failed');
    const failedData = failed.data as any;
    expect(failedData.exitCode).toBe(2);
    expect(failedData.ccrHash).toBeTruthy();
    expect(await ctxClient.ccrRetrieve(failedData.ccrHash)).toContain('TS2322');

    // Timeout payload
    vi.mocked(ipc.invokeCommand).mockResolvedValueOnce({
      ok: false,
      timedOut: true,
      exitCode: -1,
    });
    const timedOut = await executeRunCheckAction({ type: 'run_check', preset: 'cargo_test' });
    expect(timedOut.ok).toBe(false);
    expect(timedOut.error).toBe('check_timed_out');
    expect((timedOut.data as any).timedOut).toBe(true);

    // Missing Tauri runtime
    vi.mocked(ipc.isTauriEnvironment).mockReturnValueOnce(false);
    const noTauri = await executeRunCheckAction({ type: 'run_check', preset: 'vitest' });
    expect(noTauri.ok).toBe(false);
    expect(noTauri.error).toBe('tauri_unavailable');
  });

  it('navigate_view dispatches typed UI bus event and waits for ACK', async () => {
    const received: UiBusRequestPayload[] = [];
    const listener = (e: Event) => {
      const custom = e as CustomEvent<UiBusRequestPayload>;
      if (custom.detail.kind === 'navigate-view') {
        received.push(custom.detail);
        sendUiAck({
          reqId: custom.detail.reqId,
          ok: true,
          data: custom.detail.payload,
        });
      }
    };
    window.addEventListener('kite:op-request', listener);

    const res = await executePlan({
      strategy: 'llm',
      actions: [{ type: 'navigate_view', view: 'tasks', taskId: 'KITE-101' }],
    });

    window.removeEventListener('kite:op-request', listener);

    expect(res.overallSuccess).toBe(true);
    expect(received).toHaveLength(1);
    expect(received[0].payload).toMatchObject({ view: 'tasks', taskId: 'KITE-101' });
    expect(res.receipts[0].spokenSummaryEs).toContain('Tasks');
  });
});
