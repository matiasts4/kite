import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import './agent-presence/agent-presence.css';
import {
  ACCESSORIES,
  ACCESSORY_NAMES,
  AURAS,
  AURA_NAMES,
  AVATAR_CHARACTER_ARCHETYPES,
  EYE_NAMES,
  EYES,
  FORM_NAMES,
  FORMS,
  LEGACY_FORMS,
  deriveAvatarChoice,
  getFormPath,
  isValidAvatarCharacterSelection,
  type AgentAvatarProps,
  type AvatarAccessory,
  type AvatarAura,
  type AvatarCharacterArchetype,
  type AvatarCharacterSelection,
  type AvatarChoice,
  type AvatarEyes,
  type AvatarForm,
  type AvatarMood,
  type AvatarState,
  type AvatarVariant,
  type StudioBot3DConfig,
  type StudioBotEmotion,
} from './agent-presence/types';
import { PALETTES, SWATCHES, getAvatarPalette } from './agent-presence/palettes';
import { CompanionPresenceSvg } from './agent-presence/CompanionPresenceSvg';
import { StudioBot3DCanvas } from './agent-presence/studio3d/StudioBot3DCanvas';
import {
  PixelCharacterV2Sprite,
  isBakedPixelCharacterPreset,
  useCharacterPowerCast,
} from './pixelfx/PixelFxCharacterStage';
import { useCharacterPackRegistryVersion } from '../lib/pack/characterPackRegistry';
import { toPixelFxSpriteBudgetMode, usePixelFxBudget } from '../lib/pixelfx/pixelFxPrefs';
import type { KiteCharacterV2State } from '../lib/pixelfx/kiteCharactersManifest.generated';
import { useMessages } from '../lib/i18n';
import { modsSecondaryAndArgosUiMessages } from '../lib/i18n/messages/modsSecondaryAndArgosUi';
import { applyElementGaze, useViewportGaze } from '../lib/useViewportGaze';

export type {
  AgentAvatarProps,
  AvatarAccessory,
  AvatarAura,
  AvatarCharacterArchetype,
  AvatarCharacterSelection,
  AvatarChoice,
  AvatarEyes,
  AvatarForm,
  AvatarMood,
  AvatarState,
  AvatarVariant,
  StudioBot3DConfig,
  StudioBotEmotion,
};

export {
  ACCESSORIES,
  ACCESSORY_NAMES,
  AURAS,
  AURA_NAMES,
  AVATAR_CHARACTER_ARCHETYPES,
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
  isValidAvatarCharacterSelection,
};

function resolveCharacterPixelState(
  state: AvatarState,
  mood: AvatarMood,
  poked: boolean
): KiteCharacterV2State {
  if (poked || mood === 'greeting' || mood === 'excited') return 'done';
  if (state === 'running') return 'working';
  if (state === 'needsYou') return 'needs_you';
  if (state === 'error') return 'issue';
  return 'waiting';
}

export const AgentAvatar: React.FC<AgentAvatarProps> = ({
  id,
  name,
  avatar: avatarProp,
  choice,
  size = 30,
  state = 'idle',
  mood = 'idle',
  emotion,
  variant = 'avatar',
  interactive,
  allowOrbit = false,
  studioRenderMode,
  livePriority,
  activityState,
  voiceLevel,
  cameraPreset,
  actionRequest,
  onStudioReady,
  triggerKey,
  label,
  className = '',
}) => {
  const { t } = useMessages(modsSecondaryAndArgosUiMessages);
  useCharacterPackRegistryVersion();
  const [pixelFxBudget] = usePixelFxBudget();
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

  const activeCharacter =
    avatar.kind === 'character' &&
    avatar.character &&
    isBakedPixelCharacterPreset(avatar.character.packId)
      ? avatar.character
      : null;

  const activeStudio3D =
    !activeCharacter && avatar.kind === 'studio3d' && avatar.studio3d
      ? avatar.studio3d
      : null;

  const effectiveStudioMode: 'live' | 'snapshot' =
    studioRenderMode ??
    (variant === 'hero' || (variant === 'card' && size > 48) || size > 56
      ? 'live'
      : 'snapshot');

  const charBudgetMode =
    !isInteractive && size < 36 && state === 'idle' && !poked
      ? 'reduced'
      : toPixelFxSpriteBudgetMode(pixelFxBudget);

  const {
    casting: charCasting,
    castKey: charCastKey,
    powerEntry: charPowerEntry,
    castPower: castCharPower,
  } = useCharacterPowerCast(
    activeCharacter ? activeCharacter.packId : null,
    activeCharacter ? activeCharacter.archetype : 'coordinator',
    charBudgetMode,
  );

  const triggerPoke = useCallback(() => {
    setPoked(true);
    if (activeCharacter) {
      castCharPower();
    }
    if (pokeTimerRef.current !== null) {
      window.clearTimeout(pokeTimerRef.current);
    }
    const holdMs = activeCharacter && charPowerEntry ? charPowerEntry.durationMs : 680;
    pokeTimerRef.current = window.setTimeout(() => {
      setPoked(false);
      pokeTimerRef.current = null;
    }, holdMs);
  }, [activeCharacter, castCharPower, charPowerEntry]);

  useEffect(() => {
    setPoked(false);
    if (pokeTimerRef.current !== null) {
      window.clearTimeout(pokeTimerRef.current);
      pokeTimerRef.current = null;
    }
  }, [effectiveId]);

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

  const companionFallbackSvg = (
    <svg
      aria-hidden={activeStudio3D ? true : label === undefined}
      aria-label={activeStudio3D ? undefined : label}
      className={`agent-avatar${activeStudio3D ? ' agent-avatar--studio3d-fallback' : `${stateClass}${extraClass}`}`}
      data-kind="companion"
      data-mood={mood}
      data-state={state}
      data-variant={variant}
      height={size}
      role={activeStudio3D || label === undefined ? 'presentation' : 'img'}
      viewBox="0 0 100 100"
      width={size}
      xmlns="http://www.w3.org/2000/svg"
    >
      {!activeStudio3D && hasBadge && (
        <defs>
          <mask id={maskId} maskUnits="userSpaceOnUse" x="-40" y="-40" width="180" height="180">
            <rect fill="white" height="180" width="180" x="-40" y="-40" />
            <circle cx={dotCenter} cy={dotCenter} fill="black" r={dotSize / 2 + margin} />
          </mask>
        </defs>
      )}

      <g mask={!activeStudio3D && hasBadge ? `url(#${maskId})` : undefined}>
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

      {!activeStudio3D && hasBadge && (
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

  const visual = activeCharacter ? (
    (() => {
      const pixelState = resolveCharacterPixelState(state, mood, poked && !charCasting);
      const isProwl = activeCharacter.packId === 'prowl';
      const isCompactCharacter = variant === 'avatar' && size <= 38;
      const spriteW = size;
      const spriteH = isProwl ? Math.max(12, Math.round((size * 48) / 64)) : size;
      const showPowerPill =
        charCasting && Boolean(charPowerEntry) && (variant === 'card' || variant === 'hero');

      return (
        <span
          aria-hidden={label === undefined}
          aria-label={label}
          className={`agent-avatar agent-avatar--character${isCompactCharacter ? ' agent-avatar--character-compact' : ''}${charCasting ? ' agent-avatar--casting' : ''}${stateClass}${extraClass}`}
          data-casting-power={charCasting ? 'true' : undefined}
          data-character-archetype={activeCharacter.archetype}
          data-character-pack={activeCharacter.packId}
          data-compact-frame={isCompactCharacter ? 'true' : undefined}
          data-kind="character"
          data-mood={mood}
          data-power-name={charCasting && charPowerEntry ? charPowerEntry.powerName : undefined}
          data-state={state}
          data-variant={variant}
          role={label === undefined ? 'presentation' : 'img'}
          style={
            {
              width: size,
              height: size,
              ...(charPowerEntry?.powerAccent
                ? { '--px-power-accent': charPowerEntry.powerAccent }
                : {}),
            } as React.CSSProperties
          }
        >
          <PixelCharacterV2Sprite
            archetype={activeCharacter.archetype}
            budgetMode={charBudgetMode}
            castKey={charCastKey}
            casting={charCasting}
            height={spriteH}
            preset={activeCharacter.packId}
            size={spriteH}
            state={pixelState}
            width={spriteW}
          />
          {showPowerPill && charPowerEntry && (
            <span className="kite-pxpower-pill" data-testid="agent-avatar-power-pill">
              {charPowerEntry.powerName}
            </span>
          )}
          {hasBadge && (
            <span
              aria-hidden="true"
              className={`agent-avatar__char-badge agent-avatar__char-badge--${state}`}
              data-avatar-badge="true"
            />
          )}
        </span>
      );
    })()
  ) : activeStudio3D ? (
    <span
      aria-hidden={label === undefined}
      aria-label={label}
      className={`agent-avatar agent-avatar--studio3d${stateClass}${extraClass}`}
      data-kind="studio3d"
      data-mood={mood}
      data-state={state}
      data-studio3d-appendage={activeStudio3D.appendage}
      data-studio3d-material={activeStudio3D.material}
      data-studio3d-mode={effectiveStudioMode}
      data-variant={variant}
      role={label === undefined ? 'presentation' : 'img'}
      style={{ width: size, height: size }}
    >
      <StudioBot3DCanvas
        actionRequest={actionRequest}
        activityState={activityState}
        allowOrbit={allowOrbit}
        cameraPreset={cameraPreset}
        config={activeStudio3D}
        emotion={emotion}
        fallback={companionFallbackSvg}
        livePriority={
          livePriority ??
          (variant === 'hero' ? 'hero' : 'companion')
        }
        mode={effectiveStudioMode}
        mood={mood}
        onPoke={triggerPoke}
        onReady={onStudioReady}
        size={size}
        state={state}
        triggerKey={poked ? `poke-${triggerKey ?? 'click'}` : triggerKey}
        voiceLevel={voiceLevel}
      />
      {hasBadge && (
        <span
          aria-hidden="true"
          className={`agent-avatar__char-badge agent-avatar__char-badge--${state}`}
          data-avatar-badge="true"
        />
      )}
    </span>
  ) : (
    companionFallbackSvg
  );

  if (!isInteractive) {
    return visual;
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
      title={
        label ??
        (activeCharacter && charPowerEntry
          ? `${charPowerEntry.powerName} — ${t('avatarClickToPoke')}`
          : t('avatarClickToPoke'))
      }
    >
      {visual}
    </span>
  );
};

export default AgentAvatar;
