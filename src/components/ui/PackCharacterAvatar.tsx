import React from 'react';
import {
  normalizePackState,
  resolvePackCharacter,
  resolvePackPose,
  resolvePackRigGait,
  type ResolvePackCharacterInput,
} from '../../lib/packCharacters';
import { PackRigCanvas } from '../pack/PackRigCanvas';
import './pack-characters.css';

export type PackAvatarSize = 'xs' | 'sm' | 'md' | 'lg' | 'hero';

export interface PackCharacterAvatarProps extends ResolvePackCharacterInput {
  state?: string | null;
  isStalled?: boolean;
  failureKind?: string | null;
  size?: PackAvatarSize;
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
  showArchetypePill = false,
  showStateDot = false,
  className = '',
}) => {
  const meta = resolvePackCharacter({ name, role, systemRole, typeName, isCoordinator });
  const normalizedState = normalizePackState(state, failureKind, isStalled);
  const dotVisible = showStateDot && (normalizedState === 'working' || normalizedState === 'alert');

  const avatarEl = (
    <span
      className={`pack-avatar pack-avatar--${size} ${meta.toneClass} pack-avatar--state-${normalizedState}${className ? ` ${className}` : ''}`}
      data-testid="pack-character-avatar"
      data-pack-archetype={meta.id}
      data-pack-state={normalizedState}
      title={`${meta.name} · ${meta.roleTitle}`}
    >
      <img
        src={meta.bustSrc}
        alt={meta.name}
        className="pack-avatar__img"
        loading="lazy"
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
  showCaption?: boolean;
  className?: string;
}

const DEFAULT_RIG_SIZE: Record<PackPoseSize, number> = {
  sm: 52,
  md: 72,
  stage: 92,
};

function canUseLiveRigCanvas(): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false;
  if (typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent || '')) return false;
  if (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  ) {
    return false;
  }
  return true;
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
  showCaption = false,
  className = '',
}) => {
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
  const gait = animated ? resolvePackRigGait(input) : null;
  const useLiveRig = Boolean(gait && canUseLiveRigCanvas());
  const resolvedRigSize = rigSize ?? DEFAULT_RIG_SIZE[size];

  return (
    <span
      className={`pack-pose-stage pack-pose-stage--${size} pack-pose-stage--${variant} ${meta.toneClass} pack-pose-stage--${normalizedState}${className ? ` ${className}` : ''}`}
      data-testid="pack-pose-figure"
      data-pack-pose={pose.id}
      data-pack-archetype={meta.id}
      data-pack-variant={variant}
      data-pack-animated={useLiveRig ? 'true' : 'false'}
      data-pack-gait={gait ?? 'static'}
      title={`${meta.name} · ${pose.label}`}
    >
      <span className="pack-pose-stage__media">
        {useLiveRig && gait ? (
          <PackRigCanvas
            breed={meta.rigBreed}
            gait={gait}
            size={resolvedRigSize}
            maxFps={gait === 'run' ? 60 : gait === 'walk' ? 30 : 15}
            className="pack-pose-stage__canvas"
            ariaLabel={`${meta.name} (${pose.label})`}
          />
        ) : (
          <img
            src={pose.src}
            alt={`${meta.name} — ${pose.label}`}
            className="pack-pose-stage__img"
            loading="lazy"
            decoding="async"
          />
        )}
      </span>
      <span className="pack-pose-stage__ground" aria-hidden="true" />
      {showCaption && (
        <span className="pack-pose-stage__caption">{pose.label}</span>
      )}
    </span>
  );
};
