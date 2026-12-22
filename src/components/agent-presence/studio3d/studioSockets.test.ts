import { describe, expect, it } from 'vitest';
import {
  CLOVER_POD_PARAMS,
  evaluateCloverXYRadius,
  evaluatePodFrontZ,
  evaluatePodHeightAtX,
  evaluatePodSurface,
  evaluatePodWidthAtY,
  sculptKitePodPoint,
} from './kitePodGeometry';
import { computeCloverPodSockets, getMaterialSurfaceClearance } from './studioSockets';
import {
  STUDIO3D_AUDIO,
  STUDIO3D_GLASSES,
  STUDIO3D_HATS,
  STUDIO3D_MATERIALS,
  STUDIO3D_OUTFITS,
  createDefaultStudioBot3DConfig,
} from './types';

describe('CLOVER-POD 4-lobe geometry and parametric zero-clipping socket solver', () => {
  it('sculpts a symmetric 4-lobe architectural cushion with pinched cardinal waists and plush corner swells', () => {
    const waistX = evaluatePodWidthAtY(0);
    const upperCheekX = evaluatePodWidthAtY(0.54);
    const lowerCheekX = evaluatePodWidthAtY(-0.54);

    const crownDipY = evaluatePodHeightAtX(0);
    const rightLobePeakY = evaluatePodHeightAtX(0.54);
    const leftLobePeakY = evaluatePodHeightAtX(-0.54);

    // 4-fold symmetry
    expect(waistX).toBeCloseTo(crownDipY, 4);
    expect(upperCheekX).toBeCloseTo(lowerCheekX, 4);
    expect(rightLobePeakY).toBeCloseTo(leftLobePeakY, 4);
    expect(upperCheekX).toBeCloseTo(rightLobePeakY, 4);

    // Distinct plump rounded clover waist pinch (~6-14% inward from plush rounded corner swells)
    const pinchRatio = 1 - waistX / upperCheekX;
    expect(pinchRatio).toBeGreaterThan(0.06);
    expect(pinchRatio).toBeLessThan(0.15);

    // Diagonal equatorial radius is strictly larger than cardinal radius
    expect(evaluateCloverXYRadius(1, 1)).toBeGreaterThan(evaluateCloverXYRadius(1, 0) * 1.2);

    // Front face center matches CLOVER_POD_PARAMS.rz with purely +Z normal and monotonic pillow falloff
    const center = evaluatePodSurface(0, 0);
    expect(center.position[2]).toBeCloseTo(CLOVER_POD_PARAMS.rz, 4);
    expect(center.normal[0]).toBeCloseTo(0, 2);
    expect(center.normal[1]).toBeCloseTo(0, 2);
    expect(center.normal[2]).toBeGreaterThan(0.99);

    const eyeZ = evaluatePodFrontZ(0.305, 0.025);
    const rimZ = evaluatePodFrontZ(0.7, 0.025);
    expect(center.position[2]).toBeGreaterThan(eyeZ);
    expect(eyeZ).toBeGreaterThan(rimZ);
    expect(rimZ).toBeGreaterThan(0.1);

    // Meridian sculpting preserves exact Z center & equator
    const [fx, fy, fz] = sculptKitePodPoint(0, 0, 1, 'none', false);
    expect(fx).toBeCloseTo(0, 5);
    expect(fy).toBeCloseTo(0, 5);
    expect(fz).toBeCloseTo(CLOVER_POD_PARAMS.rz, 5);
  });

  it('defaults to pure CLOVER-POD silhouette (no forced appendages, velvety silicone, periwinkle, glossy oval eyes)', () => {
    const def = createDefaultStudioBot3DConfig();
    expect(def.appendage).toBe('none');
    expect(def.material).toBe('flat');
    expect(def.eyes.shape).toBe('oval');
    expect(def.color).toBe('#5f6caf');
  });

  it('guarantees positive surface clearance and cross-accessory collision separation across all combinations', () => {
    const base = createDefaultStudioBot3DConfig();
    const waistX = evaluatePodWidthAtY(0);
    const lobePeakY = Math.max(
      evaluatePodHeightAtX(0.46),
      evaluatePodHeightAtX(0.54),
      evaluatePodHeightAtX(0.62)
    );

    // Verify plush and pixel provide extra pile/voxel clearance over standard finishes
    expect(getMaterialSurfaceClearance('plush')).toBeGreaterThan(
      getMaterialSurfaceClearance('flat')
    );
    expect(getMaterialSurfaceClearance('pixel')).toBeGreaterThan(
      getMaterialSurfaceClearance('flat')
    );

    for (const material of STUDIO3D_MATERIALS) {
      for (const hat of STUDIO3D_HATS) {
        for (const audio of STUDIO3D_AUDIO) {
          for (const glasses of STUDIO3D_GLASSES) {
            for (const outfit of STUDIO3D_OUTFITS) {
              const cfg = {
                ...base,
                material,
                accessories: { hat, glasses, audio, outfit },
              };
              const s = computeCloverPodSockets(cfg);

              // Glasses front plane always sits strictly in front of the front face + material pile
              expect(s.glassesZ).toBeGreaterThan(s.frontFaceZ + s.materialOffset + 0.05);

              // Glasses temples always route strictly outside the pinched side waist + material pile
              expect(s.glassesTempleX).toBeGreaterThan(waistX + s.materialOffset + 0.03);

              // When audio is active, glasses temples terminate cleanly ahead of the earcup centerline
              if (audio !== 'none') {
                expect(s.glassesTempleEndZ).toBeGreaterThan(-0.1);
                // Audio pads & earcups stay snugly seated against the side waist (never floating far out)
                expect(s.audioPadX).toBeGreaterThan(waistX + s.materialOffset + 0.03);
                expect(s.audioEarcupX).toBeGreaterThan(s.audioPadX + 0.04);
                expect(s.audioEarcupX).toBeLessThan(waistX + s.materialOffset + 0.16);
                // Audio headband arch clears BOTH upper cushion lobes AND any simultaneously equipped hat
                expect(s.audioArchTopY).toBeGreaterThan(lobePeakY + s.materialOffset + 0.15);
                if (hat !== 'none') {
                  expect(s.audioArchTopY).toBeGreaterThan(s.hatTopY + 0.05);
                }
                // Headband shoulder clears fedora brim horizontally (zero brim piercing)
                if (hat === 'fedora') {
                  expect(s.audioShoulderX).toBeGreaterThan(s.hatWidthRadius + 0.08);
                }
              }

              // Crown clears the rising shoulder slopes of both upper cushion lobes
              if (hat === 'crown') {
                expect(s.hatBaseY).toBeGreaterThan(evaluatePodHeightAtX(0.36) + s.materialOffset);
              }

              // Fedora brim always rests cleanly above BOTH upper cushion lobe peaks
              if (hat === 'fedora') {
                expect(s.hatBaseY).toBeGreaterThan(lobePeakY + s.materialOffset);
              }

              // Dynamic viewport framing keeps even tallest/widest stacks strictly inside safe camera bounds
              expect(s.rootScale).toBeGreaterThanOrEqual(0.8);
              expect(s.rootScale).toBeLessThanOrEqual(1.0);
              const topFramed = (audio !== 'none' ? Math.max(s.hatTopY, s.audioArchTopY + 0.06) : s.hatTopY) * s.rootScale + s.rootOffsetY;
              const bottomFramed = -1.06 * s.rootScale + s.rootOffsetY;
              expect(topFramed).toBeLessThanOrEqual(1.26);
              expect(bottomFramed).toBeGreaterThanOrEqual(-1.26);

              // Lower waist scarf/hoodie always clears the lower cushion contour + material pile
              const lowerW = evaluatePodWidthAtY(s.lowerWaistY);
              const lowerFrontZ = evaluatePodFrontZ(0, s.lowerWaistY);
              expect(s.lowerWaistRx).toBeGreaterThan(lowerW + s.materialOffset + 0.01);
              expect(s.lowerWaistRz).toBeGreaterThan(lowerFrontZ + s.materialOffset + 0.01);
            }
          }
        }
      }
    }
  });
});
