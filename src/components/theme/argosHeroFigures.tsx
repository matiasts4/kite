import React from 'react';
import type { HeroCharacterId } from '../../lib/themeCustomizations';
import type {
  FigureMood,
  FigureReaction,
  FigureVoiceState,
  HeroFigureStatus,
} from './ThemeHeroFigure';
import { HoundMinimalPrototypeSvg, SigilAbstractPrototypeSvg } from './argosPrototypeFigures';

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

interface ArgosFigureSpec {
  src?: string;
  alt: string;
  kind:
    | 'hound'
    | 'hound-profile'
    | 'eye-eclipse'
    | 'eye-prism'
    | 'hound-minimal'
    | 'sigil-abstract';
}

/**
 * Pixel-calibrated assets for the 4 bespoke sculptural Argos figures (512x512 alpha-matted PNGs,
 * viewBox 0 0 120 120) plus 2 pure-vector reactive prototypes (`argos-hound-minimal` &
 * `argos-sigil-abstract`). Every optical/acoustic effect stays anchored while the emblem remains
 * completely rigid and undistorted.
 */
const ARGOS_FIGURE_SPECS: Record<HeroCharacterId, ArgosFigureSpec> = {
  'argos-hound': {
    src: '/assets/argos/argos-hound.png',
    alt: 'Argos Guardián · Sabueso Nocturno',
    kind: 'hound',
  },
  'argos-hound-profile': {
    src: '/assets/argos/argos-hound-profile.png',
    alt: 'Argos Perfil · Sabueso Geométrico',
    kind: 'hound-profile',
  },
  'argos-eye-eclipse': {
    src: '/assets/argos/argos-eye-eclipse.png',
    alt: 'Ojo de Argos · Eclipse',
    kind: 'eye-eclipse',
  },
  'argos-eye-prism': {
    src: '/assets/argos/argos-eye-prism.png',
    alt: 'Ojo de Argos · Prisma',
    kind: 'eye-prism',
  },
  'argos-hound-minimal': {
    alt: 'Sabueso Minimal · Prototipo Geométrico de Argos',
    kind: 'hound-minimal',
  },
  'argos-sigil-abstract': {
    alt: 'Argos Abstracto · Prototipo Simbólico Reactivo',
    kind: 'sigil-abstract',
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

const HoundFrontOptics: React.FC<{
  uid: string;
  lightColor: string;
  flags: ExpressionFlags;
}> = ({ uid, lightColor, flags }) => {
  const isScanning = flags.isThinking || flags.isWriting;
  const isIgniting = flags.isGreeting || flags.isExcited;
  const isAwake = isScanning || flags.isNeedsYou || flags.isSpeaking || isIgniting;
  const clipId = `ah-eyes-${uid}`;
  const glowGradId = `ah-glow-${uid}`;
  const coreLight = `color-mix(in srgb, ${lightColor} 32%, #FFFFFF)`;

  const leftEyePath = 'M44.2 50.0L50.4 50.4L53.8 54.0L47.8 53.7Z';
  const rightEyePath = 'M75.8 50.0L69.6 50.4L66.2 54.0L72.2 53.7Z';

  return (
    <svg
      aria-hidden="true"
      className="kite-hc__sculpture-fx kite-hc__visor-fx kite-hc__visor-fx--hound"
      viewBox="0 0 120 120"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
    >
      <defs>
        <clipPath id={clipId}>
          <path d={leftEyePath} />
          <path d={rightEyePath} />
        </clipPath>
        <radialGradient id={glowGradId} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="1" />
          <stop offset="45%" stopColor={coreLight} stopOpacity="0.96" />
          <stop offset="85%" stopColor={lightColor} stopOpacity="0.72" />
          <stop offset="100%" stopColor={lightColor} stopOpacity="0" />
        </radialGradient>
      </defs>

      {/* Soft ambient light spill around the two eyes */}
      <g className="kite-hc__ocellus-glow" opacity={flags.isNeedsYou ? '0.82' : '0.46'}>
        <ellipse cx="49.0" cy="52.0" rx="7.2" ry="3.4" fill={lightColor} fillOpacity="0.34" />
        <ellipse cx="71.0" cy="52.0" rx="7.2" ry="3.4" fill={lightColor} fillOpacity="0.34" />
      </g>

      {/* Clipped strictly inside the recessed dark almond eye sockets */}
      <g clipPath={`url(#${clipId})`} className={flags.isError ? undefined : 'kite-hc__blink'}>
        <path d={leftEyePath} fill={lightColor} fillOpacity={isScanning ? '0.48' : '0.88'} />
        <path d={rightEyePath} fill={lightColor} fillOpacity={isScanning ? '0.48' : '0.88'} />

        {flags.isSpeaking ? (
          <OpticalVoiceBars
            color={lightColor}
            maxH={4.2}
            width={1.8}
            xs={[45.6, 48.2, 50.8, 69.2, 71.8, 74.4]}
            y={52.0}
          />
        ) : (
          <>
            {!flags.isError && (
              <g className={isScanning ? 'kite-hc__scanner-beam' : 'kite-hc__eye-gaze'}>
                <ellipse cx="49.2" cy="52.0" rx="4.4" ry="2.4" fill={`url(#${glowGradId})`} />
                <ellipse cx="70.8" cy="52.0" rx="4.4" ry="2.4" fill={`url(#${glowGradId})`} />
                <circle cx="49.2" cy="51.9" r="1.35" fill="#FFFFFF" fillOpacity="0.96" />
                <circle cx="70.8" cy="51.9" r="1.35" fill="#FFFFFF" fillOpacity="0.96" />
              </g>
            )}

            {isIgniting && !flags.isError && (
              <g className="kite-hc__visor-ignition">
                <path d={leftEyePath} fill="#FFFFFF" />
                <path d={rightEyePath} fill="#FFFFFF" />
              </g>
            )}
          </>
        )}
      </g>

      {/* Subtle gold forehead diamond glint aligned with (60, 42.7) */}
      <g
        className={`kite-hc__sentinel-diamond ${isAwake ? 'kite-hc__sentinel-diamond--awake' : ''}`}
      >
        <ellipse
          cx="60"
          cy="42.7"
          rx={isAwake ? 4.4 : 2.8}
          ry={isAwake ? 5.6 : 3.6}
          fill={flags.isError ? lightColor : isAwake ? lightColor : '#FCD34D'}
          fillOpacity={isAwake ? '0.38' : '0.14'}
        />
        <path
          d="M60 39.2L62.1 42.7L60 46.2L57.9 42.7Z"
          fill={flags.isError ? lightColor : isAwake ? coreLight : '#FEF08A'}
          fillOpacity={isAwake ? '0.88' : '0.26'}
        />
      </g>
    </svg>
  );
};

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
                <path d="M65.2 46.3L68.2 48.1L65.2 49.9L62.2 48.1Z" fill="#FFFFFF" fillOpacity="0.96" />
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

const EyeEclipseOptics: React.FC<{
  uid: string;
  lightColor: string;
  flags: ExpressionFlags;
}> = ({ uid, lightColor, flags }) => {
  const isScanning = flags.isThinking || flags.isWriting;
  const isIgniting = flags.isGreeting || flags.isExcited;
  const clipId = `ae-well-${uid}`;
  const irisGradId = `ae-iris-${uid}`;
  const scanGradId = `ae-scan-${uid}`;
  const coreLight = `color-mix(in srgb, ${lightColor} 35%, #FFFFFF)`;

  return (
    <svg
      aria-hidden="true"
      className="kite-hc__sculpture-fx kite-hc__visor-fx kite-hc__visor-fx--eye-eclipse"
      viewBox="0 0 120 120"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
    >
      <defs>
        <clipPath id={clipId}>
          <circle cx="60" cy="59.5" r="20.4" />
        </clipPath>
        <radialGradient id={irisGradId} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="1" />
          <stop offset="30%" stopColor={coreLight} stopOpacity="0.96" />
          <stop offset="68%" stopColor={lightColor} stopOpacity="0.82" />
          <stop offset="100%" stopColor={lightColor} stopOpacity="0" />
        </radialGradient>
        <radialGradient id={scanGradId} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="1" />
          <stop offset="45%" stopColor={lightColor} stopOpacity="0.72" />
          <stop offset="100%" stopColor={lightColor} stopOpacity="0" />
        </radialGradient>
      </defs>

      <g clipPath={`url(#${clipId})`}>
        {/* Deep recessed optical ambient glow */}
        <circle
          className="kite-hc__ocellus-glow"
          cx="60"
          cy="59.5"
          r="20"
          fill={lightColor}
          fillOpacity={flags.isNeedsYou ? '0.32' : '0.16'}
        />

        {/* Precision concentric horological reticle ring */}
        <g className={isScanning ? 'kite-hc__reticle-spin' : undefined}>
          <circle
            cx="60"
            cy="59.5"
            r="15.2"
            stroke={lightColor}
            strokeOpacity={isScanning ? '0.68' : '0.38'}
            strokeWidth="1.15"
            strokeDasharray="6 3.5 1.8 3.5"
          />
          <circle
            cx="60"
            cy="59.5"
            r="11.2"
            stroke={coreLight}
            strokeOpacity="0.32"
            strokeWidth="0.75"
          />
        </g>

        {flags.isSpeaking ? (
          <OpticalVoiceBars
            color={lightColor}
            maxH={14}
            width={2.6}
            xs={[46.5, 51.0, 55.5, 60.0, 64.5, 69.0, 73.5]}
            y={59.5}
          />
        ) : (
          <>
            {!flags.isError && (
              <g className={isScanning ? 'kite-hc__scanner-beam' : 'kite-hc__iris-gaze'}>
                <circle cx="60" cy="59.5" r="10.2" fill={`url(#${irisGradId})`} />
                <circle
                  cx="60"
                  cy="59.5"
                  r="6.2"
                  stroke="#FFFFFF"
                  strokeOpacity="0.72"
                  strokeWidth="0.9"
                />
                {/* Stylized vertical-slit Panoptes optical pupil */}
                <path
                  d="M60 54.4L62.8 59.5L60 64.6L57.2 59.5Z"
                  fill="#07101E"
                  fillOpacity="0.88"
                />
                <circle cx="60" cy="59.5" r="1.9" fill="#FFFFFF" fillOpacity="0.98" />
                <circle cx="57.8" cy="57.1" r="1.15" fill="#FFFFFF" fillOpacity="0.85" />
              </g>
            )}

            {isScanning && !flags.isError && (
              <g className="kite-hc__scanner-beam">
                <ellipse cx="60" cy="59.5" rx="9" ry="2.2" fill={`url(#${scanGradId})`} />
              </g>
            )}

            {isIgniting && !flags.isError && (
              <g className="kite-hc__visor-ignition">
                <circle cx="60" cy="59.5" r="16.5" stroke="#FFFFFF" strokeWidth="2.4" />
                <circle cx="60" cy="59.5" r="9.5" fill="#FFFFFF" fillOpacity="0.45" />
              </g>
            )}
          </>
        )}
      </g>
    </svg>
  );
};

const EyePrismOptics: React.FC<{
  uid: string;
  lightColor: string;
  flags: ExpressionFlags;
}> = ({ uid, lightColor, flags }) => {
  const isScanning = flags.isThinking || flags.isWriting;
  const isIgniting = flags.isGreeting || flags.isExcited;
  const clipId = `ap-prism-${uid}`;
  const coreGradId = `ap-core-${uid}`;
  const coreLight = `color-mix(in srgb, ${lightColor} 35%, #FFFFFF)`;
  const diamondPath = 'M36.0 60.0L60.0 48.2L84.0 60.0L60.0 71.8Z';

  return (
    <svg
      aria-hidden="true"
      className="kite-hc__sculpture-fx kite-hc__visor-fx kite-hc__visor-fx--eye-prism"
      viewBox="0 0 120 120"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
    >
      <defs>
        <clipPath id={clipId}>
          <path d={diamondPath} />
        </clipPath>
        <radialGradient id={coreGradId} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="1" />
          <stop offset="35%" stopColor={coreLight} stopOpacity="0.96" />
          <stop offset="72%" stopColor={lightColor} stopOpacity="0.78" />
          <stop offset="100%" stopColor={lightColor} stopOpacity="0" />
        </radialGradient>
      </defs>

      <g clipPath={`url(#${clipId})`}>
        {/* Recessed optical ambient fill + subtle faceted border trace */}
        <path
          className="kite-hc__ocellus-glow"
          d={diamondPath}
          fill={lightColor}
          fillOpacity={flags.isNeedsYou ? '0.32' : '0.16'}
        />
        <path
          d="M39.5 60.0L60.0 50.2L80.5 60.0L60.0 69.8Z"
          stroke={lightColor}
          strokeOpacity="0.48"
          strokeWidth="1.0"
        />
        <line
          x1="38"
          y1="60"
          x2="82"
          y2="60"
          stroke={lightColor}
          strokeOpacity={isScanning ? '0.52' : '0.26'}
          strokeWidth="1.1"
        />

        {flags.isSpeaking ? (
          <OpticalVoiceBars
            color={lightColor}
            maxH={13}
            width={2.5}
            xs={[46.5, 51.0, 55.5, 60.0, 64.5, 69.0, 73.5]}
            y={60.0}
          />
        ) : (
          <>
            {!flags.isError && (
              <g className={isScanning ? 'kite-hc__scanner-beam' : 'kite-hc__iris-gaze'}>
                <ellipse cx="60" cy="60" rx="11.5" ry="7.8" fill={`url(#${coreGradId})`} />
                <path
                  d="M60 52.6L67.6 60L60 67.4L52.4 60Z"
                  fill={lightColor}
                  fillOpacity="0.55"
                  stroke={coreLight}
                  strokeWidth="1.0"
                />
                <path
                  d="M60 55.4L63.2 60L60 64.6L56.8 60Z"
                  fill="#FFFFFF"
                  fillOpacity="0.98"
                />
              </g>
            )}

            {isIgniting && !flags.isError && (
              <g className="kite-hc__visor-ignition">
                <path d={diamondPath} fill="#FFFFFF" fillOpacity="0.5" />
                <line x1="38" y1="60" x2="82" y2="60" stroke="#FFFFFF" strokeWidth="2.8" />
              </g>
            )}
          </>
        )}
      </g>
    </svg>
  );
};

/**
 * Argos Rigid-Emblem Renderer (Nocturnal Hound, Geometric Profile, Eclipse Eye, Prism Eye).
 * The sculpted mark stays 100% anchored with zero tilt, perspective warp, or bounce;
 * all reactivity lives strictly inside the calibrated dark recessed eyes & optical apertures.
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
  const flags = deriveExpressionFlags(status, voiceState, reaction, mood);
  const spec = ARGOS_FIGURE_SPECS[character] ?? ARGOS_FIGURE_SPECS['argos-hound'];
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
          {spec.src ? (
            <img
              alt={spec.alt}
              className="kite-hc__sculpture-img kite-hc__sentinel-finish--native"
              decoding="async"
              draggable={false}
              src={spec.src}
            />
          ) : null}
          {spec.kind === 'hound' && (
            <HoundFrontOptics flags={flags} lightColor={lightColor} uid={uid} />
          )}
          {spec.kind === 'hound-profile' && (
            <HoundProfileOptics flags={flags} lightColor={lightColor} uid={uid} />
          )}
          {spec.kind === 'eye-eclipse' && (
            <EyeEclipseOptics flags={flags} lightColor={lightColor} uid={uid} />
          )}
          {spec.kind === 'eye-prism' && (
            <EyePrismOptics flags={flags} lightColor={lightColor} uid={uid} />
          )}
          {spec.kind === 'hound-minimal' && (
            <HoundMinimalPrototypeSvg flags={flags} lightColor={lightColor} uid={uid} />
          )}
          {spec.kind === 'sigil-abstract' && (
            <SigilAbstractPrototypeSvg flags={flags} lightColor={lightColor} uid={uid} />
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
