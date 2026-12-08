import React, { useId } from 'react';

export interface ArgosEmblemOrbProps {
  state?: string;
  size?: number;
  /** Render as a crisp zero-animation static thumbnail (used inside Settings picker grid). */
  thumbnail?: boolean;
}

const EYE_SOCKET_PATH = 'M56.2 48.0L65.4 45.2L73.6 49.6L65.0 50.8Z';
const VOICE_BAR_XS = [59.0, 62.0, 65.0, 68.0, 71.0] as const;

function resolveEmblemTone(state: string): string {
  switch (state) {
    case 'listening':
      return 'var(--argos-tone-listening, #2ed1fa)';
    case 'thinking':
      return 'var(--argos-tone-thinking, #a37aff)';
    case 'speaking':
      return 'var(--argos-tone-speaking, #38e0bd)';
    case 'connecting':
      return 'var(--argos-tone-connecting, #f2b852)';
    case 'error':
      return 'var(--status-failed, #ef4444)';
    case 'idle':
    case 'muted':
      return 'var(--argos-tone-idle, #9eacc7)';
    default:
      return 'var(--accent, #6badff)';
  }
}

/**
 * Canonical sculptural Argos Hound emblem renderer for the floating assistant,
 * HeroCard preview, VoicePickerModal, and Settings thumbnail tile.
 * Uses zero WebGL contexts: couples the pixel-calibrated obsidian-gold hound silhouette
 * with a live SVG optical visor driven by ArgosOrb's CSS variables (--orb-level, --orb-shift-x/y).
 */
export const ArgosEmblemOrb: React.FC<ArgosEmblemOrbProps> = ({
  state = 'connected',
  size = 72,
  thumbnail = false,
}) => {
  const uid = useId().replace(/:/g, '');
  const clipId = `argos-emblem-eye-${uid}`;
  const glowId = `argos-emblem-glow-${uid}`;
  const tone = resolveEmblemTone(state);
  const isListening = state === 'listening';
  const isThinking = state === 'thinking' || state === 'connecting';
  const isSpeaking = state === 'speaking';
  const isError = state === 'error';

  return (
    <span
      className={[
        'argos-emblem',
        `argos-emblem--${state}`,
        thumbnail ? 'argos-emblem--thumbnail' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      style={{ '--argos-emblem-tone': tone } as React.CSSProperties}
      data-emblem-state={state}
      aria-hidden="true"
    >
      <span className="argos-emblem__plate" />
      <span className="argos-emblem__rim" />
      {!thumbnail && isThinking && (
        <svg
          className="argos-emblem__orbit"
          viewBox="0 0 120 120"
          fill="none"
          aria-hidden="true"
          focusable="false"
        >
          <circle
            cx="60"
            cy="60"
            r="56"
            stroke="var(--argos-emblem-tone)"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeDasharray="62 290"
          />
        </svg>
      )}
      {!thumbnail && <span className="argos-emblem__ripple" />}

      <span className="argos-emblem__stage">
        <img
          src="/assets/argos/argos-hound-profile.png"
          alt=""
          width={size}
          height={size}
          className="argos-emblem__img"
          decoding="async"
          draggable={false}
        />

        <svg
          className="argos-emblem__optics"
          viewBox="0 0 120 120"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
          aria-hidden="true"
          focusable="false"
        >
          <defs>
            <clipPath id={clipId}>
              <path d={EYE_SOCKET_PATH} />
            </clipPath>
            <radialGradient id={glowId} cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="#FFFFFF" stopOpacity="1" />
              <stop offset="45%" stopColor={tone} stopOpacity="0.96" />
              <stop offset="100%" stopColor={tone} stopOpacity="0" />
            </radialGradient>
          </defs>

          <ellipse
            className="argos-emblem__eye-halo"
            cx="65.2"
            cy="48.2"
            rx="11.5"
            ry="5.2"
            fill={tone}
            fillOpacity={isError ? '0.58' : isSpeaking || isListening ? '0.44' : '0.3'}
          />

          {!thumbnail && isListening && !isError && (
            <g className="argos-emblem__sonar">
              <circle cx="65.2" cy="48.1" r="7.5" stroke={tone} strokeWidth="1.25" strokeOpacity="0.72" />
              <circle cx="65.2" cy="48.1" r="13.5" stroke={tone} strokeWidth="1.05" strokeOpacity="0.45" />
            </g>
          )}

          <g clipPath={`url(#${clipId})`}>
            <path
              d={EYE_SOCKET_PATH}
              fill={tone}
              fillOpacity={isError ? '0.94' : isThinking ? '0.48' : '0.88'}
            />

            {isSpeaking ? (
              <g className="argos-emblem__voice-bars">
                {VOICE_BAR_XS.map((x, idx) => {
                  const mid = (VOICE_BAR_XS.length - 1) / 2;
                  const dist = Math.abs(idx - mid) / mid;
                  const h = Math.max(2.4, 5.2 * (1 - dist * 0.45));
                  return (
                    <rect
                      key={x}
                      className={`argos-emblem__voice-bar argos-emblem__voice-bar--${idx}`}
                      x={x - 0.95}
                      y={48.2 - h / 2}
                      width="1.9"
                      height={h}
                      rx="0.95"
                      fill={dist < 0.45 ? '#FFFFFF' : tone}
                    />
                  );
                })}
              </g>
            ) : !isError ? (
              <g
                className={
                  thumbnail
                    ? undefined
                    : isThinking
                      ? 'argos-emblem__scan'
                      : 'argos-emblem__gaze'
                }
              >
                <ellipse cx="65.2" cy="48.1" rx="6.4" ry="3.2" fill={`url(#${glowId})`} />
                <path
                  d="M65.2 46.2L68.4 48.1L65.2 50.0L62.0 48.1Z"
                  fill="#FFFFFF"
                  fillOpacity="0.96"
                />
              </g>
            ) : (
              <rect x="57.5" y="47.2" width="15.0" height="2.0" rx="1" fill="#FFFFFF" fillOpacity="0.92" />
            )}
          </g>
        </svg>
      </span>
    </span>
  );
};
