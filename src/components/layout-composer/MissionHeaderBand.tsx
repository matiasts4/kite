import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Gauge, LayoutGrid, Radar } from 'lucide-react';
import { useModHostSlice } from '../../lib/mods/useModHostSlice';
import { isWindowVisiblyActive, subscribeWindowResume } from '../app/windowVisibility';
import {
  buildLiveAgentCards,
  formatElapsedClock,
  openLayoutsSettings,
  type LayoutBandBaseProps,
} from './layoutComposerTypes';

export const ElapsedClock = React.memo<{ startAnchorMs: number }>(({ startAnchorMs }) => {
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  useEffect(() => {
    const tick = () => {
      if (!isWindowVisiblyActive()) return;
      setNowMs(Date.now());
    };
    const id = window.setInterval(tick, 1000);
    const unsubResume = subscribeWindowResume(tick);
    return () => {
      window.clearInterval(id);
      unsubResume();
    };
  }, []);
  return (
    <span className="lsc-mission-head__clock" data-testid="mission-elapsed-clock">
      T+ {formatElapsedClock(startAnchorMs, nowMs)}
    </span>
  );
});
ElapsedClock.displayName = 'ElapsedClock';

export const MissionHeaderBand: React.FC<LayoutBandBaseProps> = ({
  workspaces,
  threads,
  agents,
  selectedWorkspaceId,
}) => {
  const liveAsks = useModHostSlice('asks');
  const liveAgents = useModHostSlice('agents');
  const liveThreads = useModHostSlice('threads');
  const quotasSlice = useModHostSlice('quotas');
  const sessionSlice = useModHostSlice('session');
  const gitSlice = useModHostSlice('git');

  const mountTsRef = useRef<number>(Date.now());
  const startAnchorMs =
    sessionSlice.startedAtMs > 0 ? sessionSlice.startedAtMs : mountTsRef.current;

  const cards = useMemo(
    () =>
      buildLiveAgentCards({
        workspaces,
        threads,
        agents,
        selectedWorkspaceId,
        liveAsks,
        liveAgents,
        liveThreads,
        gitWorkspaceId: gitSlice.workspaceId,
        gitChangedCount: gitSlice.changedCount,
      }),
    [
      workspaces,
      threads,
      agents,
      selectedWorkspaceId,
      liveAsks,
      liveAgents,
      liveThreads,
      gitSlice.workspaceId,
      gitSlice.changedCount,
    ]
  );

  const counts = useMemo(() => {
    let active = 0;
    let needsYou = 0;
    let complete = 0;
    for (const c of cards) {
      if (c.lane === 'needs-you') needsYou += 1;
      else if (c.lane === 'working') active += 1;
      else if (c.lane === 'done') complete += 1;
    }
    return { active, needsYou, complete };
  }, [cards]);

  const quotaPct = quotasSlice.lowestRemainingPct;

  return (
    <header
      aria-label="Mission Control telemetry"
      className="lsc-mission-head"
      data-testid="layout-band-mission-header"
    >
      <div className="lsc-mission-head__left">
        <Radar size={13} className="lsc-mission-head__icon" aria-hidden="true" />
        <span className="lsc-mission-head__title">Mission Control</span>
        <span className="lsc-mission-head__live">
          <span className="lsc-mission-head__live-dot" aria-hidden="true" />
          <span>Live</span>
        </span>
        <span className="lsc-mission-head__divider" aria-hidden="true" />
        <ElapsedClock startAnchorMs={startAnchorMs} />
      </div>

      <div className="lsc-mission-head__stats">
        {typeof quotaPct === 'number' && (
          <div
            className={`lsc-mission-metric lsc-mission-metric--${quotasSlice.statusTone}`}
            title={quotasSlice.activeLabel}
          >
            <Gauge size={11} aria-hidden="true" />
            <span className="lsc-mission-metric__label">Quota</span>
            <span className="lsc-mission-metric__value">{Math.round(quotaPct)}%</span>
          </div>
        )}
        <div className="lsc-mission-metric lsc-mission-metric--accent">
          <span className="lsc-mission-metric__label">Active</span>
          <span className="lsc-mission-metric__value">{counts.active}</span>
        </div>
        <div
          className={`lsc-mission-metric${counts.needsYou > 0 ? ' lsc-mission-metric--danger' : ''}`}
        >
          <span className="lsc-mission-metric__label">Needs you</span>
          <span className="lsc-mission-metric__value">{counts.needsYou}</span>
        </div>
        <div className="lsc-mission-metric lsc-mission-metric--ok">
          <span className="lsc-mission-metric__label">Done</span>
          <span className="lsc-mission-metric__value">{counts.complete}</span>
        </div>
        <button
          aria-label="Layouts & Mods"
          className="lsc-icon-btn"
          data-testid="layout-open-settings-btn"
          onClick={openLayoutsSettings}
          title="Switch layout or open Layouts & Mods"
          type="button"
        >
          <LayoutGrid size={12} aria-hidden="true" />
        </button>
      </div>
    </header>
  );
};
