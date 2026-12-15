import React, {
  useState,
  useRef,
  useMemo,
  useEffect,
  useCallback,
  useLayoutEffect,
} from 'react';
import { createPortal } from 'react-dom';
import { composerMenuStyle } from './composerMenu';
import { DriverDeclaration } from '../../../../lib/session/types';
import { DEFAULT_EFFORT_CHOICES } from '../types';
import { resolveEffortGlyph } from '../effortGlyph';
import {
  EffortBarsSvg,
  ThinkingEffortSelector,
  localizeEffortLabelText,
} from './ThinkingEffortSelector';
import { ComposerControl, ComposerControlChevron } from './ComposerControl';
import { useMessages } from '../../../../lib/i18n/react';
import { chatComposerToolsMessages } from '../../../../lib/i18n/messages/chatComposerTools';
import {
  anchoredPopoverPositionStyle,
  getAnchoredPopoverCoords,
  PopoverCoords,
} from './anchoredPosition';

export interface EffortSliderPopoverProps {
  effort?: string | null;
  modelName: string;
  declaration: DriverDeclaration;
  disabled?: boolean;
  unlistedReason?: string | null;
  onChangeEffort: (effortId: string) => void;
}

const PANEL_WIDTH = 336;
const PANEL_HEIGHT = 136;

export const EffortSliderPopover: React.FC<EffortSliderPopoverProps> = ({
  effort,
  modelName,
  declaration,
  disabled = false,
  unlistedReason,
  onChangeEffort,
}) => {
  const { locale, t } = useMessages(chatComposerToolsMessages);
  const [isOpen, setIsOpen] = useState(false);
  const [coords, setCoords] = useState<PopoverCoords | null>(null);

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);

  const steps = useMemo(() => {
    if (declaration.effort && declaration.effort.length > 0) {
      return declaration.effort;
    }
    return [
      ...DEFAULT_EFFORT_CHOICES,
      { id: 'max', label: t('effortMax'), detail: t('effortDetailMax') },
    ];
  }, [declaration.effort, t]);

  const defaultStepId =
    declaration.defaultEffort ||
    steps.find((s) => s.id === 'medium')?.id ||
    steps[0]?.id ||
    'medium';
  const effectiveEffortId = effort || defaultStepId;
  const activeStep =
    steps.find((s) => s.id.toLowerCase() === effectiveEffortId.toLowerCase()) || steps[0];
  const activeLabel = localizeEffortLabelText(effectiveEffortId, t, activeStep?.label);

  const updatePosition = useCallback(() => {
    if (!triggerRef.current) return;
    const measuredHeight = panelRef.current?.offsetHeight || PANEL_HEIGHT;
    setCoords(
      getAnchoredPopoverCoords(triggerRef.current, PANEL_WIDTH, measuredHeight, 8, 'top', 'center'),
    );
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
    const handleClickOutside = (e: MouseEvent) => {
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
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', updatePosition);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('resize', updatePosition);
    };
  }, [isOpen, updatePosition]);

  const glyph = resolveEffortGlyph(
    steps.map((step) => step.id),
    effectiveEffortId,
    locale,
  );
  const triggerTitle =
    unlistedReason ||
    (glyph.disabled
      ? `${modelName} ${glyph.reason}`
      : t('reasoningEffortValueTitle', { label: activeLabel }));

  return (
    <>
      <ComposerControl
        ref={triggerRef}
        role="combobox"
        aria-label={t('reasoningEffort')}
        aria-expanded={isOpen}
        title={triggerTitle}
        disabled={disabled || Boolean(unlistedReason) || glyph.disabled}
        data-state={isOpen ? 'open' : 'closed'}
        onClick={() => {
          if (!disabled && !unlistedReason) {
            setIsOpen((prev) => !prev);
          }
        }}
      >
        <EffortBarsSvg
          heights={glyph.heights}
          filledUntil={glyph.filledUntil}
          height={12}
          tone={glyph.tone}
          className="kite-composer-model-effort-glyph"
        />
        <span className="kite-composer-control-label">{activeLabel}</span>
        <ComposerControlChevron />
      </ComposerControl>

      {unlistedReason && <span className="sr-only">{unlistedReason}</span>}

      {isOpen &&
        coords &&
        createPortal(
          <div
            ref={panelRef}
            role="dialog"
            aria-label={t('reasoningEffortSliderAria')}
            className="kite-floating-card kite-effort-picker-card"
            style={composerMenuStyle(anchoredPopoverPositionStyle(coords))}
          >
            <ThinkingEffortSelector
              choices={steps}
              value={effectiveEffortId}
              defaultValue={defaultStepId}
              title={t('thinking')}
              subtitle={modelName}
              ariaLabel={t('reasoningEffort')}
              disabled={disabled}
              onChange={onChangeEffort}
            />
          </div>,
          document.body,
        )}
    </>
  );
};
