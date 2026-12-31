import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, cleanup, render, screen, fireEvent, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';
import { CustomizationsTab } from './CustomizationsTab';
import {
  BACKDROP_PRESETS,
  DEFAULT_THEME_CUSTOMIZATIONS,
  VISUAL_THEME_PACKS,
  sanitizeThemeCustomizations,
  type KiteThemeCustomizations,
} from '../../../lib/themeCustomizations';
import {
  clearInstalledWallpapersForTest,
  registerInstalledWallpaperRuntime,
} from '../../../lib/theme/wallpaperRegistry';
import {
  clearInstalledStudio3DPacksForTests,
  clearStudio3DPackOverridesForTests,
  installStudio3DPack,
  resolveStudio3DPackBot,
} from '../../../lib/pack/studio3dCharacterPacks';
import {
  getStudio3DPrefs,
  resetStudio3DPrefsForTests,
} from '../../agent-presence/studio3d/studio3dPrefs';

describe('CustomizationsTab UI overhaul', () => {
  beforeEach(() => {
    localStorage.clear();
    clearInstalledWallpapersForTest();
    resetAppLocaleForTests('es');
  });

  afterEach(() => {
    clearInstalledWallpapersForTest();
    cleanup();
    resetAppLocaleForTests();
  });

  it('renders 3-mode switcher (Claro, Oscuro, Sistema) and all 12 rich Visual Theme Pack miniature cards', async () => {
    const user = userEvent.setup();
    const onToggleMode = vi.fn();
    const onSelectTheme = vi.fn();

    render(
      <CustomizationsTab
        mode="dark"
        appearanceMode="dark"
        palette="kite-dark"
        customizations={DEFAULT_THEME_CUSTOMIZATIONS}
        onToggleMode={onToggleMode}
        onSelectTheme={onSelectTheme}
        onUpdateCustomizations={vi.fn()}
        onResetThemeOverrides={vi.fn()}
        onResetAllCustomizations={vi.fn()}
      />
    );

    const lightBtn = screen.getByRole('button', { name: /^Claro$/i });
    const darkBtn = screen.getByRole('button', { name: /^Oscuro$/i });
    const systemBtn = screen.getByRole('button', { name: /^Sistema$/i });
    expect(darkBtn).toHaveAttribute('aria-pressed', 'true');
    expect(lightBtn).toHaveAttribute('aria-pressed', 'false');
    expect(systemBtn).toHaveAttribute('aria-pressed', 'false');

    await user.click(systemBtn);
    expect(onToggleMode).toHaveBeenCalledWith('system');

    for (const pack of VISUAL_THEME_PACKS) {
      expect(screen.getByText(pack.name)).toBeInTheDocument();
    }

    expect(document.querySelectorAll('[data-testid^="stage-backdrop"]')).toHaveLength(0);
    expect(document.querySelectorAll('.theme-preview__backdrop').length).toBeGreaterThan(0);

    const auroraCard = screen.getByRole('button', { name: /Aurora Studio/i });
    await user.click(auroraCard);
    expect(onSelectTheme).toHaveBeenCalledWith('aurora-studio', 'dark');
  });

  it('configures Stage Backdrop presets, custom image URL, dimming, blur, grain, Hero Figures, and watermark', async () => {
    const user = userEvent.setup();
    const onUpdateCustomizations = vi.fn();

    const state: KiteThemeCustomizations = sanitizeThemeCustomizations({
      ...DEFAULT_THEME_CUSTOMIZATIONS,
      backdrop: {
        ...DEFAULT_THEME_CUSTOMIZATIONS.backdrop,
        preset: 'custom-image',
        customImageUrl: '',
      },
    });

    render(
      <CustomizationsTab
        mode="dark"
        appearanceMode="dark"
        palette="kite-dark"
        customizations={state}
        onToggleMode={vi.fn()}
        onSelectTheme={vi.fn()}
        onUpdateCustomizations={onUpdateCustomizations}
        onResetThemeOverrides={vi.fn()}
        onResetAllCustomizations={vi.fn()}
      />
    );

    // Only built-ins + installed wallpapers + Browse Wallpapers Marketplace CTA appear in Settings
    expect(screen.getByTestId('customizations-browse-wallpaper-marketplace')).toBeInTheDocument();
    expect(screen.queryByTestId('backdrop-preset-aurora-mesh')).not.toBeInTheDocument();

    act(() => {
      registerInstalledWallpaperRuntime({
        id: 'aurora-mesh',
        name: 'Aurora Mesh',
        version: '1.0.0',
        description: 'Aurora curtains over midnight indigo.',
        author: 'Kite Studio',
        minKiteVersion: '0.1.128',
        category: 'atmospheric',
        tone: 'dark',
        tags: ['aurora'],
        image: 'wallpaper.jpg',
        previewImage: 'preview.jpg',
        width: 1920,
        height: 1080,
        previewGradient: 'linear-gradient(135deg, #061326 0%, #0d3b66 100%)',
        swatches: ['#061326', '#0d3b66'],
        diskSizeBytes: 228_300,
        sha256: 'a'.repeat(64),
        installedAtMs: 1700000000,
      });
    });

    const auroraPreset = BACKDROP_PRESETS.find((p) => p.id === 'aurora-mesh');
    expect(auroraPreset).toBeDefined();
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
    const auroraBtn = screen.getByTestId('backdrop-preset-aurora-mesh');
    expect(auroraBtn).toHaveTextContent(auroraPreset!.label);
    await user.click(auroraBtn);
    expect(onUpdateCustomizations).toHaveBeenCalledWith(
      expect.objectContaining({
        backdrop: expect.objectContaining({ preset: 'aurora-mesh' }),
      })
    );

    const urlInput = screen.getByLabelText(/URL de imagen de fondo personalizada/i);
    fireEvent.change(urlInput, { target: { value: 'https://example.com/bg.png' } });
    await user.click(screen.getByRole('button', { name: /Aplicar imagen/i }));
    expect(onUpdateCustomizations).toHaveBeenCalledWith(
      expect.objectContaining({
        backdrop: expect.objectContaining({
          preset: 'custom-image',
          customImageUrl: 'https://example.com/bg.png',
        }),
      })
    );

    const dimSlider = screen.getByLabelText(/Atenuación del fondo/i);
    fireEvent.change(dimSlider, { target: { value: '60' } });
    expect(onUpdateCustomizations).toHaveBeenCalledWith(
      expect.objectContaining({
        backdrop: expect.objectContaining({ dimming: 60 }),
      })
    );

    const blurSlider = screen.getByLabelText(/Desenfoque del fondo/i);
    fireEvent.change(blurSlider, { target: { value: '14' } });
    expect(onUpdateCustomizations).toHaveBeenCalledWith(
      expect.objectContaining({
        backdrop: expect.objectContaining({ blur: 14 }),
      })
    );

    await user.click(screen.getByRole('switch', { name: /Grano de película/i }));
    expect(onUpdateCustomizations).toHaveBeenCalledWith(
      expect.objectContaining({
        backdrop: expect.objectContaining({ grain: true }),
      })
    );

    // Argos Perfil & La Manada profile selection & optical light color controls
    await user.click(screen.getByTestId('argos-variation-argos-pack-alpha'));
    expect(onUpdateCustomizations).toHaveBeenCalledWith(
      expect.objectContaining({
        figure: expect.objectContaining({ character: 'argos-pack-alpha' }),
      })
    );

    await user.click(screen.getByRole('button', { name: /^Minimalista \(Sin figura\)/i }));
    expect(onUpdateCustomizations).toHaveBeenCalledWith(
      expect.objectContaining({
        figure: expect.objectContaining({ style: 'none' }),
      })
    );

    await user.click(screen.getByRole('button', { name: /^Blanco óptico$/i }));
    expect(onUpdateCustomizations).toHaveBeenCalledWith(
      expect.objectContaining({
        figure: expect.objectContaining({ color: '#eef2ff' }),
      })
    );

    await user.click(screen.getByRole('button', { name: /Color del tema/i }));
    expect(onUpdateCustomizations).toHaveBeenCalledWith(
      expect.objectContaining({
        figure: expect.objectContaining({ color: null }),
      })
    );

    await user.click(screen.getByRole('button', { name: /Color personalizado del visor de Argos/i }));
    const visorHexInput = screen.getByLabelText(/Código hexadecimal/i);
    fireEvent.change(visorHexInput, { target: { value: '#a78bfa' } });
    expect(onUpdateCustomizations).toHaveBeenCalledWith(
      expect.objectContaining({
        figure: expect.objectContaining({ color: '#a78bfa' }),
      })
    );

    const livePreview = screen.getByTestId('presence-live-preview');
    expect(livePreview).toBeInTheDocument();
    expect(screen.getByTestId('figure-gallery')).toBeInTheDocument();
    expect(screen.queryByTestId('figure-character-switcher')).not.toBeInTheDocument();
    expect(screen.queryByTestId('character-option-ghosty')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /^Escribiendo$/i }));
    expect(livePreview.querySelector('[data-status="writing"]')).not.toBeNull();

    await user.click(screen.getByRole('button', { name: /^Pensando$/i }));
    expect(livePreview.querySelector('[data-status="thinking"]')).not.toBeNull();

    await user.click(screen.getByRole('button', { name: /^Atención$/i }));
    expect(livePreview.querySelector('[data-status="needsYou"]')).not.toBeNull();

    await user.click(screen.getByRole('button', { name: /^Saludar$/i }));
    expect(livePreview.querySelector('[data-reaction="greeting"]')).not.toBeNull();

    await user.click(screen.getByRole('button', { name: /^Reposo$/i }));
    expect(livePreview.querySelector('[data-status="idle"]')).not.toBeNull();

    await user.click(screen.getByRole('switch', { name: /Marca de agua en el fondo/i }));
    expect(onUpdateCustomizations).toHaveBeenCalledWith(
      expect.objectContaining({
        figure: expect.objectContaining({ showWatermark: true }),
      })
    );
  });

  it('renders Argos Perfil + 6 Matte Editorial Pack profile cards + Minimalista, retires legacy figures, and drives live Reposo/Escuchando/Pensando/Voz preview states', async () => {
    const user = userEvent.setup();
    const onUpdateCustomizations = vi.fn();

    const { rerender } = render(
      <CustomizationsTab
        mode="dark"
        appearanceMode="dark"
        palette="kite-dark"
        customizations={DEFAULT_THEME_CUSTOMIZATIONS}
        onToggleMode={vi.fn()}
        onSelectTheme={vi.fn()}
        onUpdateCustomizations={onUpdateCustomizations}
        onResetThemeOverrides={vi.fn()}
        onResetAllCustomizations={vi.fn()}
      />
    );

    // Ghosty and retired legacy figures are permanently removed
    expect(screen.queryByTestId('figure-character-switcher')).not.toBeInTheDocument();
    expect(screen.queryByTestId('character-option-ghosty')).not.toBeInTheDocument();
    expect(screen.queryByText(/Ghosty/i)).not.toBeInTheDocument();
    expect(screen.queryByTestId('argos-variation-argos-hound')).not.toBeInTheDocument();
    expect(screen.queryByTestId('argos-variation-argos-eye-eclipse')).not.toBeInTheDocument();
    expect(screen.queryByTestId('argos-variation-argos-eye-prism')).not.toBeInTheDocument();
    expect(screen.queryByTestId('argos-variation-argos-hound-minimal')).not.toBeInTheDocument();
    expect(screen.queryByTestId('argos-variation-argos-sigil-abstract')).not.toBeInTheDocument();

    // Argos Perfil + 6 Pack profile cards + 1 Minimalista card = 8 tiles
    const gallery = screen.getByTestId('figure-gallery');
    expect(gallery.querySelectorAll('button')).toHaveLength(8);
    expect(screen.getByTestId('argos-variation-argos-hound-profile')).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(screen.getByTestId('argos-variation-argos-pack-alpha')).toBeInTheDocument();
    expect(screen.getByTestId('argos-variation-argos-pack-tracker')).toBeInTheDocument();
    expect(screen.getByTestId('argos-variation-argos-pack-hunter')).toBeInTheDocument();
    expect(screen.getByTestId('argos-variation-argos-pack-sentinel')).toBeInTheDocument();
    expect(screen.getByTestId('argos-variation-argos-pack-arctic')).toBeInTheDocument();
    expect(screen.getByTestId('argos-variation-argos-pack-watcher')).toBeInTheDocument();

    await user.click(screen.getByTestId('argos-variation-argos-pack-arctic'));
    expect(onUpdateCustomizations).toHaveBeenCalledWith(
      expect.objectContaining({
        figure: expect.objectContaining({ character: 'argos-pack-arctic' }),
      })
    );

    await user.click(screen.getByTestId('argos-variation-argos-pack-watcher'));
    expect(onUpdateCustomizations).toHaveBeenCalledWith(
      expect.objectContaining({
        figure: expect.objectContaining({ character: 'argos-pack-watcher' }),
      })
    );

    // Rerender with Pack Arctic active to verify Reposo / Escuchando / Pensando / Voz in live preview
    rerender(
      <CustomizationsTab
        mode="dark"
        appearanceMode="dark"
        palette="kite-dark"
        customizations={{
          ...DEFAULT_THEME_CUSTOMIZATIONS,
          figure: {
            ...DEFAULT_THEME_CUSTOMIZATIONS.figure,
            character: 'argos-pack-arctic',
          },
        }}
        onToggleMode={vi.fn()}
        onSelectTheme={vi.fn()}
        onUpdateCustomizations={onUpdateCustomizations}
        onResetThemeOverrides={vi.fn()}
        onResetAllCustomizations={vi.fn()}
      />
    );

    const livePreview = screen.getByTestId('presence-live-preview');
    expect(livePreview.querySelector('.kite-hc--argos-pack-arctic')).not.toBeNull();

    await user.click(screen.getByRole('button', { name: /^Escuchando$/i }));
    expect(livePreview.querySelector('[data-voice-state="listening"]')).not.toBeNull();
    expect(livePreview.querySelector('.kite-hc__listen-wave')).not.toBeNull();

    await user.click(screen.getByRole('button', { name: /^Pensando$/i }));
    expect(livePreview.querySelector('.kite-hc__scanner-beam')).not.toBeNull();

    await user.click(screen.getByRole('button', { name: /^Voz$/i }));
    expect(livePreview.querySelector('[data-voice-state="speaking"]')).not.toBeNull();
    expect(livePreview.querySelector('.theme-hero-figure__bars')).not.toBeNull();
  });

  it('controls Frosted Glass, Opacity, Blur, Contrast, Overrides, Daltonized Diffs, Fonts, and Reset Overrides', async () => {
    const user = userEvent.setup();
    const onUpdateCustomizations = vi.fn();
    const onResetThemeOverrides = vi.fn();

    render(
      <CustomizationsTab
        mode="dark"
        appearanceMode="dark"
        palette="kite-dark"
        customizations={DEFAULT_THEME_CUSTOMIZATIONS}
        onToggleMode={vi.fn()}
        onSelectTheme={vi.fn()}
        onUpdateCustomizations={onUpdateCustomizations}
        onResetThemeOverrides={onResetThemeOverrides}
        onResetAllCustomizations={vi.fn()}
      />
    );

    await user.click(screen.getByRole('switch', { name: /Superficies translúcidas/i }));
    expect(onUpdateCustomizations).toHaveBeenCalledWith(
      expect.objectContaining({
        surface: expect.objectContaining({ translucent: true }),
      })
    );

    fireEvent.change(screen.getByLabelText(/Opacidad de paneles/i), { target: { value: '70' } });
    expect(onUpdateCustomizations).toHaveBeenCalledWith(
      expect.objectContaining({
        surface: expect.objectContaining({ opacity: 70 }),
      })
    );

    fireEvent.change(screen.getByLabelText(/Contraste/i), { target: { value: '78' } });
    expect(onUpdateCustomizations).toHaveBeenCalledWith(
      expect.objectContaining({
        surface: expect.objectContaining({ contrast: 78 }),
      })
    );

    await user.click(screen.getByRole('switch', { name: /Diffs aptos para daltonismo/i }));
    expect(onUpdateCustomizations).toHaveBeenCalledWith(
      expect.objectContaining({
        overrides: expect.objectContaining({ daltonizedDiffs: true }),
      })
    );

    await user.click(screen.getByRole('combobox', { name: /Tipografía de interfaz/i }));
    await user.click(screen.getByRole('option', { name: /Serif Editorial/i }));
    expect(onUpdateCustomizations).toHaveBeenCalledWith(
      expect.objectContaining({
        overrides: expect.objectContaining({
          uiFont: '"Instrument Serif", "Newsreader", Georgia, Cambria, serif',
        }),
      })
    );

    await user.click(screen.getByRole('combobox', { name: /Tipografía de código/i }));
    await user.click(screen.getByRole('option', { name: /JetBrains Mono/i }));
    expect(onUpdateCustomizations).toHaveBeenCalledWith(
      expect.objectContaining({
        overrides: expect.objectContaining({
          codeFont: '"JetBrains Mono", "Fira Code", monospace',
        }),
      })
    );

    await user.click(screen.getByRole('button', { name: /Restablecer colores y fuentes/i }));
    expect(onResetThemeOverrides).toHaveBeenCalledTimes(1);
  });

  it('copies kite-theme-v1 string, exports JSON, and validates/imports portable theme payloads', async () => {
    const user = userEvent.setup();
    const onUpdateCustomizations = vi.fn();
    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: writeTextMock },
      configurable: true,
    });

    render(
      <CustomizationsTab
        mode="dark"
        appearanceMode="dark"
        palette="aurora-studio"
        customizations={{
          ...DEFAULT_THEME_CUSTOMIZATIONS,
          darkThemeId: 'aurora-studio',
        }}
        onToggleMode={vi.fn()}
        onSelectTheme={vi.fn()}
        onUpdateCustomizations={onUpdateCustomizations}
        onResetThemeOverrides={vi.fn()}
        onResetAllCustomizations={vi.fn()}
      />
    );

    await user.click(screen.getByRole('button', { name: /Copiar cadena de tema/i }));
    await waitFor(() => {
      expect(writeTextMock).toHaveBeenCalledWith(expect.stringMatching(/^kite-theme-v1:\{/));
    });
    expect(await screen.findByText(/Cadena kite-theme-v1:\{\.\.\.\} copiada/i)).toBeInTheDocument();

    const importBox = screen.getByLabelText(/Importar cadena de tema o JSON/i);
    fireEvent.change(importBox, { target: { value: '{not-valid-json' } });
    await user.click(screen.getByRole('button', { name: /Importar tema/i }));
    expect(screen.getByRole('status')).toHaveClass('customizations-status--error');
    expect(screen.getByRole('status')).toHaveTextContent(/Formato de tema inválido/i);

    fireEvent.change(importBox, {
      target: {
        value:
          'kite-theme-v1:{"appearanceMode":"light","lightThemeId":"warm-atelier","overrides":{"accent":"#c86446"}}',
      },
    });
    await user.click(screen.getByRole('button', { name: /Importar tema/i }));
    expect(onUpdateCustomizations).toHaveBeenCalledWith(
      expect.objectContaining({
        appearanceMode: 'light',
        lightThemeId: 'warm-atelier',
        overrides: expect.objectContaining({ accent: '#c86446' }),
      })
    );
    expect(screen.getByRole('status')).toHaveClass('customizations-status--ok');
    expect(screen.getByRole('status')).toHaveTextContent(/Tema Warm Atelier importado/i);
  });

  it('renders the compact agent activity indicator gallery with color controls, live preview, and persistence', async () => {
    const user = userEvent.setup();

    render(
      <CustomizationsTab
        mode="dark"
        appearanceMode="dark"
        palette="kite-dark"
        customizations={DEFAULT_THEME_CUSTOMIZATIONS}
        onToggleMode={vi.fn()}
        onSelectTheme={vi.fn()}
        onUpdateCustomizations={vi.fn()}
        onResetThemeOverrides={vi.fn()}
        onResetAllCustomizations={vi.fn()}
      />
    );

    expect(screen.getByText(/Indicador de actividad de agentes/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Órbita clásica/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Destello vivo/i })).not.toBeInTheDocument();

    const matrixTile = screen.getByRole('button', { name: /Matriz neural/i });
    const kiteTile = screen.getByRole('button', { name: /Cometa Kite/i });
    const grid3x3Tile = screen.getByRole('button', { name: /Grilla 3×3/i });

    expect(matrixTile).toHaveAttribute('aria-pressed', 'true');
    expect(kiteTile).toHaveAttribute('aria-pressed', 'false');

    await user.click(kiteTile);
    expect(kiteTile).toHaveAttribute('aria-pressed', 'true');
    expect(matrixTile).toHaveAttribute('aria-pressed', 'false');
    expect(localStorage.getItem('kite.agentActivityIndicator')).toBe('kite-diamond');

    const preview = screen.getByTestId('agent-indicator-live-preview');
    const previewIndicators = preview.querySelectorAll('[data-testid="agent-status-indicator"]');
    expect(previewIndicators.length).toBeGreaterThanOrEqual(3);
    previewIndicators.forEach((node) => {
      expect(node).toHaveAttribute('data-variant', 'kite-diamond');
    });

    await user.click(grid3x3Tile);
    expect(grid3x3Tile).toHaveAttribute('aria-pressed', 'true');
    expect(localStorage.getItem('kite.agentActivityIndicator')).toBe('matrix-3x3');

    const accentColorBtn = screen.getByRole('button', { name: /Acento del tema/i });
    await user.click(accentColorBtn);
    expect(accentColorBtn).toHaveAttribute('aria-pressed', 'true');
    expect(localStorage.getItem('kite.agentActivityIndicatorColor')).toBe('accent');
    preview.querySelectorAll('[data-testid="agent-status-indicator"]').forEach((node) => {
      expect(node).toHaveAttribute('data-variant', 'matrix-3x3');
      expect(node).toHaveAttribute('data-color-mode', 'accent');
    });

    const cyanSwatch = screen.getByRole('button', { name: /^Cian$/i });
    await user.click(cyanSwatch);
    expect(cyanSwatch).toHaveAttribute('aria-pressed', 'true');
    expect(localStorage.getItem('kite.agentActivityIndicatorColor')).toBe('cyan');
    preview.querySelectorAll('[data-testid="agent-status-indicator"]').forEach((node) => {
      expect(node).toHaveAttribute('data-color-mode', 'cyan');
      expect(node).toHaveStyle({ color: '#38bdf8' });
    });

    const customColorTrigger = screen.getByRole('button', {
      name: /Color personalizado del indicador/i,
    });
    await user.click(customColorTrigger);
    const hexInput = screen.getByLabelText(/Código hexadecimal/i);
    fireEvent.change(hexInput, { target: { value: '#22d3ee' } });
    expect(localStorage.getItem('kite.agentActivityIndicatorColor')).toBe('#22d3ee');
    preview.querySelectorAll('[data-testid="agent-status-indicator"]').forEach((node) => {
      expect(node).toHaveAttribute('data-color-mode', '#22d3ee');
      expect(node).toHaveStyle({ color: '#22d3ee' });
    });
  });

  it('keeps Personalización focused on appearance without mounting Layouts y Mods gallery (S8)', () => {
    render(
      <CustomizationsTab
        mode="dark"
        appearanceMode="dark"
        palette="kite-dark"
        customizations={DEFAULT_THEME_CUSTOMIZATIONS}
        onToggleMode={vi.fn()}
        onSelectTheme={vi.fn()}
        onUpdateCustomizations={vi.fn()}
        onResetThemeOverrides={vi.fn()}
        onResetAllCustomizations={vi.fn()}
      />
    );

    expect(screen.queryByRole('heading', { name: /Galería de Layouts y Mods/i })).not.toBeInTheDocument();
    expect(screen.queryByTestId('template-memory-strip')).not.toBeInTheDocument();
  });

  it('renders English by default and switches live between en and es without reload', () => {
    resetAppLocaleForTests();
    render(
      <CustomizationsTab
        mode="dark"
        appearanceMode="dark"
        palette="kite-dark"
        customizations={DEFAULT_THEME_CUSTOMIZATIONS}
        onToggleMode={vi.fn()}
        onSelectTheme={vi.fn()}
        onUpdateCustomizations={vi.fn()}
        onResetThemeOverrides={vi.fn()}
        onResetAllCustomizations={vi.fn()}
      />
    );

    expect(screen.getByRole('heading', { name: /^Appearance$/i })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /^Dark theme packs$/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Light$/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Dark$/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^System$/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Reset colors & fonts/i })).toBeInTheDocument();

    act(() => {
      setAppLocale('es');
    });

    expect(screen.getByRole('heading', { name: /^Apariencia$/i })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /^Paquetes de tema oscuro$/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Claro$/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Restablecer colores y fuentes/i })).toBeInTheDocument();

    act(() => {
      setAppLocale('en');
    });

    expect(screen.getByRole('heading', { name: /^Dark theme packs$/i })).toBeInTheDocument();
  });

  it('persists PixelFX budget selection (Balanced / Eco / Off) and updates live preview figure', async () => {
    const user = userEvent.setup();
    window.localStorage.removeItem('kite:pixelfx-budget');

    render(
      <CustomizationsTab
        mode="dark"
        appearanceMode="dark"
        palette="kite-dark"
        customizations={DEFAULT_THEME_CUSTOMIZATIONS}
        onToggleMode={vi.fn()}
        onSelectTheme={vi.fn()}
        onUpdateCustomizations={vi.fn()}
        onResetThemeOverrides={vi.fn()}
        onResetAllCustomizations={vi.fn()}
      />
    );

    // Switch to Pixel pack so PixelFX effects budget controls are displayed
    await user.click(screen.getByTestId('customizations-pixel-preset-pack'));

    const balancedBtn = screen.getByTestId('customizations-pixelfx-budget-balanced');
    const ecoBtn = screen.getByTestId('customizations-pixelfx-budget-eco');
    const offBtn = screen.getByTestId('customizations-pixelfx-budget-off');

    expect(balancedBtn).toHaveAttribute('aria-pressed', 'true');
    expect(ecoBtn).toHaveAttribute('aria-pressed', 'false');

    await user.click(ecoBtn);
    expect(ecoBtn).toHaveAttribute('aria-pressed', 'true');
    expect(window.localStorage.getItem('kite:pixelfx-budget')).toBe('eco');

    await user.click(offBtn);
    expect(offBtn).toHaveAttribute('aria-pressed', 'true');
    expect(window.localStorage.getItem('kite:pixelfx-budget')).toBe('off');

    window.localStorage.removeItem('kite:pixelfx-budget');
    window.localStorage.removeItem('kite:pack-pixel-preset');
  });

  it('defaults Appearance character picker to 2D Pack, surfaces installed Studio 3D collections, and keeps Pixel packs selectable', async () => {
    const user = userEvent.setup();
    window.localStorage.removeItem('kite:pack-pixel-preset');
    clearInstalledStudio3DPacksForTests();

    render(
      <CustomizationsTab
        mode="dark"
        appearanceMode="dark"
        palette="kite-dark"
        customizations={DEFAULT_THEME_CUSTOMIZATIONS}
        onToggleMode={vi.fn()}
        onSelectTheme={vi.fn()}
        onUpdateCustomizations={vi.fn()}
        onResetThemeOverrides={vi.fn()}
        onResetAllCustomizations={vi.fn()}
      />
    );

    const studioBtn = screen.getByTestId('customizations-pixel-preset-studio3d');
    const packBtn = screen.getByTestId('customizations-pixel-preset-pack');
    expect(packBtn).toHaveAttribute('aria-pressed', 'true');
    expect(studioBtn).toHaveAttribute('aria-pressed', 'false');

    // Selecting Studio 3D switches to the 3D pack cleanly
    await user.click(studioBtn);
    expect(studioBtn).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText(/1 · Argos Prime/i)).toBeInTheDocument();

    // Installing a Studio 3D collection surfaces it immediately in Appearance
    act(() => {
      installStudio3DPack('studio3d-plush');
    });
    const plushBtn = screen.getByTestId('customizations-pixel-preset-studio3d-plush');
    await user.click(plushBtn);
    expect(plushBtn).toHaveAttribute('aria-pressed', 'true');
    expect(window.localStorage.getItem('kite:pack-pixel-preset')).toBe('studio3d-plush');
    expect(screen.getByText(/1 · Indigo Plush/i)).toBeInTheDocument();

    // Switching back to Pixel pack remains seamlessly supported
    await user.click(packBtn);
    expect(packBtn).toHaveAttribute('aria-pressed', 'true');
    expect(window.localStorage.getItem('kite:pack-pixel-preset')).toBe('pack');

    clearInstalledStudio3DPacksForTests();
    window.localStorage.removeItem('kite:pack-pixel-preset');
  });

  it('surfaces 3D quality & Perf HUD toggles and allows customizing individual Swarm 3D pack archetypes live', async () => {
    const user = userEvent.setup();
    window.localStorage.removeItem('kite:pack-pixel-preset');
    clearInstalledStudio3DPacksForTests();
    clearStudio3DPackOverridesForTests();
    resetStudio3DPrefsForTests();

    render(
      <CustomizationsTab
        mode="dark"
        appearanceMode="dark"
        palette="kite-dark"
        customizations={DEFAULT_THEME_CUSTOMIZATIONS}
        onToggleMode={vi.fn()}
        onSelectTheme={vi.fn()}
        onUpdateCustomizations={vi.fn()}
        onResetThemeOverrides={vi.fn()}
        onResetAllCustomizations={vi.fn()}
      />
    );

    // Select Studio 3D pack to surface 3D quality (default Off 2D) + Live Perf HUD controls
    await user.click(screen.getByTestId('customizations-pixel-preset-studio3d'));
    expect(screen.queryByTestId('customizations-pixelfx-budget-toggle')).toBeNull();
    expect(screen.getByTestId('customizations-studio3d-quality-off')).toHaveAttribute('aria-pressed', 'true');
    await user.click(screen.getByTestId('customizations-studio3d-quality-balanced'));
    expect(getStudio3DPrefs().qualityMode).toBe('balanced');

    const hudSwitch = screen.getByTestId('customizations-studio3d-hud-toggle');
    expect(hudSwitch).toHaveAttribute('aria-checked', 'false');
    await user.click(hudSwitch);
    expect(hudSwitch).toHaveAttribute('aria-checked', 'true');
    expect(getStudio3DPrefs().perfHudVisible).toBe(true);

    // Open Swarm 3D pack editor and customize Tracker archetype
    await user.click(screen.getByTestId('customizations-studio3d-edit-pack'));
    expect(screen.getByTestId('studio3d-swarm-pack-editor')).toBeInTheDocument();

    await user.click(screen.getByTestId('studio3d-swarm-arch-tracker'));
    await user.click(screen.getByTestId('bot-studio-material-crystal'));
    expect(resolveStudio3DPackBot('studio3d', 'tracker')?.material).toBe('crystal');

    // Gallery tile immediately marks customized archetype and reset restores base default
    expect(screen.getByTestId('argos-variation-argos-pack-tracker')).toHaveAttribute(
      'data-studio3d-customized',
      'true'
    );
    await user.click(screen.getByTestId('studio3d-swarm-reset-char'));
    expect(resolveStudio3DPackBot('studio3d', 'tracker')?.material).toBe('plastic');

    clearStudio3DPackOverridesForTests();
    resetStudio3DPrefsForTests();
  });
});
