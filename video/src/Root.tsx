import React from 'react';
import { Composition } from 'remotion';
import { KiteTrailer } from './KiteTrailer';
import { TOTAL_DURATION_FRAMES, VIDEO_FPS } from './config';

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
      />
      <Composition
        id="KiteTrailerVertical"
        component={KiteTrailer}
        durationInFrames={TOTAL_DURATION_FRAMES}
        fps={VIDEO_FPS}
        width={1080}
        height={1920}
      />
    </>
  );
};
