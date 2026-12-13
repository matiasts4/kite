import React, { useEffect, useState } from 'react';
import { Check, Download, Image as ImageIcon, Trash2 } from 'lucide-react';
import type { WallpaperCategory, WallpaperTone } from '../../../lib/ipc/wallpaperCatalog';
import { useGalleryPreviewImage } from '../settings/useGalleryPreviewImage';
import { formatBytes } from '../settings/TemplateMarketplaceCards';
import { useMessages } from '../../../lib/i18n';
import {
  browserMarketplacePanelsMessages,
  type BrowserMarketplacePanelsMessageKey,
} from '../../../lib/i18n/messages/browserMarketplacePanels';

const WALLPAPER_CAT_KEYS: Record<WallpaperCategory, BrowserMarketplacePanelsMessageKey> = {
  atmospheric: 'mktFilterWallCatAtmospheric',
  cosmos: 'mktFilterWallCatCosmos',
  nature: 'mktFilterWallCatNature',
  pack: 'mktFilterWallCatPack',
  light: 'mktFilterWallCatLight',
};

export interface MarketplaceWallpaperTileProps {
  id: string;
  name: string;
  author: string;
  description: string;
  category: WallpaperCategory;
  tone: WallpaperTone;
  width: number;
  height: number;
  previewGradient: string;
  installed: boolean;
  isActive: boolean;
  updateAvailable?: boolean;
  sizeBytes?: number;
  busy?: boolean;
  previewImageUrl?: string | null;
  previewImageSha256?: string | null;
  onInstall?: () => void;
  onApply: () => void;
  onUninstall?: () => void;
}

export const MarketplaceWallpaperTile: React.FC<MarketplaceWallpaperTileProps> = ({
  id,
  name,
  author,
  description,
  category,
  tone,
  width,
  height,
  previewGradient,
  installed,
  isActive,
  updateAvailable = false,
  sizeBytes = 0,
  busy = false,
  previewImageUrl,
  previewImageSha256,
  onInstall,
  onApply,
  onUninstall,
}) => {
  const { t } = useMessages(browserMarketplacePanelsMessages);
  const { containerRef, dataUrl } = useGalleryPreviewImage({
    kind: 'wallpaper',
    id,
    variant: 'default',
    previewUrl: previewImageUrl ?? null,
    expectedSha256: previewImageSha256 ?? null,
  });
  const [failedDataUrl, setFailedDataUrl] = useState<string | null>(null);

  useEffect(() => {
    setFailedDataUrl(null);
  }, [dataUrl]);

  const showPreviewImg = Boolean(dataUrl && failedDataUrl !== dataUrl);
  const badge = isActive
    ? t('mktBadgeActive')
    : updateAvailable
      ? t('mktBadgeUpdate')
      : installed
        ? t('mktBadgeInstalled')
        : null;
  const badgeTone = isActive ? 'active' : updateAvailable ? 'update' : 'installed';

  const metaPill = `${width}×${height}${sizeBytes > 0 ? ` · ${formatBytes(sizeBytes)}` : ''}`;
  const toneLabel = tone === 'light' ? t('mktWallToneLight') : t('mktWallToneDark');

  return (
    <article
      ref={containerRef}
      className="mkt-tile mkt-tile--character"
      data-testid={`marketplace-wallpaper-tile-${id}`}
    >
      <div
        className="mkt-tile__media mkt-tile__media--wallpaper"
        style={{ background: previewGradient }}
      >
        {showPreviewImg ? (
          <img
            alt={t('mktTilePreviewImgAlt', { name })}
            className="mkt-tile__img mkt-tile__img--wallpaper"
            decoding="async"
            loading="lazy"
            onError={() => setFailedDataUrl(dataUrl)}
            src={dataUrl!}
          />
        ) : (
          <div className="mkt-char-stage mkt-char-stage--placeholder" aria-hidden="true">
            <ImageIcon size={20} />
          </div>
        )}

        {badge && (
          <span className={`mkt-tile__status mkt-tile__status--${badgeTone}`}>
            {badgeTone === 'active' && <Check aria-hidden="true" size={11} />}
            <span>{badge}</span>
          </span>
        )}
      </div>

      <div className="mkt-tile__footer mkt-tile__footer--character">
        <div className="mkt-tile__identity">
          <div className="mkt-tile__subrow">
            <span className="mkt-tile__title">{name}</span>
            <span className="mkt-tile__meta-pill">{metaPill}</span>
          </div>
          <span className="mkt-tile__author">
            {author} · {t(WALLPAPER_CAT_KEYS[category])} · {toneLabel}
          </span>
          <span className="mkt-char-roster" title={description}>
            {description}
          </span>
        </div>

        <div className="mkt-char-actions">
          {!installed && onInstall ? (
            <button
              type="button"
              className="primary-button mkt-char-btn"
              data-testid={`marketplace-wall-install-${id}`}
              disabled={busy}
              onClick={onInstall}
            >
              <Download aria-hidden="true" size={13} />
              <span>{busy ? t('mktCharInstalling') : t('mktCharInstall')}</span>
            </button>
          ) : (
            <>
              <button
                type="button"
                className={isActive ? 'secondary-button mkt-char-btn' : 'primary-button mkt-char-btn'}
                data-testid={`marketplace-wall-apply-${id}`}
                disabled={busy || isActive}
                onClick={onApply}
              >
                {isActive && <Check aria-hidden="true" size={13} />}
                <span>{isActive ? t('mktBadgeActive') : t('mktWallApply')}</span>
              </button>
              {updateAvailable && onInstall && (
                <button
                  type="button"
                  className="secondary-button mkt-char-btn"
                  data-testid={`marketplace-wall-update-${id}`}
                  disabled={busy}
                  onClick={onInstall}
                >
                  <span>{t('mktBadgeUpdate')}</span>
                </button>
              )}
              {onUninstall && (
                <button
                  type="button"
                  className="ghost-button mkt-char-btn mkt-char-btn--danger"
                  aria-label={t('mktCharUninstallAria', { name })}
                  data-testid={`marketplace-wall-uninstall-${id}`}
                  disabled={busy}
                  onClick={onUninstall}
                >
                  <Trash2 aria-hidden="true" size={13} />
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </article>
  );
};
