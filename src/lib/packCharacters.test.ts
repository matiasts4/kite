import { describe, expect, it } from 'vitest';
import {
  PACK_CHARACTERS,
  PACK_POSES,
  resolvePackArchetype,
  resolvePackCharacter,
  resolvePackPixelState,
  resolvePackPose,
  resolvePackRigGait,
} from './packCharacters';

describe('packCharacters', () => {
  it('maps every archetype to canonical RGBA busts and 60 FPS rig breeds', () => {
    expect(PACK_CHARACTERS.alpha.bustSrc).toBe('/assets/pack/busts/a1-alpha-coordinator.png');
    expect(PACK_CHARACTERS.alpha.rigBreed).toBe('b2-alpha');
    expect(PACK_CHARACTERS.tracker.rigBreed).toBe('b3-tracker');
    expect(PACK_CHARACTERS.hunter.rigBreed).toBe('b5-hunter');
    expect(PACK_CHARACTERS.sentinel.rigBreed).toBe('b6-sentinel');
    expect(PACK_CHARACTERS.scout.rigBreed).toBe('b4-arctic');
    expect(PACK_CHARACTERS.watcher.rigBreed).toBe('b1-prowl');
    expect(Object.keys(PACK_POSES)).toHaveLength(6);
  });

  it('resolves archetypes deterministically by role, systemRole, name, and fallback hash', () => {
    expect(resolvePackArchetype({ isCoordinator: true, name: 'anything' })).toBe('alpha');
    expect(resolvePackArchetype({ name: 'coordinator' })).toBe('alpha');
    expect(resolvePackArchetype({ name: 'narrator-1', systemRole: 'narrator' })).toBe('watcher');
    expect(resolvePackArchetype({ name: 'monitor', systemRole: 'monitor' })).toBe('watcher');
    expect(resolvePackArchetype({ name: 'qa-ui', role: 'Browser E2E' })).toBe('scout');
    expect(resolvePackArchetype({ name: 'judge', role: 'Security Reviewer' })).toBe('sentinel');
    expect(resolvePackArchetype({ name: 'mapper', role: 'Codebase Explorer' })).toBe('tracker');
    expect(resolvePackArchetype({ name: 'parser', role: 'API Builder' })).toBe('hunter');

    const a = resolvePackArchetype({ name: 'zebra-7' });
    const b = resolvePackArchetype({ name: 'zebra-7' });
    expect(a).toBe(b);
    expect(['hunter', 'tracker', 'sentinel', 'scout']).toContain(a);
  });

  it('resolves state poses and live rig gaits accurately across working, resting, alert, and killed', () => {
    expect(resolvePackPose({ name: 'parser', state: 'working', failureKind: 'quota' }).id).toBe(
      'howling-alert',
    );
    expect(resolvePackPose({ name: 'parser', state: 'working', isStalled: true }).id).toBe(
      'howling-alert',
    );
    expect(resolvePackPose({ name: 'parser', state: 'waiting' }).id).toBe('resting-sleeping');
    expect(resolvePackPose({ isCoordinator: true, state: 'waiting' }).id).toBe('alpha-guard');
    expect(resolvePackPose({ name: 'tracker', state: 'working' }).id).toBe('tracker-stride');
    expect(resolvePackPose({ name: 'scout', state: 'working' }).id).toBe('arctic-stride');
    expect(resolvePackPose({ name: 'parser', role: 'Code', state: 'working' }).id).toBe(
      'prowl-working',
    );

    expect(resolvePackRigGait({ name: 'tracker', state: 'working' })).toBe('run');
    expect(resolvePackRigGait({ name: 'hunter', state: 'working' })).toBe('run');
    expect(resolvePackRigGait({ name: 'sentinel', state: 'working' })).toBe('walk');
    expect(resolvePackRigGait({ isCoordinator: true, state: 'waiting' })).toBe('idle');
    expect(resolvePackRigGait({ name: 'hunter', state: 'waiting' })).toBeNull();
    expect(resolvePackRigGait({ name: 'hunter', state: 'working', failureKind: 'error' })).toBeNull();
    expect(resolvePackCharacter({ name: 'sentinel' }).spanishName).toBe('Pastor Centinela');
  });

  it('resolves all 6 pixel states with clear precedence', () => {
    expect(resolvePackPixelState('working')).toBe('working');
    expect(resolvePackPixelState('running')).toBe('working');
    expect(resolvePackPixelState('waiting_on')).toBe('waiting');
    expect(resolvePackPixelState('parked')).toBe('waiting');
    expect(resolvePackPixelState('needs_you')).toBe('needs_you');
    expect(resolvePackPixelState('done')).toBe('done');
    expect(resolvePackPixelState('completed')).toBe('done');
    expect(resolvePackPixelState('error')).toBe('issue');
    expect(resolvePackPixelState('working', 'quota')).toBe('issue');
    expect(resolvePackPixelState('waiting', null, true)).toBe('issue');
    expect(resolvePackPixelState('killed')).toBe('retired');
    expect(resolvePackPixelState('retired', 'error', true)).toBe('retired');
  });
});
