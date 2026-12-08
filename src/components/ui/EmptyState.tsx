import React from 'react';
import { useMessages } from '../../lib/i18n';
import { modsSecondaryAndArgosUiMessages } from '../../lib/i18n/messages/modsSecondaryAndArgosUi';
import './primitives.css';

export type EmptyStateTone = 'neutral' | 'error';

export interface EmptyStateProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'title'> {
  icon?: React.ReactNode;
  title?: React.ReactNode;
  description?: React.ReactNode;
  action?: React.ReactNode;
  tone?: EmptyStateTone;
}

export const EmptyState = React.forwardRef<HTMLDivElement, EmptyStateProps>(
  function EmptyState(
    { icon, title, description, action, tone = 'neutral', className = '', ...rest },
    ref
  ) {
    const { t } = useMessages(modsSecondaryAndArgosUiMessages);
    const resolvedTitle = title ?? t('emptyStateDefaultTitle');
    const classes = [
      'kite-empty',
      tone === 'error' ? 'kite-empty--error' : '',
      className,
    ]
      .filter(Boolean)
      .join(' ');

    return (
      <div
        ref={ref}
        role={tone === 'error' ? 'alert' : undefined}
        className={classes}
        {...rest}
      >
        {icon && <div className="kite-empty__icon">{icon}</div>}
        <h3 className="kite-empty__title">{resolvedTitle}</h3>
        {description && <p className="kite-empty__description">{description}</p>}
        {action && <div className="kite-empty__action">{action}</div>}
      </div>
    );
  }
);
