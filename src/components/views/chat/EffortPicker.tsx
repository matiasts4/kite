import React, { useState, useRef, useEffect, useLayoutEffect, useCallback, useId, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { ChevronsUpDownIcon } from './ChatIcons';
import { EffortChoice, DEFAULT_EFFORT_CHOICES } from './types';
import { resolveEffortGlyph } from './effortGlyph';
import {
  EffortBarsSvg,
  ThinkingEffortSelector,
  localizeEffortLabelText,
} from './composer/ThinkingEffortSelector';
import { composerMenuStyle } from './composer/composerMenu';
import { useMessages } from '../../../lib/i18n/react';
import { chatComposerToolsMessages } from '../../../lib/i18n/messages/chatComposerTools';

export interface EffortPickerProps {
  choices?: EffortChoice[];
  value?: string | null;
  defaultValue?: string | null;
  onSelect: (choiceId: string) => void;
  disabled?: boolean;
  label?: string;
  help?: string;
  detail?: string;
  variant?: 'toolbar' | 'field';
  placement?: 'top' | 'bottom';
}

const PANEL_WIDTH = 336;
const GAP = 8;
const MARGIN_BOTTOM = 12;

function getAnchoredGeometry(element: HTMLElement) {
  const scaledHost = element.closest('.app-frame--scaled') as HTMLElement | null;
  const hostRect = scaledHost?.getBoundingClientRect();
  const rawScale = Number(
    scaledHost ? window.getComputedStyle(scaledHost).getPropertyValue('--ui-scale') : 1,
  );
  const scale = Number.isFinite(rawScale) && rawScale > 0 ? rawScale : 1;
  const originX = hostRect?.left ?? 0;
  const originY = hostRect?.top ?? 0;
  const rect = element.getBoundingClientRect();

  return {
    bounds: {
      left: (rect.left - originX) / scale,
      top: (rect.top - originY) / scale,
      right: (rect.right - originX) / scale,
      bottom: (rect.bottom - originY) / scale,
      width: rect.width / scale,
      height: rect.height / scale,
    },
    viewport: {
      left: -originX / scale,
      top: -originY / scale,
      right: (window.innerWidth - originX) / scale,
      bottom: (window.innerHeight - originY) / scale,
      width: window.innerWidth / scale,
      height: window.innerHeight / scale,
    },
    portalHost: scaledHost ?? document.body,
  };
}

export const EffortPicker: React.FC<EffortPickerProps> = ({
  choices: choicesProp = DEFAULT_EFFORT_CHOICES,
  value,
  defaultValue = null,
  onSelect,
  disabled = false,
  label: labelProp,
  help,
  variant = 'toolbar',
}) => {
  const { locale, t } = useMessages(chatComposerToolsMessages);
  const label = labelProp ?? t('reasoningEffort');

  const [isOpen, setIsOpen] = useState(false);
  const [coords, setCoords] = useState<{
    left: number;
    top: number;
    origin: 'top' | 'bottom';
  } | null>(null);
  const [panelEl, setPanelEl] = useState<HTMLDivElement | null>(null);

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const menuId = useId();

  const effectiveValue =
    value ||
    defaultValue ||
    choicesProp.find((c) => c.id.toLowerCase() === 'medium')?.id ||
    choicesProp[0]?.id ||
    null;

  const currentChoice = useMemo(
    () =>
      choicesProp.find(
        (c) => c.id.toLowerCase() === (effectiveValue ?? '').toLowerCase(),
      ) || choicesProp[0],
    [choicesProp, effectiveValue],
  );

  const currentLabel = currentChoice
    ? localizeEffortLabelText(currentChoice.id, t, currentChoice.label)
    : t('automatic');

  const glyph = useMemo(
    () =>
      resolveEffortGlyph(
        choicesProp.map((c) => c.id),
        currentChoice?.id ?? null,
        locale,
      ),
    [choicesProp, currentChoice?.id, locale],
  );

  const closeMenu = useCallback((restoreFocus = true) => {
    setIsOpen(false);
    setCoords(null);
    setPanelEl(null);
    if (restoreFocus) {
      window.requestAnimationFrame(() => triggerRef.current?.focus());
    }
  }, []);

  const openMenu = useCallback(() => {
    if (disabled) return;
    setIsOpen(true);
  }, [disabled]);

  const updatePosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;

    const { bounds, viewport } = getAnchoredGeometry(trigger);
    const left = Math.max(
      viewport.left + GAP,
      Math.min(bounds.left, viewport.right - PANEL_WIDTH - GAP),
    );

    const panelHeight = panelEl ? panelEl.offsetHeight : 148;
    const spaceBelow = viewport.bottom - bounds.bottom - MARGIN_BOTTOM - GAP;
    const spaceAbove = bounds.top - viewport.top - MARGIN_BOTTOM - GAP;

    const placeAbove =
      panelHeight > spaceBelow && (panelHeight <= spaceAbove || spaceAbove > spaceBelow);
    const top = placeAbove
      ? Math.max(viewport.top + GAP, bounds.top - MARGIN_BOTTOM - panelHeight)
      : bounds.bottom + GAP;

    setCoords((prev) => {
      if (
        prev &&
        prev.left === left &&
        prev.top === top &&
        prev.origin === (placeAbove ? 'bottom' : 'top')
      ) {
        return prev;
      }
      return {
        left,
        top,
        origin: placeAbove ? 'bottom' : 'top',
      };
    });
  }, [panelEl]);

  useLayoutEffect(() => {
    if (isOpen) {
      updatePosition();
    }
  }, [isOpen, updatePosition]);

  useLayoutEffect(() => {
    if (!isOpen || !panelEl || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(updatePosition);
    ro.observe(panelEl);
    if (triggerRef.current) ro.observe(triggerRef.current);
    const scaledHost = triggerRef.current?.closest('.app-frame--scaled');
    if (scaledHost) ro.observe(scaledHost);
    return () => ro.disconnect();
  }, [isOpen, panelEl, updatePosition]);

  useEffect(() => {
    if (!isOpen) return;

    const handlePointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (panelRef.current?.contains(target) || triggerRef.current?.contains(target)) {
        return;
      }
      closeMenu(false);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        closeMenu(true);
      }
    };

    const handleReposition = () => updatePosition();

    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', handleReposition);
    window.addEventListener('scroll', handleReposition, true);

    return () => {
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('resize', handleReposition);
      window.removeEventListener('scroll', handleReposition, true);
    };
  }, [isOpen, closeMenu, updatePosition]);

  const portalHost = triggerRef.current
    ? getAnchoredGeometry(triggerRef.current).portalHost
    : document.body;

  const triggerClasses = [
    'select-menu-trigger',
    `select-menu-trigger--${variant}`,
    'effort-trigger',
    isOpen ? 'select-menu-trigger--open' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        role="combobox"
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        aria-controls={isOpen ? menuId : undefined}
        title={help ?? t('adjustLabelTitle', { label: label.toLowerCase() })}
        disabled={disabled}
        onClick={() => (isOpen ? closeMenu(true) : openMenu())}
        onKeyDown={(e) => {
          if (!isOpen && !disabled && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
            e.preventDefault();
            openMenu();
          }
        }}
        className={triggerClasses}
      >
        <span aria-hidden="true" className="select-menu-trigger__icon effort-trigger__icon">
          <EffortBarsSvg
            heights={glyph.heights}
            filledUntil={glyph.filledUntil}
            height={12}
            tone={glyph.tone}
          />
        </span>
        <span className="select-menu-trigger__label">{currentLabel}</span>
        <ChevronsUpDownIcon aria-hidden="true" className="effort-trigger__chevron" size={10} />
      </button>

      {isOpen &&
        coords &&
        createPortal(
          <div
            id={menuId}
            ref={(node) => {
              panelRef.current = node;
              setPanelEl(node);
            }}
            role="dialog"
            aria-label={label}
            data-select-menu="true"
            className="kite-floating-card kite-effort-picker-card"
            style={composerMenuStyle({
              position: 'fixed',
              left: `${coords.left}px`,
              top: `${coords.top}px`,
              width: `${PANEL_WIDTH}px`,
              zIndex: 60,
            })}
          >
            <ThinkingEffortSelector
              choices={choicesProp}
              value={effectiveValue}
              defaultValue={defaultValue}
              title={label}
              ariaLabel={label}
              disabled={disabled}
              onChange={(choiceId) => onSelect(choiceId)}
            />
          </div>,
          portalHost,
        )}
    </>
  );
};
