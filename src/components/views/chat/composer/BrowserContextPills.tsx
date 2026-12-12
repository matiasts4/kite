import React, { useEffect, useState } from 'react';
import {
  Activity,
  Check,
  ChevronDown,
  Copy,
  MousePointerClick,
  Quote,
  Terminal,
  X,
} from 'lucide-react';
import {
  browserContextChipLabel,
  expandBrowserContextItem,
  type BrowserContextPayload,
} from '../browserContextChip';
import './browser-context-pills.css';

export interface BrowserContextPillsProps {
  items: readonly BrowserContextPayload[];
  variant: 'composer' | 'bubble';
  onRemove?: (index: number) => void;
}

function PillIcon({ item }: { item: BrowserContextPayload }) {
  if (item.kind === 'element') {
    return <MousePointerClick size={12} className="kite-browser-ctx__icon" aria-hidden="true" />;
  }
  if (item.kind === 'quote') {
    return <Quote size={12} className="kite-browser-ctx__icon" aria-hidden="true" />;
  }
  if (item.source === 'network') {
    return <Activity size={12} className="kite-browser-ctx__icon" aria-hidden="true" />;
  }
  return <Terminal size={12} className="kite-browser-ctx__icon" aria-hidden="true" />;
}

export const BrowserContextPills: React.FC<BrowserContextPillsProps> = ({
  items,
  variant,
  onRemove,
}) => {
  const [expandedIndex, setExpandedIndex] = useState<number | null>(null);
  const [copiedIndex, setCopiedIndex] = useState<number | null>(null);

  useEffect(() => {
    if (expandedIndex !== null && expandedIndex >= items.length) {
      setExpandedIndex(null);
    }
  }, [expandedIndex, items.length]);

  if (items.length === 0) return null;

  const activeItem = expandedIndex !== null ? items[expandedIndex] ?? null : null;
  const activeLabel = activeItem ? browserContextChipLabel(activeItem) : null;

  const handleCopy = (index: number, item: BrowserContextPayload) => {
    const markdown = expandBrowserContextItem(item);
    if (!markdown) return;
    navigator.clipboard?.writeText(markdown);
    setCopiedIndex(index);
    window.setTimeout(() => {
      setCopiedIndex((prev) => (prev === index ? null : prev));
    }, 1500);
  };

  return (
    <div
      className={`kite-browser-ctx kite-browser-ctx--${variant}`}
      data-testid={`browser-context-pills-${variant}`}
    >
      <div className="kite-browser-ctx__row" role="list" aria-label="Attached browser context">
        {items.map((item, index) => {
          const { category, detail, fullLabel } = browserContextChipLabel(item);
          const isExpanded = expandedIndex === index;
          return (
            <div
              key={`${item.kind}-${index}-${item.selector ?? item.url ?? item.text?.slice(0, 24) ?? ''}`}
              role="listitem"
              className={`kite-browser-ctx__pill-wrap${
                isExpanded ? ' kite-browser-ctx__pill-wrap--expanded' : ''
              }`}
              data-testid="browser-context-pill"
              data-kind={item.kind}
              data-expanded={isExpanded ? 'true' : 'false'}
            >
              <button
                type="button"
                className="kite-browser-ctx__pill"
                aria-expanded={isExpanded}
                title={fullLabel}
                data-testid="browser-context-pill-toggle"
                onClick={() => setExpandedIndex((prev) => (prev === index ? null : index))}
              >
                <PillIcon item={item} />
                <span className="kite-browser-ctx__category">{category}</span>
                <span className="kite-browser-ctx__sep" aria-hidden="true">
                  ·
                </span>
                <span className="kite-browser-ctx__detail">{detail}</span>
                <ChevronDown size={11} className="kite-browser-ctx__chevron" aria-hidden="true" />
              </button>
              {onRemove && (
                <button
                  type="button"
                  className="kite-browser-ctx__remove"
                  title="Remove browser context"
                  aria-label="Remove browser context"
                  data-testid="browser-context-pill-remove"
                  onClick={(event) => {
                    event.stopPropagation();
                    if (expandedIndex === index) {
                      setExpandedIndex(null);
                    } else if (expandedIndex !== null && expandedIndex > index) {
                      setExpandedIndex(expandedIndex - 1);
                    }
                    onRemove(index);
                  }}
                >
                  <X size={11} aria-hidden="true" />
                </button>
              )}
            </div>
          );
        })}
      </div>

      {activeItem && activeLabel && expandedIndex !== null && (
        <div
          className="kite-browser-ctx__card"
          role="region"
          aria-label={activeLabel.fullLabel}
          data-testid="browser-context-pill-detail"
        >
          <div className="kite-browser-ctx__card-head">
            <PillIcon item={activeItem} />
            <span className="kite-browser-ctx__card-title" title={activeLabel.fullLabel}>
              {activeItem.selector ||
                (activeItem.tag ? `<${activeItem.tag}>` : activeLabel.fullLabel)}
            </span>
            {activeItem.rect && activeItem.rect.width > 0 && activeItem.rect.height > 0 && (
              <span className="kite-browser-ctx__card-badge">
                {activeItem.rect.width}×{activeItem.rect.height}
              </span>
            )}
            <button
              type="button"
              className="kite-browser-ctx__action-btn"
              title="Copy browser context"
              aria-label="Copy browser context"
              onClick={() => handleCopy(expandedIndex, activeItem)}
            >
              {copiedIndex === expandedIndex ? <Check size={11} /> : <Copy size={11} />}
              <span>{copiedIndex === expandedIndex ? 'Copied' : 'Copy'}</span>
            </button>
            <button
              type="button"
              className="kite-browser-ctx__action-btn"
              title="Collapse details"
              aria-label="Collapse details"
              onClick={() => setExpandedIndex(null)}
            >
              <X size={11} />
            </button>
          </div>

          {activeItem.url && (
            <p className="kite-browser-ctx__url" title={activeItem.url}>
              {activeItem.url}
            </p>
          )}

          {activeItem.text && activeItem.kind !== 'diagnostic' && (
            <p className="kite-browser-ctx__text">{activeItem.text}</p>
          )}

          {activeItem.kind === 'diagnostic' && activeItem.text && (
            <pre className="kite-browser-ctx__code">
              <code>{activeItem.text}</code>
            </pre>
          )}

          {activeItem.outerHtml && (
            <pre className="kite-browser-ctx__code">
              <code>{activeItem.outerHtml}</code>
            </pre>
          )}
        </div>
      )}
    </div>
  );
};
