import fs from 'node:fs/promises';
import path from 'node:path';
import {
  assertFullHeightShellChrome,
  assertNativeTauriShell,
  captureArtifactScreenshot,
  waitForBootCoverCleared,
} from '../assertions.mjs';
import { prepareFakeDriverSandbox } from '../fake-driver/setup.mjs';
import {
  enterActiveThreadComposer,
  openNewThreadFromHeader,
  selectThreadProvider,
  submitThreadPrompt,
  switchToSidebarThread,
} from '../helpers/thread-helpers.mjs';

export const meta = {
  id: 'THREAD-SWITCH-PERF-01',
  title: 'Measure thread-switch paint latency, long tasks, rAF frame gaps, and mounted pane count under active sidebar streaming',
};

function buildRichMarkdown(tag) {
  return [
    `## ${tag} Architecture Overview`,
    '',
    `This benchmark payload for **${tag}** simulates a realistic engineering response with multiple paragraphs, inline formatting, lists, and fenced code blocks so transcript layout and syntax highlighting participate in every thread switch.`,
    '',
    '- Decouple global shell subscriptions from high-frequency streaming deltas.',
    '- Keep sidebar loading indicators promoted to isolated compositor layers.',
    '- Bound initial transcript DOM rows while preserving progressive expansion.',
    '',
    '```ts',
    `export function summarize${tag.replace(/[^A-Za-z0-9]/g, '')}(samples: number[]) {`,
    '  const sorted = [...samples].sort((a, b) => a - b);',
    '  const mid = Math.floor(sorted.length / 2);',
    '  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];',
    '}',
    '```',
    '',
    '```text',
    `[tool:read_file] path=src/components/views/chat/${tag}.tsx lines=1-120`,
    `[tool:result] ok=true bytes=4096 digest=${tag}_DIGEST`,
    '```',
    '',
    `Completion marker: ${tag}_DONE`,
  ].join('\n');
}

const SCENARIO = {
  rules: [
    {
      driver: 'claude',
      promptIncludes: 'PERF_THREAD_A',
      steps: [
        { delayMs: 120, textDelta: `${buildRichMarkdown('PERF_A')}\n` },
      ],
    },
    {
      driver: 'claude',
      promptIncludes: 'PERF_THREAD_B',
      steps: [
        { delayMs: 120, textDelta: `${buildRichMarkdown('PERF_B')}\n` },
      ],
    },
    {
      driver: 'claude',
      promptIncludes: 'PERF_THREAD_C_STREAM',
      steps: [
        { delayMs: 120, textDelta: `${buildRichMarkdown('PERF_C_START')}\n` },
        { delayMs: 2500, textDelta: 'PERF_C_CHUNK_1 streaming progress update...\n' },
        { delayMs: 2500, textDelta: 'PERF_C_CHUNK_2 streaming progress update...\n' },
        { delayMs: 2500, textDelta: 'PERF_C_CHUNK_3 streaming progress update...\n' },
        { delayMs: 2500, textDelta: 'PERF_C_CHUNK_4 streaming progress update...\n' },
        { delayMs: 2500, textDelta: 'PERF_C_CHUNK_5 streaming progress update...\n' },
        { delayMs: 2500, textDelta: 'PERF_C_CHUNK_6 streaming progress update...\n' },
        { delayMs: 2500, textDelta: 'PERF_C_CHUNK_7 streaming progress update...\n' },
        { delayMs: 2500, textDelta: 'PERF_C_CHUNK_8 streaming progress update...\n' },
        { delayMs: 2500, textDelta: 'PERF_C_FINAL_DONE\n' },
      ],
    },
  ],
};

export const launchOptions = {
  setupSandbox: async (sandbox) => {
    await prepareFakeDriverSandbox(sandbox, SCENARIO);
  },
};

function computePercentile(sortedValues, percentile) {
  if (sortedValues.length === 0) return 0;
  const idx = Math.min(
    sortedValues.length - 1,
    Math.max(0, Math.ceil((percentile / 100) * sortedValues.length) - 1),
  );
  return Math.round(sortedValues[idx] * 100) / 100;
}

function round2(value) {
  return Math.round(value * 100) / 100;
}

/**
 * @param {{
 *   page: import('playwright-core').Page,
 *   artifactsDir: string,
 *   pageErrors: string[],
 * }} ctx
 */
export async function run(ctx) {
  const { page, artifactsDir, pageErrors } = ctx;

  // 1. Confirm native Tauri shell, cleared boot cover, and full-height 3-column chrome.
  await assertNativeTauriShell(page);
  await waitForBootCoverCleared(page);
  await assertFullHeightShellChrome(page, 'THREAD-SWITCH-PERF-01 initial shell');

  // 2. Create 3 threads: A & B settled with rich markdown + tool output, C actively streaming slowly.
  await enterActiveThreadComposer(page);
  await selectThreadProvider(page, 'Claude Code');
  await submitThreadPrompt(page, 'PERF_THREAD_A rich markdown baseline');
  await page.waitForFunction(
    () =>
      Array.from(document.querySelectorAll('.chat-turn--assistant')).some((el) =>
        (el.textContent || '').includes('PERF_A_DONE'),
      ) && Boolean(document.querySelector('.chat-thread-header[data-thread-status="idle"]')),
    null,
    { timeout: 15_000 },
  );
  const threadATitle = (
    await page.locator('.chat-thread-row--selected .chat-thread-row__title').first().innerText()
  ).trim();

  await openNewThreadFromHeader(page);
  await submitThreadPrompt(page, 'PERF_THREAD_B rich markdown baseline');
  await page.waitForFunction(
    () =>
      Array.from(document.querySelectorAll('.chat-turn--assistant')).some((el) =>
        (el.textContent || '').includes('PERF_B_DONE'),
      ) && Boolean(document.querySelector('.chat-thread-header[data-thread-status="idle"]')),
    null,
    { timeout: 15_000 },
  );
  const threadBTitle = (
    await page.locator('.chat-thread-row--selected .chat-thread-row__title').first().innerText()
  ).trim();

  await openNewThreadFromHeader(page);
  await submitThreadPrompt(page, 'PERF_THREAD_C_STREAM live sidebar dots');
  await page.waitForFunction(
    () =>
      Array.from(document.querySelectorAll('.chat-turn--assistant')).some((el) =>
        (el.textContent || '').includes('PERF_C_START_DONE'),
      ),
    null,
    { timeout: 15_000 },
  );
  const threadCTitle = (
    await page.locator('.chat-thread-row--selected .chat-thread-row__title').first().innerText()
  ).trim();

  if (!threadATitle || !threadBTitle || !threadCTitle) {
    throw new Error(
      `Failed to resolve sidebar thread titles: A=${JSON.stringify(threadATitle)} B=${JSON.stringify(threadBTitle)} C=${JSON.stringify(threadCTitle)}`,
    );
  }

  // Confirm left-sidebar AgentStatusIndicator is actively running for Thread C before switching.
  const railRunningIndicators = await page
    .locator('.chat-rail [data-testid="agent-status-indicator"][data-status="running"]')
    .count();

  await captureArtifactScreenshot(page, artifactsDir, '01-before-switches');

  // 3. Install in-page PerformanceObserver ('longtask'), rAF frame-gap monitor, and pane-count observer.
  await page.evaluate(() => {
    const state = {
      active: true,
      longTaskCount: 0,
      totalBlockingMs: 0,
      maxLongTaskMs: 0,
      maxFrameGapMs: 0,
      framesOver33ms: 0,
      framesOver50ms: 0,
      totalFrames: 0,
      maxMountedSingleThreadPanes: document.querySelectorAll('section.chat-surface--thread').length,
      rafId: 0,
      lastFrameTs: performance.now(),
      longTaskObserver: null,
      domObserver: null,
    };

    const samplePaneCount = () => {
      const count = document.querySelectorAll('section.chat-surface--thread').length;
      if (count > state.maxMountedSingleThreadPanes) {
        state.maxMountedSingleThreadPanes = count;
      }
    };

    if (typeof PerformanceObserver === 'function') {
      try {
        const observer = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            const dur = Number(entry.duration || 0);
            if (dur > 50) {
              state.longTaskCount += 1;
              state.totalBlockingMs += dur - 50;
              if (dur > state.maxLongTaskMs) {
                state.maxLongTaskMs = dur;
              }
            }
          }
        });
        observer.observe({ type: 'longtask', buffered: false });
        state.longTaskObserver = observer;
      } catch {
        state.longTaskObserver = null;
      }
    }

    const domObserver = new MutationObserver(() => samplePaneCount());
    domObserver.observe(document.body, { childList: true, subtree: true });
    state.domObserver = domObserver;

    const tick = (now) => {
      if (!state.active) return;
      const gap = now - state.lastFrameTs;
      state.lastFrameTs = now;
      state.totalFrames += 1;
      if (gap > state.maxFrameGapMs) state.maxFrameGapMs = gap;
      if (gap > 33.34) state.framesOver33ms += 1;
      if (gap > 50) state.framesOver50ms += 1;
      samplePaneCount();
      state.rafId = requestAnimationFrame(tick);
    };
    state.rafId = requestAnimationFrame(tick);

    window.__kiteThreadSwitchPerf = state;
  });

  // 4. Execute 10 consecutive sidebar thread switches (A -> B -> C -> A ...).
  const sequence = [
    { label: 'A', title: threadATitle, marker: 'PERF_A_DONE' },
    { label: 'B', title: threadBTitle, marker: 'PERF_B_DONE' },
    { label: 'C', title: threadCTitle, marker: 'PERF_C_START_DONE' },
    { label: 'A', title: threadATitle, marker: 'PERF_A_DONE' },
    { label: 'B', title: threadBTitle, marker: 'PERF_B_DONE' },
    { label: 'C', title: threadCTitle, marker: 'PERF_C_START_DONE' },
    { label: 'A', title: threadATitle, marker: 'PERF_A_DONE' },
    { label: 'B', title: threadBTitle, marker: 'PERF_B_DONE' },
    { label: 'C', title: threadCTitle, marker: 'PERF_C_START_DONE' },
    { label: 'A', title: threadATitle, marker: 'PERF_A_DONE' },
  ];

  const switchSamplesMs = [];
  for (const target of sequence) {
    const t0 = Date.now();
    await switchToSidebarThread(page, target.title);
    await page.waitForFunction(
      (marker) =>
        Array.from(document.querySelectorAll('.chat-turn--assistant')).some((el) =>
          (el.textContent || '').includes(marker),
        ),
      target.marker,
      { timeout: 10_000 },
    );
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
    switchSamplesMs.push(round2(Date.now() - t0));
  }

  const monitorStats = await page.evaluate(() => {
    const state = window.__kiteThreadSwitchPerf;
    if (!state) return null;
    state.active = false;
    if (state.rafId) cancelAnimationFrame(state.rafId);
    state.longTaskObserver?.disconnect();
    state.domObserver?.disconnect();
    return {
      longTaskCount: state.longTaskCount,
      totalBlockingMs: Math.round(state.totalBlockingMs * 100) / 100,
      maxLongTaskMs: Math.round(state.maxLongTaskMs * 100) / 100,
      maxFrameGapMs: Math.round(state.maxFrameGapMs * 100) / 100,
      framesOver33ms: state.framesOver33ms,
      framesOver50ms: state.framesOver50ms,
      totalFrames: state.totalFrames,
      maxMountedSingleThreadPanes: state.maxMountedSingleThreadPanes,
    };
  });

  if (!monitorStats) {
    throw new Error('Failed to collect in-page thread-switch performance telemetry.');
  }

  const sortedSamples = [...switchSamplesMs].sort((a, b) => a - b);
  const metrics = {
    specId: meta.id,
    recordedAt: new Date().toISOString(),
    switchCount: switchSamplesMs.length,
    railRunningIndicatorsAtStart: railRunningIndicators,
    samplesMs: switchSamplesMs,
    medianMs: computePercentile(sortedSamples, 50),
    p95Ms: computePercentile(sortedSamples, 95),
    minMs: sortedSamples[0] ?? 0,
    maxMs: sortedSamples[sortedSamples.length - 1] ?? 0,
    maxMountedSingleThreadPanes: monitorStats.maxMountedSingleThreadPanes,
    longTaskCount: monitorStats.longTaskCount,
    totalBlockingMs: monitorStats.totalBlockingMs,
    maxLongTaskMs: monitorStats.maxLongTaskMs,
    raf: {
      maxFrameGapMs: monitorStats.maxFrameGapMs,
      framesOver33ms: monitorStats.framesOver33ms,
      framesOver50ms: monitorStats.framesOver50ms,
      totalFrames: monitorStats.totalFrames,
    },
  };

  // 5. Capture final screenshot, write metrics JSON artifact, and emit structured console marker.
  await captureArtifactScreenshot(page, artifactsDir, '02-after-switches');
  await fs.mkdir(artifactsDir, { recursive: true });
  await fs.writeFile(
    path.join(artifactsDir, 'thread-switch-perf-metrics.json'),
    `${JSON.stringify(metrics, null, 2)}\n`,
    'utf8',
  );
  console.log(`THREAD_SWITCH_PERF_JSON:${JSON.stringify(metrics)}`);

  // 6. Fail on any uncaught runtime page errors.
  if (pageErrors.length > 0) {
    throw new Error(`Uncaught page errors during thread-switch perf run:\n${pageErrors.join('\n')}`);
  }
}
