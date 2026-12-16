// Kite Code — On-Demand, Diff-Gated Visual Sight for Argos
// Keeps routine voice control at 0 vision tokens and only captures downscaled
// internal visual context (embedded Browser CDP JPEG + safe DOM digest) when asked.

import { invokeFlatCommand, isTauriEnvironment } from '../../ipc';
import { getLiveStageSnapshot, type LiveStageSnapshot } from '../context/stageSnapshot';
import {
  collectVisibleInteractiveElements,
  formatElementTableDigest,
  stripElementRef,
} from '../dom/semanticResolver';
import { captureVisualContextSnapshot } from './companionTransfer';

export interface VisualSightCaptureResult {
  ok: boolean;
  source: 'browser_cdp' | 'stage_dom';
  stageSummary: string;
  domDigest: string;
  imageJpegBase64?: string;
  mimeType?: string;
  sha256?: string;
  unchanged?: boolean;
  skippedByGate?: boolean;
  browserUrl?: string | null;
}

const VISUAL_SIGHT_CUE_RE =
  /\b(mira(?:me|r)?|f[ií]jate|observa|ve(?:s|r)?\s+(?:esto|eso|la\s+pantalla|el\s+browser|el\s+navegador)|qu[eé]\s+(?:[a-z\u00e1\u00e9\u00ed\u00f3\u00fa\u00f1]+\s+)?(?:se\s+ve|ves|dice|hay|muestra|aparece)\s+(?:en\s+)?(?:pantalla|ah[ií]|ac[aá]|el\s+browser|el\s+navegador|la\s+p[aá]gina|esto)|por\s+qu[eé]\s+se\s+ve|se\s+ve\s+(?:feo|mal|raro|cortado|roto|desalineado|transp|chico|grande)|se\s+(?:corta|superpone|solapa|desborda)|captura(?:\s+la)?\s+pantalla|screenshot|look\s+at\s+(?:this|the\s+screen|the\s+browser)|what(?:'s|\s+is)\s+on\s+(?:the\s+)?screen|why\s+does\s+(?:this|it)\s+look)\b/i;

const NON_VISUAL_FAST_COMMAND_RE =
  /^\s*(?:abre|cierra|oculta|esconde|minimiza|muestra|ve\s+a|cambia\s+a|divide|splitea|iguala)\s+(?:el\s+|la\s+|los\s+|las\s+)?(?:dock|sidebar|barra\s+lateral|diffs|settings|ajustes|tareas|tasks|agentes|agents|c[oó]digo|code|hilos|threads|paneles|splits?)\s*[.!?]*$/i;

/**
 * Detects whether a user utterance explicitly calls for visual inspection of the UI or embedded browser.
 */
export function isVisualSightCue(utterance: string): boolean {
  const clean = (utterance || '').trim();
  if (!clean || NON_VISUAL_FAST_COMMAND_RE.test(clean)) {
    return false;
  }
  return VISUAL_SIGHT_CUE_RE.test(clean);
}

/**
 * Fast non-cryptographic FNV-1a 32-bit signature over sampled frame bytes for instant duplicate skipping.
 */
export function computeFrameSignature(payload: string): string {
  const len = payload.length;
  if (len === 0) return 'empty';
  let hash = 0x811c9dc5;
  const stride = Math.max(1, Math.floor(len / 512));
  for (let i = 0; i < len; i += stride) {
    hash ^= payload.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  hash ^= len;
  return `${len}:${(hash >>> 0).toString(16)}`;
}

export class FrameDiffGate {
  private readonly activeIntervalMs: number;
  private readonly idleIntervalMs: number;
  private lastSentAt = -Infinity;
  private lastSignature: string | null = null;

  constructor(options?: { activeIntervalMs?: number; idleIntervalMs?: number }) {
    this.activeIntervalMs = Math.max(250, options?.activeIntervalMs ?? 1000);
    this.idleIntervalMs = Math.max(this.activeIntervalMs, options?.idleIntervalMs ?? 3000);
  }

  public evaluate(
    payload: string,
    options?: { now?: number; active?: boolean; force?: boolean }
  ): { allow: boolean; reason: 'allowed' | 'empty' | 'duplicate' | 'throttled'; signature: string } {
    const trimmed = (payload || '').trim();
    if (!trimmed) {
      return { allow: false, reason: 'empty', signature: 'empty' };
    }
    const now = options?.now ?? Date.now();
    const signature = computeFrameSignature(trimmed);
    if (!options?.force && this.lastSignature === signature) {
      return { allow: false, reason: 'duplicate', signature };
    }
    const minGap = options?.active === false ? this.idleIntervalMs : this.activeIntervalMs;
    if (!options?.force && now - this.lastSentAt < minGap) {
      return { allow: false, reason: 'throttled', signature };
    }
    this.lastSentAt = now;
    this.lastSignature = signature;
    return { allow: true, reason: 'allowed', signature };
  }

  public reset(): void {
    this.lastSentAt = -Infinity;
    this.lastSignature = null;
  }
}

const sharedVisualSightGate = new FrameDiffGate({
  activeIntervalMs: 1000,
  idleIntervalMs: 3000,
});

export function resetVisualSightGateForTests(): void {
  sharedVisualSightGate.reset();
}

/**
 * Captures on-demand internal visual context for Kite Code:
 * 1. Always builds a safe, zero-pixel structured stage + interactive DOM digest (passwords excluded).
 * 2. When the embedded RightDock Browser is visible (or explicitly requested), captures a single
 *    downscaled JPEG via in-process WebView2 CDP with SHA-256 + FrameDiffGate deduplication.
 */
export async function captureInternalVisualSight(options?: {
  stage?: LiveStageSnapshot;
  includeBrowserScreenshot?: boolean;
  force?: boolean;
  quality?: number;
  surfaceId?: string;
}): Promise<VisualSightCaptureResult> {
  const stage = options?.stage ?? getLiveStageSnapshot();
  const visualCtx = captureVisualContextSnapshot({ maxTokens: 140 });
  const domElements = collectVisibleInteractiveElements({ limit: 30 }).map(stripElementRef);
  const domDigest = formatElementTableDigest(domElements, 20);

  const browserLikelyActive =
    options?.includeBrowserScreenshot === true ||
    (options?.includeBrowserScreenshot !== false &&
      Boolean(
        (stage.rightDockVisible && stage.rightDockActiveTab === 'browser') ||
          stage.browserUrl
      ));

  if (browserLikelyActive && isTauriEnvironment()) {
    try {
      const res = await invokeFlatCommand<{
        ok?: boolean;
        unchanged?: boolean;
        sha256?: string;
        mimeType?: string;
        dataBase64?: string;
        url?: string;
      }>('browser_capture_visual_sight', {
        ...(options?.surfaceId ? { surfaceId: options.surfaceId } : {}),
        quality: options?.quality ?? 70,
        dedup: !options?.force,
      });

      if (res?.ok && res.unchanged) {
        return {
          ok: true,
          source: 'browser_cdp',
          stageSummary: visualCtx.summaryText,
          domDigest,
          unchanged: true,
          skippedByGate: true,
          sha256: res.sha256,
          browserUrl: res.url || stage.browserUrl || null,
        };
      }

      if (res?.ok && res.dataBase64) {
        const gate = sharedVisualSightGate.evaluate(res.dataBase64, {
          active: true,
          force: options?.force,
        });
        return {
          ok: true,
          source: 'browser_cdp',
          stageSummary: visualCtx.summaryText,
          domDigest,
          ...(gate.allow ? { imageJpegBase64: res.dataBase64 } : { skippedByGate: true }),
          mimeType: res.mimeType || 'image/jpeg',
          sha256: res.sha256 || gate.signature,
          unchanged: !gate.allow && gate.reason === 'duplicate',
          browserUrl: res.url || stage.browserUrl || null,
        };
      }
    } catch {
      // Fall back gracefully to zero-pixel stage + DOM visual digest
    }
  }

  return {
    ok: true,
    source: 'stage_dom',
    stageSummary: visualCtx.summaryText,
    domDigest,
    browserUrl: stage.browserUrl ?? null,
  };
}
