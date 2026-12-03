import React from 'react';
import type { ExpressionFlags } from './argosHeroFigures';

export interface ArgosPrototypeSvgProps {
  uid: string;
  lightColor: string;
  flags: ExpressionFlags;
}

const PrototypeVoiceBars: React.FC<{
  color: string;
  xs: readonly number[];
  y: number;
  maxH?: number;
  width?: number;
}> = ({ color, xs, y, maxH = 8.5, width = 2.2 }) => {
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

/**
 * Prototype 1 (`argos-hound-minimal`):
 * Pure-vector geometric minimalist hound aligned with Argos's right-facing profile.
 * Keeps the silhouette 100% rigid while subtle internal eye, ear-facet, ridge, and
 * acoustic wave cues react distinctly to idle (reposo), listening (escuchando),
 * thinking/writing (pensando), speaking, needsYou, greeting/excited, and error.
 */
export const HoundMinimalPrototypeSvg: React.FC<ArgosPrototypeSvgProps> = ({
  uid,
  lightColor,
  flags,
}) => {
  const isScanning = flags.isThinking || flags.isWriting;
  const isIgniting = flags.isGreeting || flags.isExcited;
  const isListening = flags.isListening;
  const isIdle = !isScanning && !isListening && !flags.isSpeaking && !flags.isNeedsYou && !flags.isError;
  const eyeClipId = `ahm-eye-${uid}`;
  const bodyGradId = `ahm-body-${uid}`;
  const crownGradId = `ahm-crown-${uid}`;
  const snoutGradId = `ahm-snout-${uid}`;
  const glowGradId = `ahm-glow-${uid}`;
  const coreLight = `color-mix(in srgb, ${lightColor} 32%, #FFFFFF)`;
  const eyePath = 'M55.8 48.2L65.4 45.0L74.0 49.4L65.0 51.0Z';

  return (
    <svg
      aria-label="Prototipo 1 · Sabueso Geométrico Minimalista de Argos"
      className="kite-hc__vector-emblem kite-hc__vector-emblem--hound-minimal"
      role="img"
      viewBox="0 0 120 120"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
    >
      <defs>
        <linearGradient id={bodyGradId} x1="22" y1="22" x2="96" y2="104" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#1E2B42" />
          <stop offset="52%" stopColor="#121A2B" />
          <stop offset="100%" stopColor="#090E18" />
        </linearGradient>
        <linearGradient id={crownGradId} x1="44" y1="14" x2="92" y2="56" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#CBD5E1" stopOpacity="0.92" />
          <stop offset="48%" stopColor="#64748B" stopOpacity="0.86" />
          <stop offset="100%" stopColor="#27344D" stopOpacity="0.95" />
        </linearGradient>
        <linearGradient id={snoutGradId} x1="56" y1="48" x2="100" y2="68" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#26344D" />
          <stop offset="65%" stopColor="#162033" />
          <stop offset="100%" stopColor="#0B111E" />
        </linearGradient>
        <clipPath id={eyeClipId}>
          <path d={eyePath} />
        </clipPath>
        <radialGradient id={glowGradId} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="1" />
          <stop offset="44%" stopColor={coreLight} stopOpacity="0.96" />
          <stop offset="82%" stopColor={lightColor} stopOpacity="0.72" />
          <stop offset="100%" stopColor={lightColor} stopOpacity="0" />
        </radialGradient>
      </defs>

      {/* Listening acoustic waves near brow/ear & snout plane */}
      {(isListening || flags.isSpeaking) && !flags.isError && (
        <g aria-hidden="true" className="kite-hc__listen-group">
          <path
            className="kite-hc__listen-wave"
            d="M78.5 32.5A16 16 0 0 1 88.5 44.5"
            stroke={lightColor}
            strokeLinecap="round"
            strokeOpacity="0.78"
            strokeWidth="1.5"
          />
          <path
            className="kite-hc__listen-wave kite-hc__listen-wave--outer"
            d="M83.5 26.5A23 23 0 0 1 97.5 43.5"
            stroke={lightColor}
            strokeLinecap="round"
            strokeOpacity="0.46"
            strokeWidth="1.2"
          />
          <path
            className="kite-hc__listen-wave"
            d="M27.5 34.0A15 15 0 0 0 21.5 46.5"
            stroke={lightColor}
            strokeLinecap="round"
            strokeOpacity="0.52"
            strokeWidth="1.35"
          />
        </g>
      )}

      {/* Rear secondary ear */}
      <path d="M54.5 38.5L64.5 16.5L68.2 41.2Z" fill="#131C2D" />
      <path d="M54.5 38.5L64.5 16.5L61.4 39.8Z" fill="#334155" fillOpacity="0.68" />

      {/* Main sculptural neck & bust silhouette */}
      <path
        d="M36.0 41.5L47.0 12.5L55.0 38.5L72.5 43.2L78.8 50.2L101.0 56.2L97.0 64.8L89.5 69.4L72.0 68.2L59.0 107.5L21.5 79.0Z"
        fill={`url(#${bodyGradId})`}
      />

      {/* Cool titanium back-of-neck & front-ear rim highlights for dark/light contrast */}
      <path d="M36.0 41.5L39.4 47.0L24.8 78.6L21.5 79.0Z" fill="#CBD5E1" fillOpacity="0.76" />
      <path d="M47.0 12.5L55.0 38.5L51.4 39.8L47.0 19.8Z" fill="#CBD5E1" fillOpacity="0.84" />
      <path d="M47.0 12.5L36.0 41.5L40.4 42.6L47.0 19.8Z" fill="#475569" fillOpacity="0.72" />

      {/* Crown & chamfered snout planes */}
      <path d="M55.0 38.5L72.5 43.2L78.8 50.2L65.4 45.0L51.4 39.8Z" fill={`url(#${crownGradId})`} />
      <path d="M72.5 43.2L78.8 50.2L101.0 56.2L95.6 53.0L76.6 47.4Z" fill="#CBD5E1" fillOpacity="0.72" />
      <path d="M55.8 48.2L74.0 49.4L101.0 56.2L92.0 61.6L55.8 58.6Z" fill={`url(#${snoutGradId})`} />
      <path d="M55.8 58.6L92.0 61.6L89.5 69.4L63.5 67.6L51.5 66.2Z" fill="#101827" />
      <path d="M92.0 61.6L101.0 56.2L97.0 64.8L89.5 69.4Z" fill="#080D16" />

      {/* Throat & lower cheek shadow planes */}
      <path d="M45.4 45.2L55.8 48.2L63.5 67.6L51.5 66.2L42.5 53.5Z" fill="#182338" />
      <path d="M51.5 66.2L72.0 68.2L59.0 107.5L49.8 78.0Z" fill="#0B1220" />

      {/* Inner ear recessed cavity + champagne-gold diamond accent */}
      <path d="M47.0 20.5L51.2 39.2L45.4 44.6L40.8 35.8Z" fill="#070B14" />
      <path
        className={isListening ? 'kite-hc__listen-attune' : undefined}
        d="M47.0 22.0L50.6 38.6L45.4 43.6L41.6 35.6Z"
        stroke={isListening || flags.isNeedsYou ? lightColor : '#E2C086'}
        strokeOpacity={isListening || flags.isNeedsYou ? '0.94' : '0.86'}
        strokeWidth="1.25"
      />

      {/* Signature Argos champagne-gold architectural ridge down cheek & neck */}
      <path
        className={isIgniting ? 'kite-hc__visor-ignition' : undefined}
        d="M45.4 43.6L42.2 52.8L42.8 75.5L58.4 106.2"
        stroke={flags.isNeedsYou ? lightColor : '#E2C086'}
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeOpacity="0.88"
        strokeWidth="1.4"
      />

      {/* Crisp minimalist outer contour hairline for light & dark theme legibility */}
      <path
        d="M36.0 41.5L47.0 12.5L55.0 38.5L64.5 16.5L68.2 41.2L72.5 43.2L78.8 50.2L101.0 56.2L97.0 64.8L89.5 69.4L72.0 68.2L59.0 107.5L21.5 79.0Z"
        stroke="#94A3B8"
        strokeLinejoin="round"
        strokeOpacity="0.34"
        strokeWidth="0.9"
      />

      {/* Thinking telemetry pips along the neck ridge */}
      {isScanning && !flags.isError && (
        <g aria-hidden="true">
          <path className="kite-hc__think-node" d="M42.4 55.6L44.2 57.4L42.4 59.2L40.6 57.4Z" fill={lightColor} />
          <path className="kite-hc__think-node" d="M42.8 65.4L44.6 67.2L42.8 69.0L41.0 67.2Z" fill={lightColor} />
          <path className="kite-hc__think-node" d="M44.6 75.2L46.4 77.0L44.6 78.8L42.8 77.0Z" fill={lightColor} />
        </g>
      )}

      {/* Recessed eye socket + ambient glow */}
      <ellipse
        className={`kite-hc__ocellus-glow ${isIdle ? 'kite-hc__idle-breath' : ''}`.trim()}
        cx="65.0"
        cy="48.2"
        rx={isListening ? '11.8' : '10.2'}
        ry={isListening ? '5.4' : '4.5'}
        fill={lightColor}
        fillOpacity={isListening ? '0.46' : flags.isNeedsYou ? '0.52' : '0.28'}
      />
      <path d={eyePath} fill="#050912" stroke="#CBD5E1" strokeOpacity="0.44" strokeWidth="0.65" />

      {/* Live optical eye strictly clipped inside the hound's recessed socket */}
      <g clipPath={`url(#${eyeClipId})`} className={flags.isError ? undefined : 'kite-hc__blink'}>
        <path
          d={eyePath}
          fill={lightColor}
          fillOpacity={flags.isError ? '0.26' : isScanning ? '0.42' : isListening ? '0.94' : '0.84'}
        />

        {flags.isSpeaking ? (
          <PrototypeVoiceBars
            color={lightColor}
            maxH={4.8}
            width={1.85}
            xs={[58.8, 61.8, 64.8, 67.8, 70.8]}
            y={48.2}
          />
        ) : flags.isError ? (
          <path
            d="M58.4 48.2L65.2 46.2L71.6 49.0L65.0 50.0Z"
            stroke={lightColor}
            strokeOpacity="0.92"
            strokeWidth="1.2"
          />
        ) : (
          <>
            <g className={isScanning ? 'kite-hc__scanner-beam' : 'kite-hc__eye-gaze'}>
              <ellipse
                cx="65.0"
                cy="48.2"
                rx={isListening ? '7.0' : '6.0'}
                ry={isListening ? '3.4' : '2.9'}
                fill={`url(#${glowGradId})`}
              />
              <path
                d="M65.0 46.4L68.0 48.2L65.0 50.0L62.0 48.2Z"
                fill="#FFFFFF"
                fillOpacity="0.98"
              />
            </g>

            {isIgniting && (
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

/**
 * Prototype 2 (`argos-sigil-abstract`):
 * Abstract/symbolic geometric Argos monolith with subtle reactive traits:
 * - Twin architectural upper chevrons (subtle vigilance crest)
 * - Recessed central optical aperture with 2D cursor-tracking diamond iris
 * - Panoptes 3-node micro-triad that pulses sequentially while thinking
 * - Hairline orbital constellation ring + lower acoustic horizon + listening wave arcs
 */
export const SigilAbstractPrototypeSvg: React.FC<ArgosPrototypeSvgProps> = ({
  uid,
  lightColor,
  flags,
}) => {
  const isScanning = flags.isThinking || flags.isWriting;
  const isIgniting = flags.isGreeting || flags.isExcited;
  const isListening = flags.isListening;
  const isIdle = !isScanning && !isListening && !flags.isSpeaking && !flags.isNeedsYou && !flags.isError;
  const apertureClipId = `asa-ap-${uid}`;
  const bodyGradId = `asa-body-${uid}`;
  const irisGradId = `asa-iris-${uid}`;
  const coreLight = `color-mix(in srgb, ${lightColor} 34%, #FFFFFF)`;
  const aperturePath = 'M38.5 60.0L60.0 49.2L81.5 60.0L60.0 70.8Z';

  return (
    <svg
      aria-label="Prototipo 2 · Figura Abstracta Simbólica de Argos"
      className="kite-hc__vector-emblem kite-hc__vector-emblem--sigil-abstract"
      role="img"
      viewBox="0 0 120 120"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
    >
      <defs>
        <linearGradient id={bodyGradId} x1="30" y1="18" x2="90" y2="102" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#1E2B42" />
          <stop offset="48%" stopColor="#121B2D" />
          <stop offset="100%" stopColor="#090E18" />
        </linearGradient>
        <radialGradient id={irisGradId} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="1" />
          <stop offset="35%" stopColor={coreLight} stopOpacity="0.96" />
          <stop offset="72%" stopColor={lightColor} stopOpacity="0.82" />
          <stop offset="100%" stopColor={lightColor} stopOpacity="0" />
        </radialGradient>
        <clipPath id={apertureClipId}>
          <path d={aperturePath} />
        </clipPath>
      </defs>

      {/* Outer hairline architectural constellation ring (spins calmly while thinking) */}
      <g className={isScanning ? 'kite-hc__reticle-spin' : undefined}>
        <circle
          cx="60"
          cy="60"
          r="43.5"
          stroke={isScanning || isListening ? lightColor : '#94A3B8'}
          strokeDasharray="18 8 4 8"
          strokeOpacity={isScanning ? '0.62' : isListening ? '0.52' : '0.24'}
          strokeWidth="1.0"
        />
        <line x1="60" y1="12.5" x2="60" y2="16.0" stroke="#E2C086" strokeOpacity="0.65" strokeWidth="1.1" />
        <line x1="60" y1="104.0" x2="60" y2="107.5" stroke="#E2C086" strokeOpacity="0.65" strokeWidth="1.1" />
        <line x1="12.5" y1="60" x2="16.0" y2="60" stroke="#94A3B8" strokeOpacity="0.45" strokeWidth="1.0" />
        <line x1="104.0" y1="60" x2="107.5" y2="60" stroke="#94A3B8" strokeOpacity="0.45" strokeWidth="1.0" />
      </g>

      {/* Concentric acoustic wave arcs (active in listening & speaking states) */}
      {(isListening || flags.isSpeaking) && !flags.isError && (
        <g aria-hidden="true" className="kite-hc__listen-group">
          <path
            className="kite-hc__listen-wave"
            d="M21.0 43.0A43 43 0 0 0 21.0 77.0"
            stroke={lightColor}
            strokeLinecap="round"
            strokeOpacity="0.72"
            strokeWidth="1.45"
          />
          <path
            className="kite-hc__listen-wave"
            d="M99.0 43.0A43 43 0 0 1 99.0 77.0"
            stroke={lightColor}
            strokeLinecap="round"
            strokeOpacity="0.72"
            strokeWidth="1.45"
          />
          <path
            className="kite-hc__listen-wave kite-hc__listen-wave--outer"
            d="M15.0 38.5A50 50 0 0 0 15.0 81.5"
            stroke={lightColor}
            strokeLinecap="round"
            strokeOpacity="0.42"
            strokeWidth="1.15"
          />
          <path
            className="kite-hc__listen-wave kite-hc__listen-wave--outer"
            d="M105.0 38.5A50 50 0 0 1 105.0 81.5"
            stroke={lightColor}
            strokeLinecap="round"
            strokeOpacity="0.42"
            strokeWidth="1.15"
          />
        </g>
      )}

      {/* Faceted obsidian-titanium symbolic diamond monolith */}
      <path d="M60.0 18.0L94.0 60.0L60.0 102.0L26.0 60.0Z" fill={`url(#${bodyGradId})`} />
      {/* Subtle directional chamfer planes */}
      <path d="M60.0 18.0L94.0 60.0L60.0 46.0Z" fill="#CBD5E1" fillOpacity="0.16" />
      <path d="M60.0 18.0L26.0 60.0L60.0 46.0Z" fill="#94A3B8" fillOpacity="0.09" />
      <path d="M26.0 60.0L60.0 102.0L60.0 74.0Z" fill="#050810" fillOpacity="0.46" />
      <path d="M94.0 60.0L60.0 102.0L60.0 74.0Z" fill="#0B1222" fillOpacity="0.32" />

      {/* Outer platinum hairline + inner champagne-gold chamfer frame */}
      <path
        d="M60.0 18.0L94.0 60.0L60.0 102.0L26.0 60.0Z"
        stroke="#94A3B8"
        strokeLinejoin="round"
        strokeOpacity="0.38"
        strokeWidth="0.95"
      />
      <path
        d="M60.0 23.0L88.8 60.0L60.0 97.0L31.2 60.0Z"
        stroke="#E2C086"
        strokeLinejoin="round"
        strokeOpacity="0.48"
        strokeWidth="0.85"
      />

      {/* Subtle Trait 1: Twin architectural upper chevrons (attune on listening / greeting) */}
      <g className={isListening ? 'kite-hc__listen-attune' : undefined}>
        <path
          d="M44.5 44.5L53.5 36.2L57.2 39.2"
          stroke={isListening || isIgniting ? lightColor : '#CBD5E1'}
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeOpacity={isListening || isIgniting ? '0.94' : '0.58'}
          strokeWidth="1.45"
        />
        <path
          d="M75.5 44.5L66.5 36.2L62.8 39.2"
          stroke={isListening || isIgniting ? lightColor : '#CBD5E1'}
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeOpacity={isListening || isIgniting ? '0.94' : '0.58'}
          strokeWidth="1.45"
        />
      </g>

      {/* Subtle Trait 2: Panoptes 3-node micro-triad (sequential pulse when thinking) */}
      <g aria-hidden="true">
        <path
          className={isScanning ? 'kite-hc__think-node' : undefined}
          d="M60.0 27.6L62.2 30.2L60.0 32.8L57.8 30.2Z"
          fill={isScanning || flags.isNeedsYou ? lightColor : '#E2C086'}
          fillOpacity={isScanning || flags.isNeedsYou ? '0.96' : '0.64'}
        />
        <path
          className={isScanning ? 'kite-hc__think-node' : undefined}
          d="M48.0 80.2L49.8 82.0L48.0 83.8L46.2 82.0Z"
          fill={isScanning || flags.isNeedsYou ? lightColor : '#E2C086'}
          fillOpacity={isScanning || flags.isNeedsYou ? '0.92' : '0.44'}
        />
        <path
          className={isScanning ? 'kite-hc__think-node' : undefined}
          d="M72.0 80.2L73.8 82.0L72.0 83.8L70.2 82.0Z"
          fill={isScanning || flags.isNeedsYou ? lightColor : '#E2C086'}
          fillOpacity={isScanning || flags.isNeedsYou ? '0.92' : '0.44'}
        />
      </g>

      {/* Subtle Trait 3: Lower acoustic horizon curve */}
      <path
        className={isListening ? 'kite-hc__listen-attune' : undefined}
        d="M49.0 77.2Q60.0 82.5 71.0 77.2"
        stroke={isListening || flags.isSpeaking ? lightColor : '#94A3B8'}
        strokeLinecap="round"
        strokeOpacity={isListening || flags.isSpeaking ? '0.9' : '0.28'}
        strokeWidth={isListening || flags.isSpeaking ? '1.5' : '1.0'}
      />

      {/* Recessed central optical aperture */}
      <path d={aperturePath} fill="#050912" stroke="#CBD5E1" strokeOpacity="0.46" strokeWidth="0.9" />

      <g clipPath={`url(#${apertureClipId})`}>
        <path
          className={`kite-hc__ocellus-glow ${isIdle ? 'kite-hc__idle-breath' : ''}`.trim()}
          d={aperturePath}
          fill={lightColor}
          fillOpacity={isListening ? '0.32' : flags.isNeedsYou ? '0.34' : '0.16'}
        />
        <line
          x1="40"
          y1="60"
          x2="80"
          y2="60"
          stroke={lightColor}
          strokeOpacity={isScanning ? '0.52' : isListening ? '0.44' : '0.22'}
          strokeWidth="0.95"
        />

        {flags.isSpeaking ? (
          <PrototypeVoiceBars
            color={lightColor}
            maxH={12}
            width={2.3}
            xs={[47.0, 51.4, 55.7, 60.0, 64.3, 68.6, 73.0]}
            y={60.0}
          />
        ) : flags.isError ? (
          <path
            d="M60.0 54.0L66.2 60.0L60.0 66.0L53.8 60.0Z"
            stroke={lightColor}
            strokeOpacity="0.92"
            strokeWidth="1.4"
          />
        ) : (
          <g className={isIdle ? 'kite-hc__blink' : undefined}>
            <g className={isScanning ? 'kite-hc__scanner-beam' : 'kite-hc__iris-gaze'}>
              <ellipse
                cx="60"
                cy="60"
                rx={isListening ? '11.4' : '9.6'}
                ry={isListening ? '7.8' : '6.8'}
                fill={`url(#${irisGradId})`}
              />
              <circle
                cx="60"
                cy="60"
                r={isListening ? '6.6' : '5.2'}
                stroke="#FFFFFF"
                strokeOpacity={isListening ? '0.9' : '0.68'}
                strokeWidth={isListening ? '1.15' : '0.85'}
              />
              {/* Subtle vertical symbolic focal core */}
              <path
                d="M60.0 55.6L62.6 60.0L60.0 64.4L57.4 60.0Z"
                fill="#FFFFFF"
                fillOpacity="0.98"
              />
              <circle cx="58.2" cy="58.0" r="0.95" fill="#FFFFFF" fillOpacity="0.9" />
            </g>

            {isIgniting && (
              <g className="kite-hc__visor-ignition">
                <path d={aperturePath} fill="#FFFFFF" fillOpacity="0.48" />
                <line x1="40" y1="60" x2="80" y2="60" stroke="#FFFFFF" strokeWidth="2.4" />
              </g>
            )}
          </g>
        )}
      </g>
    </svg>
  );
};
