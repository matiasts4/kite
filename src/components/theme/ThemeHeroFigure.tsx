import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  getActivePaletteForState,
  getHeroCharacterDescriptor,
  getHeroFigureFamily,
  getThemePackById,
  normalizeHeroCharacterId,
  normalizeHeroFigureId,
  readThemeCustomizations,
  resolveEffectiveHeroFigure,
  type ConcreteHeroFigureId,
  type HeroCharacterId,
  type HeroFigureId,
  type KiteThemeCustomizations,
} from '../../lib/themeCustomizations';
import { ArgosHeroSvg } from './argosHeroFigures';
import type { Studio3DLivePriority } from '../agent-presence/studio3d/studio3dLiveBudget';
import { applyElementGaze, useViewportGaze } from '../../lib/useViewportGaze';
import { useMessages } from '../../lib/i18n';
import { rightDockChromeMessages } from '../../lib/i18n/messages/rightDockChrome';

export type FigureVoiceState =
  | 'idle'
  | 'listening'
  | 'transcribing'
  | 'thinking'
  | 'speaking'
  | 'muted'
  | 'error';

export type FigureMood = 'idle' | 'greeting' | 'curious' | 'excited';
export type FigureReaction = 'idle' | 'greeting' | 'excited';
export type HeroFigureStatus = 'idle' | 'writing' | 'thinking' | 'needsYou' | 'error';

export interface ThemeHeroFigureProps {
  character?: HeroCharacterId;
  figure?: HeroFigureId;
  fallbackFigure?: Exclude<ConcreteHeroFigureId, 'none'>;
  color?: string | null;
  paletteId?: string;
  variant?: 'hero' | 'miniature' | 'watermark' | 'card' | 'assistant';
  status?: HeroFigureStatus;
  voiceState?: FigureVoiceState;
  voiceLevel?: number;
  mood?: FigureMood;
  triggerKey?: string | number;
  interactive?: boolean;
  live3D?: boolean;
  livePriority?: Studio3DLivePriority;
  className?: string;
}

const GREETING_DURATION_MS = 1200;
const EXCITED_DURATION_MS = 950;

export const ThemeHeroFigure: React.FC<ThemeHeroFigureProps> = ({
  character,
  figure,
  fallbackFigure,
  color,
  paletteId,
  variant = 'hero',
  status = 'idle',
  voiceState = 'idle',
  voiceLevel = 0,
  mood = 'idle',
  triggerKey,
  interactive,
  live3D,
  livePriority = 'hero',
  className = '',
}) => {
  const { t } = useMessages(rightDockChromeMessages);
  const uid = useId().replace(/:/g, '');
  const isHero = variant === 'hero';
  const effectiveLive3D = live3D ?? isHero;
  const isInteractive = interactive ?? isHero;

  const [liveState, setLiveState] = useState<KiteThemeCustomizations>(() =>
    readThemeCustomizations()
  );
  const [reaction, setReaction] = useState<FigureReaction>(() =>
    isHero ? 'greeting' : 'idle'
  );
  const [burstCount, setBurstCount] = useState(0);
  const reactionTimerRef = useRef<number | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  // Track cursor strictly for the optical focus inside the visor (maxTiltDeg: 0 keeps the helm rigid).
  useViewportGaze(rootRef, isInteractive, {
    radius: 220,
    maxTiltDeg: 0,
  });

  const scheduleReactionReset = useCallback((durationMs: number) => {
    if (reactionTimerRef.current !== null) {
      window.clearTimeout(reactionTimerRef.current);
    }
    reactionTimerRef.current = window.setTimeout(() => {
      reactionTimerRef.current = null;
      setReaction('idle');
    }, durationMs);
  }, []);

  useEffect(() => {
    if (!isHero) {
      setReaction('idle');
      return;
    }
    setReaction('greeting');
    scheduleReactionReset(GREETING_DURATION_MS);
    return () => {
      if (reactionTimerRef.current !== null) {
        window.clearTimeout(reactionTimerRef.current);
        reactionTimerRef.current = null;
      }
    };
  }, [isHero, triggerKey, scheduleReactionReset]);

  useEffect(() => {
    const needsLiveStyle = !figure || figure === 'theme-default';
    const needsLiveColor = color === undefined;
    const needsLiveCharacter = character === undefined;
    if (!needsLiveStyle && !needsLiveColor && !needsLiveCharacter) return;
    const handleUpdate = (e: Event) => {
      const detail = (e as CustomEvent<{ customizations?: KiteThemeCustomizations }>).detail;
      if (detail?.customizations) {
        setLiveState(detail.customizations);
      } else {
        setLiveState(readThemeCustomizations());
      }
    };
    window.addEventListener('kite:theme-changed', handleUpdate);
    return () => window.removeEventListener('kite:theme-changed', handleUpdate);
  }, [character, figure, color]);

  const effectivePaletteId = paletteId ?? getActivePaletteForState(liveState);
  const pack = getThemePackById(effectivePaletteId);

  const normalizedExplicit =
    figure && figure !== 'theme-default' ? normalizeHeroFigureId(figure) : null;
  const rawResolved: ConcreteHeroFigureId =
    !normalizedExplicit || normalizedExplicit === 'theme-default'
      ? resolveEffectiveHeroFigure(liveState, pack)
      : normalizedExplicit;

  const normalizedFallback = fallbackFigure
    ? (normalizeHeroFigureId(fallbackFigure, 'argos-presence') as Exclude<
        ConcreteHeroFigureId,
        'none'
      >)
    : undefined;
  const resolvedFigure: ConcreteHeroFigureId =
    rawResolved === 'none' && normalizedFallback ? normalizedFallback : rawResolved;

  if (resolvedFigure === 'none') {
    return null;
  }

  const resolvedCharacter: HeroCharacterId =
    character !== undefined
      ? normalizeHeroCharacterId(character)
      : normalizeHeroCharacterId(liveState.figure.character);
  const characterMeta = getHeroCharacterDescriptor(resolvedCharacter);
  const resolvedColor = color !== undefined ? color : liveState.figure.color;
  const resolvedFamily = getHeroFigureFamily(resolvedFigure);
  const effectiveMood: FigureMood =
    mood === 'idle' && status === 'writing' ? 'curious' : mood;
  const clampedLevel = Math.max(0, Math.min(1, Number.isFinite(voiceLevel) ? voiceLevel : 0));

  const triggerExcited = () => {
    if (!isInteractive) return;
    setBurstCount((c) => c + 1);
    setReaction('excited');
    scheduleReactionReset(EXCITED_DURATION_MS);
  };

  const handleLocalPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isInteractive || !rootRef.current) return;
    applyElementGaze(rootRef.current, e.clientX, e.clientY, 220, 0);
  };

  const rootStyle: React.CSSProperties & Record<string, string> = {
    '--voice-level': clampedLevel.toFixed(3),
  };
  if (resolvedColor) {
    rootStyle['--figure-tone'] = resolvedColor;
  }

  return (
    <div
      ref={rootRef}
      aria-hidden={isInteractive ? undefined : true}
      aria-label={isInteractive ? t('interactWithCharacter', { label: characterMeta.shortLabel }) : undefined}
      className={`theme-hero-figure theme-hero-figure--${variant} theme-hero-figure--${resolvedFigure} theme-hero-figure--char-${resolvedCharacter} theme-hero-figure--family-${resolvedFamily} ${
        isInteractive ? 'theme-hero-figure--interactive' : ''
      } ${className}`.trim()}
      data-burst={burstCount}
      data-figure-character={resolvedCharacter}
      data-figure-color={resolvedColor ?? 'theme'}
      data-figure-family={resolvedFamily}
      data-figure-style={resolvedFigure}
      data-interactive={isInteractive ? 'true' : 'false'}
      data-mood={effectiveMood}
      data-reaction={reaction}
      data-status={status}
      data-testid={`theme-hero-figure-${resolvedFigure}`}
      data-voice-state={voiceState}
      onClick={isInteractive ? triggerExcited : undefined}
      onKeyDown={
        isInteractive
          ? (e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                triggerExcited();
              }
            }
          : undefined
      }
      onPointerMove={isInteractive ? handleLocalPointerMove : undefined}
      role={isInteractive ? 'button' : undefined}
      style={rootStyle}
      tabIndex={isInteractive ? 0 : undefined}
      title={isInteractive ? t('clickToPulseArgos') : undefined}
    >
      <div className="theme-hero-figure__halo" />
      <div
        key={`${resolvedCharacter}-${resolvedFigure}`}
        className="theme-hero-figure__stage"
      >
        <ArgosHeroSvg
          burstCount={burstCount}
          character={resolvedCharacter}
          customColor={resolvedColor}
          live3D={effectiveLive3D}
          livePriority={livePriority}
          mood={effectiveMood}
          reaction={reaction}
          status={status}
          triggerKey={triggerKey}
          uid={uid}
          variant={variant}
          voiceLevel={clampedLevel}
          voiceState={voiceState}
        />
      </div>
    </div>
  );
};
