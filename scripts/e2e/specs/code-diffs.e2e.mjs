import fs from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  assertFullHeightShellChrome,
  assertNativeTauriShell,
  assertNoHorizontalOverflow,
  assertNoSiblingOverlap,
  assertVisibleAndClickableRect,
  captureArtifactScreenshot,
  waitForBootCoverCleared,
} from '../assertions.mjs';
import { REPO_ROOT } from '../launch-desktop.mjs';
import { switchWorkModeViaCommandPalette } from '../helpers/thread-helpers.mjs';

export const meta = {
  id: 'CODE-DIFFS-01',
  title: 'Verify Code mode shell, Diffs, and Files unified header + media streaming without overflow',
};

function buildSilentWavBuffer(durationSec = 0.5, sampleRate = 8000) {
  const numSamples = Math.floor(sampleRate * durationSec);
  const dataSize = numSamples * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16); // PCM chunk size
  buf.writeUInt16LE(1, 20); // PCM format
  buf.writeUInt16LE(1, 22); // Mono
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < numSamples; i += 1) {
    const sample = Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 4000);
    buf.writeInt16LE(sample, 44 + i * 2);
  }
  return buf;
}

export const launchOptions = {
  setupSandbox: async (sandbox) => {
    const wsId = 'e2e-files-workspace-01';
    const now = Date.now();
    await fs.mkdir(path.join(sandbox.workspaceDir, 'assets'), { recursive: true });
    await fs.mkdir(path.join(sandbox.workspaceDir, 'docs', 'nested'), { recursive: true });
    await fs.mkdir(path.join(sandbox.workspaceDir, 'media'), { recursive: true });
    await fs.writeFile(
      path.join(sandbox.workspaceDir, 'docs', 'guide.md'),
      [
        '# Workspace Guide',
        '',
        '![Kite Symbol](../assets/kite-symbol.png)',
        '',
        'Jump to [Nested Folder](./nested/).',
        '',
      ].join('\n'),
      'utf8',
    );
    await fs.writeFile(
      path.join(sandbox.workspaceDir, 'docs', 'nested', 'notes.txt'),
      'Nested folder contents verified.\n',
      'utf8',
    );
    await fs.writeFile(
      path.join(sandbox.workspaceDir, 'vite.config.ts'),
      [
        '/// <reference types="vitest" />',
        "import { defineConfig } from 'vite';",
        "import react from '@vitejs/plugin-react';",
        '',
        'export default defineConfig({',
        '  plugins: [react()],',
        '  server: { port: 1420, strictPort: true },',
        '});',
        '',
      ].join('\n'),
      'utf8',
    );
    await fs.copyFile(
      path.join(REPO_ROOT, 'public', 'assets', 'kite-symbol.png'),
      path.join(sandbox.workspaceDir, 'assets', 'kite-symbol.png'),
    );
    await fs.writeFile(
      path.join(sandbox.workspaceDir, 'media', 'tone.wav'),
      buildSilentWavBuffer(0.6, 8000),
    );

    // Initialize a real git repo in the sandbox and create clean uncommitted edits so DiffsView renders real diffs live.
    const gitOpts = {
      cwd: sandbox.workspaceDir,
      windowsHide: true,
      stdio: 'ignore',
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 'Kite E2E',
        GIT_AUTHOR_EMAIL: 'e2e@kite.local',
        GIT_COMMITTER_NAME: 'Kite E2E',
        GIT_COMMITTER_EMAIL: 'e2e@kite.local',
      },
    };
    execFileSync('git', ['init', '-b', 'main'], { ...gitOpts, windowsHide: true });
    execFileSync('git', ['add', '.'], { ...gitOpts, windowsHide: true });
    execFileSync('git', ['commit', '-m', 'chore: initial sandbox fixture'], { ...gitOpts, windowsHide: true });
    await fs.writeFile(
      path.join(sandbox.workspaceDir, 'vite.config.ts'),
      [
        '/// <reference types="vitest" />',
        "import { defineConfig } from 'vite';",
        "import react from '@vitejs/plugin-react';",
        '',
        'export default defineConfig({',
        '  plugins: [react()],',
        '  server: { port: 1420, strictPort: true, host: "127.0.0.1" },',
        '  build: { sourcemap: false },',
        '});',
        '',
      ].join('\n'),
      'utf8',
    );
    await fs.writeFile(
      path.join(sandbox.workspaceDir, 'docs', 'guide.md'),
      [
        '# Workspace Guide',
        '',
        'Updated guide notes for live diff review.',
        '',
        '![Kite Symbol](../assets/kite-symbol.png)',
        '',
        'Jump to [Nested Folder](./nested/).',
        '',
      ].join('\n'),
      'utf8',
    );

    // Seed an external dot-folder document + image outside the workspace (reproduces external artifact links)
    const externalBrainDir = path.join(sandbox.homeDir, '.gemini', 'brain', 'board-session');
    await fs.mkdir(externalBrainDir, { recursive: true });
    const externalImgPath = path.join(externalBrainDir, 'keyart.png');
    await fs.copyFile(
      path.join(REPO_ROOT, 'public', 'assets', 'kite-symbol.png'),
      externalImgPath,
    );
    await fs.writeFile(
      path.join(externalBrainDir, 'visual-board.md'),
      [
        '# Visual Direction Board',
        '',
        `![Key Art Preview](${externalImgPath.replace(/\\/g, '/')})`,
        '',
      ].join('\n'),
      'utf8',
    );

    const statePayload = JSON.stringify(
      {
        workspaces: [
          {
            id: wsId,
            displayName: 'kite-sandbox',
            createdAtUnixMs: now,
            lastOpenedAtUnixMs: now,
            pinned: false,
            available: true,
          },
        ],
        paths: {
          [wsId]: sandbox.workspaceDir,
        },
        revision: 1,
      },
      null,
      2,
    );
    for (const folder of ['Kite Code Dev', 'Kite Code']) {
      const dir = path.join(sandbox.appDataDir, folder);
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, 'state.json'), statePayload, 'utf8');
    }
  },
};

async function assertNewTabMenuOpaqueSurface(page) {
  await page.waitForFunction(
    () => {
      const menu = document.querySelector('[role="menu"][aria-label="New tab"]');
      if (!menu) return false;
      return parseFloat(window.getComputedStyle(menu).opacity || '0') >= 0.99;
    },
    null,
    { timeout: 5_000 },
  );
  const styles = await page.evaluate(() => {
    const menu = document.querySelector('[role="menu"][aria-label="New tab"]');
    if (!menu) return null;
    const cs = window.getComputedStyle(menu);
    const bg = cs.backgroundColor || '';
    const rgbaMatch = bg.match(/rgba?\(\s*\d+\s*,\s*\d+\s*,\s*\d+(?:\s*,\s*([\d.]+))?\s*\)/i);
    const alpha = rgbaMatch ? (rgbaMatch[1] !== undefined ? Number(rgbaMatch[1]) : 1) : 0;
    return {
      backgroundColor: bg,
      alpha,
      opacity: parseFloat(cs.opacity || '0'),
      backdropFilter: cs.backdropFilter || 'none',
      webkitBackdropFilter: cs.webkitBackdropFilter || 'none',
    };
  });
  if (!styles) {
    throw new Error('New tab menu element was not found when checking surface styles.');
  }
  if (styles.alpha < 0.99 || styles.opacity < 0.99) {
    throw new Error(
      `Expected New tab menu background and opacity to be solid (alpha >= 0.99, opacity >= 0.99), got ${styles.backgroundColor} (alpha=${styles.alpha}, opacity=${styles.opacity})`,
    );
  }
  if (styles.backdropFilter !== 'none' || styles.webkitBackdropFilter !== 'none') {
    throw new Error(
      `Expected New tab menu backdropFilter to be 'none', got backdropFilter=${styles.backdropFilter}, webkitBackdropFilter=${styles.webkitBackdropFilter}`,
    );
  }
}

async function auditRightDockPrimaryButtonsAndNewTabMenu(page, artifactsDir) {
  const newTabBtn = page.locator('button[aria-label="New tab"]').first();
  if (!(await newTabBtn.isVisible().catch(() => false))) {
    const toggleBtn = page.locator('[data-testid="side-panel-toggle"]');
    if (!(await toggleBtn.isVisible().catch(() => false))) {
      return;
    }
    await assertVisibleAndClickableRect(toggleBtn, 'TitleBar side panel toggle');
    await toggleBtn.click();
    await newTabBtn.waitFor({ state: 'visible', timeout: 10_000 });
  }

  // Capture pinned Agents tab ("All Threads" view + optional "Start an agent" CTA) if visible.
  const agentsTab = page.locator('.side-panel-tab[data-kind="agents"] button.side-panel-tab__select');
  if (await agentsTab.isVisible().catch(() => false)) {
    await assertVisibleAndClickableRect(agentsTab, 'RightDock Agents tab');
    await agentsTab.click();
    const allThreadsView = page.locator('[data-testid="all-threads-agents-view"]');
    await allThreadsView.waitFor({ state: 'visible', timeout: 5_000 });
    const startAgentBtn = page.locator('[data-testid="all-threads-agents-empty"] button.primary-button', {
      hasText: 'Start an agent',
    });
    if (await startAgentBtn.isVisible().catch(() => false)) {
      await assertVisibleAndClickableRect(startAgentBtn, 'Agents Start an agent primary button');
    }
    await captureArtifactScreenshot(page, artifactsDir, '00a-rightdock-agents-1366x840');
  }

  // Open Prompts via New tab menu -> capture "+ New prompt" primary button -> reopen New tab menu over Prompts.
  await assertVisibleAndClickableRect(newTabBtn, 'RightDock New tab button');
  await newTabBtn.click();
  const newTabMenu = page.locator('[role="menu"][aria-label="New tab"]');
  await newTabMenu.waitFor({ state: 'visible', timeout: 5_000 });
  await assertNewTabMenuOpaqueSurface(page);

  const promptsItem = newTabMenu
    .locator('[role="menuitem"]')
    .filter({ has: page.locator('.ui-menu__row-title', { hasText: /^Prompts$/ }) })
    .first();
  if (await promptsItem.isVisible().catch(() => false)) {
    await assertVisibleAndClickableRect(promptsItem, 'RightDock New tab -> Prompts menu item');
    await promptsItem.click();
    const newPromptBtn = page.locator('section[aria-label="Prompts"] button.primary-button', {
      hasText: 'New prompt',
    });
    await newPromptBtn.waitFor({ state: 'visible', timeout: 5_000 });
    await assertVisibleAndClickableRect(newPromptBtn, 'Prompts New prompt primary button');
    await captureArtifactScreenshot(page, artifactsDir, '00b-rightdock-prompts-1366x840');

    await assertVisibleAndClickableRect(newTabBtn, 'RightDock New tab button over Prompts');
    await newTabBtn.click();
    await newTabMenu.waitFor({ state: 'visible', timeout: 5_000 });
    await assertNewTabMenuOpaqueSurface(page);
    await captureArtifactScreenshot(page, artifactsDir, '00c-rightdock-newtab-over-prompts-1366x840');
    await page.keyboard.press('Escape');
    await newTabMenu.waitFor({ state: 'hidden', timeout: 5_000 });
  } else {
    await page.keyboard.press('Escape');
    await newTabMenu.waitFor({ state: 'hidden', timeout: 5_000 });
  }
}

async function openDiffsRightDockTab(page) {
  const tabSelect = page.locator('.side-panel-tab[data-kind="diffs"] button.side-panel-tab__select');
  if (await tabSelect.isVisible().catch(() => false)) {
    await assertVisibleAndClickableRect(tabSelect, 'RightDock Diffs tab');
    await tabSelect.click();
    return true;
  }

  const newTabBtn = page.locator('button[aria-label="New tab"]').first();
  if (!(await newTabBtn.isVisible().catch(() => false))) {
    const toggleBtn = page.locator('[data-testid="side-panel-toggle"]');
    if (!(await toggleBtn.isVisible().catch(() => false))) {
      return false;
    }
    await assertVisibleAndClickableRect(toggleBtn, 'TitleBar side panel toggle');
    await toggleBtn.click();
    await newTabBtn.waitFor({ state: 'visible', timeout: 10_000 });
  }

  if (await tabSelect.isVisible().catch(() => false)) {
    await assertVisibleAndClickableRect(tabSelect, 'RightDock Diffs tab');
    await tabSelect.click();
    return true;
  }

  await assertVisibleAndClickableRect(newTabBtn, 'RightDock New tab button');
  await newTabBtn.click();

  const newTabMenu = page.locator('[role="menu"][aria-label="New tab"]');
  await newTabMenu.waitFor({ state: 'visible', timeout: 5_000 });
  const diffsItem = newTabMenu
    .locator('[role="menuitem"]')
    .filter({ has: page.locator('.ui-menu__row-title', { hasText: /^Diffs$/ }) })
    .first();
  if (!(await diffsItem.isVisible().catch(() => false))) {
    await page.keyboard.press('Escape');
    return false;
  }
  await assertVisibleAndClickableRect(diffsItem, 'RightDock New tab -> Diffs menu item');
  await diffsItem.click();

  await tabSelect.waitFor({ state: 'visible', timeout: 10_000 });
  if ((await tabSelect.getAttribute('aria-selected')) !== 'true') {
    await assertVisibleAndClickableRect(tabSelect, 'RightDock Diffs tab');
    await tabSelect.click();
  }
  return true;
}

async function auditCodeViewport(page, artifactsDir, tag, width, height) {
  await page.setViewportSize({ width, height });
  await page.waitForTimeout(180);

  await assertFullHeightShellChrome(page, `${tag} (${width}x${height})`);
  await assertNoHorizontalOverflow(page, `${tag} (${width}x${height})`, [
    '[data-testid="center-shell-header"]',
    '[data-testid="workspace-status-bar"]',
    'section.workspace-pane-canvas',
    'section.code-empty',
    'section.empty-roster-surface',
    '[data-testid="app-browser-sidebar"]',
  ]);

  const trailingBtns = page.locator('[data-testid="center-shell-header"] .center-shell-header__trailing button');
  if ((await trailingBtns.count()) >= 2) {
    await assertNoSiblingOverlap(
      trailingBtns,
      `CenterShellHeader trailing controls at ${tag}`,
      { minCount: 2 },
    );
  }

  await captureArtifactScreenshot(page, artifactsDir, tag);
}

async function openFilesRightDockTab(page) {
  const tabSelect = page.locator('.side-panel-tab[data-kind="files"] button.side-panel-tab__select');
  if (await tabSelect.isVisible().catch(() => false)) {
    await assertVisibleAndClickableRect(tabSelect, 'RightDock Files tab');
    await tabSelect.click();
    return true;
  }

  const newTabBtn = page.locator('button[aria-label="New tab"]').first();
  if (!(await newTabBtn.isVisible().catch(() => false))) {
    const toggleBtn = page.locator('[data-testid="side-panel-toggle"]');
    if (!(await toggleBtn.isVisible().catch(() => false))) {
      return false;
    }
    await assertVisibleAndClickableRect(toggleBtn, 'TitleBar side panel toggle');
    await toggleBtn.click();
    await newTabBtn.waitFor({ state: 'visible', timeout: 10_000 });
  }

  if (await tabSelect.isVisible().catch(() => false)) {
    await assertVisibleAndClickableRect(tabSelect, 'RightDock Files tab');
    await tabSelect.click();
    return true;
  }

  await assertVisibleAndClickableRect(newTabBtn, 'RightDock New tab button for Files');
  await newTabBtn.click();
  const newTabMenu = page.locator('[role="menu"][aria-label="New tab"]');
  await newTabMenu.waitFor({ state: 'visible', timeout: 5_000 });
  const filesItem = newTabMenu
    .locator('[role="menuitem"]')
    .filter({ has: page.locator('.ui-menu__row-title', { hasText: /^Files$/ }) })
    .first();
  if (!(await filesItem.isVisible().catch(() => false))) {
    await page.keyboard.press('Escape');
    return false;
  }
  await assertVisibleAndClickableRect(filesItem, 'RightDock New tab -> Files menu item');
  await filesItem.click();
  await page.locator('[data-testid="side-files"]').waitFor({ state: 'visible', timeout: 10_000 });
  return true;
}

async function generatePlayableWebmInPage(page) {
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const bytes = await page.evaluate(async (useManualFramePush) => {
      const canvas = document.createElement('canvas');
      canvas.width = 320;
      canvas.height = 180;
      canvas.style.cssText =
        'position:fixed;left:0;top:0;width:320px;height:180px;opacity:0.01;pointer-events:none;z-index:99999;';
      document.body.appendChild(canvas);
      try {
        const ctx2d = canvas.getContext('2d');
        const drawFrame = (step) => {
          if (!ctx2d) return;
          ctx2d.fillStyle = '#0f172a';
          ctx2d.fillRect(0, 0, 320, 180);
          ctx2d.fillStyle = '#3b82f6';
          ctx2d.fillRect(20 + step * 14, 42, 92, 96);
          ctx2d.fillStyle = '#f8fafc';
          ctx2d.font = 'bold 20px sans-serif';
          ctx2d.fillText(`Kite Video ${step}`, 124, 98);
        };
        drawFrame(0);
        await new Promise((r) => setTimeout(r, 40));
        const stream = canvas.captureStream(useManualFramePush ? 0 : 15);
        const [videoTrack] = stream.getVideoTracks();
        const mime = MediaRecorder.isTypeSupported('video/webm;codecs=vp8')
          ? 'video/webm;codecs=vp8'
          : 'video/webm';
        const recorder = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 250_000 });
        const chunks = [];
        recorder.ondataavailable = (ev) => {
          if (ev.data && ev.data.size > 0) chunks.push(ev.data);
        };
        const stopped = new Promise((resolve) => {
          recorder.onstop = resolve;
        });
        recorder.start(80);
        for (let i = 1; i <= 14; i += 1) {
          drawFrame(i);
          if (videoTrack && typeof videoTrack.requestFrame === 'function') {
            videoTrack.requestFrame();
          }
          await new Promise((r) => setTimeout(r, 45));
        }
        if (recorder.state === 'recording') {
          try {
            recorder.requestData();
          } catch {
            // Some WebView2 builds flush on stop() only.
          }
          await new Promise((r) => setTimeout(r, 60));
          recorder.stop();
        }
        await stopped;
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(chunks, { type: 'video/webm' });
        const ab = await blob.arrayBuffer();
        return Array.from(new Uint8Array(ab));
      } finally {
        canvas.remove();
      }
    }, attempt === 1);
    if (bytes.length > 0) {
      return Buffer.from(bytes);
    }
    await page.waitForTimeout(150);
  }
  throw new Error('Failed to generate non-empty playable demo.webm in page after 3 attempts.');
}

async function auditFilesViewAndMedia(page, sandbox, artifactsDir) {
  // Generate a real decodable WebM clip inside the sandbox workspace before opening Files.
  const webmBuf = await generatePlayableWebmInPage(page);
  await fs.writeFile(path.join(sandbox.workspaceDir, 'media', 'demo.webm'), webmBuf);

  const opened = await openFilesRightDockTab(page);
  if (!opened) {
    throw new Error('Could not open RightDock Files tab for Files audit.');
  }

  const filesPane = page.locator('[data-testid="side-files"]');
  await filesPane.waitFor({ state: 'visible', timeout: 10_000 });

  // Wait for root tree items (folders sorted before files: assets, media, vite.config.ts)
  const viteRow = filesPane.locator('.files-tree-row', { hasText: 'vite.config.ts' }).first();
  await viteRow.waitFor({ state: 'visible', timeout: 10_000 });
  await assertVisibleAndClickableRect(viteRow, 'Files tree vite.config.ts row');
  await viteRow.click();

  const header = filesPane.locator('[data-testid="files-unified-header"]');
  await header.waitFor({ state: 'visible', timeout: 10_000 });
  await header.locator('button[aria-label="Edit"]').waitFor({ state: 'visible', timeout: 10_000 });

  // Assert single-row unified header geometry even in narrow docked width (no stacked second breadcrumb bar)
  const headerMetrics = await page.evaluate(() => {
    const hdr = document.querySelector('[data-testid="files-unified-header"]');
    const treeHdr = document.querySelector('.files-tree-header');
    const stackedCrumbs = document.querySelectorAll('.files-breadcrumbs:not(.files-breadcrumbs--inline)').length;
    const activeCrumb = hdr?.querySelector('.files-breadcrumb-btn.active');
    const rect = hdr?.getBoundingClientRect();
    const treeRect = treeHdr?.getBoundingClientRect();
    const crumbRect = activeCrumb?.getBoundingClientRect();
    return {
      height: rect ? Math.round(rect.height) : 0,
      treeHeight: treeRect ? Math.round(treeRect.height) : 0,
      stackedCrumbs,
      activeCrumbWidth: crumbRect ? Math.round(crumbRect.width) : 0,
    };
  });
  if (headerMetrics.stackedCrumbs !== 0) {
    throw new Error(`Expected 0 stacked breadcrumb rows above header, found ${headerMetrics.stackedCrumbs}`);
  }
  if (headerMetrics.height < 28 || headerMetrics.height > 44) {
    throw new Error(`Expected single-row unified header height 28-44px, got ${headerMetrics.height}px`);
  }
  if (headerMetrics.treeHeight > 0 && Math.abs(headerMetrics.height - headerMetrics.treeHeight) > 1) {
    throw new Error(
      `Expected aligned tree header and file header heights (<=1px delta), got tree=${headerMetrics.treeHeight}px vs editor=${headerMetrics.height}px`
    );
  }
  if (headerMetrics.activeCrumbWidth < 40) {
    throw new Error(`Expected active filename breadcrumb visible (>=40px), got ${headerMetrics.activeCrumbWidth}px`);
  }

  await assertNoSiblingOverlap(
    header.locator('.files-header-actions button:visible'),
    'Files unified header action buttons (docked)',
    { minCount: 2 },
  );
  await assertNoHorizontalOverflow(page, 'Files text view docked (1366x840)', ['[data-testid="side-files"]']);
  await captureArtifactScreenshot(page, artifactsDir, '03a-files-docked-1366x840');

  await header.locator('button[aria-label="Reveal"]').waitFor({ state: 'visible', timeout: 10_000 });
  await assertNoSiblingOverlap(
    header.locator('.files-header-actions > button'),
    'Files unified header action buttons (expanded)',
    { minCount: 4 },
  );
  await assertNoHorizontalOverflow(page, 'Files text view expanded (1366x840)', ['[data-testid="side-files"]']);
  await captureArtifactScreenshot(page, artifactsDir, '03-files-unified-header-1366x840');

  // Open assets/kite-symbol.png and inspect image viewer + zoom + checkerboard + accurate metadata
  const assetsDir = filesPane.locator('.files-tree-row', { hasText: /^assets$/ }).first();
  await assertVisibleAndClickableRect(assetsDir, 'Files tree assets folder');
  await assetsDir.click();
  const pngRow = filesPane.locator('.files-tree-row', { hasText: 'kite-symbol.png' }).first();
  await pngRow.waitFor({ state: 'visible', timeout: 10_000 });
  await pngRow.click();

  const imgPreview = filesPane.locator('[data-testid="files-image-preview"]');
  await imgPreview.waitFor({ state: 'visible', timeout: 10_000 });
  await page.waitForFunction(
    () => {
      const img = document.querySelector('[data-testid="files-image-preview"] img');
      return Boolean(img && img.complete && img.naturalWidth > 0);
    },
    null,
    { timeout: 10_000 },
  );
  const statusText = (await filesPane.locator('[data-testid="files-status-meta"]').textContent()) || '';
  if (statusText.includes('1 line')) {
    throw new Error(`Image footer must not display "1 line", got: ${statusText}`);
  }
  const checkerBtn = imgPreview.locator('button[aria-label="Toggle transparency grid"]');
  await assertVisibleAndClickableRect(checkerBtn, 'Image viewer checkerboard toggle');
  await checkerBtn.click();
  await captureArtifactScreenshot(page, artifactsDir, '04-files-image-preview-1366x840');

  // Open media folder -> test video (demo.webm) and audio (tone.wav) over live kite-media Range protocol
  const mediaDir = filesPane.locator('.files-tree-row', { hasText: /^media$/ }).first();
  await assertVisibleAndClickableRect(mediaDir, 'Files tree media folder');
  await mediaDir.click();

  const videoRow = filesPane.locator('.files-tree-row', { hasText: 'demo.webm' }).first();
  await videoRow.waitFor({ state: 'visible', timeout: 10_000 });
  await videoRow.click();

  const videoPreview = filesPane.locator('[data-testid="files-video-preview"]');
  await videoPreview.waitFor({ state: 'visible', timeout: 10_000 });
  const videoCheck = await page.evaluate(async () => {
    const vid = document.querySelector('[data-testid="files-video-preview"] video');
    if (!vid) return { ok: false, reason: 'missing video element' };
    const src = vid.getAttribute('src') || '';
    const rangeRes = await fetch(src, { headers: { Range: 'bytes=0-31' } });
    return {
      ok: rangeRes.status === 206,
      status: rangeRes.status,
      contentRange: rangeRes.headers.get('content-range'),
      src,
    };
  });
  if (!videoCheck.ok) {
    throw new Error(`Expected kite-media HTTP 206 Range response for video, got: ${JSON.stringify(videoCheck)}`);
  }
  await page.waitForFunction(
    () => {
      const vid = document.querySelector('[data-testid="files-video-preview"] video');
      return Boolean(vid && vid.readyState >= 1 && vid.videoWidth > 0);
    },
    null,
    { timeout: 10_000 },
  );
  await captureArtifactScreenshot(page, artifactsDir, '05-files-video-preview-1366x840');

  const audioRow = filesPane.locator('.files-tree-row', { hasText: 'tone.wav' }).first();
  await audioRow.waitFor({ state: 'visible', timeout: 10_000 });
  await audioRow.click();
  const audioPreview = filesPane.locator('[data-testid="files-audio-preview"]');
  await audioPreview.waitFor({ state: 'visible', timeout: 10_000 });
  await page.waitForFunction(
    () => {
      const aud = document.querySelector('[data-testid="files-audio-preview"] audio');
      return Boolean(aud && aud.readyState >= 1 && Number.isFinite(aud.duration) && aud.duration > 0);
    },
    null,
    { timeout: 10_000 },
  );
  await captureArtifactScreenshot(page, artifactsDir, '06-files-audio-preview-1366x840');

  // Verify open-files switcher pill in the single unified header (4 files open now)
  const openTabsBtn = header.locator('button[aria-label$="open files"]');
  await assertVisibleAndClickableRect(openTabsBtn, 'Files open-tabs switcher');
  await openTabsBtn.click();
  await filesPane.locator('[role="menu"][aria-label="Open files"]').waitFor({ state: 'visible', timeout: 5_000 });
  await page.keyboard.press('Escape');

  // Verify clicking a relative image link inside a Markdown file preserves the left file tree
  const docsDir = filesPane.locator('.files-tree-row', { hasText: /^docs$/ }).first();
  await assertVisibleAndClickableRect(docsDir, 'Files tree docs folder');
  await docsDir.click();
  const guideRow = filesPane.locator('.files-tree-row', { hasText: 'guide.md' }).first();
  await guideRow.waitFor({ state: 'visible', timeout: 10_000 });
  await guideRow.click();

  const mdImageLink = filesPane.locator('.markdown-rendered-view a', { hasText: 'Kite Symbol' }).first();
  await mdImageLink.waitFor({ state: 'visible', timeout: 10_000 });
  const mdHeaderChecks = await page.evaluate(() => {
    const hdr = document.querySelector('[data-testid="files-unified-header"]');
    const activeCrumb = hdr?.querySelector('.files-breadcrumb-btn.active');
    const seg = hdr?.querySelector('.files-segmented');
    const hdrRect = hdr?.getBoundingClientRect();
    const segRect = seg?.getBoundingClientRect();
    return {
      activeCrumbWidth: activeCrumb ? Math.round(activeCrumb.getBoundingClientRect().width) : 0,
      segFitsInsideHeader: Boolean(
        hdrRect &&
          segRect &&
          segRect.top >= hdrRect.top - 0.5 &&
          segRect.bottom <= hdrRect.bottom + 0.5
      ),
      segHeight: segRect ? Math.round(segRect.height) : 0,
      hdrHeight: hdrRect ? Math.round(hdrRect.height) : 0,
    };
  });
  if (mdHeaderChecks.activeCrumbWidth < 40) {
    throw new Error(`Expected guide.md active breadcrumb visible (>=40px) next to tree, got ${mdHeaderChecks.activeCrumbWidth}px`);
  }
  if (!mdHeaderChecks.segFitsInsideHeader) {
    throw new Error(
      `Expected Rendered|Source segmented pill to fit inside unified header without overflow, got seg=${mdHeaderChecks.segHeight}px inside hdr=${mdHeaderChecks.hdrHeight}px`
    );
  }
  await assertNoHorizontalOverflow(page, 'Files markdown preview docked with tree (1366x840)', ['[data-testid="side-files"]']);
  await captureArtifactScreenshot(page, artifactsDir, '06a-files-md-preview-with-tree-1366x840');
  await assertVisibleAndClickableRect(mdImageLink, 'Markdown inline image link');
  await mdImageLink.click();

  await imgPreview.waitFor({ state: 'visible', timeout: 10_000 });
  const treeVisibleAfterMdClick = await filesPane.locator('.files-tree-panel').isVisible();
  if (!treeVisibleAfterMdClick) {
    throw new Error('Expected left file tree (.files-tree-panel) to stay visible after clicking image link inside .md');
  }
  await assertNoHorizontalOverflow(page, 'Files after .md image link (1366x840)', ['[data-testid="side-files"]']);
  await captureArtifactScreenshot(page, artifactsDir, '06b-files-md-image-tree-preserved-1366x840');

  // Verify Back and Forward navigation buttons live inside the file unified header and navigate smoothly
  const backBtn = header.locator('button[aria-label="Back"]');
  const forwardBtn = header.locator('button[aria-label="Forward"]');
  await assertVisibleAndClickableRect(backBtn, 'Files header Back button');
  const backTitle = (await backBtn.getAttribute('title')) || '';
  if (!backTitle.includes('guide.md')) {
    throw new Error(`Expected Back button tooltip to reference guide.md, got: ${JSON.stringify(backTitle)}`);
  }
  await backBtn.click();
  await filesPane.locator('.markdown-rendered-view').waitFor({ state: 'visible', timeout: 10_000 });

  await assertVisibleAndClickableRect(forwardBtn, 'Files header Forward button');
  const forwardTitle = (await forwardBtn.getAttribute('title')) || '';
  if (!forwardTitle.includes('kite-symbol.png')) {
    throw new Error(`Expected Forward button tooltip to reference kite-symbol.png, got: ${JSON.stringify(forwardTitle)}`);
  }
  await forwardBtn.click();
  await imgPreview.waitFor({ state: 'visible', timeout: 10_000 });

  // Verify external absolute .md + external image link under .gemini/brain resolve fast with readable filename
  const externalBoardPath = path.join(sandbox.homeDir, '.gemini', 'brain', 'board-session', 'visual-board.md');
  const extStartMs = Date.now();
  await page.evaluate((candidatePath) => {
    window.dispatchEvent(
      new CustomEvent('kite:open-right-dock-file', {
        detail: {
          candidate: candidatePath,
          workspaceId: 'e2e-files-workspace-01',
          collapseTree: false,
        },
      }),
    );
  }, externalBoardPath);
  const extImgLink = filesPane.locator('.markdown-rendered-view a', { hasText: 'Key Art Preview' }).first();
  await extImgLink.waitFor({ state: 'visible', timeout: 5_000 });
  const extMdElapsedMs = Date.now() - extStartMs;
  if (extMdElapsedMs > 3000) {
    throw new Error(`Expected external .md preview to load quickly (<3000ms), took ${extMdElapsedMs}ms`);
  }
  const extCrumbCheck = await page.evaluate(() => {
    const crumb = document.querySelector('[data-testid="files-unified-header"] .files-breadcrumb-btn.active');
    return {
      text: crumb?.textContent?.trim() || '',
      width: crumb ? Math.round(crumb.getBoundingClientRect().width) : 0,
    };
  });
  if (!extCrumbCheck.text.includes('visual-board.md') || extCrumbCheck.width < 50) {
    throw new Error(`Expected external visual-board.md breadcrumb visible (>=50px), got ${JSON.stringify(extCrumbCheck)}`);
  }
  await assertNoHorizontalOverflow(page, 'Files external .md header (1366x840)', ['[data-testid="side-files"]']);
  await captureArtifactScreenshot(page, artifactsDir, '06d-files-external-md-header-1366x840');
  await assertVisibleAndClickableRect(extImgLink, 'External markdown image link');
  await extImgLink.click();
  await imgPreview.waitFor({ state: 'visible', timeout: 5_000 });
  await backBtn.click();
  await extImgLink.waitFor({ state: 'visible', timeout: 5_000 });

  // Verify chat/bus folder link reopens a collapsed tree, expands ancestors + target folder, and highlights it
  const hideTreeBtn = filesPane.locator('button[aria-label="Hide file tree"]');
  await assertVisibleAndClickableRect(hideTreeBtn, 'Files Hide file tree toggle');
  await hideTreeBtn.click();
  await filesPane.locator('.files-tree-panel').waitFor({ state: 'hidden', timeout: 5_000 });

  await page.evaluate(() => {
    window.dispatchEvent(
      new CustomEvent('kite:open-right-dock-file', {
        detail: {
          candidate: 'docs/nested/',
          workspaceId: 'e2e-files-workspace-01',
        },
      }),
    );
  });

  await filesPane.locator('.files-tree-panel').waitFor({ state: 'visible', timeout: 10_000 });
  const nestedFolderRow = filesPane
    .locator('.files-tree-row.files-tree-row--folder-focused[data-relative-path="docs/nested"]')
    .first();
  await nestedFolderRow.waitFor({ state: 'visible', timeout: 10_000 });
  const nestedChildRow = filesPane.locator('.files-tree-row', { hasText: 'notes.txt' }).first();
  await nestedChildRow.waitFor({ state: 'visible', timeout: 10_000 });
  const nestedDraggable = await nestedFolderRow.getAttribute('draggable');
  if (nestedDraggable !== 'true') {
    throw new Error(`Expected revealed folder row to be draggable="true", got ${JSON.stringify(nestedDraggable)}`);
  }
  const entriesCheck = await page.evaluate(async () => {
    const invoke = window.__TAURI_INTERNALS__?.invoke;
    if (typeof invoke !== 'function') return { ok: false, reason: 'missing tauri invoke' };
    const res = await invoke('list_workspace_entries', {
      request: { supportedSchemaVersion: 1, workspaceId: 'e2e-files-workspace-01' },
    });
    const top = Array.isArray(res?.topLevelFolders) ? res.topLevelFolders : [];
    const folders = Array.isArray(res?.folders) ? res.folders : [];
    const files = Array.isArray(res?.files) ? res.files : [];
    const hasRootMeta = typeof res?.rootPath === 'string' && res.rootPath.length > 0 && typeof res?.rootName === 'string' && res.rootName.length > 0;
    return {
      ok: hasRootMeta && top.includes('docs') && folders.includes('docs/nested') && files.includes('docs/nested/notes.txt'),
      rootPath: res?.rootPath,
      rootName: res?.rootName,
      top,
      folders,
      files,
    };
  });
  if (!entriesCheck.ok) {
    throw new Error(`Expected list_workspace_entries IPC to return workspace folders & files, got: ${JSON.stringify(entriesCheck)}`);
  }
  await assertNoHorizontalOverflow(page, 'Files after folder link reveal (1366x840)', ['[data-testid="side-files"]']);
  await captureArtifactScreenshot(page, artifactsDir, '06c-files-folder-link-reveal-1366x840');

  // Verify compact viewport layout for Files view
  await page.setViewportSize({ width: 960, height: 680 });
  await page.waitForTimeout(180);
  await assertNoHorizontalOverflow(page, 'Files compact view (960x680)', ['[data-testid="side-files"]']);
  await captureArtifactScreenshot(page, artifactsDir, '07-files-compact-960x680');
  await page.setViewportSize({ width: 1366, height: 840 });
}

async function auditRightDockDiffsReviewFirst(page, artifactsDir) {
  const diffsContainer = page.locator('.diffs-container').first();
  await diffsContainer.waitFor({ state: 'visible', timeout: 15_000 });

  // Wait for initial git changes to load so DiffsView is mounted and listening
  await diffsContainer.locator('article.diff-file-card').first().waitFor({ state: 'visible', timeout: 15_000 });

  // Dispatch a chat-style Open diff focus request targeting vite.config.ts and verify review-first auto-expand.
  await page.evaluate(() => {
    window.dispatchEvent(
      new CustomEvent('kite:open-right-dock-diffs', {
        detail: {
          workspaceId: 'e2e-files-workspace-01',
          workspaceName: 'kite-sandbox',
          focusPaths: ['vite.config.ts'],
          selectedPath: 'vite.config.ts',
        },
      }),
    );
  });

  const commitToggle = diffsContainer.locator('[data-testid="diffs-commit-drawer-toggle"]');
  await commitToggle.waitFor({ state: 'visible', timeout: 10_000 });
  const commitExpanded = await commitToggle.getAttribute('aria-expanded');
  if (commitExpanded !== 'false') {
    throw new Error(`Expected review-first commit drawer collapsed by default, got aria-expanded=${commitExpanded}`);
  }

  // Focused file card must auto-expand with Shadow DOM diff rendered
  const focusedCard = diffsContainer.locator('article.diff-file-card[data-path="vite.config.ts"]');
  await focusedCard.waitFor({ state: 'visible', timeout: 10_000 });
  await page.waitForFunction(
    () => {
      const card = document.querySelector('article.diff-file-card[data-path="vite.config.ts"]');
      if (!card || card.getAttribute('data-collapsed') !== 'false') return false;
      const host = card.querySelector('diffs-container');
      const text = Array.from(host?.shadowRoot?.querySelectorAll('[data-code]') ?? [])
        .map((n) => n.textContent || '')
        .join('\n');
      return text.includes('sourcemap');
    },
    null,
    { timeout: 10_000 },
  );

  await assertNoHorizontalOverflow(page, 'RightDock Diffs review-first expanded (1366x840)', [
    '[data-testid="app-browser-sidebar"]',
    '.diffs-container',
  ]);
  const toolbarGeometry = await page.evaluate(() => {
    const left = document.querySelector('.diffs-toolbar-left')?.getBoundingClientRect();
    const right = document.querySelector('.diffs-toolbar-right')?.getBoundingClientRect();
    return {
      ok: Boolean(left && right && left.right <= right.left + 1),
      leftRight: left ? Math.round(left.right) : null,
      rightLeft: right ? Math.round(right.left) : null,
    };
  });
  if (!toolbarGeometry.ok) {
    throw new Error(`Expected zero overlap between .diffs-toolbar-left and .diffs-toolbar-right, got: ${JSON.stringify(toolbarGeometry)}`);
  }
  await captureArtifactScreenshot(page, artifactsDir, '01a-diffs-review-first-1366x840');

  // Verify expandable commit drawer opens cleanly on click and closes cleanly
  await assertVisibleAndClickableRect(commitToggle, 'Diffs commit drawer toggle');
  await commitToggle.click();
  await diffsContainer.locator('.diffs-commit-textarea').waitFor({ state: 'visible', timeout: 5_000 });
  await captureArtifactScreenshot(page, artifactsDir, '01b-diffs-commit-drawer-open-1366x840');
  await commitToggle.click();
  await diffsContainer.locator('.diffs-commit-textarea').waitFor({ state: 'hidden', timeout: 5_000 });

  // Clear turn focus to view all modified files cleanly
  const showAllBtn = diffsContainer.locator('.diffs-turn-focus-bar__clear');
  if (await showAllBtn.isVisible().catch(() => false)) {
    await assertVisibleAndClickableRect(showAllBtn, 'Diffs show all files button');
    await showAllBtn.click();
  }
}

/**
 * @param {{
 *   page: import('playwright-core').Page,
 *   sandbox: import('../sandbox.mjs').DesktopSandbox,
 *   artifactsDir: string,
 *   pageErrors: string[],
 * }} ctx
 */
export async function run(ctx) {
  const { page, sandbox, artifactsDir, pageErrors } = ctx;

  await assertNativeTauriShell(page);
  await waitForBootCoverCleared(page);
  await page.setViewportSize({ width: 1366, height: 840 });

  // 1. Switch to Code work mode via Command Palette (legacy top-bar Code|Thread toggle retired).
  await assertFullHeightShellChrome(page, 'CODE-DIFFS-01 initial shell');
  await switchWorkModeViaCommandPalette(page, 'code');

  // 2. Wait for CodeWorkspace (pane canvas, empty workspace launcher, or CodeHome) to mount.
  await page.waitForFunction(
    () =>
      Boolean(
        document.querySelector('section.workspace-pane-canvas') ||
          document.querySelector('section.code-empty') ||
          document.querySelector('section.empty-roster-surface'),
      ),
    null,
    { timeout: 15_000 },
  );

  // 3. Audit RightDock Dashboard/Prompts primary buttons & opaque New tab menu, then open Diffs & Files.
  await auditRightDockPrimaryButtonsAndNewTabMenu(page, artifactsDir);
  await openDiffsRightDockTab(page);
  await auditRightDockDiffsReviewFirst(page, artifactsDir);

  await auditCodeViewport(page, artifactsDir, '01-code-mode-1366x840', 1366, 840);
  await auditCodeViewport(page, artifactsDir, '02-code-mode-compact-960x680', 960, 680);

  await page.setViewportSize({ width: 1366, height: 840 });
  await auditFilesViewAndMedia(page, sandbox, artifactsDir);

  if (pageErrors.length > 0) {
    throw new Error(`Uncaught page errors during CODE-DIFFS-01:\n${pageErrors.join('\n')}`);
  }
}
