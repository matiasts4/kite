import React, { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Check, EyeOff } from 'lucide-react';
import type { StatusBarPrefs } from './statusBarPrefs';

export interface StatusBarVisibilityMenuProps {
  position: { x: number; y: number } | null;
  prefs: StatusBarPrefs;
  onTogglePref: (key: Exclude<keyof StatusBarPrefs, 'visible'>) => void;
  onHideBar: () => void;
  onClose: () => void;
}

const SEGMENT_TOGGLES: ReadonlyArray<{
  key: Exclude<keyof StatusBarPrefs, 'visible'>;
  label: string;
}> = [
  { key: 'showQuotas', label: 'Quotas' },
  { key: 'showMods', label: 'Mini-Mods' },
  { key: 'showContextRing', label: 'Context Ring' },
  { key: 'showHosts', label: 'Hosts' },
  { key: 'showResources', label: 'System Resources' },
  { key: 'showUpdates', label: 'Agent Updates' },
];

const MENU_WIDTH_PX = 204;

export const StatusBarVisibilityMenu: React.FC<StatusBarVisibilityMenuProps> = ({
  position,
  prefs,
  onTogglePref,
  onHideBar,
  onClose,
}) => {
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!position || typeof window === 'undefined') return undefined;

    const getMenuItems = () =>
      Array.from(
        menuRef.current?.querySelectorAll<HTMLButtonElement>(
          '[role="menuitemcheckbox"], [role="menuitem"]'
        ) ?? []
      );

    getMenuItems()[0]?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
        return;
      }
      const items = getMenuItems();
      if (items.length === 0) return;
      const currentIndex = items.indexOf(document.activeElement as HTMLButtonElement);
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        items[(currentIndex + 1 + items.length) % items.length]?.focus();
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        items[(currentIndex - 1 + items.length) % items.length]?.focus();
      } else if (event.key === 'Home') {
        event.preventDefault();
        items[0]?.focus();
      } else if (event.key === 'End') {
        event.preventDefault();
        items[items.length - 1]?.focus();
      }
    };

    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (menuRef.current && target && !menuRef.current.contains(target)) {
        onClose();
      }
    };

    const handleBlur = () => onClose();

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('blur', handleBlur);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('blur', handleBlur);
    };
  }, [position, onClose]);

  if (!position || typeof document === 'undefined') {
    return null;
  }

  const vw = typeof window !== 'undefined' ? window.innerWidth : 1366;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 840;
  const clampedLeft = Math.max(8, Math.min(position.x, vw - MENU_WIDTH_PX - 8));
  const bottomOffset = Math.min(Math.max(32, vh - position.y + 6), Math.max(32, vh - 120));

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label="Status bar visibility"
      data-testid="statusbar-visibility-menu"
      className="kite-statusbar-menu"
      style={{
        left: `${Math.round(clampedLeft)}px`,
        bottom: `${Math.round(bottomOffset)}px`,
      }}
      onContextMenu={(event) => event.preventDefault()}
    >
      <div className="kite-statusbar-menu__section-label">Status Bar Items</div>
      {SEGMENT_TOGGLES.map((item) => {
        const checked = prefs[item.key];
        return (
          <button
            key={item.key}
            type="button"
            role="menuitemcheckbox"
            aria-checked={checked}
            data-testid={`statusbar-menu-toggle-${item.key}`}
            className="kite-statusbar-menu__item"
            onClick={() => onTogglePref(item.key)}
          >
            <span className="kite-statusbar-menu__check" aria-hidden="true">
              {checked ? <Check size={12} /> : null}
            </span>
            <span className="kite-statusbar-menu__label">{item.label}</span>
          </button>
        );
      })}

      <div className="kite-statusbar-menu__separator" role="separator" />

      <button
        type="button"
        role="menuitem"
        data-testid="statusbar-menu-hide"
        className="kite-statusbar-menu__item kite-statusbar-menu__item--muted"
        onClick={() => {
          onHideBar();
          onClose();
        }}
      >
        <span className="kite-statusbar-menu__check" aria-hidden="true">
          <EyeOff size={12} />
        </span>
        <span className="kite-statusbar-menu__label">Hide Status Bar</span>
      </button>
    </div>,
    document.body
  );
};
