import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Camera,
  ExternalLink,
  Frame,
  Home,
  Keyboard,
  MoreVertical,
  Play,
  Power,
  RefreshCw,
  RotateCw,
  Settings,
  Square,
  Vibrate,
  Volume1,
  Volume2,
} from 'lucide-react';
import type { MobileDeviceInfo, MobileFrameMode } from '../../../lib/ipc/mobileEmulator';
import { SelectMenu, type SelectMenuRow } from '../../ui/SelectMenu';

export interface MobileToolbarProps {
  devices: MobileDeviceInfo[];
  selectedDeviceId: string | null;
  activeSerial: string | null;
  isLive: boolean;
  connecting: boolean;
  refreshing: boolean;
  fps: number;
  frameMode: MobileFrameMode;
  onSelectDevice: (deviceId: string) => void;
  onRefreshDevices: () => void;
  onConnect: () => void;
  onDisconnect: () => void;
  onPowerOff: () => void;
  onButton: (name: string) => void;
  onRotate: () => void;
  onToggleFrameMode: () => void;
  onScreenshot: () => void;
  onOpenUrlToggle: () => void;
  onShake: () => void;
  onToggleSoftKeyboard: () => void;
  onOpenSettings: () => void;
}

export const MobileToolbar: React.FC<MobileToolbarProps> = ({
  devices,
  selectedDeviceId,
  activeSerial,
  isLive,
  connecting,
  refreshing,
  fps,
  frameMode,
  onSelectDevice,
  onRefreshDevices,
  onConnect,
  onDisconnect,
  onPowerOff,
  onButton,
  onRotate,
  onToggleFrameMode,
  onScreenshot,
  onOpenUrlToggle,
  onShake,
  onToggleSoftKeyboard,
  onOpenSettings,
}) => {
  const [moreOpen, setMoreOpen] = useState(false);
  const moreRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!moreOpen) return undefined;
    const onOutside = (event: MouseEvent) => {
      if (moreRef.current && !moreRef.current.contains(event.target as Node)) {
        setMoreOpen(false);
      }
    };
    const onEsc = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMoreOpen(false);
    };
    document.addEventListener('mousedown', onOutside);
    document.addEventListener('keydown', onEsc);
    return () => {
      document.removeEventListener('mousedown', onOutside);
      document.removeEventListener('keydown', onEsc);
    };
  }, [moreOpen]);

  const statusDotClass = isLive
    ? 'mobile-emulator__status-dot mobile-emulator__status-dot--live'
    : connecting
      ? 'mobile-emulator__status-dot mobile-emulator__status-dot--busy'
      : 'mobile-emulator__status-dot';

  const statusText = isLive
    ? fps > 0
      ? `Live · ${fps} fps`
      : 'Connected'
    : connecting
      ? 'Starting…'
      : 'Idle';

  const isEmulatorSerial = Boolean(activeSerial?.startsWith('emulator-'));
  const selectedDevice = devices.find((d) => d.id === selectedDeviceId) ?? null;
  const deviceRows: SelectMenuRow[] = devices.map((dev) => ({
    id: dev.id,
    title: dev.name,
    detail: dev.apiLevel ? `API ${dev.apiLevel} · ${dev.state}` : dev.state,
    badge: dev.state === 'online' ? 'Online' : dev.state === 'shutdown' ? 'AVD' : dev.state,
    disabled: !dev.isAvailable,
    selected: dev.id === selectedDeviceId,
  }));

  return (
    <div className="mobile-emulator__toolbar" data-testid="mobile-emulator-toolbar">
      <div className="mobile-emulator__device-wrap" data-testid="mobile-emulator-device-select">
        <SelectMenu
          label="Select Android device or AVD"
          variant="toolbar"
          value={selectedDeviceId ?? ''}
          rows={deviceRows}
          disabled={connecting || devices.length === 0}
          triggerLabel={selectedDevice ? selectedDevice.name : 'No devices found'}
          emptyLabel="No Android devices or AVDs"
          minWidth={210}
          onSelect={onSelectDevice}
        />

        <button
          type="button"
          className="mobile-emulator__icon-btn mobile-emulator__refresh-btn"
          title="Refresh Android devices and AVDs"
          aria-label="Refresh Android devices"
          disabled={refreshing || connecting}
          onClick={onRefreshDevices}
        >
          <RefreshCw size={13} className={refreshing ? 'spin' : undefined} />
        </button>

        <span className="mobile-emulator__status-pill" data-testid="mobile-emulator-status">
          <span className={statusDotClass} />
          <span className="mobile-emulator__status-text">{statusText}</span>
        </span>
      </div>

      <div className="mobile-emulator__actions">
        <button
          type="button"
          className="mobile-emulator__icon-btn mobile-emulator__nav-secondary"
          title="Back"
          aria-label="Back"
          disabled={!isLive || connecting}
          onClick={() => onButton('back')}
        >
          <ArrowLeft size={13} />
        </button>
        <button
          type="button"
          className="mobile-emulator__icon-btn mobile-emulator__nav-tertiary"
          title="Home"
          aria-label="Home"
          disabled={!isLive || connecting}
          onClick={() => onButton('home')}
        >
          <Home size={13} />
        </button>
        <button
          type="button"
          className="mobile-emulator__icon-btn mobile-emulator__nav-secondary"
          title="Recents"
          aria-label="Recents"
          disabled={!isLive || connecting}
          onClick={() => onButton('recents')}
        >
          <Square size={12} />
        </button>
        <button
          type="button"
          className="mobile-emulator__icon-btn mobile-emulator__nav-tertiary"
          title="Rotate orientation"
          aria-label="Rotate"
          disabled={!isLive || connecting}
          onClick={onRotate}
        >
          <RotateCw size={13} />
        </button>
        <button
          type="button"
          className={`mobile-emulator__icon-btn mobile-emulator__nav-tertiary${
            frameMode === 'frameless' ? ' mobile-emulator__icon-btn--active' : ''
          }`}
          title={
            frameMode === 'bezel'
              ? 'Switch to frameless view (maximizes split area)'
              : 'Switch to device bezel frame'
          }
          aria-label="Toggle device frame"
          aria-pressed={frameMode === 'frameless'}
          data-testid="mobile-emulator-frame-toggle"
          onClick={onToggleFrameMode}
        >
          <Frame size={13} />
        </button>

        <div className="mobile-emulator__more-wrap" ref={moreRef}>
          <button
            type="button"
            className="mobile-emulator__icon-btn"
            title="More device actions"
            aria-label="More device actions"
            aria-expanded={moreOpen}
            data-testid="mobile-emulator-more-btn"
            onClick={() => setMoreOpen((prev) => !prev)}
          >
            <MoreVertical size={13} />
          </button>

          {moreOpen ? (
            <div
              className="mobile-emulator__popover"
              role="menu"
              data-testid="mobile-emulator-more-menu"
            >
              <button
                type="button"
                role="menuitem"
                className="mobile-emulator__menu-item"
                onClick={() => {
                  setMoreOpen(false);
                  onRefreshDevices();
                }}
              >
                <RefreshCw size={13} />
                <span>Refresh Devices</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="mobile-emulator__menu-item"
                onClick={() => {
                  setMoreOpen(false);
                  onToggleFrameMode();
                }}
              >
                <Frame size={13} />
                <span>{frameMode === 'bezel' ? 'Frameless Mode' : 'Device Bezel Frame'}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="mobile-emulator__menu-item"
                disabled={!isLive}
                onClick={() => {
                  setMoreOpen(false);
                  onRotate();
                }}
              >
                <RotateCw size={13} />
                <span>Rotate Orientation</span>
              </button>
              <div className="mobile-emulator__menu-sep" />
              <button
                type="button"
                role="menuitem"
                className="mobile-emulator__menu-item"
                disabled={!isLive}
                onClick={() => {
                  setMoreOpen(false);
                  onScreenshot();
                }}
              >
                <Camera size={13} />
                <span>Screenshot</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="mobile-emulator__menu-item"
                disabled={!isLive}
                onClick={() => {
                  setMoreOpen(false);
                  onOpenUrlToggle();
                }}
              >
                <ExternalLink size={13} />
                <span>Open URL / Deep Link…</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="mobile-emulator__menu-item"
                disabled={!isLive}
                onClick={() => {
                  setMoreOpen(false);
                  onShake();
                }}
              >
                <Vibrate size={13} />
                <span>Shake Device</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="mobile-emulator__menu-item"
                disabled={!isLive}
                onClick={() => {
                  setMoreOpen(false);
                  onToggleSoftKeyboard();
                }}
              >
                <Keyboard size={13} />
                <span>Toggle On-Screen Keyboard</span>
              </button>
              <div className="mobile-emulator__menu-sep" />
              <button
                type="button"
                role="menuitem"
                className="mobile-emulator__menu-item"
                disabled={!isLive}
                onClick={() => {
                  setMoreOpen(false);
                  onButton('volume_up');
                }}
              >
                <Volume2 size={13} />
                <span>Volume Up</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="mobile-emulator__menu-item"
                disabled={!isLive}
                onClick={() => {
                  setMoreOpen(false);
                  onButton('volume_down');
                }}
              >
                <Volume1 size={13} />
                <span>Volume Down</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="mobile-emulator__menu-item"
                disabled={!isLive}
                onClick={() => {
                  setMoreOpen(false);
                  onButton('power');
                }}
              >
                <Power size={13} />
                <span>Lock / Power Key</span>
              </button>
              {isLive ? (
                <>
                  <div className="mobile-emulator__menu-sep" />
                  <button
                    type="button"
                    role="menuitem"
                    className="mobile-emulator__menu-item"
                    onClick={() => {
                      setMoreOpen(false);
                      onDisconnect();
                    }}
                  >
                    <Power size={13} />
                    <span>Detach Stream (Keep Running)</span>
                  </button>
                </>
              ) : null}
              <div className="mobile-emulator__menu-sep" />
              <button
                type="button"
                role="menuitem"
                className="mobile-emulator__menu-item"
                onClick={() => {
                  setMoreOpen(false);
                  onOpenSettings();
                }}
              >
                <Settings size={13} />
                <span>Mobile Emulator Settings</span>
              </button>
            </div>
          ) : null}
        </div>

        {isLive ? (
          <button
            type="button"
            className="mobile-emulator__icon-btn mobile-emulator__icon-btn--danger"
            title={isEmulatorSerial ? 'Shut down emulator' : 'Detach stream'}
            aria-label={isEmulatorSerial ? 'Shut down emulator' : 'Detach stream'}
            data-testid="mobile-emulator-power-btn"
            disabled={connecting}
            onClick={isEmulatorSerial ? onPowerOff : onDisconnect}
          >
            <Power size={13} />
          </button>
        ) : (
          <button
            type="button"
            className="mobile-emulator__connect-btn"
            data-testid="mobile-emulator-connect-btn"
            disabled={connecting || !selectedDeviceId}
            onClick={onConnect}
          >
            <Play size={11} />
            <span className="mobile-emulator__btn-label">
              {connecting ? 'Starting…' : 'Connect'}
            </span>
          </button>
        )}
      </div>
    </div>
  );
};
