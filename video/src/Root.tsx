import React from 'react';
import { Composition } from 'remotion';
import { KiteTrailer } from './KiteTrailer';
import { TOTAL_DURATION_FRAMES, VIDEO_FPS } from './config';
import { DesignSystemPreview } from './scenes/DesignSystemPreview';
import { Scene01ColdOpen } from './scenes/Scene01ColdOpen';
import { Spot03AgenticBrowser } from './scenes/Spot03AgenticBrowser';
import { Spot04Subagents } from './scenes/Spot04Subagents';
import { Spot05SwarmLaManada } from './scenes/Spot05SwarmLaManada';
import { Spot06ArgosVoicePacks } from './scenes/Spot06ArgosVoicePacks';
import { Spot07AgentsCampaigns } from './scenes/Spot07AgentsCampaigns';
import { Spot08KiteMobile } from './scenes/Spot08KiteMobile';
import { Spot09CodeModeDiffs } from './scenes/Spot09CodeModeDiffs';
import { Spot10UnifiedClosing } from './scenes/Spot10UnifiedClosing';
import { KiteTeaser01 } from './teasers/KiteTeaser01';
import {
  TEASER_01_DURATION_FRAMES,
  TEASER_01_FPS,
  TEASER_01_HEIGHT,
  TEASER_01_ID,
  TEASER_01_WIDTH,
} from './teasers/teaserConfig';
import {
  DESIGN_SYSTEM_PREVIEW,
  SPOT_01_COLD_OPEN,
  SPOT_03_AGENTIC_BROWSER,
  SPOT_04_SUBAGENTS,
  SPOT_05_SWARM_LA_MANADA,
  SPOT_06_ARGOS_VOICE_PACKS,
  SPOT_07_AGENTS_CAMPAIGNS,
  SPOT_08_KITE_MOBILE,
  SPOT_09_CODE_MODE_DIFFS,
  SPOT_10_UNIFIED_CLOSING,
} from './spotsConfig';

export const RemotionRoot: React.FC = () => {
  return (
    <>
      <Composition
        id="KiteTrailer"
        component={KiteTrailer}
        durationInFrames={TOTAL_DURATION_FRAMES}
        fps={VIDEO_FPS}
        width={1920}
        height={1080}
        defaultProps={{ bgm: true }}
      />
      <Composition
        id="KiteTrailerVertical"
        component={KiteTrailer}
        durationInFrames={TOTAL_DURATION_FRAMES}
        fps={VIDEO_FPS}
        width={1080}
        height={1920}
        defaultProps={{ bgm: true }}
      />
      <Composition
        id={SPOT_01_COLD_OPEN.id}
        component={Scene01ColdOpen}
        durationInFrames={SPOT_01_COLD_OPEN.durationInFrames}
        fps={SPOT_01_COLD_OPEN.fps}
        width={SPOT_01_COLD_OPEN.width}
        height={SPOT_01_COLD_OPEN.height}
        defaultProps={{ showTagline: true, enableSpotAudio: true }}
      />
      <Composition
        id={SPOT_03_AGENTIC_BROWSER.id}
        component={Spot03AgenticBrowser}
        durationInFrames={SPOT_03_AGENTIC_BROWSER.durationInFrames}
        fps={SPOT_03_AGENTIC_BROWSER.fps}
        width={SPOT_03_AGENTIC_BROWSER.width}
        height={SPOT_03_AGENTIC_BROWSER.height}
      />
      <Composition
        id={SPOT_04_SUBAGENTS.id}
        component={Spot04Subagents}
        durationInFrames={SPOT_04_SUBAGENTS.durationInFrames}
        fps={SPOT_04_SUBAGENTS.fps}
        width={SPOT_04_SUBAGENTS.width}
        height={SPOT_04_SUBAGENTS.height}
      />
      <Composition
        id={SPOT_05_SWARM_LA_MANADA.id}
        component={Spot05SwarmLaManada}
        durationInFrames={SPOT_05_SWARM_LA_MANADA.durationInFrames}
        fps={SPOT_05_SWARM_LA_MANADA.fps}
        width={SPOT_05_SWARM_LA_MANADA.width}
        height={SPOT_05_SWARM_LA_MANADA.height}
      />
      <Composition
        id={SPOT_06_ARGOS_VOICE_PACKS.id}
        component={Spot06ArgosVoicePacks}
        durationInFrames={SPOT_06_ARGOS_VOICE_PACKS.durationInFrames}
        fps={SPOT_06_ARGOS_VOICE_PACKS.fps}
        width={SPOT_06_ARGOS_VOICE_PACKS.width}
        height={SPOT_06_ARGOS_VOICE_PACKS.height}
      />
      <Composition
        id={SPOT_07_AGENTS_CAMPAIGNS.id}
        component={Spot07AgentsCampaigns}
        durationInFrames={SPOT_07_AGENTS_CAMPAIGNS.durationInFrames}
        fps={SPOT_07_AGENTS_CAMPAIGNS.fps}
        width={SPOT_07_AGENTS_CAMPAIGNS.width}
        height={SPOT_07_AGENTS_CAMPAIGNS.height}
      />
      <Composition
        id={SPOT_08_KITE_MOBILE.id}
        component={Spot08KiteMobile}
        durationInFrames={SPOT_08_KITE_MOBILE.durationInFrames}
        fps={SPOT_08_KITE_MOBILE.fps}
        width={SPOT_08_KITE_MOBILE.width}
        height={SPOT_08_KITE_MOBILE.height}
        defaultProps={{ enableSpotAudio: true }}
      />
      <Composition
        id={SPOT_09_CODE_MODE_DIFFS.id}
        component={Spot09CodeModeDiffs}
        durationInFrames={SPOT_09_CODE_MODE_DIFFS.durationInFrames}
        fps={SPOT_09_CODE_MODE_DIFFS.fps}
        width={SPOT_09_CODE_MODE_DIFFS.width}
        height={SPOT_09_CODE_MODE_DIFFS.height}
        defaultProps={{ enableSpotAudio: true }}
      />
      <Composition
        id={SPOT_10_UNIFIED_CLOSING.id}
        component={Spot10UnifiedClosing}
        durationInFrames={SPOT_10_UNIFIED_CLOSING.durationInFrames}
        fps={SPOT_10_UNIFIED_CLOSING.fps}
        width={SPOT_10_UNIFIED_CLOSING.width}
        height={SPOT_10_UNIFIED_CLOSING.height}
        defaultProps={{ enableSpotAudio: true }}
      />
      <Composition
        id={DESIGN_SYSTEM_PREVIEW.id}
        component={DesignSystemPreview}
        durationInFrames={DESIGN_SYSTEM_PREVIEW.durationInFrames}
        fps={DESIGN_SYSTEM_PREVIEW.fps}
        width={DESIGN_SYSTEM_PREVIEW.width}
        height={DESIGN_SYSTEM_PREVIEW.height}
      />
      <Composition
        id={TEASER_01_ID}
        component={KiteTeaser01}
        durationInFrames={TEASER_01_DURATION_FRAMES}
        fps={TEASER_01_FPS}
        width={TEASER_01_WIDTH}
        height={TEASER_01_HEIGHT}
        defaultProps={{ enableAudio: true }}
      />
    </>
  );
};
