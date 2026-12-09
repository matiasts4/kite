import React, { useId } from 'react';
import {
  normalizePackState,
  resolvePackCharacter,
  resolvePackPixelState,
  resolvePackPose,
  resolvePackRigGait,
  type ResolvePackCharacterInput,
} from '../../lib/packCharacters';
import {
  DEFAULT_PACK_PIXEL_PRESET,
  getPackPedestalPalette,
  getPackPixelSprite,
  getPackPixelSpriteDataUri,
  getPackPixelStateLayer,
  mapKiteArchetypeToPixel,
  resolvePixelToneFill,
  type PackPixelArchetype,
  type PackPixelPreset,
  type PixelSpan,
} from '../../lib/pack/packPixelPack';
import './pack-characters.css';

export type PackAvatarSize = 'xs' | 'sm' | 'md' | 'lg' | 'hero';

export interface PackCharacterAvatarProps extends ResolvePackCharacterInput {
  state?: string | null;
  isStalled?: boolean;
  failureKind?: string | null;
  size?: PackAvatarSize;
  pixelPreset?: PackPixelPreset;
  showArchetypePill?: boolean;
  showStateDot?: boolean;
  className?: string;
}

export const PackCharacterAvatar: React.FC<PackCharacterAvatarProps> = ({
  name,
  role,
  systemRole,
  typeName,
  isCoordinator = false,
  state,
  isStalled = false,
  failureKind = null,
  size = 'sm',
  pixelPreset = DEFAULT_PACK_PIXEL_PRESET,
  showArchetypePill = false,
  showStateDot = false,
  className = '',
}) => {
  const input = { name, role, systemRole, typeName, isCoordinator };
  const meta = resolvePackCharacter(input);
  const normalizedState = normalizePackState(state, failureKind, isStalled);
  const pixelState = resolvePackPixelState(state, failureKind, isStalled);
  const effectiveCoordinator =
    isCoordinator ||
    (name ?? '').trim().replace(/^@/, '').toLowerCase() === 'coordinator' ||
    (systemRole ?? '').trim().toLowerCase() === 'coordinator';
  const pixelArchetype = mapKiteArchetypeToPixel(meta.id, effectiveCoordinator);
  const spriteUri = getPackPixelSpriteDataUri(pixelArchetype, pixelState, pixelPreset);
  const dotVisible = showStateDot && (normalizedState === 'working' || normalizedState === 'alert');

  const avatarEl = (
    <span
      className={`pack-avatar pack-avatar--${size} ${meta.toneClass} pack-avatar--state-${normalizedState} pack-avatar--pixel-${pixelState}${className ? ` ${className}` : ''}`}
      data-testid="pack-character-avatar"
      data-pack-archetype={meta.id}
      data-pack-pixel-archetype={pixelArchetype}
      data-pack-state={normalizedState}
      data-pack-pixel-state={pixelState}
      data-pack-render="pixel"
      data-pack-preset={pixelPreset}
      title={`${meta.name} · ${meta.roleTitle}`}
    >
      <img
        src={spriteUri}
        alt={meta.name}
        className="pack-avatar__img pack-avatar__img--pixel"
        decoding="async"
      />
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
  pixelPreset?: PackPixelPreset;
  showCaption?: boolean;
  className?: string;
}

const DEFAULT_STAGE_PX: Record<PackPoseSize, number> = {
  sm: 52,
  md: 68,
  stage: 84,
};

function resolveStagePx(size: PackPoseSize, rigSize?: number): number {
  if (typeof rigSize !== 'number' || !Number.isFinite(rigSize) || rigSize <= 0) {
    return DEFAULT_STAGE_PX[size];
  }
  if (size === 'stage') {
    return Math.max(68, Math.min(96, Math.round(rigSize * 0.72)));
  }
  return Math.max(44, Math.min(84, Math.round(rigSize)));
}

function renderPixelSpans(
  spans: readonly PixelSpan[],
  archetype: PackPixelArchetype,
  prefix: string,
): React.ReactNode {
  return spans.map((span, idx) => (
    <rect
      key={`${prefix}-${idx}`}
      x={span.x}
      y={span.y}
      width={span.w}
      height={span.h ?? 1}
      fill={resolvePixelToneFill(span.c, archetype)}
    />
  ));
}

export const PackPoseFigure: React.FC<PackPoseFigureProps> = ({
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
  pixelPreset = DEFAULT_PACK_PIXEL_PRESET,
  showCaption = false,
  className = '',
}) => {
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
  const pixelState = resolvePackPixelState(state, failureKind, isStalled);
  const gait = animated ? resolvePackRigGait(input) : null;

  const effectiveCoordinator =
    isCoordinator ||
    (name ?? '').trim().replace(/^@/, '').toLowerCase() === 'coordinator' ||
    (systemRole ?? '').trim().toLowerCase() === 'coordinator';
  const pixelArchetype = mapKiteArchetypeToPixel(meta.id, effectiveCoordinator);
  const sprite = getPackPixelSprite(pixelArchetype, pixelPreset);
  const stateLayer = getPackPixelStateLayer(pixelState, pixelPreset, pixelArchetype);
  const pedestal = getPackPedestalPalette(pixelArchetype, pixelState);

  const stagePx = resolveStagePx(size, rigSize);
  const spritePx = Math.round(stagePx * 0.76);
  const isMotionActive =
    animated && (pixelState === 'working' || pixelState === 'needs_you' || pixelState === 'issue');

  const pedGlowId = `kite-pack-glow-${safeUid}`;
  const pedTopId = `kite-pack-top-${safeUid}`;
  const pedRimId = `kite-pack-rim-${safeUid}`;

  const motionClass = isMotionActive
    ? pixelState === 'working'
      ? 'pack-pose-stage__sprite-wrap--working'
      : 'pack-pose-stage__sprite-wrap--alert'
    : '';

  return (
    <span
      className={`pack-pose-stage pack-pose-stage--${size} pack-pose-stage--${variant} ${meta.toneClass} pack-pose-stage--${normalizedState} pack-pose-stage--pixel-${pixelState}${className ? ` ${className}` : ''}`}
      data-testid="pack-pose-figure"
      data-pack-pose={pose.id}
      data-pack-archetype={meta.id}
      data-pack-pixel-archetype={pixelArchetype}
      data-pack-variant={variant}
      data-pack-animated={isMotionActive ? 'true' : 'false'}
      data-pack-gait={gait ?? 'static'}
      data-pack-render="pixel"
      data-pack-preset={pixelPreset}
      data-pack-pixel-state={pixelState}
      title={`${meta.name} · ${pose.label}`}
    >
      <span
        className="pack-pose-stage__media pack-pose-stage__media--pixel"
        style={{ '--pack-stage-size': `${stagePx}px`, '--pack-sprite-size': `${spritePx}px` } as React.CSSProperties}
      >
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
          <ellipse cx="32" cy="10.8" rx="13.5" ry="4.4" fill={pedestal.shadow} fillOpacity="0.78" />
        </svg>

        <span
          className={`pack-pose-stage__sprite-wrap${motionClass ? ` ${motionClass}` : ''}`}
          role="img"
          aria-label={`${meta.name} — ${pose.label}`}
        >
          <svg
            className="pack-pose-stage__pixel-svg"
            width={spritePx}
            height={spritePx}
            viewBox={`0 0 ${sprite.width} ${sprite.height}`}
            shapeRendering="crispEdges"
            overflow="visible"
            aria-hidden="true"
            focusable="false"
            data-slot="pack-pixel-sprite"
            data-pixel-preset={pixelPreset}
            data-state-layer={pixelState}
          >
            {sprite.accessory.length > 0 && (
              <g className="pack-pixel__acc">{renderPixelSpans(sprite.accessory, pixelArchetype, 'acc')}</g>
            )}
            <g className="pack-pixel__body">{renderPixelSpans(sprite.body, pixelArchetype, 'body')}</g>
            <g
              data-slot="pack-pixel-eyes"
              data-expression={pixelState}
              className={
                isMotionActive && pixelState === 'working'
                  ? 'pack-pixel__eyes pack-pixel__eyes--blink'
                  : 'pack-pixel__eyes'
              }
            >
              {renderPixelSpans(stateLayer.eyes, pixelArchetype, 'eye')}
            </g>
            {stateLayer.badge.length > 0 && (
              <g
                data-slot="pack-pixel-badge"
                data-badge-state={pixelState}
                className={
                  isMotionActive
                    ? 'pack-pixel__badge pack-pixel__badge--pulse'
                    : 'pack-pixel__badge'
                }
              >
                {renderPixelSpans(stateLayer.badge, pixelArchetype, 'badge')}
              </g>
            )}
          </svg>
        </span>
      </span>
      {showCaption && <span className="pack-pose-stage__caption">{pose.label}</span>}
    </span>
  );
};
