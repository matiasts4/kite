import React, { useMemo } from 'react';
import type { PackPixelState } from '../../lib/packCharacters';
import {
  mapPackPixelStateToStudioEmotion,
  resolveStudio3DPackBot,
  useStudio3DPackOverridesVersion,
  type Studio3DPackArchetype,
} from '../../lib/pack/studio3dCharacterPacks';
import {
  StudioBot3DCanvas,
  type StudioBotActionRequest,
} from '../agent-presence/studio3d/StudioBot3DCanvas';
import type { Studio3DLivePriority } from '../agent-presence/studio3d/studio3dLiveBudget';
import {
  resolveFeatureInkColor,
  type StudioBot3DConfig,
  type StudioBotActivityState,
  type StudioBotCameraPreset,
  type StudioBotEmotion,
} from '../agent-presence/studio3d/types';
import '../agent-presence/agent-presence.css';

export interface Studio3DPackActorProps {
  presetId: string;
  archetype: Studio3DPackArchetype;
  pixelState?: PackPixelState;
  size: number;
  mode?: 'snapshot' | 'live';
  livePriority?: Studio3DLivePriority;
  allowOrbit?: boolean;
  emotionOverride?: StudioBotEmotion;
  activityState?: StudioBotActivityState;
  voiceLevel?: number;
  cameraPreset?: StudioBotCameraPreset;
  triggerKey?: string | number;
  actionRequest?: StudioBotActionRequest | null;
  onPoke?: () => void;
  ariaLabel?: string;
  className?: string;
}

const Studio3DFallbackGlyph: React.FC<{ config: StudioBot3DConfig; size: number }> = ({
  config,
  size,
}) => {
  const ink = resolveFeatureInkColor(config.color, config.featureInk);
  return (
    <svg
      aria-hidden="true"
      className="studio3d-pack-actor__fallback"
      width={size}
      height={size}
      viewBox="0 0 100 100"
      xmlns="http://www.w3.org/2000/svg"
    >
      <path
        d="M50 16 C72 16 84 26 84 48 C84 72 72 84 50 84 C28 84 16 72 16 48 C16 26 28 16 50 16 Z"
        fill={config.color}
      />
      <ellipse cx="38" cy="48" rx="5.2" ry="7.2" fill={ink} />
      <ellipse cx="62" cy="48" rx="5.2" ry="7.2" fill={ink} />
      <path
        d="M42 62 Q50 68 58 62"
        fill="none"
        stroke={ink}
        strokeWidth="3.2"
        strokeLinecap="round"
      />
    </svg>
  );
};

/**
 * Shared Studio 3D CLOVER-POD actor for Swarm, Argos, Appearance, KiteVerse, and Marketplace.
 * Uses `mode="snapshot"` by default so 12+ Swarm tokens or Marketplace tiles consume 0 extra live WebGL contexts.
 */
export const Studio3DPackActor: React.FC<Studio3DPackActorProps> = ({
  presetId,
  archetype,
  pixelState = 'waiting',
  size,
  mode = 'snapshot',
  livePriority = 'hero',
  allowOrbit = false,
  emotionOverride,
  activityState,
  voiceLevel = 0,
  cameraPreset,
  triggerKey,
  actionRequest = null,
  onPoke,
  ariaLabel,
  className = '',
}) => {
  const overridesVersion = useStudio3DPackOverridesVersion();
  const config = useMemo(
    () => resolveStudio3DPackBot(presetId, archetype),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [presetId, archetype, overridesVersion]
  );

  if (!config) return null;

  const emotion = emotionOverride ?? mapPackPixelStateToStudioEmotion(pixelState);
  const resolvedActivity: StudioBotActivityState =
    activityState ??
    (pixelState === 'working'
      ? 'writing'
      : pixelState === 'needs_you'
        ? 'needsYou'
        : pixelState === 'issue'
          ? 'error'
          : 'idle');
  const avatarState =
    pixelState === 'working'
      ? 'running'
      : pixelState === 'needs_you'
        ? 'needsYou'
        : pixelState === 'issue'
          ? 'error'
          : 'idle';
  const avatarMood = pixelState === 'done' ? 'greeting' : 'idle';

  return (
    <span
      className={`studio3d-pack-actor${mode === 'live' ? ' studio3d-pack-actor--live' : ''}${className ? ` ${className}` : ''}`}
      data-testid={`studio3d-pack-actor-${archetype}`}
      data-studio3d-pack={presetId}
      data-studio3d-archetype={archetype}
      data-studio3d-material={config.material}
      data-studio3d-mode={mode}
      data-studio3d-emotion={emotion}
      data-studio3d-activity={resolvedActivity}
      role={ariaLabel ? 'img' : undefined}
      aria-label={ariaLabel}
      aria-hidden={ariaLabel ? undefined : true}
      style={{
        width: size,
        height: size,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
      }}
    >
      <StudioBot3DCanvas
        actionRequest={actionRequest}
        activityState={resolvedActivity}
        allowOrbit={allowOrbit}
        cameraPreset={cameraPreset}
        config={config}
        emotion={emotion}
        fallback={<Studio3DFallbackGlyph config={config} size={size} />}
        livePriority={livePriority}
        mode={mode}
        mood={avatarMood}
        onPoke={onPoke}
        size={size}
        state={avatarState}
        triggerKey={triggerKey}
        voiceLevel={voiceLevel}
      />
    </span>
  );
};
