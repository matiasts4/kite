import type * as THREE_NS from 'three';
import type { BodyMaterialBundle, ThreeModule } from './studioMaterials';
import { createPlushFurShells, type PlushFurRig } from './studioFur';
import { createJellyRig, type JellyRig } from './studioJelly';
import { buildVoxelPodMesh } from './studioVoxel';
import type { StudioBot3DConfig } from './types';

/**
 * Architectural 4-lobe CLOVER-POD cushion-squircle parameters.
 * Produces a balanced ~1:1 front silhouette with four lush rounded corner lobes,
 * smooth ~14.4% cardinal waist indents (ideal sockets for beanies, headphones,
 * and scarves), and a sleek pillow-bevelled Z depth (~0.56 width ratio).
 */
export const CLOVER_POD_PARAMS = {
  baseRadius: 0.94,
  superellipseN: 2.65,
  lobePinch: 0.105,
  rz: 0.56,
  meridianP: 2.35,
} as const;

export const KITE_POD_RADII = {
  rx: 0.915,
  ry: 0.915,
  rz: CLOVER_POD_PARAMS.rz,
} as const;

export function hasFullCoverageHat(hat: StudioBot3DConfig['accessories']['hat']): boolean {
  return hat === 'beanie' || hat === 'cap' || hat === 'fedora';
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Evaluates the exact 2D CLOVER-POD equatorial radius in the XY plane for any direction (dx, dy).
 * Cardinal axes (0, 90, 180, 270 deg) gently pinch inward (~0.797); diagonal lobes swell cleanly (~0.931 extent).
 */
export function evaluateCloverXYRadius(dx: number, dy: number): number {
  const rho = Math.hypot(dx, dy);
  const { baseRadius, superellipseN, lobePinch } = CLOVER_POD_PARAMS;
  if (rho < 1e-6) {
    return baseRadius * (1 - lobePinch);
  }
  const cx = dx / rho;
  const cy = dy / rho;
  const rSq = Math.pow(
    Math.pow(Math.abs(cx), superellipseN) + Math.pow(Math.abs(cy), superellipseN),
    -1 / superellipseN
  );
  // cos(4*theta) = cx^4 - 6*cx^2*cy^2 + cy^4 (+1 at cardinals -> pinch, -1 at diagonals -> swell)
  const cx2 = cx * cx;
  const cy2 = cy * cy;
  const cos4 = cx2 * cx2 - 6 * cx2 * cy2 + cy2 * cy2;
  return baseRadius * rSq * (1 - lobePinch * cos4);
}

/**
 * Evaluates the exact sculpted 3D CLOVER-POD surface point for any unit direction (ux, uy, uz).
 * Optional appendages (`soft`, `pointed`, `kite_wings`) blend seamlessly out of the upper corner lobes
 * and retract cleanly beneath full-coverage hats.
 */
export function sculptKitePodPoint(
  ux: number,
  uy: number,
  uz: number,
  appendage: StudioBot3DConfig['appendage'] = 'none',
  hatCovered = false
): [number, number, number] {
  const { rz, meridianP } = CLOVER_POD_PARAMS;
  const rho = Math.hypot(ux, uy);
  const rXY = evaluateCloverXYRadius(ux, uy);

  // Pole-free meridian superellipse: (rho_scaled / rXY)^p + (|z| / rz)^p = 1
  const m = Math.pow(
    Math.pow(rho, meridianP) + Math.pow(Math.abs(uz), meridianP),
    -1 / meridianP
  );

  let x = ux * m * rXY;
  let y = uy * m * rXY;
  let z = uz * m * rz;

  if (appendage === 'none' || appendage === 'antennae') {
    return [x, y, z];
  }

  const absX = Math.abs(ux);
  const signX = ux >= 0 ? 1 : -1;
  const hatScale = hatCovered ? 0.16 : 1.0;

  if (appendage === 'pointed') {
    // Sculpted subtle upper-lobe ear points rising from the two upper cushion corners
    const dot = absX * 0.58 + uy * 0.81 + uz * -0.04;
    if (dot > 0.78) {
      const t = smoothstep(0.78, 0.996, dot);
      const lobe = Math.pow(t, 1.75) * 0.3 * hatScale;
      x += signX * lobe * 0.34;
      y += lobe * 0.96;
      z -= lobe * 0.08;
    }
  } else if (appendage === 'kite_wings') {
    // Swept sculptural side aero-crests emerging cleanly from the upper cushion shoulders
    const wingDirX = hatCovered ? 0.88 : 0.74;
    const wingDirY = hatCovered ? 0.44 : 0.67;
    const dot = absX * wingDirX + uy * wingDirY + uz * -0.06;
    if (dot > 0.79) {
      const t = smoothstep(0.79, 0.996, dot);
      const wingScale = hatCovered ? 0.32 : 1.0;
      const sweep = Math.pow(t, 1.8) * 0.3 * wingScale;
      x += signX * sweep * 0.78;
      y += sweep * 0.56;
      z -= sweep * 0.14;
    }
  } else if (appendage === 'soft') {
    // Plush rounded bear-like mini ear domes blended softly on the upper cushion corners
    const dot = absX * 0.62 + uy * 0.78 + uz * -0.02;
    if (dot > 0.8) {
      const t = smoothstep(0.8, 0.996, dot);
      const dome = Math.pow(t, 1.4) * 0.2 * hatScale;
      x += signX * dome * 0.46;
      y += dome * 0.72;
      z -= dome * 0.04;
    }
  }

  return [x, y, z];
}

/**
 * Exact closed-form front surface Z coordinate at (x, y) on the CLOVER-POD front face.
 */
export function evaluatePodFrontZ(
  x: number,
  y: number,
  _appendage: StudioBot3DConfig['appendage'] = 'none',
  _hatCovered = false
): number {
  const { rz, meridianP } = CLOVER_POD_PARAMS;
  const r = Math.hypot(x, y);
  const rXY = evaluateCloverXYRadius(x, y);
  const u = clamp(r / Math.max(1e-5, rXY), 0, 0.994);
  return rz * Math.pow(Math.max(0.002, 1 - Math.pow(u, meridianP)), 1 / meridianP);
}

/**
 * Evaluates the exact horizontal (X) silhouette extent of the CLOVER-POD at a given Y height (z = 0).
 */
export function evaluatePodWidthAtY(y: number): number {
  let lo = 0;
  let hi = 1.15;
  for (let i = 0; i < 18; i += 1) {
    const mid = (lo + hi) * 0.5;
    const r = Math.hypot(mid, y);
    const rXY = evaluateCloverXYRadius(mid, y);
    if (r <= rXY) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  return lo;
}

/**
 * Evaluates the exact vertical (Y > 0) silhouette crown extent of the CLOVER-POD at a given X offset (z = 0).
 */
export function evaluatePodHeightAtX(x: number): number {
  let lo = 0;
  let hi = 1.15;
  for (let i = 0; i < 18; i += 1) {
    const mid = (lo + hi) * 0.5;
    const r = Math.hypot(x, mid);
    const rXY = evaluateCloverXYRadius(x, mid);
    if (r <= rXY) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  return lo;
}

export interface PodSurfaceSample {
  position: [number, number, number];
  normal: [number, number, number];
}

/**
 * Evaluates exact surface position + analytical unit normal at (x, y) on the front face.
 */
export function evaluatePodSurface(
  x: number,
  y: number,
  appendage: StudioBot3DConfig['appendage'] = 'none',
  hatCovered = false
): PodSurfaceSample {
  const eps = 0.015;
  const z0 = evaluatePodFrontZ(x, y, appendage, hatCovered);
  const zx = evaluatePodFrontZ(x + eps, y, appendage, hatCovered);
  const zy = evaluatePodFrontZ(x, y + eps, appendage, hatCovered);
  const nx = -(zx - z0) / eps;
  const ny = -(zy - z0) / eps;
  const nz = 1;
  const len = Math.hypot(nx, ny, nz) || 1;
  return {
    position: [x, y, z0],
    normal: [nx / len, ny / len, nz / len],
  };
}

/**
 * Builds a pole-free cube-sphere sculpted into the exact 4-lobe CLOVER-POD geometry
 * (zero UV/triangle pinching at the top saddle dip, bottom dip, or front face).
 */
export function createKitePodGeometry(
  THREE: ThreeModule,
  faceted: boolean,
  appendage: StudioBot3DConfig['appendage'] = 'none',
  hatCovered = false,
  lowDetail = false
): THREE_NS.BufferGeometry {
  const baseGeo = faceted
    ? new THREE.IcosahedronGeometry(1, 2)
    : lowDetail
      ? new THREE.BoxGeometry(2, 2, 2, 18, 18, 14)
      : new THREE.BoxGeometry(2, 2, 2, 26, 26, 20);

  const geo = faceted ? baseGeo.toNonIndexed() : baseGeo;
  if (faceted) {
    baseGeo.dispose();
  }

  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i += 1) {
    const vx = pos.getX(i);
    const vy = pos.getY(i);
    const vz = pos.getZ(i);
    const len = Math.hypot(vx, vy, vz) || 1;
    const [sx, sy, sz] = sculptKitePodPoint(vx / len, vy / len, vz / len, appendage, hatCovered);
    pos.setXYZ(i, sx, sy, sz);
  }
  pos.needsUpdate = true;
  geo.computeVertexNormals();
  return geo;
}

export interface KitePodBuildResult {
  group: THREE_NS.Group;
  bodyGroup: THREE_NS.Group;
  appendageGroup: THREE_NS.Group;
  furRig: PlushFurRig | null;
  jellyRig: JellyRig | null;
  dispose: () => void;
}

export function buildKitePodBody(
  THREE: ThreeModule,
  config: StudioBot3DConfig,
  materials: BodyMaterialBundle,
  lowDetail = false
): KitePodBuildResult {
  const group = new THREE.Group();
  const bodyGroup = new THREE.Group();
  const appendageGroup = new THREE.Group();
  group.add(bodyGroup);
  bodyGroup.add(appendageGroup);

  const geometries: THREE_NS.BufferGeometry[] = [];
  const disposables: Array<() => void> = [];
  const hatCovered = hasFullCoverageHat(config.accessories.hat);
  const faceted = config.material === 'lowpoly';
  let furRig: PlushFurRig | null = null;
  let jellyRig: JellyRig | null = null;

  if (config.material === 'pixel') {
    const voxelPod = buildVoxelPodMesh(THREE, config, hatCovered, materials.primary);
    bodyGroup.add(voxelPod.mesh);
    disposables.push(voxelPod.dispose);
  } else if (config.material === 'jelly') {
    // Dedicated layered optical gelatin rig (back wall + subsurface glow + 28 instanced air bubbles + Fresnel front)
    const bodyGeo = createKitePodGeometry(THREE, false, config.appendage, hatCovered, lowDetail);
    geometries.push(bodyGeo);
    jellyRig = createJellyRig(THREE, bodyGeo, config.color);
    bodyGroup.add(jellyRig.group);
    disposables.push(jellyRig.dispose);
  } else {
    const bodyGeo = createKitePodGeometry(THREE, faceted, config.appendage, hatCovered, lowDetail);
    geometries.push(bodyGeo);

    const bodyMesh = new THREE.Mesh(bodyGeo, materials.primary);
    bodyMesh.castShadow = !lowDetail;
    bodyMesh.receiveShadow = !lowDetail;
    bodyGroup.add(bodyMesh);

    if (config.material === 'plush') {
      // Leaner 18x18x14 cube-sphere for the 12 LUT-sampled fur shells cuts GPU vertex cost in half
      const shellGeo = createKitePodGeometry(THREE, false, config.appendage, hatCovered, true);
      geometries.push(shellGeo);
      furRig = createPlushFurShells(THREE, shellGeo, config.color, materials.furStrandMap);
      bodyGroup.add(furRig.mesh);
      disposables.push(furRig.dispose);
    }

    if (config.material === 'crystal' && materials.crystalCore) {
      const coreGeo = createKitePodGeometry(THREE, true, config.appendage, hatCovered, lowDetail);
      coreGeo.scale(0.66, 0.66, 0.62);
      geometries.push(coreGeo);
      const coreMesh = new THREE.Mesh(coreGeo, materials.crystalCore);
      coreMesh.position.set(0, 0.01, -0.02);
      bodyGroup.add(coreMesh);
    }
  }

  // Signature tucked dark-slate capsule feet nestled cleanly beneath the two lower lobes
  const footGeo = faceted
    ? new THREE.IcosahedronGeometry(0.18, 1)
    : new THREE.SphereGeometry(0.18, 24, 16);
  footGeo.scale(1.24, 0.56, 1.12);
  geometries.push(footGeo);

  for (const side of [-1, 1] as const) {
    const foot = new THREE.Mesh(footGeo, materials.feet);
    foot.position.set(side * 0.37, -0.945, 0.03);
    foot.rotation.y = side * -0.14;
    foot.castShadow = true;
    foot.receiveShadow = true;
    bodyGroup.add(foot);
  }

  buildAppendageDetails(THREE, config.appendage, hatCovered, faceted, materials, appendageGroup, geometries);

  const dispose = () => {
    for (const g of geometries) g.dispose();
    for (const fn of disposables) fn();
  };

  return { group, bodyGroup, appendageGroup, furRig, jellyRig, dispose };
}

function buildAppendageDetails(
  THREE: ThreeModule,
  appendage: StudioBot3DConfig['appendage'],
  hatCovered: boolean,
  faceted: boolean,
  materials: BodyMaterialBundle,
  target: THREE_NS.Group,
  geometries: THREE_NS.BufferGeometry[]
): void {
  if (appendage === 'antennae') {
    const tipGeo = faceted
      ? new THREE.OctahedronGeometry(0.088, 0)
      : new THREE.SphereGeometry(0.082, 16, 14);
    const collarGeo = new THREE.CylinderGeometry(0.05, 0.068, 0.055, 14);
    geometries.push(tipGeo, collarGeo);

    for (const side of [-1, 1] as const) {
      const zBase = hatCovered ? -0.18 : -0.02;
      const baseX = side * 0.48;
      const baseY = evaluatePodHeightAtX(baseX) - 0.04;
      const curve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(baseX, baseY, zBase),
        new THREE.Vector3(baseX + side * 0.1, baseY + 0.24, zBase - 0.04),
        new THREE.Vector3(baseX + side * 0.22, baseY + 0.4, zBase + 0.02),
      ]);
      const stemGeo = new THREE.TubeGeometry(curve, faceted ? 6 : 16, 0.026, faceted ? 5 : 10, false);
      geometries.push(stemGeo);

      const collar = new THREE.Mesh(collarGeo, materials.feet);
      collar.position.set(baseX, baseY + 0.02, zBase);
      collar.rotation.z = side * -0.22;
      collar.castShadow = true;

      const stem = new THREE.Mesh(stemGeo, materials.feet);
      stem.castShadow = true;

      const tip = new THREE.Mesh(tipGeo, materials.accent);
      tip.position.copy(curve.getPoint(1));
      tip.castShadow = true;

      target.add(collar, stem, tip);
    }
  }
}
