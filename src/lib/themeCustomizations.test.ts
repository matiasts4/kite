import { describe, it, expect, beforeEach } from 'vitest';
import {
  ARGOS_FIGURE_OPTIONS,
  BACKDROP_PRESETS,
  BACKDROP_WALLPAPER_URLS,
  DEFAULT_THEME_CUSTOMIZATIONS,
  INSTALLED_WALLPAPER_IDS_CACHE_KEY,
  THEME_CUSTOMIZATIONS_STORAGE_KEY,
  HERO_CHARACTER_OPTIONS,
  HERO_FIGURE_COLOR_PRESETS,
  HERO_FIGURE_OPTIONS,
  LEGACY_HERO_FIGURE_MIGRATIONS,
  VISUAL_THEME_PACKS,
  getHeroCharacterDescriptor,
  getHeroFigureDisplayForCharacter,
  getHeroFigureFamily,
  getThemePackById,
  normalizeHeroCharacterId,
  normalizeHeroFigureId,
  resolveThemeMode,
  getActivePaletteForState,
  resolveEffectiveBackdropPreset,
  resolveEffectiveHeroFigure,
  registerDynamicBackdropPresetId,
  unregisterDynamicBackdropPresetId,
  isValidBackdropPresetId,
  sanitizeThemeCustomizations,
  readThemeCustomizations,
  writeThemeCustomizations,
  applyThemeCustomizationsToDocument,
  pickContrastOnColor,
  resolveModeSafeInkOverride,
  resolveModeSafeSurfaceOverride,
  exportThemeString,
  importThemePayload,
  sanitizeCustomImageUrl,
  resolveActiveDiffColors,
} from './themeCustomizations';

describe('themeCustomizations engine', () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
    document.documentElement.removeAttribute('data-palette');
    document.documentElement.removeAttribute('data-backdrop');
    document.documentElement.removeAttribute('data-figure');
    document.documentElement.removeAttribute('data-surface-glass');
    document.documentElement.removeAttribute('data-daltonized-diffs');
    document.documentElement.removeAttribute('style');
  });

  it('provides 12 rich visual theme packs across dark and light modes', () => {
    expect(VISUAL_THEME_PACKS.length).toBeGreaterThanOrEqual(12);
    const aurora = getThemePackById('aurora-studio');
    expect(aurora.mode).toBe('dark');
    expect(aurora.defaultBackdrop).toBe('aurora-mesh');
    expect(aurora.defaultFigure).toBe('argos-presence');

    const atelier = getThemePackById('warm-atelier');
    expect(atelier.mode).toBe('light');
    expect(atelier.defaultBackdrop).toBe('none');
    expect(atelier.defaultFigure).toBe('argos-presence');

    for (const pack of VISUAL_THEME_PACKS) {
      expect(pack.defaultFigure).toBe('argos-presence');
    }

    expect(getThemePackById('kite-dark').defaultBackdrop).toBe('none');
    expect(getThemePackById('tokyo-night').defaultBackdrop).toBe('aurora-mesh');
    expect(getThemePackById('dracula').defaultBackdrop).toBe('aurora-mesh');
    expect(getThemePackById('github-light').defaultBackdrop).toBe('none');
    expect(getThemePackById('solarized-light').defaultBackdrop).toBe('none');
    expect(getThemePackById('catppuccin-latte').defaultBackdrop).toBe('none');

    const allowedBackdrops = new Set(['aurora-mesh', 'alpine-dusk', 'solar-horizon', 'none']);
    for (const pack of VISUAL_THEME_PACKS) {
      expect(allowedBackdrops.has(pack.defaultBackdrop)).toBe(true);
    }
  });

  it('migrates legacy backdrop presets cleanly and exposes Spanish descriptors', () => {
    expect(
      sanitizeThemeCustomizations({ backdrop: { preset: 'cyber-prism' } }).backdrop.preset
    ).toBe('aurora-mesh');
    expect(
      sanitizeThemeCustomizations({ backdrop: { preset: 'architect-grid' } }).backdrop.preset
    ).toBe('alpine-dusk');
    expect(
      sanitizeThemeCustomizations({ backdrop: { preset: 'editorial-paper' } }).backdrop.preset
    ).toBe('none');

    expect(BACKDROP_PRESETS.map((p) => p.id)).toEqual([
      'theme-default',
      'none',
      'aurora-mesh',
      'alpine-dusk',
      'solar-horizon',
      'event-horizon',
      'lunar-eclipse',
      'astral-nebula',
      'tokyo-rain',
      'misty-forest',
      'cloud-sea',
      'pack-moon-ridge',
      'pack-mist-trail',
      'pack-boreal-summit',
      'pack-twilight-steppe',
      'pack-frost-dawn',
      'custom-image',
    ]);
    expect(BACKDROP_PRESETS.map((p) => p.label)).toEqual([
      'Predeterminado del tema',
      'Lienzo limpio',
      'Aurora Boreal',
      'Crepúsculo Alpino',
      'Horizonte Solar',
      'Horizonte de Eventos',
      'Claro de Luna',
      'Nebulosa Astral',
      'Tokio Sakura',
      'Bosque de Niebla',
      'Pradera Celeste',
      'Luna de la Manada',
      'Senda de Niebla',
      'Cumbre Boreal',
      'Estepa al Crepúsculo',
      'Nieve de Alba',
      'Imagen personalizada',
    ]);
    // Full-res wallpapers are downloaded on demand via the Marketplace (zero pre-bundled /wallpapers/* URLs)
    expect(BACKDROP_WALLPAPER_URLS).toEqual({});

    // Dynamic third-party wallpaper slugs register cleanly and reject reserved/traversal IDs
    registerDynamicBackdropPresetId('custom-sideload-sky');
    expect(isValidBackdropPresetId('custom-sideload-sky')).toBe(true);
    expect(
      sanitizeThemeCustomizations({ backdrop: { preset: 'custom-sideload-sky' } }).backdrop.preset
    ).toBe('custom-sideload-sky');
    unregisterDynamicBackdropPresetId('custom-sideload-sky');
    expect(isValidBackdropPresetId('custom-sideload-sky')).toBe(false);

    registerDynamicBackdropPresetId('../escape');
    registerDynamicBackdropPresetId('default');
    expect(isValidBackdropPresetId('../escape')).toBe(false);
    expect(isValidBackdropPresetId('default')).toBe(false);
    expect(HERO_FIGURE_OPTIONS.map((f) => ({ id: f.id, label: f.label, family: f.family }))).toEqual([
      { id: 'theme-default', label: 'Predeterminado del tema', family: 'default' },
      { id: 'argos-presence', label: 'Argos', family: 'companion' },
      { id: 'none', label: 'Minimalista (Sin figura)', family: 'none' },
    ]);

    expect(HERO_FIGURE_COLOR_PRESETS.map((c) => ({ id: c.id, value: c.value }))).toEqual([
      { id: 'theme', value: null },
      { id: 'pearl', value: '#eef2ff' },
      { id: 'sky', value: '#38bdf8' },
      { id: 'lavender', value: '#a78bfa' },
      { id: 'mint', value: '#34d399' },
      { id: 'coral', value: '#fb7185' },
      { id: 'amber', value: '#fbbf24' },
      { id: 'teal', value: '#2dd4bf' },
    ]);

    expect(LEGACY_HERO_FIGURE_MIGRATIONS['argos-sentinel']).toBe('argos-presence');
    expect(LEGACY_HERO_FIGURE_MIGRATIONS['ghost-classic']).toBe('argos-presence');
    expect(LEGACY_HERO_FIGURE_MIGRATIONS['ghost-wizard']).toBe('argos-presence');
    expect(LEGACY_HERO_FIGURE_MIGRATIONS['ghost-halo']).toBe('argos-presence');
    expect(normalizeHeroFigureId('argos-sentinel')).toBe('argos-presence');
    expect(normalizeHeroFigureId('ghost-classic')).toBe('argos-presence');
    expect(normalizeHeroFigureId('pixel-companion')).toBe('argos-presence');
    expect(normalizeHeroFigureId('kite-ghost')).toBe('argos-presence');
    expect(normalizeHeroFigureId('kite-bird')).toBe('argos-presence');
    expect(normalizeHeroFigureId('kite-owl')).toBe('argos-presence');
    expect(normalizeHeroFigureId('living-orb')).toBe('argos-presence');
    expect(normalizeHeroFigureId('kinetic-dots')).toBe('argos-presence');
    expect(normalizeHeroFigureId('prism-core')).toBe('argos-presence');
    expect(normalizeHeroFigureId('isometric-construct')).toBe('argos-presence');
    expect(normalizeHeroFigureId('unknown-figure')).toBe('theme-default');
    expect(getHeroFigureFamily('argos-presence')).toBe('companion');
    expect(getHeroFigureFamily('none')).toBe('none');
    expect(sanitizeThemeCustomizations({ figure: { style: 'pixel-companion' } }).figure.style).toBe(
      'argos-presence'
    );
    expect(sanitizeThemeCustomizations({ figure: { style: 'ghost-wizard' } }).figure.style).toBe(
      'argos-presence'
    );
    expect(sanitizeThemeCustomizations({ figure: { color: '#eef2ff' } }).figure.color).toBe(
      '#eef2ff'
    );
    expect(sanitizeThemeCustomizations({ figure: { color: 'javascript:alert(1)' } }).figure.color).toBeNull();
  });

  it('resolves light, dark, and system modes and preserves darkThemeId and lightThemeId independently', () => {
    expect(resolveThemeMode('dark', false)).toBe('dark');
    expect(resolveThemeMode('light', true)).toBe('light');
    expect(resolveThemeMode('system', true)).toBe('dark');
    expect(resolveThemeMode('system', false)).toBe('light');

    const state = sanitizeThemeCustomizations({
      appearanceMode: 'dark',
      darkThemeId: 'tokyo-night',
      lightThemeId: 'solarized-light',
    });

    expect(getActivePaletteForState(state, 'dark')).toBe('tokyo-night');
    expect(getActivePaletteForState(state, 'light')).toBe('solarized-light');
  });

  it('resolves theme-default backdrop and figure from the active visual theme pack', () => {
    const pack = getThemePackById('tokyo-night');
    const state = sanitizeThemeCustomizations({
      darkThemeId: 'tokyo-night',
      backdrop: { preset: 'theme-default' },
      figure: { style: 'theme-default' },
    });

    expect(resolveEffectiveBackdropPreset(state, pack)).toBe('aurora-mesh');
    expect(resolveEffectiveHeroFigure(state, pack)).toBe('argos-presence');
  });

  it('applies DOM attributes, glass tokens, contrast, daltonized diffs, and custom overrides', () => {
    const state = sanitizeThemeCustomizations({
      appearanceMode: 'dark',
      darkThemeId: 'dracula',
      backdrop: {
        preset: 'alpine-dusk',
        dimming: 40,
        blur: 12,
        grain: true,
        customImageUrl: '',
      },
      figure: {
        style: 'isometric-construct',
        showWatermark: true,
      },
      surface: {
        translucent: true,
        opacity: 76,
        blur: 22,
        contrast: 68,
      },
      overrides: {
        accent: '#ff55aa',
        surface: '#11131a',
        ink: '#f4f6fb',
        diffAdded: null,
        diffRemoved: null,
        daltonizedDiffs: true,
        uiFont: '"Inter", sans-serif',
        codeFont: '"JetBrains Mono", monospace',
      },
    });

    const applied = applyThemeCustomizationsToDocument(state);
    expect(applied.resolvedMode).toBe('dark');
    expect(applied.activePalette).toBe('dracula');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(document.documentElement.getAttribute('data-palette')).toBe('dracula');
    expect(document.documentElement.getAttribute('data-backdrop')).toBe('alpine-dusk');
    expect(document.documentElement.getAttribute('data-figure')).toBe('argos-presence');
    expect(document.documentElement.getAttribute('data-surface-glass')).toBe('true');
    expect(document.documentElement.getAttribute('data-daltonized-diffs')).toBe('true');
    expect(document.documentElement.style.getPropertyValue('--theme-surface-opacity')).toBe('76%');
    expect(document.documentElement.style.getPropertyValue('--theme-surface-blur')).toBe('22px');
    expect(document.documentElement.style.getPropertyValue('--accent')).toBe('#ff55aa');
    expect(document.documentElement.style.getPropertyValue('--font-sans')).toBe('"Inter", sans-serif');
    expect(document.documentElement.style.getPropertyValue('--font-mono')).toBe('"JetBrains Mono", monospace');
  });

  it('round-trips persistence in localStorage and migrates legacy theme/palette keys', () => {
    localStorage.setItem('kite.theme', 'light');
    localStorage.setItem('kite.palette', 'catppuccin-latte');

    const migrated = readThemeCustomizations();
    expect(migrated.appearanceMode).toBe('light');
    expect(migrated.lightThemeId).toBe('catppuccin-latte');
    expect(migrated.darkThemeId).toBe('kite-dark');

    const updated = {
      ...migrated,
      darkThemeId: 'nord',
    };
    writeThemeCustomizations(updated);
    const reread = readThemeCustomizations();
    expect(reread.darkThemeId).toBe('nord');
    expect(reread.lightThemeId).toBe('catppuccin-latte');
  });

  it('exports and imports kite-theme-v1 strings, external *-theme-v1 strings, and JSON override objects', () => {
    const custom = sanitizeThemeCustomizations({
      ...DEFAULT_THEME_CUSTOMIZATIONS,
      appearanceMode: 'dark',
      darkThemeId: 'aurora-studio',
      figure: { style: 'argos-presence', color: '#a78bfa', showWatermark: false },
      surface: { translucent: true, opacity: 80, blur: 20, contrast: 65 },
      overrides: {
        ...DEFAULT_THEME_CUSTOMIZATIONS.overrides,
        accent: '#38bdf8',
      },
    });

    const exported = exportThemeString(custom);
    expect(exported.startsWith('kite-theme-v1:')).toBe(true);

    const imported = importThemePayload(exported);
    expect(imported.ok).toBe(true);
    if (imported.ok) {
      expect(imported.state.darkThemeId).toBe('aurora-studio');
      expect(imported.state.figure.style).toBe('argos-presence');
      expect(imported.state.figure.color).toBe('#a78bfa');
      expect(imported.state.overrides.accent).toBe('#38bdf8');
      expect(imported.state.surface.contrast).toBe(65);
    }

    // Compatible external *-theme-v1 payload
    const externalV1 =
      'external-theme-v1:{"codeThemeId":"tokyo-night","variant":"dark","theme":{"accent":"#7aa2f7","contrast":72,"fonts":{"code":"JetBrains Mono","ui":"Inter"},"ink":"#c0caf5","opaqueWindows":false,"semanticColors":{"diffAdded":"#4fd6be","diffRemoved":"#f7768e","skill":"#bb9af7"},"surface":"#1a1b26"}}';
    const extResult = importThemePayload(externalV1);
    expect(extResult.ok).toBe(true);
    if (extResult.ok) {
      expect(extResult.state.appearanceMode).toBe('dark');
      expect(extResult.state.darkThemeId).toBe('tokyo-night');
      expect(extResult.state.surface.translucent).toBe(true);
      expect(extResult.state.surface.contrast).toBe(72);
      expect(extResult.state.overrides.accent).toBe('#7aa2f7');
      expect(extResult.state.overrides.diffAdded).toBe('#4fd6be');
    }

    // Invalid payload
    const bad = importThemePayload('not-valid-json');
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.error).toContain('Formato de tema inválido');
    }
  });

  it('sanitizes customImageUrl safely and resolves daltonized/custom diff colors', () => {
    expect(sanitizeCustomImageUrl('https://example.com/wall.png')).toBe('https://example.com/wall.png');
    expect(sanitizeCustomImageUrl('data:image/png;base64,AAAA')).toBe('data:image/png;base64,AAAA');
    expect(sanitizeCustomImageUrl('javascript:alert(1)')).toBe('');
    expect(sanitizeCustomImageUrl('https://x.com/a.png");background:red')).toBe('');

    const daltonizedDark = sanitizeThemeCustomizations({
      ...DEFAULT_THEME_CUSTOMIZATIONS,
      appearanceMode: 'dark',
      overrides: { ...DEFAULT_THEME_CUSTOMIZATIONS.overrides, daltonizedDiffs: true },
    });
    expect(resolveActiveDiffColors(daltonizedDark, 'dark')).toEqual({
      diffAdded: '#38bdf8',
      diffRemoved: '#f59e0b',
      hasCustomDiffColors: true,
    });

    const aurora = sanitizeThemeCustomizations({
      ...DEFAULT_THEME_CUSTOMIZATIONS,
      darkThemeId: 'aurora-studio',
    });
    applyThemeCustomizationsToDocument(aurora);
    expect(document.documentElement.style.getPropertyValue('--sidebar-fill')).toBe('#0a101d');
    expect(document.documentElement.style.getPropertyValue('--diff-addition')).toBe('#34d399');
    expect(document.documentElement.getAttribute('data-surface-glass')).toBe('true');

    // Legacy 0.1.59 default opacity (82) and dimming (24) migrate to translucent 56% and 14%
    const migrated = sanitizeThemeCustomizations({
      backdrop: { preset: 'solar-horizon', dimming: 24, blur: 0 },
      surface: { translucent: false, opacity: 82, blur: 18, contrast: 50 },
    });
    expect(migrated.surface.opacity).toBe(56);
    expect(migrated.backdrop.dimming).toBe(14);
    applyThemeCustomizationsToDocument(migrated);
    expect(document.documentElement.getAttribute('data-surface-glass')).toBe('true');
  });

  it('preserves surface elevation between --pane, --composer, and --menu-plate and keeps --accent-fill solid', () => {
    const aurora = sanitizeThemeCustomizations({
      ...DEFAULT_THEME_CUSTOMIZATIONS,
      appearanceMode: 'dark',
      darkThemeId: 'aurora-studio',
    });
    applyThemeCustomizationsToDocument(aurora);
    expect(document.documentElement.style.getPropertyValue('--pane')).toBe('#0d1424');
    expect(document.documentElement.style.getPropertyValue('--composer')).toBe('');
    expect(document.documentElement.style.getPropertyValue('--menu-plate')).toBe('');
    expect(document.documentElement.style.getPropertyValue('--accent')).toBe('#38bdf8');
    expect(document.documentElement.style.getPropertyValue('--accent-fill')).toBe('');

    const customOverrides = sanitizeThemeCustomizations({
      ...DEFAULT_THEME_CUSTOMIZATIONS,
      appearanceMode: 'dark',
      darkThemeId: 'kite-dark',
      overrides: {
        ...DEFAULT_THEME_CUSTOMIZATIONS.overrides,
        surface: '#11131a',
        accent: '#ff55aa',
      },
    });
    applyThemeCustomizationsToDocument(customOverrides);
    expect(document.documentElement.style.getPropertyValue('--pane')).toBe('#11131a');
    expect(document.documentElement.style.getPropertyValue('--composer')).not.toBe('#11131a');
    expect(document.documentElement.style.getPropertyValue('--composer')).toContain('color-mix');
    expect(document.documentElement.style.getPropertyValue('--menu-plate')).not.toBe('#11131a');
    expect(document.documentElement.style.getPropertyValue('--menu-plate')).toContain('color-mix');
    expect(document.documentElement.style.getPropertyValue('--accent-fill')).toBe('#ff55aa');
    expect(document.documentElement.style.getPropertyValue('--accent-tint')).toContain('color-mix');
  });

  it('exposes Argos Perfil plus the 6 Matte Editorial Pack profiles, auto-migrates retired Argos/Ghosty/Sentinel IDs to argos-hound-profile, and round-trips export/import', () => {
    expect(HERO_CHARACTER_OPTIONS.map((c) => c.id)).toEqual([
      'argos-hound-profile',
      'argos-pack-alpha',
      'argos-pack-tracker',
      'argos-pack-hunter',
      'argos-pack-sentinel',
      'argos-pack-arctic',
      'argos-pack-watcher',
    ]);
    expect(ARGOS_FIGURE_OPTIONS).toHaveLength(7);
    expect(DEFAULT_THEME_CUSTOMIZATIONS.figure.character).toBe('argos-hound-profile');

    expect(normalizeHeroCharacterId(undefined)).toBe('argos-hound-profile');
    expect(normalizeHeroCharacterId('unknown-char')).toBe('argos-hound-profile');
    expect(normalizeHeroCharacterId('ghosty')).toBe('argos-hound-profile');
    expect(normalizeHeroCharacterId('sentinel-scanner')).toBe('argos-hound-profile');
    expect(normalizeHeroCharacterId('sentinel-v-visor')).toBe('argos-hound-profile');
    expect(normalizeHeroCharacterId('argos-hound')).toBe('argos-hound-profile');
    expect(normalizeHeroCharacterId('argos-eye-eclipse')).toBe('argos-hound-profile');
    expect(normalizeHeroCharacterId('argos-eye-prism')).toBe('argos-hound-profile');
    expect(normalizeHeroCharacterId('argos-hound-minimal')).toBe('argos-hound-profile');
    expect(normalizeHeroCharacterId('argos-sigil-abstract')).toBe('argos-hound-profile');
    expect(normalizeHeroCharacterId('argos-hound-profile')).toBe('argos-hound-profile');
    expect(normalizeHeroCharacterId('argos-pack-alpha')).toBe('argos-pack-alpha');
    expect(normalizeHeroCharacterId('argos-pack-tracker')).toBe('argos-pack-tracker');
    expect(normalizeHeroCharacterId('argos-pack-hunter')).toBe('argos-pack-hunter');
    expect(normalizeHeroCharacterId('argos-pack-sentinel')).toBe('argos-pack-sentinel');
    expect(normalizeHeroCharacterId('argos-pack-arctic')).toBe('argos-pack-arctic');
    expect(normalizeHeroCharacterId('argos-pack-watcher')).toBe('argos-pack-watcher');

    // Legacy IDs migrate cleanly to Argos Perfil
    expect(normalizeHeroCharacterId('argos-sentinel')).toBe('argos-hound-profile');
    expect(normalizeHeroCharacterId('argos-optic')).toBe('argos-hound-profile');
    expect(getHeroCharacterDescriptor('argos-hound-profile').label).toBe('1 · Argos Perfil');
    expect(getHeroCharacterDescriptor('argos-pack-alpha').label).toBe('2 · Lobo Alfa');
    expect(getHeroCharacterDescriptor('argos-pack-arctic').label).toBe('6 · Lobo Ártico');

    // Persisted legacy localStorage profile referencing retired figures boots directly into Argos Perfil
    localStorage.setItem(
      'kite.themeCustomizations',
      JSON.stringify({
        ...DEFAULT_THEME_CUSTOMIZATIONS,
        figure: { character: 'argos-eye-eclipse', style: 'ghost-wizard', color: null, showWatermark: false },
      })
    );
    const booted = readThemeCustomizations();
    expect(booted.figure.character).toBe('argos-hound-profile');
    expect(booted.figure.style).toBe('argos-presence');

    const presenceOption = HERO_FIGURE_OPTIONS.find((o) => o.id === 'argos-presence')!;
    expect(getHeroFigureDisplayForCharacter(presenceOption, 'argos-pack-alpha').label).toBe(
      'Lobo Alfa'
    );

    const argosState = sanitizeThemeCustomizations({
      ...DEFAULT_THEME_CUSTOMIZATIONS,
      figure: {
        character: 'argos-pack-arctic',
        style: 'argos-presence',
        color: '#2dd4bf',
        showWatermark: false,
      },
    });
    expect(argosState.figure.character).toBe('argos-pack-arctic');

    applyThemeCustomizationsToDocument(argosState);
    expect(document.documentElement.getAttribute('data-figure-character')).toBe(
      'argos-pack-arctic'
    );

    const exported = exportThemeString(argosState);
    const imported = importThemePayload(exported);
    expect(imported.ok).toBe(true);
    if (imported.ok) {
      expect(imported.state.figure.character).toBe('argos-pack-arctic');
      expect(imported.state.figure.color).toBe('#2dd4bf');
    }
  });

  it('guards custom surface/ink overrides by mode polarity and computes WCAG-safe light/dark accent tokens with clean reset', () => {
    expect(pickContrastOnColor('#facc15')).toBe('#0f172a');
    expect(pickContrastOnColor('#2563eb')).toBe('#ffffff');
    expect(resolveModeSafeSurfaceOverride('#11131a', 'dark')).toBe('#11131a');
    expect(resolveModeSafeSurfaceOverride('#11131a', 'light')).toBeNull();
    expect(resolveModeSafeSurfaceOverride('#f8fafc', 'light')).toBe('#f8fafc');
    expect(resolveModeSafeSurfaceOverride('#f8fafc', 'dark')).toBeNull();
    expect(resolveModeSafeInkOverride('#f4f6fb', 'dark')).toBe('#f4f6fb');
    expect(resolveModeSafeInkOverride('#f4f6fb', 'light')).toBeNull();
    expect(resolveModeSafeInkOverride('#0f172a', 'light')).toBe('#0f172a');
    expect(resolveModeSafeInkOverride('#0f172a', 'dark')).toBeNull();

    // Dark custom surface/ink must NOT leak into Light Mode; light accent hover must darken (#000000) and pick contrast-safe ink
    const switchedToLight = sanitizeThemeCustomizations({
      ...DEFAULT_THEME_CUSTOMIZATIONS,
      appearanceMode: 'light',
      lightThemeId: 'kite-light',
      overrides: {
        ...DEFAULT_THEME_CUSTOMIZATIONS.overrides,
        surface: '#11131a',
        ink: '#f4f6fb',
        accent: '#facc15',
      },
    });
    applyThemeCustomizationsToDocument(switchedToLight);
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    expect(document.documentElement.style.getPropertyValue('--background')).toBe('');
    expect(document.documentElement.style.getPropertyValue('--pane')).toBe('');
    expect(document.documentElement.style.getPropertyValue('--text-primary')).toBe('');
    expect(document.documentElement.style.getPropertyValue('--accent-fill-hover')).toContain('#000000');
    expect(document.documentElement.style.getPropertyValue('--accent-fill-active')).toContain('#000000');
    expect(document.documentElement.style.getPropertyValue('--accent-on-fill')).toBe('#0f172a');
    expect(document.documentElement.style.getPropertyValue('--accent-ink')).toBe('#0f172a');
    expect(document.documentElement.style.getPropertyValue('--focus-ring')).toContain('color-mix');
    expect(document.documentElement.style.getPropertyValue('--selection-fill')).toContain('color-mix');
    expect(document.documentElement.style.getPropertyValue('--accent-fill-ring')).toContain('color-mix');

    // Resetting overrides clears every inline accent token cleanly
    applyThemeCustomizationsToDocument(
      sanitizeThemeCustomizations({
        ...switchedToLight,
        overrides: { ...DEFAULT_THEME_CUSTOMIZATIONS.overrides },
      })
    );
    expect(document.documentElement.style.getPropertyValue('--accent')).toBe('');
    expect(document.documentElement.style.getPropertyValue('--accent-fill')).toBe('');
    expect(document.documentElement.style.getPropertyValue('--accent-fill-hover')).toBe('');
    expect(document.documentElement.style.getPropertyValue('--accent-fill-active')).toBe('');
    expect(document.documentElement.style.getPropertyValue('--accent-on-fill')).toBe('');
    expect(document.documentElement.style.getPropertyValue('--accent-ink')).toBe('');
    expect(document.documentElement.style.getPropertyValue('--focus-ring')).toBe('');
    expect(document.documentElement.style.getPropertyValue('--selection-fill')).toBe('');
    expect(document.documentElement.style.getPropertyValue('--accent-fill-ring')).toBe('');
  });

  it('preserves cached dynamic installed wallpaper preset IDs during readThemeCustomizations on boot', () => {
    unregisterDynamicBackdropPresetId('boot-cached-aurora');
    expect(isValidBackdropPresetId('boot-cached-aurora')).toBe(false);

    localStorage.setItem(
      INSTALLED_WALLPAPER_IDS_CACHE_KEY,
      JSON.stringify(['boot-cached-aurora', '../bad-slug', 'default'])
    );
    localStorage.setItem(
      THEME_CUSTOMIZATIONS_STORAGE_KEY,
      JSON.stringify({
        ...DEFAULT_THEME_CUSTOMIZATIONS,
        backdrop: {
          ...DEFAULT_THEME_CUSTOMIZATIONS.backdrop,
          preset: 'boot-cached-aurora',
        },
      })
    );

    const restored = readThemeCustomizations();
    expect(restored.backdrop.preset).toBe('boot-cached-aurora');
    expect(isValidBackdropPresetId('boot-cached-aurora')).toBe(true);
    expect(isValidBackdropPresetId('../bad-slug')).toBe(false);
    expect(isValidBackdropPresetId('default')).toBe(false);

    unregisterDynamicBackdropPresetId('boot-cached-aurora');
  });
});
