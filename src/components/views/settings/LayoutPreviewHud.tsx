import React from 'react';
import { useMessages } from '../../../lib/i18n';
import { settingsCustomizationMessages } from '../../../lib/i18n/messages/settingsCustomization';
import { CheckIcon, RotateCcwIcon } from './icons';
import './layout-preview-hud.css';

export const SETTINGS_PREVIEW_HUD_EVENT = 'kite:settings-preview-hud';

export interface SettingsPreviewHudDetail {
  active: boolean;
  layoutId?: string;
  layoutName?: string;
  onConfirm?: () => void | Promise<void>;
  onRevert?: () => void;
}

export function dispatchSettingsPreviewHud(detail: SettingsPreviewHudDetail): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent<SettingsPreviewHudDetail>(SETTINGS_PREVIEW_HUD_EVENT, { detail })
  );
}

export interface LayoutPreviewHudProps {
  active: boolean;
  layoutId?: string;
  layoutName?: string;
  busy?: boolean;
  onConfirm: () => void;
  onReturnToGallery: () => void;
  onRevert: () => void;
}

export const LayoutPreviewHud: React.FC<LayoutPreviewHudProps> = ({
  active,
  layoutId,
  layoutName,
  busy = false,
  onConfirm,
  onReturnToGallery,
  onRevert,
}) => {
  const { t } = useMessages(settingsCustomizationMessages);

  if (!active) return null;

  const displayName = layoutName?.trim() || layoutId || t('previewHudFallbackName');

  return (
    <div
      aria-label={t('previewHudRegionAria')}
      className="layout-preview-hud"
      data-layout-id={layoutId ?? ''}
      data-testid="layout-preview-hud"
      role="region"
    >
      <div className="layout-preview-hud__identity">
        <span aria-hidden="true" className="layout-preview-hud__dot" />
        <span className="layout-preview-hud__prefix">{t('previewHudPrefix')}</span>
        <strong className="layout-preview-hud__name">{displayName}</strong>
      </div>

      <span aria-hidden="true" className="layout-preview-hud__sep" />

      <div className="layout-preview-hud__actions">
        <button
          className="primary-button layout-preview-hud__btn"
          data-testid="preview-hud-confirm"
          disabled={busy}
          onClick={onConfirm}
          type="button"
        >
          <CheckIcon aria-hidden="true" size={12} />
          <span>{t('previewHudConfirm')}</span>
        </button>

        <button
          className="secondary-button layout-preview-hud__btn"
          data-testid="preview-hud-return"
          disabled={busy}
          onClick={onReturnToGallery}
          type="button"
        >
          <span>{t('previewHudReturn')}</span>
        </button>

        <button
          className="ghost-button layout-preview-hud__btn layout-preview-hud__btn--revert"
          data-testid="preview-hud-revert"
          disabled={busy}
          onClick={onRevert}
          title={t('previewHudRevertTitle')}
          type="button"
        >
          <RotateCcwIcon aria-hidden="true" size={12} />
          <span>{t('previewHudRevert')}</span>
        </button>
      </div>
    </div>
  );
};
