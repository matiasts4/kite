import {
  assertNativeTauriShell,
  assertNoHorizontalOverflow,
  assertNoSiblingOverlap,
  assertVisibleAndClickableRect,
  captureArtifactScreenshot,
  waitForBootCoverCleared,
} from '../assertions.mjs';
import { prepareFakeDriverSandbox } from '../fake-driver/setup.mjs';
import {
  enterActiveThreadComposer,
  waitForThreadSurfaceSettled,
} from '../helpers/thread-helpers.mjs';

export const meta = {
  id: 'THINKING-EFFORT-01',
  title: 'Verify rounded draggable dynamic ThinkingEffortSelector across models, providers, orchestrator roles, and viewports',
};

const SCENARIO = {
  rules: [],
};

export const launchOptions = {
  setupSandbox: async (sandbox) => {
    await prepareFakeDriverSandbox(sandbox, SCENARIO);
  },
};

/**
 * @param {{
 *   page: import('playwright-core').Page,
 *   artifactsDir: string,
 *   pageErrors: string[],
 * }} ctx
 */
export async function run(ctx) {
  const { page, artifactsDir, pageErrors } = ctx;

  await assertNativeTauriShell(page);
  await waitForBootCoverCleared(page);

  await page.setViewportSize({ width: 1366, height: 840 });
  await enterActiveThreadComposer(page);
  await waitForThreadSurfaceSettled(page, { expectDraft: true });

  const modelCombo = page.locator('.chat-surface--thread button[role="combobox"][aria-label="Model"]').first();
  await assertVisibleAndClickableRect(modelCombo, 'Model combobox trigger');
  await modelCombo.click();

  const modelDialog = page.locator('div[role="dialog"][aria-label="Select model and provider"]');
  await modelDialog.waitFor({ state: 'visible', timeout: 10_000 });

  // 1. Select Antigravity -> Gemini 4 Neon (4 tiers: Low, Medium, High, Very High)
  const agyBtn = modelDialog.locator('button[aria-label="Antigravity"]');
  await assertVisibleAndClickableRect(agyBtn, 'Antigravity provider rail button');
  await agyBtn.click();

  const geminiNeonOption = modelDialog.locator('[role="option"]', { hasText: 'Gemini 4 Neon' }).first();
  await assertVisibleAndClickableRect(geminiNeonOption, 'Gemini 4 Neon option');
  await geminiNeonOption.click();
  await modelDialog.waitFor({ state: 'hidden', timeout: 5_000 });

  // Reopen unified popover and test click + pointer-drag scrubbing + Reset
  await modelCombo.click();
  await modelDialog.waitFor({ state: 'visible', timeout: 10_000 });
  const effortSection = modelDialog.locator('[data-testid="model-picker-effort-section"]');
  await effortSection.waitFor({ state: 'visible', timeout: 10_000 });

  const radios4 = effortSection.getByRole('radio');
  if ((await radios4.count()) !== 4) {
    throw new Error(`Expected 4 dynamic effort stops for Gemini 4 Neon, got ${await radios4.count()}`);
  }
  // Wait for the 80ms composerMenu entrance drift (4px -> 0px) to settle before recording baseline geometry.
  await page.waitForTimeout(140);
  const initialDialogBox = await modelDialog.boundingBox();
  if (!initialDialogBox) {
    throw new Error('Expected open modelDialog to have a measurable bounding box');
  }
  const assertModalSizeStable = async (phase) => {
    const currentBox = await modelDialog.boundingBox();
    if (!currentBox) {
      throw new Error(`ModelPickerPopover disappeared during ${phase}`);
    }
    const dh = Math.abs(currentBox.height - initialDialogBox.height);
    const dw = Math.abs(currentBox.width - initialDialogBox.width);
    const dy = Math.abs(currentBox.y - initialDialogBox.y);
    if (dh > 0.5 || dw > 0.5 || dy > 0.5) {
      throw new Error(
        `ModelPickerPopover shifted/resized during ${phase}: expected ${initialDialogBox.width}x${initialDialogBox.height}@y=${initialDialogBox.y}, got ${currentBox.width}x${currentBox.height}@y=${currentBox.y}`,
      );
    }
  };

  const xhighRadio = effortSection.getByRole('radio', { name: 'Very High' });
  await assertVisibleAndClickableRect(xhighRadio, 'Very High stop');
  await xhighRadio.click();
  // Park mouse outside the rail so assertions verify committed state, never hover preview.
  await page.mouse.move(24, 24);
  await page.waitForTimeout(260);

  if ((await xhighRadio.getAttribute('aria-checked')) !== 'true') {
    throw new Error('Expected clicking Very High radio stop to commit aria-checked="true"');
  }
  if ((await effortSection.locator('button[aria-label="Reset to default effort"]').count()) !== 0) {
    throw new Error('Expected no Reset to default effort button in ThinkingEffortSelector header');
  }
  if ((await effortSection.locator('.kite-thinking-selector__badge, .kite-thinking-rail__float-tag').count()) !== 0) {
    throw new Error('Expected no redundant tier badge or floating tag above the thinking rail');
  }
  const selectorRoot = effortSection.locator('.kite-thinking-selector');
  const veryHighTone = await selectorRoot.getAttribute('data-tone');
  if (veryHighTone !== 'peak') {
    throw new Error(`Expected peak tone on Very High, got: ${veryHighTone}`);
  }
  if ((await selectorRoot.getAttribute('data-elevated')) !== 'true') {
    throw new Error('Expected data-elevated="true" on Very High for deep purple aura & wave effects');
  }
  const chromaAura = effortSection.locator('.kite-thinking-rail__chroma-aura');
  if ((await chromaAura.count()) !== 1) {
    throw new Error('Expected transient outer aura (.kite-thinking-rail__chroma-aura) on Very High entry');
  }
  const auraPerfCheck = await chromaAura.evaluate((el) => {
    const cs = getComputedStyle(el);
    return { opacity: Number.parseFloat(cs.opacity), filter: cs.filter };
  });
  if (!(auraPerfCheck.opacity > 0.35)) {
    throw new Error(`Expected outer aura to be visibly active (~260ms after Very High entry), got opacity=${auraPerfCheck.opacity}`);
  }
  if (auraPerfCheck.filter !== 'none') {
    throw new Error(`Expected zero CSS filter:blur pass on outer aura for 120fps WebView2 perf, got filter=${auraPerfCheck.filter}`);
  }
  if ((await effortSection.locator('.kite-thinking-rail__impact-burst').count()) !== 1) {
    throw new Error('Expected clean single-ring impact burst (.kite-thinking-rail__impact-burst) on Very High entry');
  }
  if ((await effortSection.locator('.kite-thinking-rail__flow-lane').count()) < 8) {
    throw new Error('Expected flowing luminous micro-particles inside the bar on Very High');
  }
  if ((await effortSection.locator('.kite-thinking-rail__sheen--ambient').count()) !== 1) {
    throw new Error('Expected periodic diagonal glass sheen sweep inside the bar on Very High');
  }
  // Verify track height matches or exceeds circular thumb diameter concentrically
  const trackBox = await effortSection.locator('.kite-thinking-rail__track').boundingBox();
  const thumbBox = await effortSection.locator('.kite-thinking-rail__thumb').boundingBox();
  if (!trackBox || !thumbBox) {
    throw new Error('Expected both .kite-thinking-rail__track and .kite-thinking-rail__thumb to have measurable rects');
  }
  if (trackBox.height < thumbBox.height) {
    throw new Error(
      `Expected rounded track height (${trackBox.height}px) >= circular thumb height (${thumbBox.height}px)`,
    );
  }
  const veryHighText = await effortSection.innerText();
  if (!veryHighText.includes('Intensive multi-step reasoning and verification')) {
    throw new Error(`Expected Very High description after click, got: ${veryHighText}`);
  }
  await captureArtifactScreenshot(page, artifactsDir, '01-thinking-standard-very-high-1366x840');
  await assertModalSizeStable('Very High chromatic burst peak');

  // Verify the ~2s chromatic shockwave is genuinely transient and fades back cleanly
  await page.waitForTimeout(2000);
  const settledAuraOpacity = await chromaAura.evaluate((el) => Number.parseFloat(getComputedStyle(el).opacity));
  if (!(settledAuraOpacity < 0.05)) {
    throw new Error(`Expected ~2s chromatic aura to dissipate cleanly after 2.2s, got opacity=${settledAuraOpacity}`);
  }
  await assertModalSizeStable('Very High settled after 2s burst');

  // Real pointer-drag scrubbing: Very High -> Low (studio blue gradient start, non-elevated)
  const rail = effortSection.locator('.kite-thinking-rail');
  const railBox = await assertVisibleAndClickableRect(rail, 'Rounded draggable thinking rail');
  const railMidY = railBox.y + railBox.height / 2;
  const channelWidth = railBox.width - 26;
  await page.mouse.move(railBox.x + railBox.width - 13, railMidY);
  await page.mouse.down();
  // Check stability mid-drag across High and Medium (where Default pill appears!)
  await page.mouse.move(railBox.x + 13 + channelWidth * 0.67, railMidY, { steps: 4 });
  await assertModalSizeStable('mid-drag over High');
  await page.mouse.move(railBox.x + 13 + channelWidth * 0.33, railMidY, { steps: 4 });
  await assertModalSizeStable('mid-drag over Medium (Default badge)');
  await page.mouse.move(railBox.x + 13, railMidY, { steps: 4 });
  await assertModalSizeStable('mid-drag over Low');
  await page.mouse.up();
  await page.mouse.move(24, 24);
  await page.waitForTimeout(260);
  await assertModalSizeStable('Low settled');

  if ((await effortSection.getByRole('radio', { name: 'Low' }).getAttribute('aria-checked')) !== 'true') {
    throw new Error('Expected pointer drag left to commit Low aria-checked="true"');
  }
  const lowTone = await selectorRoot.getAttribute('data-tone');
  if (lowTone !== 'low') {
    throw new Error(`Expected blue low tone on Low, got: ${lowTone}`);
  }
  if ((await selectorRoot.getAttribute('data-elevated')) === 'true') {
    throw new Error('Expected Low to stay inside core blue->violet gradient without elevated wave state');
  }
  const lowText = await effortSection.innerText();
  if (!lowText.includes('Quick responses with focused reasoning')) {
    throw new Error(`Expected pointer drag left to commit Low, got: ${lowText}`);
  }
  await captureArtifactScreenshot(page, artifactsDir, '01b-thinking-low-blue-1366x840');

  // Mid-rail drag & halfway release: Low -> drop ~62% toward High -> smoothly settles to High (indigo-violet end of gradient)
  await page.mouse.move(railBox.x + 13, railMidY);
  await page.mouse.down();
  await page.mouse.move(railBox.x + 13 + channelWidth * 0.62, railMidY, { steps: 10 });
  await assertModalSizeStable('mid-drag halfway release');
  await page.mouse.up();
  await page.mouse.move(24, 24);
  await page.waitForTimeout(280);
  await assertModalSizeStable('High settled');

  if ((await effortSection.getByRole('radio', { name: 'High', exact: true }).getAttribute('aria-checked')) !== 'true') {
    throw new Error('Expected mid-rail drag release near High to settle smoothly on High');
  }
  const highTone = await selectorRoot.getAttribute('data-tone');
  if (highTone !== 'high') {
    throw new Error(`Expected indigo-violet high tone on High, got: ${highTone}`);
  }
  if ((await selectorRoot.getAttribute('data-elevated')) === 'true') {
    throw new Error('Expected High to stay at end of core gradient (elevated waves start past High)');
  }
  await captureArtifactScreenshot(page, artifactsDir, '01c-thinking-high-gradient-1366x840');

  // Drag back right to Very High and close popover to verify minimized composer pill
  await page.mouse.move(railBox.x + 13 + channelWidth * 0.66, railMidY);
  await page.mouse.down();
  await page.mouse.move(railBox.x + railBox.width - 13, railMidY, { steps: 10 });
  await page.mouse.up();
  await page.mouse.move(24, 24);
  await page.waitForTimeout(260);

  if ((await xhighRadio.getAttribute('aria-checked')) !== 'true') {
    throw new Error('Expected dragging right to commit Very High aria-checked="true"');
  }

  await page.keyboard.press('Escape');
  await modelDialog.waitFor({ state: 'hidden', timeout: 5_000 });

  const comboText = await modelCombo.innerText();
  if (!comboText.includes('Gemini 4 Neon') || !comboText.includes('Very High')) {
    throw new Error(`Expected minimized trigger pill to show Gemini 4 Neon + Very High, got: ${comboText}`);
  }
  await captureArtifactScreenshot(page, artifactsDir, '02-thinking-composer-closed-1366x840');

  // 2. Switch dynamically to Claude Opus 5.5 (3 tiers -> clamps Very High to High)
  await modelCombo.click();
  await modelDialog.waitFor({ state: 'visible', timeout: 10_000 });
  const opusOption = modelDialog.locator('[role="option"]', { hasText: 'Claude Opus 5.5' }).first();
  await opusOption.evaluate((el) => el.scrollIntoView({ block: 'nearest' }));
  await assertVisibleAndClickableRect(opusOption, 'Claude Opus 5.5 option');
  await opusOption.click();
  await modelDialog.waitFor({ state: 'hidden', timeout: 5_000 });

  await modelCombo.click();
  await modelDialog.waitFor({ state: 'visible', timeout: 10_000 });
  await effortSection.waitFor({ state: 'visible', timeout: 10_000 });
  if ((await effortSection.getByRole('radio').count()) !== 3) {
    throw new Error(`Expected 3 dynamic effort stops for Claude Opus 5.5, got ${await effortSection.getByRole('radio').count()}`);
  }
  const opusText = await effortSection.innerText();
  if (!opusText.includes('Deep reasoning and thorough analysis')) {
    throw new Error(`Expected Very High to clamp cleanly to High on Opus 5.5, got: ${opusText}`);
  }
  await captureArtifactScreenshot(page, artifactsDir, '03-thinking-3tier-clamped-1366x840');

  // 3. Switch dynamically to Orchestrator (Neon) -> compact rounded selector inside Planner/Executor
  const orchOption = modelDialog.locator('[role="option"]', { hasText: 'Orchestrator (Neon)' }).first();
  await orchOption.evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await page.waitForTimeout(60);
  await assertVisibleAndClickableRect(orchOption, 'Orchestrator (Neon) option');
  await orchOption.click();

  const orchSection = modelDialog.locator('[data-testid="model-picker-orchestrator-section"]');
  await orchSection.waitFor({ state: 'visible', timeout: 10_000 });
  await page.waitForTimeout(160);
  const orchBox = await modelDialog.boundingBox();
  if (!orchBox || orchBox.y < 44) {
    throw new Error(`Orchestrator unified popover overlapped TitleBar (y=${orchBox?.y ?? 'null'})`);
  }
  await captureArtifactScreenshot(page, artifactsDir, '04-thinking-orchestrator-1366x840');

  // 4. Switch dynamically to Codex -> provider-level dynamic effort on Automatic
  const codexBtn = modelDialog.locator('button[aria-label="Codex"]');
  if ((await codexBtn.count()) > 0) {
    await assertVisibleAndClickableRect(codexBtn, 'Codex provider rail button');
    await codexBtn.click();
    await page.waitForTimeout(200);
    await effortSection.waitFor({ state: 'visible', timeout: 10_000 });
    if ((await effortSection.getByRole('radio').count()) !== 4) {
      throw new Error(`Expected 4 provider-level effort stops for Codex Automatic, got ${await effortSection.getByRole('radio').count()}`);
    }
    await captureArtifactScreenshot(page, artifactsDir, '05-thinking-codex-provider-1366x840');
  }

  // 5. Compact viewport (960x680) geometry check with popover open
  await page.setViewportSize({ width: 960, height: 680 });
  await page.waitForTimeout(220);
  await captureArtifactScreenshot(page, artifactsDir, '06-thinking-compact-960x680');

  await assertNoHorizontalOverflow(page, 'THINKING-EFFORT-01 (960x680)', [
    '.titlebar',
    'section.chat-surface--thread',
    '.kite-composer-shell',
  ]);
  await assertNoSiblingOverlap(
    page.locator('fieldset[aria-label="Work mode"] button'),
    'TitleBar Work mode buttons (960x680)',
    { minCount: 2 },
  );

  await page.keyboard.press('Escape');
  await modelDialog.waitFor({ state: 'hidden', timeout: 5_000 });

  if (pageErrors.length > 0) {
    throw new Error(`Uncaught page errors during THINKING-EFFORT-01: ${pageErrors.join(' | ')}`);
  }
}
