import React from 'react';

export interface BrowserFreezeUnderlayProps {
  visible: boolean;
  src: string | null;
  occluded: boolean;
  showDevicePreview: boolean;
  localFittedBounds: { x: number; y: number; width: number; height: number } | null;
  freezeFrame: { width?: number | null; height?: number | null } | null;
}

export const BrowserFreezeUnderlay: React.FC<BrowserFreezeUnderlayProps> = ({
  visible,
  src,
  occluded,
  showDevicePreview,
  localFittedBounds,
  freezeFrame,
}) => {
  if (!visible || !src) return null;
  const sized = Boolean(freezeFrame?.width && freezeFrame?.height && !showDevicePreview);
  return (
    <div
      className={`browser-freeze-backdrop${occluded ? ' browser-freeze-backdrop--occluded' : ''}`}
      data-testid={occluded ? 'browser-freeze-backdrop' : 'browser-freeze-underlay'}
      aria-hidden="true"
      style={
        showDevicePreview && localFittedBounds
          ? {
              left: localFittedBounds.x,
              top: localFittedBounds.y,
              width: localFittedBounds.width,
              height: localFittedBounds.height,
              right: 'auto',
              bottom: 'auto',
            }
          : undefined
      }
    >
      <img
        src={src}
        alt=""
        decoding="sync"
        className={`browser-freeze-backdrop__img${sized ? ' browser-freeze-backdrop__img--sized' : ''}`}
        style={
          sized && freezeFrame?.width && freezeFrame?.height
            ? { width: freezeFrame.width, height: freezeFrame.height }
            : undefined
        }
      />
    </div>
  );
};
