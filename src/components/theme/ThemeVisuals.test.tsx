import { afterEach, describe, it, expect, beforeEach, vi } from 'vitest';
import { DIFF_SURFACE_THEME_UNSAFE_CSS } from '../../lib/diffs/diffRendering';
import { render, screen, waitFor, act } from '@testing-library/react';
import { resetAppLocaleForTests, setAppLocale } from '../../lib/i18n';
import {
  MAX_BLURRED_BACKDROP_CACHE_ENTRIES,
  StageBackdrop,
  clearBlurredBackdropCacheForTest,
  setBlurredBackdropRasterizerForTest,
} from './StageBackdrop';
import { ThemeHeroFigure } from './ThemeHeroFigure';
import { ChatHome } from '../views/chat/ChatHome';
import { ChatView } from '../views/ChatView';
import { CodeHome } from '../code/CodeHome';
import { WorkspaceEmptyLauncher } from '../code/WorkspaceEmptyLauncher';
import {
  DEFAULT_THEME_CUSTOMIZATIONS,
  applyThemeCustomizationsToDocument,
  sanitizeThemeCustomizations,
  writeThemeCustomizations,
  type ConcreteBackdropPresetId,
} from '../../lib/themeCustomizations';
import {
  clearInstalledWallpapersForTest,
  registerInstalledWallpaperRuntime,
} from '../../lib/theme/wallpaperRegistry';
import type { InstalledWallpaperDto } from '../../lib/ipc/wallpaperCatalog';

function makeInstalledWallpaperDto(id: string): InstalledWallpaperDto {
  return {
    id,
    name: id,
    version: '1.0.0',
    description: `${id} test wallpaper`,
    author: 'Kite Studio',
    minKiteVersion: '0.1.128',
    category: 'atmospheric',
    tone: 'dark',
    tags: ['test'],
    image: 'wallpaper.jpg',
    previewImage: 'preview.jpg',
    width: 1920,
    height: 1080,
    previewGradient: 'linear-gradient(135deg, #0b1020 0%, #1e293b 100%)',
    swatches: ['#0b1020', '#1e293b'],
    diskSizeBytes: 120_000,
    sha256: 'a'.repeat(64),
    installedAtMs: 1700000000,
  };
}

vi.mock('../views/chat/useChatSession', () => ({
  useChatSession: () => ({
    isLoadingInitial: false,
    gridThreadIds: [],
    handleCreateNewThread: vi.fn(),
  }),
}));

describe('StageBackdrop & ThemeHeroFigure visual components', () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute('data-motion');
    clearBlurredBackdropCacheForTest();
    clearInstalledWallpapersForTest();
  });

  afterEach(() => {
    clearBlurredBackdropCacheForTest();
    clearInstalledWallpapersForTest();
    vi.restoreAllMocks();
  });

  it('renders StageBackdrop preset scenes, custom image, dimming, blur, and film grain', () => {
    const auroraState = sanitizeThemeCustomizations({
      ...DEFAULT_THEME_CUSTOMIZATIONS,
      darkThemeId: 'aurora-studio',
      backdrop: {
        preset: 'theme-default',
        customImageUrl: '',
        dimming: 35,
        blur: 8,
        grain: true,
      },
    });

    const { rerender } = render(<StageBackdrop customizations={auroraState} />);
    const backdrop = screen.getByTestId('stage-backdrop');
    expect(backdrop.getAttribute('data-backdrop-preset')).toBe('aurora-mesh');
    expect(backdrop.getAttribute('data-grain')).toBe('true');
    expect(screen.getByTestId('stage-backdrop-scene-aurora-mesh')).toBeTruthy();

    const customImageState = sanitizeThemeCustomizations({
      ...DEFAULT_THEME_CUSTOMIZATIONS,
      backdrop: {
        preset: 'custom-image',
        customImageUrl: 'https://example.com/wallpaper.png',
        dimming: 50,
        blur: 14,
        grain: false,
      },
    });

    rerender(<StageBackdrop customizations={customImageState} />);
    expect(backdrop.getAttribute('data-backdrop-preset')).toBe('custom-image');
    const customImg = screen.getByTestId('stage-backdrop-custom-image');
    expect(customImg.getAttribute('style')).toContain('https://example.com/wallpaper.png');
  });

  it('renders CSS architectural dot-matrix watermark on StageBackdrop only when showWatermark is enabled', () => {
    const watermarkState = sanitizeThemeCustomizations({
      ...DEFAULT_THEME_CUSTOMIZATIONS,
      backdrop: {
        ...DEFAULT_THEME_CUSTOMIZATIONS.backdrop,
        preset: 'alpine-dusk',
      },
      figure: {
        style: 'argos-presence',
        color: null,
        showWatermark: true,
      },
    });

    const { rerender, container } = render(<StageBackdrop customizations={watermarkState} />);
    const watermark = screen.getByTestId('stage-backdrop-watermark');
    expect(watermark).toBeTruthy();
    expect(watermark).toHaveAttribute('data-watermark-style', 'architectural-dots');
    expect(container.querySelector('.theme-hero-figure')).toBeNull();

    rerender(
      <StageBackdrop
        customizations={{
          ...watermarkState,
          figure: { ...watermarkState.figure, showWatermark: false },
        }}
      />
    );
    expect(screen.queryByTestId('stage-backdrop-watermark')).toBeNull();
  });

  it('migrates retired Argos, Ghosty & Sentinel IDs directly to Argos Perfil, supports custom color and fallbackFigure, and returns null for none', () => {
    const { rerender, container } = render(
      <ThemeHeroFigure color="#eef2ff" figure="argos-presence" status="thinking" variant="hero" voiceLevel={0.4} voiceState="listening" />
    );

    const fig = screen.getByTestId('theme-hero-figure-argos-presence');
    expect(fig).toBeTruthy();
    expect(fig).toHaveAttribute('data-figure-character', 'argos-hound-profile');
    expect(fig).toHaveAttribute('data-figure-style', 'argos-presence');
    expect(fig).toHaveAttribute('data-figure-family', 'companion');
    expect(fig).toHaveAttribute('data-figure-color', '#eef2ff');
    expect(fig.style.getPropertyValue('--figure-tone')).toBe('#eef2ff');
    expect(fig).toHaveAttribute('data-status', 'thinking');
    expect(fig).toHaveAttribute('data-voice-state', 'listening');
    expect(fig.querySelector('.kite-hc__sentinel-stage')).not.toBeNull();
    expect(fig.querySelector('.kite-hc__sculpture-tilt')).toBeNull();

    // Retired Argos, Ghosty & Sentinel IDs normalize directly to Argos Perfil
    rerender(<ThemeHeroFigure character={'argos-hound' as never} figure="argos-presence" variant="hero" />);
    expect(screen.getByTestId('theme-hero-figure-argos-presence')).toHaveAttribute(
      'data-figure-character',
      'argos-hound-profile'
    );

    rerender(<ThemeHeroFigure character={'argos-eye-eclipse' as never} figure="argos-presence" variant="hero" />);
    expect(screen.getByTestId('theme-hero-figure-argos-presence')).toHaveAttribute(
      'data-figure-character',
      'argos-hound-profile'
    );

    rerender(<ThemeHeroFigure character={'ghosty' as never} figure={'ghost-wizard' as never} variant="hero" />);
    const migratedGhosty = screen.getByTestId('theme-hero-figure-argos-presence');
    expect(migratedGhosty).toHaveAttribute('data-figure-character', 'argos-hound-profile');

    rerender(<ThemeHeroFigure character={'sentinel-v-visor' as never} figure={'argos-sentinel' as never} variant="hero" />);
    expect(screen.getByTestId('theme-hero-figure-argos-presence')).toHaveAttribute(
      'data-figure-character',
      'argos-hound-profile'
    );

    rerender(<ThemeHeroFigure figure="none" fallbackFigure="argos-presence" variant="hero" />);
    expect(screen.getByTestId('theme-hero-figure-argos-presence')).toBeTruthy();

    rerender(<ThemeHeroFigure figure="none" variant="hero" />);
    expect(container.querySelector('[data-testid^="theme-hero-figure-"]')).toBeNull();
  });

  it('renders Argos Perfil plus all 6 Matte Editorial Pack profiles with rigid sculpture stage, listening ripples, live scanner beam, voice bars, and persisted ChatHome hero', () => {
    const packProfiles = [
      'argos-hound-profile',
      'argos-pack-alpha',
      'argos-pack-tracker',
      'argos-pack-hunter',
      'argos-pack-sentinel',
      'argos-pack-arctic',
      'argos-pack-watcher',
    ] as const;

    const { rerender, unmount } = render(
      <ThemeHeroFigure character="argos-hound-profile" figure="argos-presence" variant="hero" />
    );

    for (const character of packProfiles) {
      // Listening state renders calibrated acoustic ripples
      rerender(
        <ThemeHeroFigure
          character={character}
          color="#2dd4bf"
          figure="argos-presence"
          status="idle"
          variant="hero"
          voiceLevel={0.56}
          voiceState="listening"
        />
      );
      const fig = screen.getByTestId('theme-hero-figure-argos-presence');
      expect(fig).toHaveAttribute('data-figure-character', character);
      expect(fig).toHaveAttribute('data-figure-color', '#2dd4bf');
      expect(fig.querySelector(`.kite-hc--${character}`)).not.toBeNull();
      expect(fig.querySelector('.kite-hc__sentinel-stage')).not.toBeNull();
      expect(fig.querySelector('.kite-hc__sculpture-img')).not.toBeNull();
      expect(fig.querySelectorAll('.kite-hc__listen-wave').length).toBeGreaterThanOrEqual(2);
      expect(fig.querySelector('.kite-hc__listen-attune')).not.toBeNull();

      // Thinking state runs optical scanner sweep inside the fixed emblem
      rerender(
        <ThemeHeroFigure
          character={character}
          color="#2dd4bf"
          figure="argos-presence"
          status="thinking"
          variant="hero"
          voiceState="idle"
        />
      );
      expect(fig.querySelector('.kite-hc__scanner-beam')).not.toBeNull();

      // Speaking state renders live voice bars anchored on the eye
      rerender(
        <ThemeHeroFigure
          character={character}
          color="#2dd4bf"
          figure="argos-presence"
          status="idle"
          variant="hero"
          voiceLevel={0.72}
          voiceState="speaking"
        />
      );
      expect(fig.querySelector('.theme-hero-figure__bars')).not.toBeNull();
    }

    unmount();

    writeThemeCustomizations({
      ...DEFAULT_THEME_CUSTOMIZATIONS,
      figure: {
        character: 'argos-pack-alpha',
        style: 'argos-presence',
        color: '#38bdf8',
        showWatermark: false,
      },
    });

    render(<ChatHome onStartThread={() => {}} />);
    const homeFig = screen.getByTestId('theme-hero-figure-argos-presence');
    expect(homeFig).toHaveAttribute('data-figure-character', 'argos-pack-alpha');
    expect(homeFig.querySelector('.kite-hc--argos-pack-alpha')).not.toBeNull();
  });

  it('plays optical-only ignition on mount/click and tracks cursor gaze inside rigid Argos Perfil and Pack profile optics', async () => {
    const { fireEvent } = await import('@testing-library/react');
    const { rerender } = render(
      <ThemeHeroFigure character="argos-hound-profile" figure="argos-presence" variant="hero" triggerKey="chat-1" />
    );

    const fig = screen.getByTestId('theme-hero-figure-argos-presence');
    expect(fig).toHaveAttribute('data-reaction', 'greeting');
    expect(fig).toHaveAttribute('data-interactive', 'true');
    expect(fig.querySelector('.kite-hc__eye-gaze')).not.toBeNull();
    expect(fig.querySelector('.kite-hc__visor-ignition')).not.toBeNull();

    // Clicking Argos triggers an optical ignition burst without deformation
    fireEvent.click(fig);
    expect(fig).toHaveAttribute('data-reaction', 'excited');
    expect(fig.querySelector('.kite-hc__visor-ignition')).not.toBeNull();

    // Passing curious mood (e.g. composer typing) activates the smooth scanner beam
    rerender(
      <ThemeHeroFigure
        character="argos-hound-profile"
        figure="argos-presence"
        variant="hero"
        triggerKey="chat-1"
        mood="curious"
        status="writing"
      />
    );
    expect(fig).toHaveAttribute('data-mood', 'curious');
    expect(fig).toHaveAttribute('data-status', 'writing');
    expect(fig.querySelector('.kite-hc__scanner-beam')).not.toBeNull();

    // Pack profiles track cursor gaze and play ignition cleanly
    rerender(
      <ThemeHeroFigure
        character="argos-pack-arctic"
        figure="argos-presence"
        variant="hero"
        triggerKey="chat-2"
        mood="idle"
      />
    );
    expect(fig).toHaveAttribute('data-reaction', 'greeting');
    expect(fig.querySelector('.kite-hc__eye-gaze')).not.toBeNull();
    expect(fig.querySelector('.kite-hc__visor-ignition')).not.toBeNull();

    // Card variant remains non-interactive by default
    rerender(<ThemeHeroFigure figure="argos-presence" variant="card" />);
    expect(screen.getByTestId('theme-hero-figure-argos-presence')).toHaveAttribute(
      'data-interactive',
      'false'
    );
  });

  it('renders ThemeHeroFigure inside ChatHome and CodeHome empty states and respects style="none" and persisted color', () => {
    writeThemeCustomizations({
      ...DEFAULT_THEME_CUSTOMIZATIONS,
      figure: { style: 'argos-presence', color: '#34d399', showWatermark: false },
    });

    const { unmount } = render(<ChatHome onStartThread={() => {}} />);
    const homeFig = screen.getByTestId('theme-hero-figure-argos-presence');
    expect(homeFig).toBeTruthy();
    expect(homeFig).toHaveAttribute('data-figure-color', '#34d399');
    unmount();

    writeThemeCustomizations({
      ...DEFAULT_THEME_CUSTOMIZATIONS,
      figure: { style: 'none', color: null, showWatermark: false },
    });

    const { container } = render(<CodeHome onAddWorkspace={() => {}} />);
    expect(container.querySelector('[data-testid^="theme-hero-figure-"]')).toBeNull();
  });

  it('renders every backdrop preset, scrim dimming/blur, reduced-motion state, ChatView empty state, and WorkspaceEmptyLauncher', () => {
    const presets: ConcreteBackdropPresetId[] = [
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
    ];

    for (const preset of presets) {
      const state = sanitizeThemeCustomizations({
        ...DEFAULT_THEME_CUSTOMIZATIONS,
        backdrop: {
          preset,
          customImageUrl: preset === 'custom-image' ? 'https://example.com/bg.jpg' : '',
          dimming: 45,
          blur: 10,
          grain: preset === 'solar-horizon',
        },
      });
      const { unmount, container } = render(<StageBackdrop customizations={state} />);
      if (preset === 'none') {
        expect(container.firstChild).toBeNull();
        expect(screen.queryByTestId('stage-backdrop')).toBeNull();
        expect(container.querySelector('.stage-backdrop__scrim')).toBeNull();
      } else {
        const backdrop = screen.getByTestId('stage-backdrop');
        expect(backdrop.getAttribute('data-backdrop-preset')).toBe(preset);
        expect(screen.getByTestId(`stage-backdrop-scene-${preset}`)).toBeTruthy();
        if (preset !== 'custom-image') {
          // When not yet downloaded from Marketplace, renders CSS gradient fallback on scene with zero /wallpapers/*.jpg image nodes
          const sceneEl = screen.getByTestId(`stage-backdrop-scene-${preset}`);
          expect(sceneEl.getAttribute('style')).toContain('gradient');
          expect(screen.queryByTestId(`stage-backdrop-wallpaper-${preset}`)).toBeNull();
          expect(container.querySelector('.stage-backdrop__svg')).toBeNull();
        }
        const scrim = container.querySelector('.stage-backdrop__scrim') as HTMLElement | null;
        expect(scrim).toBeTruthy();
        expect(scrim?.style.opacity).toBe('0.45');
        expect(scrim?.style.backdropFilter).toBe('');
      }
      unmount();
    }

    document.documentElement.setAttribute('data-motion', 'reduce');
    writeThemeCustomizations({
      ...DEFAULT_THEME_CUSTOMIZATIONS,
      figure: { style: 'argos-presence', color: null, showWatermark: false },
    });

    const { unmount: unmountChat } = render(<ChatView workspaceId={null} />);
    expect(screen.getByTestId('theme-hero-figure-argos-presence')).toBeTruthy();
    expect(document.documentElement.getAttribute('data-motion')).toBe('reduce');
    unmountChat();

    render(
      <WorkspaceEmptyLauncher
        workspace={{
          id: 'ws-1',
          displayName: 'Kite Repo',
          createdAtUnixMs: 0,
          lastOpenedAtUnixMs: 0,
          pinned: false,
          available: true,
        }}
        availableEngines={[]}
        onLaunchAgent={vi.fn()}
        onLaunchTerminal={vi.fn()}
        onLaunchMore={vi.fn()}
      />
    );
    expect(screen.getByTestId('theme-hero-figure-argos-presence')).toBeTruthy();
  });

  it('wires 4-tier semantic glass tokens across Diffs Shadow DOM and document theme targets', () => {
    const appFrame = document.createElement('div');
    appFrame.className = 'app-frame';
    const zoomViewport = document.createElement('div');
    zoomViewport.className = 'zoom-viewport';
    appFrame.appendChild(zoomViewport);
    document.body.appendChild(appFrame);

    try {
      const glassState = sanitizeThemeCustomizations({
        ...DEFAULT_THEME_CUSTOMIZATIONS,
        darkThemeId: 'aurora-studio',
        surface: {
          translucent: true,
          opacity: 62,
          blur: 22,
          contrast: 55,
        },
      });
      applyThemeCustomizationsToDocument(glassState);

      for (const el of [document.documentElement, appFrame, zoomViewport]) {
        expect(el.getAttribute('data-surface-glass')).toBe('true');
        expect(el.style.getPropertyValue('--theme-surface-opacity')).toBe('62%');
        expect(el.style.getPropertyValue('--theme-surface-blur')).toBe('22px');
        expect(el.style.getPropertyValue('--pane')).toBe('#0d1424');
      }

      const solidState = sanitizeThemeCustomizations({
        ...DEFAULT_THEME_CUSTOMIZATIONS,
        darkThemeId: 'kite-dark',
        backdrop: {
          ...DEFAULT_THEME_CUSTOMIZATIONS.backdrop,
          preset: 'none',
        },
        surface: {
          ...DEFAULT_THEME_CUSTOMIZATIONS.surface,
          translucent: false,
        },
      });
      applyThemeCustomizationsToDocument(solidState);
      expect(document.documentElement.getAttribute('data-surface-glass')).toBe('false');
    } finally {
      appFrame.remove();
    }

    expect(DIFF_SURFACE_THEME_UNSAFE_CSS).toContain('--diffs-bg: var(--glass-nested-bg');
    expect(DIFF_SURFACE_THEME_UNSAFE_CSS).toContain('[data-diffs-header][data-sticky]');
    expect(DIFF_SURFACE_THEME_UNSAFE_CSS).toContain('--diffs-bg-addition-override: color-mix');
  });

  it('aligns Toaster, MermaidDiagram, MarketplacePluginsPillar, and secondary modals with active theme & glass tokens', async () => {
    const fsSpecifier = ['node', 'fs'].join(':');
    const fs = (await import(/* @vite-ignore */ fsSpecifier)) as {
      readFileSync: (filePath: string, encoding: 'utf8') => string;
    };

    const appTsx = fs.readFileSync('src/App.tsx', 'utf8');
    const toastCss = fs.readFileSync('src/lib/toast.css', 'utf8');
    const mermaidTsx = fs.readFileSync('src/components/ui/MermaidDiagram.tsx', 'utf8');
    const pluginsTsx = fs.readFileSync('src/components/views/marketplace/MarketplacePluginsPillar.tsx', 'utf8');
    const agentResumeTsx = fs.readFileSync('src/components/modals/AgentPaneResumeModal.tsx', 'utf8');
    const resumeHostTsx = fs.readFileSync('src/components/modals/ResumeHost.tsx', 'utf8');
    const routinesTsx = fs.readFileSync('src/components/views/RoutinesView.tsx', 'utf8');

    expect(appTsx).toMatch(/<Toaster[\s\S]*?position="bottom-right"[\s\S]*?theme=\{appearance\}/);
    expect(toastCss).toContain("html[data-surface-glass='true']");
    expect(mermaidTsx).toContain('kite:theme-changed');
    expect(mermaidTsx).not.toContain("background: '#16181d'");
    expect(pluginsTsx).not.toContain("rgba(255, 255, 255, 0.03)");
    expect(pluginsTsx).not.toContain("rgba(255, 255, 255, 0.05)");
    expect(agentResumeTsx).toContain('--glass-modal-bg');
    expect(resumeHostTsx).toContain('--glass-modal-bg');
    expect(routinesTsx).toContain('--glass-modal-bg');
  });

  it('avoids GPU layer explosion in theme-visuals.css, visual-language.css, and index.css', async () => {
    const fsSpecifier = ['node', 'fs'].join(':');
    const fs = (await import(/* @vite-ignore */ fsSpecifier)) as {
      readFileSync: (filePath: string, encoding: 'utf8') => string;
    };

    const themeVisualsCss = fs.readFileSync('src/components/theme/theme-visuals.css', 'utf8');
    const visualLanguageCss = fs.readFileSync('src/visual-language.css', 'utf8');
    const indexCss = fs.readFileSync('src/index.css', 'utf8');

    expect(themeVisualsCss).not.toContain('feTurbulence');
    const translateZMatches = themeVisualsCss.match(/transform:\s*translateZ\(0\)/g) ?? [];
    expect(translateZMatches).toHaveLength(1);
    expect(themeVisualsCss).toMatch(/\.stage-backdrop\s*\{[^}]*isolation:\s*isolate;[^}]*contain:\s*strict;/);
    expect(themeVisualsCss).toMatch(/\.stage-backdrop__canvas\s*\{\s*transform:\s*translateZ\(0\);/);
    expect(themeVisualsCss).not.toContain('perspective(');
    expect(themeVisualsCss).not.toContain('rotateY(');
    expect(themeVisualsCss).not.toContain('rotateX(');
    expect(themeVisualsCss).not.toContain('kite-hc-sentinel-hover');
    expect(themeVisualsCss).not.toContain('kite-hc-hop');

    expect(visualLanguageCss).not.toContain('backdrop-filter: var(--glass-blur)');
    expect(visualLanguageCss).toContain('backdrop-filter: var(--glass-overlay-blur)');
    expect(visualLanguageCss).toMatch(/\.chat-transcript\s*\{\s*contain:\s*layout style;\s*\}/);

    expect(indexCss).toMatch(/\.mode-layer\s*\{[^}]*display:\s*none;/);
    expect(indexCss).toMatch(/\.mode-layer--visible\s*\{[^}]*display:\s*flex;/);
  });

  it('pre-renders blurred backdrop offscreen, removes live CSS filter once ready, evicts LRU blob URLs, and falls back cleanly', async () => {
    const revokeSpy = vi.fn();
    const originalRevoke = URL.revokeObjectURL;
    URL.revokeObjectURL = revokeSpy;

    try {
      const lunarRuntime = registerInstalledWallpaperRuntime(makeInstalledWallpaperDto('lunar-eclipse'));
      registerInstalledWallpaperRuntime(makeInstalledWallpaperDto('aurora-mesh'));
      registerInstalledWallpaperRuntime(makeInstalledWallpaperDto('alpine-dusk'));
      registerInstalledWallpaperRuntime(makeInstalledWallpaperDto('tokyo-rain'));

      const rasterizer = vi.fn(async (url: string, blur: number) => {
        return `blob:preblurred-${encodeURIComponent(url)}-${blur}`;
      });
      setBlurredBackdropRasterizerForTest(rasterizer);

      const makeState = (preset: 'lunar-eclipse' | 'aurora-mesh' | 'alpine-dusk' | 'tokyo-rain', blur: number) =>
        sanitizeThemeCustomizations({
          ...DEFAULT_THEME_CUSTOMIZATIONS,
          backdrop: {
            preset,
            customImageUrl: '',
            dimming: 30,
            blur,
            grain: false,
          },
        });

      const { rerender } = render(<StageBackdrop customizations={makeState('lunar-eclipse', 5)} />);

      // Instant first paint uses live CSS blur fallback until async pre-blur settles
      const scene = screen.getByTestId('stage-backdrop-scene-lunar-eclipse');
      expect(scene.style.filter).toBe('blur(5px)');

      await waitFor(() => {
        expect(screen.getByTestId('stage-backdrop').getAttribute('data-backdrop-preblurred')).toBe('true');
      });
      expect(screen.getByTestId('stage-backdrop-scene-lunar-eclipse').style.filter).toBe('');
      expect(
        screen.getByTestId('stage-backdrop-wallpaper-lunar-eclipse').getAttribute('style')
      ).toContain('blob:preblurred-');

      // Populate up to MAX_BLURRED_BACKDROP_CACHE_ENTRIES (3) then add a 4th to force LRU eviction
      expect(MAX_BLURRED_BACKDROP_CACHE_ENTRIES).toBe(3);

      rerender(<StageBackdrop customizations={makeState('aurora-mesh', 5)} />);
      await waitFor(() => {
        expect(screen.getByTestId('stage-backdrop-wallpaper-aurora-mesh').getAttribute('style')).toContain(
          'aurora-mesh'
        );
      });

      rerender(<StageBackdrop customizations={makeState('alpine-dusk', 6)} />);
      await waitFor(() => {
        expect(screen.getByTestId('stage-backdrop-wallpaper-alpine-dusk').getAttribute('style')).toContain(
          'alpine-dusk'
        );
      });
      expect(revokeSpy).not.toHaveBeenCalled();

      // 4th distinct entry evicts the oldest ('lunar-eclipse|5') and revokes its blob URL
      rerender(<StageBackdrop customizations={makeState('tokyo-rain', 8)} />);
      await waitFor(() => {
        expect(screen.getByTestId('stage-backdrop-wallpaper-tokyo-rain').getAttribute('style')).toContain(
          'tokyo-rain'
        );
      });
      expect(revokeSpy).toHaveBeenCalledTimes(1);
      expect(revokeSpy).toHaveBeenCalledWith(
        `blob:preblurred-${encodeURIComponent(lunarRuntime.imageUrl)}-5`
      );

      // Re-rendering cached 'aurora-mesh|5' hits cache without re-invoking rasterizer
      const callsBeforeCacheHit = rasterizer.mock.calls.length;
      rerender(<StageBackdrop customizations={makeState('aurora-mesh', 5)} />);
      expect(screen.getByTestId('stage-backdrop').getAttribute('data-backdrop-preblurred')).toBe('true');
      expect(rasterizer).toHaveBeenCalledTimes(callsBeforeCacheHit);

      // blur === 0 never invokes rasterizer and omits pre-blurred / filter attributes
      rerender(<StageBackdrop customizations={makeState('lunar-eclipse', 0)} />);
      expect(rasterizer).toHaveBeenCalledTimes(callsBeforeCacheHit);
      expect(screen.getByTestId('stage-backdrop').getAttribute('data-backdrop-preblurred')).toBeNull();
      expect(screen.getByTestId('stage-backdrop-scene-lunar-eclipse').style.filter).toBe('');

      // Decode failure falls back cleanly to live CSS blur with zero uncaught errors
      setBlurredBackdropRasterizerForTest(async () => null);
      rerender(<StageBackdrop customizations={makeState('lunar-eclipse', 7)} />);
      await waitFor(() => {
        expect(screen.getByTestId('stage-backdrop-scene-lunar-eclipse').style.filter).toBe('blur(7px)');
      });
      expect(screen.getByTestId('stage-backdrop').getAttribute('data-backdrop-preblurred')).toBeNull();
    } finally {
      URL.revokeObjectURL = originalRevoke;
    }
  });

  it('switches ThemeHeroFigure aria-label and Pixel Pack accessible role label live between English and Spanish', () => {
    resetAppLocaleForTests('en');
    try {
      render(<ThemeHeroFigure character="argos-hound-profile" figure="argos-presence" variant="hero" />);
      const fig = screen.getByTestId('theme-hero-figure-argos-presence');
      expect(fig).toHaveAttribute('aria-label', 'Interact with Argos Perfil');
      expect(fig).toHaveAttribute('title', 'Click to trigger Argos optical pulse');
      expect(
        screen.getByRole('img', { name: 'Argos Profile · Geometric Hound' })
      ).toBeInTheDocument();

      act(() => {
        setAppLocale('es');
      });

      expect(fig).toHaveAttribute('aria-label', 'Interactuar con Argos Perfil');
      expect(fig).toHaveAttribute('title', 'Haz clic para activar el pulso óptico de Argos');
      expect(
        screen.getByRole('img', { name: 'Argos Perfil · Sabueso Geométrico' })
      ).toBeInTheDocument();
    } finally {
      resetAppLocaleForTests();
    }
  });
});
