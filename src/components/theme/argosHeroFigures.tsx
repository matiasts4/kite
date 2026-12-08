import React from 'react';
import type { HeroCharacterId } from '../../lib/themeCustomizations';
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
  variant?: 'hero' | 'miniature' | 'watermark' | 'card' | 'assistant';
}

interface PackEyeGeometry {
  cx: number;
  cy: number;
  rx: number;
  ry: number;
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
  src: string;
  altKey: ArgosAltKey;
  kind:
    | 'hound-profile'
    | 'pack-alpha'
    | 'pack-tracker'
    | 'pack-hunter'
    | 'pack-sentinel'
    | 'pack-arctic'
    | 'pack-watcher';
  eye?: PackEyeGeometry;
}

/**
 * Pixel-calibrated alpha-matted assets (512x512 PNGs, viewBox 0 0 120 120) for the canonical
 * sculptural Argos Profile and the 6 Matte Editorial Fur Pack profiles. Every optical and
 * acoustic reaction stays strictly anchored to each silhouette's measured eye socket while the
 * emblem remains completely rigid and undistorted.
 */
const ARGOS_FIGURE_SPECS: Record<HeroCharacterId, ArgosFigureSpec> = {
  'argos-hound-profile': {
    src: '/assets/argos/argos-hound-profile.png',
    altKey: 'argosAltHoundProfile',
    kind: 'hound-profile',
  },
  'argos-pack-alpha': {
    src: '/assets/argos/argos-pack-alpha.png',
    altKey: 'argosAltPackAlpha',
    kind: 'pack-alpha',
    eye: { cx: 66.2, cy: 46.8, rx: 3.6, ry: 2.2 },
  },
  'argos-pack-tracker': {
    src: '/assets/argos/argos-pack-tracker.png',
    altKey: 'argosAltPackTracker',
    kind: 'pack-tracker',
    eye: { cx: 65.4, cy: 32.2, rx: 3.8, ry: 2.3 },
  },
  'argos-pack-hunter': {
    src: '/assets/argos/argos-pack-hunter.png',
    altKey: 'argosAltPackHunter',
    kind: 'pack-hunter',
    eye: { cx: 64.8, cy: 46.8, rx: 3.5, ry: 2.1 },
  },
  'argos-pack-sentinel': {
    src: '/assets/argos/argos-pack-sentinel.png',
    altKey: 'argosAltPackSentinel',
    kind: 'pack-sentinel',
    eye: { cx: 66.1, cy: 47.0, rx: 3.5, ry: 2.1 },
  },
  'argos-pack-arctic': {
    src: '/assets/argos/argos-pack-arctic.png',
    altKey: 'argosAltPackArctic',
    kind: 'pack-arctic',
    eye: { cx: 65.8, cy: 46.7, rx: 3.8, ry: 2.4 },
  },
  'argos-pack-watcher': {
    src: '/assets/argos/argos-pack-watcher.png',
    altKey: 'argosAltPackWatcher',
    kind: 'pack-watcher',
    eye: { cx: 68.7, cy: 23.4, rx: 3.5, ry: 2.1 },
  },
};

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
      r="6.4"
      stroke={color}
      strokeOpacity="0.58"
      strokeWidth="1.15"
    />
    <circle
      className="kite-hc__listen-wave"
      cx={cx}
      cy={cy}
      r="10.2"
      stroke={color}
      strokeOpacity="0.44"
      strokeWidth="1.1"
    />
    <circle
      className="kite-hc__listen-wave kite-hc__listen-wave--outer"
      cx={cx}
      cy={cy}
      r="15.0"
      stroke={color}
      strokeOpacity="0.3"
      strokeWidth="0.95"
    />
  </g>
);

const HoundProfileOptics: React.FC<{
  uid: string;
  lightColor: string;
  flags: ExpressionFlags;
}> = ({ uid, lightColor, flags }) => {
  const isScanning = flags.isThinking || flags.isWriting;
  const isIgniting = flags.isGreeting || flags.isExcited;
  const clipId = `ap-eye-${uid}`;
  const glowGradId = `ap-glow-${uid}`;
  const coreLight = `color-mix(in srgb, ${lightColor} 32%, #FFFFFF)`;
  const eyePath = 'M56.2 48.0L65.4 45.2L73.6 49.6L65.0 50.8Z';

  return (
    <svg
      aria-hidden="true"
      className="kite-hc__sculpture-fx kite-hc__visor-fx kite-hc__visor-fx--hound-profile"
      viewBox="0 0 120 120"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
    >
      <defs>
        <clipPath id={clipId}>
          <path d={eyePath} />
        </clipPath>
        <radialGradient id={glowGradId} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="1" />
          <stop offset="42%" stopColor={coreLight} stopOpacity="0.96" />
          <stop offset="82%" stopColor={lightColor} stopOpacity="0.72" />
          <stop offset="100%" stopColor={lightColor} stopOpacity="0" />
        </radialGradient>
      </defs>

      <ellipse
        className="kite-hc__ocellus-glow"
        cx="65.2"
        cy="48.2"
        rx="10.8"
        ry="4.8"
        fill={lightColor}
        fillOpacity={flags.isNeedsYou ? '0.52' : '0.28'}
      />

      {flags.isListening && !flags.isError && (
        <ListeningRippleRings color={lightColor} cx={65.2} cy={48.1} />
      )}

      <g clipPath={`url(#${clipId})`} className={flags.isError ? undefined : 'kite-hc__blink'}>
        <path d={eyePath} fill={lightColor} fillOpacity={isScanning ? '0.45' : '0.86'} />

        {flags.isSpeaking ? (
          <OpticalVoiceBars
            color={lightColor}
            maxH={4.8}
            width={1.9}
            xs={[59.0, 62.0, 65.0, 68.0, 71.0]}
            y={48.2}
          />
        ) : (
          <>
            {!flags.isError && (
              <g className={isScanning ? 'kite-hc__scanner-beam' : 'kite-hc__eye-gaze'}>
                <ellipse cx="65.2" cy="48.1" rx="6.2" ry="3.1" fill={`url(#${glowGradId})`} />
                <path
                  d="M65.2 46.3L68.2 48.1L65.2 49.9L62.2 48.1Z"
                  fill="#FFFFFF"
                  fillOpacity="0.96"
                />
              </g>
            )}

            {isIgniting && !flags.isError && (
              <g className="kite-hc__visor-ignition">
                <path d={eyePath} fill="#FFFFFF" />
              </g>
            )}
          </>
        )}
      </g>
    </svg>
  );
};

const PackProfileOptics: React.FC<{
  uid: string;
  kind: ArgosFigureSpec['kind'];
  eye: PackEyeGeometry;
  lightColor: string;
  flags: ExpressionFlags;
}> = ({ uid, kind, eye, lightColor, flags }) => {
  const isScanning = flags.isThinking || flags.isWriting;
  const isIgniting = flags.isGreeting || flags.isExcited;
  const isActiveColor =
    flags.isError || flags.isNeedsYou || flags.isListening || isScanning || flags.isSpeaking || isIgniting;
  const clipId = `pk-eye-${uid}`;
  const glowGradId = `pk-glow-${uid}`;
  const coreLight = `color-mix(in srgb, ${lightColor} 38%, #FFFFFF)`;
  const barStep = Math.max(2.1, eye.rx * 0.62);
  const voiceXs = [
    eye.cx - barStep * 2,
    eye.cx - barStep,
    eye.cx,
    eye.cx + barStep,
    eye.cx + barStep * 2,
  ];

  return (
    <svg
      aria-hidden="true"
      className={`kite-hc__sculpture-fx kite-hc__visor-fx kite-hc__visor-fx--${kind}`}
      viewBox="0 0 120 120"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
    >
      <defs>
        <clipPath id={clipId}>
          <ellipse cx={eye.cx} cy={eye.cy} rx={eye.rx * 1.18} ry={eye.ry * 1.15} />
        </clipPath>
        <radialGradient id={glowGradId} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.96" />
          <stop offset="44%" stopColor={coreLight} stopOpacity="0.82" />
          <stop offset="82%" stopColor={lightColor} stopOpacity="0.48" />
          <stop offset="100%" stopColor={lightColor} stopOpacity="0" />
        </radialGradient>
      </defs>

      {/* Soft optical bloom anchored to the calibrated eye position */}
      <ellipse
        className="kite-hc__ocellus-glow kite-hc__idle-breath"
        cx={eye.cx}
        cy={eye.cy}
        rx={eye.rx * 2.5}
        ry={eye.ry * 2.1}
        fill={lightColor}
        fillOpacity={flags.isError || flags.isNeedsYou ? '0.46' : isActiveColor ? '0.32' : '0.18'}
      />

      {flags.isListening && !flags.isError && (
        <ListeningRippleRings color={lightColor} cx={eye.cx} cy={eye.cy} />
      )}

      <g clipPath={`url(#${clipId})`} className={flags.isError ? undefined : 'kite-hc__blink'}>
        <ellipse
          cx={eye.cx}
          cy={eye.cy}
          rx={eye.rx * 1.12}
          ry={eye.ry * 1.05}
          fill={lightColor}
          fillOpacity={flags.isError ? '0.78' : flags.isNeedsYou ? '0.62' : isScanning ? '0.42' : '0.26'}
        />

        {flags.isSpeaking ? (
          <OpticalVoiceBars
            color={lightColor}
            maxH={Math.max(4.4, eye.ry * 2.1)}
            width={1.6}
            xs={voiceXs}
            y={eye.cy}
          />
        ) : (
          <>
            {!flags.isError && (
              <g className={isScanning ? 'kite-hc__scanner-beam' : 'kite-hc__eye-gaze'}>
                <ellipse
                  cx={eye.cx}
                  cy={eye.cy}
                  rx={eye.rx * 1.05}
                  ry={eye.ry * 0.92}
                  fill={`url(#${glowGradId})`}
                />
                <circle
                  cx={eye.cx + 0.5}
                  cy={eye.cy - 0.35}
                  r={Math.max(0.95, eye.ry * 0.42)}
                  fill="#FFFFFF"
                  fillOpacity="0.92"
                />
              </g>
            )}

            {isIgniting && !flags.isError && (
              <g className="kite-hc__visor-ignition">
                <ellipse cx={eye.cx} cy={eye.cy} rx={eye.rx * 1.15} ry={eye.ry * 1.1} fill="#FFFFFF" />
              </g>
            )}
          </>
        )}
      </g>
    </svg>
  );
};

/**
 * Argos & La Manada Rigid-Profile Renderer.
 * Keeps the sculpted profile 100% anchored with zero tilt, perspective warp, or bounce;
 * all live reactivity resides cleanly in the calibrated eye optics and listening ripples.
 */
export const ArgosHeroSvg: React.FC<ArgosHeroSvgProps> = ({
  uid,
  character,
  customColor = null,
  status = 'idle',
  voiceState = 'idle',
  reaction = 'idle',
  mood = 'idle',
}) => {
  const { t } = useMessages(rightDockChromeMessages);
  const flags = deriveExpressionFlags(status, voiceState, reaction, mood);
  const spec = ARGOS_FIGURE_SPECS[character] ?? ARGOS_FIGURE_SPECS['argos-hound-profile'];
  const lightColor = flags.isError
    ? 'var(--status-failed, #ef4444)'
    : flags.isNeedsYou
      ? 'var(--warning-text, #f59e0b)'
      : customColor ?? getToneColor(flags, null);

  return (
    <div
      className={`kite-hc kite-hc--argos kite-hc--sculpture kite-hc--${character}`}
      data-argos-variation={spec.kind}
    >
      <div className="kite-hc__sentinel-stage">
        <div
          aria-hidden="true"
          className="kite-hc__sculpture-aura"
          style={{ '--sculpture-tone': lightColor } as React.CSSProperties}
        />

        <div className="kite-hc__sculpture-frame">
          <img
            alt={t(spec.altKey)}
            className="kite-hc__sculpture-img kite-hc__sentinel-finish--native"
            decoding="async"
            draggable={false}
            src={spec.src}
          />
          {spec.kind === 'hound-profile' ? (
            <HoundProfileOptics flags={flags} lightColor={lightColor} uid={uid} />
          ) : spec.eye ? (
            <PackProfileOptics
              eye={spec.eye}
              flags={flags}
              kind={spec.kind}
              lightColor={lightColor}
              uid={uid}
            />
          ) : null}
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
