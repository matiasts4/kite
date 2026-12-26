import React from 'react';
import {
  AbsoluteFill,
  Sequence,
  interpolate,
  useCurrentFrame,
  useVideoConfig,
} from 'remotion';
import { KITE_MOTION } from '../theme';
import { DesktopSpotFrame, type DesktopSpotFrameProps } from './DesktopSpotFrame';
import { ObsidianCanvas } from './ObsidianCanvas';

export interface BridgeToDesktopSpotProps {
  /** Duration of the editorial bridge intro in frames (default `240` = 4.00s @ 60fps). */
  bridgeFrames?: number;
  /** Cross-dissolve overlap between the bridge intro and desktop bezel (default `30` = 0.50s). */
  overlapFrames?: number;
  /** Editorial bridge hero card (e.g. `<SwarmBridgeHero />` or `<AgentsBridgeHero />`). */
  bridgeNode: React.ReactNode;
  /** Props forwarded to `<DesktopSpotFrame>` after the bridge dissolve. */
  desktopProps: Omit<DesktopSpotFrameProps, 'children'>;
  /** Explicit local sequence duration in frames (overrides `useVideoConfig().durationInFrames` inside `TransitionSeries`). */
  sceneFrames?: number;
  /** Optional audio track or overlay mounted across the full spot timeline. */
  children?: React.ReactNode;
}

const BridgeLayer: React.FC<{
  bridgeFrames: number;
  overlapFrames: number;
  children: React.ReactNode;
}> = ({ bridgeFrames, overlapFrames, children }) => {
  const frame = useCurrentFrame();
  const fadeStart = Math.max(0, bridgeFrames - overlapFrames);
  const exitOpacity =
    overlapFrames > 0
      ? interpolate(frame, [fadeStart, bridgeFrames], [1, 0], {
          easing: KITE_MOTION.easeCinematic,
          extrapolateLeft: 'clamp',
          extrapolateRight: 'clamp',
        })
      : 1;

  return (
    <AbsoluteFill
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        opacity: exitOpacity,
      }}
    >
      {children}
    </AbsoluteFill>
  );
};

/**
 * Shared editorial-bridge-to-desktop transition wrapper.
 *
 * Renders `bridgeNode` on `<ObsidianCanvas mood="neutral">` for `bridgeFrames`, then executes
 * a smooth `overlapFrames` S-curve cross-dissolve (`KITE_MOTION.easeCinematic`) into the
 * uncropped `16:10` `<DesktopSpotFrame>` with zero dark flash and single-decoder safety.
 */
export const BridgeToDesktopSpot: React.FC<BridgeToDesktopSpotProps> = ({
  bridgeFrames = 150,
  overlapFrames = 24,
  bridgeNode,
  desktopProps,
  sceneFrames,
  children,
}) => {
  const { durationInFrames } = useVideoConfig();
  const totalFrames = sceneFrames ?? durationInFrames;
  const safeOverlap = Math.max(0, Math.min(overlapFrames, bridgeFrames));
  const desktopFrom = Math.max(0, bridgeFrames - safeOverlap);
  const desktopDuration = Math.max(1, totalFrames - desktopFrom);

  return (
    <ObsidianCanvas mood="neutral">
      {children}
      <Sequence from={0} durationInFrames={bridgeFrames}>
        <BridgeLayer bridgeFrames={bridgeFrames} overlapFrames={safeOverlap}>
          {bridgeNode}
        </BridgeLayer>
      </Sequence>
      <Sequence from={desktopFrom} durationInFrames={desktopDuration}>
        <DesktopSpotFrame
          {...desktopProps}
          sceneFrames={desktopProps.sceneFrames ?? desktopDuration}
          suppressCanvas
          fadeInFrames={desktopProps.fadeInFrames ?? safeOverlap}
        />
      </Sequence>
    </ObsidianCanvas>
  );
};
