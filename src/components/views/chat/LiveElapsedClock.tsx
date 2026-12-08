import React, { useEffect, useRef } from 'react';
import { formatDurationLabel, formatWorkingClock } from './activityPresentation';
import { getAppLocale, translate, useLocale, type AppLocale } from '../../../lib/i18n';
import { chatViewCoreMessages } from '../../../lib/i18n/messages/chatViewCore';

export interface LiveElapsedClockProps {
  running?: boolean;
  startedAtUnixMs?: number | null;
  completedAtUnixMs?: number | null;
  durationSeconds?: number | null;
  format?: 'clock' | 'duration';
  prefix?: string;
  idleLabel?: string;
  className?: string;
}

export function formatLiveElapsedText({
  running = false,
  startedAtUnixMs = null,
  completedAtUnixMs = null,
  durationSeconds = null,
  format = 'clock',
  prefix = '',
  idleLabel,
  nowMs = Date.now(),
  locale = getAppLocale(),
}: LiveElapsedClockProps & { nowMs?: number; locale?: AppLocale }): string {
  const resolvedIdleLabel =
    idleLabel ?? translate(chatViewCoreMessages, 'live', undefined, locale);
  const start = typeof startedAtUnixMs === 'number' && startedAtUnixMs > 0 ? startedAtUnixMs : 0;
  if (!running) {
    let settledSec = 0;
    if (typeof durationSeconds === 'number' && durationSeconds > 0) {
      settledSec = durationSeconds;
    } else if (
      typeof completedAtUnixMs === 'number' &&
      start > 0 &&
      completedAtUnixMs >= start
    ) {
      settledSec = Math.max(0, (completedAtUnixMs - start) / 1000);
    }
    if (settledSec > 0) {
      return `${prefix}${formatDurationLabel(settledSec)}`;
    }
    return resolvedIdleLabel;
  }

  if (start <= 0) {
    return resolvedIdleLabel;
  }

  const elapsedSec = Math.max(0, (nowMs - start) / 1000);
  const formatted =
    format === 'duration' ? formatDurationLabel(elapsedSec) : formatWorkingClock(elapsedSec);
  return `${prefix}${formatted}`;
}

const sharedClockSubscribers = new Set<() => void>();
let sharedClockTimer: number | null = null;

function subscribeSharedClock(listener: () => void): () => void {
  sharedClockSubscribers.add(listener);
  if (sharedClockTimer === null && typeof window !== 'undefined') {
    sharedClockTimer = window.setInterval(() => {
      for (const cb of sharedClockSubscribers) {
        cb();
      }
    }, 1000);
  }
  return () => {
    sharedClockSubscribers.delete(listener);
    if (sharedClockSubscribers.size === 0 && sharedClockTimer !== null && typeof window !== 'undefined') {
      window.clearInterval(sharedClockTimer);
      sharedClockTimer = null;
    }
  };
}

const LiveElapsedClockInner: React.FC<LiveElapsedClockProps> = ({
  running = false,
  startedAtUnixMs = null,
  completedAtUnixMs = null,
  durationSeconds = null,
  format = 'clock',
  prefix = '',
  idleLabel,
  className,
}) => {
  const [locale] = useLocale();
  const spanRef = useRef<HTMLSpanElement | null>(null);
  const initialText = formatLiveElapsedText({
    running,
    startedAtUnixMs,
    completedAtUnixMs,
    durationSeconds,
    format,
    prefix,
    idleLabel,
    locale,
  });

  useEffect(() => {
    const start = typeof startedAtUnixMs === 'number' && startedAtUnixMs > 0 ? startedAtUnixMs : 0;
    const syncText = () => {
      if (!spanRef.current) return;
      spanRef.current.textContent = formatLiveElapsedText({
        running,
        startedAtUnixMs,
        completedAtUnixMs,
        durationSeconds,
        format,
        prefix,
        idleLabel,
        locale,
      });
    };
    syncText();
    if (!running || start <= 0) return;
    return subscribeSharedClock(syncText);
  }, [running, startedAtUnixMs, completedAtUnixMs, durationSeconds, format, prefix, idleLabel, locale]);

  return (
    <span ref={spanRef} className={className} style={{ fontVariantNumeric: 'tabular-nums' }}>
      {initialText}
    </span>
  );
};

export const LiveElapsedClock = React.memo(LiveElapsedClockInner);
