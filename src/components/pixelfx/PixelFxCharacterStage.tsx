import React, { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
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
  KITE_CHARACTERS_V2_SPECIALS,
  type KiteCharacterPowerEntry,
  type KiteCharacterStripEntry,
  type KiteCharacterV2Archetype,
  type KiteCharacterV2State,
} from '../../lib/pixelfx/kiteCharactersManifest.generated';
import {
  KITE_PROWL_V3_MANIFEST,
  KITE_PROWL_V3_SPECIALS,
} from '../../lib/pixelfx/kiteProwlManifest.generated';
import {
  getInstalledCharacterPackAura,
  getInstalledCharacterPackEntry,
  getInstalledCharacterPackSpecial,
  isInstalledCharacterPack,
  useCharacterPackRegistryVersion,
  type KiteCharacterAuraEntry,
} from '../../lib/pack/characterPackRegistry';
import type { CharacterAuraPhase } from '../../lib/ipc/characterPackCatalog';
import {
  PixelFxAuraSprite,
  PixelFxSprite,
  type PixelFxBudgetMode,
} from './PixelFxSprite';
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

export function mapArgosStateToAuraPhase(state: ArgosPixelFxState): CharacterAuraPhase {
  switch (state) {
    case 'listening':
      return 'active';
    case 'thinking':
    case 'speaking':
      return 'surge';
    case 'connecting':
    case 'error':
      return 'alert';
    case 'idle':
    default:
      return 'idle';
  }
}

export function mapPackStateToAuraPhase(state: PackPixelState): CharacterAuraPhase | null {
  switch (state) {
    case 'waiting':
      return 'idle';
    case 'working':
      return 'active';
    case 'done':
      return 'surge';
    case 'needs_you':
    case 'issue':
      return 'alert';
    case 'retired':
    default:
      return null;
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

export function getBakedCharacterSpecial(
  preset: BakedCharacterPreset,
  archetype: PackPixelArchetype,
): KiteCharacterPowerEntry | null {
  if (preset === 'prowl') return KITE_PROWL_V3_SPECIALS[archetype];
  if (preset === 'pack') return KITE_CHARACTERS_V2_SPECIALS[archetype];
  return getInstalledCharacterPackSpecial(preset, archetype);
}

export function getBakedCharacterAura(
  preset: BakedCharacterPreset,
  archetype: PackPixelArchetype,
  phase: CharacterAuraPhase | null,
): KiteCharacterAuraEntry | null {
  if (!phase || preset === 'pack' || preset === 'prowl') return null;
  return getInstalledCharacterPackAura(preset, archetype, phase);
}

/**
 * Shared zero-rAF hook managing one-shot signature power casting (`special` sprite strip)
 * without restarting the underlying idle/working loop.
 */
export function useCharacterPowerCast(
  preset: BakedCharacterPreset | null,
  archetype: PackPixelArchetype,
  budgetMode: PixelFxBudgetMode,
): {
  casting: boolean;
  castKey: number;
  powerEntry: KiteCharacterPowerEntry | null;
  castPower: () => void;
} {
  useCharacterPackRegistryVersion();
  const powerEntry = preset ? getBakedCharacterSpecial(preset, archetype) : null;
  const [casting, setCasting] = useState(false);
  const [castKey, setCastKey] = useState(0);
  const timerRef = useRef<number | null>(null);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  useEffect(() => {
    setCasting(false);
    clearTimer();
  }, [preset, archetype, clearTimer]);

  useEffect(() => clearTimer, [clearTimer]);

  const castPower = useCallback(() => {
    clearTimer();
    const baseDurMs = powerEntry?.durationMs ?? 960;
    const effectiveDurMs =
      budgetMode === 'eco'
        ? Math.round(baseDurMs * 1.45)
        : budgetMode === 'reduced'
          ? 760
          : baseDurMs;
    setCasting(true);
    setCastKey((k) => k + 1);
    if (typeof window !== 'undefined') {
      timerRef.current = window.setTimeout(() => {
        setCasting(false);
        timerRef.current = null;
      }, effectiveDurMs);
    }
  }, [budgetMode, clearTimer, powerEntry?.durationMs]);

  return { casting, castKey, powerEntry, castPower };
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
  casting?: boolean;
  castKey?: number;
}

/**
 * Plays sculpted 48x48 ("The Pack" / Marketplace packs) and 64x48 quadruped ("Pack · Side Prowl")
 * animated strips (plus optional one-shot 12-fps `special` power strips) using pure GPU compositor
 * `transform: translate3d(-100%, 0, 0)` + `steps(N, end)` with 0 JS rAF loops.
 */
export const PixelCharacterV2Sprite: React.FC<PixelCharacterV2SpriteProps> = React.memo(
  ({
    archetype,
    state,
    preset = 'pack',
    size,
    width,
    height,
    budgetMode,
    casting = false,
    castKey = 0,
  }) => {
    useCharacterPackRegistryVersion();
    const specialEntry = casting ? getBakedCharacterSpecial(preset, archetype) : null;
    const isPowerCast = Boolean(casting && specialEntry);
    const entry = isPowerCast && specialEntry
      ? specialEntry
      : getBakedCharacterEntry(preset, archetype, state);
    const isStatic = isPowerCast
      ? budgetMode === 'reduced'
      : budgetMode === 'reduced' ||
        state === 'retired' ||
        (budgetMode === 'eco' && state === 'waiting');
    const effectiveDurMs = isPowerCast
      ? budgetMode === 'eco'
        ? Math.round(entry.durationMs * 1.45)
        : entry.durationMs
      : budgetMode === 'eco'
        ? Math.round(entry.durationMs * 1.75)
        : entry.durationMs;
    const renderHeight = height ?? size;
    const renderWidth =
      width ??
      (entry.width === entry.height
        ? renderHeight
        : Math.round(renderHeight * (entry.width / entry.height)));
    const staticShiftPct = isPowerCast
      ? -((Math.floor(entry.frames * 0.58) / entry.frames) * 100)
      : 0;

    const style = {
      '--px-size': `${renderHeight}px`,
      '--px-w': `${renderWidth}px`,
      '--px-h': `${renderHeight}px`,
      '--px-frames': entry.frames,
      '--px-dur': `${effectiveDurMs}ms`,
      '--px-iter': isPowerCast ? '1' : 'infinite',
      '--px-static-shift': `${staticShiftPct.toFixed(4)}%`,
      ...(isPowerCast && specialEntry?.powerAccent
        ? { '--px-power-accent': specialEntry.powerAccent }
        : {}),
    } as React.CSSProperties;

    return (
      <span
        key={isPowerCast ? `power-${preset}-${archetype}-${castKey}` : undefined}
        className={[
          'kite-pxchar-v2',
          preset === 'prowl' ? 'kite-pxchar-v2--prowl' : '',
          isPowerCast ? 'kite-pxchar-v2--casting kite-pxfx--oneshot' : '',
          isStatic ? 'kite-pxfx--static' : 'kite-pxfx--playing',
        ]
          .filter(Boolean)
          .join(' ')}
        style={style}
        data-testid={`pixelfx-char-v2-${archetype}`}
        data-char-engine={preset === 'prowl' ? 'pixelfx-prowl' : 'v2-sculpted'}
        data-char-preset={preset}
        data-char-state={isPowerCast ? 'special' : state}
        data-casting-power={isPowerCast ? 'true' : undefined}
        data-power-name={isPowerCast && specialEntry ? specialEntry.powerName : undefined}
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
  const auraPhase = mapArgosStateToAuraPhase(state);
  const customAura = useBaked
    ? getBakedCharacterAura(bakedPreset, 'coordinator', auraPhase)
    : null;
  const { casting, castKey, powerEntry, castPower } = useCharacterPowerCast(
    useBaked ? bakedPreset : null,
    'coordinator',
    budgetMode,
  );
  const prevBurstKeyRef = useRef(burstKey);
  useEffect(() => {
    if (prevBurstKeyRef.current !== burstKey) {
      prevBurstKeyRef.current = burstKey;
      if (burstKey > 0) castPower();
    }
  }, [burstKey, castPower]);
  const actorPx = useBaked
    ? bakedPreset === 'prowl'
      ? Math.round(size * 0.58)
      : Math.round(size * 0.68)
    : Math.round(size * 0.48);
  const voiceScale = 1 + Math.min(1, Math.max(0, voiceLevel)) * 0.09;

  const handleClick = () => {
    castPower();
    setLocalBurst((k) => k + 1);
    onClick?.();
  };

  return (
    <span
      className={[
        'kite-pxstage',
        'kite-pxstage--orb',
        characterEngine === 'v2-sculpted' ? 'kite-pxstage--v2' : '',
        `kite-pxstage--acting-${casting ? 'power' : acting}`,
        casting ? 'kite-pxstage--casting' : '',
        budgetMode === 'eco' ? 'kite-pxstage--eco' : '',
        budgetMode === 'reduced' ? 'kite-pxstage--reduced' : '',
        onClick || useBaked ? 'kite-pxstage--interactive' : '',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
      style={
        {
          '--px-stage-size': `${size}px`,
          '--px-actor-size': `${actorPx}px`,
          '--px-voice-scale': voiceScale.toFixed(3),
          ...(powerEntry?.powerAccent ? { '--px-power-accent': powerEntry.powerAccent } : {}),
        } as React.CSSProperties
      }
      role={onClick || useBaked ? 'button' : 'img'}
      tabIndex={onClick || useBaked ? 0 : undefined}
      aria-label={powerEntry ? `Argos PixelFX (${state}) — ${powerEntry.powerName}` : `Argos PixelFX (${state})`}
      title={powerEntry ? powerEntry.powerName : undefined}
      onClick={handleClick}
      onKeyDown={(e) => {
        if ((onClick || useBaked) && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          handleClick();
        }
      }}
      data-testid="pixelfx-argos-stage"
      data-argos-state={state}
      data-char-engine={characterEngine}
      data-pixelfx-budget={budgetMode}
      data-casting-power={casting ? 'true' : undefined}
    >
      {customAura ? (
        <PixelFxAuraSprite
          aura={customAura}
          layer="back"
          size={size}
          budgetMode={budgetMode}
        />
      ) : (
        <PixelFxSprite
          fxId={fxId}
          layer="back"
          size={size}
          budgetMode={budgetMode}
          replayKey={state === 'connecting' ? effectiveBurst : 0}
        />
      )}

      <span className="kite-pxstage__actor" key={`${state}-${characterEngine}-${resolvedPreset}`}>
        {useBaked ? (
          <PixelCharacterV2Sprite
            archetype="coordinator"
            state={pixelState}
            preset={bakedPreset}
            size={actorPx}
            budgetMode={budgetMode}
            casting={casting}
            castKey={castKey}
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

      {customAura ? (
        <PixelFxAuraSprite
          aura={customAura}
          layer="front"
          size={size}
          budgetMode={budgetMode}
        />
      ) : (
        <PixelFxSprite
          fxId={fxId}
          layer="front"
          size={size}
          budgetMode={budgetMode}
          replayKey={state === 'connecting' ? effectiveBurst : 0}
        />
      )}

      {effectiveBurst > 0 && state !== 'connecting' && !powerEntry && (
        <PixelFxSprite
          fxId="pack-complete"
          layer="front"
          size={size}
          budgetMode={budgetMode}
          replayKey={effectiveBurst}
        />
      )}

      {casting && powerEntry && (
        <span className="kite-pxpower-pill" data-testid="pixelfx-power-pill">
          {powerEntry.powerName}
        </span>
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
  interactive?: boolean;
  className?: string;
}

/**
 * Depth-layered PixelFX stage for Swarm Pack characters across all 7 archetypes & 6 states,
 * supporting Click-to-Cast signature power playback without restarting the base loop.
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
    interactive = true,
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
    const auraPhase = mapPackStateToAuraPhase(state);
    const customAura =
      !overrideFxId && useBaked
        ? getBakedCharacterAura(bakedPreset, archetype, auraPhase)
        : null;
    const { casting, castKey, powerEntry, castPower } = useCharacterPowerCast(
      useBaked ? bakedPreset : null,
      toV2Archetype(archetype),
      budgetMode,
    );
    const canCast = Boolean(interactive && useBaked && powerEntry && state !== 'retired');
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
          `kite-pxstage--acting-${casting ? 'power' : acting}`,
          casting ? 'kite-pxstage--casting' : '',
          canCast ? 'kite-pxstage--interactive' : '',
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
            ...(powerEntry?.powerAccent ? { '--px-power-accent': powerEntry.powerAccent } : {}),
          } as React.CSSProperties
        }
        role={canCast ? 'button' : 'img'}
        tabIndex={canCast ? 0 : undefined}
        aria-label={label ?? (powerEntry ? `${archetype} (${state}) — ${powerEntry.powerName}` : `${archetype} (${state})`)}
        title={canCast && powerEntry ? powerEntry.powerName : undefined}
        onClick={canCast ? () => castPower() : undefined}
        onKeyDown={
          canCast
            ? (e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  castPower();
                }
              }
            : undefined
        }
        data-testid={`pixelfx-pack-stage-${archetype}`}
        data-pack-archetype={archetype}
        data-pack-state={state}
        data-char-engine={characterEngine}
        data-pixelfx-budget={budgetMode}
        data-casting-power={casting ? 'true' : undefined}
      >
        {customAura ? (
          <PixelFxAuraSprite
            aura={customAura}
            layer="back"
            size={size}
            budgetMode={budgetMode}
          />
        ) : (
          activeFxId && (
            <PixelFxSprite
              fxId={activeFxId}
              layer="back"
              size={size}
              budgetMode={budgetMode}
              replayKey={replayKey}
            />
          )
        )}

        <span className="kite-pxstage__actor" key={`${acting}-${characterEngine}-${resolvedPreset}-${replayKey}`}>
          {useBaked ? (
            <PixelCharacterV2Sprite
              archetype={toV2Archetype(archetype)}
              state={state}
              preset={bakedPreset}
              size={actorPx}
              budgetMode={budgetMode}
              casting={casting}
              castKey={castKey}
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

        {customAura ? (
          <PixelFxAuraSprite
            aura={customAura}
            layer="front"
            size={size}
            budgetMode={budgetMode}
          />
        ) : (
          activeFxId && (
            <PixelFxSprite
              fxId={activeFxId}
              layer="front"
              size={size}
              budgetMode={budgetMode}
              replayKey={replayKey}
            />
          )
        )}

        {casting && powerEntry && (
          <span className="kite-pxpower-pill" data-testid={`pixelfx-power-pill-${archetype}`}>
            {powerEntry.powerName}
          </span>
        )}
      </span>
    );
  },
);

PixelFxPackStage.displayName = 'PixelFxPackStage';
