import React, { useSyncExternalStore } from 'react';
import { X } from 'lucide-react';
import {
  STUDIO3D_QUALITY_MODES,
  getStudio3DQualityProfile,
  setStudio3DPerfHudVisible,
  setStudio3DQualityMode,
  useStudio3DPrefs,
  type Studio3DQualityMode,
} from './studio3dPrefs';
import { getStudio3DMetrics, subscribeStudio3DMetrics } from './studio3dTelemetry';
import './studio3d-perf-hud.css';

const QUALITY_SHORT_LABELS: Readonly<Record<Studio3DQualityMode, string>> = {
  off: '2D',
  auto: '60fps',
  balanced: '45fps',
  eco: 'Eco',
};

const Studio3DPerfHudInner: React.FC<{ qualityMode: Studio3DQualityMode }> = ({
  qualityMode,
}) => {
  const metrics = useSyncExternalStore(subscribeStudio3DMetrics, getStudio3DMetrics);
  const profile = getStudio3DQualityProfile(qualityMode);
  const cacheKb = Math.round(metrics.cachedSnapshotBytes / 1024);
  const fpsDisplay = metrics.liveCanvases > 0 ? metrics.avgFps || profile.targetFps : 0;
  const dotClass =
    metrics.liveCanvases === 0 || metrics.isPaused
      ? 'studio3d-perf-hud__dot studio3d-perf-hud__dot--paused'
      : fpsDisplay < Math.min(35, profile.targetFps - 10)
        ? 'studio3d-perf-hud__dot studio3d-perf-hud__dot--warn'
        : 'studio3d-perf-hud__dot';

  const cycleQuality = () => {
    const idx = STUDIO3D_QUALITY_MODES.indexOf(qualityMode);
    const next = STUDIO3D_QUALITY_MODES[(idx + 1) % STUDIO3D_QUALITY_MODES.length];
    setStudio3DQualityMode(next);
  };

  return (
    <aside
      className="studio3d-perf-hud"
      data-testid="studio3d-perf-hud"
      aria-label="3D Engine Performance Monitor"
      role="status"
    >
      <span className="studio3d-perf-hud__status">
        <span className={dotClass} aria-hidden="true" />
        <span>3D</span>
      </span>

      <span className="studio3d-perf-hud__metric" data-testid="studio3d-perf-hud-fps">
        <strong>{metrics.liveCanvases > 0 ? `${fpsDisplay} fps` : 'idle'}</strong>
        {metrics.lastFrameMs > 0 ? ` (${metrics.lastFrameMs.toFixed(1)}ms)` : ''}
      </span>

      <span className="studio3d-perf-hud__sep" aria-hidden="true">·</span>

      <span className="studio3d-perf-hud__metric" data-testid="studio3d-perf-hud-webgl">
        WebGL <strong>{metrics.activeWebGLContexts}</strong>/{metrics.peakWebGLContexts}
        {metrics.preemptedCanvases > 0 ? ` (${metrics.preemptedCanvases} parked)` : ''}
      </span>

      {metrics.drawCalls > 0 && (
        <>
          <span className="studio3d-perf-hud__sep" aria-hidden="true">·</span>
          <span className="studio3d-perf-hud__metric">
            <strong>{metrics.drawCalls}</strong>dc /{' '}
            <strong>{(metrics.triangles / 1000).toFixed(1)}k</strong>△
          </span>
        </>
      )}

      <span className="studio3d-perf-hud__sep" aria-hidden="true">·</span>

      <span className="studio3d-perf-hud__metric">
        Cache <strong>{metrics.cachedSnapshots}</strong> ({cacheKb}KB)
      </span>

      {metrics.jsHeapMb !== null && (
        <>
          <span className="studio3d-perf-hud__sep" aria-hidden="true">·</span>
          <span className="studio3d-perf-hud__metric">
            RAM <strong>{metrics.jsHeapMb}MB</strong>
          </span>
        </>
      )}

      <button
        type="button"
        className="studio3d-perf-hud__btn"
        data-testid="studio3d-perf-hud-quality"
        title="Cycle 3D performance preset"
        onClick={cycleQuality}
      >
        {QUALITY_SHORT_LABELS[qualityMode]}
      </button>

      <button
        type="button"
        className="studio3d-perf-hud__btn"
        data-testid="studio3d-perf-hud-close"
        aria-label="Hide 3D performance monitor"
        onClick={() => setStudio3DPerfHudVisible(false)}
      >
        <X size={11} aria-hidden="true" />
      </button>
    </aside>
  );
};

/**
 * Global toggleable 3D performance HUD. Renders null with zero telemetry subscriptions when disabled.
 */
export const Studio3DPerfHud: React.FC = () => {
  const prefs = useStudio3DPrefs();
  if (!prefs.perfHudVisible) return null;
  return <Studio3DPerfHudInner qualityMode={prefs.qualityMode} />;
};
