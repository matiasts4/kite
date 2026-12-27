import { describe, expect, it } from 'vitest';
import type { SwarmState } from '../../../types';
import { buildSwarmLivingModel } from './swarmPackModel';
import {
  buildCenterlinePath,
  buildSwarmSpatialLayout,
  buildTaperedFilamentPath,
  rectsOverlap,
  type SpatialOrientation,
  type SpatialRect,
} from './swarmSpatialLayout';

function makeSwarm(count: number, activeCount = 0): SwarmState {
  const members = Array.from({ length: count }, (_, idx) => ({
    name: `worker-${idx + 1}`,
    role: `Slice ${idx + 1}`,
    provider: idx % 2 === 0 ? 'claude' : 'gemini',
    model: 'test-model',
    state: idx < activeCount ? 'working' : 'waiting',
    channels: ['main'],
  }));

  const posts = members.map((m, idx) => ({
    seq: idx + 1,
    author: m.name,
    channel: 'main',
    text: idx < activeCount ? `Working on ${m.name}` : `[done] Finished ${m.name}`,
    mentions: [],
    createdAtUnixMs: 1_700_000_000_000 + idx * 1000,
  }));

  return {
    swarmId: `swarm-${count}`,
    title: `Swarm ${count}`,
    channels: [{ name: 'main' }],
    members,
    posts,
  };
}

function assertZeroCollisions(rects: Array<{ label: string; bounds: SpatialRect }>): void {
  for (let i = 0; i < rects.length; i += 1) {
    for (let j = i + 1; j < rects.length; j += 1) {
      expect(
        rectsOverlap(rects[i].bounds, rects[j].bounds),
        `Collision detected between ${rects[i].label} (${JSON.stringify(rects[i].bounds)}) and ${rects[j].label} (${JSON.stringify(rects[j].bounds)})`,
      ).toBe(false);
    }
  }
}

describe('swarmSpatialLayout', () => {
  const orientations: SpatialOrientation[] = ['vertical', 'horizontal'];

  for (const orientation of orientations) {
    it.each([0, 1, 2, 3, 4, 5, 8, 21, 30])(
      `produces zero bounding-box collisions and generous spacing in ${orientation} mode for N=%i workers`,
      (count) => {
        const active = Math.min(2, count);
        const model = buildSwarmLivingModel(makeSwarm(count, active));
        const layout = buildSwarmSpatialLayout(model, false, orientation);

        expect(layout.orientation).toBe(orientation);

        const boxes: Array<{ label: string; bounds: SpatialRect }> = [
          { label: 'alpha', bounds: layout.alpha.bounds },
          ...layout.allNodes.map((n) => ({ label: n.living.key, bounds: n.bounds })),
          ...(layout.archive ? [{ label: 'archive', bounds: layout.archive.bounds }] : []),
        ];

        assertZeroCollisions(boxes);

        if (count > 0) {
          expect(layout.minCenterDist).toBeGreaterThanOrEqual(orientation === 'vertical' ? 118 : 132);
        }

        // Portrait sidebar layout stays compact enough to render near 1:1 inside a 420px RightDock
        if (orientation === 'vertical') {
          expect(layout.worldW).toBeLessThanOrEqual(460);
        }

        // All bounds must stay strictly inside [0..worldW, 0..worldH]
        for (const box of boxes) {
          expect(box.bounds.x).toBeGreaterThanOrEqual(0);
          expect(box.bounds.y).toBeGreaterThanOrEqual(0);
          expect(box.bounds.x + box.bounds.width).toBeLessThanOrEqual(layout.worldW);
          expect(box.bounds.y + box.bounds.height).toBeLessThanOrEqual(layout.worldH);
        }
      },
    );
  }

  it('tiers a 21-agent swarm cleanly in portrait sidebar mode (4 primary + 3 secondary + 14 archived)', () => {
    const model = buildSwarmLivingModel(makeSwarm(21, 2));
    const layout = buildSwarmSpatialLayout(model, false, 'vertical');

    expect(layout.primaryNodes).toHaveLength(4);
    expect(layout.secondaryNodes).toHaveLength(3);
    expect(layout.archivedMembers).toHaveLength(14);
    expect(layout.archive).not.toBeNull();
    expect(layout.archive?.members).toHaveLength(14);

    // Alpha stands above primary arc, which stands above secondary arc, which stands above archive capsule
    expect(layout.alpha.y).toBeLessThan(layout.primaryNodes[0].y);
    expect(layout.primaryNodes[3].y).toBeLessThan(layout.secondaryNodes[0].y);
    expect(layout.secondaryNodes[0].y).toBeLessThan(layout.archive!.y);

    // Active working agents must appear in the primary arc
    const primaryKeys = layout.primaryNodes.map((n) => n.living.key);
    expect(primaryKeys).toContain('worker-1');
    expect(primaryKeys).toContain('worker-2');

    // Filaments connect Alpha to every primary, every secondary, and the archive capsule
    expect(layout.filaments).toHaveLength(4 + 3 + 1);
  });

  it('tiers a 21-agent swarm cleanly in wide horizontal mode (4 primary + 4 secondary + 13 archived)', () => {
    const model = buildSwarmLivingModel(makeSwarm(21, 2));
    const layout = buildSwarmSpatialLayout(model, false, 'horizontal');

    expect(layout.primaryNodes).toHaveLength(4);
    expect(layout.secondaryNodes).toHaveLength(4);
    expect(layout.archivedMembers).toHaveLength(13);
    expect(layout.archive?.members).toHaveLength(13);
    expect(layout.filaments).toHaveLength(4 + 4 + 1);
  });

  it('promotes up to 5 primary agents when 5+ workers are simultaneously active in both orientations', () => {
    const model = buildSwarmLivingModel(makeSwarm(12, 6));
    for (const orientation of orientations) {
      const layout = buildSwarmSpatialLayout(model, false, orientation);
      expect(layout.primaryNodes).toHaveLength(5);

      const boxes: Array<{ label: string; bounds: SpatialRect }> = [
        { label: 'alpha', bounds: layout.alpha.bounds },
        ...layout.allNodes.map((n) => ({ label: n.living.key, bounds: n.bounds })),
        ...(layout.archive ? [{ label: 'archive', bounds: layout.archive.bounds }] : []),
      ];
      assertZeroCollisions(boxes);
    }
  });

  it('builds valid closed tapered SVG filament ribbons and open centerline curves', () => {
    const ribbon = buildTaperedFilamentPath(100, 200, 420, 80, 5.8, 1.3, -0.14);
    expect(ribbon.startsWith('M ')).toBe(true);
    expect(ribbon.endsWith(' Z')).toBe(true);
    expect(ribbon).not.toContain('NaN');

    const center = buildCenterlinePath(100, 200, 420, 80, -0.14);
    expect(center.startsWith('M 100.0 200.0 Q ')).toBe(true);
    expect(center).toContain('420.0 80.0');
    expect(center).not.toContain('NaN');
  });

  it('filters retired workers when hideInactive is true', () => {
    const swarm = makeSwarm(6, 1);
    swarm.members[5] = { ...swarm.members[5], state: 'killed' };
    const model = buildSwarmLivingModel(swarm);

    const shown = buildSwarmSpatialLayout(model, false, 'vertical');
    const hidden = buildSwarmSpatialLayout(model, true, 'vertical');
    expect(shown.allNodes.length + shown.archivedMembers.length).toBe(6);
    expect(hidden.allNodes.length + hidden.archivedMembers.length).toBe(5);
  });
});
