import React, { useState, useMemo, useId, useEffect, useDeferredValue } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import { surfaceMotion } from '../../motion/standard/surfaces';
import { springs, tweens } from '../../motion/standard/tokens';
import { BrandLogo } from '../ui/BrandLogo';
import {
  PROVIDER_LABELS,
  type ProviderQuotaStatus,
} from '../../lib/quota/types';
import { diagnoseProvider } from '../../lib/quota/providerState';
import { type ProviderCategory } from '../../lib/ipc/providers';
import {
  getProviderDescriptor,
  useProviderRegistry,
} from '../../lib/providers/providerRegistry';
import { type ProviderDetectedSession } from '../../lib/quota/sessionDetection';
import { getProviderConnectionMeta } from '../../lib/quota/connectionMethods';
import { XIcon } from '../views/settings/icons';
import { SettingsInlineSubview } from '../views/settings/settingsNavigation';
import { useBrowserOverlayOcclusion } from '../../lib/browserOcclusion';
import { translate, useMessages, type AppLocale } from '../../lib/i18n';
import { rightDockChromeMessages } from '../../lib/i18n/messages/rightDockChrome';

export interface AddProviderModalProps {
  isOpen: boolean;
  onClose: () => void;
  presentation?: 'modal' | 'inline';
  availableProviders: string[];
  quotas: Record<string, ProviderQuotaStatus>;
  detectedSessions?: Record<string, ProviderDetectedSession>;
  onAdd: (providerIds: string[]) => void;
}

function resolveProviderDesc(id: string, locale: AppLocale): string {
  const key = `providerDesc_${id}` as keyof typeof rightDockChromeMessages.en;
  if (key in rightDockChromeMessages.en) {
    return translate(rightDockChromeMessages, key, undefined, locale);
  }
  const desc = getProviderDescriptor(id);
  return (
    desc?.defaultSourceHint ||
    translate(rightDockChromeMessages, 'defaultProviderDesc', undefined, locale)
  );
}

const CATEGORY_FILTER_ORDER: ProviderCategory[] = ['cli_agent', 'api_inference', 'infra'];

function getCategoryLabel(category: ProviderCategory, locale: AppLocale): string {
  switch (category) {
    case 'cli_agent':
      return translate(rightDockChromeMessages, 'providerCategory_cli_agent', undefined, locale);
    case 'api_inference':
      return translate(rightDockChromeMessages, 'providerCategory_api_inference', undefined, locale);
    case 'infra':
      return translate(rightDockChromeMessages, 'providerCategory_infra', undefined, locale);
    case 'speech_media':
      return translate(rightDockChromeMessages, 'providerCategory_speech_media', undefined, locale);
  }
}

export const AddProviderModal: React.FC<AddProviderModalProps> = ({
  isOpen,
  onClose,
  presentation = 'modal',
  availableProviders,
  quotas,
  detectedSessions = {},
  onAdd,
}) => {
  const { locale, t } = useMessages(rightDockChromeMessages);
  useProviderRegistry();
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<'all' | ProviderCategory>('all');
  useBrowserOverlayOcclusion(isOpen && presentation === 'modal', 'add-provider');
  const titleId = useId();
  const descId = useId();

  useEffect(() => {
    if (isOpen) {
      setSelectedIds([]);
      setSearchQuery('');
      setCategoryFilter('all');
    }
  }, [isOpen]);

  const availableCategories = useMemo(() => {
    const present = new Set<ProviderCategory>();
    for (const id of availableProviders) {
      const cat = getProviderDescriptor(id)?.category;
      if (cat) present.add(cat);
    }
    return CATEGORY_FILTER_ORDER.filter((cat) => present.has(cat));
  }, [availableProviders]);

  const deferredSearchQuery = useDeferredValue(searchQuery);
  const filteredProviders = useMemo(() => {
    const q = deferredSearchQuery.trim().toLowerCase();
    return availableProviders.filter((id) => {
      const descObj = getProviderDescriptor(id);
      if (categoryFilter !== 'all' && descObj?.category !== categoryFilter) {
        return false;
      }
      if (!q) return true;
      const label = (descObj?.displayName || PROVIDER_LABELS[id] || id).toLowerCase();
      const vendor = (descObj?.vendor || '').toLowerCase();
      const desc = resolveProviderDesc(id, locale).toLowerCase();
      return id.toLowerCase().includes(q) || label.includes(q) || vendor.includes(q) || desc.includes(q);
    });
  }, [availableProviders, categoryFilter, deferredSearchQuery, locale]);

  const detectedCount = useMemo(() => {
    return filteredProviders.filter((id) => {
      const s = detectedSessions[id];
      if (s) return s.hasSession;
      const diag = diagnoseProvider(quotas[id]);
      return diag.state === 'ok' || diag.state === 'detected';
    }).length;
  }, [filteredProviders, detectedSessions, quotas]);

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const selectAll = () => {
    setSelectedIds([...filteredProviders]);
  };

  const selectDetectedOnly = () => {
    const detected = filteredProviders.filter((id) => {
      const s = detectedSessions[id];
      if (s) return s.hasSession;
      const diag = diagnoseProvider(quotas[id]);
      return diag.state === 'ok' || diag.state === 'detected';
    });
    setSelectedIds(detected);
  };

  const clearSelection = () => {
    setSelectedIds([]);
  };

  const handleConfirm = () => {
    if (selectedIds.length === 0) return;
    onAdd(selectedIds);
    onClose();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    }
  };

  useEffect(() => {
    if (!isOpen || presentation === 'inline') return;
    const handleWindowKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleWindowKey, true);
    return () => window.removeEventListener('keydown', handleWindowKey, true);
  }, [isOpen, onClose, presentation]);

  if (!isOpen) return null;

  const innerBody = (
    <>
      {/* Toolbar & Search */}
      <div className="qt-modal-toolbar">
          <div className="qt-modal-search-wrapper">
            <svg className="qt-modal-search-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <circle cx="11" cy="11" r="8" />
              <line x1="21" y1="21" x2="16.65" y2="16.65" />
            </svg>
            <input
              type="text"
              className="qt-modal-search-input"
              placeholder={t('searchProvidersPlaceholder')}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              autoFocus
            />
            {searchQuery ? (
              <button
                type="button"
                className="qt-modal-search-clear"
                onClick={() => setSearchQuery('')}
                aria-label={t('clearSearch')}
              >
                <XIcon size={13} />
              </button>
            ) : null}
          </div>

          <div className="qt-modal-quick-actions">
            {availableCategories.length > 1 ? (
              <div className="qt-category-pills" role="group" aria-label={t('providerCategoriesAria')}>
                <button
                  type="button"
                  className="qt-category-pill"
                  data-active={categoryFilter === 'all' ? '' : undefined}
                  onClick={() => setCategoryFilter('all')}
                >
                  {t('providerCategoryAll')}
                </button>
                {availableCategories.map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    className="qt-category-pill"
                    data-active={categoryFilter === cat ? '' : undefined}
                    onClick={() => setCategoryFilter(cat)}
                  >
                    {getCategoryLabel(cat, locale)}
                  </button>
                ))}
              </div>
            ) : null}
            <button
              type="button"
              className="qt-button qt-button--ghost"
              onClick={selectAll}
              disabled={filteredProviders.length === 0}
            >
              {t('selectAllCount', { count: filteredProviders.length })}
            </button>
            <button
              type="button"
              className="qt-button qt-button--ghost"
              onClick={selectDetectedOnly}
              disabled={detectedCount === 0}
            >
              {detectedCount > 0
                ? t('detectedSessionOnlyCount', { count: detectedCount })
                : t('detectedSessionOnly')}
            </button>
            {selectedIds.length > 0 ? (
              <button
                type="button"
                className="qt-button qt-button--ghost"
                onClick={clearSelection}
              >
                {t('deselectAll')}
              </button>
            ) : null}
          </div>
        </div>

        {/* Body / Provider Grid */}
        <div className="qt-modal-body">
          {filteredProviders.length === 0 ? (
            <div className="qt-empty" style={{ margin: '20px 0' }}>
              <strong>
                {availableProviders.length === 0
                  ? t('allProvidersAddedTitle')
                  : t('noProvidersMatchTitle')}
              </strong>
              <span>
                {availableProviders.length === 0
                  ? t('allProvidersAddedDesc')
                  : t('noProvidersMatchDesc')}
              </span>
            </div>
          ) : (
            <div className="qt-provider-cards-grid">
              {filteredProviders.map((id) => {
                const isSelected = selectedIds.includes(id);
                const s = detectedSessions[id];
                const diag = diagnoseProvider(quotas[id]);
                const descriptor = getProviderDescriptor(id);
                const metaMethod = getProviderConnectionMeta(id);
                const label = descriptor?.displayName || PROVIDER_LABELS[id] || id;
                const vendor = descriptor?.vendor || t('vendorAiFallback');

                const tone = s
                  ? s.statusTone
                  : diag.state === 'ok' || diag.state === 'detected'
                  ? 'ok'
                  : diag.state === 'not_installed'
                  ? 'idle'
                  : 'warn';

                const statusLabel = s
                  ? s.statusLabel
                  : diag.state === 'ok' || diag.state === 'detected'
                  ? t('detectedSessionLabel')
                  : diag.state === 'not_installed'
                  ? t('connectCliApiKey')
                  : t('attentionRequired');

                const accountHint = s?.email || s?.accountLabel || s?.terminalTitle;

                return (
                  <div
                    key={id}
                    className="qt-provider-pick-card"
                    data-selected={isSelected ? '' : undefined}
                    data-detected={s?.hasSession ? 'true' : undefined}
                    onClick={() => toggleSelect(id)}
                  >
                    <div className="qt-provider-pick-card__checkbox">
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={() => {}} // Controlled via card click
                        aria-label={t('selectProviderAria', { label })}
                        tabIndex={-1}
                      />
                    </div>

                    <div className="qt-provider-pick-card__logo-tile">
                      <BrandLogo engine={id} size={26} />
                    </div>

                    <div className="qt-provider-pick-card__info">
                      <div className="qt-provider-pick-card__title-row">
                        <span className="qt-provider-pick-card__name">{label}</span>
                        <span className="qt-provider-pick-card__vendor">{vendor}</span>
                      </div>
                      <p className="qt-provider-pick-card__desc">
                        {resolveProviderDesc(id, locale)}
                      </p>
                      <div className="qt-provider-pick-card__status-row">
                        <span className="qt-chip" data-tone={tone}>
                          <span className="qt-status-dot" data-tone={tone} />
                          {statusLabel}
                        </span>
                        {accountHint ? (
                          <span className="qt-provider-pick-card__account-detail" title={accountHint}>
                            {accountHint}
                          </span>
                        ) : (
                          <div className="qt-provider-pick-card__methods-tags" title={t('availableMethodsTitle')}>
                            {metaMethod?.supportsCli ? <span className="qt-method-tag">CLI</span> : null}
                            {metaMethod?.supportsApiKey ? <span className="qt-method-tag">{t('apiKeyTag')}</span> : null}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Footer */}
        <footer className="qt-modal-footer">
          <div className="qt-modal-footer__count">
            {selectedIds.length > 0 ? (
              <span>
                {selectedIds.length === 1
                  ? t('providersSelectedOne')
                  : t('providersSelectedMany', { count: selectedIds.length })}
              </span>
            ) : (
              <span className="qt-hint">{t('selectAtLeastOneProvider')}</span>
            )}
          </div>
          <div className="qt-modal-footer__actions">
            <button
              type="button"
              className="qt-button"
              onClick={onClose}
            >
              {t('cancel')}
            </button>
            <button
              type="button"
              className="qt-button qt-button--primary"
              disabled={selectedIds.length === 0}
              onClick={handleConfirm}
            >
              {selectedIds.length === 1
                ? t('addProvidersButtonOne')
                : selectedIds.length > 1
                  ? t('addProvidersButtonMany', { count: selectedIds.length })
                  : t('addProvidersButtonEmpty')}
            </button>
          </div>
        </footer>
    </>
  );

  if (presentation === 'inline') {
    return (
      <SettingsInlineSubview
        title={t('addAiProvidersTitle')}
        subtitle={t('addAiProvidersDesc')}
        testId="add-provider-inline-view"
      >
        <div className="qt-inline-panel">{innerBody}</div>
      </SettingsInlineSubview>
    );
  }

  const content = (
    <motion.div
      key="add-provider-scrim"
      {...surfaceMotion('scrim')}
      transition={tweens.overlay}
      className="qt-modal-scrim"
      onClick={(e) => {
        e.stopPropagation();
        onClose();
      }}
      onKeyDown={handleKeyDown}
      tabIndex={-1}
    >
      <motion.div
        key="add-provider-dialog"
        {...surfaceMotion('dialog')}
        transition={springs.dialog}
        className="qt-modal-container"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descId}
      >
        {/* Header */}
        <header className="qt-modal-header">
          <div className="qt-modal-header__brand">
            <span className="qt-modal-icon-badge" aria-hidden="true">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <line x1="12" y1="5" x2="12" y2="19" />
                <line x1="5" y1="12" x2="19" y2="12" />
              </svg>
            </span>
            <div>
              <h2 id={titleId} className="qt-modal-title">
                {t('addAiProvidersTitle')}
              </h2>
              <p id={descId} className="qt-modal-desc">
                {t('addAiProvidersDesc')}
              </p>
            </div>
          </div>
          <button
            type="button"
            className="qt-modal-close"
            onClick={onClose}
            aria-label={t('close')}
          >
            <XIcon size={14} />
          </button>
        </header>
        {innerBody}
      </motion.div>
    </motion.div>
  );

  if (typeof document === 'undefined') return null;

  return createPortal(
    <AnimatePresence>{isOpen ? content : null}</AnimatePresence>,
    document.querySelector('.app-frame--scaled') ?? document.body
  );
};
