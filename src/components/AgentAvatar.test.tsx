import { afterEach, describe, it, expect } from 'vitest';
import { render, fireEvent } from '@testing-library/react';
import {
  AgentAvatar,
  deriveAvatarChoice,
  FORMS,
  EYES,
  AURAS,
  ACCESSORIES,
  type AvatarChoice,
} from './AgentAvatar';
import {
  BUILT_IN_CANINE_ARCHETYPE_META,
  clearInstalledCharacterPacksForTest,
  registerInstalledCharacterPackRuntime,
} from '../lib/pack/characterPackRegistry';
import type {
  InstalledCharacterPackDto,
  KiteCharacterPackManifestDto,
} from '../lib/ipc/characterPackCatalog';

function makeTestInstalledPack(id: string, name: string, coordLabel: string): {
  dto: InstalledCharacterPackDto;
  manifest: KiteCharacterPackManifestDto;
} {
  const archetypes = {
    ...BUILT_IN_CANINE_ARCHETYPE_META,
    coordinator: { label: coordLabel, subtitle: 'Test Hero' },
  };
  const makeStates = (arch: string) => ({
    working: `sprites/${arch}-working.png`,
    waiting: `sprites/${arch}-waiting.png`,
    needs_you: `sprites/${arch}-needs_you.png`,
    done: `sprites/${arch}-done.png`,
    issue: `sprites/${arch}-issue.png`,
    retired: `sprites/${arch}-retired.png`,
  });
  const dto: InstalledCharacterPackDto = {
    id,
    name,
    version: '1.0.0',
    description: `${name} pack`,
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
    diskSizeBytes: 98_000,
    sha256: 'a'.repeat(64),
    installedAtMs: 1700000000,
  };
  const manifest: KiteCharacterPackManifestDto = {
    schemaVersion: 1,
    id,
    name,
    version: '1.0.0',
    description: `${name} pack`,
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
  return { dto, manifest };
}

describe('deriveAvatarChoice', () => {
  it('derives deterministic choices from agent id', () => {
    const a = deriveAvatarChoice('agent-alpha');
    const b = deriveAvatarChoice('agent-alpha');
    expect(a).toEqual(b);
    expect(FORMS).toContain(a.form);
    expect(EYES).toContain(a.eyes);
    expect(a.swatch).toBeGreaterThanOrEqual(0);
    expect(a.swatch).toBeLessThan(12);
    expect(a.aura).toBe('none');
  });

  it('preserves legacy AvatarChoice objects, coerces removed kind=core to companion, and normalizes swatches', () => {
    const fromObj = deriveAvatarChoice('agent-1', {
      form: 'hex',
      swatch: 3,
      eyes: 'dot',
    });
    expect(fromObj).toMatchObject({
      form: 'hex',
      swatch: 3,
      eyes: 'dot',
    });

    const fromJson = deriveAvatarChoice(
      'agent-1',
      JSON.stringify({ form: 'shield', swatch: 14, eyes: 'squint', kind: 'core' })
    );
    expect(fromJson).toMatchObject({
      form: 'shield',
      swatch: 2,
      eyes: 'squint',
    });
  });

  it('preserves aura and accessory fields when valid', () => {
    const choice: AvatarChoice = {
      form: 'capsule',
      swatch: 5,
      eyes: 'visor',
      aura: 'orbit',
      accessory: 'crown',
    };
    const derived = deriveAvatarChoice('agent-2', choice);
    expect(derived).toMatchObject(choice);
  });

  it('preserves valid PixelFX character selections and rejects invalid pack slugs or archetypes', () => {
    const fromCharJson = deriveAvatarChoice(
      'agent-goku',
      JSON.stringify({
        form: 'squircle',
        swatch: 2,
        eyes: 'oval',
        kind: 'character',
        character: { packId: 'anime-legends', archetype: 'coordinator' },
      })
    );
    expect(fromCharJson.kind).toBe('character');
    expect(fromCharJson.character).toEqual({
      packId: 'anime-legends',
      archetype: 'coordinator',
    });

    const invalidPack = deriveAvatarChoice('agent-bad', {
      form: 'hex',
      swatch: 1,
      eyes: 'dot',
      kind: 'character',
      character: { packId: '../escape', archetype: 'coordinator' },
    });
    expect(invalidPack.kind).toBeUndefined();
    expect(invalidPack.character).toBeUndefined();

    const invalidArch = deriveAvatarChoice('agent-bad2', {
      form: 'hex',
      swatch: 1,
      eyes: 'dot',
      kind: 'character',
      character: { packId: 'pack', archetype: 'unknown' as never },
    });
    expect(invalidArch.kind).toBeUndefined();
    expect(invalidArch.character).toBeUndefined();
  });
});

describe('AgentAvatar (Reactive Living Companion)', () => {
  afterEach(() => {
    clearInstalledCharacterPacksForTest();
  });
  it('renders all 8 companion forms, 5 eye/visor styles, and 5 accessories cleanly', () => {
    for (const form of FORMS) {
      const { container, unmount } = render(
        <AgentAvatar
          id={`form-${form}`}
          choice={{ form, swatch: 4, eyes: 'oval' }}
          size={48}
        />
      );
      const svg = container.querySelector('svg.agent-avatar');
      expect(svg).toBeInTheDocument();
      expect(svg).toHaveAttribute('data-kind', 'companion');
      expect(svg?.querySelector('[data-ap-body="true"]')).toBeInTheDocument();
      expect(svg?.querySelector('[data-ap-eyes="oval"]')).toBeInTheDocument();
      unmount();
    }

    for (const eyes of EYES) {
      const { container, unmount } = render(
        <AgentAvatar
          id={`eyes-${eyes}`}
          choice={{ form: 'squircle', swatch: 6, eyes }}
          size={48}
        />
      );
      const svg = container.querySelector('svg.agent-avatar');
      expect(svg?.querySelector(`[data-ap-eyes="${eyes}"]`)).toBeInTheDocument();
      unmount();
    }

    for (const accessory of ACCESSORIES.filter((a) => a !== 'none')) {
      const { container, unmount } = render(
        <AgentAvatar
          id={`acc-${accessory}`}
          choice={{ form: 'squircle', swatch: 5, eyes: 'oval', accessory }}
          size={64}
          variant="card"
        />
      );
      expect(container.querySelector(`[data-ap-accessory="${accessory}"]`)).toBeInTheDocument();
      unmount();
    }
  });

  it('renders redesigned studio auras on rich instances and stays lightweight on small non-interactive avatars', () => {
    for (const aura of AURAS.filter((a) => a !== 'none')) {
      const { container, unmount } = render(
        <AgentAvatar
          id="aura-test"
          choice={{ form: 'capsule', swatch: 3, eyes: 'visor', aura }}
          size={64}
          variant="card"
        />
      );
      expect(container.querySelector(`[data-ap-aura="${aura}"]`)).toBeInTheDocument();
      unmount();
    }

    const { container: smallContainer } = render(
      <AgentAvatar
        id="small-test"
        choice={{ form: 'squircle', swatch: 2, eyes: 'oval' }}
        size={24}
        state="running"
      />
    );
    const directSvg = smallContainer.firstElementChild;
    expect(directSvg?.tagName.toLowerCase()).toBe('svg');
    expect(directSvg).toHaveClass('agent-avatar', 'agent-avatar--running');
    expect(directSvg?.querySelector('circle[data-avatar-badge="true"]')).toBeInTheDocument();

    // Auto-generated null avatars default to studio3d (snapshot for compact sizes, live for hero)
    const { container: compact3d } = render(
      <AgentAvatar id="auto-3d-compact" size={28} state="running" label="Auto bot" />
    );
    const studioEl = compact3d.querySelector('.agent-avatar--studio3d');
    expect(studioEl).toBeInTheDocument();
    expect(studioEl).toHaveAttribute('data-kind', 'studio3d');
    expect(studioEl).toHaveAttribute('data-studio3d-mode', 'snapshot');
    expect(studioEl).toHaveAttribute('role', 'img');
    expect(studioEl).toHaveAttribute('aria-label', 'Auto bot');
    expect(compact3d.querySelector('[data-avatar-badge="true"]')).toBeInTheDocument();

    const { container: hero3d } = render(
      <AgentAvatar id="auto-3d-hero" variant="hero" size={120} />
    );
    const heroStudioEl = hero3d.querySelector('.agent-avatar--studio3d');
    expect(heroStudioEl).toHaveAttribute('data-kind', 'studio3d');
    expect(heroStudioEl).toHaveAttribute('data-studio3d-mode', 'live');
  });

  it('tracks viewport-wide pointer gaze CSS vars, tilt, and poke reactions when interactive', () => {
    const { container } = render(
      <AgentAvatar
        id="hero-agent"
        name="Orion"
        choice={{ form: 'squircle', swatch: 4, eyes: 'oval' }}
        variant="hero"
        size={96}
        interactive
        state="needsYou"
        mood="curious"
        label="Orion avatar"
      />
    );

    const wrap = container.querySelector('[data-interactive="true"]') as HTMLElement;
    expect(wrap).toBeInTheDocument();
    wrap.getBoundingClientRect = () =>
      ({
        left: 100,
        top: 100,
        width: 100,
        height: 100,
        right: 200,
        bottom: 200,
        x: 100,
        y: 100,
        toJSON: () => ({}),
      }) as DOMRect;

    // Cursor well outside the avatar bounds still visibly steers gaze & tilt
    fireEvent.pointerMove(wrap, { clientX: 400, clientY: 20 });
    expect(Number(wrap.style.getPropertyValue('--gaze-x'))).toBeGreaterThan(0.6);
    expect(Number(wrap.style.getPropertyValue('--gaze-y'))).toBeLessThan(-0.4);
    expect(wrap.style.getPropertyValue('--tilt-deg')).toMatch(/deg$/);

    // Leaving document resets gaze cleanly
    fireEvent(document, new Event('mouseleave'));
    expect(wrap.style.getPropertyValue('--gaze-x')).toBe('0');
    expect(wrap.style.getPropertyValue('--gaze-y')).toBe('0');

    fireEvent.click(wrap);
    expect(wrap).toHaveAttribute('data-poked', 'true');

    const svg = container.querySelector('svg.agent-avatar');
    expect(svg).toHaveAttribute('data-state', 'needsYou');
    expect(svg).toHaveAttribute('data-mood', 'curious');
    expect(svg).toHaveAttribute('role', 'img');
    expect(svg).toHaveAttribute('aria-label', 'Orion avatar');
  });

  it('renders built-in and downloaded Marketplace PixelFX characters with reactive states, badges, poke, and graceful fallback when uninstalled', () => {
    // 1. Built-in The Pack character
    const { container, rerender } = render(
      <AgentAvatar
        id="agent-pack"
        choice={{
          form: 'squircle',
          swatch: 0,
          eyes: 'oval',
          kind: 'character',
          character: { packId: 'pack', archetype: 'alpha' },
        }}
        size={48}
        state="running"
        variant="card"
        interactive
        label="Alpha Wolf"
      />
    );
    const charEl = container.querySelector('.agent-avatar--character');
    expect(charEl).toBeInTheDocument();
    expect(charEl).toHaveAttribute('data-kind', 'character');
    expect(charEl).toHaveAttribute('data-character-pack', 'pack');
    expect(charEl).toHaveAttribute('data-character-archetype', 'alpha');
    expect(charEl).toHaveAttribute('role', 'img');
    expect(charEl).toHaveAttribute('aria-label', 'Alpha Wolf');
    expect(container.querySelector('[data-testid="pixelfx-char-v2-alpha"]')).toHaveAttribute(
      'data-char-state',
      'working'
    );
    expect(container.querySelector('[data-avatar-badge="true"]')).toBeInTheDocument();

    // Clicking triggers signature Click-to-Cast 'special' power instead of generic 'done'
    const wrap = container.querySelector('[data-interactive="true"]') as HTMLElement;
    fireEvent.click(wrap);
    expect(wrap).toHaveAttribute('data-poked', 'true');
    const castingSprite = container.querySelector('[data-testid="pixelfx-char-v2-alpha"]');
    expect(castingSprite).toHaveAttribute('data-char-state', 'special');
    expect(castingSprite).toHaveAttribute('data-casting-power', 'true');
    expect(castingSprite).toHaveAttribute('data-power-name', 'Lunar Surge');
    expect(container.querySelector('[data-testid="agent-avatar-power-pill"]')).toHaveTextContent(
      'Lunar Surge'
    );

    // 2. Installed Marketplace character pack (Anime Legends -> Goku)
    const { dto, manifest } = makeTestInstalledPack('anime-legends', 'Anime Legends', 'Goku');
    registerInstalledCharacterPackRuntime(dto, manifest);
    rerender(
      <AgentAvatar
        id="agent-goku"
        choice={{
          form: 'hex',
          swatch: 2,
          eyes: 'visor',
          kind: 'character',
          character: { packId: 'anime-legends', archetype: 'coordinator' },
        }}
        size={32}
        state="needsYou"
      />
    );
    const dynamicChar = container.querySelector('.agent-avatar--character');
    expect(dynamicChar).toHaveAttribute('data-character-pack', 'anime-legends');
    expect(container.querySelector('[data-testid="pixelfx-char-v2-coordinator"]')).toHaveAttribute(
      'data-char-state',
      'needs_you'
    );
    expect(container.querySelector('img')?.getAttribute('src')).toContain('anime-legends');

    // 3. Uninstalled Marketplace pack gracefully falls back to geometric companion with zero broken images
    clearInstalledCharacterPacksForTest();
    rerender(
      <AgentAvatar
        id="agent-goku"
        choice={{
          form: 'hex',
          swatch: 2,
          eyes: 'visor',
          kind: 'character',
          character: { packId: 'anime-legends', archetype: 'coordinator' },
        }}
        size={32}
        state="idle"
      />
    );
    expect(container.querySelector('.agent-avatar--character')).toBeNull();
    expect(container.querySelector('svg.agent-avatar')).toHaveAttribute('data-kind', 'companion');
  });

  it('applies compact optical framing attributes only for compact avatar-variant characters (size <= 38)', () => {
    const characterChoice: AvatarChoice = {
      form: 'squircle',
      swatch: 0,
      eyes: 'oval',
      kind: 'character',
      character: { packId: 'pack', archetype: 'alpha' },
    };

    const { container, rerender } = render(
      <AgentAvatar id="agent-compact" choice={characterChoice} size={34} variant="avatar" />
    );
    const compactEl = container.querySelector('.agent-avatar--character');
    expect(compactEl).toBeInTheDocument();
    expect(compactEl).toHaveClass('agent-avatar--character-compact');
    expect(compactEl).toHaveAttribute('data-compact-frame', 'true');

    // Hero variant must not receive compact framing even at small sizes
    rerender(
      <AgentAvatar id="agent-compact" choice={characterChoice} size={34} variant="hero" />
    );
    const heroEl = container.querySelector('.agent-avatar--character');
    expect(heroEl).toBeInTheDocument();
    expect(heroEl).not.toHaveClass('agent-avatar--character-compact');
    expect(heroEl).not.toHaveAttribute('data-compact-frame');

    // Larger avatar-variant sizes (> 38) must not receive compact framing
    rerender(
      <AgentAvatar id="agent-compact" choice={characterChoice} size={48} variant="avatar" />
    );
    const largeEl = container.querySelector('.agent-avatar--character');
    expect(largeEl).toBeInTheDocument();
    expect(largeEl).not.toHaveClass('agent-avatar--character-compact');
    expect(largeEl).not.toHaveAttribute('data-compact-frame');
  });
});
