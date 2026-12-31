import { memo, useEffect, useMemo, useState } from 'react';
import { useMessages } from '../../../lib/i18n/react';
import { chatComposerToolsMessages } from '../../../lib/i18n/messages/chatComposerTools';
import {
  approvalWaitLabel,
  formatDurationLabel,
  interruptedTurnLine,
  liveStageLabel,
  turnStartUnixMs,
  workingLine,
  type ActivityItem,
} from './activityPresentation';

export interface TurnApproval {
  title?: string | null;
  toolName?: string | null;
}

export function WorkingStatus({ line, stage = null }: { line: string; stage?: string | null }) {
  const { t } = useMessages(chatComposerToolsMessages);
  const splitAt = line.indexOf(' · ');
  const rawWord = splitAt === -1 ? line : line.slice(0, splitAt);
  const word =
    rawWord === 'Working…'
      ? t('workingEllipsis')
      : rawWord === 'Working'
        ? t('working')
        : rawWord;
  const clock = splitAt === -1 ? null : line.slice(splitAt + 3);
  const localizedStage = stage
    ? stage.startsWith('Subagent: ')
      ? t('stageSubagentPrefix', { role: stage.slice('Subagent: '.length) })
      : (() => {
          const swarmMatch = stage.match(/^Swarm: (\d+) working$/);
          return swarmMatch
            ? t('stageSwarmWorking', { count: Number(swarmMatch[1]) })
            : stage;
        })()
    : null;
  return (
    <span className="chat-working-caption">
      <span className="chat-working-live chat-working-shimmer">
        {word}
        <span className="chat-working-shimmer__window" aria-hidden="true">
          <span className="chat-working-shimmer__glint" data-text={word} />
        </span>
      </span>
      {clock ? <span className="chat-working-caption__clock"> · {clock}</span> : null}
      {localizedStage ? (
        <span key={localizedStage} className="chat-working-caption__stage" title={localizedStage}>
          {localizedStage}
        </span>
      ) : null}
    </span>
  );
}

export const TURN_ACTIVITY_CLOCK_INTERVAL_MS = 1000;

const sharedTickerSubscribers = new Set<(nowMs: number) => void>();
let sharedTickerTimer: number | null = null;
let sharedVisibilityAttached = false;

function stopSharedTicker(): void {
  if (sharedTickerTimer !== null && typeof window !== 'undefined') {
    window.clearInterval(sharedTickerTimer);
    sharedTickerTimer = null;
  }
}

function startSharedTicker(): void {
  if (
    sharedTickerTimer !== null ||
    sharedTickerSubscribers.size === 0 ||
    typeof window === 'undefined' ||
    (typeof document !== 'undefined' && document.hidden)
  ) {
    return;
  }
  sharedTickerTimer = window.setInterval(() => {
    if (typeof document !== 'undefined' && document.hidden) return;
    const nowMs = Date.now();
    for (const cb of sharedTickerSubscribers) {
      cb(nowMs);
    }
  }, TURN_ACTIVITY_CLOCK_INTERVAL_MS);
}

function handleTickerVisibilityChange(): void {
  if (typeof document === 'undefined') return;
  if (document.hidden) {
    stopSharedTicker();
  } else {
    const nowMs = Date.now();
    for (const cb of sharedTickerSubscribers) {
      cb(nowMs);
    }
    startSharedTicker();
  }
}

function subscribeTurnActivityClock(listener: (nowMs: number) => void): () => void {
  sharedTickerSubscribers.add(listener);
  if (!sharedVisibilityAttached && typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', handleTickerVisibilityChange);
    sharedVisibilityAttached = true;
  }
  startSharedTicker();
  return () => {
    sharedTickerSubscribers.delete(listener);
    if (sharedTickerSubscribers.size === 0) {
      stopSharedTicker();
      if (sharedVisibilityAttached && typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleTickerVisibilityChange);
        sharedVisibilityAttached = false;
      }
    }
  };
}

export const TurnActivityStatus = memo(function TurnActivityStatus({
  running,
  pendingApproval,
  items,
  fallbackStartUnixMs = null,
  swarmState = null,
  interrupted = false,
  durationSeconds = null,
}: {
  running: boolean;
  pendingApproval?: TurnApproval | null;
  items: ActivityItem[];
  fallbackStartUnixMs?: number | null;
  swarmState?: import('./activityPresentation').ActivitySwarmSummary | null;
  interrupted?: boolean;
  durationSeconds?: number | null;
}) {
  const { t } = useMessages(chatComposerToolsMessages);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running || pendingApproval) return;
    setNow(Date.now());
    return subscribeTurnActivityClock(setNow);
  }, [running, pendingApproval]);

  const startUnixMs = useMemo(
    () =>
      turnStartUnixMs(items) ??
      (typeof fallbackStartUnixMs === 'number' && fallbackStartUnixMs > 0
        ? fallbackStartUnixMs
        : null),
    [items, fallbackStartUnixMs]
  );
  const stage = useMemo(() => liveStageLabel(items, swarmState), [items, swarmState]);

  if (pendingApproval) {
    const rawApprovalText = approvalWaitLabel(pendingApproval.title, pendingApproval.toolName);
    const approvalName = (pendingApproval.title || pendingApproval.toolName || '').trim();
    const localizedApprovalText = approvalName
      ? t('waitingForApprovalNamed', { name: approvalName })
      : rawApprovalText === 'Waiting for approval'
        ? t('waitingForApproval')
        : rawApprovalText;
    return (
      <div className="chat-working-row chat-working-row--waiting" role="status">
        <span className="chat-working-row__stage">
          {localizedApprovalText}
        </span>
      </div>
    );
  }

  if (interrupted && !running) {
    const rawInterrupted = interruptedTurnLine(durationSeconds);
    const localizedInterrupted =
      typeof durationSeconds === 'number' && Number.isFinite(durationSeconds) && durationSeconds > 0
        ? t('youStoppedAfter', { duration: formatDurationLabel(durationSeconds) })
        : rawInterrupted === 'You stopped this response'
          ? t('youStoppedResponse')
          : rawInterrupted;
    return (
      <div className="chat-working-row" role="status">
        <span className="chat-working-row__stage">{localizedInterrupted}</span>
      </div>
    );
  }

  if (!running) return null;

  return (
    <div className="chat-turn-activity" role="status">
      <p className="chat-turn-activity__working">
        <WorkingStatus
          line={workingLine(startUnixMs, now)}
          stage={stage}
        />
      </p>
    </div>
  );
});
