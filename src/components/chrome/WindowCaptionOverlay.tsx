import React, { useEffect, useState } from 'react';
import { Copy, Minus, Square, X } from 'lucide-react';
import { windowControls } from '../../lib/ipc';
import { Icon } from '../ui/Icon';
import './shell-chrome.css';

export type ShellPlatform = 'windows' | 'macos' | 'linux';

export interface WindowCaptionOverlayProps {
  platform?: ShellPlatform;
  className?: string;
}

/**
 * Pinned top-right native window caption controls for Windows and Linux.
 * Renders at `z-index: 10000` above all 3 shell columns and modal overlays.
 * Returns `null` on macOS where native traffic lights live on the top-left.
 */
export const WindowCaptionOverlay: React.FC<WindowCaptionOverlayProps> = ({
  platform = 'windows',
  className,
}) => {
  const [isMaximized, setIsMaximized] = useState(false);

  useEffect(() => {
    if (platform === 'macos') {
      return;
    }

    let mounted = true;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const syncMaximized = async () => {
      try {
        const maximized = await windowControls.isMaximized();
        if (mounted) {
          setIsMaximized(Boolean(maximized));
        }
      } catch (err) {
        console.debug('Window isMaximized query unavailable:', err);
      }
    };

    void syncMaximized();

    const handleResize = () => {
      if (timer) {
        clearTimeout(timer);
      }
      timer = setTimeout(() => {
        void syncMaximized();
      }, 120);
    };

    window.addEventListener('resize', handleResize);
    return () => {
      mounted = false;
      if (timer) {
        clearTimeout(timer);
      }
      window.removeEventListener('resize', handleResize);
    };
  }, [platform]);

  if (platform === 'macos') {
    return null;
  }

  const handleMinimize = async () => {
    try {
      await windowControls.minimize();
    } catch (err) {
      console.error('Window minimize failed:', err);
    }
  };

  const handleToggleMaximize = async () => {
    try {
      await windowControls.toggleMaximize();
      const maximized = await windowControls.isMaximized();
      setIsMaximized(Boolean(maximized));
    } catch (err) {
      console.error('Window toggleMaximize failed:', err);
    }
  };

  const handleClose = async () => {
    try {
      await windowControls.close();
    } catch (err) {
      console.error('Window close failed:', err);
    }
  };

  return (
    <div
      className={
        className
          ? `window-caption-overlay ${className}`
          : 'window-caption-overlay'
      }
      data-testid="window-caption-overlay"
      data-platform={platform}
      data-tauri-drag-region="false"
    >
      <fieldset
        aria-label="Window controls"
        className="window-controls window-caption-overlay__controls"
        data-tauri-drag-region="false"
      >
        <button
          aria-label="Minimize"
          className="window-caption-overlay__button"
          title="Minimize"
          onClick={() => void handleMinimize()}
          type="button"
        >
          <Icon icon={Minus} size={12} strokeWidth={1.75} />
        </button>
        <button
          aria-label={isMaximized ? 'Restore' : 'Maximize'}
          className="window-caption-overlay__button"
          title={isMaximized ? 'Restore' : 'Maximize'}
          onClick={() => void handleToggleMaximize()}
          type="button"
        >
          {isMaximized ? (
            <Icon icon={Copy} size={11} strokeWidth={1.75} />
          ) : (
            <Icon icon={Square} size={10} strokeWidth={1.75} />
          )}
        </button>
        <button
          aria-label="Close"
          className="window-caption-overlay__button window-controls__close"
          title="Close"
          onClick={() => void handleClose()}
          type="button"
        >
          <Icon icon={X} size={12} strokeWidth={1.75} />
        </button>
      </fieldset>
    </div>
  );
};
