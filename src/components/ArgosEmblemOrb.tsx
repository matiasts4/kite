import React from 'react';
import { getPackPixelSpriteDataUri } from '../lib/pack/packPixelPack';
import type { PackPixelState } from '../lib/packCharacters';
import {
  toPixelFxSpriteBudgetMode,
  usePixelFxBudget,
} from '../lib/pixelfx/pixelFxPrefs';
import {
  PixelCharacterV2Sprite,
  isBakedPixelCharacterPreset,
  mapArgosStateToPixelFx,
  type ArgosPixelFxState,
  type BakedCharacterPreset,
} from './pixelfx/PixelFxCharacterStage';
import { PixelFxSprite } from './pixelfx/PixelFxSprite';
import { usePackPixelPreset } from './ui/PackCharacterAvatar';
import { useCharacterPackRegistryVersion } from '../lib/pack/characterPackRegistry';

export interface ArgosEmblemOrbProps {
  state?: string;
  size?: number;
  /** Render as a crisp zero-animation static thumbnail (used inside Settings picker grid). */
  thumbnail?: boolean;
}

function resolveEmblemTone(state: string): string {
  switch (state) {
    case 'listening':
      return 'var(--argos-tone-listening, #2ed1fa)';
    case 'thinking':
      return 'var(--argos-tone-thinking, #a37aff)';
    case 'speaking':
      return 'var(--argos-tone-speaking, #38e0bd)';
    case 'connecting':
      return 'var(--argos-tone-connecting, #f2b852)';
    case 'error':
      return 'var(--status-failed, #ef4444)';
    case 'idle':
    case 'muted':
      return 'var(--argos-tone-idle, #9eacc7)';
    default:
      return 'var(--accent, #6badff)';
  }
}

function resolveEmblemPixelState(state: string): PackPixelState {
  switch (state) {
    case 'error':
      return 'issue';
    case 'muted':
      return 'retired';
    case 'connecting':
      return 'needs_you';
    case 'idle':
      return 'waiting';
    default:
      return 'working';
  }
}

function resolveArgosPixelFxState(state: string): ArgosPixelFxState {
  switch (state) {
    case 'listening':
      return 'listening';
    case 'thinking':
      return 'thinking';
    case 'speaking':
      return 'speaking';
    case 'connecting':
      return 'connecting';
    case 'error':
      return 'error';
    case 'idle':
    case 'muted':
    case 'connected':
    default:
      return 'idle';
  }
}

/**
 * Canonical Argos Emblem renderer for the floating assistant,
 * HeroCard preview, VoicePickerModal, and Settings thumbnail tile.
 * Uses zero WebGL contexts and zero JS rAF loops: pairs the 40x40 3/4-view
 * Pack V2 Alpha sprite (or alternate user pixel preset) with depth-layered
 * 12-fps baked PixelFX driven by ArgosOrb's CSS variables (--orb-level, --orb-shift-x/y).
 */
export const ArgosEmblemOrb: React.FC<ArgosEmblemOrbProps> = ({
  state = 'connected',
  size = 72,
  thumbnail = false,
}) => {
  const [pixelPreset] = usePackPixelPreset();
  const [pixelFxBudget] = usePixelFxBudget();
  useCharacterPackRegistryVersion();
  const tone = resolveEmblemTone(state);
  const pixelState = resolveEmblemPixelState(state);
  const fxState = resolveArgosPixelFxState(state);
  const { fxId } = mapArgosStateToPixelFx(fxState);

  const useBakedStrip = isBakedPixelCharacterPreset(pixelPreset);
  const bakedPreset: BakedCharacterPreset | null = useBakedStrip ? pixelPreset : null;
  const effectiveBudget = thumbnail ? 'reduced' : toPixelFxSpriteBudgetMode(pixelFxBudget);
  const showPixelFx = pixelFxBudget !== 'off' && state !== 'muted';
  const fxSize = Math.round(size * 0.96);
  const actorWidth =
    bakedPreset === 'prowl'
      ? Math.round(size * 0.86)
      : useBakedStrip
        ? size === 72
          ? 48
          : Math.round(size * 0.67)
        : Math.round(size * 0.56);
  const actorHeight =
    bakedPreset === 'prowl'
      ? Math.round(actorWidth * (48 / 64))
      : actorWidth;
  const legacySpriteUri = useBakedStrip
    ? ''
    : getPackPixelSpriteDataUri('coordinator', pixelState, pixelPreset);
  const engineAttr =
    bakedPreset === 'prowl'
      ? 'pixelfx-prowl'
      : useBakedStrip
        ? 'v2-sculpted'
        : 'preset-svg';

  return (
    <span
      className={[
        'argos-emblem',
        `argos-emblem--${state}`,
        thumbnail ? 'argos-emblem--thumbnail' : '',
        useBakedStrip ? 'argos-emblem--v2' : '',
        bakedPreset === 'prowl' ? 'argos-emblem--prowl' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      style={{ '--argos-emblem-tone': tone } as React.CSSProperties}
      data-emblem-state={state}
      data-pack-render="pixel"
      data-pack-preset={pixelPreset}
      data-pack-engine={engineAttr}
      data-pixelfx-budget={pixelFxBudget}
      aria-hidden="true"
    >
      <span className="argos-emblem__plate" />
      <span className="argos-emblem__rim" />
      {!thumbnail && <span className="argos-emblem__ripple" />}

      <span className="argos-emblem__stage argos-emblem__stage--pixelfx">
        {showPixelFx && (
          <PixelFxSprite
            fxId={fxId}
            layer="back"
            size={fxSize}
            budgetMode={effectiveBudget}
          />
        )}

        <span className="argos-emblem__actor">
          {bakedPreset ? (
            <PixelCharacterV2Sprite
              archetype="coordinator"
              state={pixelState}
              preset={bakedPreset}
              size={actorHeight}
              width={actorWidth}
              height={actorHeight}
              budgetMode={effectiveBudget}
            />
          ) : (
            <img
              src={legacySpriteUri}
              alt=""
              width={actorWidth}
              height={actorHeight}
              className="argos-emblem__img argos-emblem__img--pixel"
              data-pack-render="pixel"
              data-pack-preset={pixelPreset}
              decoding="async"
              draggable={false}
            />
          )}
        </span>

        {showPixelFx && (
          <PixelFxSprite
            fxId={fxId}
            layer="front"
            size={fxSize}
            budgetMode={effectiveBudget}
          />
        )}
      </span>
    </span>
  );
};
