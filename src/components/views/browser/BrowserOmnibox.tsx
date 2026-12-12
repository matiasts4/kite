import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Bookmark, Globe, Lock, RotateCw, Server, Star, TriangleAlert, X } from 'lucide-react';
import type { DiscoveredBrowserServer } from '../../../lib/ipc/browser';
import { useMessages } from '../../../lib/i18n';
import { browserMarketplacePanelsMessages } from '../../../lib/i18n/messages/browserMarketplacePanels';
import { useBrowserOverlayOcclusion } from '../../../lib/browserOcclusion';
import { rankOmniboxSuggestions, type OmniboxSuggestion } from './browserHistoryStore';

export interface BrowserOmniboxProps {
  addressInput: string;
  displayUrl: string;
  transportSecurity: 'secure' | 'local' | 'insecure';
  loading: boolean;
  busy?: boolean;
  workspaceId?: string | null;
  servers?: readonly DiscoveredBrowserServer[];
  isBookmarked: boolean;
  inputRef?: React.RefObject<HTMLInputElement>;
  onChangeAddress: (value: string) => void;
  onFocusAddress?: () => void;
  onBlurAddress?: () => void;
  onSubmitAddress: (url: string) => void;
  onCancelEdit?: () => void;
  onToggleBookmark: () => void;
  onReload: () => void;
  onStop?: () => void;
}

function SuggestionIcon({ kind }: { kind: OmniboxSuggestion['kind'] }) {
  if (kind === 'server') return <Server size={12} aria-hidden="true" />;
  if (kind === 'bookmark') return <Bookmark size={12} aria-hidden="true" />;
  return <Globe size={12} aria-hidden="true" />;
}

export const BrowserOmnibox: React.FC<BrowserOmniboxProps> = ({
  addressInput,
  displayUrl,
  transportSecurity,
  loading,
  busy = false,
  workspaceId,
  servers = [],
  isBookmarked,
  inputRef: externalInputRef,
  onChangeAddress,
  onFocusAddress,
  onBlurAddress,
  onSubmitAddress,
  onCancelEdit,
  onToggleBookmark,
  onReload,
  onStop,
}) => {
  const { t } = useMessages(browserMarketplacePanelsMessages);
  const internalInputRef = useRef<HTMLInputElement>(null);
  const inputRef = externalInputRef ?? internalInputRef;
  const containerRef = useRef<HTMLDivElement | null>(null);
  const dropdownRef = useRef<HTMLDivElement | null>(null);

  const [focused, setFocused] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);

  const suggestions = useMemo(
    () => (focused ? rankOmniboxSuggestions(addressInput, { workspaceId, servers, limit: 8 }) : []),
    [addressInput, focused, servers, workspaceId],
  );

  const showSuggestions = focused && suggestions.length > 0;
  useBrowserOverlayOcclusion(showSuggestions, 'browser-omnibox', {
    elementRef: dropdownRef,
    radius: 12,
  });

  useEffect(() => {
    setActiveIndex(-1);
  }, [addressInput, focused]);

  useEffect(() => {
    if (!focused) return undefined;
    const onPointerDown = (event: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setFocused(false);
      }
    };
    const onWindowBlur = () => {
      setFocused(false);
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('blur', onWindowBlur);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('blur', onWindowBlur);
    };
  }, [focused]);

  const handleSelectSuggestion = (item: OmniboxSuggestion) => {
    onChangeAddress(item.url);
    setFocused(false);
    setActiveIndex(-1);
    onSubmitAddress(item.url);
    inputRef.current?.blur();
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown' && suggestions.length > 0) {
      event.preventDefault();
      setActiveIndex((prev) => (prev + 1) % suggestions.length);
      return;
    }
    if (event.key === 'ArrowUp' && suggestions.length > 0) {
      event.preventDefault();
      setActiveIndex((prev) => (prev <= 0 ? suggestions.length - 1 : prev - 1));
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      if (activeIndex >= 0 && activeIndex < suggestions.length) {
        handleSelectSuggestion(suggestions[activeIndex]);
      } else {
        setFocused(false);
        onSubmitAddress(addressInput);
        inputRef.current?.blur();
      }
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      setFocused(false);
      setActiveIndex(-1);
      onCancelEdit?.();
      inputRef.current?.blur();
    }
  };

  const kindLabel = (kind: OmniboxSuggestion['kind']): string => {
    if (kind === 'server') return t('browserOmniboxKindServer');
    if (kind === 'bookmark') return t('browserOmniboxKindBookmark');
    return t('browserOmniboxKindHistory');
  };

  return (
    <div ref={containerRef} className="browser-omnibox">
      <div
        className={`browser-omnibox__field${focused ? ' browser-omnibox__field--focused' : ''}`}
      >
        <span
          className={`browser-omnibox__security browser-omnibox__security--${transportSecurity}`}
          title={transportSecurity}
          aria-hidden="true"
        >
          {transportSecurity === 'secure' ? (
            <Lock size={12} />
          ) : transportSecurity === 'insecure' ? (
            <TriangleAlert size={12} />
          ) : (
            <Globe size={12} />
          )}
        </span>

        <input
          ref={inputRef}
          id="browser-toolbar-address-app-browser"
          type="text"
          className="browser-omnibox__input"
          value={addressInput}
          placeholder={t('browserOmniboxPlaceholder')}
          aria-label={t('browserOmniboxPlaceholder')}
          aria-autocomplete="list"
          aria-expanded={showSuggestions}
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => onChangeAddress(e.target.value)}
          onFocus={(e) => {
            setFocused(true);
            onFocusAddress?.();
            e.currentTarget.select();
          }}
          onBlur={() => {
            setFocused(false);
            onBlurAddress?.();
          }}
          onKeyDown={handleKeyDown}
        />

        {displayUrl && displayUrl !== 'about:blank' && (
          <button
            type="button"
            className={`browser-omnibox__icon-btn${isBookmarked ? ' browser-omnibox__icon-btn--starred' : ''}`}
            data-testid="browser-omnibox-bookmark-btn"
            aria-label={isBookmarked ? t('browserOmniboxBookmarkRemove') : t('browserOmniboxBookmarkAdd')}
            title={isBookmarked ? t('browserOmniboxBookmarkRemove') : t('browserOmniboxBookmarkAdd')}
            aria-pressed={isBookmarked}
            onClick={onToggleBookmark}
          >
            <Star size={12} fill={isBookmarked ? 'currentColor' : 'none'} />
          </button>
        )}

        <button
          type="button"
          className="browser-omnibox__icon-btn"
          data-testid="browser-omnibox-reload-btn"
          aria-label={loading && onStop ? t('browserOmniboxStop') : t('browserOmniboxReload')}
          title={loading && onStop ? t('browserOmniboxStop') : t('browserOmniboxReload')}
          disabled={busy && !(loading && Boolean(onStop))}
          onClick={() => (loading && onStop ? onStop() : onReload())}
        >
          {loading && onStop ? <X size={12} /> : <RotateCw size={12} />}
        </button>

        {loading && (
          <span className="browser-omnibox__progress" aria-hidden="true">
            <span className="browser-omnibox__progress-bar" />
          </span>
        )}
      </div>

      {showSuggestions && (
        <div
          ref={dropdownRef}
          className="browser-omnibox__dropdown"
          role="listbox"
          aria-label={t('browserOmniboxSuggestionsAria')}
          data-testid="browser-omnibox-suggestions"
        >
          {suggestions.map((item, idx) => {
            const isSelected = idx === activeIndex;
            return (
              <button
                key={item.id}
                type="button"
                role="option"
                aria-selected={isSelected}
                className={`browser-omnibox__suggestion${isSelected ? ' browser-omnibox__suggestion--active' : ''}`}
                onMouseDown={(e) => {
                  e.preventDefault();
                  handleSelectSuggestion(item);
                }}
              >
                <span className="browser-omnibox__suggestion-icon">
                  <SuggestionIcon kind={item.kind} />
                </span>
                <span className="browser-omnibox__suggestion-text">
                  <span className="browser-omnibox__suggestion-title">{item.title}</span>
                  {item.subtitle && (
                    <span className="browser-omnibox__suggestion-sub">{item.subtitle}</span>
                  )}
                </span>
                <span className="browser-omnibox__suggestion-kind">{kindLabel(item.kind)}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};
