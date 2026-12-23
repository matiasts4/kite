import React from 'react';
import { FolderUp, Sparkles } from 'lucide-react';
import { useMessages } from '../../../lib/i18n';
import { browserMarketplacePanelsMessages } from '../../../lib/i18n/messages/browserMarketplacePanels';
import { isTauriEnvironment } from '../../../lib/ipc/core';
import type {
  CharacterArchetypeMetaDto,
  CharacterCatalogEntryDto,
  CharacterPackCategory,
} from '../../../lib/ipc/characterPackCatalog';
import type { InstalledCharacterPackRuntime } from '../../../lib/pack/characterPackRegistry';
import type { Studio3DCharacterPackDefinition } from '../../../lib/pack/studio3dCharacterPacks';
import type {
  WallpaperCatalogEntryDto,
  WallpaperCategory,
  WallpaperTone,
} from '../../../lib/ipc/wallpaperCatalog';
import type { InstalledWallpaperRuntime } from '../../../lib/theme/wallpaperRegistry';
import type { PackPixelArchetype } from '../../../lib/pack/packPixelPack';
import type { BackdropPresetId } from '../../../lib/themeCustomizations';
import type { GallerySubTab } from '../settings/ModGalleryToolbar';
import { BUILT_IN_CHARACTER_CARDS } from './marketplaceFilters';
import { MarketplaceCharacterTile } from './MarketplaceCharacterTile';
import { MarketplaceWallpaperTile } from './MarketplaceWallpaperTile';

export interface FilteredGalleryCharacterItem {
  kind: 'builtin' | 'studio3d-curated' | 'catalog';
  engine?: 'studio3d' | 'pixel';
  id: string;
  name: string;
  author: string;
  description: string;
  category: CharacterPackCategory;
  frameWidth: number;
  frameHeight: number;
  archetypes: Record<PackPixelArchetype, CharacterArchetypeMetaDto>;
  installed: boolean;
  updateAvailable: boolean;
  sizeBytes: number;
  previewImageUrl: string | null;
  previewImageSha256: string | null;
  catalogEntry: CharacterCatalogEntryDto | null;
}

export interface FilteredGalleryWallpaperItem {
  entry: WallpaperCatalogEntryDto;
  installed: boolean;
}

export interface MarketplaceMediaPillarsProps {
  pillar: 'characters' | 'wallpapers';
  subTab: GallerySubTab;
  busyPackId: string | null;
  filteredGalleryCharacters: FilteredGalleryCharacterItem[];
  installedStudio3DPacks: readonly Studio3DCharacterPackDefinition[];
  installedCharacterRuntimes: readonly InstalledCharacterPackRuntime[];
  characterCatalogById: Map<string, CharacterCatalogEntryDto>;
  activePixelPreset: string;
  sideloadCharPath: string;
  filteredGalleryWallpapers: FilteredGalleryWallpaperItem[];
  installedWallpaperRuntimes: readonly InstalledWallpaperRuntime[];
  wallpaperCatalogById: Map<string, WallpaperCatalogEntryDto>;
  activeBackdropPreset: BackdropPresetId;
  sideloadWallPath: string;
  onSideloadCharPathChange: (next: string) => void;
  onSideloadCharSubmit: (e: React.FormEvent) => void;
  onApplyCharacter: (id: string) => void;
  onInstallCharacter: (entry: CharacterCatalogEntryDto, applyAfter: boolean) => void;
  onUninstallCharacter: (id: string) => void;
  onInstallStudio3D: (id: string, applyAfter: boolean) => void;
  onUninstallStudio3D: (id: string) => void;
  onResetCharacterFilters: () => void;
  onSideloadWallPathChange: (next: string) => void;
  onSideloadWallSubmit: (e: React.FormEvent) => void;
  onApplyWallpaper: (id: BackdropPresetId) => void;
  onInstallWallpaper: (entry: WallpaperCatalogEntryDto, applyAfter: boolean) => void;
  onUninstallWallpaper: (id: string) => void;
  onResetWallpaperFilters: () => void;
}

export const MarketplaceMediaPillars: React.FC<MarketplaceMediaPillarsProps> = (props) => {
  const { t } = useMessages(browserMarketplacePanelsMessages);
  const { pillar, subTab } = props;

  if (pillar === 'characters' && subTab === 'gallery') {
    return (
      <div className="mkt-grid" data-testid="marketplace-characters-grid">
        {props.filteredGalleryCharacters.map((item) => (
          <MarketplaceCharacterTile
            key={item.id}
            archetypes={item.archetypes}
            author={item.author}
            builtIn={item.kind === 'builtin'}
            busy={props.busyPackId === item.id}
            category={item.category}
            description={item.description}
            frameHeight={item.frameHeight}
            frameWidth={item.frameWidth}
            id={item.id}
            installed={item.installed}
            isActive={props.activePixelPreset === item.id}
            name={item.name}
            onApply={() => props.onApplyCharacter(item.id)}
            onInstall={
              item.kind === 'studio3d-curated'
                ? () => props.onInstallStudio3D(item.id, true)
                : item.catalogEntry
                  ? () => props.onInstallCharacter(item.catalogEntry!, true)
                  : undefined
            }
            onUninstall={
              item.kind === 'studio3d-curated'
                ? () => props.onUninstallStudio3D(item.id)
                : item.kind === 'catalog'
                  ? () => props.onUninstallCharacter(item.id)
                  : undefined
            }
            previewImageSha256={item.previewImageSha256}
            previewImageUrl={item.previewImageUrl}
            sizeBytes={item.sizeBytes}
            updateAvailable={item.updateAvailable}
          />
        ))}

        {props.filteredGalleryCharacters.length === 0 && (
          <div className="mkt-empty">
            <Sparkles aria-hidden="true" size={18} />
            <p>{t('mktEmptyCharacters')}</p>
            <button className="secondary-button" onClick={props.onResetCharacterFilters} type="button">
              {t('commonResetFilters')}
            </button>
          </div>
        )}
      </div>
    );
  }

  if (pillar === 'characters' && subTab === 'installed') {
    return (
      <div className="mkt-installed-wrap">
        <form className="mkt-char-sideload-bar" onSubmit={props.onSideloadCharSubmit}>
          <span className="mkt-char-sideload-bar__hint">{t('mktCharSideloadHint')}</span>
          <div className="mkt-char-sideload-bar__controls">
            <input
              type="text"
              className="ui-field mkt-char-sideload-bar__input"
              data-testid="marketplace-char-sideload-input"
              placeholder="C:\path\to\my-character-pack"
              value={props.sideloadCharPath}
              onChange={(e) => props.onSideloadCharPathChange(e.target.value)}
              disabled={props.busyPackId !== null || !isTauriEnvironment()}
            />
            <button
              type="submit"
              className="secondary-button mkt-char-btn"
              data-testid="marketplace-char-sideload-btn"
              disabled={
                props.busyPackId !== null ||
                !isTauriEnvironment() ||
                props.sideloadCharPath.trim().length === 0
              }
            >
              <FolderUp aria-hidden="true" size={13} />
              <span>{t('mktCharSideloadBtn')}</span>
            </button>
          </div>
        </form>
        <div className="mkt-grid" data-testid="marketplace-installed-characters-grid">
          {BUILT_IN_CHARACTER_CARDS.map((card) => (
            <MarketplaceCharacterTile
              key={card.id}
              archetypes={card.archetypes}
              author={card.author}
              builtIn
              category={card.category}
              description={card.description}
              frameHeight={card.frameHeight}
              frameWidth={card.frameWidth}
              id={card.id}
              installed
              isActive={props.activePixelPreset === card.id}
              name={card.name}
              onApply={() => props.onApplyCharacter(card.id)}
            />
          ))}
          {props.installedStudio3DPacks.map((pack) => (
            <MarketplaceCharacterTile
              key={pack.id}
              archetypes={pack.archetypes}
              author={pack.author}
              category={pack.category}
              description={pack.description}
              frameHeight={64}
              frameWidth={64}
              id={pack.id}
              installed
              isActive={props.activePixelPreset === pack.id}
              name={pack.name}
              onApply={() => props.onApplyCharacter(pack.id)}
              onUninstall={() => props.onUninstallStudio3D(pack.id)}
              sizeBytes={pack.sizeBytes}
            />
          ))}
          {props.installedCharacterRuntimes.map((runtime) => {
            const catEntry = props.characterCatalogById.get(runtime.dto.id);
            return (
              <MarketplaceCharacterTile
                key={runtime.dto.id}
                archetypes={runtime.dto.archetypes}
                author={runtime.dto.author}
                busy={props.busyPackId === runtime.dto.id}
                category={runtime.dto.category}
                description={runtime.dto.description}
                frameHeight={runtime.dto.frameHeight}
                frameWidth={runtime.dto.frameWidth}
                id={runtime.dto.id}
                installed
                isActive={props.activePixelPreset === runtime.dto.id}
                name={runtime.dto.name}
                onApply={() => props.onApplyCharacter(runtime.dto.id)}
                onInstall={
                  catEntry && catEntry.updateAvailable
                    ? () => props.onInstallCharacter(catEntry, false)
                    : undefined
                }
                onUninstall={() => props.onUninstallCharacter(runtime.dto.id)}
                previewImageSha256={catEntry?.previewImageSha256 ?? null}
                previewImageUrl={catEntry?.previewImageUrl ?? null}
                sizeBytes={runtime.dto.diskSizeBytes}
                updateAvailable={Boolean(catEntry?.updateAvailable)}
              />
            );
          })}
        </div>
      </div>
    );
  }

  if (pillar === 'wallpapers' && subTab === 'gallery') {
    return (
      <div className="mkt-grid" data-testid="marketplace-wallpapers-grid">
        {props.filteredGalleryWallpapers.map(({ entry, installed }) => (
          <MarketplaceWallpaperTile
            key={entry.id}
            author={entry.author || 'Kite Studio'}
            busy={props.busyPackId === entry.id}
            category={entry.category as WallpaperCategory}
            description={entry.description}
            height={entry.height}
            id={entry.id}
            installed={installed}
            isActive={props.activeBackdropPreset === entry.id}
            name={entry.name}
            onApply={() => props.onApplyWallpaper(entry.id as BackdropPresetId)}
            onInstall={() => props.onInstallWallpaper(entry, true)}
            onUninstall={() => props.onUninstallWallpaper(entry.id)}
            previewGradient={entry.previewGradient}
            previewImageSha256={entry.previewImageSha256 ?? null}
            previewImageUrl={entry.previewImageUrl ?? null}
            sizeBytes={entry.downloadSizeBytes || 0}
            tone={entry.tone as WallpaperTone}
            updateAvailable={entry.updateAvailable}
            width={entry.width}
          />
        ))}

        {props.filteredGalleryWallpapers.length === 0 && (
          <div className="mkt-empty">
            <Sparkles aria-hidden="true" size={18} />
            <p>{t('mktEmptyWallpapers')}</p>
            <button className="secondary-button" onClick={props.onResetWallpaperFilters} type="button">
              {t('commonResetFilters')}
            </button>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="mkt-installed-wrap">
      <form className="mkt-char-sideload-bar" onSubmit={props.onSideloadWallSubmit}>
        <span className="mkt-char-sideload-bar__hint">{t('mktWallSideloadHint')}</span>
        <div className="mkt-char-sideload-bar__controls">
          <input
            type="text"
            className="ui-field mkt-char-sideload-bar__input"
            data-testid="marketplace-wall-sideload-input"
            placeholder="C:\path\to\my-wallpaper"
            value={props.sideloadWallPath}
            onChange={(e) => props.onSideloadWallPathChange(e.target.value)}
            disabled={props.busyPackId !== null || !isTauriEnvironment()}
          />
          <button
            type="submit"
            className="secondary-button mkt-char-btn"
            data-testid="marketplace-wall-sideload-btn"
            disabled={
              props.busyPackId !== null ||
              !isTauriEnvironment() ||
              props.sideloadWallPath.trim().length === 0
            }
          >
            <FolderUp aria-hidden="true" size={13} />
            <span>{t('mktWallSideloadBtn')}</span>
          </button>
        </div>
      </form>
      {props.installedWallpaperRuntimes.length === 0 ? (
        <div className="mkt-empty">
          <Sparkles aria-hidden="true" size={18} />
          <p>{t('mktWallEmptyInstalled')}</p>
        </div>
      ) : (
        <div className="mkt-grid" data-testid="marketplace-installed-wallpapers-grid">
          {props.installedWallpaperRuntimes.map((runtime) => {
            const catEntry = props.wallpaperCatalogById.get(runtime.dto.id);
            return (
              <MarketplaceWallpaperTile
                key={runtime.dto.id}
                author={runtime.dto.author}
                busy={props.busyPackId === runtime.dto.id}
                category={runtime.dto.category}
                description={runtime.dto.description}
                height={runtime.dto.height}
                id={runtime.dto.id}
                installed
                isActive={props.activeBackdropPreset === runtime.dto.id}
                name={runtime.dto.name}
                onApply={() => props.onApplyWallpaper(runtime.dto.id as BackdropPresetId)}
                onInstall={
                  catEntry && catEntry.updateAvailable
                    ? () => props.onInstallWallpaper(catEntry, false)
                    : undefined
                }
                onUninstall={() => props.onUninstallWallpaper(runtime.dto.id)}
                previewGradient={runtime.dto.previewGradient}
                previewImageSha256={catEntry?.previewImageSha256 ?? null}
                previewImageUrl={catEntry?.previewImageUrl ?? null}
                sizeBytes={runtime.dto.diskSizeBytes}
                tone={runtime.dto.tone}
                updateAvailable={Boolean(catEntry?.updateAvailable)}
                width={runtime.dto.width}
              />
            );
          })}
        </div>
      )}
    </div>
  );
};
