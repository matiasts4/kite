import React, { useId, useState } from 'react';
import { Icon } from './Icon';
import './primitives.css';

export type PanelSurfaceTier = 'island' | 'nested' | 'elevated';
export type PanelDensity = 'compact' | 'comfortable' | 'spacious';
export type PanelToolbarAlign = 'start' | 'between' | 'end';
export type PanelToolbarSize = 'sm' | 'md';
export type PanelCardSurface = 'nested' | 'elevated';
export type PanelCardPadding = 'none' | 'sm' | 'md';

export interface PanelShellProps extends React.HTMLAttributes<HTMLDivElement> {
  surface?: PanelSurfaceTier;
  density?: PanelDensity;
  template?: string;
  padded?: boolean;
}

/**
 * Outer composable shell for workspace and dock panels.
 * Consumes 4-tier glass surface tokens and template density custom properties.
 */
export const PanelShell = React.forwardRef<HTMLDivElement, PanelShellProps>(
  function PanelShell(
    {
      surface = 'island',
      density,
      template,
      padded = true,
      className = '',
      children,
      ...rest
    },
    ref
  ) {
    const classes = [
      'ui-panel-shell',
      `ui-panel-shell--${surface}`,
      padded ? '' : 'ui-panel-shell--flush',
      className,
    ]
      .filter(Boolean)
      .join(' ');

    return (
      <div
        ref={ref}
        data-surface={surface}
        data-density={density}
        data-layout-template={template}
        className={classes}
        {...rest}
      >
        {children}
      </div>
    );
  }
);

export interface PanelHeaderProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'title'> {
  title?: React.ReactNode;
  subtitle?: React.ReactNode;
  icon?: React.ReactNode;
  actions?: React.ReactNode;
  sticky?: boolean;
  compact?: boolean;
}

/**
 * Standard panel header band with optional leading icon, title/subtitle stack, and trailing actions.
 */
export const PanelHeader = React.forwardRef<HTMLDivElement, PanelHeaderProps>(
  function PanelHeader(
    {
      title,
      subtitle,
      icon,
      actions,
      sticky = false,
      compact = false,
      className = '',
      children,
      ...rest
    },
    ref
  ) {
    const classes = [
      'ui-panel-header',
      sticky ? 'ui-panel-header--sticky' : '',
      compact ? 'ui-panel-header--compact' : '',
      className,
    ]
      .filter(Boolean)
      .join(' ');

    const hasStructuredHeading = Boolean(icon || title || subtitle);

    return (
      <div ref={ref} className={classes} {...rest}>
        {hasStructuredHeading && (
          <div className="ui-panel-header__leading">
            {icon && <span className="ui-panel-header__icon">{icon}</span>}
            {(title || subtitle) && (
              <div className="ui-panel-header__titles">
                {title && <div className="ui-panel-header__title">{title}</div>}
                {subtitle && <div className="ui-panel-header__subtitle">{subtitle}</div>}
              </div>
            )}
          </div>
        )}
        {children}
        {actions && <div className="ui-panel-header__actions">{actions}</div>}
      </div>
    );
  }
);

export interface PanelToolbarProps extends React.HTMLAttributes<HTMLDivElement> {
  align?: PanelToolbarAlign;
  wrap?: boolean;
  size?: PanelToolbarSize;
}

/**
 * Compact control strip aligned to Kite's 3-tier control height tokens.
 */
export const PanelToolbar = React.forwardRef<HTMLDivElement, PanelToolbarProps>(
  function PanelToolbar(
    {
      align = 'between',
      wrap = true,
      size = 'sm',
      role = 'toolbar',
      className = '',
      children,
      ...rest
    },
    ref
  ) {
    const classes = [
      'ui-panel-toolbar',
      `ui-panel-toolbar--align-${align}`,
      `ui-panel-toolbar--${size}`,
      wrap ? '' : 'ui-panel-toolbar--nowrap',
      className,
    ]
      .filter(Boolean)
      .join(' ');

    return (
      <div ref={ref} role={role} className={classes} {...rest}>
        {children}
      </div>
    );
  }
);

export interface PanelSectionProps extends Omit<React.HTMLAttributes<HTMLElement>, 'title'> {
  title?: React.ReactNode;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  collapsible?: boolean;
  defaultCollapsed?: boolean;
  collapsed?: boolean;
  onCollapsedChange?: (collapsed: boolean) => void;
}

/**
 * Logical panel section with optional header, actions, and controlled/uncontrolled collapse.
 */
export const PanelSection = React.forwardRef<HTMLElement, PanelSectionProps>(
  function PanelSection(
    {
      title,
      description,
      actions,
      collapsible = false,
      defaultCollapsed = false,
      collapsed: controlledCollapsed,
      onCollapsedChange,
      className = '',
      children,
      ...rest
    },
    ref
  ) {
    const bodyId = useId();
    const [uncontrolledCollapsed, setUncontrolledCollapsed] = useState(defaultCollapsed);
    const isControlled = controlledCollapsed !== undefined;
    const isCollapsible = collapsible || isControlled;
    const isCollapsed = isControlled ? controlledCollapsed : uncontrolledCollapsed;

    const handleToggle = () => {
      const next = !isCollapsed;
      if (!isControlled) {
        setUncontrolledCollapsed(next);
      }
      onCollapsedChange?.(next);
    };

    const classes = [
      'ui-panel-section',
      isCollapsed ? 'ui-panel-section--collapsed' : '',
      className,
    ]
      .filter(Boolean)
      .join(' ');

    return (
      <section ref={ref} className={classes} {...rest}>
        {(title || description || actions || isCollapsible) && (
          <div className="ui-panel-section__header">
            <div className="ui-panel-section__heading">
              {isCollapsible ? (
                <button
                  type="button"
                  className="ui-panel-section__toggle"
                  aria-expanded={!isCollapsed}
                  aria-controls={bodyId}
                  onClick={handleToggle}
                >
                  <Icon
                    name={isCollapsed ? 'chevron-right' : 'chevron-down'}
                    size="xs"
                    className="ui-panel-section__chevron"
                  />
                  {title && <span className="ui-panel-section__title">{title}</span>}
                </button>
              ) : (
                title && <div className="ui-panel-section__title">{title}</div>
              )}
              {description && <p className="ui-panel-section__description">{description}</p>}
            </div>
            {actions && <div className="ui-panel-section__actions">{actions}</div>}
          </div>
        )}
        {!isCollapsed && (
          <div id={bodyId} className="ui-panel-section__body">
            {children}
          </div>
        )}
      </section>
    );
  }
);

export interface PanelCardProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'title'> {
  interactive?: boolean;
  selected?: boolean;
  surface?: PanelCardSurface;
  padding?: PanelCardPadding;
  title?: React.ReactNode;
  subtitle?: React.ReactNode;
  actions?: React.ReactNode;
  footer?: React.ReactNode;
}

/**
 * Token-driven panel card surface supporting nested/elevated glass tiers and interactive states.
 */
export const PanelCard = React.forwardRef<HTMLDivElement, PanelCardProps>(
  function PanelCard(
    {
      interactive = false,
      selected = false,
      surface = 'elevated',
      padding = 'sm',
      title,
      subtitle,
      actions,
      footer,
      className = '',
      children,
      ...rest
    },
    ref
  ) {
    const classes = [
      'ui-panel-card',
      `ui-panel-card--${surface}`,
      `ui-panel-card--pad-${padding}`,
      interactive ? 'ui-panel-card--interactive' : '',
      selected ? 'ui-panel-card--selected' : '',
      className,
    ]
      .filter(Boolean)
      .join(' ');

    const hasHeader = Boolean(title || subtitle || actions);

    return (
      <div
        ref={ref}
        data-surface={surface}
        data-interactive={interactive ? 'true' : undefined}
        data-selected={selected ? 'true' : undefined}
        className={classes}
        {...rest}
      >
        {hasHeader && (
          <div className="ui-panel-card__header">
            <div className="ui-panel-card__titles">
              {title && <div className="ui-panel-card__title">{title}</div>}
              {subtitle && <div className="ui-panel-card__subtitle">{subtitle}</div>}
            </div>
            {actions && <div className="ui-panel-card__actions">{actions}</div>}
          </div>
        )}
        {children !== undefined && <div className="ui-panel-card__body">{children}</div>}
        {footer && <div className="ui-panel-card__footer">{footer}</div>}
      </div>
    );
  }
);
