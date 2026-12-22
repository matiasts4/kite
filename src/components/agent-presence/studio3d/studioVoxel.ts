import type * as THREE_NS from 'three';
import { CLOVER_POD_PARAMS, evaluateCloverXYRadius, sculptKitePodPoint } from './kitePodGeometry';
import type { ThreeModule } from './studioMaterials';
import type { StudioBot3DConfig } from './types';

export interface VoxelPodResult {
  mesh: THREE_NS.InstancedMesh;
  dispose: () => void;
}

const VOXEL_STEP = 0.125;

function isPointInsideSculptedPod(
  x: number,
  y: number,
  z: number,
  appendage: StudioBot3DConfig['appendage'],
  hatCovered: boolean
): boolean {
  const len = Math.hypot(x, y, z);
  if (len < 1e-5) return true;
  if (appendage === 'none' || appendage === 'antennae') {
    const r = Math.hypot(x, y);
    const rXY = evaluateCloverXYRadius(x, y);
    const { rz, meridianP } = CLOVER_POD_PARAMS;
    const implicit =
      Math.pow(r / Math.max(1e-5, rXY), meridianP) +
      Math.pow(Math.abs(z) / rz, meridianP);
    return implicit <= 1.0;
  }
  const [sx, sy, sz] = sculptKitePodPoint(x / len, y / len, z / len, appendage, hatCovered);
  const surfRadius = Math.hypot(sx, sy, sz);
  return len <= surfRadius;
}

/**
 * Builds a crisp, studio-lit 3D stepped voxel shell of the sculpted 4-lobe CLOVER-POD
 * (surface-culled) in a single InstancedMesh draw call at full native DPR.
 */
export function buildVoxelPodMesh(
  THREE: ThreeModule,
  config: StudioBot3DConfig,
  hatCovered: boolean,
  baseMaterial: THREE_NS.Material
): VoxelPodResult {
  const nxMin = -10;
  const nxMax = 10;
  const nyMin = -10;
  const nyMax = 11;
  const nzMin = -6;
  const nzMax = 6;

  const spanX = nxMax - nxMin + 1;
  const spanY = nyMax - nyMin + 1;
  const spanZ = nzMax - nzMin + 1;
  const occupancy = new Uint8Array(spanX * spanY * spanZ);

  const indexOf = (ix: number, iy: number, iz: number) =>
    ((iy - nyMin) * spanZ + (iz - nzMin)) * spanX + (ix - nxMin);

  for (let iy = nyMin; iy <= nyMax; iy += 1) {
    const y = iy * VOXEL_STEP;
    for (let iz = nzMin; iz <= nzMax; iz += 1) {
      const z = iz * VOXEL_STEP;
      for (let ix = nxMin; ix <= nxMax; ix += 1) {
        const x = ix * VOXEL_STEP;
        if (isPointInsideSculptedPod(x, y, z, config.appendage, hatCovered)) {
          occupancy[indexOf(ix, iy, iz)] = 1;
        }
      }
    }
  }

  const coords: Array<[number, number, number, number]> = [];
  const isOccupied = (ix: number, iy: number, iz: number) => {
    if (ix < nxMin || ix > nxMax || iy < nyMin || iy > nyMax || iz < nzMin || iz > nzMax) {
      return false;
    }
    return occupancy[indexOf(ix, iy, iz)] === 1;
  };

  for (let iy = nyMin; iy <= nyMax; iy += 1) {
    for (let iz = nzMin; iz <= nzMax; iz += 1) {
      for (let ix = nxMin; ix <= nxMax; ix += 1) {
        if (!isOccupied(ix, iy, iz)) continue;
        const buried =
          isOccupied(ix - 1, iy, iz) &&
          isOccupied(ix + 1, iy, iz) &&
          isOccupied(ix, iy - 1, iz) &&
          isOccupied(ix, iy + 1, iz) &&
          isOccupied(ix, iy, iz - 1) &&
          isOccupied(ix, iy, iz + 1);
        if (buried) continue;
        const hash = Math.sin(ix * 12.9898 + iy * 78.233 + iz * 37.719) * 43758.5453;
        const shade = 0.94 + (hash - Math.floor(hash)) * 0.12;
        coords.push([ix * VOXEL_STEP, iy * VOXEL_STEP, iz * VOXEL_STEP, shade]);
      }
    }
  }

  const cubeSize = VOXEL_STEP * 0.965;
  const cubeGeo = new THREE.BoxGeometry(cubeSize, cubeSize, cubeSize);
  const mesh = new THREE.InstancedMesh(cubeGeo, baseMaterial, Math.max(1, coords.length));
  mesh.castShadow = true;
  mesh.receiveShadow = true;

  const matrix = new THREE.Matrix4();
  const baseColor = new THREE.Color(config.color);
  const colorTmp = new THREE.Color();

  for (let i = 0; i < coords.length; i += 1) {
    const [vx, vy, vz, shade] = coords[i];
    matrix.makeTranslation(vx, vy, vz);
    mesh.setMatrixAt(i, matrix);
    colorTmp.copy(baseColor).multiplyScalar(shade);
    mesh.setColorAt(i, colorTmp);
  }
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;

  return {
    mesh,
    dispose: () => {
      cubeGeo.dispose();
    },
  };
}
