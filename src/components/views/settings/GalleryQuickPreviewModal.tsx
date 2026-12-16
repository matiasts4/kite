import React, { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { ArrowDownToLine, Check, ChevronLeft, ChevronRight, Eye, LayoutTemplate, X } from 'lucide-react';
import { useMessages } from '../../../lib/i18n';
import { settingsCustomizationMessages } from '../../../lib/i18n/messages/settingsCustomization';
import type { ModCatalogEntryDto } from '../../../lib/ipc/modCatalog';
import type { TemplateCatalogEntryDto } from '../../../lib/ipc/templateCatalog';
import type { KiteTemplateManifest } from '../../../lib/templates/templateSchema';
import {
  GalleryLayoutPreviewStage,
  type LayoutQuickPreviewItem,
} from './GalleryLayoutPreviewStage';
import {
  GalleryModPreviewStage,
  type ModQuickPreviewItem,
} from './GalleryModPreviewStage';
import { GalleryDetailInspector } from './GalleryDetailInspector';
import type {
  LayoutApplyOptIns,
  SelectedLayoutScope,
  WorkspaceContextInfo,
} from './TemplateMarketplaceCards';
import { ModGlyph, getModCategoryLabel } from './ModGalleryCards';
import './gallery-quick-preview.css';
import './gallery-real-preview.css';

export type { LayoutQuickPreviewItem, ModQuickPreviewItem };
export type GalleryQuickPreviewItem = ModQuickPreviewItem | LayoutQuickPreviewItem;

export interface GalleryQuickPreviewModalProps {
  isOpen: boolean;
  items: readonly GalleryQuickPreviewItem[];
  activeIndex: number;
  activeTemplate: KiteTemplateManifest;
  busyPackId: string | null;
  onClose: () => void;
  onSelectIndex: (nextIndex: number) => void;
  onInstallMod?: (entry: ModCatalogEntryDto, enableAfter: boolean) => void;
  onToggleMod?: (id: string) => void;
  onUninstallMod?: (id: string) => void;
  onInstallLayout?: (entry: TemplateCatalogEntryDto, previewAfter: boolean) => void;
  onApplyLayout?: (id: string, optIns?: LayoutApplyOptIns) => void;
  onUninstallLayout?: (id: string) => void;
  onPreviewLayoutLive?: (id: string, name: string) => void;
  manifestById?: Map<string, KiteTemplateManifest>;
  selectedScope?: SelectedLayoutScope;
  onSelectScope?: (scope: SelectedLayoutScope) => void;
  workspaceContext?: WorkspaceContextInfo;
  getLayoutOptIns?: (layoutId: string) => LayoutApplyOptIns;
  onChangeLayoutOptIns?: (layoutId: string, next: LayoutApplyOptIns) => void;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return target.isContentEditable;
}

export const GalleryQuickPreviewModal: React.FC<GalleryQuickPreviewModalProps> = ({
  isOpen,
  items,
  activeIndex,
  activeTemplate,
  busyPackId,
  onClose,
  onSelectIndex,
  onInstallMod,
  onToggleMod,
  onUninstallMod,
  onInstallLayout,
  onApplyLayout,
  onUninstallLayout,
  onPreviewLayoutLive,
  manifestById,
  selectedScope,
  onSelectScope,
  workspaceContext,
  getLayoutOptIns,
  onChangeLayoutOptIns,
}) => {
  const { locale, t } = useMessages(settingsCustomizationMessages);
  const safeIndex = items.length > 0 ? Math.max(0, Math.min(activeIndex, items.length - 1)) : 0;
  const currentItem = isOpen && items.length > 0 ? items[safeIndex] : null;
  const hasPrev = safeIndex > 0;
  const hasNext = safeIndex < items.length - 1;

  useEffect(() => {
    if (!isOpen || !currentItem || typeof window === 'undefined') return undefined;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        onClose();
        return;
      }
      if (isEditableTarget(event.target)) return;
      if (event.key === 'ArrowLeft' && hasPrev) {
        event.preventDefault();
        event.stopPropagation();
        onSelectIndex(safeIndex - 1);
      } else if (event.key === 'ArrowRight' && hasNext) {
        event.preventDefault();
        event.stopPropagation();
        onSelectIndex(safeIndex + 1);
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [isOpen, currentItem, hasPrev, hasNext, safeIndex, onClose, onSelectIndex]);

  if (!isOpen || !currentItem || typeof document === 'undefined') {
    return null;
  }

  const isBusy = busyPackId === currentItem.id;
  const titleId = `gqp-title-${currentItem.id}`;
  const displayName =
    currentItem.kind === 'layout' && currentItem.isDefault
      ? t('defaultLayoutName')
      : currentItem.name;
  const displaySize =
    currentItem.sizeLabel === '0 B extra' ? t('zeroExtraBytes') : currentItem.sizeLabel;

  const statusBadge =
    currentItem.kind === 'mod'
      ? currentItem.isOfficial
        ? t('officialBadge')
        : currentItem.isEnabled
          ? t('activeBadge')
          : currentItem.isInstalled
            ? t('installedBadge')
            : t('galleryBadge')
      : currentItem.isActive
        ? t('activeBadge')
        : currentItem.isInstalled
          ? t('installedBadge')
          : t('galleryBadge');

  const subtitle =
    currentItem.kind === 'mod'
      ? `${getModCategoryLabel(currentItem.category, locale)} · ${displaySize}`
      : t('structuralLayoutSubtitle', { size: displaySize });

  const footerNote =
    currentItem.kind === 'mod'
      ? currentItem.isInstalled && !currentItem.hasUpdate
        ? currentItem.isEnabled
          ? t('footerModEnabled')
          : t('footerModInstalled')
        : t('footerModPreview')
      : currentItem.isInstalled && !currentItem.hasUpdate
        ? currentItem.isActive
          ? t('footerLayoutActive')
          : t('footerLayoutInstalled')
        : t('footerLayoutPreview');

  const content = (
    <div
      className="gqp-backdrop"
      data-testid="gallery-quick-preview-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        aria-labelledby={titleId}
        aria-modal="true"
        className="gqp-dialog"
        data-escape-layer="nested"
        data-preview-item-id={currentItem.id}
        data-preview-kind={currentItem.kind}
        data-testid="gallery-quick-preview-modal"
        role="dialog"
      >
        <header className="gqp-header">
          <div className="gqp-header__identity">
            <div className="gqp-header__icon">
              {currentItem.kind === 'mod' ? (
                <ModGlyph iconName={currentItem.iconName} modId={currentItem.id} />
              ) : (
                <LayoutTemplate aria-hidden="true" size={16} />
              )}
            </div>
            <div className="gqp-header__titles">
              <span className="gqp-breadcrumb">
                {currentItem.kind === 'mod' ? 'mods / kite' : 'layouts / kite'}
              </span>
              <div className="gqp-header__title-row">
                <h2 className="gqp-header__title" id={titleId}>
                  {displayName}
                </h2>
                <span className="gqp-header__version">v{currentItem.version}</span>
                <span className="gqp-header__badge">{statusBadge}</span>
              </div>
              <p className="gqp-header__sub">{subtitle}</p>
            </div>
          </div>

          <div className="gqp-header__controls">
            <div className="gqp-stepper">
              <button
                aria-label={t('prevItemAria')}
                className="gqp-stepper__btn"
                data-testid="gallery-preview-prev"
                disabled={!hasPrev}
                onClick={() => onSelectIndex(safeIndex - 1)}
                type="button"
              >
                <ChevronLeft aria-hidden="true" size={15} />
              </button>
              <span className="gqp-stepper__counter" data-testid="gallery-preview-counter">
                {`${safeIndex + 1} / ${items.length}`}
              </span>
              <button
                aria-label={t('nextItemAria')}
                className="gqp-stepper__btn"
                data-testid="gallery-preview-next"
                disabled={!hasNext}
                onClick={() => onSelectIndex(safeIndex + 1)}
                type="button"
              >
                <ChevronRight aria-hidden="true" size={15} />
              </button>
            </div>

            <button
              aria-label={t('closeQuickPreviewAria')}
              className="gqp-close-btn"
              data-testid="gallery-preview-close"
              onClick={onClose}
              type="button"
            >
              <X aria-hidden="true" size={15} />
            </button>
          </div>
        </header>

        <div className="gqp-body">
          {currentItem.kind === 'mod' ? (
            <GalleryModPreviewStage item={currentItem} />
          ) : (
            <GalleryLayoutPreviewStage activeTemplate={activeTemplate} item={currentItem} />
          )}
          <GalleryDetailInspector
            busy={isBusy}
            item={currentItem}
            layoutOptIns={
              currentItem.kind === 'layout' && getLayoutOptIns
                ? getLayoutOptIns(currentItem.id)
                : undefined
            }
            manifestById={manifestById}
            onChangeLayoutOptIns={
              currentItem.kind === 'layout' && onChangeLayoutOptIns
                ? (next) => onChangeLayoutOptIns(currentItem.id, next)
                : undefined
            }
            onSelectScope={onSelectScope}
            onUninstallLayout={onUninstallLayout}
            onUninstallMod={onUninstallMod}
            selectedScope={selectedScope}
            workspaceContext={workspaceContext}
          />
        </div>

        <footer className="gqp-footer">
          <span className="gqp-footer__note">{footerNote}</span>

          <div className="gqp-footer__actions">
            {currentItem.kind === 'mod' ? (
              !currentItem.isInstalled || currentItem.hasUpdate ? (
                currentItem.catalogEntry && onInstallMod ? (
                  <>
                    <button
                      className="secondary-button gqp-action-btn"
                      data-testid="gallery-preview-action-install"
                      disabled={isBusy}
                      onClick={() => onInstallMod(currentItem.catalogEntry!, false)}
                      type="button"
                    >
                      <ArrowDownToLine aria-hidden="true" size={13} />
                      <span>
                        {isBusy
                          ? t('installingBtn')
                          : currentItem.hasUpdate
                            ? t('updateBtn')
                            : t('installBtn')}
                      </span>
                    </button>
                    <button
                      className="primary-button gqp-action-btn"
                      data-testid="gallery-preview-action-install-enable"
                      disabled={isBusy}
                      onClick={() => onInstallMod(currentItem.catalogEntry!, true)}
                      type="button"
                    >
                      <span>{t('installEnableBtn')}</span>
                    </button>
                  </>
                ) : null
              ) : onToggleMod ? (
                <button
                  aria-pressed={currentItem.isEnabled}
                  className={`${currentItem.isEnabled ? 'secondary-button' : 'primary-button'} gqp-action-btn`}
                  data-testid="gallery-preview-action-toggle"
                  disabled={isBusy}
                  onClick={() => onToggleMod(currentItem.id)}
                  type="button"
                >
                  {currentItem.isEnabled && <Check aria-hidden="true" size={13} />}
                  <span>{currentItem.isEnabled ? t('disableBtn') : t('enableBtn')}</span>
                </button>
              ) : null
            ) : !currentItem.isInstalled || currentItem.hasUpdate ? (
              currentItem.catalogEntry && onInstallLayout ? (
                <>
                  <button
                    className="secondary-button gqp-action-btn"
                    data-testid="gallery-preview-action-download-preview"
                    disabled={isBusy}
                    onClick={() => {
                      onInstallLayout(currentItem.catalogEntry!, true);
                      onClose();
                    }}
                    type="button"
                  >
                    <Eye aria-hidden="true" size={13} />
                    <span>{t('downloadPreviewBtn')}</span>
                  </button>
                  <button
                    className="primary-button gqp-action-btn"
                    data-testid="gallery-preview-action-download"
                    disabled={isBusy}
                    onClick={() => onInstallLayout(currentItem.catalogEntry!, false)}
                    type="button"
                  >
                    <ArrowDownToLine aria-hidden="true" size={13} />
                    <span>
                      {isBusy
                        ? t('downloadingBtn')
                        : currentItem.hasUpdate
                          ? t('updateBtn')
                          : t('downloadBtn')}
                    </span>
                  </button>
                </>
              ) : null
            ) : (
              <>
                {!currentItem.isDefault && onPreviewLayoutLive && (
                  <button
                    className="secondary-button gqp-action-btn"
                    data-testid="gallery-preview-action-live-preview"
                    disabled={isBusy}
                    onClick={() => {
                      onPreviewLayoutLive(currentItem.id, currentItem.name);
                      onClose();
                    }}
                    type="button"
                  >
                    <Eye aria-hidden="true" size={13} />
                    <span>{t('livePreviewBtn')}</span>
                  </button>
                )}
                {onApplyLayout && (
                  <button
                    className="primary-button gqp-action-btn"
                    data-testid="gallery-preview-action-apply"
                    disabled={currentItem.isActive || isBusy}
                    onClick={() =>
                      onApplyLayout(
                        currentItem.id,
                        getLayoutOptIns ? getLayoutOptIns(currentItem.id) : undefined
                      )
                    }
                    type="button"
                  >
                    {currentItem.isActive && <Check aria-hidden="true" size={13} />}
                    <span>{currentItem.isActive ? t('activeBadge') : t('applyBtn')}</span>
                  </button>
                )}
              </>
            )}
          </div>
        </footer>
      </div>
    </div>
  );

  return createPortal(content, document.body);
};
