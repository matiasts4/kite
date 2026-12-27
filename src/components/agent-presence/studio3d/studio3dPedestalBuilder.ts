import type * as THREE_NS from 'three';
import { getOrCreateStudioEnvMap, type ThreeModule } from './studioMaterials';
import { getOrCreateProceduralTextures } from './studioProceduralTextures';

export type Studio3DPedestalKind = 'alpha' | 'primary' | 'secondary';
export type Studio3DPedestalAccent = 'mint' | 'ochre' | 'cobalt' | 'lilac' | 'slate';

export interface Studio3DPedestalSpec {
  kind: Studio3DPedestalKind;
  accent: Studio3DPedestalAccent;
  active?: boolean;
}

export interface AssembledPedestalRig {
  root: THREE_NS.Group;
  dispose: () => void;
}

/** Wide studio 3/4 isometric framing aspect ratio matching both Alpha dais and subagent coasters. */
export const STUDIO3D_PEDESTAL_ASPECT = 1.62;
const PEDESTAL_SCHEMA_VERSION = 'v1';

export const PEDESTAL_ACCENT_HEX: Readonly<Record<Studio3DPedestalAccent, string>> = {
  mint: '#5de0b2',
  ochre: '#e8b55d',
  cobalt: '#6da8ff',
  lilac: '#a792f6',
  slate: '#64748b',
};

export function resolvePedestalWidthBucket(width: number): number {
  if (width <= 120) return 160;
  if (width <= 176) return 224;
  return 288;
}

export function resolvePedestalHeightForWidth(width: number): number {
  return Math.round(width / STUDIO3D_PEDESTAL_ASPECT);
}

export function buildPedestalSnapshotCacheKey(
  spec: Studio3DPedestalSpec,
  widthBucket: number,
): string {
  const activeFlag = spec.active ? '1' : '0';
  return `pedestal:${PEDESTAL_SCHEMA_VERSION}:${spec.kind}:${spec.accent}:${activeFlag}@${widthBucket}`;
}

/**
 * Generates a closed 2D superellipse (squircle) THREE.Shape echoing CLOVER-POD's organic industrial contour.
 */
export function createSuperellipseShape(
  THREE: ThreeModule,
  rx: number,
  ry: number,
  exponent = 3.1,
  segments = 72,
): THREE_NS.Shape {
  const shape = new THREE.Shape();
  const invExp = 2 / exponent;
  for (let i = 0; i <= segments; i += 1) {
    const theta = (i / segments) * Math.PI * 2;
    const cosT = Math.cos(theta);
    const sinT = Math.sin(theta);
    const x = Math.sign(cosT) * Math.pow(Math.abs(cosT), invExp) * rx;
    const y = Math.sign(sinT) * Math.pow(Math.abs(sinT), invExp) * ry;
    if (i === 0) shape.moveTo(x, y);
    else shape.lineTo(x, y);
  }
  shape.closePath();
  return shape;
}

function createSuperellipseRingShape(
  THREE: ThreeModule,
  outerRx: number,
  outerRy: number,
  innerRx: number,
  innerRy: number,
  exponent = 3.1,
  segments = 72,
): THREE_NS.Shape {
  const outer = createSuperellipseShape(THREE, outerRx, outerRy, exponent, segments);
  const hole = new THREE.Path();
  const invExp = 2 / exponent;
  for (let i = 0; i <= segments; i += 1) {
    // Wind hole opposite to outer contour for clean triangulation
    const theta = -(i / segments) * Math.PI * 2;
    const cosT = Math.cos(theta);
    const sinT = Math.sin(theta);
    const x = Math.sign(cosT) * Math.pow(Math.abs(cosT), invExp) * innerRx;
    const y = Math.sign(sinT) * Math.pow(Math.abs(sinT), invExp) * innerRy;
    if (i === 0) hole.moveTo(x, y);
    else hole.lineTo(x, y);
  }
  hole.closePath();
  outer.holes.push(hole);
  return outer;
}

/**
 * Elevated studio 3/4 camera calibrated so Alpha's tiered dais and subagent coasters
 * share identical perspective pitch and horizon alignment across the Swarm canvas.
 */
export function createPedestalCamera(
  THREE: ThreeModule,
  aspect = STUDIO3D_PEDESTAL_ASPECT,
): THREE_NS.PerspectiveCamera {
  const camera = new THREE.PerspectiveCamera(26, aspect, 0.1, 30);
  camera.position.set(0, 3.05, 4.78);
  camera.lookAt(0, -0.08, 0);
  return camera;
}

function buildAlphaDaisMeshes(
  THREE: ThreeModule,
  envMap: THREE_NS.Texture | null,
  accentHex: string,
  active: boolean,
  root: THREE_NS.Group,
  geometries: THREE_NS.BufferGeometry[],
  materials: THREE_NS.Material[],
): void {
  const accentColor = new THREE.Color(accentHex);

  // 1. Stepped lower anodized obsidian base plinth
  const baseShape = createSuperellipseShape(THREE, 1.18, 1.05, 3.15, 72);
  const baseGeo = new THREE.ExtrudeGeometry(baseShape, {
    depth: 0.14,
    bevelEnabled: true,
    bevelThickness: 0.042,
    bevelSize: 0.042,
    bevelSegments: 4,
    curveSegments: 24,
  });
  baseGeo.rotateX(-Math.PI / 2);
  const baseMat = new THREE.MeshPhysicalMaterial({
    color: 0x141923,
    roughness: 0.42,
    metalness: 0.36,
    clearcoat: 0.34,
    clearcoatRoughness: 0.28,
    envMap,
    envMapIntensity: 1.25,
  });
  const baseMesh = new THREE.Mesh(baseGeo, baseMat);
  baseMesh.position.y = -0.32;
  baseMesh.receiveShadow = true;
  root.add(baseMesh);
  geometries.push(baseGeo);
  materials.push(baseMat);

  // 2. Recessed emissive perimeter status channel seated visibly along the front reveal seam
  const glowShape = createSuperellipseShape(THREE, 1.37, 1.22, 3.15, 72);
  const glowGeo = new THREE.ExtrudeGeometry(glowShape, {
    depth: 0.056,
    bevelEnabled: true,
    bevelThickness: 0.016,
    bevelSize: 0.016,
    bevelSegments: 2,
    curveSegments: 20,
  });
  glowGeo.rotateX(-Math.PI / 2);
  const glowMat = new THREE.MeshStandardMaterial({
    color: accentColor,
    emissive: accentColor,
    emissiveIntensity: active ? 2.4 : 1.35,
    roughness: 0.18,
    metalness: 0.08,
  });
  const glowMesh = new THREE.Mesh(glowGeo, glowMat);
  glowMesh.position.y = -0.165;
  root.add(glowMesh);
  geometries.push(glowGeo);
  materials.push(glowMat);

  // Soft wide accent bounce light grazing the front stepped bevel
  const seamLight = new THREE.PointLight(accentColor, active ? 1.85 : 0.95, 5.2, 1.65);
  seamLight.position.set(0, -0.06, 1.55);
  root.add(seamLight);

  // 3. Floating beveled satin obsidian-ceramic command deck (deep obsidian charcoal matching dark stage)
  const deckShape = createSuperellipseShape(THREE, 1.38, 1.23, 3.15, 72);
  const deckGeo = new THREE.ExtrudeGeometry(deckShape, {
    depth: 0.135,
    bevelEnabled: true,
    bevelThickness: 0.064,
    bevelSize: 0.064,
    bevelSegments: 6,
    curveSegments: 28,
  });
  deckGeo.rotateX(-Math.PI / 2);
  const deckMat = new THREE.MeshPhysicalMaterial({
    color: 0x1b212d,
    roughness: 0.28,
    metalness: 0.22,
    clearcoat: 0.72,
    clearcoatRoughness: 0.2,
    envMap,
    envMapIntensity: 1.35,
  });
  const deckMesh = new THREE.Mesh(deckGeo, deckMat);
  deckMesh.position.y = -0.09;
  deckMesh.castShadow = true;
  deckMesh.receiveShadow = true;
  root.add(deckMesh);
  geometries.push(deckGeo);
  materials.push(deckMat);

  // 4. Machined brushed-titanium concentric bezel ring around the landing pad
  const bezelShape = createSuperellipseRingShape(THREE, 1.07, 0.95, 0.96, 0.85, 3.15, 72);
  const bezelGeo = new THREE.ExtrudeGeometry(bezelShape, {
    depth: 0.024,
    bevelEnabled: true,
    bevelThickness: 0.008,
    bevelSize: 0.008,
    bevelSegments: 3,
    curveSegments: 20,
  });
  bezelGeo.rotateX(-Math.PI / 2);
  const bezelMat = new THREE.MeshPhysicalMaterial({
    color: 0x515e76,
    roughness: 0.22,
    metalness: 0.78,
    clearcoat: 0.45,
    clearcoatRoughness: 0.16,
    envMap,
    envMapIntensity: 1.85,
  });
  const bezelMesh = new THREE.Mesh(bezelGeo, bezelMat);
  bezelMesh.position.y = 0.118;
  root.add(bezelMesh);
  geometries.push(bezelGeo);
  materials.push(bezelMat);

  // 5. Recessed matte obsidian center landing pad + hairline accent rim
  const padShape = createSuperellipseShape(THREE, 0.95, 0.84, 3.15, 64);
  const padGeo = new THREE.ExtrudeGeometry(padShape, {
    depth: 0.018,
    bevelEnabled: true,
    bevelThickness: 0.005,
    bevelSize: 0.005,
    bevelSegments: 2,
    curveSegments: 16,
  });
  padGeo.rotateX(-Math.PI / 2);
  const padMat = new THREE.MeshStandardMaterial({
    color: 0x161b25,
    roughness: 0.58,
    metalness: 0.16,
    envMap,
    envMapIntensity: 0.95,
  });
  const padMesh = new THREE.Mesh(padGeo, padMat);
  padMesh.position.y = 0.114;
  padMesh.receiveShadow = true;
  root.add(padMesh);
  geometries.push(padGeo);
  materials.push(padMat);

  const innerHaloShape = createSuperellipseRingShape(THREE, 0.96, 0.85, 0.925, 0.818, 3.15, 64);
  const innerHaloGeo = new THREE.ExtrudeGeometry(innerHaloShape, {
    depth: 0.008,
    bevelEnabled: false,
    curveSegments: 16,
  });
  innerHaloGeo.rotateX(-Math.PI / 2);
  const innerHaloMat = new THREE.MeshStandardMaterial({
    color: accentColor,
    emissive: accentColor,
    emissiveIntensity: active ? 1.45 : 0.65,
    roughness: 0.25,
    metalness: 0.1,
  });
  const innerHaloMesh = new THREE.Mesh(innerHaloGeo, innerHaloMat);
  innerHaloMesh.position.y = 0.132;
  root.add(innerHaloMesh);
  geometries.push(innerHaloGeo);
  materials.push(innerHaloMat);
}

function buildSubagentCoasterMeshes(
  THREE: ThreeModule,
  envMap: THREE_NS.Texture | null,
  kind: 'primary' | 'secondary',
  accentHex: string,
  active: boolean,
  root: THREE_NS.Group,
  geometries: THREE_NS.BufferGeometry[],
  materials: THREE_NS.Material[],
): void {
  const isSecondary = kind === 'secondary';
  const accentColor = new THREE.Color(accentHex);
  const radiusScale = isSecondary ? 0.92 : 1.04;

  // 1. Turned anodized obsidian tapered base skirt (LatheGeometry)
  const skirtProfile = [
    new THREE.Vector2(0.0, -0.26),
    new THREE.Vector2(0.92 * radiusScale, -0.26),
    new THREE.Vector2(1.0 * radiusScale, -0.22),
    new THREE.Vector2(1.06 * radiusScale, -0.14),
    new THREE.Vector2(0.98 * radiusScale, -0.10),
    new THREE.Vector2(0.0, -0.10),
  ];
  const skirtGeo = new THREE.LatheGeometry(skirtProfile, 56);
  const skirtMat = new THREE.MeshPhysicalMaterial({
    color: isSecondary ? 0x131720 : 0x161b26,
    roughness: 0.44,
    metalness: 0.34,
    clearcoat: 0.3,
    clearcoatRoughness: 0.28,
    envMap,
    envMapIntensity: 1.2,
  });
  const skirtMesh = new THREE.Mesh(skirtGeo, skirtMat);
  skirtMesh.receiveShadow = true;
  root.add(skirtMesh);
  geometries.push(skirtGeo);
  materials.push(skirtMat);

  // 2. Visible luminous mid-seam accent torus ring wrapping the front chamfer reveal
  const torusGeo = new THREE.TorusGeometry(1.19 * radiusScale, 0.042, 16, 64);
  torusGeo.rotateX(Math.PI / 2);
  const torusMat = new THREE.MeshStandardMaterial({
    color: accentColor,
    emissive: accentColor,
    emissiveIntensity: isSecondary ? 0.65 : active ? 2.35 : 1.28,
    roughness: 0.18,
    metalness: 0.08,
  });
  const torusMesh = new THREE.Mesh(torusGeo, torusMat);
  torusMesh.position.y = -0.095;
  root.add(torusMesh);
  geometries.push(torusGeo);
  materials.push(torusMat);

  if (!isSecondary) {
    const glowBounce = new THREE.PointLight(accentColor, active ? 1.45 : 0.75, 4.0, 1.75);
    glowBounce.position.set(0, -0.04, 1.36);
    root.add(glowBounce);
  }

  // 3. Sculpted beveled ceramic top disc with subtle concave landing dish (LatheGeometry)
  const topProfile = [
    new THREE.Vector2(0.0, -0.085),
    new THREE.Vector2(1.06 * radiusScale, -0.085),
    new THREE.Vector2(1.18 * radiusScale, -0.05),
    new THREE.Vector2(1.22 * radiusScale, 0.02),
    new THREE.Vector2(1.17 * radiusScale, 0.082),
    new THREE.Vector2(1.07 * radiusScale, 0.115),
    new THREE.Vector2(0.86 * radiusScale, 0.112),
    new THREE.Vector2(0.78 * radiusScale, 0.094),
    new THREE.Vector2(0.0, 0.088),
  ];
  const topGeo = new THREE.LatheGeometry(topProfile, 64);
  const topMat = new THREE.MeshPhysicalMaterial({
    color: isSecondary ? 0x181d27 : 0x1e2533,
    roughness: isSecondary ? 0.38 : 0.28,
    metalness: 0.22,
    clearcoat: isSecondary ? 0.36 : 0.68,
    clearcoatRoughness: 0.22,
    envMap,
    envMapIntensity: isSecondary ? 1.05 : 1.35,
  });
  const topMesh = new THREE.Mesh(topGeo, topMat);
  topMesh.castShadow = true;
  topMesh.receiveShadow = true;
  root.add(topMesh);
  geometries.push(topGeo);
  materials.push(topMat);

  // 4. Delicate machined brushed-slate inner landing collar + subtle top accent hairline for primary active
  const collarGeo = new THREE.TorusGeometry(0.84 * radiusScale, 0.015, 12, 56);
  collarGeo.rotateX(Math.PI / 2);
  const collarMat = isSecondary
    ? new THREE.MeshPhysicalMaterial({
        color: 0x3b4457,
        roughness: 0.26,
        metalness: 0.7,
        clearcoat: 0.35,
        envMap,
        envMapIntensity: 1.5,
      })
    : new THREE.MeshStandardMaterial({
        color: accentColor,
        emissive: accentColor,
        emissiveIntensity: active ? 1.4 : 0.55,
        roughness: 0.24,
        metalness: 0.2,
      });
  const collarMesh = new THREE.Mesh(collarGeo, collarMat);
  collarMesh.position.y = 0.108;
  root.add(collarMesh);
  geometries.push(collarGeo);
  materials.push(collarMat);
}

/**
 * Builds a procedural Three.js 3D pedestal matching Studio 3D CLOVER-POD lighting and PBR finish.
 * When `renderer` is null (e.g. unit tests without a WebGL context), builds pure geometry/materials cleanly.
 */
export function buildStudio3DPedestalRig(
  THREE: ThreeModule,
  renderer: THREE_NS.WebGLRenderer | null,
  spec: Studio3DPedestalSpec,
): AssembledPedestalRig {
  const envMap = renderer ? getOrCreateStudioEnvMap(THREE, renderer) : null;
  const textures = renderer ? getOrCreateProceduralTextures(THREE, renderer) : null;
  const accentHex = PEDESTAL_ACCENT_HEX[spec.accent] ?? PEDESTAL_ACCENT_HEX.cobalt;
  const active = Boolean(spec.active);

  const root = new THREE.Group();
  const geometries: THREE_NS.BufferGeometry[] = [];
  const materials: THREE_NS.Material[] = [];

  // Grounded ambient contact shadow plane directly beneath the platform
  const isAlpha = spec.kind === 'alpha';
  const shadowGeo = new THREE.PlaneGeometry(isAlpha ? 3.55 : 2.95, isAlpha ? 2.85 : 2.45);
  const shadowMat = new THREE.MeshBasicMaterial({
    map: textures?.contactShadow ?? null,
    color: 0x000000,
    transparent: true,
    opacity: isAlpha ? 0.78 : spec.kind === 'secondary' ? 0.56 : 0.68,
    depthWrite: false,
  });
  const shadowMesh = new THREE.Mesh(shadowGeo, shadowMat);
  shadowMesh.rotation.x = -Math.PI / 2;
  shadowMesh.position.set(0, isAlpha ? -0.37 : -0.29, 0.04);
  root.add(shadowMesh);
  geometries.push(shadowGeo);
  materials.push(shadowMat);

  if (spec.kind === 'alpha') {
    buildAlphaDaisMeshes(THREE, envMap, accentHex, active, root, geometries, materials);
  } else {
    buildSubagentCoasterMeshes(THREE, envMap, spec.kind, accentHex, active, root, geometries, materials);
  }

  const dispose = () => {
    for (const geo of geometries) geo.dispose();
    for (const mat of materials) mat.dispose();
  };

  return { root, dispose };
}
