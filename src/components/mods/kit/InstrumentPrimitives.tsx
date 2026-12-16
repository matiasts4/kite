import React, { forwardRef, useCallback, useRef } from 'react';
import './instrument-kit.css';

export type InstrumentSurface = 'canvas' | 'chrome' | 'elevated';
export type InstrumentDensity = 'compact' | 'comfortable';
export type InstrumentTone = 'neutral' | 'accent' | 'ok' | 'warn' | 'danger';

function joinClasses(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}

export interface InstrumentShellProps extends React.HTMLAttributes<HTMLDivElement> {
  surface?: InstrumentSurface;
  density?: InstrumentDensity;
}

/**
 * Full-height quiet matte container for Studio Instrument mods and companion surfaces.
 */
export const InstrumentShell = forwardRef<HTMLDivElement, InstrumentShellProps>(
  function InstrumentShell(
    { surface = 'canvas', density = 'compact', className, children, ...rest },
    ref
  ) {
    return (
      <div
        ref={ref}
        className={joinClasses('instrument-shell', className)}
        data-surface={surface}
        data-density={density}
        {...rest}
      >
        {children}
      </div>
    );
  }
);

export interface InstrumentHeaderProps {
  icon?: React.ReactNode;
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  badge?: React.ReactNode;
  count?: number | string;
  tone?: InstrumentTone;
  actions?: React.ReactNode;
  className?: string;
}

/**
 * Single crisp 36-40px header row with optional count/status badge, right-aligned
 * compact actions, and a single 1px bottom hairline divider.
 */
export const InstrumentHeader: React.FC<InstrumentHeaderProps> = ({
  icon,
  title,
  subtitle,
  badge,
  count,
  tone = 'neutral',
  actions,
  className,
}) => {
  const badgeContent = badge ?? count;
  return (
    <header className={joinClasses('instrument-header', className)}>
      <div className="instrument-header__identity">
        {icon ? (
          <span className="instrument-header__icon" aria-hidden="true">
            {icon}
          </span>
        ) : null}
        <div className="instrument-header__titles">
          <h2 className="instrument-header__title">{title}</h2>
          {subtitle ? <span className="instrument-header__subtitle">{subtitle}</span> : null}
        </div>
        {badgeContent !== undefined && badgeContent !== null && badgeContent !== '' ? (
          <span className="instrument-header__badge" data-tone={tone}>
            {badgeContent}
          </span>
        ) : null}
      </div>
      {actions ? <div className="instrument-header__actions">{actions}</div> : null}
    </header>
  );
};

export interface InstrumentTabItem {
  id: string;
  label: React.ReactNode;
  count?: number | string;
  icon?: React.ReactNode;
  disabled?: boolean;
  controlsId?: string;
}

export interface InstrumentTabsProps {
  tabs: readonly InstrumentTabItem[];
  activeId: string;
  onChange: (id: string) => void;
  variant?: 'underline' | 'segmented';
  ariaLabel?: string;
  className?: string;
}

/**
 * Crisp flat underline or segmented tab bar with full keyboard arrow navigation.
 */
export const InstrumentTabs: React.FC<InstrumentTabsProps> = ({
  tabs,
  activeId,
  onChange,
  variant = 'underline',
  ariaLabel = 'Instrument views',
  className,
}) => {
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
      if (tabs.length === 0) return;
      const enabledIndices = tabs
        .map((tab, idx) => (tab.disabled ? -1 : idx))
        .filter((idx) => idx >= 0);
      if (enabledIndices.length === 0) return;

      let targetIndex: number | null = null;
      if (e.key === 'ArrowRight') {
        const pos = enabledIndices.indexOf(index);
        targetIndex = enabledIndices[(pos + 1) % enabledIndices.length];
      } else if (e.key === 'ArrowLeft') {
        const pos = enabledIndices.indexOf(index);
        targetIndex = enabledIndices[(pos - 1 + enabledIndices.length) % enabledIndices.length];
      } else if (e.key === 'Home') {
        targetIndex = enabledIndices[0];
      } else if (e.key === 'End') {
        targetIndex = enabledIndices[enabledIndices.length - 1];
      }

      if (targetIndex !== null) {
        e.preventDefault();
        const nextTab = tabs[targetIndex];
        if (nextTab) {
          tabRefs.current[targetIndex]?.focus();
          onChange(nextTab.id);
        }
      }
    },
    [onChange, tabs]
  );

  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className={joinClasses(
        'instrument-tabs',
        variant === 'segmented' ? 'instrument-tabs--segmented' : 'instrument-tabs--underline',
        className
      )}
    >
      {tabs.map((tab, idx) => {
        const isActive = tab.id === activeId;
        return (
          <button
            key={tab.id}
            ref={(el) => {
              tabRefs.current[idx] = el;
            }}
            type="button"
            role="tab"
            aria-selected={isActive}
            aria-controls={tab.controlsId}
            tabIndex={isActive ? 0 : -1}
            disabled={tab.disabled}
            className="instrument-tab"
            onClick={() => onChange(tab.id)}
            onKeyDown={(e) => handleKeyDown(e, idx)}
          >
            {tab.icon ? <span aria-hidden="true">{tab.icon}</span> : null}
            <span>{tab.label}</span>
            {tab.count !== undefined && tab.count !== null ? (
              <span className="instrument-tab__count">{tab.count}</span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
};

export interface InstrumentTelemetryItem {
  id?: string;
  label: string;
  value: React.ReactNode;
  tone?: InstrumentTone;
  sparkPct?: number;
  title?: string;
}

export interface InstrumentTelemetryStripProps {
  items: readonly InstrumentTelemetryItem[];
  className?: string;
  ariaLabel?: string;
}

/**
 * Compact tabular-nums monospace strip for inline key-value metrics with semantic
 * status dots and optional spark-bars.
 */
export const InstrumentTelemetryStrip: React.FC<InstrumentTelemetryStripProps> = ({
  items,
  className,
  ariaLabel = 'Telemetry summary',
}) => {
  return (
    <div
      role="region"
      aria-label={ariaLabel}
      className={joinClasses('instrument-telemetry-strip', className)}
    >
      {items.map((item, idx) => {
        const tone = item.tone ?? 'neutral';
        const sparkPct =
          typeof item.sparkPct === 'number' && Number.isFinite(item.sparkPct)
            ? Math.max(0, Math.min(100, item.sparkPct))
            : null;
        return (
          <div
            key={item.id ?? `${item.label}-${idx}`}
            className="instrument-telemetry__item"
            data-tone={tone}
            title={item.title}
          >
            <span className="instrument-telemetry__dot" aria-hidden="true" />
            <span className="instrument-telemetry__label">{item.label}</span>
            <span className="instrument-telemetry__value">{item.value}</span>
            {sparkPct !== null ? (
              <span
                className="instrument-telemetry__spark"
                aria-hidden="true"
                style={{ '--ik-spark-pct': `${sparkPct}%` } as React.CSSProperties}
              >
                <span className="instrument-telemetry__spark-fill" />
              </span>
            ) : null}
          </div>
        );
      })}
    </div>
  );
};

export interface InstrumentSectionProps {
  title?: React.ReactNode;
  actions?: React.ReactNode;
  divider?: boolean;
  children: React.ReactNode;
  className?: string;
}

/**
 * Quiet section wrapper with sentence-case micro-label and 1px hairline divider.
 */
export const InstrumentSection: React.FC<InstrumentSectionProps> = ({
  title,
  actions,
  divider = true,
  children,
  className,
}) => {
  return (
    <section
      className={joinClasses(
        'instrument-section',
        divider && 'instrument-section--divided',
        className
      )}
    >
      {title || actions ? (
        <div className="instrument-section__header">
          {title ? <h3 className="instrument-section__label">{title}</h3> : <span />}
          {actions ? <div className="instrument-section__actions">{actions}</div> : null}
        </div>
      ) : null}
      <div className="instrument-section__body">{children}</div>
    </section>
  );
};

export interface InstrumentRowProps {
  leading?: React.ReactNode;
  primary: React.ReactNode;
  secondary?: React.ReactNode;
  trailing?: React.ReactNode;
  actions?: React.ReactNode;
  onClick?: React.MouseEventHandler<HTMLDivElement>;
  selected?: boolean;
  tone?: InstrumentTone;
  actionsVisible?: boolean;
  className?: string;
}

/**
 * Dense interactive row with leading slot, primary/secondary text, trailing metadata,
 * and hover/focus-within revealed micro-actions.
 */
export const InstrumentRow: React.FC<InstrumentRowProps> = ({
  leading,
  primary,
  secondary,
  trailing,
  actions,
  onClick,
  selected = false,
  tone = 'neutral',
  actionsVisible = false,
  className,
}) => {
  const interactive = typeof onClick === 'function';
  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!interactive) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onClick(e as unknown as React.MouseEvent<HTMLDivElement>);
    }
  };

  return (
    <div
      className={joinClasses(
        'instrument-row',
        interactive && 'instrument-row--interactive',
        className
      )}
      role={interactive ? 'button' : undefined}
      tabIndex={interactive ? 0 : undefined}
      data-selected={selected ? 'true' : undefined}
      data-tone={tone}
      data-actions-visible={actionsVisible ? 'true' : undefined}
      onClick={onClick}
      onKeyDown={interactive ? handleKeyDown : undefined}
    >
      {leading ? <span className="instrument-row__leading">{leading}</span> : null}
      <div className="instrument-row__content">
        <span className="instrument-row__primary">{primary}</span>
        {secondary ? <span className="instrument-row__secondary">{secondary}</span> : null}
      </div>
      {trailing ? <span className="instrument-row__trailing">{trailing}</span> : null}
      {actions ? <div className="instrument-row__actions">{actions}</div> : null}
    </div>
  );
};

export interface InstrumentEmptyProps {
  icon?: React.ReactNode;
  title: React.ReactNode;
  hint?: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
}

/**
 * Calm centered empty state with icon, title, hint, and optional single primary action.
 */
export const InstrumentEmpty: React.FC<InstrumentEmptyProps> = ({
  icon,
  title,
  hint,
  action,
  className,
}) => {
  return (
    <div className={joinClasses('instrument-empty', className)}>
      {icon ? (
        <span className="instrument-empty__icon" aria-hidden="true">
          {icon}
        </span>
      ) : null}
      <p className="instrument-empty__title">{title}</p>
      {hint ? <p className="instrument-empty__hint">{hint}</p> : null}
      {action ? <div className="instrument-empty__action">{action}</div> : null}
    </div>
  );
};
