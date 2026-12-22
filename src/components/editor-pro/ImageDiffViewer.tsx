import React, { useState } from 'react';
import { Columns2, Layers, SlidersHorizontal, type LucideIcon } from 'lucide-react';
import './pro-editor.css';

export type ImageDiffMode = 'side-by-side' | 'swipe' | 'onion-skin';

export interface ImageDiffViewerProps {
  beforeSrc?: string | null;
  afterSrc?: string | null;
  beforeLabel?: string;
  afterLabel?: string;
  alt?: string;
  mode?: ImageDiffMode;
  defaultMode?: ImageDiffMode;
  onModeChange?: (mode: ImageDiffMode) => void;
  defaultSwipePercent?: number;
  defaultOnionOpacity?: number;
  className?: string;
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 50;
  return Math.max(0, Math.min(100, Math.round(value)));
}

export const ImageDiffViewer = React.forwardRef<HTMLDivElement, ImageDiffViewerProps>(
  (
    {
      beforeSrc,
      afterSrc,
      beforeLabel = 'Before',
      afterLabel = 'After',
      alt = 'Image diff',
      mode,
      defaultMode = 'side-by-side',
      onModeChange,
      defaultSwipePercent = 50,
      defaultOnionOpacity = 50,
      className,
    },
    ref
  ) => {
    const [internalMode, setInternalMode] = useState<ImageDiffMode>(defaultMode);
    const [swipePercent, setSwipePercent] = useState(() => clampPercent(defaultSwipePercent));
    const [onionOpacity, setOnionOpacity] = useState(() => clampPercent(defaultOnionOpacity));

    const activeMode = mode !== undefined ? mode : internalMode;
    const setMode = (next: ImageDiffMode) => {
      if (mode === undefined) {
        setInternalMode(next);
      }
      onModeChange?.(next);
    };

    const hasBefore = Boolean(beforeSrc && beforeSrc.trim().length > 0);
    const hasAfter = Boolean(afterSrc && afterSrc.trim().length > 0);

    const modes: Array<{ id: ImageDiffMode; label: string; Icon: LucideIcon }> = [
      { id: 'side-by-side', label: 'Side-by-side', Icon: Columns2 },
      { id: 'swipe', label: 'Swipe', Icon: SlidersHorizontal },
      { id: 'onion-skin', label: 'Onion skin', Icon: Layers },
    ];

    return (
      <div
        ref={ref}
        className={`pro-img-diff${className ? ` ${className}` : ''}`}
        data-mode={activeMode}
      >
        <div className="pro-img-diff__toolbar">
          <div className="pro-editor-segmented" role="group" aria-label="Image diff mode">
            {modes.map(({ id, label, Icon }) => {
              const active = activeMode === id;
              return (
                <button
                  key={id}
                  type="button"
                  className={`pro-editor-segmented__btn${active ? ' is-active' : ''}`}
                  aria-pressed={active}
                  onClick={() => setMode(id)}
                >
                  <Icon size={13} aria-hidden="true" />
                  <span>{label}</span>
                </button>
              );
            })}
          </div>

          {activeMode === 'swipe' && (
            <label className="pro-img-diff__control">
              <span>Split {swipePercent}%</span>
              <input
                type="range"
                min={0}
                max={100}
                value={swipePercent}
                aria-label="Swipe comparison position"
                onChange={(e) => setSwipePercent(clampPercent(Number(e.target.value)))}
              />
            </label>
          )}

          {activeMode === 'onion-skin' && (
            <label className="pro-img-diff__control">
              <span>Opacity {onionOpacity}%</span>
              <input
                type="range"
                min={0}
                max={100}
                value={onionOpacity}
                aria-label="Onion skin opacity"
                onChange={(e) => setOnionOpacity(clampPercent(Number(e.target.value)))}
              />
            </label>
          )}
        </div>

        {activeMode === 'side-by-side' && (
          <div className="pro-img-diff__split">
            <figure className="pro-img-diff__pane" data-side="before">
              <figcaption className="pro-img-diff__caption">{beforeLabel}</figcaption>
              <div className="pro-img-diff__frame">
                {hasBefore ? (
                  <img src={beforeSrc!} alt={`${alt} (${beforeLabel})`} className="pro-img-diff__img" />
                ) : (
                  <span className="pro-img-diff__missing">No previous image</span>
                )}
              </div>
            </figure>

            <figure className="pro-img-diff__pane" data-side="after">
              <figcaption className="pro-img-diff__caption">{afterLabel}</figcaption>
              <div className="pro-img-diff__frame">
                {hasAfter ? (
                  <img src={afterSrc!} alt={`${alt} (${afterLabel})`} className="pro-img-diff__img" />
                ) : (
                  <span className="pro-img-diff__missing">Image deleted</span>
                )}
              </div>
            </figure>
          </div>
        )}

        {activeMode === 'swipe' && (
          <div className="pro-img-diff__stage" data-testid="pro-img-diff-swipe">
            {hasBefore ? (
              <img src={beforeSrc!} alt={`${alt} (${beforeLabel})`} className="pro-img-diff__layer" />
            ) : (
              <span className="pro-img-diff__missing">No previous image</span>
            )}
            {hasAfter && (
              <div
                className="pro-img-diff__clip"
                data-testid="pro-img-diff-swipe-clip"
                style={{ clipPath: `inset(0 ${100 - swipePercent}% 0 0)` }}
              >
                <img src={afterSrc!} alt={`${alt} (${afterLabel})`} className="pro-img-diff__layer" />
              </div>
            )}
            <div
              className="pro-img-diff__divider"
              aria-hidden="true"
              style={{ left: `${swipePercent}%` }}
            />
          </div>
        )}

        {activeMode === 'onion-skin' && (
          <div className="pro-img-diff__stage" data-testid="pro-img-diff-onion">
            {hasBefore ? (
              <img src={beforeSrc!} alt={`${alt} (${beforeLabel})`} className="pro-img-diff__layer" />
            ) : (
              <span className="pro-img-diff__missing">No previous image</span>
            )}
            {hasAfter && (
              <img
                src={afterSrc!}
                alt={`${alt} (${afterLabel})`}
                className="pro-img-diff__layer pro-img-diff__layer--overlay"
                data-testid="pro-img-diff-onion-overlay"
                style={{ opacity: onionOpacity / 100 }}
              />
            )}
          </div>
        )}
      </div>
    );
  }
);

ImageDiffViewer.displayName = 'ImageDiffViewer';
