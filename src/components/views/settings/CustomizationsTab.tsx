import React, { useEffect, useRef, useState } from 'react';
import { useMessages, type MessageParams } from '../../../lib/i18n';
import {
  settingsCustomizationMessages,
  type SettingsCustomizationMessageKey,
} from '../../../lib/i18n/messages/settingsCustomization';
import {
  SunIcon,
  MoonIcon,
  MonitorIcon,
  CheckIcon,
  CopyIcon,
  UploadIcon,
  RotateCcwIcon,
} from './icons';
import { ThemeItem, DARK_THEMES, LIGHT_THEMES } from './types';
import { SegmentedIndicator } from '../../ui/SegmentedIndicator';
import { ColorPickerPopover } from '../../ui/ColorPickerPopover';
import { SelectMenu } from '../../ui/SelectMenu';
import {
  AGENT_ACTIVITY_INDICATOR_COLOR_OPTIONS,
  AGENT_ACTIVITY_INDICATOR_OPTIONS,
  AgentStatusIndicator,
  useAgentActivityIndicatorColor,
  useAgentActivityIndicatorStyle,
} from '../../ui/AgentStatusIndicator';
import { SubagentRoleIcon } from '../../ui/SubagentRoleIcon';
import { usePackPixelPreset } from '../../ui/PackCharacterAvatar';
import {
  ensureAllPixelPacksLoaded,
  type PackPixelArchetype,
} from '../../../lib/pack/packPixelPack';
import { getCharacterPackArchetypeMeta, hasCustomArchetypeLabels, useAvailableCharacterPresets } from '../../../lib/pack/characterPackRegistry';
import { openMarketplace } from '../../../lib/marketplaceNav';
import {
  resolveInstalledWallpaperUrl,
  useInstalledWallpapers,
} from '../../../lib/theme/wallpaperRegistry';
import {
  PIXELFX_BUDGET_OPTIONS,
  usePixelFxBudget,
  type PixelFxBudget,
} from '../../../lib/pixelfx/pixelFxPrefs';
import {
  writeAgentActivityIndicatorColor,
  writeAgentActivityIndicatorStyle,
  type AgentActivityIndicatorColor,
} from '../../../lib/kitePrefs';
import {
  ThemeHeroFigure,
  type FigureVoiceState,
  type HeroFigureStatus,
} from '../../theme/ThemeHeroFigure';
import {
  ARGOS_FIGURE_OPTIONS,
  BACKDROP_PRESETS,
  BACKDROP_WALLPAPER_URLS,
  CODE_FONT_OPTIONS,
  DEFAULT_THEME_CUSTOMIZATIONS,
  HERO_FIGURE_COLOR_PRESETS,
  HERO_FIGURE_OPTIONS,
  UI_FONT_OPTIONS,
  exportThemeJson,
  exportThemeString,
  getHeroCharacterDescriptor,
  getThemePackById,
  importThemePayload,
  normalizeHeroCharacterId,
  normalizeHeroFigureId,
  sanitizeCustomImageUrl,
  type AppearanceMode,
  type ConcreteBackdropPresetId,
  type HeroCharacterId,
  type HeroFigureId,
  type KiteThemeCustomizations,
  type KiteThemeOverrides,
} from '../../../lib/themeCustomizations';

interface CustomizationsTabProps {
  mode: 'dark' | 'light';
  appearanceMode?: AppearanceMode;
  palette: string;
  customizations?: KiteThemeCustomizations;
  onToggleMode: (mode: AppearanceMode) => void;
  onSelectTheme: (paletteId: string, mode?: 'dark' | 'light') => void;
  onUpdateCustomizations?: (patch: Partial<KiteThemeCustomizations>) => void;
  onResetThemeOverrides?: () => void;
  onResetAllCustomizations?: () => void;
}

type ColorOverrideKey = 'accent' | 'surface' | 'ink' | 'diffAdded' | 'diffRemoved';

interface ColorOverrideField {
  key: ColorOverrideKey;
  labelKey: SettingsCustomizationMessageKey;
  fallback: (pack: ReturnType<typeof getThemePackById>) => string;
}

const COLOR_OVERRIDE_FIELDS: readonly ColorOverrideField[] = [
  { key: 'accent', labelKey: 'colorOverrideAccent', fallback: (p) => p.tokens.accent },
  { key: 'surface', labelKey: 'colorOverrideSurface', fallback: (p) => p.tokens.pane },
  { key: 'ink', labelKey: 'colorOverrideInk', fallback: (p) => p.tokens.textPrimary },
  { key: 'diffAdded', labelKey: 'colorOverrideDiffAdded', fallback: (p) => p.tokens.diffAddition },
  { key: 'diffRemoved', labelKey: 'colorOverrideDiffRemoved', fallback: (p) => p.tokens.diffDeletion },
];

const INDICATOR_COPY_KEYS: Record<
  string,
  { labelKey: SettingsCustomizationMessageKey; blurbKey: SettingsCustomizationMessageKey }
> = {
  'matrix-grid': { labelKey: 'indMatrixGridLabel', blurbKey: 'indMatrixGridBlurb' },
  'signal-bars': { labelKey: 'indSignalBarsLabel', blurbKey: 'indSignalBarsBlurb' },
  'pulse-aura': { labelKey: 'indPulseAuraLabel', blurbKey: 'indPulseAuraBlurb' },
  'kite-diamond': { labelKey: 'indKiteDiamondLabel', blurbKey: 'indKiteDiamondBlurb' },
  'matrix-3x3': { labelKey: 'indMatrix3x3Label', blurbKey: 'indMatrix3x3Blurb' },
  'wave-dots': { labelKey: 'indWaveDotsLabel', blurbKey: 'indWaveDotsBlurb' },
  'radar-sweep': { labelKey: 'indRadarSweepLabel', blurbKey: 'indRadarSweepBlurb' },
  'chevron-flow': { labelKey: 'indChevronFlowLabel', blurbKey: 'indChevronFlowBlurb' },
};

const INDICATOR_COLOR_KEYS: Record<string, SettingsCustomizationMessageKey> = {
  status: 'indColorStatus',
  accent: 'indColorAccent',
  cyan: 'indColorCyan',
  violet: 'indColorViolet',
  amber: 'indColorAmber',
  rose: 'indColorRose',
  neutral: 'indColorNeutral',
};

const THEME_BADGE_KEYS: Record<string, SettingsCustomizationMessageKey> = {
  'kite-dark': 'themeBadgeStudio',
  'aurora-studio': 'themeBadgeAtmospheric',
  'ember-editorial': 'themeBadgeEditorial',
  'tokyo-night': 'themeBadgeScene',
  'catppuccin-mocha': 'themeBadgeScene',
  nord: 'themeBadgeArctic',
  dracula: 'themeBadgeScene',
  'kite-light': 'themeBadgeStudio',
  'warm-atelier': 'themeBadgeEditorial',
  'catppuccin-latte': 'themeBadgeScene',
  'solarized-light': 'themeBadgePaper',
  'github-light': 'themeBadgeCrisp',
};

const THEME_BLURB_KEYS: Record<string, SettingsCustomizationMessageKey> = {
  'kite-dark': 'themeBlurbKiteDark',
  'aurora-studio': 'themeBlurbAuroraStudio',
  'ember-editorial': 'themeBlurbEmberEditorial',
  'tokyo-night': 'themeBlurbTokyoNight',
  'catppuccin-mocha': 'themeBlurbCatppuccinMocha',
  nord: 'themeBlurbNord',
  dracula: 'themeBlurbDracula',
  'kite-light': 'themeBlurbKiteLight',
  'warm-atelier': 'themeBlurbWarmAtelier',
  'catppuccin-latte': 'themeBlurbCatppuccinLatte',
  'solarized-light': 'themeBlurbSolarizedLight',
  'github-light': 'themeBlurbGitHubLight',
};

const BACKDROP_COPY_KEYS: Record<
  string,
  { labelKey: SettingsCustomizationMessageKey; blurbKey: SettingsCustomizationMessageKey }
> = {
  'theme-default': { labelKey: 'backdropThemeDefaultLabel', blurbKey: 'backdropThemeDefaultBlurb' },
  none: { labelKey: 'backdropNoneLabel', blurbKey: 'backdropNoneBlurb' },
  'aurora-mesh': { labelKey: 'backdropAuroraLabel', blurbKey: 'backdropAuroraBlurb' },
  'alpine-dusk': { labelKey: 'backdropAlpineLabel', blurbKey: 'backdropAlpineBlurb' },
  'solar-horizon': { labelKey: 'backdropSolarLabel', blurbKey: 'backdropSolarBlurb' },
  'event-horizon': { labelKey: 'backdropEventLabel', blurbKey: 'backdropEventBlurb' },
  'lunar-eclipse': { labelKey: 'backdropLunarLabel', blurbKey: 'backdropLunarBlurb' },
  'astral-nebula': { labelKey: 'backdropAstralLabel', blurbKey: 'backdropAstralBlurb' },
  'tokyo-rain': { labelKey: 'backdropTokyoLabel', blurbKey: 'backdropTokyoBlurb' },
  'misty-forest': { labelKey: 'backdropMistyLabel', blurbKey: 'backdropMistyBlurb' },
  'cloud-sea': { labelKey: 'backdropCloudSeaLabel', blurbKey: 'backdropCloudSeaBlurb' },
  'pack-moon-ridge': { labelKey: 'backdropPackMoonLabel', blurbKey: 'backdropPackMoonBlurb' },
  'pack-mist-trail': { labelKey: 'backdropPackMistLabel', blurbKey: 'backdropPackMistBlurb' },
  'pack-boreal-summit': { labelKey: 'backdropPackBorealLabel', blurbKey: 'backdropPackBorealBlurb' },
  'pack-twilight-steppe': { labelKey: 'backdropPackTwilightLabel', blurbKey: 'backdropPackTwilightBlurb' },
  'pack-frost-dawn': { labelKey: 'backdropPackFrostLabel', blurbKey: 'backdropPackFrostBlurb' },
  'custom-image': { labelKey: 'backdropCustomImageLabel', blurbKey: 'backdropCustomImageBlurb' },
};

const CHARACTER_COPY_KEYS: Record<
  HeroCharacterId,
  {
    labelKey: SettingsCustomizationMessageKey;
    shortKey: SettingsCustomizationMessageKey;
    blurbKey: SettingsCustomizationMessageKey;
  }
> = {
  'argos-hound-profile': { labelKey: 'charArgosLabel', shortKey: 'charArgosShort', blurbKey: 'charArgosBlurb' },
  'argos-pack-alpha': { labelKey: 'charAlphaLabel', shortKey: 'charAlphaShort', blurbKey: 'charAlphaBlurb' },
  'argos-pack-tracker': { labelKey: 'charTrackerLabel', shortKey: 'charTrackerShort', blurbKey: 'charTrackerBlurb' },
  'argos-pack-hunter': { labelKey: 'charHunterLabel', shortKey: 'charHunterShort', blurbKey: 'charHunterBlurb' },
  'argos-pack-sentinel': { labelKey: 'charSentinelLabel', shortKey: 'charSentinelShort', blurbKey: 'charSentinelBlurb' },
  'argos-pack-arctic': { labelKey: 'charArcticLabel', shortKey: 'charArcticShort', blurbKey: 'charArcticBlurb' },
  'argos-pack-watcher': { labelKey: 'charWatcherLabel', shortKey: 'charWatcherShort', blurbKey: 'charWatcherBlurb' },
};

const HERO_ID_TO_ARCHETYPE: Record<HeroCharacterId, PackPixelArchetype> = {
  'argos-hound-profile': 'coordinator',
  'argos-pack-alpha': 'alpha',
  'argos-pack-tracker': 'tracker',
  'argos-pack-hunter': 'hunter',
  'argos-pack-sentinel': 'sentinel',
  'argos-pack-arctic': 'arctic',
  'argos-pack-watcher': 'watcher',
};

const PIXELFX_BUDGET_LABEL_KEYS: Record<PixelFxBudget, SettingsCustomizationMessageKey> = {
  balanced: 'pixelFxBudgetBalanced',
  eco: 'pixelFxBudgetEco',
  off: 'pixelFxBudgetOff',
};

const FIGURE_COLOR_KEYS: Record<string, SettingsCustomizationMessageKey> = {
  theme: 'figColorTheme',
  pearl: 'figColorPearl',
  sky: 'figColorSky',
  lavender: 'figColorLavender',
  mint: 'figColorMint',
  coral: 'figColorCoral',
  amber: 'figColorAmber',
  teal: 'figColorTeal',
};

const UI_FONT_LABEL_KEYS: Record<string, SettingsCustomizationMessageKey> = {
  default: 'uiFontDefault',
  inter: 'uiFontInter',
  'editorial-serif': 'uiFontEditorialSerif',
  humanist: 'uiFontHumanist',
  accessible: 'uiFontAccessible',
};

const CODE_FONT_LABEL_KEYS: Record<string, SettingsCustomizationMessageKey> = {
  default: 'codeFontDefault',
};

type ImportStatusState =
  | { tone: 'ok' | 'error'; key: SettingsCustomizationMessageKey; params?: MessageParams }
  | { tone: 'ok' | 'error'; rawText: string };

function mapImportError(error: string): ImportStatusState {
  if (error.startsWith('Pega primero')) return { tone: 'error', key: 'importErrEmpty' };
  if (error.startsWith('Formato de tema inválido')) return { tone: 'error', key: 'importErrInvalid' };
  if (error.startsWith('El paquete del tema')) return { tone: 'error', key: 'importErrObject' };
  if (error.startsWith('Esquema de tema no reconocido')) return { tone: 'error', key: 'importErrUnrecognized' };
  return { tone: 'error', rawText: error };
}

function mapImportSummary(
  summary: string,
  t: (key: SettingsCustomizationMessageKey, params?: MessageParams) => string
): ImportStatusState {
  const nativeMatch = /^Tema (.+) importado \(modo (claro|oscuro|sistema)\)$/.exec(summary);
  if (nativeMatch) {
    const modeWordKey: SettingsCustomizationMessageKey =
      nativeMatch[2] === 'claro'
        ? 'modeWordLight'
        : nativeMatch[2] === 'oscuro'
          ? 'modeWordDark'
          : 'modeWordSystem';
    return {
      tone: 'ok',
      key: 'importSummaryNative',
      params: { name: nativeMatch[1], mode: t(modeWordKey) },
    };
  }
  const portableMatch = /^Tema portátil (claro|oscuro) importado(.*)$/.exec(summary);
  if (portableMatch) {
    const variantKey: SettingsCustomizationMessageKey =
      portableMatch[1] === 'claro' ? 'modeWordLight' : 'modeWordDark';
    return {
      tone: 'ok',
      key: 'importSummaryPortable',
      params: { variant: t(variantKey), suffix: portableMatch[2] ?? '' },
    };
  }
  const overridesMatch = /^Ajustes de tema importados \((.+)\)$/.exec(summary);
  if (overridesMatch) {
    const rawLabel = overridesMatch[1];
    const label =
      rawLabel === 'claro'
        ? t('modeWordLight')
        : rawLabel === 'oscuro'
          ? t('modeWordDark')
          : rawLabel;
    return {
      tone: 'ok',
      key: 'importSummaryOverrides',
      params: { label },
    };
  }
  return { tone: 'ok', rawText: summary };
}

interface SwitchRowProps {
  id: string;
  title: string;
  description: string;
  checked: boolean;
  onToggle: () => void;
}

const SwitchSettingRow: React.FC<SwitchRowProps> = ({
  id,
  title,
  description,
  checked,
  onToggle,
}) => (
  <div className="ui-card__row settings-row">
    <div className="settings-row__copy">
      <h3 className="settings-row__title" id={`${id}-label`}>
        {title}
      </h3>
      <p>{description}</p>
    </div>
    <div className="settings-row__control">
      <button
        aria-checked={checked}
        aria-labelledby={`${id}-label`}
        className="ui-switch"
        onClick={onToggle}
        role="switch"
        type="button"
      >
        <span aria-hidden="true" className="ui-switch__knob" />
      </button>
    </div>
  </div>
);

interface RangeRowProps {
  id: string;
  title: string;
  description: string;
  min: number;
  max: number;
  value: number;
  unit?: string;
  disabled?: boolean;
  onChange: (next: number) => void;
}

const RangeSettingRow: React.FC<RangeRowProps> = ({
  id,
  title,
  description,
  min,
  max,
  value,
  unit = '',
  disabled = false,
  onChange,
}) => (
  <div className="ui-card__row settings-row">
    <div className="settings-row__copy">
      <label className="settings-row__title" htmlFor={id}>
        {title}
      </label>
      <p>{description}</p>
    </div>
    <div className="settings-row__control customizations-slider-control">
      <input
        aria-label={title}
        className="customizations-range"
        disabled={disabled}
        id={id}
        max={max}
        min={min}
        onChange={(e) => onChange(Number(e.target.value))}
        type="range"
        value={value}
      />
      <span className="customizations-slider-value">
        {value}
        {unit}
      </span>
    </div>
  </div>
);

export const CustomizationsTab: React.FC<CustomizationsTabProps> = ({
  mode,
  appearanceMode,
  palette,
  customizations = DEFAULT_THEME_CUSTOMIZATIONS,
  onToggleMode,
  onSelectTheme,
  onUpdateCustomizations,
  onResetThemeOverrides,
  onResetAllCustomizations,
}) => {
  const { t } = useMessages(settingsCustomizationMessages);
  const effectiveAppearanceMode: AppearanceMode =
    appearanceMode ?? customizations.appearanceMode ?? mode;
  const activePack = getThemePackById(palette);
  const darkPack = getThemePackById(customizations.darkThemeId);
  const lightPack = getThemePackById(customizations.lightThemeId);
  const activeCharacterId: HeroCharacterId = normalizeHeroCharacterId(
    customizations.figure.character
  );
  const activeCharacterMeta = getHeroCharacterDescriptor(activeCharacterId);

  const [customUrlDraft, setCustomUrlDraft] = useState(customizations.backdrop.customImageUrl);
  const [importDraft, setImportDraft] = useState('');
  const [importStatus, setImportStatus] = useState<ImportStatusState | null>(null);
  const [copyFeedbackKey, setCopyFeedbackKey] = useState<
    'copiedThemeStringFeedback' | 'copiedFallbackFeedback' | null
  >(null);
  const [labStatus, setLabStatus] = useState<HeroFigureStatus>('idle');
  const [labVoiceState, setLabVoiceState] = useState<FigureVoiceState>('idle');
  const [labPulseKey, setLabPulseKey] = useState(0);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const indicatorStyle = useAgentActivityIndicatorStyle();
  const indicatorColor = useAgentActivityIndicatorColor();
  const [packPixelPreset, setPackPixelPreset] = usePackPixelPreset();
  const [pixelFxBudget, setPixelFxBudget] = usePixelFxBudget();
  const installedWallpapers = useInstalledWallpapers();
  const availableCharacterPresets = useAvailableCharacterPresets({ studio3d: t('pixelPresetStudio3D'), pack: t('pixelPresetPack'), prowl: t('pixelPresetProwl') });
  useEffect(() => {
    void ensureAllPixelPacksLoaded();
  }, []);
  const isCustomIndicatorHex = /^#[0-9a-fA-F]{6}$/.test(indicatorColor);
  const INDICATOR_PRESET_HEX: Record<string, string> = {
    status: '#4ade80',
    accent: customizations.overrides.accent ?? activePack.tokens.accent,
    cyan: '#38bdf8',
    violet: '#a78bfa',
    amber: '#fbbf24',
    rose: '#fb7185',
    neutral: '#a3a3a3',
  };
  const customIndicatorColorValue = isCustomIndicatorHex
    ? indicatorColor
    : INDICATOR_PRESET_HEX[indicatorColor] ?? '#4ade80';

  useEffect(() => {
    setCustomUrlDraft(customizations.backdrop.customImageUrl);
  }, [customizations.backdrop.customImageUrl]);

  const updateBackdrop = (patch: Partial<KiteThemeCustomizations['backdrop']>) => {
    onUpdateCustomizations?.({
      backdrop: { ...customizations.backdrop, ...patch },
    });
  };

  const updateFigure = (patch: Partial<KiteThemeCustomizations['figure']>) => {
    onUpdateCustomizations?.({
      figure: { ...customizations.figure, ...patch },
    });
  };

  const updateSurface = (patch: Partial<KiteThemeCustomizations['surface']>) => {
    onUpdateCustomizations?.({
      surface: { ...customizations.surface, ...patch },
    });
  };

  const updateOverrides = (patch: Partial<KiteThemeOverrides>) => {
    onUpdateCustomizations?.({
      overrides: { ...customizations.overrides, ...patch },
    });
  };

  const handleApplyCustomUrl = () => {
    const trimmed = customUrlDraft.trim();
    if (!trimmed) {
      updateBackdrop({ preset: 'custom-image', customImageUrl: '' });
      setImportStatus(null);
      return;
    }
    const safe = sanitizeCustomImageUrl(trimmed);
    if (!safe) {
      setImportStatus({
        tone: 'error',
        key: 'backdropInvalidUrl',
      });
      return;
    }
    setImportStatus(null);
    updateBackdrop({ preset: 'custom-image', customImageUrl: safe });
  };

  const handleImageFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? sanitizeCustomImageUrl(reader.result) : '';
      if (result) {
        setCustomUrlDraft(result);
        updateBackdrop({ preset: 'custom-image', customImageUrl: result });
      }
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const handleCopyThemeString = async () => {
    const payload = exportThemeString(customizations);
    try {
      await navigator.clipboard?.writeText(payload);
      setCopyFeedbackKey('copiedThemeStringFeedback');
    } catch {
      setImportDraft(payload);
      setCopyFeedbackKey('copiedFallbackFeedback');
    }
    window.setTimeout(() => setCopyFeedbackKey(null), 2200);
  };

  const handleExportJson = () => {
    const json = exportThemeJson(customizations);
    setImportDraft(json);
    if (typeof Blob !== 'undefined' && typeof URL.createObjectURL === 'function') {
      try {
        const blob = new Blob([json], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `${activePack.id}-theme.json`;
        link.click();
        URL.revokeObjectURL(url);
      } catch {
        // Fallback already populated importDraft.
      }
    }
    setImportStatus({
      tone: 'ok',
      key: 'exportJsonStatus',
      params: { name: activePack.name },
    });
  };

  const handleImportTheme = () => {
    const res = importThemePayload(importDraft, customizations);
    if (!res.ok) {
      setImportStatus(mapImportError(res.error));
      return;
    }
    onUpdateCustomizations?.(res.state);
    setImportStatus(mapImportSummary(res.summary, t));
  };

  const renderThemeCard = (theme: ThemeItem) => {
    const isThemeActive = palette === theme.id;
    const pack = getThemePackById(theme.id);
    const backdropPreset = BACKDROP_PRESETS.find((p) => p.id === pack.defaultBackdrop);

    const previewStyle = {
      '--background': pack.tokens.background,
      '--pane': pack.tokens.pane,
      '--sidebar-fill': pack.tokens.sidebar,
      '--text-primary': pack.tokens.textPrimary,
      '--text-secondary': pack.tokens.textSecondary,
      '--accent': pack.tokens.accent,
      '--accent-fill': pack.tokens.accent,
      '--accent-on-fill': theme.mode === 'light' ? '#ffffff' : '#090a0c',
    } as React.CSSProperties;

    return (
      <button
        key={theme.id}
        aria-pressed={isThemeActive}
        className="theme-card"
        onClick={() => onSelectTheme(theme.id, theme.mode)}
        type="button"
      >
        <span
          aria-hidden="true"
          className="theme-preview theme-preview--rich"
          data-palette={theme.id}
          data-surface-glass={pack.defaultTranslucent ? 'true' : 'false'}
          data-theme={theme.mode}
          style={previewStyle}
        >
          {pack.defaultBackdrop !== 'none' && (
            <span
              aria-hidden="true"
              className="theme-preview__backdrop"
              data-backdrop-preset={pack.defaultBackdrop}
              style={{
                background: backdropPreset?.previewGradient ?? pack.tokens.background,
              }}
            />
          )}
          <span className="theme-preview__rail">
            <span className="theme-preview__row theme-preview__row--selected">
              <span className="theme-preview__dot" data-status="running" />
              <span className="theme-preview__line theme-preview__line--primary" />
            </span>
            <span className="theme-preview__row">
              <span className="theme-preview__dot" data-status="waiting" />
              <span className="theme-preview__line" />
            </span>
            <span className="theme-preview__row">
              <span className="theme-preview__dot" data-status="idle" />
              <span className="theme-preview__line theme-preview__line--short" />
            </span>
          </span>
          <span className="theme-preview__pane">
            <span className="theme-preview__pane-header">
              <span className="theme-preview__line theme-preview__line--primary" />
              <ThemeHeroFigure
                character={activeCharacterId}
                color={null}
                figure={pack.defaultFigure}
                paletteId={pack.id}
                variant="miniature"
              />
            </span>
            <span className="theme-preview__line theme-preview__line--short" />
            <span className="theme-preview__footer">
              <span className="theme-preview__pill">
                <span className="theme-preview__label" />
              </span>
              <span className="theme-preview__swatches">
                <span
                  className="theme-preview__swatch-dot"
                  style={{ background: pack.tokens.diffAddition }}
                />
                <span
                  className="theme-preview__swatch-dot"
                  style={{ background: pack.tokens.diffDeletion }}
                />
              </span>
            </span>
          </span>
        </span>

        <span className="theme-card__meta">
          <span className="theme-card__copy">
            <span className="theme-card__title-row">
              <span className="theme-card__name">{theme.name}</span>
              {theme.badge && (
                <span className="theme-card__badge">
                  {THEME_BADGE_KEYS[theme.id] ? t(THEME_BADGE_KEYS[theme.id]) : theme.badge}
                </span>
              )}
            </span>
            <span className="theme-card__blurb">
              {THEME_BLURB_KEYS[theme.id] ? t(THEME_BLURB_KEYS[theme.id]) : theme.blurb}
            </span>
          </span>
          {isThemeActive && (
            <span className="theme-card__active" title={t('activeLabel')}>
              <CheckIcon aria-hidden="true" size={14} strokeWidth={2.5} />
              <span className="sr-only">{t('activeLabel')}</span>
            </span>
          )}
        </span>
      </button>
    );
  };

  return (
    <>
      {/* 1. Appearance Mode & Independent Memory */}
      <section className="settings-group">
        <h2 className="settings-group__title">{t('appearanceHeading')}</h2>
        <div className="ui-card">
          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('modeTitle')}</h3>
              <p>
                {t('modeDescription', { dark: darkPack.name, light: lightPack.name })}
              </p>
            </div>
            <div className="settings-row__control">
              <fieldset aria-label={t('appearanceModeAria')} className="ui-segmented">
                <button
                  aria-pressed={effectiveAppearanceMode === 'light'}
                  className="ui-segmented__item"
                  onClick={() => onToggleMode('light')}
                  type="button"
                >
                  {effectiveAppearanceMode === 'light' && (
                    <SegmentedIndicator group="settings-customizations-mode" />
                  )}
                  <span aria-hidden="true" className="ui-segmented__icon">
                    <SunIcon size={12} strokeWidth={2} />
                  </span>
                  <span>{t('modeLight')}</span>
                </button>
                <button
                  aria-pressed={effectiveAppearanceMode === 'dark'}
                  className="ui-segmented__item"
                  onClick={() => onToggleMode('dark')}
                  type="button"
                >
                  {effectiveAppearanceMode === 'dark' && (
                    <SegmentedIndicator group="settings-customizations-mode" />
                  )}
                  <span aria-hidden="true" className="ui-segmented__icon">
                    <MoonIcon size={12} strokeWidth={2} />
                  </span>
                  <span>{t('modeDark')}</span>
                </button>
                <button
                  aria-pressed={effectiveAppearanceMode === 'system'}
                  className="ui-segmented__item"
                  onClick={() => onToggleMode('system')}
                  type="button"
                >
                  {effectiveAppearanceMode === 'system' && (
                    <SegmentedIndicator group="settings-customizations-mode" />
                  )}
                  <span aria-hidden="true" className="ui-segmented__icon">
                    <MonitorIcon size={12} strokeWidth={2} />
                  </span>
                  <span>{t('modeSystem')}</span>
                </button>
              </fieldset>
            </div>
          </div>
        </div>
      </section>

      {/* 1b. Agent Activity Indicator Gallery, Color & Compact Live Preview */}
      <section aria-labelledby="agent-activity-indicator-heading" className="settings-group">
        <h2 className="settings-group__title" id="agent-activity-indicator-heading">
          {t('indicatorHeading')}
        </h2>
        <div className="ui-card">
          <div className="ui-card__row settings-row settings-row--stacked customizations-indicator-card__row">
            <div className="customizations-indicator-grid" role="group" aria-label={t('indicatorStyleAria')}>
              {AGENT_ACTIVITY_INDICATOR_OPTIONS.map((option) => {
                const active = indicatorStyle === option.id;
                const copyKeys = INDICATOR_COPY_KEYS[option.id];
                const label = copyKeys ? t(copyKeys.labelKey) : option.label;
                const blurb = copyKeys ? t(copyKeys.blurbKey) : option.blurb;
                return (
                  <button
                    key={option.id}
                    aria-pressed={active}
                    className="customizations-indicator-tile"
                    onClick={() => writeAgentActivityIndicatorStyle(option.id)}
                    title={blurb}
                    type="button"
                  >
                    <AgentStatusIndicator status="running" size={14} variant={option.id} />
                    <span className="customizations-indicator-tile__label">{label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="ui-card__row settings-row customizations-indicator-card__row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('indicatorColorTitle')}</h3>
              <p>{t('indicatorColorDesc')}</p>
            </div>
            <div className="customizations-indicator-colors" role="group" aria-label={t('indicatorColorAria')}>
              {AGENT_ACTIVITY_INDICATOR_COLOR_OPTIONS.slice(0, 2).map((opt) => {
                const active = indicatorColor === opt.id;
                const labelKey = INDICATOR_COLOR_KEYS[opt.id];
                const label = labelKey ? t(labelKey) : opt.label;
                return (
                  <button
                    key={opt.id}
                    aria-pressed={active}
                    className="customizations-indicator-color-pill"
                    onClick={() => writeAgentActivityIndicatorColor(opt.id)}
                    type="button"
                  >
                    <span
                      aria-hidden="true"
                      className="customizations-indicator-color-dot"
                      style={{ '--swatch-bg': opt.swatch } as React.CSSProperties}
                    />
                    <span>{label}</span>
                  </button>
                );
              })}

              <span className="customizations-indicator-color-swatches">
                {AGENT_ACTIVITY_INDICATOR_COLOR_OPTIONS.slice(2).map((opt) => {
                  const active = indicatorColor === opt.id;
                  const labelKey = INDICATOR_COLOR_KEYS[opt.id];
                  const label = labelKey ? t(labelKey) : opt.label;
                  return (
                    <button
                      key={opt.id}
                      aria-label={label}
                      aria-pressed={active}
                      className="customizations-indicator-swatch"
                      onClick={() => writeAgentActivityIndicatorColor(opt.id)}
                      title={label}
                      type="button"
                    >
                      <span
                        aria-hidden="true"
                        className="customizations-indicator-swatch__fill"
                        style={{ '--swatch-bg': opt.swatch } as React.CSSProperties}
                      />
                    </button>
                  );
                })}
                <ColorPickerPopover
                  active={isCustomIndicatorHex}
                  ariaLabel={t('indicatorCustomAria')}
                  dialogLabel={t('indicatorCustomDialogAria')}
                  onChange={(nextHex) =>
                    writeAgentActivityIndicatorColor(nextHex as AgentActivityIndicatorColor)
                  }
                  title={t('indicatorCustomTitle')}
                  triggerVariant="compact"
                  value={customIndicatorColorValue}
                />
                {isCustomIndicatorHex && (
                  <span className="customizations-indicator-custom__hex">{indicatorColor}</span>
                )}
              </span>
            </div>
          </div>

          <div className="ui-card__row customizations-indicator-preview-row">
            <span className="customizations-indicator-preview-row__label">{t('previewLabel')}</span>
            <div
              className="customizations-indicator-preview"
              data-testid="agent-indicator-live-preview"
            >
              <span className="customizations-indicator-preview__chip">
                <span>{t('previewChipSubagents')}</span>
                <AgentStatusIndicator status="running" size={11} />
                <span className="customizations-indicator-preview__count">2</span>
              </span>

              <span className="customizations-indicator-preview__chip">
                <SubagentRoleIcon scope="autonomous-agent" typeName="research" role="Explorer" size={13} />
                <span>{t('previewChipExplorer')}</span>
                <AgentStatusIndicator status="running" size={14} />
                <span className="customizations-indicator-preview__time">0:14</span>
              </span>

              <span className="customizations-indicator-preview__chip">
                <span>{t('previewChipAuth')}</span>
                <AgentStatusIndicator status="running" size={14} />
              </span>
            </div>
          </div>
        </div>
      </section>

      {/* 2. Dark & Light Visual Theme Packs */}
      <section aria-labelledby="theme-group-dark" className="settings-group">
        <h2 className="settings-group__title" id="theme-group-dark">
          {t('darkThemesHeading')}
        </h2>
        <div className="theme-grid">{DARK_THEMES.map(renderThemeCard)}</div>
        <p className="settings-note">
          {mode === 'dark' ? t('darkThemesActiveNote') : t('darkThemesSwitchNote')}
        </p>
      </section>

      <section aria-labelledby="theme-group-light" className="settings-group">
        <h2 className="settings-group__title" id="theme-group-light">
          {t('lightThemesHeading')}
        </h2>
        <div className="theme-grid">{LIGHT_THEMES.map(renderThemeCard)}</div>
        <p className="settings-note">
          {mode === 'light' ? t('lightThemesActiveNote') : t('lightThemesSwitchNote')}
        </p>
      </section>

      {/* 3. Stage Backdrop & Atmosphere */}
      <section className="settings-group">
        <h2 className="settings-group__title">{t('backdropHeading')}</h2>
        <div className="customizations-picker-grid" data-testid="backdrop-picker-grid">
          {BACKDROP_PRESETS.filter(
            (preset) =>
              preset.id === 'theme-default' ||
              preset.id === 'none' ||
              preset.id === 'custom-image',
          ).map((preset) => {
            const active = customizations.backdrop.preset === preset.id;
            const resolvedPresetId: ConcreteBackdropPresetId =
              preset.id === 'theme-default' ? activePack.defaultBackdrop : preset.id;
            const wallpaperUrl =
              resolveInstalledWallpaperUrl(resolvedPresetId) ??
              BACKDROP_WALLPAPER_URLS[resolvedPresetId];
            const copyKeys = BACKDROP_COPY_KEYS[preset.id];
            const label = copyKeys ? t(copyKeys.labelKey) : preset.label;
            const blurb = copyKeys ? t(copyKeys.blurbKey) : preset.blurb;
            return (
              <button
                key={preset.id}
                aria-pressed={active}
                className="customizations-preset-tile"
                data-testid={`backdrop-preset-${preset.id}`}
                onClick={() => updateBackdrop({ preset: preset.id })}
                type="button"
              >
                <span
                  aria-hidden="true"
                  className="customizations-preset-tile__swatch"
                  style={
                    wallpaperUrl
                      ? {
                          backgroundImage: `url("${wallpaperUrl}"), ${preset.previewGradient}`,
                          backgroundSize: 'cover',
                          backgroundPosition: 'center',
                        }
                      : { background: preset.previewGradient }
                  }
                />
                <span className="customizations-preset-tile__copy">
                  <span className="customizations-preset-tile__label">{label}</span>
                  <span className="customizations-preset-tile__blurb">{blurb}</span>
                </span>
              </button>
            );
          })}

          {installedWallpapers.map((item) => {
            const active = customizations.backdrop.preset === item.dto.id;
            const copyKeys = BACKDROP_COPY_KEYS[item.dto.id];
            const label = copyKeys ? t(copyKeys.labelKey) : item.dto.name;
            const blurb = copyKeys ? t(copyKeys.blurbKey) : item.dto.description;
            return (
              <button
                key={item.dto.id}
                aria-pressed={active}
                className="customizations-preset-tile"
                data-testid={`backdrop-preset-${item.dto.id}`}
                onClick={() => updateBackdrop({ preset: item.dto.id })}
                type="button"
              >
                <span
                  aria-hidden="true"
                  className="customizations-preset-tile__swatch"
                  style={{
                    backgroundImage: `url("${item.previewUrl}"), ${item.dto.previewGradient}`,
                    backgroundSize: 'cover',
                    backgroundPosition: 'center',
                  }}
                />
                <span className="customizations-preset-tile__copy">
                  <span className="customizations-preset-tile__label">{label}</span>
                  <span className="customizations-preset-tile__blurb">{blurb}</span>
                </span>
              </button>
            );
          })}

          <button
            className="customizations-preset-tile customizations-preset-tile--marketplace"
            data-testid="customizations-browse-wallpaper-marketplace"
            onClick={() => openMarketplace({ pillar: 'wallpapers', subTab: 'gallery' })}
            type="button"
          >
            <span
              aria-hidden="true"
              className="customizations-preset-tile__swatch customizations-preset-tile__swatch--marketplace"
            >
              +
            </span>
            <span className="customizations-preset-tile__copy">
              <span className="customizations-preset-tile__label">
                {t('backdropBrowseMarketplaceLabel')}
              </span>
              <span className="customizations-preset-tile__blurb">
                {t('backdropBrowseMarketplaceBlurb')}
              </span>
            </span>
          </button>
        </div>

        <div className="ui-card">
          <div className="ui-card__row settings-row settings-row--stacked">
            <div className="settings-row__copy">
              <label className="settings-row__title" htmlFor="custom-wallpaper-url">
                {t('backdropCustomTitle')}
              </label>
              <p>{t('backdropCustomDesc')}</p>
            </div>
            <div className="customizations-inline-actions">
              <input
                aria-label={t('backdropCustomUrlAria')}
                className="ui-field customizations-url-input"
                id="custom-wallpaper-url"
                onChange={(e) => setCustomUrlDraft(e.target.value)}
                placeholder={t('backdropCustomUrlPlaceholder')}
                type="url"
                value={customUrlDraft}
              />
              <button
                className="secondary-button customizations-btn-md"
                onClick={handleApplyCustomUrl}
                type="button"
              >
                {t('backdropApplyImage')}
              </button>
              <button
                className="secondary-button customizations-btn-md"
                onClick={() => fileInputRef.current?.click()}
                type="button"
              >
                <UploadIcon aria-hidden="true" size={13} />
                {t('backdropUploadFile')}
              </button>
              <input
                accept="image/png,image/jpeg,image/webp,image/gif"
                aria-label={t('backdropUploadAria')}
                className="sr-only"
                onChange={handleImageFileUpload}
                ref={fileInputRef}
                type="file"
              />
            </div>
          </div>

          <RangeSettingRow
            description={t('backdropDimmingDesc')}
            id="backdrop-dimming-slider"
            max={100}
            min={0}
            onChange={(dimming) => updateBackdrop({ dimming })}
            title={t('backdropDimmingTitle')}
            unit="%"
            value={customizations.backdrop.dimming}
          />
          <RangeSettingRow
            description={t('backdropBlurDesc')}
            id="backdrop-blur-slider"
            max={32}
            min={0}
            onChange={(blur) => updateBackdrop({ blur })}
            title={t('backdropBlurTitle')}
            unit="px"
            value={customizations.backdrop.blur}
          />
          <SwitchSettingRow
            checked={customizations.backdrop.grain}
            description={t('backdropGrainDesc')}
            id="backdrop-grain-switch"
            onToggle={() => updateBackdrop({ grain: !customizations.backdrop.grain })}
            title={t('backdropGrainTitle')}
          />
        </div>
      </section>

      {/* 4. Argos Optical Presence & Architectural Watermark */}
      <section className="settings-group">
        <h2 className="settings-group__title">{t('argosHeading')}</h2>

        {(() => {
          const normalizedStyle = normalizeHeroFigureId(customizations.figure.style);
          const resolvedStyle: HeroFigureId =
            normalizedStyle === 'theme-default' ? activePack.defaultFigure : normalizedStyle;
          const previewFigure: HeroFigureId =
            resolvedStyle === 'none' ? 'argos-presence' : resolvedStyle;
          const previewTitle =
            resolvedStyle === 'none'
              ? t('figureNoneShort')
              : CHARACTER_COPY_KEYS[activeCharacterId]
                ? t(CHARACTER_COPY_KEYS[activeCharacterId].shortKey)
                : activeCharacterMeta.shortLabel;
          const figureColor = customizations.figure.color ?? null;
          const presetHexSet = new Set(
            HERO_FIGURE_COLOR_PRESETS.map((p) => p.value?.toLowerCase()).filter(Boolean)
          );
          const isCustomFigureColor = Boolean(
            figureColor && !presetHexSet.has(figureColor.toLowerCase())
          );
          const activeAccentHex = customizations.overrides.accent ?? activePack.tokens.accent;
          const customFigureColorPickerVal =
            figureColor && /^#[0-9a-fA-F]{6}$/.test(figureColor)
              ? figureColor
              : /^#[0-9a-fA-F]{6}$/.test(activeAccentHex)
                ? activeAccentHex
                : '#5c8fff';

          const labStatePills: readonly {
            id: string;
            labelKey: SettingsCustomizationMessageKey;
            status?: HeroFigureStatus;
            voiceState?: FigureVoiceState;
            isGreet?: boolean;
          }[] = [
            { id: 'idle', labelKey: 'stateIdle', status: 'idle' },
            { id: 'listening', labelKey: 'stateListening', voiceState: 'listening' },
            { id: 'thinking', labelKey: 'stateThinking', status: 'thinking' },
            { id: 'writing', labelKey: 'stateWriting', status: 'writing' },
            { id: 'needsYou', labelKey: 'stateNeedsYou', status: 'needsYou' },
            { id: 'speaking', labelKey: 'stateSpeaking', voiceState: 'speaking' },
            { id: 'greet', labelKey: 'stateGreet', isGreet: true },
          ];

          const noneOption = HERO_FIGURE_OPTIONS.find((f) => f.id === 'none');

          return (
            <>
              <div className="ui-card customizations-lab" data-testid="presence-live-preview">
                <div className="ui-card__row settings-row settings-row--stacked">
                  <div className="customizations-lab__header">
                    <div className="settings-row__copy">
                      <h3 className="settings-row__title">
                        {t('interactivePreviewTitle', { title: previewTitle })}
                      </h3>
                      <p>{t('interactivePreviewDesc')}</p>
                    </div>
                    <div
                      aria-label={t('liveStatesAria')}
                      className="customizations-lab__states"
                      role="group"
                    >
                      {labStatePills.map((pill) => {
                        const pressed = pill.voiceState
                          ? labVoiceState === pill.voiceState
                          : !pill.isGreet && labVoiceState === 'idle' && labStatus === pill.status;
                        return (
                          <button
                            key={pill.id}
                            aria-pressed={pill.isGreet ? undefined : pressed}
                            className="customizations-lab__state-pill"
                            onClick={() => {
                              if (pill.isGreet) {
                                setLabVoiceState('idle');
                                setLabStatus('idle');
                                setLabPulseKey((k) => k + 1);
                              } else if (pill.voiceState) {
                                setLabStatus('idle');
                                setLabVoiceState(pill.voiceState);
                              } else if (pill.status) {
                                setLabVoiceState('idle');
                                setLabStatus(pill.status);
                              }
                            }}
                            type="button"
                          >
                            {t(pill.labelKey)}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="customizations-lab__stage customizations-lab__stage--single">
                    {resolvedStyle === 'none' ? (
                      <div className="customizations-lab__minimal-preview">
                        <span className="customizations-figure-tile__none">Aa</span>
                        <span>{t('minimalPreviewActive')}</span>
                      </div>
                    ) : (
                      <ThemeHeroFigure
                        character={activeCharacterId}
                        color={figureColor}
                        figure={previewFigure}
                        mood={labStatus === 'writing' ? 'curious' : 'idle'}
                        paletteId={activePack.id}
                        status={labStatus}
                        triggerKey={`preview-${activeCharacterId}-${previewFigure}-${labPulseKey}`}
                        variant="hero"
                        voiceLevel={
                          labVoiceState === 'speaking'
                            ? 0.72
                            : labVoiceState === 'listening'
                              ? 0.56
                              : 0
                        }
                        voiceState={labVoiceState}
                      />
                    )}
                  </div>
                </div>

                <div className="ui-card__row settings-row">
                  <div className="settings-row__copy">
                    <h3 className="settings-row__title">{t('opticalColorTitle')}</h3>
                    <p>{t('opticalColorDesc')}</p>
                  </div>
                  <div
                    className="customizations-indicator-colors"
                    role="group"
                    aria-label={t('opticalColorAria')}
                  >
                    {HERO_FIGURE_COLOR_PRESETS.slice(0, 1).map((opt) => {
                      const labelKey = FIGURE_COLOR_KEYS[opt.id];
                      const label = labelKey ? t(labelKey) : opt.label;
                      return (
                        <button
                          key={opt.id}
                          aria-pressed={figureColor === null}
                          className="customizations-indicator-color-pill"
                          onClick={() => updateFigure({ color: null })}
                          type="button"
                        >
                          <span
                            aria-hidden="true"
                            className="customizations-indicator-color-dot"
                            style={{ '--swatch-bg': opt.swatch } as React.CSSProperties}
                          />
                          <span>{label}</span>
                        </button>
                      );
                    })}

                    <span className="customizations-indicator-color-swatches">
                      {HERO_FIGURE_COLOR_PRESETS.slice(1).map((opt) => {
                        const active =
                          Boolean(figureColor && opt.value) &&
                          figureColor!.toLowerCase() === opt.value!.toLowerCase();
                        const labelKey = FIGURE_COLOR_KEYS[opt.id];
                        const label = labelKey ? t(labelKey) : opt.label;
                        return (
                          <button
                            key={opt.id}
                            aria-label={label}
                            aria-pressed={active}
                            className="customizations-indicator-swatch"
                            onClick={() => updateFigure({ color: opt.value })}
                            title={label}
                            type="button"
                          >
                            <span
                              aria-hidden="true"
                              className="customizations-indicator-swatch__fill"
                              style={{ '--swatch-bg': opt.swatch } as React.CSSProperties}
                            />
                          </button>
                        );
                      })}
                      <ColorPickerPopover
                        active={isCustomFigureColor}
                        ariaLabel={t('opticalCustomAria')}
                        dialogLabel={t('opticalCustomDialogAria')}
                        onChange={(nextHex) => updateFigure({ color: nextHex })}
                        title={t('indicatorCustomTitle')}
                        triggerVariant="compact"
                        value={customFigureColorPickerVal}
                      />
                      {isCustomFigureColor && (
                        <span className="customizations-indicator-custom__hex">{figureColor}</span>
                      )}
                    </span>
                  </div>
                </div>

                <div className="ui-card__row settings-row settings-row--stacked">
                  <div className="settings-row__copy">
                    <h3 className="settings-row__title">{t('pixelPresetTitle')}</h3>
                    <p>{t('pixelPresetDesc')}</p>
                  </div>
                  <div
                    aria-label={t('pixelPresetAria')}
                    className="customizations-lab__states"
                    data-testid="customizations-pixel-preset-toggle"
                    role="group"
                  >
                    {availableCharacterPresets.map((item) => (
                      <button
                        key={item.id}
                        aria-pressed={packPixelPreset === item.id}
                        className="customizations-lab__state-pill"
                        data-testid={`customizations-pixel-preset-${item.id}`}
                        onClick={() => setPackPixelPreset(item.id)}
                        type="button"
                      >
                        {item.name}
                      </button>
                    ))}
                    <button
                      className="customizations-lab__state-pill customizations-lab__state-pill--marketplace"
                      data-testid="customizations-browse-character-marketplace"
                      onClick={() => openMarketplace({ pillar: 'characters', subTab: 'gallery' })}
                      type="button"
                    >
                      {t('pixelPresetBrowseMarketplace')}
                    </button>
                  </div>
                </div>

                <div className="ui-card__row settings-row">
                  <div className="settings-row__copy">
                    <h3 className="settings-row__title">{t('pixelFxBudgetTitle')}</h3>
                    <p>{t('pixelFxBudgetDesc')}</p>
                  </div>
                  <div
                    aria-label={t('pixelFxBudgetAria')}
                    className="customizations-lab__states"
                    data-testid="customizations-pixelfx-budget-toggle"
                    role="group"
                  >
                    {PIXELFX_BUDGET_OPTIONS.map((budgetId) => (
                      <button
                        key={budgetId}
                        aria-pressed={pixelFxBudget === budgetId}
                        className="customizations-lab__state-pill"
                        data-testid={`customizations-pixelfx-budget-${budgetId}`}
                        onClick={() => setPixelFxBudget(budgetId)}
                        type="button"
                      >
                        {t(PIXELFX_BUDGET_LABEL_KEYS[budgetId])}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="customizations-figure-grid" data-testid="figure-gallery">
                {ARGOS_FIGURE_OPTIONS.map((variantOpt, idx) => {
                  const active =
                    normalizedStyle !== 'none' && activeCharacterId === variantOpt.id;
                  const charKeys = CHARACTER_COPY_KEYS[variantOpt.id];
                  const isCustomPack = hasCustomArchetypeLabels(packPixelPreset);
                  const customMeta = isCustomPack
                    ? getCharacterPackArchetypeMeta(
                        packPixelPreset,
                        HERO_ID_TO_ARCHETYPE[variantOpt.id],
                      )
                    : null;
                  const label = customMeta
                    ? `${idx + 1} · ${customMeta.label}`
                    : charKeys
                      ? t(charKeys.labelKey)
                      : variantOpt.label;
                  const blurb = customMeta
                    ? customMeta.subtitle
                    : charKeys
                      ? t(charKeys.blurbKey)
                      : variantOpt.blurb;
                  return (
                    <button
                      key={variantOpt.id}
                      aria-pressed={active}
                      className="customizations-figure-tile"
                      data-figure-character={variantOpt.id}
                      data-figure-family="argos"
                      data-testid={`argos-variation-${variantOpt.id}`}
                      onClick={() =>
                        updateFigure({
                          character: variantOpt.id,
                          style: normalizedStyle === 'none' ? 'theme-default' : normalizedStyle,
                        })
                      }
                      type="button"
                    >
                      <span aria-hidden="true" className="customizations-figure-tile__art">
                        <ThemeHeroFigure
                          character={variantOpt.id}
                          color={figureColor}
                          figure="argos-presence"
                          paletteId={activePack.id}
                          variant="card"
                        />
                      </span>
                      <span className="customizations-figure-tile__label">{label}</span>
                      {variantOpt.badge && (
                        <span className="customizations-figure-tile__badge">
                          {variantOpt.badge}
                        </span>
                      )}
                      <span className="customizations-figure-tile__blurb">{blurb}</span>
                    </button>
                  );
                })}
                {noneOption && (
                  <button
                    key={noneOption.id}
                    aria-pressed={normalizedStyle === 'none'}
                    className="customizations-figure-tile"
                    data-figure-character={activeCharacterId}
                    data-figure-family={noneOption.family}
                    onClick={() => updateFigure({ style: 'none' })}
                    type="button"
                  >
                    <span aria-hidden="true" className="customizations-figure-tile__art">
                      <span className="customizations-figure-tile__none">Aa</span>
                    </span>
                    <span className="customizations-figure-tile__label">{t('figureNoneShort')}</span>
                    <span className="customizations-figure-tile__blurb">{t('figureNoneBlurb')}</span>
                  </button>
                )}
              </div>
            </>
          );
        })()}

        <div className="ui-card">
          <SwitchSettingRow
            checked={customizations.figure.showWatermark}
            description={t('watermarkDesc')}
            id="figure-watermark-switch"
            onToggle={() => updateFigure({ showWatermark: !customizations.figure.showWatermark })}
            title={t('watermarkTitle')}
          />
        </div>
      </section>

      {/* 5. Translucent Surfaces & Contrast */}
      <section className="settings-group">
        <h2 className="settings-group__title">{t('surfacesHeading')}</h2>
        <div className="ui-card">
          <SwitchSettingRow
            checked={customizations.surface.translucent}
            description={t('translucentDesc')}
            id="surface-translucent-switch"
            onToggle={() => updateSurface({ translucent: !customizations.surface.translucent })}
            title={t('translucentTitle')}
          />
          <RangeSettingRow
            description={t('panelOpacityDesc')}
            id="surface-opacity-slider"
            max={95}
            min={15}
            onChange={(opacity) => updateSurface({ opacity })}
            title={t('panelOpacityTitle')}
            unit="%"
            value={customizations.surface.opacity}
          />
          <RangeSettingRow
            description={t('panelBlurDesc')}
            id="surface-blur-slider"
            max={32}
            min={0}
            onChange={(blur) => updateSurface({ blur })}
            title={t('panelBlurTitle')}
            unit="px"
            value={customizations.surface.blur}
          />
          <RangeSettingRow
            description={t('contrastDesc')}
            id="surface-contrast-slider"
            max={100}
            min={0}
            onChange={(contrast) => updateSurface({ contrast })}
            title={t('contrastTitle')}
            unit=""
            value={customizations.surface.contrast}
          />
        </div>
      </section>

      {/* 6. Color Overrides, Daltonized Diffs & Typography */}
      <section className="settings-group">
        <h2 className="settings-group__title">{t('advancedHeading')}</h2>
        <div className="ui-card">
          <div className="ui-card__row settings-row settings-row--stacked">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('customColorsTitle')}</h3>
              <p>{t('customColorsDesc')}</p>
            </div>
            <div className="customizations-color-grid">
              {COLOR_OVERRIDE_FIELDS.map((field) => {
                const currentVal = customizations.overrides[field.key];
                const effectiveHex = currentVal ?? field.fallback(activePack);
                const fieldLabel = t(field.labelKey);
                return (
                  <div key={field.key} className="customizations-color-chip">
                    <label
                      className="customizations-color-chip__label"
                      htmlFor={`override-color-${field.key}`}
                    >
                      {fieldLabel}
                    </label>
                    <div className="customizations-color-chip__controls">
                      <ColorPickerPopover
                        active={Boolean(currentVal)}
                        ariaLabel={t('customColorForAria', { label: fieldLabel })}
                        dialogLabel={t('colorDialogForAria', { label: fieldLabel })}
                        id={`override-color-${field.key}`}
                        onChange={(nextHex) => updateOverrides({ [field.key]: nextHex })}
                        triggerVariant="chip"
                        value={/^#[0-9a-fA-F]{6}$/.test(effectiveHex) ? effectiveHex : '#5c8fff'}
                      />
                      <span className="customizations-color-chip__hex">
                        {currentVal ?? t('themeTokenFallback')}
                      </span>
                      {currentVal && (
                        <button
                          aria-label={t('clearColorAria', { label: fieldLabel })}
                          className="ghost-button customizations-clear-btn"
                          onClick={() => updateOverrides({ [field.key]: null })}
                          type="button"
                        >
                          {t('clearAction')}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <SwitchSettingRow
            checked={customizations.overrides.daltonizedDiffs}
            description={t('daltonizedDiffsDesc')}
            id="daltonized-diffs-switch"
            onToggle={() =>
              updateOverrides({ daltonizedDiffs: !customizations.overrides.daltonizedDiffs })
            }
            title={t('daltonizedDiffsTitle')}
          />

          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title" id="ui-font-select-label">
                {t('uiFontTitle')}
              </h3>
              <p>{t('uiFontDesc')}</p>
            </div>
            <div className="settings-row__control settings-row__control--menu">
              <SelectMenu
                className="settings-select"
                label={t('uiFontTitle')}
                onSelect={(id) => {
                  const chosen = UI_FONT_OPTIONS.find((opt) => opt.id === id);
                  updateOverrides({ uiFont: chosen?.value ?? null });
                }}
                rows={UI_FONT_OPTIONS.map((opt) => ({
                  id: opt.id,
                  title: UI_FONT_LABEL_KEYS[opt.id] ? t(UI_FONT_LABEL_KEYS[opt.id]) : opt.label,
                  badge: opt.sample,
                }))}
                value={
                  UI_FONT_OPTIONS.find((opt) => opt.value === customizations.overrides.uiFont)?.id ??
                  'default'
                }
              />
            </div>
          </div>

          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title" id="code-font-select-label">
                {t('codeFontTitle')}
              </h3>
              <p>{t('codeFontDesc')}</p>
            </div>
            <div className="settings-row__control settings-row__control--menu">
              <SelectMenu
                className="settings-select"
                label={t('codeFontTitle')}
                onSelect={(id) => {
                  const chosen = CODE_FONT_OPTIONS.find((opt) => opt.id === id);
                  updateOverrides({ codeFont: chosen?.value ?? null });
                }}
                rows={CODE_FONT_OPTIONS.map((opt) => ({
                  id: opt.id,
                  title: CODE_FONT_LABEL_KEYS[opt.id] ? t(CODE_FONT_LABEL_KEYS[opt.id]) : opt.label,
                  badge: opt.sample,
                }))}
                value={
                  CODE_FONT_OPTIONS.find((opt) => opt.value === customizations.overrides.codeFont)
                    ?.id ?? 'default'
                }
              />
            </div>
          </div>

          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('resetCustomizationTitle')}</h3>
              <p>{t('resetCustomizationDesc')}</p>
            </div>
            <div className="settings-row__control">
              <button
                className="secondary-button customizations-btn-md"
                onClick={() => onResetThemeOverrides?.()}
                type="button"
              >
                <RotateCcwIcon aria-hidden="true" size={13} />
                {t('resetColorsFontsBtn')}
              </button>
              <button
                className="ghost-button customizations-btn-md"
                onClick={() => onResetAllCustomizations?.()}
                type="button"
              >
                {t('resetAllBtn')}
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* 7. Portable Theme Import / Export */}
      <section className="settings-group">
        <h2 className="settings-group__title">{t('portableHeading')}</h2>
        <div className="ui-card">
          <div className="ui-card__row settings-row settings-row--stacked">
            <div className="settings-row__copy">
              <label className="settings-row__title" htmlFor="theme-import-textarea">
                {t('portableLabel')}
              </label>
              <p>
                {t('portableDescPrefix')} <code>kite-theme-v1:{'{...}'}</code>
                {t('portableDescMid')} <code>*-theme-v1</code> {t('portableDescSuffix')}
              </p>
            </div>
            <div className="customizations-inline-actions">
              <button
                className="secondary-button customizations-btn-md"
                onClick={() => void handleCopyThemeString()}
                type="button"
              >
                <CopyIcon aria-hidden="true" size={13} />
                {copyFeedbackKey ? t(copyFeedbackKey) : t('copyThemeStringBtn')}
              </button>
              <button
                className="secondary-button customizations-btn-md"
                onClick={handleExportJson}
                type="button"
              >
                {t('exportJsonBtn')}
              </button>
            </div>
            <textarea
              aria-label={t('importTextareaAria')}
              className="ui-field ui-field--area customizations-import-textarea"
              id="theme-import-textarea"
              onChange={(e) => setImportDraft(e.target.value)}
              placeholder={t('importTextareaPlaceholder')}
              rows={3}
              value={importDraft}
            />
            <div className="customizations-import-footer">
              <button
                className="primary-button customizations-btn-md"
                onClick={handleImportTheme}
                type="button"
              >
                {t('importThemeBtn')}
              </button>
              {importStatus && (
                <span
                  className={`customizations-status customizations-status--${importStatus.tone}`}
                  role="status"
                >
                  {'key' in importStatus
                    ? t(importStatus.key, importStatus.params)
                    : importStatus.rawText}
                </span>
              )}
            </div>
          </div>
        </div>
      </section>
    </>
  );
};

export const AppearanceTab = CustomizationsTab;
