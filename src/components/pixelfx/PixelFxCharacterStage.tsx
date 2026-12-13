import React, { useEffect, useState, useSyncExternalStore } from 'react';
import {
  getPackPixelSpriteDataUri,
  getPixelPackVersion,
  isPixelPackLoaded,
  loadPixelPack,
  normalizePackPixelPreset,
  subscribePixelPackLoad,
  type PackPixelArchetype,
  type PackPixelPreset,
  type PackPixelPresetInput,
} from '../../lib/pack/packPixelPack';
import type { PackPixelState } from '../../lib/packCharacters';
import type { KitePixelFxId } from '../../lib/pixelfx/kitePixelFxManifest.generated';
import {
  KITE_CHARACTERS_V2_MANIFEST,
  type KiteCharacterStripEntry,
  type KiteCharacterV2Archetype,
  type KiteCharacterV2State,
} from '../../lib/pixelfx/kiteCharactersManifest.generated';
import { KITE_PROWL_V3_MANIFEST } from '../../lib/pixelfx/kiteProwlManifest.generated';
import {
  getInstalledCharacterPackEntry,
  isInstalledCharacterPack,
  useCharacterPackRegistryVersion,
} from '../../lib/pack/characterPackRegistry';
import { PixelFxSprite, type PixelFxBudgetMode } from './PixelFxSprite';
import './pixel-fx.css';

export type ArgosPixelFxState =
  | 'listening'
  | 'thinking'
  | 'speaking'
  | 'connecting'
  | 'idle'
  | 'error';

export type CharacterRenderEngine = 'v2-sculpted' | 'legacy-24px';

export function mapArgosStateToPixelFx(state: ArgosPixelFxState): {
  fxId: KitePixelFxId;
  pixelState: PackPixelState;
  acting: string;
} {
  switch (state) {
    case 'listening':
      return { fxId: 'argos-listening', pixelState: 'working', acting: 'working' };
    case 'thinking':
      return { fxId: 'argos-thinking', pixelState: 'working', acting: 'thinking' };
    case 'speaking':
      return { fxId: 'argos-speaking', pixelState: 'working', acting: 'speaking' };
    case 'connecting':
      return { fxId: 'pack-warp', pixelState: 'needs_you', acting: 'warp' };
    case 'error':
      return { fxId: 'pack-glitch', pixelState: 'issue', acting: 'glitch' };
    case 'idle':
    default:
      return { fxId: 'pack-idle', pixelState: 'waiting', acting: 'idle' };
  }
}

export function mapPackStateToPixelFx(state: PackPixelState): {
  fxId: KitePixelFxId | null;
  acting: string;
} {
  switch (state) {
    case 'working':
      return { fxId: 'pack-working', acting: 'working' };
    case 'waiting':
      return { fxId: 'pack-idle', acting: 'idle' };
    case 'needs_you':
      return { fxId: 'pack-alert', acting: 'alert' };
    case 'done':
      return { fxId: 'pack-complete', acting: 'done' };
    case 'issue':
      return { fxId: 'pack-glitch', acting: 'glitch' };
    case 'retired':
    default:
      return { fxId: null, acting: 'retired' };
  }
}

export type BakedCharacterPreset = PackPixelPreset;

export const BAKED_CHARACTER_MANIFESTS: Record<
  'pack' | 'prowl',
  Record<KiteCharacterV2Archetype, Record<KiteCharacterV2State, KiteCharacterStripEntry>>
> = {
  pack: KITE_CHARACTERS_V2_MANIFEST,
  prowl: KITE_PROWL_V3_MANIFEST,
};

export function isBakedPixelCharacterPreset(
  preset: string,
): preset is BakedCharacterPreset {
  return (
    preset === 'pack' ||
    preset === 'prowl' ||
    isInstalledCharacterPack(preset)
  );
}

export function getBakedCharacterEntry(
  preset: BakedCharacterPreset,
  archetype: PackPixelArchetype,
  state: KiteCharacterV2State,
): KiteCharacterStripEntry {
  if (preset === 'prowl') return KITE_PROWL_V3_MANIFEST[archetype][state];
  if (preset === 'pack') return KITE_CHARACTERS_V2_MANIFEST[archetype][state];
  const dynamic = getInstalledCharacterPackEntry(preset, archetype, state);
  if (dynamic) return dynamic;
  return KITE_CHARACTERS_V2_MANIFEST[archetype][state];
}

function toV2Archetype(archetype: PackPixelArchetype): KiteCharacterV2Archetype {
  return archetype;
}

function useEnsurePixelPack(presetInput?: PackPixelPresetInput) {
  const normalized = normalizePackPixelPreset(presetInput);
  useSyncExternalStore(subscribePixelPackLoad, getPixelPackVersion, getPixelPackVersion);
  useEffect(() => {
    if (!isPixelPackLoaded(normalized)) {
      void loadPixelPack(normalized);
    }
  }, [normalized]);
  return normalized;
}

interface PixelCharacterV2SpriteProps {
  archetype: KiteCharacterV2Archetype;
  state: KiteCharacterV2State;
  preset?: BakedCharacterPreset;
  size: number;
  width?: number;
  height?: number;
  budgetMode: PixelFxBudgetMode;
}

/**
 * Plays our sculpted 40x40 3/4-view ("The Pack") and 48x36 quadruped ("Pack · Side Prowl")
 * 8-frame baked character strips using pure GPU compositor `transform: translate3d(-100%, 0, 0)`
 * + `steps(8, end)` with 0 JS rAF loops.
 */
export const PixelCharacterV2Sprite: React.FC<PixelCharacterV2SpriteProps> = React.memo(
  ({ archetype, state, preset = 'pack', size, width, height, budgetMode }) => {
    useCharacterPackRegistryVersion();
    const entry = getBakedCharacterEntry(preset, archetype, state);
    const isStatic =
      budgetMode === 'reduced' ||
      state === 'retired' ||
      (budgetMode === 'eco' && state === 'waiting');
    const effectiveDurMs = budgetMode === 'eco' ? Math.round(entry.durationMs * 1.75) : entry.durationMs;
    const renderHeight = height ?? size;
    const renderWidth =
      width ??
      (entry.width === entry.height
        ? renderHeight
        : Math.round(renderHeight * (entry.width / entry.height)));

    const style = {
      '--px-size': `${renderHeight}px`,
      '--px-w': `${renderWidth}px`,
      '--px-h': `${renderHeight}px`,
      '--px-frames': entry.frames,
      '--px-dur': `${effectiveDurMs}ms`,
      '--px-iter': 'infinite',
      '--px-static-shift': '0%',
    } as React.CSSProperties;

    return (
      <span
        className={[
          'kite-pxchar-v2',
          preset === 'prowl' ? 'kite-pxchar-v2--prowl' : '',
          isStatic ? 'kite-pxfx--static' : 'kite-pxfx--playing',
        ]
          .filter(Boolean)
          .join(' ')}
        style={style}
        data-testid={`pixelfx-char-v2-${archetype}`}
        data-char-engine={preset === 'prowl' ? 'pixelfx-prowl' : 'v2-sculpted'}
        data-char-preset={preset}
        data-char-state={state}
      >
        <img
          src={entry.src}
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
PixelCharacterV2Sprite.displayName = 'PixelCharacterV2Sprite';

export interface PixelFxArgosStageProps {
  state: ArgosPixelFxState;
  characterEngine?: CharacterRenderEngine;
  preset?: PackPixelPresetInput;
  size?: number;
  budgetMode?: PixelFxBudgetMode;
  voiceLevel?: number;
  burstKey?: number;
  onClick?: () => void;
  className?: string;
}

/**
 * Depth-layered PixelFX stage for Argos Assistant:
 * Back PixelFX Strip -> 40x40 3/4 Animated Argos Alpha (or legacy 24px pack) -> Front PixelFX Strip.
 */
export const PixelFxArgosStage: React.FC<PixelFxArgosStageProps> = ({
  state,
  characterEngine = 'v2-sculpted',
  preset = 'pack',
  size = 112,
  budgetMode = 'balanced',
  voiceLevel = 0,
  burstKey = 0,
  onClick,
  className = '',
}) => {
  const resolvedPreset = useEnsurePixelPack(preset);
  useCharacterPackRegistryVersion();
  const { fxId, pixelState, acting } = mapArgosStateToPixelFx(state);
  const spriteUri = getPackPixelSpriteDataUri('coordinator', pixelState, resolvedPreset);
  const [localBurst, setLocalBurst] = useState(0);
  const effectiveBurst = burstKey + localBurst;
  const useBaked = characterEngine === 'v2-sculpted' && isBakedPixelCharacterPreset(resolvedPreset);
  const bakedPreset: BakedCharacterPreset = isBakedPixelCharacterPreset(resolvedPreset)
    ? resolvedPreset
    : 'pack';
  const actorPx = useBaked
    ? bakedPreset === 'prowl'
      ? Math.round(size * 0.58)
      : Math.round(size * 0.68)
    : Math.round(size * 0.48);
  const voiceScale = 1 + Math.min(1, Math.max(0, voiceLevel)) * 0.09;

  const handleClick = () => {
    setLocalBurst((k) => k + 1);
    onClick?.();
  };

  return (
    <span
      className={[
        'kite-pxstage',
        'kite-pxstage--orb',
        characterEngine === 'v2-sculpted' ? 'kite-pxstage--v2' : '',
        `kite-pxstage--acting-${acting}`,
        budgetMode === 'eco' ? 'kite-pxstage--eco' : '',
        budgetMode === 'reduced' ? 'kite-pxstage--reduced' : '',
        onClick ? 'kite-pxstage--interactive' : '',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
      style={
        {
          '--px-stage-size': `${size}px`,
          '--px-actor-size': `${actorPx}px`,
          '--px-voice-scale': voiceScale.toFixed(3),
        } as React.CSSProperties
      }
      role={onClick ? 'button' : 'img'}
      tabIndex={onClick ? 0 : undefined}
      aria-label={`Argos PixelFX (${state})`}
      onClick={handleClick}
      onKeyDown={(e) => {
        if (onClick && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          handleClick();
        }
      }}
      data-testid="pixelfx-argos-stage"
      data-argos-state={state}
      data-char-engine={characterEngine}
      data-pixelfx-budget={budgetMode}
    >
      <PixelFxSprite
        fxId={fxId}
        layer="back"
        size={size}
        budgetMode={budgetMode}
        replayKey={state === 'connecting' ? effectiveBurst : 0}
      />

      <span className="kite-pxstage__actor" key={`${state}-${characterEngine}-${resolvedPreset}-${effectiveBurst}`}>
        {useBaked ? (
          <PixelCharacterV2Sprite
            archetype="coordinator"
            state={pixelState}
            preset={bakedPreset}
            size={actorPx}
            budgetMode={budgetMode}
          />
        ) : (
          <img
            src={spriteUri}
            alt=""
            width={actorPx}
            height={actorPx}
            className="kite-pxstage__sprite"
            decoding="async"
            draggable={false}
          />
        )}
      </span>

      <PixelFxSprite
        fxId={fxId}
        layer="front"
        size={size}
        budgetMode={budgetMode}
        replayKey={state === 'connecting' ? effectiveBurst : 0}
      />

      {effectiveBurst > 0 && state !== 'connecting' && (
        <PixelFxSprite
          fxId="pack-complete"
          layer="front"
          size={size}
          budgetMode={budgetMode}
          replayKey={effectiveBurst}
        />
      )}
    </span>
  );
};

export interface PixelFxPackStageProps {
  archetype: PackPixelArchetype;
  state: PackPixelState;
  characterEngine?: CharacterRenderEngine;
  preset?: PackPixelPresetInput;
  size?: number;
  budgetMode?: PixelFxBudgetMode;
  overrideFxId?: KitePixelFxId | null;
  replayKey?: number;
  label?: string;
  className?: string;
}

/**
 * Depth-layered PixelFX stage for Swarm Pack characters across all 6 archetypes & 6 states.
 */
export const PixelFxPackStage: React.FC<PixelFxPackStageProps> = React.memo(
  ({
    archetype,
    state,
    characterEngine = 'v2-sculpted',
    preset = 'pack',
    size = 96,
    budgetMode = 'balanced',
    overrideFxId,
    replayKey = 0,
    label,
    className = '',
  }) => {
    const resolvedPreset = useEnsurePixelPack(preset);
    useCharacterPackRegistryVersion();
    const mapped = mapPackStateToPixelFx(state);
    const activeFxId = overrideFxId ?? mapped.fxId;
    const acting = overrideFxId === 'pack-warp' ? 'warp' : mapped.acting;
    const spriteUri = getPackPixelSpriteDataUri(archetype, state, resolvedPreset);
    const useBaked = characterEngine === 'v2-sculpted' && isBakedPixelCharacterPreset(resolvedPreset);
    const bakedPreset: BakedCharacterPreset = isBakedPixelCharacterPreset(resolvedPreset)
      ? resolvedPreset
      : 'pack';
    const actorPx = useBaked
      ? bakedPreset === 'prowl'
        ? Math.round(size * 0.62)
        : Math.round(size * 0.72)
      : Math.round(size * 0.5);

    return (
      <span
        className={[
          'kite-pxstage',
          characterEngine === 'v2-sculpted' ? 'kite-pxstage--v2' : '',
          `kite-pxstage--acting-${acting}`,
          budgetMode === 'eco' ? 'kite-pxstage--eco' : '',
          budgetMode === 'reduced' ? 'kite-pxstage--reduced' : '',
          className,
        ]
          .filter(Boolean)
          .join(' ')}
        style={
          {
            '--px-stage-size': `${size}px`,
            '--px-actor-size': `${actorPx}px`,
          } as React.CSSProperties
        }
        role="img"
        aria-label={label ?? `${archetype} (${state})`}
        data-testid={`pixelfx-pack-stage-${archetype}`}
        data-pack-archetype={archetype}
        data-pack-state={state}
        data-char-engine={characterEngine}
        data-pixelfx-budget={budgetMode}
      >
        {activeFxId && (
          <PixelFxSprite
            fxId={activeFxId}
            layer="back"
            size={size}
            budgetMode={budgetMode}
            replayKey={replayKey}
          />
        )}

        <span className="kite-pxstage__actor" key={`${acting}-${characterEngine}-${resolvedPreset}-${replayKey}`}>
          {useBaked ? (
            <PixelCharacterV2Sprite
              archetype={toV2Archetype(archetype)}
              state={state}
              preset={bakedPreset}
              size={actorPx}
              budgetMode={budgetMode}
            />
          ) : (
            <img
              src={spriteUri}
              alt=""
              width={actorPx}
              height={actorPx}
              className="kite-pxstage__sprite"
              decoding="async"
              draggable={false}
            />
          )}
        </span>

        {activeFxId && (
          <PixelFxSprite
            fxId={activeFxId}
            layer="front"
            size={size}
            budgetMode={budgetMode}
            replayKey={replayKey}
          />
        )}
      </span>
    );
  },
);

PixelFxPackStage.displayName = 'PixelFxPackStage';
