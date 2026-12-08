import React, { useState, useRef, useEffect, useCallback, useLayoutEffect } from 'react';
import { createPortal } from 'react-dom';
import { LockOpen, ShieldCheck, Eye } from 'lucide-react';
import { composerMenuStyle } from './composerMenu';
import { ChatMode } from '../types';
import { DriverChoice } from '../../../../lib/session/types';
import { CheckIcon } from '../ChatIcons';
import { ComposerControl, ComposerControlChevron } from './ComposerControl';
import { useMessages } from '../../../../lib/i18n/react';
import {
  chatComposerToolsMessages,
  type ChatComposerToolsKey,
} from '../../../../lib/i18n/messages/chatComposerTools';

const PERMISSION_STANDARD_LABEL_KEYS: Record<string, { defaultEn: string; key: ChatComposerToolsKey }> = {
  fullAccess: { defaultEn: 'Full access', key: 'permFullAccessLabel' },
  acceptEdits: { defaultEn: 'Accept edits', key: 'permAcceptEditsLabel' },
  ask: { defaultEn: 'Ask before edits', key: 'permAskBeforeEditsLabel' },
  readOnly: { defaultEn: 'Read only', key: 'permReadOnlyLabel' },
};

const PERMISSION_STANDARD_DETAIL_KEYS: Record<string, { defaultEn: string; key: ChatComposerToolsKey }> = {
  fullAccess: { defaultEn: 'Edits and commands run without asking.', key: 'permFullAccessDetail' },
  acceptEdits: { defaultEn: 'File edits auto-apply; commands ask first.', key: 'permAcceptEditsDetail' },
  ask: { defaultEn: 'Asks before editing files or running commands.', key: 'permAskBeforeEditsDetail' },
  readOnly: { defaultEn: 'Read and inspect only; nothing gets modified.', key: 'permReadOnlyDetail' },
};
import {
  anchoredPopoverPositionStyle,
  getAnchoredPopoverCoords,
  PopoverCoords,
} from './anchoredPosition';

export interface PermissionPickerPopoverProps {
  threadMode: ChatMode;
  permissions: DriverChoice[];
  permissionDeclared: boolean;
  permissionReason?: string | null;
  disabled?: boolean;
  onSelectPermission: (mode: ChatMode) => void;
}

type PermissionModeTone = 'full-access' | 'read-only' | 'default';

export function getPermissionModeTone(mode: string): PermissionModeTone {
  if (mode === 'fullAccess') return 'full-access';
  if (mode === 'readOnly') return 'read-only';
  return 'default';
}

function renderPermissionIcon(mode: string) {
  const tone = getPermissionModeTone(mode);
  const className = `kite-composer-permission-icon kite-composer-permission-icon--${tone} shrink-0`;
  if (tone === 'full-access') {
    return <LockOpen size={13} className={className} aria-hidden="true" />;
  }
  if (tone === 'read-only') {
    return <Eye size={13} className={className} aria-hidden="true" />;
  }
  return <ShieldCheck size={13} className={className} aria-hidden="true" />;
}

const PANEL_WIDTH = 240;
const PANEL_HEIGHT = 160;

export const PermissionPickerPopover: React.FC<PermissionPickerPopoverProps> = ({
  threadMode,
  permissions,
  permissionDeclared,
  permissionReason,
  disabled = false,
  onSelectPermission,
}) => {
  const { t } = useMessages(chatComposerToolsMessages);
  const [isOpen, setIsOpen] = useState(false);
  const [coords, setCoords] = useState<PopoverCoords | null>(null);

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);

  const localizePermLabel = (choice: DriverChoice | undefined, fallbackId: string): string => {
    const id = choice?.id ?? fallbackId;
    const raw = choice?.label || fallbackId;
    const std = PERMISSION_STANDARD_LABEL_KEYS[id];
    if (std && raw === std.defaultEn) return t(std.key);
    return raw;
  };
  const localizePermDetail = (choice: DriverChoice): string | undefined => {
    if (!choice.detail) return choice.detail;
    const std = PERMISSION_STANDARD_DETAIL_KEYS[choice.id];
    if (std && choice.detail === std.defaultEn) return t(std.key);
    return choice.detail;
  };

  const activePermission = permissions.find((p) => p.id === threadMode);
  const permissionLabel = localizePermLabel(activePermission, threadMode);
  const modeTone = getPermissionModeTone(threadMode);

  const updatePosition = useCallback(() => {
    if (!triggerRef.current) return;
    setCoords(getAnchoredPopoverCoords(triggerRef.current, PANEL_WIDTH, PANEL_HEIGHT, 8, 'top'));
  }, []);

  useLayoutEffect(() => {
    if (isOpen) {
      updatePosition();
    } else {
      setCoords(null);
    }
  }, [isOpen, updatePosition]);

  useEffect(() => {
    if (!isOpen) return;
    const handleClick = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        triggerRef.current &&
        !triggerRef.current.contains(target) &&
        panelRef.current &&
        !panelRef.current.contains(target)
      ) {
        setIsOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClick);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', updatePosition);
    return () => {
      document.removeEventListener('mousedown', handleClick);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('resize', updatePosition);
    };
  }, [isOpen, updatePosition]);

  return (
    <>
      <ComposerControl
        ref={triggerRef}
        role="combobox"
        aria-label={t('permissionAria')}
        aria-expanded={isOpen}
        title={permissionReason || t('permissionModeTitle', { mode: permissionLabel })}
        disabled={disabled || !permissionDeclared}
        data-state={isOpen ? 'open' : 'closed'}
        data-testid="composer-permission-trigger"
        data-permission-mode={threadMode}
        className={`kite-composer-permission-trigger kite-composer-permission-trigger--${modeTone}`}
        onClick={() => {
          if (!disabled && permissionDeclared) setIsOpen((prev) => !prev);
        }}
      >
        {renderPermissionIcon(threadMode)}
        <span className="kite-composer-control-label kite-composer-permission-label font-medium">
          {permissionLabel}
        </span>
        <ComposerControlChevron className="kite-composer-permission-chevron" />
      </ComposerControl>

      {permissionReason && <span className="sr-only">{permissionReason}</span>}

      {isOpen &&
        coords &&
        createPortal(
          <div
            ref={panelRef}
            role="dialog"
            aria-label={t('permissionModeAria')}
            className="kite-floating-card kite-context-menu"
            style={composerMenuStyle(anchoredPopoverPositionStyle(coords, PANEL_WIDTH))}
          >
            <div
              style={{
                padding: '0.25rem 0.5rem',
                fontSize: '0.6875rem',
                fontWeight: 600,
                color: 'var(--text-secondary)',
                textTransform: 'uppercase',
                letterSpacing: '0.04em',
              }}
            >
              {t('permissionModeHeading')}
            </div>
            <div className="kite-context-menu-list">
              {permissions.map((p) => {
                const isSelected = p.id === threadMode;
                const rowLabel = localizePermLabel(p, p.id);
                const rowDetail = localizePermDetail(p);
                return (
                  <button
                    key={p.id}
                    type="button"
                    className={`kite-context-menu-item ${
                      isSelected ? 'kite-context-menu-item--selected' : ''
                    }`}
                    style={{ height: 'auto', padding: '0.4rem 0.5rem' }}
                    onClick={() => {
                      onSelectPermission(p.id as ChatMode);
                      setIsOpen(false);
                    }}
                  >
                    {renderPermissionIcon(p.id)}
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '2px', minWidth: 0, flex: 1, textAlign: 'left' }}>
                      <span style={{ fontSize: '0.75rem', fontWeight: 500, color: 'var(--text-primary)' }}>
                        {rowLabel}
                      </span>
                      {rowDetail && (
                        <span style={{ fontSize: '0.6875rem', color: 'var(--text-secondary)' }}>
                          {rowDetail}
                        </span>
                      )}
                    </div>
                    {isSelected && (
                      <CheckIcon size={14} className="shrink-0 text-primary" />
                    )}
                  </button>
                );
              })}
            </div>
          </div>,
          document.body
        )}
    </>
  );
};
