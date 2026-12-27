import React from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Download,
  EyeOff,
  Hexagon,
  Network,
  Pause,
  Play,
  Radio,
  SkipBack,
  Users,
} from 'lucide-react';
import { SelectMenu, type SelectMenuRow } from '../../ui/SelectMenu';
import { useMessages } from '../../../lib/i18n';
import { subagentsCampaignsMessages } from '../../../lib/i18n/messages/subagentsCampaigns';
import './swarm-members-graph-raw.css';
import './swarm-constellation.css';

export interface ReplayHudFrame {
  seq: number;
  author: string;
  summary: string;
  createdAtUnixMs: number;
}

const SPEED_OPTIONS: SelectMenuRow[] = [
  { id: '0.5', title: '0.5x' },
  { id: '1', title: '1x' },
  { id: '2', title: '2x' },
  { id: '4', title: '4x' },
];

export interface SwarmGraphTopStripProps {
  totalPosts: number;
  durationLabel: string;
  activeGraphView: 'territory' | 'mentions';
  onChangeView: (view: 'territory' | 'mentions') => void;
  isLive: boolean;
  activeFrame: ReplayHudFrame | null;
}

export const SwarmGraphTopStrip: React.FC<SwarmGraphTopStripProps> = ({
  totalPosts,
  durationLabel,
  activeGraphView,
  onChangeView,
  isLive,
  activeFrame,
}) => {
  const { t } = useMessages(subagentsCampaignsMessages);
  return (
    <div className="swarm-graph__top-strip" data-testid="swarm-graph-top-strip">
      <div className="swarm-graph__top-meta">
        <span className="swarm-graph__summary" data-testid="swarm-graph-summary">
          {t('graphSummaryPosts', {
            count: totalPosts,
            unit: totalPosts === 1 ? t('postSingular') : t('postPlural'),
            duration: durationLabel,
          })}
        </span>
        {!isLive && activeFrame && (
          <span className="swarm-graph__top-caption" data-testid="swarm-graph-replay-caption" title={`#${activeFrame.seq} @${activeFrame.author}: ${activeFrame.summary}`}>
            #{activeFrame.seq} @{activeFrame.author}: {activeFrame.summary}
          </span>
        )}
      </div>
      <div className="swarm-graph__view-switch" role="group" aria-label={t('graphViewModeAria')}>
        <button
          type="button"
          data-testid="swarm-graph-view-territory"
          aria-pressed={activeGraphView === 'territory'}
          className={`swarm-graph__seg-btn${activeGraphView === 'territory' ? ' swarm-graph__seg-btn--active' : ''}`}
          onClick={() => onChangeView('territory')}
        >
          <Hexagon size={11} strokeWidth={1.8} aria-hidden="true" />
          <span>{t('graphViewPack')}</span>
        </button>
        <button
          type="button"
          data-testid="swarm-graph-view-mentions"
          aria-pressed={activeGraphView === 'mentions'}
          className={`swarm-graph__seg-btn${activeGraphView === 'mentions' ? ' swarm-graph__seg-btn--active' : ''}`}
          onClick={() => onChangeView('mentions')}
        >
          <Network size={11} strokeWidth={1.8} aria-hidden="true" />
          <span>{t('graphViewMentions')}</span>
        </button>
      </div>
    </div>
  );
};

export interface SwarmReplayHudProps {
  activeGraphView: 'territory' | 'mentions';
  frameCount: number;
  effectiveIndex: number;
  lastFrameIdx: number;
  isLive: boolean;
  isPlaying: boolean;
  pacing: 'even' | 'realtime';
  speed: string;
  hideInactive: boolean;
  expandAll: boolean;
  exportingGif: boolean;
  activeFrame?: ReplayHudFrame | null;
  onJumpStart: () => void;
  onStepBack: () => void;
  onTogglePlay: () => void;
  onStepForward: () => void;
  onScrub: (index: number) => void;
  onJumpLive: () => void;
  onTogglePacing: () => void;
  onSelectSpeed: (speed: string) => void;
  onToggleHideInactive: () => void;
  onToggleExpandAll: () => void;
  onExportGif: () => void;
}

export const SwarmReplayHud: React.FC<SwarmReplayHudProps> = ({
  activeGraphView,
  frameCount,
  effectiveIndex,
  lastFrameIdx,
  isLive,
  isPlaying,
  pacing,
  speed,
  hideInactive,
  expandAll,
  exportingGif,
  onJumpStart,
  onStepBack,
  onTogglePlay,
  onStepForward,
  onScrub,
  onJumpLive,
  onTogglePacing,
  onSelectSpeed,
  onToggleHideInactive,
  onToggleExpandAll,
  onExportGif,
}) => {
  const { t } = useMessages(subagentsCampaignsMessages);

  return (
  <div className="swarm-graph__hud" data-testid="swarm-graph-controls">
    <div className="swarm-graph__hud-row">
      <div className="swarm-graph__transport">
        <button
          type="button"
          className="swarm-graph__icon-btn"
          data-testid="swarm-graph-jump-start"
          aria-label={t('replayJumpStartAria')}
          disabled={frameCount === 0 || (!isLive && effectiveIndex <= 0)}
          onClick={onJumpStart}
        >
          <SkipBack size={11} strokeWidth={1.8} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="swarm-graph__icon-btn"
          data-testid="swarm-graph-step-back"
          aria-label={t('replayStepBackAria')}
          disabled={frameCount === 0 || effectiveIndex <= 0}
          onClick={onStepBack}
        >
          <ChevronLeft size={12} strokeWidth={1.9} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="swarm-graph__icon-btn"
          data-testid="swarm-graph-play-pause"
          aria-label={isPlaying ? t('replayPauseAria') : t('replayPlayAria')}
          disabled={frameCount <= 1}
          onClick={onTogglePlay}
        >
          {isPlaying ? <Pause size={11} strokeWidth={1.8} aria-hidden="true" /> : <Play size={11} strokeWidth={1.8} aria-hidden="true" />}
        </button>
        <button
          type="button"
          className="swarm-graph__icon-btn"
          data-testid="swarm-graph-step-forward"
          aria-label={t('replayStepForwardAria')}
          disabled={frameCount === 0 || isLive}
          onClick={onStepForward}
        >
          <ChevronRight size={12} strokeWidth={1.9} aria-hidden="true" />
        </button>
      </div>

      <input
        type="range"
        className="swarm-graph__scrubber"
        data-testid="swarm-graph-scrubber"
        aria-label={t('replayScrubberAria')}
        min={0}
        max={lastFrameIdx}
        value={effectiveIndex}
        disabled={frameCount <= 1}
        onChange={(e) => onScrub(Number(e.target.value))}
      />

      <span className="swarm-graph__step-label" data-testid="swarm-graph-step-label">
        {frameCount > 0 ? `${effectiveIndex + 1}/${frameCount}` : '0/0'}
      </span>

      <button
        type="button"
        data-testid="swarm-graph-live-pill"
        aria-pressed={isLive}
        className={`swarm-graph__live-pill${isLive ? ' swarm-graph__live-pill--active' : ''}`}
        onClick={onJumpLive}
      >
        <Radio size={10} strokeWidth={2} aria-hidden="true" />
        <span>{t('liveLabel')}</span>
      </button>
    </div>

    <div className="swarm-graph__hud-actions">
      <button
        type="button"
        data-testid="swarm-graph-pacing-toggle"
        className={`swarm-graph__ctrl-btn${pacing === 'realtime' ? ' swarm-graph__ctrl-btn--active' : ''}`}
        onClick={onTogglePacing}
        title={t('replayPacingTitle')}
      >
        <span>{pacing === 'even' ? t('replayPacingEven') : t('replayPacingReal')}</span>
      </button>

      <SelectMenu
        label={t('replaySpeedLabel')}
        variant="field"
        className="swarm-graph__speed-select"
        value={speed}
        triggerLabel={`${speed}x`}
        rows={SPEED_OPTIONS}
        onSelect={onSelectSpeed}
      />

      <button
        type="button"
        data-testid="swarm-graph-hide-inactive"
        aria-pressed={hideInactive}
        className={`swarm-graph__ctrl-btn${hideInactive ? ' swarm-graph__ctrl-btn--active' : ''}`}
        onClick={onToggleHideInactive}
      >
        <EyeOff size={11} strokeWidth={1.75} aria-hidden="true" />
        <span>{t('hideInactiveBtn')}</span>
      </button>

      {activeGraphView === 'mentions' && (
        <>
          <button
            type="button"
            data-testid="swarm-graph-expand-all"
            aria-pressed={expandAll}
            className={`swarm-graph__ctrl-btn${expandAll ? ' swarm-graph__ctrl-btn--active' : ''}`}
            onClick={onToggleExpandAll}
          >
            <Users size={11} strokeWidth={1.75} aria-hidden="true" />
            <span>{t('expandAllBtn')}</span>
          </button>
          <button
            type="button"
            data-testid="swarm-graph-export-gif"
            className="swarm-graph__ctrl-btn"
            disabled={frameCount === 0 || exportingGif}
            title={t('exportGifTitle')}
            onClick={onExportGif}
          >
            <Download size={11} strokeWidth={1.75} aria-hidden="true" />
            <span>{exportingGif ? t('exportingGifLabel') : t('gifLabel')}</span>
          </button>
        </>
      )}
    </div>
  </div>
  );
};
