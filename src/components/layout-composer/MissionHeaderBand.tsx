import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Gauge, LayoutGrid, Radar } from 'lucide-react';
import { useModHostSlice } from '../../lib/mods/useModHostSlice';
import {
  buildLiveAgentCards,
  formatElapsedClock,
  openLayoutsSettings,
  type LayoutBandBaseProps,
} from './layoutComposerTypes';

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

  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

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

  const elapsed = formatElapsedClock(startAnchorMs, nowMs);
  const quotaPct = quotasSlice.lowestRemainingPct;

  return (
    <header
      aria-label="Mission Control telemetry"
      className="lsc-mission-head"
      data-testid="layout-band-mission-header"
    >
      <div className="lsc-mission-head__clock-group">
        <span className="lsc-mission-head__eyebrow">MISSION ELAPSED</span>
        <span className="lsc-mission-head__clock" data-testid="mission-elapsed-clock">
          T+ {elapsed}
        </span>
      </div>

      <span className="lsc-mission-head__divider" aria-hidden="true" />

      <div className="lsc-mission-head__brand">
        <div className="lsc-mission-head__title-row">
          <Radar size={14} className="lsc-mission-head__icon" aria-hidden="true" />
          <span className="lsc-mission-head__title">MISSION CONTROL</span>
          <span className="lsc-mission-head__live-badge">
            <span className="lsc-mission-head__live-dot" aria-hidden="true" />
            LIVE
          </span>
        </div>
        <span className="lsc-mission-head__sub">
          AUTONOMOUS OPERATIONS · {workspaces.length} WORKSPACE
          {workspaces.length === 1 ? '' : 'S'}
        </span>
      </div>

      <div className="lsc-mission-head__stats">
        {typeof quotaPct === 'number' && (
          <div
            className={`lsc-mission-stat lsc-mission-stat--quota lsc-mission-stat--${quotasSlice.statusTone}`}
            title={quotasSlice.activeLabel}
          >
            <span className="lsc-mission-stat__label">
              <Gauge size={10} aria-hidden="true" /> QUOTA
            </span>
            <span className="lsc-mission-stat__value">{Math.round(quotaPct)}%</span>
          </div>
        )}
        <div className="lsc-mission-stat lsc-mission-stat--accent">
          <span className="lsc-mission-stat__label">ACTIVE</span>
          <span className="lsc-mission-stat__value">{counts.active}</span>
        </div>
        <div
          className={`lsc-mission-stat${counts.needsYou > 0 ? ' lsc-mission-stat--danger' : ''}`}
        >
          <span className="lsc-mission-stat__label">NEEDS YOU</span>
          <span className="lsc-mission-stat__value">{counts.needsYou}</span>
        </div>
        <div className="lsc-mission-stat lsc-mission-stat--ok">
          <span className="lsc-mission-stat__label">COMPLETE</span>
          <span className="lsc-mission-stat__value">{counts.complete}</span>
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
