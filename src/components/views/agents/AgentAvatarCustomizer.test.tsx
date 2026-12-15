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

describe('AgentAvatarCustomizer (Companion Studio)', () => {
  beforeEach(() => {
    resetAppLocaleForTests();
    clearInstalledCharacterPacksForTest();
  });

  afterEach(() => {
    clearInstalledCharacterPacksForTest();
    resetAppLocaleForTests();
  });

  it('preserves exported geometry constants and helper', () => {
    expect(FORMS.length).toBe(8);
    expect(EYES.length).toBe(5);
    expect(AURAS.length).toBe(5);
    expect(ACCESSORIES.length).toBe(6);
    expect(SWATCHES.length).toBe(12);
    expect(FORM_NAMES.capsule).toBe('Capsule');
    expect(EYE_NAMES.visor).toBe('Visor');
    expect(getFormPath('diamond')).toContain('M ');
  });

  it('renders collapsed summary and expands studio with 84px reactive preview, state pills, and zero Core Preview tabs', () => {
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
    const customizeBtn = screen.getByRole('button', { name: 'Customize' });
    fireEvent.click(customizeBtn);

    expect(screen.getByRole('button', { name: 'Done' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Core/i })).not.toBeInTheDocument();

    const previewSvg = container.querySelector('.ap-studio__stage svg.agent-avatar');
    expect(previewSvg).toBeInTheDocument();
    expect(previewSvg).toHaveAttribute('width', '84');
    expect(previewSvg).toHaveAttribute('height', '84');

    fireEvent.click(screen.getByRole('button', { name: 'Working' }));
    expect(previewSvg).toHaveAttribute('data-state', 'running');

    fireEvent.click(screen.getByRole('button', { name: 'Alert' }));
    expect(previewSvg).toHaveAttribute('data-state', 'needsYou');

    fireEvent.click(screen.getByRole('button', { name: 'Idle' }));
    expect(previewSvg).toHaveAttribute('data-state', 'idle');

    fireEvent.click(screen.getByRole('button', { name: 'Poke' }));
    const stageWrap = container.querySelector('.ap-studio__stage [data-interactive="true"]');
    expect(stageWrap).toHaveAttribute('data-poked', 'true');
  });

  it('supports Companion customization (8 shapes, 5 eyes, accessories, redesigned auras, 12 colours, Shuffle & Reset)', () => {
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
        onUpdateAvatar={onUpdateAvatar}
        onResetAvatar={onResetAvatar}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Customize' }));

    fireEvent.click(screen.getByRole('button', { name: 'Capsule' }));
    expect(onUpdateAvatar).toHaveBeenLastCalledWith(
      expect.objectContaining({ form: 'capsule' })
    );

    fireEvent.click(screen.getByRole('button', { name: 'Visor' }));
    expect(onUpdateAvatar).toHaveBeenLastCalledWith(
      expect.objectContaining({ eyes: 'visor' })
    );

    fireEvent.click(screen.getByRole('button', { name: 'Wizard' }));
    expect(onUpdateAvatar).toHaveBeenLastCalledWith(
      expect.objectContaining({ accessory: 'wizard' })
    );

    fireEvent.click(screen.getByRole('button', { name: 'Orbit' }));
    expect(onUpdateAvatar).toHaveBeenLastCalledWith(
      expect.objectContaining({ aura: 'orbit' })
    );

    fireEvent.click(screen.getByRole('button', { name: 'Colour 6' }));
    expect(onUpdateAvatar).toHaveBeenLastCalledWith(
      expect.objectContaining({ swatch: 5 })
    );

    fireEvent.click(screen.getByRole('button', { name: 'Shuffle' }));
    expect(onUpdateAvatar).toHaveBeenCalled();

    const resetBtn = screen.getByRole('button', { name: 'Reset' });
    expect(resetBtn).not.toBeDisabled();
    fireEvent.click(resetBtn);
    expect(onResetAvatar).toHaveBeenCalledTimes(1);
  });

  it('updates avatar studio labels and options live when switching between en and es', () => {
    render(
      <AgentAvatarCustomizer
        effectiveId="agent-orion"
        customAvatar={null}
        onUpdateAvatar={vi.fn()}
        onResetAvatar={vi.fn()}
      />
    );

    expect(screen.getByText('Face')).toBeInTheDocument();
    expect(screen.getByText('Generated')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Customize' }));
    expect(screen.getByRole('button', { name: 'Done' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Shuffle' })).toBeInTheDocument();

    act(() => {
      setAppLocale('es');
    });

    expect(screen.getByText('Apariencia')).toBeInTheDocument();
    expect(screen.getByText('Generado')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Listo' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Aleatorio' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Trabajando' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cápsula' })).toBeInTheDocument();

    act(() => {
      setAppLocale('en');
    });

    expect(screen.getByText('Face')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Done' })).toBeInTheDocument();
  });

  it('allows selecting PixelFX characters from built-in and installed Marketplace packs, opens Marketplace, shuffles characters, and switches back to Shapes', () => {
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

      // Switch to Characters tab
      fireEvent.click(screen.getByTestId('agent-avatar-mode-character'));
      expect(screen.getByTestId('agent-avatar-character-studio')).toBeInTheDocument();
      expect(screen.getByTestId('agent-avatar-pack-pack')).toBeInTheDocument();
      expect(screen.getByTestId('agent-avatar-pack-prowl')).toBeInTheDocument();
      expect(screen.getByTestId('agent-avatar-pack-anime-legends')).toBeInTheDocument();

      // Switch to downloaded Anime Legends pack and select Goku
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
      const powerBtn = screen.getByTestId('agent-avatar-cast-power-btn');
      expect(powerBtn).toHaveTextContent('Kamehameha');
      fireEvent.click(powerBtn);
      expect(screen.getByTestId('agent-avatar-power-pill')).toHaveTextContent('Kamehameha');

      // Browse Marketplace dispatches characters pillar navigation
      fireEvent.click(screen.getByTestId('agent-avatar-browse-marketplace'));
      expect(onOpenMarketplace).toHaveBeenCalledTimes(1);
      const detail = (onOpenMarketplace.mock.calls[0][0] as CustomEvent).detail;
      expect(detail).toEqual({ pillar: 'characters', subTab: 'gallery' });

      // Shuffle in Characters mode picks another character
      fireEvent.click(screen.getByRole('button', { name: 'Shuffle' }));
      expect(onUpdateAvatar).toHaveBeenLastCalledWith(
        expect.objectContaining({
          kind: 'character',
          character: expect.objectContaining({
            packId: expect.any(String),
            archetype: expect.any(String),
          }),
        })
      );

      // Switching back to Shapes and choosing a form clears character override
      fireEvent.click(screen.getByTestId('agent-avatar-mode-companion'));
      fireEvent.click(screen.getByRole('button', { name: 'Diamond' }));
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
