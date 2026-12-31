import React, { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import {
  normalizePackState,
  resolvePackCharacter,
  resolvePackPixelState,
  resolvePackPose,
  resolvePackRigGait,
  type PackPixelState,
  type ResolvePackCharacterInput,
} from '../../lib/packCharacters';
import {
  DEFAULT_PACK_PIXEL_PRESET,
  PACK_PIXEL_PRESET_CHANGE_EVENT,
  PACK_PIXEL_PRESET_STORAGE_KEY,
  compileSpansToPathGroups,
  getPackPedestalPalette,
  getPackPixelSprite,
  getPackPixelSpriteDataUri,
  getPackPixelStateLayer,
  getPixelPackVersion,
  isPixelPackLoaded,
  loadPixelPack,
  mapKiteArchetypeToPixel,
  normalizePackPixelPreset,
  readStoredPackPixelPreset,
  resolvePixelToneFill,
  subscribePixelPackLoad,
  writeStoredPackPixelPreset,
  type PackPixelArchetype,
  type PackPixelPreset,
  type PackPixelPresetInput,
  type PixelSpan,
} from '../../lib/pack/packPixelPack';
import {
  toPixelFxSpriteBudgetMode,
  usePixelFxBudget,
} from '../../lib/pixelfx/pixelFxPrefs';
import {
  PixelCharacterV2Sprite,
  getBakedCharacterAura,
  getBakedCharacterEntry,
  isBakedPixelCharacterPreset,
  mapPackStateToAuraPhase,
  mapPackStateToPixelFx,
  useCharacterPowerCast,
  type BakedCharacterPreset,
} from '../pixelfx/PixelFxCharacterStage';
import { useCharacterPackRegistryVersion } from '../../lib/pack/characterPackRegistry';
import {
  getStudio3DCharacterPackById,
  isStudio3DCharacterPack,
} from '../../lib/pack/studio3dCharacterPacks';
import { Studio3DPackActor } from './Studio3DPackActor';
import { useStudio3DPrefs } from '../agent-presence/studio3d/studio3dPrefs';
import type { StudioBotActionRequest } from '../agent-presence/studio3d/StudioBot3DCanvas';
import type { Studio3DLivePriority } from '../agent-presence/studio3d/studio3dLiveBudget';
import type {
  StudioBotActivityState,
  StudioBotEmotion,
} from '../agent-presence/studio3d/types';
import {
  PixelFxAuraSprite,
  PixelFxSprite,
  type PixelFxBudgetMode,
} from '../pixelfx/PixelFxSprite';
import './pack-characters.css';

function subscribePackPixelPreset(onStoreChange: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const onCustom = () => onStoreChange();
  const onStorage = (ev: StorageEvent) => {
    if (!ev.key || ev.key === PACK_PIXEL_PRESET_STORAGE_KEY) {
      onStoreChange();
    }
  };
  window.addEventListener(PACK_PIXEL_PRESET_CHANGE_EVENT, onCustom);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(PACK_PIXEL_PRESET_CHANGE_EVENT, onCustom);
    window.removeEventListener('storage', onStorage);
  };
}

function getDefaultPackPixelPreset(): PackPixelPreset {
  return DEFAULT_PACK_PIXEL_PRESET;
}

export function usePackPixelPreset(): readonly [
  PackPixelPreset,
  (next: PackPixelPresetInput) => void,
] {
  const preset = useSyncExternalStore(
    subscribePackPixelPreset,
    readStoredPackPixelPreset,
    getDefaultPackPixelPreset,
  );
  const setPreset = useCallback((next: PackPixelPresetInput) => {
    writeStoredPackPixelPreset(next);
  }, []);
  return [preset, setPreset] as const;
}

function usePixelPackReady(preset: PackPixelPreset): boolean {
  useSyncExternalStore(subscribePixelPackLoad, getPixelPackVersion, getPixelPackVersion);
  useEffect(() => {
    if (!isPixelPackLoaded(preset)) {
      void loadPixelPack(preset);
    }
  }, [preset]);
  return isPixelPackLoaded(preset);
}

export type PackAvatarSize = 'xs' | 'sm' | 'md' | 'lg' | 'hero';

export interface PackCharacterAvatarProps extends ResolvePackCharacterInput {
  state?: string | null;
  isStalled?: boolean;
  failureKind?: string | null;
  size?: PackAvatarSize;
  pixelPreset?: PackPixelPresetInput;
  pixelArchetype?: PackPixelArchetype;
  pixelState?: PackPixelState;
  preferLiveStudio3D?: boolean;
  ariaLabel?: string;
  showArchetypePill?: boolean;
  showStateDot?: boolean;
  className?: string;
}

const PACK_AVATAR_PX: Record<PackAvatarSize, number> = {
  xs: 22,
  sm: 28,
  md: 34,
  lg: 42,
  hero: 52,
};

const PackCharacterAvatarBase: React.FC<PackCharacterAvatarProps> = ({
  name,
  role,
  systemRole,
  typeName,
  isCoordinator = false,
  state,
  isStalled = false,
  failureKind = null,
  size = 'sm',
  pixelPreset,
  pixelArchetype: pixelArchetypeProp,
  pixelState: pixelStateProp,
  ariaLabel,
  showArchetypePill = false,
  showStateDot = false,
  className = '',
}) => {
  const [storedPreset] = usePackPixelPreset();
  const studio3dEnabled = useStudio3DPrefs().qualityMode !== 'off';
  useCharacterPackRegistryVersion();
  const rawPreset = normalizePackPixelPreset(pixelPreset ?? storedPreset);
  const resolvedPreset: PackPixelPreset =
    !studio3dEnabled && isStudio3DCharacterPack(rawPreset) ? 'pack' : rawPreset;
  usePixelPackReady(resolvedPreset);
  const input = { name, role, systemRole, typeName, isCoordinator };
  const meta = resolvePackCharacter(input);
  const normalizedState = normalizePackState(state, failureKind, isStalled);
  const resolvedPixelState = pixelStateProp ?? resolvePackPixelState(state, failureKind, isStalled);
  const effectiveCoordinator =
    isCoordinator ||
    (name ?? '').trim().replace(/^@/, '').toLowerCase() === 'coordinator' ||
    (systemRole ?? '').trim().toLowerCase() === 'coordinator';
  const resolvedPixelArchetype =
    pixelArchetypeProp ?? mapKiteArchetypeToPixel(meta.id, effectiveCoordinator);
  const isStudio3D = isStudio3DCharacterPack(resolvedPreset);
  const useBakedStrip = !isStudio3D && isBakedPixelCharacterPreset(resolvedPreset);
  const bakedPreset: BakedCharacterPreset | null = useBakedStrip ? resolvedPreset : null;
  const v2Entry = bakedPreset
    ? getBakedCharacterEntry(bakedPreset, resolvedPixelArchetype, resolvedPixelState)
    : null;
  const spriteUri =
    isStudio3D || useBakedStrip
      ? ''
      : getPackPixelSpriteDataUri(
          resolvedPixelArchetype,
          resolvedPixelState,
          resolvedPreset,
        );
  const dotVisible = showStateDot && (normalizedState === 'working' || normalizedState === 'alert');
  const engineAttr = isStudio3D
    ? 'studio3d'
    : resolvedPreset === 'prowl'
      ? 'pixelfx-prowl'
      : useBakedStrip
        ? 'v2-sculpted'
        : 'preset-svg';
  const renderAttr = isStudio3D ? 'studio3d' : 'pixel';
  const studioPackMeta = isStudio3D
    ? getStudio3DCharacterPackById(resolvedPreset)?.archetypes[resolvedPixelArchetype]
    : null;
  const avatarTitle = studioPackMeta
    ? `${studioPackMeta.label} · ${meta.roleTitle}`
    : `${meta.name} · ${meta.roleTitle}`;

  const avatarEl = (
    <span
      className={`pack-avatar pack-avatar--${size} ${meta.toneClass} pack-avatar--state-${normalizedState} pack-avatar--pixel-${resolvedPixelState}${isStudio3D ? ' pack-avatar--studio3d' : ''}${useBakedStrip ? ' pack-avatar--v2' : ''}${resolvedPreset === 'prowl' ? ' pack-avatar--prowl' : ''}${className ? ` ${className}` : ''}`}
      data-testid="pack-character-avatar"
      data-pack-archetype={meta.id}
      data-pack-pixel-archetype={resolvedPixelArchetype}
      data-pack-state={normalizedState}
      data-pack-pixel-state={resolvedPixelState}
      data-pack-render={renderAttr}
      data-pack-preset={resolvedPreset}
      data-pack-engine={engineAttr}
      title={avatarTitle}
    >
      {isStudio3D ? (
        <Studio3DPackActor
          presetId={resolvedPreset}
          archetype={resolvedPixelArchetype}
          pixelState={resolvedPixelState}
          size={PACK_AVATAR_PX[size]}
          mode="snapshot"
          ariaLabel={ariaLabel ?? studioPackMeta?.label ?? meta.name}
          className="pack-avatar__studio3d"
        />
      ) : v2Entry ? (
        <span
          className={`pack-avatar__v2-crop${resolvedPreset === 'prowl' ? ' pack-avatar__v2-crop--prowl' : ''}`}
          style={{ '--px-frames': v2Entry.frames } as React.CSSProperties}
        >
          <img
            src={v2Entry.src}
            alt={ariaLabel ?? meta.name}
            width={v2Entry.width * v2Entry.frames}
            height={v2Entry.height}
            className="pack-avatar__v2-strip"
            decoding="async"
            draggable={false}
          />
        </span>
      ) : (
        <img
          src={spriteUri}
          alt={ariaLabel ?? meta.name}
          className="pack-avatar__img pack-avatar__img--pixel"
          decoding="async"
        />
      )}
      {dotVisible && (
        <span
          className={`pack-avatar__dot pack-avatar__dot--${normalizedState}`}
          aria-hidden="true"
        />
      )}
    </span>
  );

  if (!showArchetypePill) {
    return avatarEl;
  }

  return (
    <span className={`pack-avatar-wrap ${meta.toneClass}`}>
      {avatarEl}
      <span className="pack-archetype-pill" data-testid="pack-archetype-pill">
        {meta.name}
      </span>
    </span>
  );
};

export const PackCharacterAvatar = React.memo(PackCharacterAvatarBase);
PackCharacterAvatar.displayName = 'PackCharacterAvatar';

export type PackPoseSize = 'sm' | 'md' | 'stage';
export type PackPoseVariant = 'floating' | 'framed';

export interface PackPoseFigureProps extends ResolvePackCharacterInput {
  state?: string | null;
  isStalled?: boolean;
  failureKind?: string | null;
  size?: PackPoseSize;
  variant?: PackPoseVariant;
  animated?: boolean;
  rigSize?: number;
  pixelPreset?: PackPixelPresetInput;
  pixelArchetype?: PackPixelArchetype;
  pixelState?: PackPixelState;
  preferLiveStudio3D?: boolean;
  livePriority?: Studio3DLivePriority;
  studioEmotion?: StudioBotEmotion;
  activityState?: StudioBotActivityState;
  voiceLevel?: number;
  actionRequest?: StudioBotActionRequest | null;
  ariaLabel?: string;
  showCaption?: boolean;
  className?: string;
}

const DEFAULT_STAGE_PX: Record<PackPoseSize, number> = {
  sm: 56,
  md: 72,
  stage: 96,
};

function resolveStagePx(size: PackPoseSize, rigSize?: number): number {
  if (typeof rigSize !== 'number' || !Number.isFinite(rigSize) || rigSize <= 0) {
    return DEFAULT_STAGE_PX[size];
  }
  if (size === 'stage') {
    return Math.max(76, Math.min(112, Math.round(rigSize * 0.78)));
  }
  return Math.max(48, Math.min(96, Math.round(rigSize)));
}

interface PackPixelLayerProps {
  spans: readonly PixelSpan[];
  archetype: PackPixelArchetype;
  prefix: string;
  className: string;
  dataSlot?: string;
  dataExpression?: PackPixelState;
  dataBadgeState?: PackPixelState;
  dataFrameIndex?: number;
}

const PackPixelLayer = React.memo<PackPixelLayerProps>(
  ({ spans, archetype, prefix, className, dataSlot, dataExpression, dataBadgeState, dataFrameIndex }) => {
    const groups = compileSpansToPathGroups(spans);
    return (
      <g
        data-slot={dataSlot}
        data-expression={dataExpression}
        data-badge-state={dataBadgeState}
        data-frame-index={dataFrameIndex}
        className={className}
      >
        {groups.map((group) => (
          <path
            key={`${prefix}-${group.tone}`}
            d={group.d}
            fill={resolvePixelToneFill(group.tone, archetype)}
          />
        ))}
      </g>
    );
  },
);
PackPixelLayer.displayName = 'PackPixelLayer';

const PackPoseFigureBase: React.FC<PackPoseFigureProps> = ({
  name,
  role,
  systemRole,
  typeName,
  isCoordinator = false,
  state,
  isStalled = false,
  failureKind = null,
  size = 'sm',
  variant = 'floating',
  animated = false,
  rigSize,
  pixelPreset,
  pixelArchetype: pixelArchetypeProp,
  pixelState: pixelStateProp,
  preferLiveStudio3D = false,
  livePriority = 'hero',
  studioEmotion,
  activityState,
  voiceLevel = 0,
  actionRequest = null,
  ariaLabel,
  showCaption = false,
  className = '',
}) => {
  const [storedPreset] = usePackPixelPreset();
  const studio3dEnabled = useStudio3DPrefs().qualityMode !== 'off';
  const [pixelFxBudget] = usePixelFxBudget();
  useCharacterPackRegistryVersion();
  const rawPreset = normalizePackPixelPreset(pixelPreset ?? storedPreset);
  const resolvedPreset: PackPixelPreset =
    !studio3dEnabled && isStudio3DCharacterPack(rawPreset) ? 'pack' : rawPreset;
  const isStudio3D = isStudio3DCharacterPack(resolvedPreset);
  const packReady = usePixelPackReady(resolvedPreset);
  const effectivePreset: PackPixelPreset =
    isStudio3D || isBakedPixelCharacterPreset(resolvedPreset) || packReady
      ? resolvedPreset
      : 'pack';
  const useBakedStrip = !isStudio3D && isBakedPixelCharacterPreset(effectivePreset);
  const bakedPreset: BakedCharacterPreset | null = useBakedStrip ? effectivePreset : null;
  const engineAttr = isStudio3D
    ? 'studio3d'
    : effectivePreset === 'prowl'
      ? 'pixelfx-prowl'
      : useBakedStrip
        ? 'v2-sculpted'
        : 'preset-svg';
  const renderAttr = isStudio3D ? 'studio3d' : 'pixel';
  const [studioPokeSeq, setStudioPokeSeq] = useState(0);
  const [studioPowerVisible, setStudioPowerVisible] = useState(false);
  const studioPowerTimerRef = useRef<number | null>(null);
  useEffect(() => {
    return () => {
      if (studioPowerTimerRef.current !== null) {
        window.clearTimeout(studioPowerTimerRef.current);
      }
    };
  }, []);
  const rawUid = useId();
  const safeUid = rawUid.replace(/[^a-zA-Z0-9_-]/g, '');
  const input = {
    name,
    role,
    systemRole,
    typeName,
    isCoordinator,
    state,
    failureKind,
    isStalled,
  };
  const meta = resolvePackCharacter(input);
  const pose = resolvePackPose(input);
  const normalizedState = normalizePackState(state, failureKind, isStalled);
  const pixelState = pixelStateProp ?? resolvePackPixelState(state, failureKind, isStalled);
  const gait = animated ? resolvePackRigGait(input) : null;

  const effectiveCoordinator =
    isCoordinator ||
    (name ?? '').trim().replace(/^@/, '').toLowerCase() === 'coordinator' ||
    (systemRole ?? '').trim().toLowerCase() === 'coordinator';
  const pixelArchetype =
    pixelArchetypeProp ?? mapKiteArchetypeToPixel(meta.id, effectiveCoordinator);
  const sprite = getPackPixelSprite(pixelArchetype, effectivePreset);
  const stateLayer = getPackPixelStateLayer(pixelState, effectivePreset, pixelArchetype);
  const pedestal = getPackPedestalPalette(pixelArchetype, pixelState);

  const stagePx = resolveStagePx(size, rigSize);
  const spritePx = Math.round(stagePx * 0.76);
  const v2ActorPx =
    size === 'stage' ? 96 : size === 'md' ? 64 : Math.max(48, Math.round(stagePx * 0.86));
  const prowlActorH = size === 'stage' ? 72 : size === 'md' ? 48 : Math.round(stagePx * 0.76);
  const prowlActorW = Math.round(prowlActorH * (64 / 48));
  const fxSizePx = Math.round(stagePx * 1.18);
  const spriteWidthPx =
    resolvedPreset === 'prowl' ? prowlActorW : spritePx;
  const spriteHeightPx =
    resolvedPreset === 'prowl' ? prowlActorH : spritePx;
  const fxMapping = mapPackStateToPixelFx(pixelState);
  const customAura = bakedPreset
    ? getBakedCharacterAura(bakedPreset, pixelArchetype, mapPackStateToAuraPhase(pixelState))
    : null;
  const showPixelFx =
    !isStudio3D && pixelFxBudget !== 'off' && (customAura !== null || fxMapping.fxId !== null);
  const spriteBudgetMode: PixelFxBudgetMode = !animated
    ? 'reduced'
    : toPixelFxSpriteBudgetMode(pixelFxBudget);
  const { casting, castKey, powerEntry, castPower } = useCharacterPowerCast(
    bakedPreset,
    pixelArchetype,
    spriteBudgetMode,
  );
  const studioArchetypeMeta = isStudio3D
    ? getStudio3DCharacterPackById(resolvedPreset)?.archetypes[pixelArchetype] ?? null
    : null;
  const effectivePowerName = isStudio3D
    ? studioArchetypeMeta?.power?.name ?? null
    : powerEntry?.powerName ?? null;
  const effectivePowerAccent = isStudio3D
    ? studioArchetypeMeta?.power?.accent ?? '#5f6caf'
    : powerEntry?.powerAccent ?? '#38bdf8';
  const isCastingActive = isStudio3D ? studioPowerVisible : casting;
  const canCastPower = isStudio3D
    ? Boolean(studioArchetypeMeta?.power && pixelState !== 'retired')
    : Boolean(bakedPreset && powerEntry && pixelState !== 'retired');
  const handleCastPower = useCallback(() => {
    if (isStudio3D) {
      setStudioPokeSeq((seq) => seq + 1);
      setStudioPowerVisible(true);
      if (studioPowerTimerRef.current !== null) {
        window.clearTimeout(studioPowerTimerRef.current);
      }
      studioPowerTimerRef.current = window.setTimeout(() => {
        setStudioPowerVisible(false);
        studioPowerTimerRef.current = null;
      }, 1050);
      return;
    }
    castPower();
  }, [castPower, isStudio3D]);
  const isMotionActive =
    animated && (pixelState === 'working' || pixelState === 'needs_you' || pixelState === 'issue');

  const rawBodyFrames =
    pixelState === 'working'
      ? sprite.bodyFrames
      : (sprite.stateFrames?.[pixelState] ?? sprite.bodyFrames);
  const effectiveBodySequence =
    pixelState === 'waiting' && rawBodyFrames.length > 2
      ? rawBodyFrames.slice(0, 2)
      : rawBodyFrames;
  const animateFrames =
    animated && pixelState !== 'retired' && effectiveBodySequence.length > 1;
  const visibleBodyFrames = animateFrames
    ? effectiveBodySequence
    : [effectiveBodySequence[0] ?? sprite.body];

  const rawAccFrames = sprite.accessoryFrames;
  const animateAccFrames =
    animateFrames && Boolean(rawAccFrames && rawAccFrames.length > 1 && pixelState === 'working');
  const visibleAccFrames =
    animateAccFrames && rawAccFrames
      ? rawAccFrames
      : sprite.accessory.length > 0
        ? [sprite.accessory]
        : [];

  const rawEyeFrames = stateLayer.eyeFrames;
  const animateEyeFrames =
    animateFrames && Boolean(rawEyeFrames && rawEyeFrames.length > 1);
  const visibleEyeFrames =
    animateEyeFrames && rawEyeFrames ? rawEyeFrames : [stateLayer.eyes];

  const isStride = animateFrames && resolvedPreset === 'prowl' && pixelState === 'working';
  const isCalm = animateFrames && (pixelState === 'waiting' || pixelState === 'done');

  const pedGlowId = `kite-pack-glow-${safeUid}`;
  const pedTopId = `kite-pack-top-${safeUid}`;
  const pedRimId = `kite-pack-rim-${safeUid}`;

  const motionClass = isStudio3D
    ? preferLiveStudio3D
      ? 'pack-pose-stage__sprite-wrap--studio3d-live'
      : pixelState === 'working'
        ? 'pack-pose-stage__sprite-wrap--studio3d-working'
        : pixelState === 'needs_you' || pixelState === 'issue'
          ? 'pack-pose-stage__sprite-wrap--studio3d-alert'
          : pixelState === 'retired'
            ? ''
            : 'pack-pose-stage__sprite-wrap--studio3d-idle'
    : !useBakedStrip && isMotionActive
      ? pixelState === 'working'
        ? resolvedPreset === 'prowl'
          ? ''
          : 'pack-pose-stage__sprite-wrap--working'
        : 'pack-pose-stage__sprite-wrap--alert'
      : '';

  const stageActorW = isStudio3D
    ? Math.max(48, Math.round(stagePx * 0.96))
    : bakedPreset === 'prowl'
      ? prowlActorW
      : useBakedStrip
        ? v2ActorPx
        : spriteWidthPx;
  const stageActorH = isStudio3D
    ? Math.max(48, Math.round(stagePx * 0.96))
    : bakedPreset === 'prowl'
      ? prowlActorH
      : useBakedStrip
        ? v2ActorPx
        : spriteHeightPx;

  return (
    <span
      className={`pack-pose-stage pack-pose-stage--${size} pack-pose-stage--${variant} ${meta.toneClass} pack-pose-stage--${normalizedState} pack-pose-stage--pixel-${pixelState}${isStudio3D ? ' pack-pose-stage--studio3d' : ''}${isStudio3D && preferLiveStudio3D ? ' pack-pose-stage--studio3d-live' : ''}${useBakedStrip ? ' pack-pose-stage--v2' : ''}${bakedPreset === 'prowl' ? ' pack-pose-stage--prowl' : ''}${canCastPower ? ' pack-pose-stage--interactive' : ''}${isCastingActive ? ' pack-pose-stage--casting' : ''}${className ? ` ${className}` : ''}`}
      data-testid="pack-pose-figure"
      data-pack-pose={pose.id}
      data-pack-archetype={meta.id}
      data-pack-pixel-archetype={pixelArchetype}
      data-pack-variant={variant}
      data-pack-animated={isMotionActive ? 'true' : 'false'}
      data-pack-gait={gait ?? 'static'}
      data-pack-render={renderAttr}
      data-pack-preset={resolvedPreset}
      data-pack-engine={engineAttr}
      data-pixelfx-budget={pixelFxBudget}
      data-pack-pixel-state={pixelState}
      data-casting-power={isCastingActive ? 'true' : undefined}
      data-power-name={isCastingActive && effectivePowerName ? effectivePowerName : undefined}
      style={
        isStudio3D
          ? ({ '--px-power-accent': effectivePowerAccent } as React.CSSProperties)
          : undefined
      }
      title={
        canCastPower && effectivePowerName
          ? `${studioArchetypeMeta?.label ?? meta.name} · ${effectivePowerName}`
          : `${studioArchetypeMeta?.label ?? meta.name} · ${pose.label}`
      }
      onClick={canCastPower ? handleCastPower : undefined}
    >
      <span
        className="pack-pose-stage__media pack-pose-stage__media--pixel"
        style={
          {
            '--pack-stage-size': `${stagePx}px`,
            '--pack-sprite-size': `${stageActorH}px`,
            '--pack-sprite-w': `${stageActorW}px`,
            '--pack-sprite-h': `${stageActorH}px`,
          } as React.CSSProperties
        }
      >
        {!isStudio3D && (
          <svg
            className="pack-pose-stage__pedestal"
            width={stagePx}
            height={Math.round(stagePx * 0.46)}
            viewBox="0 0 64 28"
            aria-hidden="true"
            focusable="false"
          >
            <defs>
              <radialGradient id={pedGlowId} cx="50%" cy="55%" r="52%">
                <stop offset="0%" stopColor={pedestal.accent} stopOpacity="0.44" />
                <stop offset="65%" stopColor={pedestal.accent} stopOpacity="0.14" />
                <stop offset="100%" stopColor={pedestal.accent} stopOpacity="0" />
              </radialGradient>
              <radialGradient id={pedTopId} cx="50%" cy="28%" r="72%">
                <stop offset="0%" stopColor={pedestal.topCenter} stopOpacity="0.98" />
                <stop offset="60%" stopColor={pedestal.topMid} stopOpacity="0.99" />
                <stop offset="100%" stopColor={pedestal.topOuter} stopOpacity="1" />
              </radialGradient>
              <linearGradient id={pedRimId} x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stopColor={pedestal.rimStart} stopOpacity="0.72" />
                <stop offset="48%" stopColor={pedestal.rimMid} stopOpacity="0.92" />
                <stop offset="76%" stopColor={pedestal.rimHighlight} stopOpacity="0.88" />
                <stop offset="100%" stopColor={pedestal.rimMid} stopOpacity="0.96" />
              </linearGradient>
            </defs>
            <ellipse
              cx="32"
              cy="15"
              rx="28"
              ry="10.5"
              fill={`url(#${pedGlowId})`}
              className={isMotionActive ? 'pack-pedestal__glow pack-pedestal__glow--pulse' : 'pack-pedestal__glow'}
            />
            <ellipse
              cx="32"
              cy="13.6"
              rx="26.5"
              ry="11.4"
              fill={pedestal.rimBase}
              stroke={`url(#${pedRimId})`}
              strokeWidth="1.6"
              className="pack-pedestal__rim-base"
            />
            <ellipse
              cx="32"
              cy="10.8"
              rx="25.5"
              ry="10.4"
              fill={`url(#${pedTopId})`}
              stroke={`url(#${pedRimId})`}
              strokeWidth="1.15"
            />
            <ellipse
              cx="32"
              cy="10.8"
              rx="19.5"
              ry="7.4"
              fill="none"
              stroke={`url(#${pedRimId})`}
              strokeWidth="0.95"
              strokeOpacity="0.5"
            />
            <ellipse cx="32" cy="10.8" rx="13.5" ry="4.4" fill={pedestal.shadow} className="pack-pedestal__shadow" />
          </svg>
        )}

        {isStudio3D && isCastingActive && (
          <span
            key={studioPokeSeq}
            className="pack-pose-stage__power-ring"
            aria-hidden="true"
            style={{ '--px-power-accent': effectivePowerAccent } as React.CSSProperties}
          />
        )}

        {showPixelFx &&
          (customAura ? (
            <PixelFxAuraSprite
              aura={customAura}
              layer="back"
              size={fxSizePx}
              budgetMode={spriteBudgetMode}
            />
          ) : (
            fxMapping.fxId && (
              <PixelFxSprite
                fxId={fxMapping.fxId}
                layer="back"
                size={fxSizePx}
                budgetMode={spriteBudgetMode}
              />
            )
          ))}

        <span
          className={`pack-pose-stage__sprite-wrap${motionClass ? ` ${motionClass}` : ''}`}
          data-animated={isMotionActive ? 'true' : 'false'}
          data-state={pixelState}
          role="img"
          aria-label={ariaLabel ?? `${studioArchetypeMeta?.label ?? meta.name} — ${pose.label}`}
        >
          {isStudio3D ? (
            <Studio3DPackActor
              actionRequest={actionRequest}
              activityState={activityState}
              allowOrbit={preferLiveStudio3D}
              archetype={pixelArchetype}
              className="pack-pose-stage__studio3d"
              emotionOverride={studioEmotion}
              livePriority={livePriority}
              mode={preferLiveStudio3D ? 'live' : 'snapshot'}
              pixelState={pixelState}
              presetId={resolvedPreset}
              size={stageActorH}
              triggerKey={studioPokeSeq}
              voiceLevel={voiceLevel}
            />
          ) : bakedPreset ? (
            <PixelCharacterV2Sprite
              archetype={pixelArchetype}
              state={pixelState}
              preset={bakedPreset}
              size={stageActorH}
              width={stageActorW}
              height={stageActorH}
              budgetMode={spriteBudgetMode}
              casting={casting}
              castKey={castKey}
            />
          ) : (
            <svg
              className="pack-pose-stage__pixel-svg"
              width={spriteWidthPx}
              height={spriteHeightPx}
              viewBox={`0 0 ${sprite.width} ${sprite.height}`}
              preserveAspectRatio="xMidYMid meet"
              shapeRendering="crispEdges"
              overflow="visible"
              aria-hidden="true"
              focusable="false"
              data-slot="pack-pixel-sprite"
              data-pixel-preset={resolvedPreset}
              data-state-layer={pixelState}
              data-frame-count={visibleBodyFrames.length}
            >
              {visibleAccFrames.length > 0 && (
                <g
                  className={
                    isMotionActive && pixelState === 'working'
                      ? 'pack-pixel__acc pack-pixel__acc--working'
                      : 'pack-pixel__acc'
                  }
                >
                  {visibleAccFrames.map((accSpans, idx) => (
                    <PackPixelLayer
                      key={`acc-f-${idx}`}
                      spans={accSpans}
                      archetype={pixelArchetype}
                      prefix={`acc${idx}`}
                      dataFrameIndex={idx}
                      className={[
                        'pack-pixel__frame',
                        `pack-pixel__frame--${idx}`,
                        animateAccFrames ? `pack-pixel__frame--cycle-${visibleAccFrames.length}` : '',
                      ]
                        .filter(Boolean)
                        .join(' ')}
                    />
                  ))}
                </g>
              )}
              <g
                className="pack-pixel__body"
                data-frame-count={visibleBodyFrames.length}
                data-animated-frames={animateFrames ? 'true' : 'false'}
              >
                {visibleBodyFrames.map((bodySpans, idx) => (
                  <PackPixelLayer
                    key={`body-f-${idx}`}
                    spans={bodySpans}
                    archetype={pixelArchetype}
                    prefix={`b${idx}`}
                    dataSlot={`pack-pixel-frame-${idx}`}
                    dataFrameIndex={idx}
                    className={[
                      'pack-pixel__frame',
                      `pack-pixel__frame--${idx}`,
                      animateFrames ? `pack-pixel__frame--cycle-${visibleBodyFrames.length}` : '',
                      isStride ? 'pack-pixel__frame--stride' : '',
                      isCalm ? 'pack-pixel__frame--calm' : '',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                  />
                ))}
              </g>
              <g
                data-slot="pack-pixel-eyes"
                data-expression={pixelState}
                className={
                  isMotionActive && pixelState === 'working'
                    ? 'pack-pixel__eyes pack-pixel__eyes--blink'
                    : 'pack-pixel__eyes'
                }
              >
                {visibleEyeFrames.map((eyeSpans, idx) => (
                  <PackPixelLayer
                    key={`eye-f-${idx}`}
                    spans={eyeSpans}
                    archetype={pixelArchetype}
                    prefix={`eye${idx}`}
                    dataFrameIndex={idx}
                    className={[
                      'pack-pixel__frame',
                      `pack-pixel__frame--${idx}`,
                      animateEyeFrames ? `pack-pixel__frame--cycle-${visibleEyeFrames.length}` : '',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                  />
                ))}
              </g>
              {stateLayer.badge.length > 0 && (
                <PackPixelLayer
                  spans={stateLayer.badge}
                  archetype={pixelArchetype}
                  prefix="badge"
                  dataSlot="pack-pixel-badge"
                  dataBadgeState={pixelState}
                  className={
                    isMotionActive
                      ? 'pack-pixel__badge pack-pixel__badge--pulse'
                      : 'pack-pixel__badge'
                  }
                />
              )}
            </svg>
          )}
        </span>

        {showPixelFx &&
          (customAura ? (
            <PixelFxAuraSprite
              aura={customAura}
              layer="front"
              size={fxSizePx}
              budgetMode={spriteBudgetMode}
            />
          ) : (
            fxMapping.fxId && (
              <PixelFxSprite
                fxId={fxMapping.fxId}
                layer="front"
                size={fxSizePx}
                budgetMode={spriteBudgetMode}
              />
            )
          ))}
        {isCastingActive && effectivePowerName && (
          <span
            className="kite-pxpower-pill"
            data-testid="pack-pose-power-pill"
            style={{ '--px-power-accent': effectivePowerAccent } as React.CSSProperties}
          >
            {effectivePowerName}
          </span>
        )}
      </span>
      {showCaption && <span className="pack-pose-stage__caption">{pose.label}</span>}
    </span>
  );
};

export const PackPoseFigure = React.memo(PackPoseFigureBase);
PackPoseFigure.displayName = 'PackPoseFigure';
