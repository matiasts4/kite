import { describe, it, expect, beforeEach, vi } from 'vitest';
import { DIFF_SURFACE_THEME_UNSAFE_CSS } from '../../lib/diffs/diffRendering';
import { render, screen } from '@testing-library/react';
import { StageBackdrop } from './StageBackdrop';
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

  it('migrates legacy, Ghosty & Sentinel IDs directly to Argos Guardián, supports custom color and fallbackFigure, and returns null for none', () => {
    const { rerender, container } = render(
      <ThemeHeroFigure color="#eef2ff" figure="argos-presence" status="thinking" variant="hero" voiceLevel={0.4} voiceState="listening" />
    );

    const fig = screen.getByTestId('theme-hero-figure-argos-presence');
    expect(fig).toBeTruthy();
    expect(fig).toHaveAttribute('data-figure-character', 'argos-hound');
    expect(fig).toHaveAttribute('data-figure-style', 'argos-presence');
    expect(fig).toHaveAttribute('data-figure-family', 'companion');
    expect(fig).toHaveAttribute('data-figure-color', '#eef2ff');
    expect(fig.style.getPropertyValue('--figure-tone')).toBe('#eef2ff');
    expect(fig).toHaveAttribute('data-status', 'thinking');
    expect(fig).toHaveAttribute('data-voice-state', 'listening');
    expect(fig.querySelector('.kite-hc__sentinel-stage')).not.toBeNull();
    expect(fig.querySelector('.kite-hc__sculpture-tilt')).toBeNull();

    // Legacy & retired Ghosty / Sentinel IDs normalize directly to Argos Guardián
    rerender(<ThemeHeroFigure character={'ghosty' as never} figure={'ghost-wizard' as never} variant="hero" />);
    const migratedGhosty = screen.getByTestId('theme-hero-figure-argos-presence');
    expect(migratedGhosty).toHaveAttribute('data-figure-character', 'argos-hound');

    rerender(<ThemeHeroFigure character={'sentinel-v-visor' as never} figure={'argos-sentinel' as never} variant="hero" />);
    expect(screen.getByTestId('theme-hero-figure-argos-presence')).toHaveAttribute(
      'data-figure-character',
      'argos-hound'
    );

    rerender(<ThemeHeroFigure figure="none" fallbackFigure="argos-presence" variant="hero" />);
    expect(screen.getByTestId('theme-hero-figure-argos-presence')).toBeTruthy();

    rerender(<ThemeHeroFigure figure="none" variant="hero" />);
    expect(container.querySelector('[data-testid^="theme-hero-figure-"]')).toBeNull();
  });

  it('renders all 4 bespoke Argos Hound & Eye variations with rigid sculpture stage, live scanner beam, voice bars, and persisted ChatHome hero', () => {
    const argosVariations = [
      'argos-hound',
      'argos-hound-profile',
      'argos-eye-eclipse',
      'argos-eye-prism',
    ] as const;

    const { rerender, unmount } = render(
      <ThemeHeroFigure character="argos-hound" figure="argos-presence" variant="hero" />
    );

    for (const character of argosVariations) {
      // Thinking state runs optical scanner sweep inside the fixed emblem
      rerender(
        <ThemeHeroFigure
          character={character}
          color="#2dd4bf"
          figure="argos-presence"
          status="thinking"
          variant="hero"
        />
      );
      const fig = screen.getByTestId('theme-hero-figure-argos-presence');
      expect(fig).toHaveAttribute('data-figure-character', character);
      expect(fig).toHaveAttribute('data-figure-color', '#2dd4bf');
      expect(fig.querySelector(`.kite-hc--${character}`)).not.toBeNull();
      expect(fig.querySelector('.kite-hc__sentinel-stage')).not.toBeNull();
      expect(fig.querySelector('.kite-hc__sculpture-img')).not.toBeNull();
      expect(fig.querySelector('.kite-hc__scanner-beam')).not.toBeNull();

      // Speaking state renders live voice bars inside the eye/aperture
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
        character: 'argos-eye-eclipse',
        style: 'argos-presence',
        color: '#38bdf8',
        showWatermark: false,
      },
    });

    render(<ChatHome onStartThread={() => {}} />);
    const homeFig = screen.getByTestId('theme-hero-figure-argos-presence');
    expect(homeFig).toHaveAttribute('data-figure-character', 'argos-eye-eclipse');
    expect(homeFig.querySelector('.kite-hc--argos-eye-eclipse')).not.toBeNull();
  });

  it('renders both pure-vector Argos prototypes with distinct reposo, escuchando, pensando, and speaking optical states', () => {
    const prototypes = [
      { id: 'argos-hound-minimal', gazeClass: '.kite-hc__eye-gaze' },
      { id: 'argos-sigil-abstract', gazeClass: '.kite-hc__iris-gaze' },
    ] as const;

    const { rerender } = render(
      <ThemeHeroFigure character="argos-hound-minimal" figure="argos-presence" status="idle" variant="hero" />
    );

    for (const proto of prototypes) {
      // Reposo (idle)
      rerender(
        <ThemeHeroFigure
          character={proto.id}
          color="#38bdf8"
          figure="argos-presence"
          status="idle"
          variant="hero"
          voiceState="idle"
        />
      );
      const fig = screen.getByTestId('theme-hero-figure-argos-presence');
      expect(fig).toHaveAttribute('data-figure-character', proto.id);
      expect(fig.querySelector('.kite-hc__vector-emblem')).not.toBeNull();
      expect(fig.querySelector('.kite-hc__sculpture-img')).toBeNull();
      expect(fig.querySelector(proto.gazeClass)).not.toBeNull();
      expect(fig.querySelector('.kite-hc__idle-breath')).not.toBeNull();
      expect(fig.querySelector('.kite-hc__listen-wave')).toBeNull();

      // Escuchando (listening)
      rerender(
        <ThemeHeroFigure
          character={proto.id}
          color="#38bdf8"
          figure="argos-presence"
          status="idle"
          variant="hero"
          voiceLevel={0.56}
          voiceState="listening"
        />
      );
      expect(fig).toHaveAttribute('data-voice-state', 'listening');
      expect(fig.querySelectorAll('.kite-hc__listen-wave').length).toBeGreaterThanOrEqual(2);
      expect(fig.querySelector('.kite-hc__listen-attune')).not.toBeNull();

      // Pensando (thinking)
      rerender(
        <ThemeHeroFigure
          character={proto.id}
          color="#38bdf8"
          figure="argos-presence"
          status="thinking"
          variant="hero"
          voiceState="idle"
        />
      );
      expect(fig).toHaveAttribute('data-status', 'thinking');
      expect(fig.querySelector('.kite-hc__scanner-beam')).not.toBeNull();
      expect(fig.querySelectorAll('.kite-hc__think-node').length).toBeGreaterThanOrEqual(3);

      // Voz (speaking)
      rerender(
        <ThemeHeroFigure
          character={proto.id}
          color="#38bdf8"
          figure="argos-presence"
          status="idle"
          variant="hero"
          voiceLevel={0.72}
          voiceState="speaking"
        />
      );
      expect(fig.querySelector('.theme-hero-figure__bars')).not.toBeNull();
    }
  });

  it('plays optical-only ignition on mount/click and tracks cursor gaze inside rigid Argos Hound and Eye optics', async () => {
    const { fireEvent } = await import('@testing-library/react');
    const { rerender } = render(
      <ThemeHeroFigure character="argos-hound" figure="argos-presence" variant="hero" triggerKey="chat-1" />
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
        character="argos-hound"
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

    // Eye variations track 2D cursor gaze via .kite-hc__iris-gaze
    rerender(
      <ThemeHeroFigure
        character="argos-eye-prism"
        figure="argos-presence"
        variant="hero"
        triggerKey="chat-2"
        mood="idle"
      />
    );
    expect(fig).toHaveAttribute('data-reaction', 'greeting');
    expect(fig.querySelector('.kite-hc__iris-gaze')).not.toBeNull();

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
          const wall = screen.getByTestId(`stage-backdrop-wallpaper-${preset}`);
          expect(wall.getAttribute('style')).toContain(`/wallpapers/${preset}.jpg`);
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

  it('aligns Toaster, MermaidDiagram, PluginsView, and secondary modals with active theme & glass tokens', async () => {
    const fsSpecifier = ['node', 'fs'].join(':');
    const fs = (await import(/* @vite-ignore */ fsSpecifier)) as {
      readFileSync: (filePath: string, encoding: 'utf8') => string;
    };

    const appTsx = fs.readFileSync('src/App.tsx', 'utf8');
    const toastCss = fs.readFileSync('src/lib/toast.css', 'utf8');
    const mermaidTsx = fs.readFileSync('src/components/ui/MermaidDiagram.tsx', 'utf8');
    const pluginsTsx = fs.readFileSync('src/components/views/PluginsView.tsx', 'utf8');
    const agentResumeTsx = fs.readFileSync('src/components/modals/AgentPaneResumeModal.tsx', 'utf8');
    const resumeHostTsx = fs.readFileSync('src/components/modals/ResumeHost.tsx', 'utf8');
    const routinesTsx = fs.readFileSync('src/components/views/RoutinesView.tsx', 'utf8');

    expect(appTsx).toContain('<Toaster position="bottom-right" theme={appearance}');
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
    expect(themeVisualsCss).not.toContain('transform: translateZ(0)');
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
});
