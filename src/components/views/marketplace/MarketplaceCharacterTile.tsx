import React, { useEffect, useState } from 'react';
import { Check, Download, Sparkles, Trash2 } from 'lucide-react';
import type {
  CharacterArchetypeMetaDto,
  CharacterPackCategory,
} from '../../../lib/ipc/characterPackCatalog';
import type { PackPixelArchetype } from '../../../lib/pack/packPixelPack';
import { PixelCharacterV2Sprite } from '../../pixelfx/PixelFxCharacterStage';
import { useGalleryPreviewImage } from '../settings/useGalleryPreviewImage';
import { formatBytes } from '../settings/TemplateMarketplaceCards';
import { useMessages } from '../../../lib/i18n';
import {
  browserMarketplacePanelsMessages,
  type BrowserMarketplacePanelsMessageKey,
} from '../../../lib/i18n/messages/browserMarketplacePanels';

const CATEGORY_LABEL_KEYS: Record<CharacterPackCategory, BrowserMarketplacePanelsMessageKey> = {
  pets: 'mktFilterCharCatPets',
  scifi: 'mktFilterCharCatScifi',
  anime: 'mktFilterCharCatAnime',
  monsters: 'mktFilterCharCatMonsters',
  figurines: 'mktFilterCharCatFigurines',
  fantasy: 'mktFilterCharCatFantasy',
};

const PREVIEW_ARCHETYPES: readonly PackPixelArchetype[] = [
  'coordinator',
  'alpha',
  'tracker',
  'hunter',
  'sentinel',
  'arctic',
  'watcher',
];

export interface MarketplaceCharacterTileProps {
  id: string;
  name: string;
  author: string;
  description: string;
  category: CharacterPackCategory;
  frameWidth: number;
  frameHeight: number;
  archetypes: Record<PackPixelArchetype, CharacterArchetypeMetaDto>;
  builtIn?: boolean;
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

export const MarketplaceCharacterTile: React.FC<MarketplaceCharacterTileProps> = ({
  id,
  name,
  author,
  description,
  category,
  frameWidth,
  frameHeight,
  archetypes,
  builtIn = false,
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
    kind: 'character',
    id,
    variant: 'default',
    previewUrl: builtIn ? null : previewImageUrl ?? null,
    expectedSha256: builtIn ? null : previewImageSha256 ?? null,
    enabled: !builtIn,
  });
  const [failedDataUrl, setFailedDataUrl] = useState<string | null>(null);

  useEffect(() => {
    setFailedDataUrl(null);
  }, [dataUrl]);

  const showPreviewImg = !builtIn && Boolean(dataUrl && failedDataUrl !== dataUrl);
  const badge = isActive
    ? t('mktBadgeActive')
    : builtIn
      ? t('mktBadgeBuiltIn')
      : updateAvailable
        ? t('mktBadgeUpdate')
        : installed
          ? t('mktBadgeInstalled')
          : null;
  const badgeTone = isActive
    ? 'active'
    : builtIn
      ? 'official'
      : updateAvailable
        ? 'update'
        : 'installed';

  const rosterNames = PREVIEW_ARCHETYPES.map((a) => archetypes[a]?.label).filter(Boolean);
  const rosterSummary =
    rosterNames.length > 4
      ? `${rosterNames.slice(0, 4).join(' · ')} +${rosterNames.length - 4}`
      : rosterNames.join(' · ');

  const metaPill = builtIn
    ? `${frameWidth}×${frameHeight} · ${t('mktMetaBase')}`
    : `${frameWidth}×${frameHeight}${sizeBytes > 0 ? ` · ${formatBytes(sizeBytes)}` : ''}`;

  return (
    <article
      ref={containerRef}
      className="mkt-tile mkt-tile--character"
      data-testid={`marketplace-character-tile-${id}`}
    >
      <div className="mkt-tile__media mkt-tile__media--character">
        {builtIn ? (
          <div className="mkt-char-stage" aria-hidden="true">
            <div className="mkt-char-stage__row">
              {PREVIEW_ARCHETYPES.slice(0, 4).map((arch) => (
                <PixelCharacterV2Sprite
                  key={arch}
                  archetype={arch}
                  state="working"
                  preset={id}
                  size={id === 'prowl' ? 42 : 48}
                  budgetMode="balanced"
                />
              ))}
            </div>
            <div className="mkt-char-stage__row">
              {PREVIEW_ARCHETYPES.slice(4).map((arch) => (
                <PixelCharacterV2Sprite
                  key={arch}
                  archetype={arch}
                  state="working"
                  preset={id}
                  size={id === 'prowl' ? 42 : 48}
                  budgetMode="balanced"
                />
              ))}
            </div>
          </div>
        ) : showPreviewImg ? (
          <img
            alt={t('mktTilePreviewImgAlt', { name })}
            className="mkt-tile__img mkt-tile__img--pixel"
            decoding="async"
            loading="lazy"
            onError={() => setFailedDataUrl(dataUrl)}
            src={dataUrl!}
          />
        ) : (
          <div className="mkt-char-stage mkt-char-stage--placeholder" aria-hidden="true">
            <Sparkles size={20} />
            <span>{rosterSummary || name}</span>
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
            {author} · {t(CATEGORY_LABEL_KEYS[category])}
          </span>
          <span className="mkt-char-roster" title={rosterNames.join(', ')}>
            {rosterSummary || description}
          </span>
        </div>

        <div className="mkt-char-actions">
          {!installed && onInstall ? (
            <button
              type="button"
              className="primary-button mkt-char-btn"
              data-testid={`marketplace-char-install-${id}`}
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
                data-testid={`marketplace-char-apply-${id}`}
                disabled={busy || isActive}
                onClick={onApply}
              >
                {isActive && <Check aria-hidden="true" size={13} />}
                <span>{isActive ? t('mktBadgeActive') : t('mktCharApply')}</span>
              </button>
              {updateAvailable && onInstall && (
                <button
                  type="button"
                  className="secondary-button mkt-char-btn"
                  data-testid={`marketplace-char-update-${id}`}
                  disabled={busy}
                  onClick={onInstall}
                >
                  <span>{t('mktBadgeUpdate')}</span>
                </button>
              )}
              {!builtIn && onUninstall && (
                <button
                  type="button"
                  className="ghost-button mkt-char-btn mkt-char-btn--danger"
                  aria-label={t('mktCharUninstallAria', { name })}
                  data-testid={`marketplace-char-uninstall-${id}`}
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
