import React from 'react';
import {
  COMPUTED_STYLE_ALLOWLIST,
  formatReactSourceLabel,
  type DesignAnnotationEntry,
  type DesignModeState,
} from '../../lib/browserWorkbench/designGrabModel';
import './browser-design.css';

export interface DesignAnnotationTrayProps {
  entries: readonly DesignAnnotationEntry[];
  selectedIds: readonly string[];
  mode?: DesignModeState;
  onSelect: (id: string, shiftKey: boolean) => void;
  onRemove: (id: string) => void;
  onClear: () => void;
  onSendToChat: (selectedOnly: boolean) => void;
  maxCssPills?: number;
  className?: string;
  emptyMessage?: string;
}

const MODE_LABELS: Record<DesignModeState, string> = {
  idle: 'Idle [D]',
  grab: 'Grab [G]',
  annotate: 'Note [A]',
};

function getTopStylePills(
  styles: DesignAnnotationEntry['grab']['styles'],
  maxPills: number
): { visible: string[]; overflowCount: number } {
  const allPills = COMPUTED_STYLE_ALLOWLIST.flatMap((prop) => {
    const value = styles[prop];
    return value ? [`${prop}: ${value}`] : [];
  });
  const limit = Math.max(1, maxPills);
  return {
    visible: allPills.slice(0, limit),
    overflowCount: Math.max(0, allPills.length - limit),
  };
}

export const DesignAnnotationTray = React.forwardRef<HTMLElement, DesignAnnotationTrayProps>(
  function DesignAnnotationTray(
    {
      entries,
      selectedIds,
      mode = 'idle',
      onSelect,
      onRemove,
      onClear,
      onSendToChat,
      maxCssPills = 4,
      className,
      emptyMessage = 'Press G to grab an element or Shift+Click to multi-select.',
    },
    ref
  ) {
    const selectedSet = new Set(selectedIds);
    const validSelectedCount = entries.filter((entry) => selectedSet.has(entry.id)).length;
    const hasEntries = entries.length > 0;
    const sendSelectedOnly = validSelectedCount > 1;
    const ctaLabel = sendSelectedOnly
      ? `Send ${validSelectedCount} selected to chat`
      : 'Send annotations to chat';

    return (
      <section
        ref={ref}
        className={className ? `design-tray ${className}` : 'design-tray'}
        aria-label="Design annotations"
      >
        <header className="design-tray__header">
          <div className="design-tray__header-meta">
            <h3 className="design-tray__title">Annotations</h3>
            <span className="design-tray__mode-pill" data-mode={mode}>
              {MODE_LABELS[mode]}
            </span>
            <span className="design-tray__count-badge" aria-label={`${entries.length} annotations`}>
              {entries.length}
            </span>
            {validSelectedCount > 0 ? (
              <span className="design-tray__select-badge">
                {validSelectedCount} selected
              </span>
            ) : null}
          </div>

          <button
            type="button"
            className="design-tray__clear-btn"
            onClick={onClear}
            disabled={!hasEntries}
          >
            Clear
          </button>
        </header>

        {!hasEntries ? (
          <div className="design-tray__empty" role="status">
            {emptyMessage}
          </div>
        ) : (
          <ul className="design-tray__list" role="list">
            {entries.map((entry) => {
              const { grab } = entry;
              const isSelected = selectedSet.has(entry.id);
              const selectionOrder = isSelected ? selectedIds.indexOf(entry.id) + 1 : null;
              const sourceLabel = formatReactSourceLabel(grab.reactSource);
              const stylePills = getTopStylePills(grab.styles, maxCssPills);

              return (
                <li
                  key={entry.id}
                  className="design-tray__item"
                  data-selected={isSelected ? 'true' : 'false'}
                >
                  <div className="design-tray__item-row">
                    <button
                      type="button"
                      className="design-tray__select-btn"
                      data-intent={entry.intent}
                      data-selected={isSelected ? 'true' : 'false'}
                      aria-pressed={isSelected}
                      aria-label={`Select annotation ${entry.number} ${grab.selector}`}
                      onClick={(event) => onSelect(entry.id, event.shiftKey)}
                    >
                      {entry.number}
                    </button>

                    <div className="design-tray__item-main">
                      <div className="design-tray__selector-row">
                        <code className="design-tray__selector" title={grab.selector}>
                          {grab.selector}
                        </code>
                        <span className="design-tray__dims">
                          {grab.rect.width}x{grab.rect.height}
                        </span>
                      </div>

                      {grab.ariaName || grab.ariaRole ? (
                        <span className="design-tray__aria">
                          {grab.ariaRole ?? 'element'}: {grab.ariaName ?? grab.tag}
                        </span>
                      ) : null}
                    </div>

                    {grab.thumbnailDataUrl ? (
                      <div className="design-tray__thumb-wrap">
                        <img
                          className="design-tray__thumb"
                          src={grab.thumbnailDataUrl}
                          alt={`Cropped capture of ${grab.selector}`}
                        />
                      </div>
                    ) : null}

                    <button
                      type="button"
                      className="design-tray__delete-btn"
                      aria-label={`Remove annotation ${entry.number}`}
                      onClick={() => onRemove(entry.id)}
                    >
                      <svg
                        width="12"
                        height="12"
                        viewBox="0 0 12 12"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.5"
                        strokeLinecap="round"
                        aria-hidden="true"
                      >
                        <path d="M2.5 2.5l7 7M9.5 2.5l-7 7" />
                      </svg>
                    </button>
                  </div>

                  <div className="design-tray__pills">
                    {isSelected && selectionOrder !== null && selectionOrder > 0 ? (
                      <span className="design-tray__pill design-tray__pill--selected">
                        Sel #{selectionOrder}
                      </span>
                    ) : null}
                    {sourceLabel ? (
                      <span
                        className="design-tray__pill design-tray__pill--source"
                        title={grab.reactSource?.sourceFile}
                      >
                        {sourceLabel}
                      </span>
                    ) : null}
                    {stylePills.visible.map((pill) => (
                      <span key={pill} className="design-tray__pill">
                        {pill}
                      </span>
                    ))}
                    {stylePills.overflowCount > 0 ? (
                      <span className="design-tray__pill">+{stylePills.overflowCount} CSS</span>
                    ) : null}
                  </div>

                  {entry.note.trim() ? (
                    <p className="design-tray__note">{entry.note.trim()}</p>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}

        <footer className="design-tray__footer">
          <span className="design-tray__hint">Shift+Click multi-select · Esc exits</span>
          <button
            type="button"
            className="design-tray__send-btn"
            disabled={!hasEntries}
            onClick={() => onSendToChat(sendSelectedOnly)}
          >
            {ctaLabel}
          </button>
        </footer>
      </section>
    );
  }
);
