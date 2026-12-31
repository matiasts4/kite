import React, { useEffect, useRef } from 'react';
import { getPackPixelSpriteDataUri } from '../lib/pack/packPixelPack';
import type { PackPixelState } from '../lib/packCharacters';
import {
  toPixelFxSpriteBudgetMode,
  usePixelFxBudget,
} from '../lib/pixelfx/pixelFxPrefs';
import {
  PixelCharacterV2Sprite,
  getBakedCharacterAura,
  isBakedPixelCharacterPreset,
  mapArgosStateToAuraPhase,
  mapArgosStateToPixelFx,
  useCharacterPowerCast,
  type ArgosPixelFxState,
  type BakedCharacterPreset,
} from './pixelfx/PixelFxCharacterStage';
import { PixelFxAuraSprite, PixelFxSprite } from './pixelfx/PixelFxSprite';
import { usePackPixelPreset } from './ui/PackCharacterAvatar';
import { useCharacterPackRegistryVersion } from '../lib/pack/characterPackRegistry';
import { isStudio3DCharacterPack } from '../lib/pack/studio3dCharacterPacks';
import { useStudio3DPrefs } from './agent-presence/studio3d/studio3dPrefs';
import { Studio3DPackActor } from './ui/Studio3DPackActor';

export interface ArgosEmblemOrbProps {
  state?: string;
  size?: number;
  /** Render as a crisp zero-animation static thumbnail (used inside Settings picker grid). */
  thumbnail?: boolean;
  /** Increment to cast the active coordinator character's signature PixelFX power. */
  castTrigger?: number;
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
  castTrigger = 0,
}) => {
  const [rawPixelPreset] = usePackPixelPreset();
  const studio3dEnabled = useStudio3DPrefs().qualityMode !== 'off';
  const pixelPreset =
    !studio3dEnabled && isStudio3DCharacterPack(rawPixelPreset) ? 'pack' : rawPixelPreset;
  const [pixelFxBudget] = usePixelFxBudget();
  useCharacterPackRegistryVersion();
  const tone = resolveEmblemTone(state);
  const pixelState = resolveEmblemPixelState(state);
  const fxState = resolveArgosPixelFxState(state);
  const { fxId } = mapArgosStateToPixelFx(fxState);

  const isStudio3D = isStudio3DCharacterPack(pixelPreset);
  const useBakedStrip = !isStudio3D && isBakedPixelCharacterPreset(pixelPreset);
  const bakedPreset: BakedCharacterPreset | null = useBakedStrip ? pixelPreset : null;
  const auraPhase = mapArgosStateToAuraPhase(fxState);
  const customAura = bakedPreset
    ? getBakedCharacterAura(bakedPreset, 'coordinator', auraPhase)
    : null;
  const effectiveTone = customAura?.accent || tone;
  const isIdleEmblem =
    state === 'idle' || state === 'connected' || state === 'muted';
  const effectiveBudget =
    thumbnail || isIdleEmblem ? 'reduced' : toPixelFxSpriteBudgetMode(pixelFxBudget);
  const { casting, castKey, powerEntry, castPower } = useCharacterPowerCast(
    !thumbnail ? bakedPreset : null,
    'coordinator',
    effectiveBudget,
  );
  const prevCastTriggerRef = useRef(castTrigger);
  useEffect(() => {
    if (!thumbnail && prevCastTriggerRef.current !== castTrigger) {
      prevCastTriggerRef.current = castTrigger;
      if (castTrigger > 0) castPower();
    }
  }, [castPower, castTrigger, thumbnail]);
  const showPixelFx = !isStudio3D && pixelFxBudget !== 'off' && state !== 'muted';
  const fxSize = Math.round(size * 0.96);
  const actorWidth = isStudio3D
    ? Math.round(size * 0.72)
    : bakedPreset === 'prowl'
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
  const legacySpriteUri =
    isStudio3D || useBakedStrip
      ? ''
      : getPackPixelSpriteDataUri('coordinator', pixelState, pixelPreset);
  const engineAttr = isStudio3D
    ? 'studio3d'
    : bakedPreset === 'prowl'
      ? 'pixelfx-prowl'
      : useBakedStrip
        ? 'v2-sculpted'
        : 'preset-svg';
  const renderAttr = isStudio3D ? 'studio3d' : 'pixel';

  return (
    <span
      className={[
        'argos-emblem',
        `argos-emblem--${state}`,
        thumbnail ? 'argos-emblem--thumbnail' : '',
        isStudio3D ? 'argos-emblem--studio3d' : '',
        useBakedStrip ? 'argos-emblem--v2' : '',
        bakedPreset === 'prowl' ? 'argos-emblem--prowl' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      style={{ '--argos-emblem-tone': effectiveTone } as React.CSSProperties}
      data-emblem-state={state}
      data-pack-render={renderAttr}
      data-pack-preset={pixelPreset}
      data-pack-engine={engineAttr}
      data-pixelfx-budget={pixelFxBudget}
      data-pixelfx-aura-phase={customAura ? auraPhase : undefined}
      data-pixelfx-aura-source={customAura ? 'character-pack' : undefined}
      data-casting-power={casting ? 'true' : undefined}
      data-power-name={casting && powerEntry ? powerEntry.powerName : undefined}
      aria-hidden="true"
    >
      <span className="argos-emblem__plate" />
      <span className="argos-emblem__rim" />
      {!thumbnail && <span className="argos-emblem__ripple" />}

      <span className="argos-emblem__stage argos-emblem__stage--pixelfx">
        {showPixelFx &&
          (customAura ? (
            <PixelFxAuraSprite
              aura={customAura}
              layer="back"
              size={fxSize}
              budgetMode={effectiveBudget}
            />
          ) : (
            <PixelFxSprite
              fxId={fxId}
              layer="back"
              size={fxSize}
              budgetMode={effectiveBudget}
            />
          ))}

        <span className="argos-emblem__actor">
          {isStudio3D ? (
            <Studio3DPackActor
              presetId={pixelPreset}
              archetype="coordinator"
              pixelState={pixelState}
              size={actorWidth}
              mode="snapshot"
              triggerKey={castTrigger}
              className="argos-emblem__studio3d"
            />
          ) : bakedPreset ? (
            <PixelCharacterV2Sprite
              archetype="coordinator"
              state={pixelState}
              preset={bakedPreset}
              size={actorHeight}
              width={actorWidth}
              height={actorHeight}
              budgetMode={effectiveBudget}
              casting={casting}
              castKey={castKey}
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

        {showPixelFx &&
          (customAura ? (
            <PixelFxAuraSprite
              aura={customAura}
              layer="front"
              size={fxSize}
              budgetMode={effectiveBudget}
            />
          ) : (
            <PixelFxSprite
              fxId={fxId}
              layer="front"
              size={fxSize}
              budgetMode={effectiveBudget}
            />
          ))}
      </span>
    </span>
  );
};
