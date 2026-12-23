import React, { useEffect, useState } from 'react';
import { Check, Download, Sparkles, Trash2 } from 'lucide-react';
import type {
  CharacterArchetypeMetaDto,
  CharacterPackCategory,
} from '../../../lib/ipc/characterPackCatalog';
import type { PackPixelArchetype } from '../../../lib/pack/packPixelPack';
import { isStudio3DCharacterPack } from '../../../lib/pack/studio3dCharacterPacks';
import { Studio3DPackActor } from '../../ui/Studio3DPackActor';
import {
  PixelCharacterV2Sprite,
  isBakedPixelCharacterPreset,
  useCharacterPowerCast,
} from '../../pixelfx/PixelFxCharacterStage';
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

const InteractiveMarketplaceStudio3DBot: React.FC<{
  presetId: string;
  archetype: PackPixelArchetype;
  meta: CharacterArchetypeMetaDto | undefined;
  size: number;
  onCast: (powerName: string, powerAccent?: string) => void;
}> = ({ presetId, archetype, meta, size, onCast }) => {
  const [poked, setPoked] = useState(false);
  const label = meta?.label ?? archetype;
  const powerName = meta?.power?.name;
  const powerAccent = meta?.power?.accent ?? undefined;

  useEffect(() => {
    if (!poked) return;
    const timer = window.setTimeout(() => setPoked(false), 950);
    return () => window.clearTimeout(timer);
  }, [poked]);

  const handleClick = () => {
    setPoked(true);
    if (powerName) {
      onCast(powerName, powerAccent);
    }
  };

  return (
    <button
      type="button"
      className={`mkt-char-actor-btn${poked ? ' mkt-char-actor-btn--casting' : ''}`}
      data-testid={`marketplace-char-actor-${presetId}-${archetype}`}
      data-casting-power={poked ? 'true' : undefined}
      title={powerName ? `${label} · ${powerName}` : label}
      aria-label={powerName ? `${label} — ${powerName}` : label}
      onClick={handleClick}
    >
      <Studio3DPackActor
        presetId={presetId}
        archetype={archetype}
        pixelState={poked ? 'done' : 'working'}
        size={size}
        mode="snapshot"
      />
    </button>
  );
};

const InteractiveMarketplaceCharSprite: React.FC<{
  presetId: string;
  archetype: PackPixelArchetype;
  label: string;
  size: number;
  onCast: (powerName: string, powerAccent?: string) => void;
}> = ({ presetId, archetype, label, size, onCast }) => {
  const { casting, castKey, powerEntry, castPower } = useCharacterPowerCast(
    presetId,
    archetype,
    'balanced',
  );
  const handleCast = () => {
    castPower();
    if (powerEntry) {
      onCast(powerEntry.powerName, powerEntry.powerAccent);
    }
  };
  return (
    <button
      type="button"
      className={`mkt-char-actor-btn${casting ? ' mkt-char-actor-btn--casting' : ''}`}
      data-testid={`marketplace-char-actor-${presetId}-${archetype}`}
      data-casting-power={casting ? 'true' : undefined}
      title={powerEntry ? `${label} · ${powerEntry.powerName}` : label}
      aria-label={powerEntry ? `${label} — ${powerEntry.powerName}` : label}
      onClick={handleCast}
    >
      <PixelCharacterV2Sprite
        archetype={archetype}
        state="working"
        preset={presetId}
        size={size}
        budgetMode="balanced"
        casting={casting}
        castKey={castKey}
      />
    </button>
  );
};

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
  const [activePowerBanner, setActivePowerBanner] = useState<{
    name: string;
    accent?: string;
    seq: number;
  } | null>(null);

  useEffect(() => {
    setFailedDataUrl(null);
  }, [dataUrl]);

  useEffect(() => {
    if (!activePowerBanner) return;
    const timer = window.setTimeout(() => setActivePowerBanner(null), 1100);
    return () => window.clearTimeout(timer);
  }, [activePowerBanner]);

  const isStudio3D = isStudio3DCharacterPack(id);
  const canLiveStage = isStudio3D || builtIn || (installed && isBakedPixelCharacterPreset(id));
  const showPreviewImg = !canLiveStage && Boolean(dataUrl && failedDataUrl !== dataUrl);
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

  const metaPill = isStudio3D
    ? builtIn
      ? `${t('mktMeta3DStudio')} · ${t('mktMetaBase')}`
      : `${t('mktMeta3DStudio')}${sizeBytes > 0 ? ` · ${formatBytes(sizeBytes)}` : ''}`
    : builtIn
      ? `${frameWidth}×${frameHeight} · ${t('mktMetaBase')}`
      : `${frameWidth}×${frameHeight}${sizeBytes > 0 ? ` · ${formatBytes(sizeBytes)}` : ''}`;

  return (
    <article
      ref={containerRef}
      className="mkt-tile mkt-tile--character"
      data-testid={`marketplace-character-tile-${id}`}
    >
      <div className="mkt-tile__media mkt-tile__media--character">
        {canLiveStage ? (
          <div className="mkt-char-stage" data-testid={`marketplace-char-live-stage-${id}`}>
            <div className="mkt-char-stage__row">
              {PREVIEW_ARCHETYPES.slice(0, 4).map((arch) =>
                isStudio3D ? (
                  <InteractiveMarketplaceStudio3DBot
                    key={arch}
                    presetId={id}
                    archetype={arch}
                    meta={archetypes[arch]}
                    size={48}
                    onCast={(powerName, accent) =>
                      setActivePowerBanner((prev) => ({
                        name: powerName,
                        accent,
                        seq: (prev?.seq ?? 0) + 1,
                      }))
                    }
                  />
                ) : (
                  <InteractiveMarketplaceCharSprite
                    key={arch}
                    presetId={id}
                    archetype={arch}
                    label={archetypes[arch]?.label ?? arch}
                    size={id === 'prowl' ? 42 : 48}
                    onCast={(powerName, accent) =>
                      setActivePowerBanner((prev) => ({
                        name: powerName,
                        accent,
                        seq: (prev?.seq ?? 0) + 1,
                      }))
                    }
                  />
                )
              )}
            </div>
            <div className="mkt-char-stage__row">
              {PREVIEW_ARCHETYPES.slice(4).map((arch) =>
                isStudio3D ? (
                  <InteractiveMarketplaceStudio3DBot
                    key={arch}
                    presetId={id}
                    archetype={arch}
                    meta={archetypes[arch]}
                    size={48}
                    onCast={(powerName, accent) =>
                      setActivePowerBanner((prev) => ({
                        name: powerName,
                        accent,
                        seq: (prev?.seq ?? 0) + 1,
                      }))
                    }
                  />
                ) : (
                  <InteractiveMarketplaceCharSprite
                    key={arch}
                    presetId={id}
                    archetype={arch}
                    label={archetypes[arch]?.label ?? arch}
                    size={id === 'prowl' ? 42 : 48}
                    onCast={(powerName, accent) =>
                      setActivePowerBanner((prev) => ({
                        name: powerName,
                        accent,
                        seq: (prev?.seq ?? 0) + 1,
                      }))
                    }
                  />
                )
              )}
            </div>
            {activePowerBanner && (
              <span
                key={activePowerBanner.seq}
                className="mkt-char-power-toast"
                data-testid={`marketplace-char-power-toast-${id}`}
                style={
                  activePowerBanner.accent
                    ? ({ '--px-power-accent': activePowerBanner.accent } as React.CSSProperties)
                    : undefined
                }
              >
                {activePowerBanner.name}
              </span>
            )}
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
