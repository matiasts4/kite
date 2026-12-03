import { describe, it, expect } from 'vitest';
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
});

describe('AgentAvatar (Reactive Living Companion)', () => {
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
      <AgentAvatar id="small-test" size={24} state="running" />
    );
    const directSvg = smallContainer.firstElementChild;
    expect(directSvg?.tagName.toLowerCase()).toBe('svg');
    expect(directSvg).toHaveClass('agent-avatar', 'agent-avatar--running');
    expect(directSvg?.querySelector('circle[data-avatar-badge="true"]')).toBeInTheDocument();
  });

  it('tracks viewport-wide pointer gaze CSS vars, tilt, and poke reactions when interactive', () => {
    const { container } = render(
      <AgentAvatar
        id="hero-agent"
        name="Orion"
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
});
