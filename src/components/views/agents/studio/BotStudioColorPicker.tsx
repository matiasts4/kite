import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useMessages } from '../../../../lib/i18n';
import { agentBotStudioMessages } from '../../../../lib/i18n/messages/agentBotStudio';
import {
  hexToHsv,
  hsvToHex,
  normalizeHexColor as normalizePickerHex,
  type HsvColor,
} from '../../../ui/ColorPickerPopover';
import {
  STUDIO3D_SWATCHES,
  isValidHexColor,
  normalizeHexColor,
} from '../../../agent-presence/studio3d/types';

export interface BotStudioColorPickerProps {
  value: string;
  disabled?: boolean;
  onChange: (nextHex: string) => void;
  /** High-frequency live preview callback during active pointer drag (avoids heavy parent form re-renders). */
  onLiveChange?: (nextHex: string) => void;
  onDragStateChange?: (dragging: boolean) => void;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export const BotStudioColorPicker: React.FC<BotStudioColorPickerProps> = ({
  value,
  disabled = false,
  onChange,
  onLiveChange,
  onDragStateChange,
}) => {
  const { t } = useMessages(agentBotStudioMessages);
  const safeHex = normalizeHexColor(value);
  const [hsv, setHsv] = useState<HsvColor>(() => hexToHsv(safeHex));
  const [hexDraft, setHexDraft] = useState(safeHex);

  const wheelRef = useRef<HTMLDivElement>(null);
  const draggingRef = useRef(false);
  const hsvRef = useRef(hsv);
  hsvRef.current = hsv;
  const lastDragHexRef = useRef<string | null>(null);
  const pendingPointerRef = useRef<{ x: number; y: number } | null>(null);
  const dragRafRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (dragRafRef.current !== null) {
        window.cancelAnimationFrame(dragRafRef.current);
        dragRafRef.current = null;
      }
    };
  }, []);

  // Sync external color changes (e.g., Randomize / Import / Reset) without losing Hue when dragging V=0 or S=0
  useEffect(() => {
    setHexDraft(safeHex);
    const currentHex = hsvToHex(hsvRef.current.h, hsvRef.current.s, hsvRef.current.v);
    if (currentHex.toLowerCase() !== safeHex.toLowerCase()) {
      setHsv(hexToHsv(safeHex));
    }
  }, [safeHex]);

  const applyHsv = useCallback(
    (next: HsvColor, mode: 'commit' | 'live') => {
      const clamped: HsvColor = {
        h: ((Math.round(next.h) % 360) + 360) % 360,
        s: clamp(Math.round(next.s), 0, 100),
        v: clamp(Math.round(next.v), 0, 100),
      };
      setHsv(clamped);
      const nextHex = hsvToHex(clamped.h, clamped.s, clamped.v);
      setHexDraft(nextHex);
      if (mode === 'live' && onLiveChange) {
        lastDragHexRef.current = nextHex;
        onLiveChange(nextHex);
      } else {
        lastDragHexRef.current = null;
        onChange(nextHex);
      }
    },
    [onChange, onLiveChange]
  );

  const commitHsv = useCallback((next: HsvColor) => applyHsv(next, 'commit'), [applyHsv]);

  const updateFromWheelPointer = useCallback(
    (clientX: number, clientY: number, mode: 'commit' | 'live') => {
      const wheel = wheelRef.current;
      if (!wheel) return;
      const rect = wheel.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;

      const radius = Math.min(rect.width, rect.height) * 0.5;
      const cx = rect.left + rect.width * 0.5;
      const cy = rect.top + rect.height * 0.5;
      const dx = clientX - cx;
      const dy = clientY - cy;

      const dist = Math.hypot(dx, dy);
      const sat = clamp((dist / radius) * 100, 0, 100);
      // Matches CSS conic-gradient(from 0deg, ...) clockwise from 12 o'clock
      const angleDeg = ((Math.atan2(dx, -dy) * 180) / Math.PI + 360) % 360;
      const currentV = hsvRef.current.v <= 8 ? 82 : hsvRef.current.v;
      applyHsv({ h: angleDeg, s: sat, v: currentV }, mode);
    },
    [applyHsv]
  );

  const handleWheelPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (disabled) return;
    e.preventDefault();
    draggingRef.current = true;
    onDragStateChange?.(true);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // JSDOM or environments without pointer capture
    }
    updateFromWheelPointer(e.clientX, e.clientY, onLiveChange ? 'live' : 'commit');
  };

  const handleWheelPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current || disabled) return;
    pendingPointerRef.current = { x: e.clientX, y: e.clientY };
    if (dragRafRef.current !== null) return;
    dragRafRef.current = window.requestAnimationFrame(() => {
      dragRafRef.current = null;
      const pt = pendingPointerRef.current;
      pendingPointerRef.current = null;
      if (pt && draggingRef.current) {
        updateFromWheelPointer(pt.x, pt.y, onLiveChange ? 'live' : 'commit');
      }
    });
  };

  const handleWheelPointerEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    if (dragRafRef.current !== null) {
      window.cancelAnimationFrame(dragRafRef.current);
      dragRafRef.current = null;
    }
    if (pendingPointerRef.current) {
      const pt = pendingPointerRef.current;
      pendingPointerRef.current = null;
      updateFromWheelPointer(pt.x, pt.y, 'commit');
    } else if (lastDragHexRef.current) {
      const finalHex = lastDragHexRef.current;
      lastDragHexRef.current = null;
      onChange(finalHex);
    }
    onDragStateChange?.(false);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // Safe ignore if pointer capture was not active
    }
  };

  const handleWheelKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    const step = e.shiftKey ? 15 : 5;
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      commitHsv({ ...hsv, h: (hsv.h + step) % 360 });
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      commitHsv({ ...hsv, h: (hsv.h - step + 360) % 360 });
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      commitHsv({ ...hsv, s: clamp(hsv.s + step, 0, 100) });
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      commitHsv({ ...hsv, s: clamp(hsv.s - step, 0, 100) });
    }
  };

  const handleHexChange = (raw: string) => {
    setHexDraft(raw);
    const trimmed = raw.trim();
    const withHash = trimmed.startsWith('#') ? trimmed : `#${trimmed}`;
    if (isValidHexColor(withHash)) {
      const normalized = normalizeHexColor(withHash, safeHex);
      setHsv(hexToHsv(normalized));
      onChange(normalized);
    }
  };

  const handleHexBlur = () => {
    const normalized = normalizePickerHex(hexDraft);
    if (normalized) {
      setHexDraft(normalized);
      setHsv(hexToHsv(normalized));
      onChange(normalized);
    } else {
      setHexDraft(safeHex);
    }
  };

  const angleRad = (hsv.h * Math.PI) / 180;
  const normR = clamp(hsv.s / 100, 0, 1);
  const thumbX = 50 + Math.sin(angleRad) * normR * 50;
  const thumbY = 50 - Math.cos(angleRad) * normR * 50;
  const fullBrightHex = hsvToHex(hsv.h, hsv.s, 100);

  return (
    <div className="bot-studio__color-picker" data-testid="bot-studio-color-picker">
      <div
        ref={wheelRef}
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={t('colorWheelAria')}
        aria-valuemin={0}
        aria-valuemax={360}
        aria-valuenow={hsv.h}
        aria-valuetext={`${safeHex} (${hsv.h}°, ${hsv.s}%)`}
        aria-disabled={disabled}
        data-testid="bot-studio-color-wheel"
        className={`bot-studio__color-wheel${disabled ? ' bot-studio__color-wheel--disabled' : ''}`}
        style={
          {
            '--wheel-v': String(hsv.v),
          } as React.CSSProperties
        }
        onPointerDown={handleWheelPointerDown}
        onPointerMove={handleWheelPointerMove}
        onPointerUp={handleWheelPointerEnd}
        onPointerCancel={handleWheelPointerEnd}
        onKeyDown={handleWheelKeyDown}
      >
        <span className="bot-studio__color-wheel-veil" aria-hidden="true" />
        <span
          className="bot-studio__color-wheel-thumb"
          aria-hidden="true"
          style={
            {
              '--wheel-x': `${thumbX.toFixed(2)}%`,
              '--wheel-y': `${thumbY.toFixed(2)}%`,
              '--bs-swatch': safeHex,
            } as React.CSSProperties
          }
        />
      </div>

      <div className="bot-studio__color-controls">
        <div className="bot-studio__color-row" role="group" aria-label={t('bodyColorLabel')}>
          {STUDIO3D_SWATCHES.map((swatch) => {
            const active = safeHex.toLowerCase() === swatch.hex.toLowerCase();
            return (
              <button
                key={swatch.hex}
                type="button"
                aria-label={swatch.name}
                aria-pressed={active}
                title={swatch.name}
                className={`bot-studio__swatch-btn${
                  active ? ' bot-studio__swatch-btn--active' : ''
                }`}
                disabled={disabled}
                onClick={() => {
                  setHsv(hexToHsv(swatch.hex));
                  setHexDraft(swatch.hex);
                  onChange(swatch.hex);
                }}
              >
                <span
                  className="bot-studio__swatch-dot"
                  style={{ '--bs-swatch': swatch.hex } as React.CSSProperties}
                />
              </button>
            );
          })}
        </div>

        <div className="bot-studio__value-row">
          <span className="bot-studio__value-label">{t('colorBrightnessLabel')}</span>
          <input
            type="range"
            min={0}
            max={100}
            step={1}
            aria-label={t('colorBrightnessLabel')}
            data-testid="bot-studio-color-value"
            className="bot-studio__value-slider"
            style={{ '--bs-full-bright': fullBrightHex } as React.CSSProperties}
            value={hsv.v}
            disabled={disabled}
            onPointerDown={() => {
              draggingRef.current = true;
              onDragStateChange?.(true);
            }}
            onPointerUp={() => {
              draggingRef.current = false;
              if (lastDragHexRef.current) {
                const finalHex = lastDragHexRef.current;
                lastDragHexRef.current = null;
                onChange(finalHex);
              }
              onDragStateChange?.(false);
            }}
            onPointerCancel={() => {
              draggingRef.current = false;
              if (lastDragHexRef.current) {
                const finalHex = lastDragHexRef.current;
                lastDragHexRef.current = null;
                onChange(finalHex);
              }
              onDragStateChange?.(false);
            }}
            onChange={(e) =>
              applyHsv(
                { ...hsv, v: Number(e.currentTarget.value) },
                draggingRef.current && onLiveChange ? 'live' : 'commit'
              )
            }
          />
          <span className="bot-studio__value">{hsv.v}%</span>
        </div>

        <div className="bot-studio__color-custom">
          <span
            className="bot-studio__color-chip"
            aria-hidden="true"
            style={{ '--bs-swatch': safeHex } as React.CSSProperties}
          />
          <input
            type="text"
            className="ui-field bot-studio__hex-input"
            aria-label={t('hexInputAria')}
            data-testid="bot-studio-hex-input"
            maxLength={7}
            spellCheck={false}
            value={hexDraft}
            disabled={disabled}
            onChange={(e) => handleHexChange(e.currentTarget.value)}
            onBlur={handleHexBlur}
          />
        </div>
      </div>
    </div>
  );
};
