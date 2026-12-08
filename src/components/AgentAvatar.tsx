import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import './agent-presence/agent-presence.css';
import {
  ACCESSORIES,
  ACCESSORY_NAMES,
  AURAS,
  AURA_NAMES,
  EYE_NAMES,
  EYES,
  FORM_NAMES,
  FORMS,
  LEGACY_FORMS,
  deriveAvatarChoice,
  getFormPath,
  type AgentAvatarProps,
  type AvatarAccessory,
  type AvatarAura,
  type AvatarChoice,
  type AvatarEyes,
  type AvatarForm,
  type AvatarMood,
  type AvatarState,
  type AvatarVariant,
} from './agent-presence/types';
import { PALETTES, SWATCHES, getAvatarPalette } from './agent-presence/palettes';
import { CompanionPresenceSvg } from './agent-presence/CompanionPresenceSvg';
import { useMessages } from '../lib/i18n';
import { modsSecondaryAndArgosUiMessages } from '../lib/i18n/messages/modsSecondaryAndArgosUi';
import { applyElementGaze, useViewportGaze } from '../lib/useViewportGaze';

export type {
  AgentAvatarProps,
  AvatarAccessory,
  AvatarAura,
  AvatarChoice,
  AvatarEyes,
  AvatarForm,
  AvatarMood,
  AvatarState,
  AvatarVariant,
};

export {
  ACCESSORIES,
  ACCESSORY_NAMES,
  AURAS,
  AURA_NAMES,
  EYE_NAMES,
  EYES,
  FORM_NAMES,
  FORMS,
  LEGACY_FORMS,
  PALETTES,
  SWATCHES,
  deriveAvatarChoice,
  getAvatarPalette,
  getFormPath,
};

export const AgentAvatar: React.FC<AgentAvatarProps> = ({
  id,
  name,
  avatar: avatarProp,
  choice,
  size = 30,
  state = 'idle',
  mood = 'idle',
  variant = 'avatar',
  interactive,
  triggerKey,
  label,
  className = '',
}) => {
  const { t } = useMessages(modsSecondaryAndArgosUiMessages);
  const rawId = useId();
  const uid = rawId.replace(/[^a-zA-Z0-9_-]/g, '_');
  const maskId = `agent-avatar-mask-${uid}`;

  const effectiveId = id || name || 'agent';
  const effectiveChoice = choice ?? avatarProp;
  const avatar = deriveAvatarChoice(effectiveId, effectiveChoice);
  const palette = getAvatarPalette(avatar.swatch);

  const isInteractive = interactive ?? (variant === 'hero' || variant === 'card');

  const wrapRef = useRef<HTMLSpanElement | null>(null);
  const pokeTimerRef = useRef<number | null>(null);
  const prevTriggerRef = useRef<string | number | undefined>(triggerKey);
  const [poked, setPoked] = useState(false);

  // Viewport-wide smooth pointer gaze tracking (shared singleton passive listener)
  useViewportGaze(wrapRef, isInteractive, {
    radius: variant === 'hero' ? 185 : 135,
    maxTiltDeg: variant === 'hero' ? 11 : 9.5,
  });

  const triggerPoke = useCallback(() => {
    setPoked(true);
    if (pokeTimerRef.current !== null) {
      window.clearTimeout(pokeTimerRef.current);
    }
    pokeTimerRef.current = window.setTimeout(() => {
      setPoked(false);
      pokeTimerRef.current = null;
    }, 680);
  }, []);

  useEffect(() => {
    if (!isInteractive) return;
    if (prevTriggerRef.current !== triggerKey) {
      prevTriggerRef.current = triggerKey;
      triggerPoke();
    }
  }, [isInteractive, triggerKey, triggerPoke]);

  useEffect(() => {
    return () => {
      if (pokeTimerRef.current !== null) {
        window.clearTimeout(pokeTimerRef.current);
      }
    };
  }, []);

  const handleLocalPointerMove = useCallback(
    (e: React.PointerEvent<HTMLSpanElement>) => {
      const el = wrapRef.current;
      if (!el) return;
      applyElementGaze(el, e.clientX, e.clientY, variant === 'hero' ? 185 : 135, variant === 'hero' ? 11 : 9.5);
    },
    [variant]
  );

  const dotRatio = 0.3;
  const marginRatio = 0.065;
  const dotSize = Math.max(7, size * dotRatio) * (100 / Math.max(1, size));
  const margin = Math.max(1.5, size * marginRatio) * (100 / Math.max(1, size));
  const dotCenter = 100 - dotSize / 2 + margin;
  const hasBadge = variant !== 'hero' && state !== 'idle';

  const stateClass =
    state === 'running'
      ? ' agent-avatar--running'
      : state === 'needsYou'
        ? ' agent-avatar--needs-you'
        : state === 'error'
          ? ' agent-avatar--error'
          : '';
  const extraClass = className ? ` ${className}` : '';

  const badgeFill =
    state === 'running'
      ? 'var(--status-running, #34d399)'
      : state === 'error'
        ? 'var(--status-failed, #f85149)'
        : 'var(--warning, #f59e0b)';

  const svg = (
    <svg
      aria-hidden={label === undefined}
      aria-label={label}
      className={`agent-avatar${stateClass}${extraClass}`}
      data-kind="companion"
      data-mood={mood}
      data-state={state}
      data-variant={variant}
      height={size}
      role={label === undefined ? 'presentation' : 'img'}
      viewBox="0 0 100 100"
      width={size}
      xmlns="http://www.w3.org/2000/svg"
    >
      {hasBadge && (
        <defs>
          <mask id={maskId} maskUnits="userSpaceOnUse" x="-40" y="-40" width="180" height="180">
            <rect fill="white" height="180" width="180" x="-40" y="-40" />
            <circle cx={dotCenter} cy={dotCenter} fill="black" r={dotSize / 2 + margin} />
          </mask>
        </defs>
      )}

      <g mask={hasBadge ? `url(#${maskId})` : undefined}>
        <CompanionPresenceSvg
          uid={uid}
          avatar={avatar}
          palette={palette}
          state={state}
          mood={mood}
          variant={variant}
          size={size}
          poked={poked}
        />
      </g>

      {hasBadge && (
        <circle
          data-avatar-badge="true"
          cx={dotCenter}
          cy={dotCenter}
          fill={badgeFill}
          r={dotSize / 2}
        />
      )}
    </svg>
  );

  if (!isInteractive) {
    return svg;
  }

  return (
    <span
      ref={wrapRef}
      className="ap-wrap"
      data-interactive="true"
      data-poked={poked ? 'true' : undefined}
      onClick={triggerPoke}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          triggerPoke();
        }
      }}
      onPointerMove={handleLocalPointerMove}
      role="button"
      tabIndex={0}
      title={label ?? t('avatarClickToPoke')}
    >
      {svg}
    </span>
  );
};

export default AgentAvatar;
