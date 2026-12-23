import React from 'react';
import type { HeroCharacterId } from '../../lib/themeCustomizations';
import type { PackPixelState } from '../../lib/packCharacters';
import type { PackPixelArchetype } from '../../lib/pack/packPixelPack';
import { PackCharacterAvatar, PackPoseFigure, usePackPixelPreset } from '../ui/PackCharacterAvatar';
import { isBakedPixelCharacterPreset } from '../pixelfx/PixelFxCharacterStage';
import { useCharacterPackRegistryVersion } from '../../lib/pack/characterPackRegistry';
import { isStudio3DCharacterPack } from '../../lib/pack/studio3dCharacterPacks';
import { usePixelFxBudget } from '../../lib/pixelfx/pixelFxPrefs';
import { useMessages } from '../../lib/i18n';
import { rightDockChromeMessages } from '../../lib/i18n/messages/rightDockChrome';
import type {
  FigureMood,
  FigureReaction,
  FigureVoiceState,
  HeroFigureStatus,
} from './ThemeHeroFigure';

export interface ExpressionFlags {
  isError: boolean;
  isNeedsYou: boolean;
  isListening: boolean;
  isThinking: boolean;
  isSpeaking: boolean;
  isWriting: boolean;
  isExcited: boolean;
  isGreeting: boolean;
}

export function deriveExpressionFlags(
  status: HeroFigureStatus = 'idle',
  voiceState: FigureVoiceState = 'idle',
  reaction: FigureReaction = 'idle',
  mood: FigureMood = 'idle'
): ExpressionFlags {
  return {
    isError: status === 'error' || voiceState === 'error' || voiceState === 'muted',
    isNeedsYou: status === 'needsYou',
    isListening: voiceState === 'listening',
    isThinking: status === 'thinking' || voiceState === 'thinking' || voiceState === 'transcribing',
    isSpeaking: voiceState === 'speaking',
    isWriting: status === 'writing' || mood === 'curious',
    isExcited: reaction === 'excited',
    isGreeting: reaction === 'greeting',
  };
}

export function getToneColor(flags: ExpressionFlags, customColor?: string | null): string {
  if (flags.isError) return 'var(--status-failed, #ef4444)';
  if (flags.isNeedsYou) return 'var(--warning-text, #f59e0b)';
  if (customColor) return customColor;
  return 'var(--accent, #38bdf8)';
}

export interface ArgosHeroSvgProps {
  uid: string;
  character: HeroCharacterId;
  customColor?: string | null;
  status?: HeroFigureStatus;
  voiceState?: FigureVoiceState;
  reaction?: FigureReaction;
  mood?: FigureMood;
  live3D?: boolean;
  variant?: 'hero' | 'miniature' | 'watermark' | 'card' | 'assistant';
}

type ArgosAltKey =
  | 'argosAltHoundProfile'
  | 'argosAltPackAlpha'
  | 'argosAltPackTracker'
  | 'argosAltPackHunter'
  | 'argosAltPackSentinel'
  | 'argosAltPackArctic'
  | 'argosAltPackWatcher';

interface ArgosFigureSpec {
  pixelArchetype: PackPixelArchetype;
  altKey: ArgosAltKey;
  kind:
    | 'hound-profile'
    | 'pack-alpha'
    | 'pack-tracker'
    | 'pack-hunter'
    | 'pack-sentinel'
    | 'pack-arctic'
    | 'pack-watcher';
}

/**
 * Maps each Argos / Pack hero character ID to its Pixel Pack sprite archetype
 * and clean accessibility label key. All visual states render through Canto Pixel Pack
 * sprites paired with an optical/acoustic reaction SVG overlay.
 */
const ARGOS_FIGURE_SPECS: Record<HeroCharacterId, ArgosFigureSpec> = {
  'argos-hound-profile': {
    pixelArchetype: 'coordinator',
    altKey: 'argosAltHoundProfile',
    kind: 'hound-profile',
  },
  'argos-pack-alpha': {
    pixelArchetype: 'alpha',
    altKey: 'argosAltPackAlpha',
    kind: 'pack-alpha',
  },
  'argos-pack-tracker': {
    pixelArchetype: 'tracker',
    altKey: 'argosAltPackTracker',
    kind: 'pack-tracker',
  },
  'argos-pack-hunter': {
    pixelArchetype: 'hunter',
    altKey: 'argosAltPackHunter',
    kind: 'pack-hunter',
  },
  'argos-pack-sentinel': {
    pixelArchetype: 'sentinel',
    altKey: 'argosAltPackSentinel',
    kind: 'pack-sentinel',
  },
  'argos-pack-arctic': {
    pixelArchetype: 'arctic',
    altKey: 'argosAltPackArctic',
    kind: 'pack-arctic',
  },
  'argos-pack-watcher': {
    pixelArchetype: 'watcher',
    altKey: 'argosAltPackWatcher',
    kind: 'pack-watcher',
  },
};

function resolveHeroPixelState(
  flags: ExpressionFlags,
  voiceState: FigureVoiceState,
): PackPixelState {
  if (flags.isError) return voiceState === 'muted' ? 'retired' : 'issue';
  if (flags.isNeedsYou) return 'needs_you';
  return 'working';
}

const OpticalVoiceBars: React.FC<{
  color: string;
  xs: readonly number[];
  y: number;
  maxH?: number;
  width?: number;
}> = ({ color, xs, y, maxH = 8.5, width = 2.4 }) => {
  const mid = (xs.length - 1) / 2;
  return (
    <g className="theme-hero-figure__bars">
      {xs.map((x, idx) => {
        const dist = Math.abs(idx - mid) / Math.max(1, mid);
        const h = Math.max(2.6, maxH * (1 - dist * 0.55));
        const isCenter = dist < 0.45;
        return (
          <rect
            key={x}
            className="theme-hero-figure__bar"
            x={x - width / 2}
            y={y - h / 2}
            width={width}
            height={h}
            rx={width / 2}
            fill={isCenter ? '#FFFFFF' : color}
          />
        );
      })}
    </g>
  );
};

const ListeningRippleRings: React.FC<{
  cx: number;
  cy: number;
  color: string;
}> = ({ cx, cy, color }) => (
  <g aria-hidden="true">
    <circle
      className="kite-hc__listen-attune"
      cx={cx}
      cy={cy}
      r="42"
      stroke={color}
      strokeOpacity="0.46"
      strokeWidth="1.25"
    />
    <circle
      className="kite-hc__listen-wave"
      cx={cx}
      cy={cy}
      r="49"
      stroke={color}
      strokeOpacity="0.34"
      strokeWidth="1.1"
    />
    <circle
      className="kite-hc__listen-wave kite-hc__listen-wave--outer"
      cx={cx}
      cy={cy}
      r="56"
      stroke={color}
      strokeOpacity="0.22"
      strokeWidth="0.95"
    />
  </g>
);

const PixelPackOptics: React.FC<{
  uid: string;
  kind: ArgosFigureSpec['kind'];
  lightColor: string;
  flags: ExpressionFlags;
}> = ({ uid, kind, lightColor, flags }) => {
  const isScanning = flags.isThinking || flags.isWriting;
  const isIgniting = flags.isGreeting || flags.isExcited;
  const glowGradId = `px-glow-${uid}`;

  return (
    <svg
      aria-hidden="true"
      className={`kite-hc__sculpture-fx kite-hc__visor-fx kite-hc__visor-fx--${kind}`}
      viewBox="0 0 120 120"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
    >
      <defs>
        <radialGradient id={glowGradId} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor={lightColor} stopOpacity="0.24" />
          <stop offset="65%" stopColor={lightColor} stopOpacity="0.08" />
          <stop offset="100%" stopColor={lightColor} stopOpacity="0" />
        </radialGradient>
      </defs>

      {flags.isListening && !flags.isError && (
        <ListeningRippleRings color={lightColor} cx={60} cy={52} />
      )}

      {flags.isSpeaking ? (
        <OpticalVoiceBars
          color={lightColor}
          maxH={7.2}
          width={2.2}
          xs={[51.0, 55.5, 60.0, 64.5, 69.0]}
          y={109.0}
        />
      ) : (
        !flags.isError && (
          <g className={isScanning ? 'kite-hc__scanner-beam' : 'kite-hc__eye-gaze'}>
            <ellipse
              className="kite-hc__ocellus-glow"
              cx="60"
              cy="48"
              rx="22"
              ry="14"
              fill={`url(#${glowGradId})`}
            />
          </g>
        )
      )}

      {isIgniting && !flags.isError && (
        <g className="kite-hc__visor-ignition">
          <circle
            cx="60"
            cy="54"
            r="46"
            stroke={lightColor}
            strokeOpacity="0.52"
            strokeWidth="1.4"
          />
        </g>
      )}
    </svg>
  );
};

/**
 * Argos & La Manada Pixel Pack Renderer.
 * Renders the 24x24 / 18x18 Pixel Pack sprite + holographic pedestal inside the fixed stage
 * with clean outer acoustic/optical cues preserving theme reactivity and click pulse interactions.
 */
export const ArgosHeroSvg: React.FC<ArgosHeroSvgProps> = ({
  uid,
  character,
  customColor = null,
  status = 'idle',
  voiceState = 'idle',
  reaction = 'idle',
  mood = 'idle',
  live3D = false,
  variant = 'hero',
}) => {
  const { t } = useMessages(rightDockChromeMessages);
  const [pixelPreset] = usePackPixelPreset();
  const [pixelFxBudget] = usePixelFxBudget();
  useCharacterPackRegistryVersion();
  const flags = deriveExpressionFlags(status, voiceState, reaction, mood);
  const spec = ARGOS_FIGURE_SPECS[character] ?? ARGOS_FIGURE_SPECS['argos-hound-profile'];
  const lightColor = flags.isError
    ? 'var(--status-failed, #ef4444)'
    : flags.isNeedsYou
      ? 'var(--warning-text, #f59e0b)'
      : customColor ?? getToneColor(flags, null);
  const pixelState = resolveHeroPixelState(flags, voiceState);
  const poseSize =
    variant === 'assistant'
      ? 'sm'
      : variant === 'card'
        ? 'md'
        : 'stage';
  const poseRigSize =
    variant === 'assistant'
      ? 56
      : variant === 'card'
        ? 72
        : 132;
  const isStudio3D = isStudio3DCharacterPack(pixelPreset);
  const renderAttr = isStudio3D ? 'studio3d' : 'pixel';
  const hasPackV2PixelFx =
    !isStudio3D && isBakedPixelCharacterPreset(pixelPreset) && pixelFxBudget !== 'off';
  const shouldAnimate =
    variant === 'hero' &&
    (isStudio3D ||
      hasPackV2PixelFx ||
      flags.isListening ||
      flags.isSpeaking ||
      flags.isThinking ||
      flags.isWriting ||
      flags.isNeedsYou ||
      flags.isError);
  const showSvgOptics = variant !== 'miniature';

  return (
    <div
      className={`kite-hc kite-hc--argos kite-hc--sculpture kite-hc--${character}`}
      data-argos-variation={spec.kind}
      data-pack-render={renderAttr}
      data-pack-pixel-archetype={spec.pixelArchetype}
    >
      <div className="kite-hc__sentinel-stage">
        <div
          aria-hidden="true"
          className="kite-hc__sculpture-aura"
          style={{ '--sculpture-tone': lightColor } as React.CSSProperties}
        />

        <div className="kite-hc__sculpture-frame">
          <div
            className="kite-hc__sculpture-img kite-hc__pixel-stage"
            data-pack-pixel-archetype={spec.pixelArchetype}
            data-pack-render={renderAttr}
          >
            {variant === 'miniature' ? (
              <PackCharacterAvatar
                ariaLabel={t(spec.altKey)}
                isCoordinator={spec.pixelArchetype === 'coordinator'}
                name={spec.pixelArchetype}
                pixelArchetype={spec.pixelArchetype}
                pixelState={pixelState}
                size="sm"
              />
            ) : (
              <PackPoseFigure
                animated={shouldAnimate}
                ariaLabel={t(spec.altKey)}
                isCoordinator={spec.pixelArchetype === 'coordinator'}
                name={spec.pixelArchetype}
                pixelArchetype={spec.pixelArchetype}
                pixelState={pixelState}
                preferLiveStudio3D={live3D && variant === 'hero'}
                rigSize={poseRigSize}
                size={poseSize}
                variant="floating"
              />
            )}
          </div>
          {showSvgOptics && (
            <PixelPackOptics
              flags={flags}
              kind={spec.kind}
              lightColor={lightColor}
              uid={uid}
            />
          )}
        </div>
      </div>

      <div
        aria-hidden="true"
        className="kite-hc__sculpture-shadow"
        style={{ '--sculpture-tone': lightColor } as React.CSSProperties}
      />
    </div>
  );
};
