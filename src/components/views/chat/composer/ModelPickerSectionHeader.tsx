import React from 'react';
import { RefreshIcon } from '../ChatIcons';

export interface ModelPickerSectionHeaderProps {
  title: string;
  statusBadge?: string | null;
  statusKind?: string | null;
  vendor?: string | null;
  refreshLabel: string;
  isRefreshing?: boolean;
  /** Omit to hide the refresh icon. */
  onRefresh?: () => void;
}

/** Model picker section header: title, provider status/vendor, and a subtle icon-only re-sync. */
export const ModelPickerSectionHeader: React.FC<ModelPickerSectionHeaderProps> = ({
  title,
  statusBadge,
  statusKind,
  vendor,
  refreshLabel,
  isRefreshing = false,
  onRefresh,
}) => (
  <div className="kite-model-section-header">
    <span>{title}</span>
    <span className="inline-flex items-center gap-1.5">
      {statusBadge && (
        <span
          data-provider-status={statusKind ?? undefined}
          className={`kite-model-item-badge ${
            statusKind === 'missing-binary'
              ? 'kite-model-item-badge--exhausted'
              : 'kite-model-item-badge--low'
          }`}
        >
          {statusBadge}
        </span>
      )}
      {vendor && <span className="kite-model-section-vendor">{vendor}</span>}
      {onRefresh && (
        <button
          type="button"
          data-testid="model-picker-refresh"
          aria-label={refreshLabel}
          title={refreshLabel}
          aria-busy={isRefreshing || undefined}
          disabled={isRefreshing}
          onClick={onRefresh}
          className={`kite-model-refresh-btn${isRefreshing ? ' kite-model-refresh-btn--spinning' : ''}`}
        >
          <RefreshIcon size={12} />
        </button>
      )}
    </span>
  </div>
);
