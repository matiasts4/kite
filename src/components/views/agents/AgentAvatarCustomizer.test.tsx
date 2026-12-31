import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, fireEvent } from '@testing-library/react';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';
import {
  AgentAvatarCustomizer,
  ACCESSORIES,
  AURAS,
  FORMS,
  EYES,
  SWATCHES,
  FORM_NAMES,
  EYE_NAMES,
  getFormPath,
} from './AgentAvatarCustomizer';
import type { AvatarChoice } from '../../AgentAvatar';
import {
  BUILT_IN_CANINE_ARCHETYPE_META,
  clearInstalledCharacterPacksForTest,
  registerInstalledCharacterPackRuntime,
} from '../../../lib/pack/characterPackRegistry';
import { OPEN_MARKETPLACE_EVENT } from '../../../lib/marketplaceNav';
import type {
  InstalledCharacterPackDto,
  KiteCharacterPackManifestDto,
} from '../../../lib/ipc/characterPackCatalog';

function registerAnimeLegendsPackForTest(): void {
  const archetypes = {
    ...BUILT_IN_CANINE_ARCHETYPE_META,
    coordinator: {
      label: 'Goku',
      subtitle: 'Super Saiyan · Ki Aura',
      power: { name: 'Kamehameha', accent: '#38bdf8' },
    },
    alpha: {
      label: 'Naruto',
      subtitle: 'Hidden Leaf · Rasengan',
      power: { name: 'Rasengan', accent: '#38bdf8' },
    },
  };
  const makeStates = (arch: string) => ({
    working: `sprites/${arch}-working.png`,
    waiting: `sprites/${arch}-waiting.png`,
    needs_you: `sprites/${arch}-needs_you.png`,
    done: `sprites/${arch}-done.png`,
    issue: `sprites/${arch}-issue.png`,
    retired: `sprites/${arch}-retired.png`,
    special: `sprites/${arch}-special.png`,
  });
  const dto: InstalledCharacterPackDto = {
    id: 'anime-legends',
    name: 'Anime Legends',
    version: '1.0.0',
    description: 'Shonen heroes',
    author: 'Kite Studio',
    minKiteVersion: '0.1.128',
    category: 'anime',
    tags: ['anime'],
    frameWidth: 48,
    frameHeight: 48,
    frames: 8,
    fps: 8,
    archetypes,
    swatches: ['#f59e0b'],
    diskSizeBytes: 102_000,
    sha256: 'b'.repeat(64),
    installedAtMs: 1700000000,
  };
  const manifest: KiteCharacterPackManifestDto = {
    schemaVersion: 1,
    id: 'anime-legends',
    name: 'Anime Legends',
    version: '1.0.0',
    description: 'Shonen heroes',
    author: 'Kite Studio',
    minKiteVersion: '0.1.128',
    category: 'anime',
    tags: ['anime'],
    frameWidth: 48,
    frameHeight: 48,
    frames: 8,
    fps: 8,
    archetypes,
    sprites: {
      coordinator: makeStates('coordinator'),
      alpha: makeStates('alpha'),
      tracker: makeStates('tracker'),
      hunter: makeStates('hunter'),
      sentinel: makeStates('sentinel'),
      arctic: makeStates('arctic'),
      watcher: makeStates('watcher'),
    },
    preview: { previewImage: 'preview.png', swatches: ['#f59e0b'] },
  };
  registerInstalledCharacterPackRuntime(dto, manifest);
}

describe('AgentAvatarCustomizer (Unified 2-Column Avatar Studio)', () => {
  beforeEach(() => {
    resetAppLocaleForTests();
    clearInstalledCharacterPacksForTest();
  });

  afterEach(() => {
    clearInstalledCharacterPacksForTest();
    resetAppLocaleForTests();
  });

  it('preserves and expands exported geometry constants and helper', () => {
    expect(FORMS.length).toBe(10);
    expect(EYES.length).toBe(7);
    expect(AURAS.length).toBe(5);
    expect(ACCESSORIES.length).toBe(8);
    expect(SWATCHES.length).toBe(12);
    expect(FORM_NAMES.capsule).toBe('Capsule');
    expect(FORM_NAMES.clover).toBe('Clover');
    expect(EYE_NAMES.visor).toBe('Visor');
    expect(EYE_NAMES.wink).toBe('Wink');
    expect(getFormPath('diamond')).toContain('M ');
    expect(getFormPath('clover')).toContain('M ');
  });

  it('keeps the exact same 2-column .bot-studio shell across 3D Studio, Pixel Characters, and 2D Shapes without inline consumption telemetry', () => {
    const onUpdateAvatar = vi.fn();
    const onResetAvatar = vi.fn();

    const { container } = render(
      <AgentAvatarCustomizer
        effectiveId="agent-orion"
        customAvatar={null}
        onUpdateAvatar={onUpdateAvatar}
        onResetAvatar={onResetAvatar}
      />
    );

    expect(screen.getByText('Generated')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Customize' }));

    expect(screen.getByRole('button', { name: 'Done' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Core/i })).not.toBeInTheDocument();

    // Auto-generated null avatars open in 2D Shapes mode by default; switching to 3D Studio still works cleanly
    expect(screen.getByTestId('agent-avatar-shapes-shell')).toHaveClass('bot-studio');
    fireEvent.click(screen.getByTestId('agent-avatar-mode-studio3d'));
    expect(screen.getByTestId('agent-avatar-studio3d')).toHaveClass('bot-studio');
    expect(screen.getByTestId('bot-studio-stage')).toBeInTheDocument();
    expect(screen.queryByTestId('bot-studio-telemetry')).not.toBeInTheDocument();
    expect(screen.queryByTestId('bot-studio-hud-toggle')).not.toBeInTheDocument();

    // Switching to Pixel Characters preserves the 2-column .bot-studio shell & sticky right stage
    fireEvent.click(screen.getByTestId('agent-avatar-mode-character'));
    expect(screen.getByTestId('agent-avatar-pixel-shell')).toHaveClass('bot-studio');
    expect(screen.getByTestId('avatar-studio-stage')).toHaveAttribute(
      'data-studio-stage-mode',
      'character'
    );

    // Switching to 2D Shapes preserves the 2-column .bot-studio shell & sticky right stage with state controls
    fireEvent.click(screen.getByTestId('agent-avatar-mode-companion'));
    expect(screen.getByTestId('agent-avatar-shapes-shell')).toHaveClass('bot-studio');
    expect(screen.getByTestId('avatar-studio-stage')).toHaveAttribute(
      'data-studio-stage-mode',
      'companion'
    );

    const previewSvg = container.querySelector('.bot-studio__stage svg.agent-avatar');
    expect(previewSvg).toBeInTheDocument();
    expect(previewSvg).toHaveAttribute('width', '216');
    expect(previewSvg).toHaveAttribute('height', '216');

    fireEvent.click(screen.getByTestId('avatar-studio-state-running'));
    expect(previewSvg).toHaveAttribute('data-state', 'running');

    fireEvent.click(screen.getByTestId('avatar-studio-state-needsYou'));
    expect(previewSvg).toHaveAttribute('data-state', 'needsYou');

    fireEvent.click(screen.getByTestId('avatar-studio-state-idle'));
    expect(previewSvg).toHaveAttribute('data-state', 'idle');

    // Stage action pad triggers action animation directly on 2D Shapes preview
    fireEvent.click(screen.getByTestId('avatar-studio-action-spin'));
    expect(previewSvg).toHaveAttribute('data-action', 'spin');
  });

  it('supports 5-tab 3D Bot Studio (Eyes, Face, Material, Accessories, Personality, Presets, Camera, Action Pad & JSON import)', () => {
    const onUpdateAvatar = vi.fn();
    const onResetAvatar = vi.fn();

    render(
      <AgentAvatarCustomizer
        effectiveId="agent-3d-studio"
        customAvatar={null}
        defaultExpanded
        onUpdateAvatar={onUpdateAvatar}
        onResetAvatar={onResetAvatar}
      />
    );

    fireEvent.click(screen.getByTestId('agent-avatar-mode-studio3d'));

    // Default active tab is Material with all 8 finishes and interactive HSV color wheel (no native OS color input)
    expect(screen.getByTestId('bot-studio-tab-material')).toBeInTheDocument();
    expect(screen.getByTestId('bot-studio-color-wheel')).toBeInTheDocument();
    expect(screen.getByTestId('bot-studio-color-value')).toBeInTheDocument();
    expect(document.querySelector('input[type="color"]')).toBeNull();

    // Starter archetype preset applies curated look in 1 click
    expect(screen.getByTestId('bot-studio-presets')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('bot-studio-preset-arctic'));
    expect(onUpdateAvatar).toHaveBeenLastCalledWith(
      expect.objectContaining({
        kind: 'studio3d',
        studio3d: expect.objectContaining({
          material: 'crystal',
          accessories: expect.objectContaining({ hat: 'beanie', outfit: 'scarf' }),
        }),
      })
    );

    fireEvent.click(screen.getByTestId('bot-studio-material-crystal'));
    expect(onUpdateAvatar).toHaveBeenLastCalledWith(
      expect.objectContaining({
        kind: 'studio3d',
        studio3d: expect.objectContaining({ material: 'crystal' }),
      })
    );

    fireEvent.change(screen.getByTestId('bot-studio-hex-input'), {
      target: { value: '#ff6b5c' },
    });
    expect(onUpdateAvatar).toHaveBeenLastCalledWith(
      expect.objectContaining({
        kind: 'studio3d',
        studio3d: expect.objectContaining({ color: '#ff6b5c' }),
      })
    );

    // Dragging the color wheel updates live stage locally and commits ONCE on pointer release
    const wheel = screen.getByTestId('bot-studio-color-wheel');
    wheel.getBoundingClientRect = () =>
      ({
        left: 0,
        top: 0,
        width: 104,
        height: 104,
        right: 104,
        bottom: 104,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect;
    onUpdateAvatar.mockClear();
    fireEvent.pointerDown(wheel, { clientX: 80, clientY: 52, pointerId: 1 });
    fireEvent.pointerMove(wheel, { clientX: 70, clientY: 82, pointerId: 1 });
    expect(onUpdateAvatar).not.toHaveBeenCalled();
    fireEvent.pointerUp(wheel, { clientX: 40, clientY: 86, pointerId: 1 });
    expect(onUpdateAvatar).toHaveBeenCalledTimes(1);

    // Eyes, Face, Accessories, Personality tabs
    fireEvent.click(screen.getByTestId('bot-studio-nav-eyes'));
    fireEvent.click(screen.getByTestId('bot-studio-eye-visor'));
    fireEvent.click(screen.getByTestId('bot-studio-nav-face'));
    fireEvent.click(screen.getByTestId('bot-studio-appendage-antennae'));
    fireEvent.click(screen.getByTestId('bot-studio-nav-accessories'));
    fireEvent.click(screen.getByTestId('bot-studio-hat-crown'));
    fireEvent.click(screen.getByTestId('bot-studio-nav-personality'));
    fireEvent.click(screen.getByTestId('bot-studio-personality-energetic'));

    // Camera angle pills & Action pad
    fireEvent.click(screen.getByTestId('bot-studio-camera-front'));
    expect(screen.getByTestId('bot-studio-camera-front')).toHaveAttribute('aria-pressed', 'true');
    for (const act of ['hop', 'wave', 'spin', 'celebrate', 'pulse']) {
      fireEvent.click(screen.getByTestId(`bot-studio-action-${act}`));
    }

    // Randomize & JSON import
    fireEvent.click(screen.getByTestId('bot-studio-randomize'));
    fireEvent.click(screen.getByTestId('bot-studio-import-toggle'));
    fireEvent.change(screen.getByRole('textbox', { name: 'Import bot' }), {
      target: {
        value: JSON.stringify({
          material: 'metal',
          appendage: 'kite_wings',
          color: '#34d399',
        }),
      },
    });
    fireEvent.click(screen.getByTestId('bot-studio-import-apply'));
    expect(onUpdateAvatar).toHaveBeenLastCalledWith(
      expect.objectContaining({
        kind: 'studio3d',
        studio3d: expect.objectContaining({
          material: 'metal',
          appendage: 'kite_wings',
          color: '#34d399',
        }),
      })
    );
  });

  it('supports full 4-tab 2D Shapes Studio (presets, 10 shapes, 7 eyes, mouths, cheeks, 6 finishes, HSV color, accessories, auras, personality, randomize & JSON import)', () => {
    const onUpdateAvatar = vi.fn();
    const onResetAvatar = vi.fn();
    const initial: AvatarChoice = {
      form: 'squircle',
      swatch: 0,
      eyes: 'oval',
      aura: 'none',
      accessory: 'none',
    };

    render(
      <AgentAvatarCustomizer
        effectiveId="agent-orion"
        customAvatar={initial}
        defaultExpanded
        onUpdateAvatar={onUpdateAvatar}
        onResetAvatar={onResetAvatar}
      />
    );

    // Starter preset applies curated look
    fireEvent.click(screen.getByTestId('shapes-studio-preset-neon-visor'));
    expect(onUpdateAvatar).toHaveBeenLastCalledWith(
      expect.objectContaining({
        form: 'hex',
        finish: 'neon',
        eyes: 'visor',
        aura: 'scan',
      })
    );

    // Shape & Face tab
    fireEvent.click(screen.getByTestId('shapes-studio-form-clover'));
    expect(onUpdateAvatar).toHaveBeenLastCalledWith(expect.objectContaining({ form: 'clover' }));

    fireEvent.click(screen.getByTestId('shapes-studio-eye-wink'));
    expect(onUpdateAvatar).toHaveBeenLastCalledWith(expect.objectContaining({ eyes: 'wink' }));

    fireEvent.click(screen.getByTestId('shapes-studio-mouth-cat'));
    expect(onUpdateAvatar).toHaveBeenLastCalledWith(expect.objectContaining({ mouth: 'cat' }));

    fireEvent.click(screen.getByTestId('shapes-studio-cheek-blush'));
    expect(onUpdateAvatar).toHaveBeenLastCalledWith(expect.objectContaining({ cheeks: 'blush' }));

    // Material & Color tab (6 finishes + HSV wheel + feature ink)
    fireEvent.click(screen.getByTestId('shapes-studio-nav-material'));
    fireEvent.click(screen.getByTestId('shapes-studio-finish-glass'));
    expect(onUpdateAvatar).toHaveBeenLastCalledWith(expect.objectContaining({ finish: 'glass' }));

    fireEvent.change(screen.getByTestId('bot-studio-hex-input'), {
      target: { value: '#a78bfa' },
    });
    expect(onUpdateAvatar).toHaveBeenLastCalledWith(
      expect.objectContaining({ customColor: '#a78bfa' })
    );

    fireEvent.click(screen.getByTestId('shapes-studio-ink-light'));
    expect(onUpdateAvatar).toHaveBeenLastCalledWith(
      expect.objectContaining({ featureInk: 'light' })
    );

    // Accessories & Aura tab
    fireEvent.click(screen.getByTestId('shapes-studio-nav-effects'));
    fireEvent.click(screen.getByTestId('shapes-studio-acc-halo'));
    expect(onUpdateAvatar).toHaveBeenLastCalledWith(expect.objectContaining({ accessory: 'halo' }));

    fireEvent.click(screen.getByTestId('shapes-studio-aura-orbit'));
    expect(onUpdateAvatar).toHaveBeenLastCalledWith(expect.objectContaining({ aura: 'orbit' }));

    // Personality tab
    fireEvent.click(screen.getByTestId('shapes-studio-nav-personality'));
    fireEvent.click(screen.getByTestId('shapes-studio-personality-energetic'));
    expect(onUpdateAvatar).toHaveBeenLastCalledWith(
      expect.objectContaining({ personality: 'energetic' })
    );

    // Randomize, Import JSON, Reset
    fireEvent.click(screen.getByTestId('avatar-studio-randomize'));
    expect(onUpdateAvatar).toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('avatar-studio-import-toggle'));
    fireEvent.change(screen.getByRole('textbox', { name: 'Import JSON' }), {
      target: {
        value: JSON.stringify({
          form: 'star',
          customColor: '#34d399',
          finish: 'outlined',
          eyes: 'happy',
          mouth: 'smile',
        }),
      },
    });
    fireEvent.click(screen.getByTestId('avatar-studio-import-apply'));
    expect(onUpdateAvatar).toHaveBeenLastCalledWith(
      expect.objectContaining({
        form: 'star',
        customColor: '#34d399',
        finish: 'outlined',
        eyes: 'happy',
        mouth: 'smile',
      })
    );

    fireEvent.click(screen.getByTestId('avatar-studio-reset'));
    expect(onResetAvatar).toHaveBeenCalledTimes(1);
  });

  it('supports full 4-tab Pixel Characters Studio (packs, Marketplace, tint/color/flip/scale, SVG auras, motion, power cast & randomize)', () => {
    registerAnimeLegendsPackForTest();
    const onUpdateAvatar = vi.fn();
    const onResetAvatar = vi.fn();
    const onOpenMarketplace = vi.fn();
    window.addEventListener(OPEN_MARKETPLACE_EVENT, onOpenMarketplace);

    try {
      const { rerender } = render(
        <AgentAvatarCustomizer
          effectiveId="agent-hero"
          customAvatar={null}
          onUpdateAvatar={onUpdateAvatar}
          onResetAvatar={onResetAvatar}
        />
      );

      fireEvent.click(screen.getByRole('button', { name: 'Customize' }));
      fireEvent.click(screen.getByTestId('agent-avatar-mode-character'));

      expect(screen.getByTestId('agent-avatar-character-studio')).toBeInTheDocument();
      expect(screen.getByTestId('agent-avatar-pack-pack')).toBeInTheDocument();
      expect(screen.getByTestId('agent-avatar-pack-prowl')).toBeInTheDocument();
      expect(screen.getByTestId('agent-avatar-pack-anime-legends')).toBeInTheDocument();

      // Switch to Anime Legends pack and select Goku
      fireEvent.click(screen.getByTestId('agent-avatar-pack-anime-legends'));
      const gokuBtn = screen.getByTestId('agent-avatar-char-anime-legends-coordinator');
      expect(gokuBtn).toHaveTextContent('Goku');
      fireEvent.click(gokuBtn);

      expect(onUpdateAvatar).toHaveBeenLastCalledWith(
        expect.objectContaining({
          kind: 'character',
          character: { packId: 'anime-legends', archetype: 'coordinator' },
        })
      );

      const savedCharacterChoice = onUpdateAvatar.mock.calls[
        onUpdateAvatar.mock.calls.length - 1
      ][0] as AvatarChoice;
      rerender(
        <AgentAvatarCustomizer
          effectiveId="agent-hero"
          customAvatar={savedCharacterChoice}
          onUpdateAvatar={onUpdateAvatar}
          onResetAvatar={onResetAvatar}
        />
      );
      expect(screen.getByText('Goku · Anime Legends')).toBeInTheDocument();

      // Power Cast button in right-hand unified stage action pad casts Kamehameha
      const powerBtn = screen.getByTestId('agent-avatar-cast-power-btn');
      expect(powerBtn).toHaveTextContent('Kamehameha');
      fireEvent.click(powerBtn);
      expect(screen.getByTestId('agent-avatar-power-pill')).toHaveTextContent('Kamehameha');

      // Browse Marketplace dispatches characters pillar navigation
      fireEvent.click(screen.getByTestId('agent-avatar-browse-marketplace'));
      expect(onOpenMarketplace).toHaveBeenCalledTimes(1);
      const detail = (onOpenMarketplace.mock.calls[0][0] as CustomEvent).detail;
      expect(detail).toEqual({ pillar: 'characters', subTab: 'gallery' });

      // Color & Style tab (tint mode, hex color, flip, scale)
      fireEvent.click(screen.getByTestId('pixel-studio-nav-style'));
      fireEvent.click(screen.getByTestId('pixel-studio-tint-neon'));
      expect(onUpdateAvatar).toHaveBeenLastCalledWith(
        expect.objectContaining({
          kind: 'character',
          characterStyle: expect.objectContaining({ tintMode: 'neon' }),
        })
      );
      fireEvent.click(screen.getByTestId('pixel-studio-flip-mirrored'));
      expect(onUpdateAvatar).toHaveBeenLastCalledWith(
        expect.objectContaining({
          kind: 'character',
          characterStyle: expect.objectContaining({ flipX: true }),
        })
      );

      // Effects & Aura tab
      fireEvent.click(screen.getByTestId('pixel-studio-nav-effects'));
      fireEvent.click(screen.getByTestId('pixel-studio-aura-orbit'));
      expect(onUpdateAvatar).toHaveBeenLastCalledWith(
        expect.objectContaining({
          kind: 'character',
          aura: 'orbit',
        })
      );

      // Motion tab
      fireEvent.click(screen.getByTestId('pixel-studio-nav-motion'));
      fireEvent.click(screen.getByTestId('pixel-studio-personality-playful'));
      expect(onUpdateAvatar).toHaveBeenLastCalledWith(
        expect.objectContaining({
          kind: 'character',
          personality: 'playful',
        })
      );

      // Randomize in Characters mode picks a Pixel character
      fireEvent.click(screen.getByTestId('avatar-studio-randomize'));
      expect(onUpdateAvatar).toHaveBeenLastCalledWith(
        expect.objectContaining({
          kind: 'character',
          character: expect.objectContaining({
            packId: expect.any(String),
            archetype: expect.any(String),
          }),
        })
      );

      // Switching back to 2D Shapes and choosing a form clears character override
      fireEvent.click(screen.getByTestId('agent-avatar-mode-companion'));
      fireEvent.click(screen.getByTestId('shapes-studio-form-diamond'));
      const shapeCall = onUpdateAvatar.mock.calls[
        onUpdateAvatar.mock.calls.length - 1
      ][0] as AvatarChoice;
      expect(shapeCall.form).toBe('diamond');
      expect(shapeCall.character).toBeUndefined();
      expect(shapeCall.kind).toBeUndefined();
    } finally {
      window.removeEventListener(OPEN_MARKETPLACE_EVENT, onOpenMarketplace);
    }
  });

  it('updates avatar studio labels live when switching between en and es across modes', () => {
    render(
      <AgentAvatarCustomizer
        effectiveId="agent-orion"
        customAvatar={null}
        onUpdateAvatar={vi.fn()}
        onResetAvatar={vi.fn()}
      />
    );

    expect(screen.getByText('Face')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Customize' }));
    expect(screen.getByRole('button', { name: 'Done' })).toBeInTheDocument();

    act(() => {
      setAppLocale('es');
    });

    expect(screen.getByText('Apariencia')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Listo' })).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('agent-avatar-mode-studio3d'));
    expect(screen.getByRole('tab', { name: 'Accesorios' })).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('agent-avatar-mode-character'));
    expect(screen.getByRole('tab', { name: 'Color y estilo' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Efectos y aura' })).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('agent-avatar-mode-companion'));
    expect(screen.getByRole('tab', { name: 'Forma y rostro' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Trabajando' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Trébol' })).toBeInTheDocument();

    act(() => {
      setAppLocale('en');
    });
    expect(screen.getByText('Face')).toBeInTheDocument();
  });

  it('shows uninstalled pack fallback notice when an agent references a removed Marketplace pack', () => {
    render(
      <AgentAvatarCustomizer
        effectiveId="agent-missing"
        customAvatar={{
          form: 'squircle',
          swatch: 0,
          eyes: 'oval',
          kind: 'character',
          character: { packId: 'pocket-monsters', archetype: 'coordinator' },
        }}
        onUpdateAvatar={vi.fn()}
        onResetAvatar={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Customize' }));
    expect(screen.getByTestId('agent-avatar-missing-pack')).toHaveTextContent('pocket-monsters');
  });
});
