import type * as THREE_NS from 'three';
import { buildHat } from './studioHeadwear';
import {
  getOrCreateProceduralTextures,
  type ProceduralTexturePack,
  type ThreeModule,
} from './studioProceduralTextures';
import { computeCloverPodSockets, type CloverPodSockets } from './studioSockets';
import type { StudioBot3DConfig } from './types';

export interface AccessoriesRig {
  accessoriesGroup: THREE_NS.Group;
  dispose: () => void;
}

function enableShadows(obj: THREE_NS.Object3D): void {
  obj.traverse((child) => {
    const mesh = child as THREE_NS.Mesh;
    if (mesh.isMesh) {
      const mat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
      const isTransparent = Boolean(mat && 'transparent' in mat && mat.transparent);
      mesh.castShadow = !isTransparent;
      mesh.receiveShadow = true;
      if (isTransparent) {
        mesh.renderOrder = 6;
      }
    }
  });
}

export function buildStudioAccessories(
  THREE: ThreeModule,
  renderer: THREE_NS.WebGLRenderer,
  config: StudioBot3DConfig,
  envMap: THREE_NS.Texture
): AccessoriesRig {
  const accessoriesGroup = new THREE.Group();
  const geometries: THREE_NS.BufferGeometry[] = [];
  const materials: THREE_NS.Material[] = [];
  const faceted = config.material === 'lowpoly';
  const textures = getOrCreateProceduralTextures(THREE, renderer);
  const sockets = computeCloverPodSockets(config);

  buildHat(THREE, config, sockets, faceted, envMap, textures, accessoriesGroup, geometries, materials);
  buildGlasses(THREE, config, sockets, envMap, textures, accessoriesGroup, geometries, materials);
  buildAudio(THREE, config, sockets, faceted, envMap, textures, accessoriesGroup, geometries, materials);
  buildOutfit(THREE, config, sockets, faceted, envMap, textures, accessoriesGroup, geometries, materials);

  enableShadows(accessoriesGroup);

  return {
    accessoriesGroup,
    dispose: () => {
      for (const g of geometries) g.dispose();
      for (const m of materials) m.dispose();
    },
  };
}

function buildGlasses(
  THREE: ThreeModule,
  config: StudioBot3DConfig,
  sockets: CloverPodSockets,
  envMap: THREE_NS.Texture,
  textures: ProceduralTexturePack,
  target: THREE_NS.Group,
  geometries: THREE_NS.BufferGeometry[],
  materials: THREE_NS.Material[]
): void {
  const glasses = config.accessories.glasses;
  if (glasses === 'none') return;

  const isMetalFrame = glasses === 'round';
  const frameMat = new THREE.MeshPhysicalMaterial({
    color: isMetalFrame ? 0x262b36 : 0x111318,
    roughness: isMetalFrame ? 0.18 : 0.22,
    metalness: isMetalFrame ? 0.88 : 0.28,
    clearcoat: isMetalFrame ? 0.45 : 0.85,
    bumpMap: isMetalFrame ? textures.brushedMetalBump : undefined,
    bumpScale: 0.005,
    envMap,
    envMapIntensity: 1.75,
  });
  const lensMat = new THREE.MeshPhysicalMaterial({
    color: glasses === 'shades' ? 0x06080f : glasses === 'visor' ? 0x0284c7 : 0xe0f2fe,
    roughness: 0.04,
    metalness: glasses === 'shades' ? 0.35 : 0.06,
    transparent: true,
    opacity: glasses === 'shades' ? 0.9 : glasses === 'visor' ? 0.62 : 0.22,
    clearcoat: 1.0,
    clearcoatRoughness: 0.03,
    iridescence: glasses === 'visor' ? 0.5 : 0.15,
    envMap,
    envMapIntensity: 2.2,
  });
  materials.push(frameMat, lensMat);

  const { eyeY, eyeSpacing: spacing, glassesZ, glassesTempleX, glassesTempleEndZ } = sockets;

  if (glasses === 'visor') {
    const rx = sockets.cheekMaxX + sockets.materialOffset + 0.06;
    const rz = sockets.frontFaceZ + sockets.materialOffset + 0.12;
    const pts: THREE_NS.Vector3[] = [];
    const span = 0.82;
    for (let i = 0; i <= 20; i += 1) {
      const a = -span + (i / 20) * (span * 2);
      pts.push(new THREE.Vector3(Math.sin(a) * rx, eyeY, Math.cos(a) * rz));
    }
    const curve = new THREE.CatmullRomCurve3(pts);
    const visorGeo = new THREE.TubeGeometry(curve, 28, 0.12, 12, false);
    visorGeo.scale(1, 1.35, 0.45);
    geometries.push(visorGeo);
    target.add(new THREE.Mesh(visorGeo, lensMat));
    return;
  }

  const g = new THREE.Group();
  g.position.set(0, eyeY, glassesZ);

  const lensRadius = 0.205;
  if (glasses === 'round') {
    const rimGeo = new THREE.TorusGeometry(lensRadius, 0.017, 12, 36);
    const lensGeo = new THREE.CircleGeometry(lensRadius - 0.008, 30);
    geometries.push(rimGeo, lensGeo);
    for (const side of [-1, 1] as const) {
      const rim = new THREE.Mesh(rimGeo, frameMat);
      rim.position.set(side * spacing, 0, -0.02);
      rim.rotation.y = side * 0.14;
      const lens = new THREE.Mesh(lensGeo, lensMat);
      lens.position.copy(rim.position);
      lens.rotation.copy(rim.rotation);
      g.add(rim, lens);
    }
  } else {
    const w = glasses === 'shades' ? 0.4 : 0.36;
    const h = glasses === 'shades' ? 0.26 : 0.28;
    const r = glasses === 'shades' ? 0.088 : 0.072;
    const shape = new THREE.Shape();
    const hw = w * 0.5;
    const hh = h * 0.5;
    shape.moveTo(-hw + r, -hh);
    shape.lineTo(hw - r, -hh);
    shape.quadraticCurveTo(hw, -hh, hw, -hh + r);
    shape.lineTo(hw, hh - r * 0.65);
    shape.quadraticCurveTo(hw, hh, hw - r * 0.65, hh);
    shape.lineTo(-hw + r * 0.65, hh);
    shape.quadraticCurveTo(-hw, hh, -hw, hh - r * 0.65);
    shape.lineTo(-hw, -hh + r);
    shape.quadraticCurveTo(-hw, -hh, -hw + r, -hh);

    const lensGeo = new THREE.ExtrudeGeometry(shape, {
      depth: 0.018,
      bevelEnabled: true,
      bevelThickness: 0.006,
      bevelSize: 0.005,
      bevelSegments: 2,
    });
    lensGeo.center();

    const frameGeo = new THREE.ExtrudeGeometry(shape, {
      depth: 0.02,
      bevelEnabled: true,
      bevelThickness: 0.01,
      bevelSize: 0.02,
      bevelSegments: 3,
    });
    frameGeo.center();
    geometries.push(lensGeo, frameGeo);

    for (const side of [-1, 1] as const) {
      const frame = new THREE.Mesh(frameGeo, frameMat);
      frame.position.set(side * spacing, 0, -0.025);
      frame.rotation.y = side * 0.14;
      const lens = new THREE.Mesh(lensGeo, lensMat);
      lens.position.set(side * spacing, 0, -0.01);
      lens.rotation.y = side * 0.14;
      g.add(frame, lens);
    }
  }

  // Nose bridge arched cleanly between lenses
  const bridgeInner = Math.max(0.06, spacing - lensRadius * 0.85);
  const bridgeCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-bridgeInner, 0.02, -0.012),
    new THREE.Vector3(0, 0.044, 0.004),
    new THREE.Vector3(bridgeInner, 0.02, -0.012),
  ]);
  const bridgeGeo = new THREE.TubeGeometry(bridgeCurve, 10, 0.015, 8, false);
  geometries.push(bridgeGeo);
  g.add(new THREE.Mesh(bridgeGeo, frameMat));

  // Contoured temple arms hugging CLOVER-POD's side waist cleanly without protruding whiskers
  const localEndZ = glassesTempleEndZ - glassesZ;
  const localMidZ = localEndZ * 0.52;
  const hingeOffset = glasses === 'round' ? lensRadius - 0.004 : glasses === 'shades' ? 0.195 : 0.175;
  const waistHugX = sockets.sideWaistX + sockets.materialOffset + 0.014;
  const endX = config.accessories.audio !== 'none'
    ? Math.min(glassesTempleX, sockets.audioPadX - 0.004)
    : waistHugX - 0.006;
  for (const side of [-1, 1] as const) {
    const startX = side * (spacing + hingeOffset);
    const outerBowX = Math.min(glassesTempleX, Math.max(Math.abs(startX) + 0.12, waistHugX + 0.008));
    const templeCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(startX, 0.024, -0.024),
      new THREE.Vector3(side * (Math.abs(startX) + (outerBowX - Math.abs(startX)) * 0.62), 0.026, localMidZ * 0.35),
      new THREE.Vector3(side * outerBowX, 0.022, localMidZ),
      new THREE.Vector3(side * endX, 0.01, localEndZ),
    ]);
    const templeGeo = new THREE.TubeGeometry(templeCurve, 14, 0.013, 8, false);
    geometries.push(templeGeo);
    g.add(new THREE.Mesh(templeGeo, frameMat));
  }

  target.add(g);
}

function buildAudio(
  THREE: ThreeModule,
  config: StudioBot3DConfig,
  sockets: CloverPodSockets,
  faceted: boolean,
  envMap: THREE_NS.Texture,
  textures: ProceduralTexturePack,
  target: THREE_NS.Group,
  geometries: THREE_NS.BufferGeometry[],
  materials: THREE_NS.Material[]
): void {
  const audio = config.accessories.audio;
  if (audio === 'none') return;

  const isEarmuffs = audio === 'earmuffs';
  const bandMat = new THREE.MeshPhysicalMaterial({
    color: isEarmuffs ? 0xf8fafc : 0x1e2430,
    roughness: isEarmuffs ? 0.65 : 0.24,
    metalness: isEarmuffs ? 0.06 : 0.72,
    clearcoat: isEarmuffs ? 0.1 : 0.45,
    bumpMap: isEarmuffs ? textures.feltBump : textures.brushedMetalBump,
    bumpScale: 0.01,
    envMap,
    envMapIntensity: 1.45,
  });
  const cupMat = new THREE.MeshPhysicalMaterial({
    color: isEarmuffs ? 0xe11d48 : 0x181c24,
    roughness: isEarmuffs ? 0.92 : 0.22,
    metalness: isEarmuffs ? 0.0 : 0.35,
    clearcoat: isEarmuffs ? 0.0 : 0.85,
    sheen: isEarmuffs ? 0.45 : 0.0,
    bumpMap: isEarmuffs ? textures.feltBump : textures.brushedMetalBump,
    bumpScale: isEarmuffs ? 0.025 : 0.008,
    flatShading: faceted,
    envMap,
    envMapIntensity: isEarmuffs ? 0.35 : 1.5,
  });
  const accentRingMat = new THREE.MeshStandardMaterial({
    color: 0x3b82f6,
    roughness: 0.2,
    metalness: 0.82,
    envMap,
    envMapIntensity: 1.7,
  });
  const padMat = new THREE.MeshStandardMaterial({
    color: isEarmuffs ? 0xfda4af : 0x0f1218,
    roughness: 0.82,
    bumpMap: textures.microGrainBump,
    bumpScale: 0.012,
  });
  materials.push(bandMat, cupMat, accentRingMat, padMat);

  const { audioPadX, audioEarcupX, audioShoulderX, audioArchTopY, eyeY, hatBaseY, lobePeakY, materialOffset } = sockets;
  const hasFedora = config.accessories.hat === 'fedora';

  // Physically connected studio headphone arch: starts & terminates squarely inside each earcup's top yoke,
  // curves outward cleanly past both upper cushion lobes (and outside any fedora brim with zero piercing),
  // and arches over the crown/hat smoothly.
  const yokeY = eyeY + 0.14;
  const midShoulderY = Math.max(0.56, lobePeakY * 0.64);
  const brimClearY = hasFedora
    ? Math.max(hatBaseY + 0.05, lobePeakY + materialOffset + 0.06)
    : lobePeakY + materialOffset + 0.05;
  const crownShoulderY = Math.max(brimClearY + 0.14, audioArchTopY - 0.07);
  const archPts: THREE_NS.Vector3[] = [
    new THREE.Vector3(-audioEarcupX, yokeY, 0),
    new THREE.Vector3(-(audioEarcupX + 0.045), midShoulderY, 0),
    new THREE.Vector3(-audioShoulderX, brimClearY, 0),
    new THREE.Vector3(-audioShoulderX * 0.64, crownShoulderY, 0),
    new THREE.Vector3(0, audioArchTopY, 0),
    new THREE.Vector3(audioShoulderX * 0.64, crownShoulderY, 0),
    new THREE.Vector3(audioShoulderX, brimClearY, 0),
    new THREE.Vector3(audioEarcupX + 0.045, midShoulderY, 0),
    new THREE.Vector3(audioEarcupX, yokeY, 0),
  ];
  const arcCurve = new THREE.CatmullRomCurve3(archPts, false, 'centripetal', 0.5);
  const bandGeo = new THREE.TubeGeometry(arcCurve, 48, isEarmuffs ? 0.03 : 0.042, 12, false);
  const yokePinGeo = new THREE.CylinderGeometry(0.022, 0.024, 0.16, 12);
  const cupGeo = isEarmuffs
    ? new THREE.SphereGeometry(0.215, faceted ? 10 : 22, faceted ? 8 : 16)
    : new THREE.CylinderGeometry(0.185, 0.21, 0.12, faceted ? 12 : 28);
  const padGeo = new THREE.TorusGeometry(0.175, 0.052, 12, 26);
  const accentRingGeo = new THREE.TorusGeometry(0.15, 0.013, 8, 24);
  geometries.push(bandGeo, yokePinGeo, cupGeo, padGeo, accentRingGeo);

  target.add(new THREE.Mesh(bandGeo, bandMat));
  for (const side of [-1, 1] as const) {
    const yokePin = new THREE.Mesh(yokePinGeo, bandMat);
    yokePin.position.set(side * audioEarcupX, eyeY + 0.08, 0);
    target.add(yokePin);

    const cup = new THREE.Mesh(cupGeo, cupMat);
    cup.position.set(side * audioEarcupX, eyeY, 0);
    if (!isEarmuffs) {
      cup.rotation.z = side * (Math.PI / 2);
      const pad = new THREE.Mesh(padGeo, padMat);
      pad.position.set(side * audioPadX, eyeY, 0);
      pad.rotation.y = Math.PI / 2;
      const ring = new THREE.Mesh(accentRingGeo, accentRingMat);
      ring.position.set(side * (audioEarcupX + 0.064), eyeY, 0);
      ring.rotation.y = Math.PI / 2;
      target.add(pad, ring);
    } else {
      cup.scale.set(0.72, 1.0, 1.0);
    }
    target.add(cup);
  }
}

function createWaistLoopGeometry(
  THREE: ThreeModule,
  rx: number,
  rz: number,
  tubeRadius: number,
  faceted: boolean
): THREE_NS.TubeGeometry {
  const pts: THREE_NS.Vector3[] = [];
  const count = 40;
  for (let i = 0; i < count; i += 1) {
    const a = (i / count) * Math.PI * 2;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    // Superellipse waist track hugging CLOVER-POD's lower cushion contour cleanly
    const signC = Math.sign(ca);
    const signS = Math.sign(sa);
    const x = signC * Math.pow(Math.abs(ca), 0.78) * rx;
    const z = signS * Math.pow(Math.abs(sa), 0.82) * rz;
    pts.push(new THREE.Vector3(x, 0, z));
  }
  const curve = new THREE.CatmullRomCurve3(pts, true);
  return new THREE.TubeGeometry(curve, faceted ? 18 : 48, tubeRadius, faceted ? 8 : 14, true);
}

function buildOutfit(
  THREE: ThreeModule,
  config: StudioBot3DConfig,
  sockets: CloverPodSockets,
  faceted: boolean,
  envMap: THREE_NS.Texture,
  textures: ProceduralTexturePack,
  target: THREE_NS.Group,
  geometries: THREE_NS.BufferGeometry[],
  materials: THREE_NS.Material[]
): void {
  const outfit = config.accessories.outfit;
  if (outfit === 'none') return;

  const { lowerWaistY, lowerWaistRx, lowerWaistRz, chestFrontZ } = sockets;

  if (outfit === 'scarf') {
    // Signature royal-cobalt ribbed knit scarf hugging CLOVER-POD's pinched lower waist (zero clipping)
    const scarfMat = new THREE.MeshPhysicalMaterial({
      color: 0x2452a6,
      roughness: 0.92,
      metalness: 0.0,
      sheen: 0.28,
      sheenRoughness: 0.82,
      sheenColor: new THREE.Color(0x60a5fa),
      bumpMap: textures.knitBump,
      bumpScale: 0.044,
      flatShading: faceted,
      envMap,
      envMapIntensity: 0.28,
    });
    const stripeMat = new THREE.MeshPhysicalMaterial({
      color: 0x93c5fd,
      roughness: 0.9,
      sheen: 0.22,
      bumpMap: textures.knitBump,
      bumpScale: 0.034,
    });
    materials.push(scarfMat, stripeMat);

    const wrapLowerGeo = createWaistLoopGeometry(THREE, lowerWaistRx + 0.018, lowerWaistRz + 0.022, 0.072, faceted);
    const wrapUpperGeo = createWaistLoopGeometry(THREE, lowerWaistRx + 0.006, lowerWaistRz + 0.014, 0.062, faceted);

    const tailCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0.03, -0.15, 0.048),
      new THREE.Vector3(0.048, -0.31, 0.038),
    ]);
    const tailGeo = new THREE.TubeGeometry(tailCurve, 14, 0.068, 10, false);
    tailGeo.scale(1.15, 1, 0.42);

    const stripeGeo = new THREE.BoxGeometry(0.15, 0.036, 0.068);
    const tasselGeo = new THREE.CapsuleGeometry(0.012, 0.064, 4, 8);
    geometries.push(wrapLowerGeo, wrapUpperGeo, tailGeo, stripeGeo, tasselGeo);

    const wrapLower = new THREE.Mesh(wrapLowerGeo, scarfMat);
    wrapLower.position.set(0, lowerWaistY - 0.04, 0);
    wrapLower.rotation.z = 0.02;

    const wrapUpper = new THREE.Mesh(wrapUpperGeo, scarfMat);
    wrapUpper.position.set(0, lowerWaistY + 0.035, 0.008);
    wrapUpper.rotation.z = -0.022;

    const tailGroup = new THREE.Group();
    tailGroup.position.set(0.26, lowerWaistY, lowerWaistRz + 0.038);
    tailGroup.rotation.set(-0.04, 0.2, 0.04);

    const tail = new THREE.Mesh(tailGeo, scarfMat);
    const stripe = new THREE.Mesh(stripeGeo, stripeMat);
    stripe.position.set(0.042, -0.25, 0.04);
    tailGroup.add(tail, stripe);

    for (let i = -2; i <= 2; i += 1) {
      const tassel = new THREE.Mesh(tasselGeo, i % 2 === 0 ? stripeMat : scarfMat);
      tassel.position.set(0.048 + i * 0.03, -0.34, 0.038 + Math.abs(i) * 0.004);
      tassel.rotation.z = i * 0.05;
      tailGroup.add(tassel);
    }

    target.add(wrapLower, wrapUpper, tailGroup);
    return;
  }

  if (outfit === 'hoodie') {
    const collarMat = new THREE.MeshPhysicalMaterial({
      color: 0x334155,
      roughness: 0.88,
      sheen: 0.34,
      bumpMap: textures.feltBump,
      bumpScale: 0.022,
      flatShading: faceted,
    });
    const cordMat = new THREE.MeshStandardMaterial({
      color: 0xf8fafc,
      roughness: 0.65,
    });
    const agletMat = new THREE.MeshStandardMaterial({
      color: 0xcbd5e1,
      roughness: 0.22,
      metalness: 0.88,
    });
    materials.push(collarMat, cordMat, agletMat);

    const collarGeo = createWaistLoopGeometry(THREE, lowerWaistRx + 0.045, lowerWaistRz + 0.045, 0.1, faceted);
    const cordGeo = new THREE.CapsuleGeometry(0.018, 0.2, 6, 10);
    const agletGeo = new THREE.CylinderGeometry(0.02, 0.02, 0.042, 8);
    geometries.push(collarGeo, cordGeo, agletGeo);

    const collar = new THREE.Mesh(collarGeo, collarMat);
    collar.position.set(0, lowerWaistY - 0.04, 0.0);
    target.add(collar);
    for (const side of [-1, 1] as const) {
      const cord = new THREE.Mesh(cordGeo, cordMat);
      cord.position.set(side * 0.14, lowerWaistY - 0.17, lowerWaistRz + 0.08);
      cord.rotation.x = -0.12;
      const aglet = new THREE.Mesh(agletGeo, agletMat);
      aglet.position.set(side * 0.14, lowerWaistY - 0.28, lowerWaistRz + 0.095);
      target.add(cord, aglet);
    }
    return;
  }

  if (outfit === 'suit_tie') {
    const shirtMat = new THREE.MeshStandardMaterial({
      color: 0xf8fafc,
      roughness: 0.45,
      bumpMap: textures.microGrainBump,
      bumpScale: 0.006,
    });
    const tieMat = new THREE.MeshPhysicalMaterial({
      color: 0xb91c1c,
      roughness: 0.28,
      metalness: 0.12,
      sheen: 0.4,
      sheenColor: new THREE.Color(0xf87171),
      envMap,
      envMapIntensity: 0.9,
    });
    materials.push(shirtMat, tieMat);

    const collarGeo = new THREE.ConeGeometry(0.16, 0.2, 3);
    const knotGeo = new THREE.CylinderGeometry(0.062, 0.048, 0.088, 6);
    const bladeGeo = new THREE.ConeGeometry(0.084, 0.34, 4);
    geometries.push(collarGeo, knotGeo, bladeGeo);

    for (const side of [-1, 1] as const) {
      const lapel = new THREE.Mesh(collarGeo, shirtMat);
      lapel.position.set(side * 0.15, lowerWaistY + 0.03, chestFrontZ);
      lapel.rotation.set(0.22, side * -0.22, side * 0.95);
      target.add(lapel);
    }
    const knot = new THREE.Mesh(knotGeo, tieMat);
    knot.position.set(0, lowerWaistY + 0.01, chestFrontZ + 0.032);
    const blade = new THREE.Mesh(bladeGeo, tieMat);
    blade.position.set(0, lowerWaistY - 0.16, chestFrontZ + 0.022);
    blade.rotation.x = Math.PI;
    target.add(knot, blade);
    return;
  }

  if (outfit === 'collar_tie') {
    const bowMat = new THREE.MeshPhysicalMaterial({
      color: 0x7e22ce,
      roughness: 0.34,
      metalness: 0.08,
      sheen: 0.45,
      sheenColor: new THREE.Color(0xd8b4fe),
      envMap,
      envMapIntensity: 0.85,
    });
    materials.push(bowMat);

    const wingGeo = new THREE.ConeGeometry(0.115, 0.2, 6);
    const centerGeo = new THREE.SphereGeometry(0.058, 14, 10);
    geometries.push(wingGeo, centerGeo);

    const center = new THREE.Mesh(centerGeo, bowMat);
    center.position.set(0, lowerWaistY + 0.02, chestFrontZ + 0.015);
    target.add(center);
    for (const side of [-1, 1] as const) {
      const wing = new THREE.Mesh(wingGeo, bowMat);
      wing.position.set(side * 0.115, lowerWaistY + 0.02, chestFrontZ + 0.005);
      wing.rotation.z = side * (Math.PI / 2);
      wing.scale.set(0.85, 1, 0.55);
      target.add(wing);
    }
  }
}
