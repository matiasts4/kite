import React from 'react';
import { KiteMobileStage } from '../components/KiteMobileStage';
import { ObsidianCanvas } from '../components/ObsidianCanvas';
import { Spot08AudioTrack } from '../spotAudio';
import { SPOT_08_KITE_MOBILE } from '../spotsConfig';

export interface Spot08KiteMobileProps {
  enableSpotAudio?: boolean;
  sceneFrames?: number;
}

/**
 * Spot 08 — Kite Mobile (`600f` / `10.00s` @ 60fps)
 *
 * Showcases Kite Mobile v0.6.9 streaming live agent threads, reviewing diffs,
 * and approving work from the phone with real-time Desktop & Ubuntu VPS sync
 * and a living PixelFX Argos Companion medallion.
 */
export const Spot08KiteMobile: React.FC<Spot08KiteMobileProps> = ({
  enableSpotAudio = true,
  sceneFrames = SPOT_08_KITE_MOBILE.durationInFrames,
}) => {
  return (
    <ObsidianCanvas mood="neutral">
      {enableSpotAudio ? <Spot08AudioTrack /> : null}
      <KiteMobileStage sceneFrames={sceneFrames} />
    </ObsidianCanvas>
  );
};
