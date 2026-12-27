import * as THREE from 'three';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  buildPedestalSnapshotCacheKey,
  buildStudio3DPedestalRig,
  createPedestalCamera,
  createSuperellipseShape,
  PEDESTAL_ACCENT_HEX,
  resolvePedestalHeightForWidth,
  resolvePedestalWidthBucket,
  STUDIO3D_PEDESTAL_ASPECT,
} from './studio3dPedestalBuilder';
import {
  clearStudio3DSnapshotCacheForTests,
  getCachedStudio3DPedestalSnapshot,
  requestStudio3DPedestalSnapshot,
  setStudio3DSnapshotEntryForTests,
} from './studio3dSnapshotPool';

describe('studio3dPedestalBuilder', () => {
  beforeEach(() => {
    clearStudio3DSnapshotCacheForTests();
  });

  it('produces deterministic cache keys, monotonic buckets, and consistent 3/4 aspect dimensions', () => {
    const b1 = resolvePedestalWidthBucket(96);
    const b2 = resolvePedestalWidthBucket(148);
    const b3 = resolvePedestalWidthBucket(210);
    expect(b1).toBeLessThan(b2);
    expect(b2).toBeLessThan(b3);

    expect(resolvePedestalHeightForWidth(162)).toBe(Math.round(162 / STUDIO3D_PEDESTAL_ASPECT));

    const kAlphaActive = buildPedestalSnapshotCacheKey({ kind: 'alpha', accent: 'mint', active: true }, 288);
    const kAlphaIdle = buildPedestalSnapshotCacheKey({ kind: 'alpha', accent: 'mint', active: false }, 288);
    const kPrimary = buildPedestalSnapshotCacheKey({ kind: 'primary', accent: 'mint', active: true }, 224);
    expect(kAlphaActive).not.toBe(kAlphaIdle);
    expect(kAlphaActive).not.toBe(kPrimary);
    expect(PEDESTAL_ACCENT_HEX.mint).toMatch(/^#[0-9a-f]{6}$/i);
  });

  it('builds smooth superellipse shape and sculpted multi-mesh 3D rigs for Alpha, primary, and secondary pedestals with clean disposal', () => {
    const shape = createSuperellipseShape(THREE, 1.38, 1.23, 3.15, 64);
    expect(shape.getPoints(16).length).toBeGreaterThanOrEqual(16);

    const cam = createPedestalCamera(THREE);
    expect(cam.position.y).toBeGreaterThan(2.5);
    expect(cam.position.z).toBeGreaterThan(4.0);

    for (const kind of ['alpha', 'primary', 'secondary'] as const) {
      const rig = buildStudio3DPedestalRig(THREE, null, {
        kind,
        accent: kind === 'secondary' ? 'slate' : 'mint',
        active: kind !== 'secondary',
      });

      const meshes: THREE.Mesh[] = [];
      rig.root.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          meshes.push(obj as THREE.Mesh);
        }
      });

      // Alpha dais has 6 sculpted meshes (shadow + plinth + seam + deck + bezel + pad + inner halo = 7)
      // Subagent coasters have 5 sculpted meshes (shadow + skirt + torus + dish + collar)
      expect(meshes.length).toBeGreaterThanOrEqual(kind === 'alpha' ? 6 : 4);
      for (const mesh of meshes) {
        const pos = mesh.geometry.getAttribute('position');
        expect(pos.count).toBeGreaterThan(0);
      }

      expect(() => rig.dispose()).not.toThrow();
    }
  });

  it('reads cached pedestal snapshots synchronously and exits cleanly on abort or headless JSDOM', async () => {
    const spec = { kind: 'alpha' as const, accent: 'cobalt' as const, active: true };
    const bucket = resolvePedestalWidthBucket(196);
    const key = buildPedestalSnapshotCacheKey(spec, bucket);

    expect(getCachedStudio3DPedestalSnapshot(spec, 196)).toBeNull();

    const aborted = new AbortController();
    aborted.abort();
    expect(await requestStudio3DPedestalSnapshot(spec, 196, { signal: aborted.signal })).toBeNull();

    // JSDOM has no WebGL -> returns null gracefully without throwing
    expect(await requestStudio3DPedestalSnapshot(spec, 196)).toBeNull();

    // Warmed cache hit returns synchronously and resolves without WebGL
    setStudio3DSnapshotEntryForTests(key, 'data:image/webp;base64,FAKE');
    expect(getCachedStudio3DPedestalSnapshot(spec, 196)).toBe('data:image/webp;base64,FAKE');
    expect(await requestStudio3DPedestalSnapshot(spec, 196)).toBe('data:image/webp;base64,FAKE');
  });
});
