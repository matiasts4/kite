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
import type {
  DriverChoice,
  DriverModelChoice,
  OrchestratorRoleSelection,
} from '../../../../lib/session/types';
import { DEFAULT_EFFORT_CHOICES, EFFORT_LABELS } from '../types';
import { CheckIcon } from '../ChatIcons';
import { resolveEffortGlyph } from '../effortGlyph';
import { reconcileEffortForModel, resolveEffortChoicesForModel } from '../driverDeclaration';
import { ComposerControl, ComposerControlChevron } from './ComposerControl';
import { useMessages } from '../../../../lib/i18n/react';
import {
  chatComposerToolsMessages,
  type ChatComposerToolsKey,
} from '../../../../lib/i18n/messages/chatComposerTools';

const EFFORT_LABEL_KEYS: Record<string, ChatComposerToolsKey> = {
  none: 'effortOff',
  minimal: 'effortMinimal',
  low: 'effortLow',
  medium: 'effortMedium',
  high: 'effortHigh',
  xhigh: 'effortVeryHigh',
  'extra-high': 'effortVeryHigh',
  'very-high': 'effortVeryHigh',
  max: 'effortMax',
  ultra: 'effortUltra',
};
import {
  anchoredPopoverPositionStyle,
  getAnchoredPopoverCoords,
  PopoverCoords,
} from './anchoredPosition';

const ResetSvg: React.FC<{ size?: number; className?: string }> = ({ size = 13, className = '' }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={2.2}
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
    aria-hidden="true"
  >
    <path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" />
    <path d="M21 3v5h-5" />
  </svg>
);

export interface OrchestratorRolePopoverProps {
  roleKind: 'planner' | 'executor';
  roleLabel: 'Planner' | 'Executor';
  value: OrchestratorRoleSelection;
  defaultValue: OrchestratorRoleSelection;
  choices: DriverModelChoice[];
  disabled?: boolean;
  onChangeRole: (next: OrchestratorRoleSelection) => void;
}

const PANEL_WIDTH = 288;
const PANEL_HEIGHT = 312;

export const OrchestratorRolePopover: React.FC<OrchestratorRolePopoverProps> = ({
  roleKind,
  roleLabel: _roleLabel,
  value,
  defaultValue,
  choices,
  disabled = false,
  onChangeRole,
}) => {
  const { locale, t } = useMessages(chatComposerToolsMessages);
  const roleLabel = roleKind === 'planner' ? t('plannerRole') : t('executorRole');
  const [isOpen, setIsOpen] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [optimisticIndex, setOptimisticIndex] = useState<number | null>(null);
  const [coords, setCoords] = useState<PopoverCoords | null>(null);

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);

  const activeModelChoice = useMemo(() => {
    return (
      choices.find((c) => c.id.toLowerCase() === value.modelId.toLowerCase()) ||
      choices[0] || {
        id: value.modelId,
        label: value.modelId,
        supportsEffort: true,
        effortLevels: ['low', 'medium', 'high', 'xhigh'],
        defaultEffort: 'medium',
      }
    );
  }, [choices, value.modelId]);

  const resolvedEffort = useMemo(
    () => resolveEffortChoicesForModel(activeModelChoice),
    [activeModelChoice]
  );

  const steps: DriverChoice[] = useMemo(() => {
    if (resolvedEffort?.choices && resolvedEffort.choices.length > 0) {
      return resolvedEffort.choices;
    }
    return DEFAULT_EFFORT_CHOICES;
  }, [resolvedEffort]);

  const effectiveEffortId = useMemo(() => {
    const clamped = reconcileEffortForModel(activeModelChoice, value.effort);
    if (clamped) return clamped;
    return resolvedEffort?.defaultEffort || steps[0]?.id || 'medium';
  }, [activeModelChoice, value.effort, resolvedEffort, steps]);

  const activeIndex = useMemo(() => {
    const idx = steps.findIndex((s) => s.id.toLowerCase() === effectiveEffortId.toLowerCase());
    return idx >= 0 ? idx : Math.min(1, steps.length - 1);
  }, [steps, effectiveEffortId]);

  useEffect(() => {
    if (!isDragging) {
      setOptimisticIndex(null);
    }
  }, [effectiveEffortId, isDragging]);

  const displayIndex = optimisticIndex !== null ? optimisticIndex : activeIndex;
  const activeStep = steps[displayIndex] || steps[0];
  const activeStepLower = activeStep.id.toLowerCase();
  const activeLabelKey = EFFORT_LABEL_KEYS[activeStepLower];
  const activeEffortLabel =
    activeLabelKey ? t(activeLabelKey) : EFFORT_LABELS[activeStepLower] || activeStep.label;

  const stepRatio = steps.length > 1 ? displayIndex / (steps.length - 1) : 0.5;

  const updatePosition = useCallback(() => {
    if (!triggerRef.current) return;
    const measuredWidth = panelRef.current?.offsetWidth || PANEL_WIDTH;
    const measuredHeight = panelRef.current?.offsetHeight || PANEL_HEIGHT;
    const next = getAnchoredPopoverCoords(
      triggerRef.current,
      measuredWidth,
      measuredHeight,
      8,
      'top'
    );
    setCoords((prev) =>
      prev &&
      prev.left === next.left &&
      prev.top === next.top &&
      prev.bottom === next.bottom &&
      prev.maxHeight === next.maxHeight &&
      prev.origin === next.origin
        ? prev
        : next
    );
  }, []);

  useLayoutEffect(() => {
    if (isOpen) {
      updatePosition();
    } else {
      setCoords(null);
    }
  }, [isOpen, updatePosition]);

  const isPortalMounted = isOpen && coords !== null;
  useLayoutEffect(() => {
    if (!isPortalMounted) return;
    updatePosition();
  }, [isPortalMounted, choices.length, activeModelChoice.id, updatePosition]);

  useEffect(() => {
    if (!isOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        panelRef.current &&
        !panelRef.current.contains(target) &&
        triggerRef.current &&
        !triggerRef.current.contains(target)
      ) {
        setIsOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setIsOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', updatePosition);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('resize', updatePosition);
    };
  }, [isOpen, updatePosition]);

  const handleSelectModel = (choice: DriverModelChoice) => {
    const nextResolved = resolveEffortChoicesForModel(choice);
    const nextEffort =
      reconcileEffortForModel(choice, value.effort) ||
      nextResolved?.defaultEffort ||
      'medium';
    onChangeRole({
      modelId: choice.id,
      effort: nextEffort,
    });
  };

  const handleSelectIndex = useCallback(
    (index: number) => {
      const clampedIdx = Math.max(0, Math.min(index, steps.length - 1));
      const target = steps[clampedIdx];
      if (!target) return;
      setOptimisticIndex(clampedIdx);
      onChangeRole({
        modelId: activeModelChoice.id,
        effort: target.id,
      });
    },
    [steps, activeModelChoice.id, onChangeRole]
  );

  const handleTrackPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (disabled || steps.length <= 1) return;
    e.preventDefault();
    setIsDragging(true);

    const computeIndex = (clientX: number) => {
      if (!trackRef.current) return displayIndex;
      const rect = trackRef.current.getBoundingClientRect();
      const innerLeft = rect.left + 12;
      const innerWidth = rect.width - 24;
      if (innerWidth <= 0) return 0;
      const relativeX = clientX - innerLeft;
      const ratio = Math.max(0, Math.min(relativeX / innerWidth, 1));
      return Math.max(0, Math.min(Math.round(ratio * (steps.length - 1)), steps.length - 1));
    };

    let currentIndex = computeIndex(e.clientX);
    setOptimisticIndex(currentIndex);

    const handlePointerMove = (moveEvent: PointerEvent) => {
      const nextIndex = computeIndex(moveEvent.clientX);
      if (nextIndex !== currentIndex) {
        currentIndex = nextIndex;
        setOptimisticIndex(nextIndex);
      }
    };

    const handlePointerUp = () => {
      setIsDragging(false);
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      const target = steps[currentIndex];
      if (target) {
        onChangeRole({
          modelId: activeModelChoice.id,
          effort: target.id,
        });
      }
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
  };

  const handleReset = (e: React.MouseEvent) => {
    e.stopPropagation();
    const targetChoice =
      choices.find((c) => c.id.toLowerCase() === defaultValue.modelId.toLowerCase()) ||
      activeModelChoice;
    const nextEffort =
      reconcileEffortForModel(targetChoice, defaultValue.effort) ||
      defaultValue.effort;
    onChangeRole({
      modelId: targetChoice.id,
      effort: nextEffort,
    });
  };

  const glyph = resolveEffortGlyph(
    steps.map((step) => step.id),
    effectiveEffortId,
    locale
  );
  const fullSummary = `${roleLabel}: ${activeModelChoice.label} (${activeEffortLabel})`;

  return (
    <>
      <ComposerControl
        ref={triggerRef}
        role="combobox"
        aria-label={roleLabel}
        aria-expanded={isOpen}
        title={fullSummary}
        disabled={disabled}
        data-state={isOpen ? 'open' : 'closed'}
        data-testid={`orchestrator-${roleKind}-control`}
        onClick={() => {
          if (!disabled) {
            setIsOpen((prev) => !prev);
          }
        }}
      >
        <svg
          className="effort-glyph shrink-0 text-primary"
          width={glyph.heights.length * 4}
          height={14}
          aria-hidden="true"
        >
          {glyph.heights.map((height, index) => (
            <rect
              key={index}
              x={index * 4}
              y={14 - height}
              width={2}
              height={height}
              rx={1}
              fill="currentColor"
              opacity={index <= glyph.filledUntil ? 1 : 0.35}
            />
          ))}
        </svg>
        <span className="kite-orchestrator-pill-role">{roleLabel}</span>
        <span className="kite-composer-control-label">
          {activeModelChoice.label} · {activeEffortLabel}
        </span>
        <ComposerControlChevron />
      </ComposerControl>

      {isOpen &&
        coords &&
        createPortal(
          <div
            ref={panelRef}
            role="dialog"
            aria-label={t('roleConfigurationAria', { role: roleLabel })}
            className="kite-floating-card kite-orchestrator-card"
            style={composerMenuStyle(anchoredPopoverPositionStyle(coords))}
          >
            <div className="kite-model-section-header">
              <span>{t('roleModelHeading', { role: roleLabel })}</span>
              <span className="kite-orchestrator-role-count">{t('availableCount', { count: choices.length })}</span>
            </div>

            <div className="kite-model-list" role="listbox" aria-label={t('roleModelsAria', { role: roleLabel })}>
              {choices.map((choice) => {
                const isSelected =
                  choice.id.toLowerCase() === activeModelChoice.id.toLowerCase();
                return (
                  <button
                    key={choice.id}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    className={`kite-model-item kite-orchestrator-model-row ${
                      isSelected ? 'kite-model-item--selected' : ''
                    }`}
                    onClick={() => handleSelectModel(choice)}
                  >
                    <span className="kite-model-item-left">
                      <span className="kite-model-item-label">{choice.label}</span>
                    </span>
                    <span className="kite-model-item-right">
                      {isSelected && <CheckIcon size={14} className="text-primary" />}
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="kite-orchestrator-effort-section">
              <div className="kite-effort-header-row">
                <div className="kite-effort-zap-icon inline-flex items-center justify-center">
                  <svg
                    className="effort-glyph text-primary shrink-0"
                    width={glyph.heights.length * 4}
                    height={14}
                    aria-hidden="true"
                  >
                    {glyph.heights.map((height, index) => (
                      <rect
                        key={index}
                        x={index * 4}
                        y={14 - height}
                        width={2}
                        height={height}
                        rx={1}
                        fill="currentColor"
                        opacity={index <= glyph.filledUntil ? 1 : 0.35}
                      />
                    ))}
                  </svg>
                </div>
                <div className="kite-effort-title-wrap">
                  <span className="kite-effort-title">{activeEffortLabel}</span>
                  <span className="kite-effort-subtitle">
                    <span>{activeModelChoice.label}</span>
                  </span>
                </div>
                <button
                  type="button"
                  title={t('resetRoleDefault', { role: roleLabel.toLowerCase() })}
                  aria-label={t('resetRoleDefault', { role: roleLabel.toLowerCase() })}
                  onClick={handleReset}
                  className="kite-effort-reset-btn"
                >
                  <ResetSvg size={13} />
                </button>
              </div>

              <div
                ref={trackRef}
                role="slider"
                tabIndex={0}
                aria-label={t('roleReasoningEffortAria', { role: roleLabel })}
                aria-valuemin={0}
                aria-valuemax={steps.length - 1}
                aria-valuenow={displayIndex}
                aria-valuetext={activeEffortLabel}
                onPointerDown={handleTrackPointerDown}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
                    e.preventDefault();
                    handleSelectIndex(displayIndex + 1);
                  } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
                    e.preventDefault();
                    handleSelectIndex(displayIndex - 1);
                  } else if (e.key === 'Home') {
                    e.preventDefault();
                    handleSelectIndex(0);
                  } else if (e.key === 'End') {
                    e.preventDefault();
                    handleSelectIndex(steps.length - 1);
                  }
                }}
                className={`kite-effort-track-wrap ${
                  isDragging ? 'kite-effort-track-wrap--dragging' : ''
                }`}
              >
                <div
                  className="kite-effort-track-progress"
                  style={{
                    width: `calc(12px + (100% - 24px) * ${stepRatio})`,
                  }}
                />
                <div className="kite-effort-dots-row">
                  {steps.map((s, idx) => {
                    const dotRatio = steps.length > 1 ? idx / (steps.length - 1) : 0.5;
                    const isPassed = idx <= displayIndex;
                    return (
                      <span
                        key={s.id}
                        className="kite-effort-dot"
                        style={{
                          left: `calc(12px + (100% - 24px) * ${dotRatio})`,
                          opacity: isPassed ? 0.95 : 0.35,
                        }}
                      />
                    );
                  })}
                </div>
                <div
                  className="kite-effort-thumb"
                  style={{
                    left: `calc(12px + (100% - 24px) * ${stepRatio})`,
                    cursor: isDragging ? 'grabbing' : 'grab',
                  }}
                />
              </div>
            </div>
          </div>,
          document.body
        )}
    </>
  );
};
