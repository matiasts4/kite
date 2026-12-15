import React from 'react';
import {
  KITE_PIXELFX_MANIFEST,
  type KitePixelFxId,
} from '../../lib/pixelfx/kitePixelFxManifest.generated';
import type { KiteCharacterAuraEntry } from '../../lib/pack/characterPackRegistry';
import './pixel-fx.css';

export type PixelFxBudgetMode = 'balanced' | 'eco' | 'reduced';
export type PixelFxLayerKind = 'back' | 'front';

export interface PixelFxSpriteProps {
  fxId: KitePixelFxId;
  layer: PixelFxLayerKind;
  size?: number;
  budgetMode?: PixelFxBudgetMode;
  paused?: boolean;
  /** Increment to cleanly replay a one-shot strip via CSS animation restart without JS timers. */
  replayKey?: number;
  className?: string;
}

/**
 * Ultra-low-overhead GPU-composited horizontal sprite-strip player for baked Kite PixelFX.
 * Uses 0 JS requestAnimationFrame loops, 0 Canvas 2D putImageData calls, and 0 WebGL contexts:
 * a single `<img>` translates across N discrete steps on the compositor thread and auto-pauses
 * when minimized, in reduced-motion mode, or in eco-idle mode.
 */
export const PixelFxSprite: React.FC<PixelFxSpriteProps> = React.memo(
  ({
    fxId,
    layer,
    size = 96,
    budgetMode = 'balanced',
    paused = false,
    replayKey = 0,
    className = '',
  }) => {
    const entry = KITE_PIXELFX_MANIFEST[fxId];
    const src = layer === 'back' ? entry.backSrc : entry.frontSrc;
    if (!src) return null;

    const isEcoStaticIdle = budgetMode === 'eco' && fxId === 'pack-idle';
    const isStatic = paused || budgetMode === 'reduced' || isEcoStaticIdle;
    const effectiveDurationMs =
      budgetMode === 'eco' ? Math.round(entry.durationMs * 1.8) : entry.durationMs;

    // Pick a crisp hero frame when frozen in reduced/eco-idle mode (avoid empty frame 0 on one-shots)
    const staticFrameIndex = entry.loop ? Math.floor(entry.frames * 0.25) : Math.floor(entry.frames * 0.2);
    const staticShiftPct = -((staticFrameIndex / entry.frames) * 100);

    const style = {
      '--px-size': `${size}px`,
      '--px-frames': entry.frames,
      '--px-dur': `${effectiveDurationMs}ms`,
      '--px-iter': entry.loop ? 'infinite' : '1',
      '--px-static-shift': `${staticShiftPct.toFixed(4)}%`,
    } as React.CSSProperties;

    return (
      <span
        key={entry.loop ? `${fxId}-${layer}` : `${fxId}-${layer}-${replayKey}`}
        className={[
          'kite-pxfx',
          `kite-pxfx--${layer}`,
          entry.loop ? 'kite-pxfx--loop' : 'kite-pxfx--oneshot',
          isStatic ? 'kite-pxfx--static' : 'kite-pxfx--playing',
          className,
        ]
          .filter(Boolean)
          .join(' ')}
        style={style}
        aria-hidden="true"
        data-testid={`pixelfx-${fxId}-${layer}`}
        data-pixelfx-id={fxId}
        data-pixelfx-layer={layer}
        data-pixelfx-budget={budgetMode}
        data-pixelfx-frames={entry.frames}
      >
        <img
          src={src}
          alt=""
          width={entry.width * entry.frames}
          height={entry.height}
          className="kite-pxfx__strip"
          decoding="async"
          draggable={false}
        />
      </span>
    );
  },
);

PixelFxSprite.displayName = 'PixelFxSprite';

export interface PixelFxAuraSpriteProps {
  aura: KiteCharacterAuraEntry;
  layer: PixelFxLayerKind;
  size?: number;
  budgetMode?: PixelFxBudgetMode;
  paused?: boolean;
  className?: string;
}

/**
 * Zero-rAF GPU-composited horizontal sprite-strip player for per-character pack phase auras.
 * Reuses the exact `.kite-pxfx` CSS `steps()` pipeline without Canvas or JS animation loops.
 */
export const PixelFxAuraSprite: React.FC<PixelFxAuraSpriteProps> = React.memo(
  ({
    aura,
    layer,
    size = 96,
    budgetMode = 'balanced',
    paused = false,
    className = '',
  }) => {
    const src = layer === 'back' ? aura.backSrc : aura.frontSrc;
    if (!src) return null;

    const isEcoStaticIdle = budgetMode === 'eco' && aura.phase === 'idle';
    const isStatic = paused || budgetMode === 'reduced' || isEcoStaticIdle;
    const effectiveDurationMs =
      budgetMode === 'eco' ? Math.round(aura.durationMs * 1.8) : aura.durationMs;

    const staticFrameIndex = Math.floor(aura.frames * 0.25);
    const staticShiftPct = aura.frames > 0 ? -((staticFrameIndex / aura.frames) * 100) : 0;

    const style = {
      '--px-size': `${size}px`,
      '--px-frames': aura.frames,
      '--px-dur': `${effectiveDurationMs}ms`,
      '--px-iter': 'infinite',
      '--px-static-shift': `${staticShiftPct.toFixed(4)}%`,
    } as React.CSSProperties;

    return (
      <span
        key={`char-aura-${aura.phase}-${layer}`}
        className={[
          'kite-pxfx',
          `kite-pxfx--${layer}`,
          'kite-pxfx--loop',
          isStatic ? 'kite-pxfx--static' : 'kite-pxfx--playing',
          className,
        ]
          .filter(Boolean)
          .join(' ')}
        style={style}
        aria-hidden="true"
        data-testid={`pixelfx-char-aura-${aura.phase}-${layer}`}
        data-pixelfx-aura-phase={aura.phase}
        data-pixelfx-layer={layer}
        data-pixelfx-budget={budgetMode}
        data-pixelfx-frames={aura.frames}
        data-pixelfx-source="character-pack"
      >
        <img
          src={src}
          alt=""
          width={aura.width * aura.frames}
          height={aura.height}
          className="kite-pxfx__strip"
          decoding="async"
          draggable={false}
        />
      </span>
    );
  },
);

PixelFxAuraSprite.displayName = 'PixelFxAuraSprite';
