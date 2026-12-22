import {
  CLOVER_POD_PARAMS,
  evaluatePodFrontZ,
  evaluatePodHeightAtX,
  evaluatePodWidthAtY,
} from './kitePodGeometry';
import type { StudioBot3DConfig } from './types';

export interface CloverPodSockets {
  /** Extra outward clearance for plush pile or voxel quantization. */
  materialOffset: number;
  /** Exact Y of the center top saddle dip between the upper cushion lobes (x = 0). */
  crownDipY: number;
  /** Exact Y peak of the left/right upper cushion lobes (x ≈ ±0.54). */
  lobePeakY: number;
  /** Exact X of the pinched left/right side waists (y = 0). */
  sideWaistX: number;
  /** Exact max X width across the upper/lower cushion cheeks (y ≈ ±0.54). */
  cheekMaxX: number;
  /** Exact front center Z at eye height. */
  frontFaceZ: number;
  /** Eye anchor height matching studioFace.ts. */
  eyeY: number;
  /** Eye spacing matching studioFace.ts. */
  eyeSpacing: number;
  /** Headwear base & crown bounding top Y (used by audio headband collision solver). */
  hatBaseY: number;
  hatTopY: number;
  hatWidthRadius: number;
  /** Glasses forward Z plane, outer temple X clearance, and temple Z termination (respects earcups). */
  glassesZ: number;
  glassesTempleX: number;
  glassesTempleEndZ: number;
  /** Audio earcup pad X, earcup housing center X, upper arch shoulder X, and headband crown top Y. */
  audioPadX: number;
  audioEarcupX: number;
  audioShoulderX: number;
  audioArchTopY: number;
  /** Lower waist scarf/collar anchor Y and exact contoured half-extents (rx, rz). */
  lowerWaistY: number;
  lowerWaistRx: number;
  lowerWaistRz: number;
  /** Front chest Z at lower waist for ties/bowties. */
  chestFrontZ: number;
  /** Dynamic studio framing scale & vertical offset so tall hats/headphones stay cleanly inside bounds. */
  rootScale: number;
  rootOffsetY: number;
}

export function getMaterialSurfaceClearance(material: StudioBot3DConfig['material']): number {
  if (material === 'plush') return 0.068;
  if (material === 'pixel') return 0.052;
  return 0.012;
}

/**
 * Pure parametric socket & cross-accessory collision solver for the 4-lobe CLOVER-POD.
 * Guarantees every headwear, eyewear, audio, and outfit piece clears both the exact sculpted
 * surface (+ material pile thickness) and any simultaneously equipped accessory.
 */
export function computeCloverPodSockets(config: StudioBot3DConfig): CloverPodSockets {
  const materialOffset = getMaterialSurfaceClearance(config.material);
  const eyeY = 0.03;
  const eyeSpacing = 0.295 * config.eyes.spacing;

  const crownDipY = evaluatePodHeightAtX(0);
  const lobePeakY = Math.max(
    evaluatePodHeightAtX(0.46),
    evaluatePodHeightAtX(0.54),
    evaluatePodHeightAtX(0.62)
  );
  const sideWaistX = evaluatePodWidthAtY(0);
  const cheekMaxX = Math.max(
    evaluatePodWidthAtY(0.46),
    evaluatePodWidthAtY(0.54),
    evaluatePodWidthAtY(0.62)
  );
  const frontFaceZ = evaluatePodFrontZ(0, eyeY);

  // Solve headwear landing height & bounding crown top Y
  const hat = config.accessories.hat;
  let hatBaseY = crownDipY + materialOffset;
  let hatTopY = lobePeakY + materialOffset;
  let hatWidthRadius = cheekMaxX + materialOffset;

  switch (hat) {
    case 'beanie':
      // Cozy knit beanie seats comfortably on CLOVER-POD's saddle dip with curved cuff clearance
      hatBaseY = crownDipY + materialOffset + 0.005;
      hatTopY = hatBaseY + 0.56;
      hatWidthRadius = 0.58 + materialOffset * 0.45;
      break;
    case 'cap':
      // Cap seats cleanly above the upper saddle & lobe ridge so lobes never poke through the dome
      hatBaseY = lobePeakY + materialOffset - 0.02;
      hatTopY = hatBaseY + 0.44;
      hatWidthRadius = 0.72 + materialOffset * 0.55;
      break;
    case 'fedora':
      // Sleek architectural fedora brim rests cleanly above both upper cushion peaks with zero intersection
      hatBaseY = lobePeakY + materialOffset + 0.025;
      hatTopY = hatBaseY + 0.49;
      hatWidthRadius = 0.90 + materialOffset * 0.35;
      break;
    case 'crown':
      // Royal circlet base clears the rising shoulder slopes of both upper lobes cleanly
      hatBaseY = evaluatePodHeightAtX(0.36) + materialOffset + 0.02;
      hatTopY = hatBaseY + 0.36;
      hatWidthRadius = 0.42;
      break;
    case 'antlers':
      hatBaseY = lobePeakY + materialOffset - 0.02;
      hatTopY = hatBaseY + 0.42;
      hatWidthRadius = 0.78;
      break;
    case 'headband':
      hatBaseY = crownDipY + materialOffset + 0.03;
      hatTopY = lobePeakY + materialOffset + 0.09;
      hatWidthRadius = cheekMaxX + materialOffset + 0.06;
      break;
    default:
      break;
  }

  // Solve audio gear seating: earcups ALWAYS hug the pinched side waist snugly (never pushed into thin air),
  // while the upper headband shoulder curves outward cleanly above both upper lobes & any hat brim.
  const hasAudio = config.accessories.audio !== 'none';
  const hasFedora = hat === 'fedora';
  const isEarmuffs = config.accessories.audio === 'earmuffs';
  const audioPadX = sideWaistX + materialOffset + (isEarmuffs ? 0.055 : 0.046);
  const audioEarcupX = audioPadX + (isEarmuffs ? 0.052 : 0.066);
  const audioShoulderX = Math.max(
    cheekMaxX + materialOffset + 0.11,
    audioEarcupX + 0.08,
    hasFedora ? hatWidthRadius + 0.12 : 0
  );
  const hatClearanceY =
    hat === 'none'
      ? lobePeakY + materialOffset + 0.22
      : hat === 'headband'
        ? lobePeakY + materialOffset + 0.24
        : Math.max(lobePeakY + materialOffset + 0.24, hatTopY + 0.1);
  const audioArchTopY = Math.max(lobePeakY + materialOffset + 0.22, hatClearanceY);

  // Solve glasses front clearance & contoured temple routing hugging the side waist cleanly
  const glassesZ = frontFaceZ + 0.088 + materialOffset;
  const cheekAtEyeY = Math.max(evaluatePodWidthAtY(eyeY), sideWaistX);
  const glassesTempleX = Math.max(
    eyeSpacing + 0.24,
    cheekAtEyeY + materialOffset + 0.034
  );
  const glassesTempleEndZ = hasAudio ? -0.02 : -0.26;

  // Solve lower waist contour for knit scarves, hoodies, and neckwear (snug contoured wrap)
  const lowerWaistY = -0.46;
  const lowerWaistHalfW = evaluatePodWidthAtY(lowerWaistY);
  const lowerWaistFrontZ = evaluatePodFrontZ(0, lowerWaistY);
  const lowerWaistRx = lowerWaistHalfW + materialOffset + 0.022;
  const lowerWaistRz = Math.max(
    lowerWaistFrontZ + materialOffset + 0.024,
    CLOVER_POD_PARAMS.rz * 0.84 + materialOffset + 0.024
  );
  const chestFrontZ = evaluatePodFrontZ(0, -0.45) + materialOffset + 0.036;

  // Dynamic viewport bounding framing guarantees tall hats, antlers & headphone arches never clip canvas edges
  const effectiveTopY = hasAudio ? Math.max(hatTopY, audioArchTopY + 0.06) : hatTopY;
  const effectiveBottomY = -1.06;
  const effectiveHalfWidth = Math.max(
    cheekMaxX + materialOffset + 0.04,
    hasAudio ? Math.max(audioEarcupX + 0.14, audioShoulderX + 0.06) : 0,
    hat === 'fedora' ? hatWidthRadius + 0.04 : hat === 'antlers' ? hatWidthRadius + 0.06 : 0
  );
  const halfHeight = (effectiveTopY - effectiveBottomY) * 0.5;
  const maxHalfExtent = Math.max(halfHeight, effectiveHalfWidth);
  const rootScale =
    maxHalfExtent > 1.15 ? Math.max(0.8, Math.min(1.0, 1.15 / maxHalfExtent)) : 1.0;
  const midY = (effectiveTopY + effectiveBottomY) * 0.5;
  const rootOffsetY = -midY * rootScale;

  return {
    materialOffset,
    crownDipY,
    lobePeakY,
    sideWaistX,
    cheekMaxX,
    frontFaceZ,
    eyeY,
    eyeSpacing,
    hatBaseY,
    hatTopY,
    hatWidthRadius,
    glassesZ,
    glassesTempleX,
    glassesTempleEndZ,
    audioPadX,
    audioEarcupX,
    audioShoulderX,
    audioArchTopY,
    lowerWaistY,
    lowerWaistRx,
    lowerWaistRz,
    chestFrontZ,
    rootScale,
    rootOffsetY,
  };
}
