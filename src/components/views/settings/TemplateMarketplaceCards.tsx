import React, { useMemo } from 'react';
import { Eye } from 'lucide-react';
import { useMessages } from '../../../lib/i18n';
import {
  settingsCustomizationMessages,
  type SettingsCustomizationMessageKey,
} from '../../../lib/i18n/messages/settingsCustomization';
import type { GalleryPreviewImagesMap } from '../../../lib/ipc/galleryPreviews';
import type {
  InstalledTemplateDto,
  TemplateCatalogEntryDto,
  TemplateWireframeDto,
} from '../../../lib/ipc/templateCatalog';
import {
  DEFAULT_KITE_TEMPLATE,
  MAX_TEMPLATE_OPTIONS,
  type EffectiveLayoutStructure,
  type KiteTemplateManifest,
  type KiteTemplateOption,
  type LayoutScopeBindings,
  type TemplateLayoutConfig,
} from '../../../lib/templates/templateSchema';
import {
  clearScopedLayoutBinding,
  resolveEffectiveLayoutStructure,
  setLayoutOption,
} from '../../../lib/templates/templateRuntime';
import { useLayoutOptions } from '../../../lib/templates/useSurfaceSlot';
import { getLegacyV1LayoutInfo } from '../../../lib/templates/legacyPacks';
import { ArrowDownToLineIcon, CheckIcon, TrashIcon, XIcon } from './icons';
import {
  WireframePreview,
  formatBytes,
  getWireframeFeatureChips,
  type LayoutApplyOptIns,
  type SelectedLayoutScope,
  type WorkspaceContextInfo,
} from './TemplateWireframePreview';
import './template-marketplace.css';

export {
  WireframePreview,
  applyLayoutThemeDefaults,
  deriveWireframeGeometry,
  formatBytes,
  getWireframeFeatureChips,
  readWorkspaceContextInfo,
  safeCssColor,
  type DerivedWireframeGeometry,
  type LayoutApplyOptIns,
  type SelectedLayoutScope,
  type WireframePreviewProps,
  type WorkspaceContextInfo,
} from './TemplateWireframePreview';

export const LayoutScopeBar: React.FC<{
  selectedScope: SelectedLayoutScope;
  onSelectScope: (scope: SelectedLayoutScope) => void;
  scopeBindings: LayoutScopeBindings;
  activeTemplateId: string;
  workspaceContext: WorkspaceContextInfo;
  resolveLayoutName: (id: string) => string;
}> = ({
  selectedScope,
  onSelectScope,
  scopeBindings,
  activeTemplateId,
  workspaceContext,
  resolveLayoutName,
}) => {
  const { t } = useMessages(settingsCustomizationMessages);
  const wsId = workspaceContext.currentWorkspaceId;
  const scopeButtons: Array<{ id: SelectedLayoutScope; label: string; disabled?: boolean; title?: string }> = [
    { id: 'global', label: t('scopeGlobal') },
    { id: 'mode:code', label: t('scopeModeCode') },
    { id: 'mode:chat', label: t('scopeModeThread') },
    {
      id: 'workspace',
      label: t('scopeCurrentWorkspace'),
      disabled: !wsId,
      title: wsId
        ? t('scopeWorkspaceTitle', { name: workspaceContext.namesById[wsId] ?? wsId })
        : t('scopeWorkspaceDisabledTitle'),
    },
  ];

  const overridePills: Array<{
    key: string;
    testId: string;
    text: string;
    clearLabel: string;
    onClear: () => void;
  }> = [];
  if (scopeBindings.byMode?.code) {
    overridePills.push({
      key: 'mode-code',
      testId: 'layout-scope-pill-mode-code',
      text: t('scopePillModeCode', { name: resolveLayoutName(scopeBindings.byMode.code) }),
      clearLabel: t('clearScopeModeCodeAria'),
      onClear: () => clearScopedLayoutBinding('mode', 'code'),
    });
  }
  if (scopeBindings.byMode?.chat) {
    overridePills.push({
      key: 'mode-chat',
      testId: 'layout-scope-pill-mode-chat',
      text: t('scopePillModeThread', { name: resolveLayoutName(scopeBindings.byMode.chat) }),
      clearLabel: t('clearScopeModeThreadAria'),
      onClear: () => clearScopedLayoutBinding('mode', 'chat'),
    });
  }
  for (const [entryWsId, boundId] of Object.entries(scopeBindings.byWorkspace ?? {})) {
    const wsLabel = workspaceContext.namesById[entryWsId] ?? entryWsId;
    overridePills.push({
      key: `ws-${entryWsId}`,
      testId: `layout-scope-pill-workspace-${entryWsId}`,
      text: t('scopePillWorkspace', { ws: wsLabel, name: resolveLayoutName(boundId) }),
      clearLabel: t('clearScopeWorkspaceAria', { ws: wsLabel }),
      onClear: () => clearScopedLayoutBinding('workspace', entryWsId),
    });
  }

  return (
    <div className="tpl-scope-bar" data-testid="layout-scope-bar">
      <div className="tpl-scope-bar__top">
        <span className="tpl-scope-bar__label">{t('scopeApplyLabel')}</span>
        <div aria-label={t('scopeBarAria')} className="tpl-scope-bar__buttons" role="group">
          {scopeButtons.map((btn) => (
            <button
              key={btn.id}
              aria-pressed={selectedScope === btn.id}
              className={`tpl-scope-bar__btn${selectedScope === btn.id ? ' tpl-scope-bar__btn--active' : ''}`}
              disabled={btn.disabled}
              onClick={() => onSelectScope(btn.id)}
              title={btn.title}
              type="button"
            >
              {btn.label}
            </button>
          ))}
        </div>
      </div>

      <div className="tpl-scope-pills" data-testid="layout-scope-pills">
        <span className="tpl-scope-pill" data-testid="layout-scope-pill-global">
          <span>
            {t('scopePillGlobal', { name: resolveLayoutName(scopeBindings.globalId || activeTemplateId) })}
          </span>
        </span>
        {overridePills.map((pill) => (
          <span key={pill.key} className="tpl-scope-pill tpl-scope-pill--override" data-testid={pill.testId}>
            <span>{pill.text}</span>
            <button aria-label={pill.clearLabel} className="tpl-scope-pill__clear" onClick={pill.onClear} type="button">
              <XIcon aria-hidden="true" size={10} />
            </button>
          </span>
        ))}
      </div>
    </div>
  );
};

const TAG_CHIP_KEYS: Record<string, SettingsCustomizationMessageKey> = {
  threads: 'tagThreads',
  review: 'tagReview',
  focus: 'tagFocus',
  kanban: 'tagKanban',
  board: 'tagKanban',
  plans: 'tagPlans',
  planning: 'tagPlans',
  command: 'tagCommand',
  telemetry: 'tagTelemetry',
  minimal: 'tagMinimal',
  diffs: 'tagDiffs',
  compact: 'tagCompact',
  inbox: 'tagInbox',
  studio: 'tagStudio',
  triage: 'tagTriage',
  swarm: 'tagSwarm',
};

const StructuralFeatureChips: React.FC<{
  wireframe: TemplateWireframeDto;
  layout?: TemplateLayoutConfig | EffectiveLayoutStructure | null;
  tags?: string[];
}> = ({ wireframe, layout, tags = [] }) => {
  const { locale, t } = useMessages(settingsCustomizationMessages);
  const merged = [...getWireframeFeatureChips(wireframe, layout, locale)];
  for (const tag of tags) {
    if (merged.length >= 4) break;
    const key = tag.trim().toLowerCase();
    const formatted = TAG_CHIP_KEYS[key]
      ? t(TAG_CHIP_KEYS[key])
      : tag.trim().replace(/^./, (c) => c.toUpperCase());
    if (!merged.some((item) => item.toLowerCase() === formatted.toLowerCase())) merged.push(formatted);
  }
  return (
    <div className="tpl-card__features">
      {merged.map((chip) => (
        <span key={chip} className="tpl-card__feature-chip">
          {chip}
        </span>
      ))}
    </div>
  );
};

export const LayoutOptionsInline: React.FC<{
  layoutId: string;
  options: readonly KiteTemplateOption[];
}> = ({ layoutId, options }) => {
  const storedValues = useLayoutOptions(layoutId);
  const boundedOptions = options.slice(0, MAX_TEMPLATE_OPTIONS);
  if (boundedOptions.length === 0) return null;

  return (
    <div className="tpl-card__options" data-testid={`layout-options-${layoutId}`}>
      {boundedOptions.map((opt) => {
        const stored = storedValues[opt.id];
        if (opt.kind === 'switch') {
          const checked = typeof stored === 'boolean' ? stored : Boolean(opt.defaultValue);
          return (
            <div key={opt.id} className="tpl-card__option-row" data-testid={`layout-option-${layoutId}-${opt.id}`}>
              <span className="tpl-card__option-label">{opt.label}</span>
              <button
                aria-checked={checked}
                aria-label={opt.label}
                className="ui-switch tpl-card__option-switch"
                onClick={() => setLayoutOption(layoutId, opt.id, !checked)}
                role="switch"
                type="button"
              >
                <span aria-hidden="true" className="ui-switch__knob" />
              </button>
            </div>
          );
        }
        const activeVal =
          typeof stored === 'string' && opt.choices?.some((c) => c.value === stored)
            ? stored
            : String(opt.defaultValue);
        return (
          <div key={opt.id} className="tpl-card__option-row" data-testid={`layout-option-${layoutId}-${opt.id}`}>
            <span className="tpl-card__option-label">{opt.label}</span>
            <div aria-label={opt.label} className="tpl-card__option-choices" role="group">
              {(opt.choices ?? []).map((choice) => {
                const selected = activeVal === choice.value;
                return (
                  <button
                    key={choice.value}
                    aria-pressed={selected}
                    className={`tpl-card__option-btn${selected ? ' tpl-card__option-btn--active' : ''}`}
                    onClick={() => setLayoutOption(layoutId, opt.id, choice.value)}
                    type="button"
                  >
                    {choice.label}
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
};

export const LayoutCompanionOptIns: React.FC<{
  layoutId: string;
  recommendedModsCount: number;
  hasThemeDefaults: boolean;
  optIns: LayoutApplyOptIns;
  onChange: (next: LayoutApplyOptIns) => void;
}> = ({ layoutId, recommendedModsCount, hasThemeDefaults, optIns, onChange }) => {
  const { t } = useMessages(settingsCustomizationMessages);
  if (recommendedModsCount === 0 && !hasThemeDefaults) return null;
  const modsLabel =
    recommendedModsCount === 1
      ? t('optInModSingle')
      : t('optInModPlural', { count: recommendedModsCount });
  return (
    <div className="tpl-card__optins" data-testid={`layout-optins-${layoutId}`}>
      {recommendedModsCount > 0 && (
        <label className="tpl-card__optin">
          <input
            checked={optIns.applyRecommendedMods}
            className="tpl-card__optin-checkbox"
            data-testid={`layout-optin-mods-${layoutId}`}
            onChange={(e) => onChange({ ...optIns, applyRecommendedMods: e.target.checked })}
            type="checkbox"
          />
          <span>{modsLabel}</span>
        </label>
      )}
      {hasThemeDefaults && (
        <label className="tpl-card__optin">
          <input
            checked={optIns.applyThemeDefaults}
            className="tpl-card__optin-checkbox"
            data-testid={`layout-optin-theme-${layoutId}`}
            onChange={(e) => onChange({ ...optIns, applyThemeDefaults: e.target.checked })}
            type="checkbox"
          />
          <span>{t('optInThemeDefaults')}</span>
        </label>
      )}
    </div>
  );
};

const TemplateCardShell: React.FC<{
  id: string;
  testId: string;
  name: string;
  version: string;
  description: string;
  sizeLabel: string;
  isActive: boolean;
  badge?: React.ReactNode;
  wireframe: TemplateWireframeDto;
  layout?: TemplateLayoutConfig | EffectiveLayoutStructure | null;
  tags?: string[];
  swatches: string[];
  previewImageUrl?: string | null;
  previewImages?: GalleryPreviewImagesMap | null;
  allowRemoteImage: boolean;
  imageFailed: boolean;
  onImageError: (id: string) => void;
  onQuickPreview?: () => void;
  children?: React.ReactNode;
  actions: React.ReactNode;
}> = ({
  id, testId, name, version, description, sizeLabel, isActive, badge,
  wireframe, layout, tags, swatches, previewImageUrl, previewImages, allowRemoteImage,
  imageFailed, onImageError, onQuickPreview, children, actions,
}) => (
  <article className="tpl-card" data-active={isActive ? 'true' : 'false'} data-testid={testId}>
    <WireframePreview
      allowRemoteImage={allowRemoteImage}
      id={id}
      imageFailed={imageFailed}
      layout={layout}
      name={name}
      onImageError={onImageError}
      onQuickPreview={onQuickPreview}
      previewImages={previewImages}
      previewImageUrl={previewImageUrl}
      swatches={swatches}
      wireframe={wireframe}
    />
    <div className="tpl-card__head">
      <div className="tpl-card__title-wrap">
        <h3 className="tpl-card__name">{name}</h3>
        <span className="tpl-card__version">v{version}</span>
      </div>
      {badge}
    </div>
    <p className="tpl-card__desc">{description}</p>
    <div className="tpl-card__meta-row">
      <span className="tpl-card__size">{sizeLabel}</span>
    </div>
    <StructuralFeatureChips layout={layout} tags={tags} wireframe={wireframe} />
    {children}
    <div className="tpl-card__actions">{actions}</div>
  </article>
);

const DEFAULT_WIREFRAME: TemplateWireframeDto = {
  sidebarPosition: DEFAULT_KITE_TEMPLATE.layout.sidebarPosition,
  dockPosition: DEFAULT_KITE_TEMPLATE.layout.dockPosition,
  surfaceStyle: DEFAULT_KITE_TEMPLATE.surfaceStyle,
  stagePreset: 'default',
  stageArrangement: 'single',
  sidebarVariant: 'full',
  sidebarMode: 'workspace-tree',
  readingMeasure: 'fluid',
  sideDockSplit: false,
  bottomDrawerVisibility: 'closed',
  statusBar: 'hidden',
  accent: DEFAULT_KITE_TEMPLATE.preview.swatches[2],
  surface: DEFAULT_KITE_TEMPLATE.preview.swatches[0],
  ink: DEFAULT_KITE_TEMPLATE.preview.swatches[3],
  muted: DEFAULT_KITE_TEMPLATE.preview.swatches[1],
};

export const DefaultTemplateCard: React.FC<{
  isActive: boolean;
  busy: boolean;
  applyLabel?: string;
  imageFailed?: boolean;
  previewImageUrl?: string | null;
  previewImages?: GalleryPreviewImagesMap | null;
  onApply: () => void;
  onImageError: (id: string) => void;
  onQuickPreview?: () => void;
}> = ({
  isActive,
  busy,
  applyLabel,
  imageFailed = false,
  previewImageUrl,
  previewImages,
  onApply,
  onImageError,
  onQuickPreview,
}) => {
  const { t } = useMessages(settingsCustomizationMessages);
  return (
    <TemplateCardShell
      actions={
        <>
          <button className="secondary-button tpl-card__btn" data-action="apply" disabled={isActive || busy} onClick={onApply} type="button">
            <span>{isActive ? t('inUseLabel') : applyLabel ?? t('resetToDefault')}</span>
          </button>
          {onQuickPreview && (
            <button
              className="ghost-button tpl-card__btn"
              data-action="quick-preview"
              data-testid={`layout-quick-preview-btn-${DEFAULT_KITE_TEMPLATE.id}`}
              disabled={busy}
              onClick={onQuickPreview}
              type="button"
            >
              <Eye aria-hidden="true" size={12} />
              <span>{t('quickPreviewBtn')}</span>
            </button>
          )}
        </>
      }
      allowRemoteImage={false}
      badge={
        isActive ? (
          <span className="tpl-card__badge tpl-card__badge--active">
            <CheckIcon aria-hidden="true" size={10} />
            <span>{t('activeBadge')}</span>
          </span>
        ) : null
      }
      description={t('defaultLayoutDescription')}
      id={DEFAULT_KITE_TEMPLATE.id}
      imageFailed={imageFailed}
      isActive={isActive}
      layout={DEFAULT_KITE_TEMPLATE.layout}
      name={t('defaultLayoutName')}
      onImageError={onImageError}
      onQuickPreview={onQuickPreview}
      previewImages={previewImages ?? DEFAULT_KITE_TEMPLATE.preview.previewImages ?? null}
      previewImageUrl={previewImageUrl ?? DEFAULT_KITE_TEMPLATE.preview.previewImageUrl ?? null}
      sizeLabel={t('zeroExtraBytes')}
      swatches={DEFAULT_KITE_TEMPLATE.preview.swatches}
      testId="template-installed-card-default"
      version={DEFAULT_KITE_TEMPLATE.version}
      wireframe={DEFAULT_WIREFRAME}
    />
  );
};

export const InstalledTemplateCard: React.FC<{
  pack: InstalledTemplateDto;
  catalogEntry?: TemplateCatalogEntryDto | null;
  manifest?: KiteTemplateManifest | null;
  isActive: boolean;
  isBusy: boolean;
  hasUpdate: boolean;
  imageFailed: boolean;
  optIns: LayoutApplyOptIns;
  onChangeOptIns: (next: LayoutApplyOptIns) => void;
  onImageError: (id: string) => void;
  onApply: (id: string, optIns: LayoutApplyOptIns) => void;
  onPreview: (id: string, name: string) => void;
  onQuickPreview?: () => void;
  onUpdate: (pack: InstalledTemplateDto) => void;
  onUninstall: (id: string) => void;
}> = ({
  pack, catalogEntry, manifest, isActive, isBusy, hasUpdate, imageFailed, optIns,
  onChangeOptIns, onImageError, onApply, onPreview, onQuickPreview, onUpdate, onUninstall,
}) => {
  const { t } = useMessages(settingsCustomizationMessages);
  const optionValues = useLayoutOptions(pack.id);
  const legacyInfo = getLegacyV1LayoutInfo(pack.id);
  const effectiveLayout = useMemo(() => {
    void optionValues;
    return manifest ? resolveEffectiveLayoutStructure(manifest) : null;
  }, [manifest, optionValues]);
  const recommendedModsCount = (manifest?.layout.recommendedMods ?? pack.previewWireframe.recommendedMods ?? []).length;
  const hasThemeDefaults = Boolean(manifest?.themeDefaults && Object.keys(manifest.themeDefaults).length > 0);
  const resolvedPreviewImages =
    catalogEntry?.previewImages ?? pack.previewImages ?? manifest?.preview.previewImages ?? null;
  const resolvedPreviewImageUrl =
    catalogEntry?.previewImageUrl ?? pack.previewImageUrl ?? manifest?.preview.previewImageUrl ?? null;
  const legacyReasonMap: Record<string, SettingsCustomizationMessageKey> = {
    'atelier-editorial': 'legacyV1ReasonAtelier',
    'obsidian-grid': 'legacyV1ReasonObsidian',
    'prism-liquid': 'legacyV1ReasonPrism',
  };
  const resolvedDescription = legacyInfo
    ? (legacyReasonMap[pack.id] ? t(legacyReasonMap[pack.id]) : legacyInfo.reason)
    : catalogEntry?.description ?? pack.description;

  return (
    <TemplateCardShell
      actions={
        <>
          <button className="primary-button tpl-card__btn" data-action="apply" disabled={isActive || isBusy} onClick={() => onApply(pack.id, optIns)} type="button">
            <span>{isActive ? t('activeBadge') : t('applyBtn')}</span>
          </button>
          <button className="secondary-button tpl-card__btn" data-action="preview" disabled={isBusy} onClick={() => onPreview(pack.id, pack.name)} type="button">
            <span>{t('previewBtn')}</span>
          </button>
          {onQuickPreview && (
            <button
              className="ghost-button tpl-card__btn"
              data-action="quick-preview"
              data-testid={`layout-quick-preview-btn-${pack.id}`}
              disabled={isBusy}
              onClick={onQuickPreview}
              type="button"
            >
              <Eye aria-hidden="true" size={12} />
              <span>{t('quickPreviewBtn')}</span>
            </button>
          )}
          {hasUpdate && (
            <button className="secondary-button tpl-card__btn" data-action="update" disabled={isBusy} onClick={() => onUpdate(pack)} type="button">
              <ArrowDownToLineIcon aria-hidden="true" size={12} />
              <span>{t('updateBtn')}</span>
            </button>
          )}
          <button aria-label={t('removeItemAria', { name: pack.name })} className="ghost-button tpl-card__btn tpl-card__btn--danger" data-action="remove" disabled={isBusy} onClick={() => onUninstall(pack.id)} type="button">
            <TrashIcon aria-hidden="true" size={12} />
            <span>{t('removeBtn')}</span>
          </button>
        </>
      }
      allowRemoteImage={false}
      badge={
        isActive ? (
          <span className="tpl-card__badge tpl-card__badge--active">
            <CheckIcon aria-hidden="true" size={10} />
            <span>{t('activeBadge')}</span>
          </span>
        ) : legacyInfo ? (
          <span className="tpl-card__badge tpl-card__badge--legacy" data-testid={`legacy-v1-badge-${pack.id}`}>
            <span>{t('legacyV1Badge')}</span>
          </span>
        ) : hasUpdate ? (
          <span className="tpl-card__badge tpl-card__badge--update">
            <span>{t('updateBadge')}</span>
          </span>
        ) : null
      }
      description={resolvedDescription}
      id={pack.id}
      imageFailed={imageFailed}
      isActive={isActive}
      layout={effectiveLayout}
      name={pack.name}
      onImageError={onImageError}
      onQuickPreview={onQuickPreview}
      previewImages={resolvedPreviewImages}
      previewImageUrl={resolvedPreviewImageUrl}
      sizeLabel={formatBytes(pack.diskSizeBytes)}
      swatches={pack.swatches}
      tags={pack.tags}
      testId={`template-installed-card-${pack.id}`}
      version={pack.version}
      wireframe={pack.previewWireframe}
    >
      {legacyInfo && (
        <div className="tpl-card__legacy-hint" data-testid={`legacy-v1-hint-${pack.id}`}>
          {t('legacyV1ReplacedPrefix')} <strong>{legacyInfo.replacementName}</strong>{' '}
          {t('legacyV1ReplacedSuffix')}
        </div>
      )}
      {manifest?.options && manifest.options.length > 0 && (
        <LayoutOptionsInline layoutId={pack.id} options={manifest.options} />
      )}
      <LayoutCompanionOptIns
        hasThemeDefaults={hasThemeDefaults}
        layoutId={pack.id}
        onChange={onChangeOptIns}
        optIns={optIns}
        recommendedModsCount={recommendedModsCount}
      />
    </TemplateCardShell>
  );
};

export const MarketplaceTemplateCard: React.FC<{
  entry: TemplateCatalogEntryDto;
  manifest?: KiteTemplateManifest | null;
  isActive: boolean;
  isBusy: boolean;
  offline: boolean;
  imageFailed: boolean;
  optIns: LayoutApplyOptIns;
  onChangeOptIns: (next: LayoutApplyOptIns) => void;
  onImageError: (id: string) => void;
  onInstall: (entry: TemplateCatalogEntryDto, previewAfter: boolean) => void;
  onApply: (id: string, optIns: LayoutApplyOptIns) => void;
  onPreview: (id: string, name: string) => void;
  onQuickPreview?: () => void;
}> = ({
  entry, manifest, isActive, isBusy, offline, imageFailed, optIns,
  onChangeOptIns, onImageError, onInstall, onApply, onPreview, onQuickPreview,
}) => {
  const { t } = useMessages(settingsCustomizationMessages);
  const optionValues = useLayoutOptions(entry.id);
  const effectiveLayout = useMemo(() => {
    void optionValues;
    return manifest ? resolveEffectiveLayoutStructure(manifest) : null;
  }, [manifest, optionValues]);
  const recommendedModsCount = (manifest?.layout.recommendedMods ?? entry.wireframe.recommendedMods ?? []).length;
  const hasThemeDefaults = Boolean(manifest?.themeDefaults && Object.keys(manifest.themeDefaults).length > 0);

  return (
    <TemplateCardShell
      actions={
        !entry.installed || entry.updateAvailable ? (
          <>
            <button className="primary-button tpl-card__btn" data-action="download" disabled={isBusy} onClick={() => onInstall(entry, false)} type="button">
              <ArrowDownToLineIcon aria-hidden="true" size={12} />
              <span>{isBusy ? t('downloadingBtn') : entry.updateAvailable ? t('updateBtn') : t('downloadBtn')}</span>
            </button>
            <button className="secondary-button tpl-card__btn" data-action="download-preview" disabled={isBusy} onClick={() => onInstall(entry, true)} type="button">
              <span>{t('downloadPreviewBtn')}</span>
            </button>
            {onQuickPreview && (
              <button
                className="ghost-button tpl-card__btn"
                data-action="quick-preview"
                data-testid={`layout-quick-preview-btn-${entry.id}`}
                disabled={isBusy}
                onClick={onQuickPreview}
                type="button"
              >
                <Eye aria-hidden="true" size={12} />
                <span>{t('quickPreviewBtn')}</span>
              </button>
            )}
          </>
        ) : (
          <>
            <button className="primary-button tpl-card__btn" data-action="apply" disabled={isActive || isBusy} onClick={() => onApply(entry.id, optIns)} type="button">
              <span>{isActive ? t('activeBadge') : t('applyBtn')}</span>
            </button>
            <button className="secondary-button tpl-card__btn" data-action="preview" disabled={isBusy} onClick={() => onPreview(entry.id, entry.name)} type="button">
              <span>{t('previewBtn')}</span>
            </button>
            {onQuickPreview && (
              <button
                className="ghost-button tpl-card__btn"
                data-action="quick-preview"
                data-testid={`layout-quick-preview-btn-${entry.id}`}
                disabled={isBusy}
                onClick={onQuickPreview}
                type="button"
              >
                <Eye aria-hidden="true" size={12} />
                <span>{t('quickPreviewBtn')}</span>
              </button>
            )}
          </>
        )
      }
      allowRemoteImage={!offline}
      badge={
        entry.updateAvailable ? (
          <span className="tpl-card__badge tpl-card__badge--update">
            <span>{t('updateBtn')}</span>
          </span>
        ) : entry.installed ? (
          <span className="tpl-card__badge tpl-card__badge--active">
            <CheckIcon aria-hidden="true" size={10} />
            <span>{t('installedBadge')}</span>
          </span>
        ) : null
      }
      description={entry.description}
      id={entry.id}
      imageFailed={imageFailed}
      isActive={isActive}
      layout={effectiveLayout}
      name={entry.name}
      onImageError={onImageError}
      onQuickPreview={onQuickPreview}
      previewImages={entry.previewImages ?? manifest?.preview.previewImages ?? null}
      previewImageUrl={entry.previewImageUrl ?? manifest?.preview.previewImageUrl ?? null}
      sizeLabel={formatBytes(entry.downloadSizeBytes)}
      swatches={entry.swatches}
      tags={entry.tags}
      testId={`template-marketplace-card-${entry.id}`}
      version={entry.version}
      wireframe={entry.wireframe}
    >
      {entry.installed && !entry.updateAvailable && (
        <LayoutCompanionOptIns
          hasThemeDefaults={hasThemeDefaults}
          layoutId={entry.id}
          onChange={onChangeOptIns}
          optIns={optIns}
          recommendedModsCount={recommendedModsCount}
        />
      )}
    </TemplateCardShell>
  );
};
