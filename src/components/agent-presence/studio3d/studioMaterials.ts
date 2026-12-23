import type * as THREE_NS from 'three';
import {
  disposeCachedProceduralTextures,
  getOrCreateProceduralTextures,
  type ThreeModule,
} from './studioProceduralTextures';
import type { StudioBot3DConfig, StudioBotMaterial } from './types';

export type { ThreeModule };

export interface BodyMaterialBundle {
  primary: THREE_NS.Material;
  accent: THREE_NS.Material;
  feet: THREE_NS.Material;
  crystalCore?: THREE_NS.Material;
  furStrandMap: THREE_NS.Texture;
  setColor: (colorHex: string) => void;
  dispose: () => void;
}

const envMapCache = new WeakMap<THREE_NS.WebGLRenderer, THREE_NS.Texture>();

/**
 * Generates an offline high-contrast studio cyclorama PMREM environment map.
 * Dark floor/horizon contrast paired with arched HDR softboxes gives liquid chrome,
 * cut crystal, jelly, and vinyl collectible finishes realistic lightroom reflections.
 */
export function getOrCreateStudioEnvMap(
  THREE: ThreeModule,
  renderer: THREE_NS.WebGLRenderer
): THREE_NS.Texture {
  const existing = envMapCache.get(renderer);
  if (existing) return existing;

  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();

  const envScene = new THREE.Scene();
  envScene.background = new THREE.Color(0x090b10);

  // Enclosing dark studio cyclorama gradient dome for crisp chrome/crystal horizon separation
  const domeGeo = new THREE.SphereGeometry(14, 24, 16);
  const posAttr = domeGeo.attributes.position;
  const colors = new Float32Array(posAttr.count * 3);
  const cFloor = new THREE.Color(0x05070b);
  const cHorizon = new THREE.Color(0x1e2638);
  const cSky = new THREE.Color(0x0b0f19);
  const tmp = new THREE.Color();

  for (let i = 0; i < posAttr.count; i += 1) {
    const ny = posAttr.getY(i) / 14;
    if (ny < 0) {
      tmp.copy(cHorizon).lerp(cFloor, Math.min(1, -ny * 2.2));
    } else {
      tmp.copy(cHorizon).lerp(cSky, Math.min(1, Math.pow(ny, 0.7)));
    }
    colors[i * 3] = tmp.r;
    colors[i * 3 + 1] = tmp.g;
    colors[i * 3 + 2] = tmp.b;
  }
  domeGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  const domeMat = new THREE.MeshBasicMaterial({
    vertexColors: true,
    side: THREE.BackSide,
  });
  envScene.add(new THREE.Mesh(domeGeo, domeMat));

  const panelGeo = new THREE.PlaneGeometry(1, 1);
  const mats: THREE_NS.Material[] = [domeMat];

  const addSoftbox = (
    hex: number,
    intensity: number,
    pos: [number, number, number],
    scale: [number, number, number],
    lookAt: [number, number, number] = [0, 0, 0]
  ) => {
    const mat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(hex).multiplyScalar(intensity),
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(panelGeo, mat);
    mesh.position.set(pos[0], pos[1], pos[2]);
    mesh.scale.set(scale[0], scale[1], scale[2]);
    mesh.lookAt(lookAt[0], lookAt[1], lookAt[2]);
    envScene.add(mesh);
    mats.push(mat);
  };

  // Focused studio softbox strips (tight ribbons create jewel/chrome speculars without bleaching foreheads)
  addSoftbox(0xfffdf8, 4.2, [0.4, 6.8, 1.6], [5.2, 2.1, 1]);
  // Right warm key vertical strip
  addSoftbox(0xfff1dc, 2.8, [6.2, 2.2, 3.6], [2.1, 4.8, 1]);
  // Left cool studio fill strip
  addSoftbox(0xdaf0ff, 2.9, [-6.4, 2.0, 2.4], [2.0, 4.8, 1]);
  // Crisp rear rim studio bar
  addSoftbox(0xe0f2fe, 3.4, [-1.4, 3.8, -6.2], [5.8, 1.5, 1]);
  // Tight pure-white specular catchlight kicker for crisp jewel/chrome/glasses glints
  addSoftbox(0xffffff, 8.5, [2.4, 4.4, 5.2], [0.95, 0.95, 1]);
  // Subtle lower cool bounce strip so undersides keep form
  addSoftbox(0x1e293b, 0.65, [0, -6.0, 1.0], [7.0, 3.2, 1]);

  const rt = pmrem.fromScene(envScene, 0.035);
  const texture = rt.texture;
  envMapCache.set(renderer, texture);

  domeGeo.dispose();
  panelGeo.dispose();
  for (const m of mats) m.dispose();
  pmrem.dispose();

  return texture;
}

export function disposeCachedStudioEnvMap(renderer: THREE_NS.WebGLRenderer): void {
  const existing = envMapCache.get(renderer);
  if (existing) {
    existing.dispose();
    envMapCache.delete(renderer);
  }
  disposeCachedProceduralTextures(renderer);
}

function makeColorVariants(THREE: ThreeModule, hex: string) {
  const base = new THREE.Color(hex);
  const hsl = { h: 0, s: 0, l: 0 };
  base.getHSL(hsl);

  const light = new THREE.Color().setHSL(
    hsl.h,
    Math.min(1, hsl.s * 0.9),
    Math.min(0.94, hsl.l + 0.18)
  );
  const deep = new THREE.Color().setHSL(
    hsl.h,
    Math.min(1, hsl.s * 1.12),
    Math.max(0.06, hsl.l * 0.54)
  );
  const vibrant = new THREE.Color().setHSL(
    hsl.h,
    Math.min(1, Math.max(hsl.s * 1.2, 0.45)),
    Math.min(0.62, Math.max(0.28, hsl.l * 0.92))
  );
  const accent = new THREE.Color().setHSL(
    (hsl.h + 0.04) % 1,
    Math.min(1, hsl.s * 1.08),
    Math.min(0.86, hsl.l + 0.12)
  );

  return { base, light, deep, vibrant, accent };
}

export function createBodyMaterialBundle(
  THREE: ThreeModule,
  renderer: THREE_NS.WebGLRenderer,
  config: StudioBot3DConfig,
  envMap: THREE_NS.Texture
): BodyMaterialBundle {
  const { base, light, deep, vibrant, accent } = makeColorVariants(THREE, config.color);
  const textures = getOrCreateProceduralTextures(THREE, renderer);
  const materialKind: StudioBotMaterial = config.material;
  let crystalCore: THREE_NS.Material | undefined;
  let primary: THREE_NS.Material;

  switch (materialKind) {
    case 'flat': {
      // Signature CLOVER-POD velvety soft-touch matte silicone with delicate warm rim sheen
      primary = new THREE.MeshPhysicalMaterial({
        color: base,
        roughness: 0.78,
        metalness: 0.0,
        sheen: 0.52,
        sheenRoughness: 0.58,
        sheenColor: light,
        bumpMap: textures.microGrainBump,
        bumpScale: 0.006,
        envMap,
        envMapIntensity: 0.52,
      });
      break;
    }

    case 'plush': {
      // Deep velvet undercoat core beneath the 18-shell GLSL fur shader
      primary = new THREE.MeshPhysicalMaterial({
        color: base.clone().lerp(deep, 0.34),
        roughness: 0.96,
        metalness: 0.0,
        sheen: 0.85,
        sheenRoughness: 0.65,
        sheenColor: light,
        bumpMap: textures.feltBump,
        bumpScale: 0.024,
        envMap,
        envMapIntensity: 0.32,
      });
      break;
    }

    case 'crystal': {
      // Optical cut glass / jewel with deep saturated color core & razor studio specular ribbons
      primary = new THREE.MeshPhysicalMaterial({
        color: vibrant.clone().lerp(deep, 0.22),
        roughness: 0.03,
        metalness: 0.08,
        transmission: 0.68,
        ior: 1.62,
        thickness: 2.1,
        attenuationColor: deep.clone().lerp(vibrant, 0.45),
        attenuationDistance: 0.72,
        clearcoat: 1.0,
        clearcoatRoughness: 0.02,
        iridescence: 0.55,
        iridescenceIOR: 1.42,
        reflectivity: 1.0,
        envMap,
        envMapIntensity: 2.1,
        transparent: true,
        opacity: 0.94,
      });
      crystalCore = new THREE.MeshPhysicalMaterial({
        color: vibrant,
        emissive: deep.clone().lerp(vibrant, 0.55),
        emissiveIntensity: 0.45,
        roughness: 0.1,
        metalness: 0.32,
        flatShading: true,
        transparent: true,
        opacity: 0.52,
        envMap,
        envMapIntensity: 1.8,
      });
      break;
    }

    case 'jelly': {
      // Placeholder fallback material (Jelly body renders through dedicated layered optical studioJelly.ts rig)
      primary = new THREE.MeshPhysicalMaterial({
        color: base.clone().lerp(light, 0.14),
        roughness: 0.08,
        metalness: 0.0,
        clearcoat: 1.0,
        clearcoatRoughness: 0.04,
        envMap,
        envMapIntensity: 1.75,
        transparent: true,
        opacity: 0.56,
        depthWrite: false,
      });
      break;
    }

    case 'metal': {
      // Brushed satin anodized champagne-titanium sculpture catching soft architectural highlights
      primary = new THREE.MeshPhysicalMaterial({
        color: base.clone().lerp(new THREE.Color(0xe6dfd4), 0.34),
        metalness: 0.94,
        roughness: 0.16,
        clearcoat: 0.34,
        clearcoatRoughness: 0.12,
        bumpMap: textures.brushedMetalBump,
        bumpScale: 0.008,
        envMap,
        envMapIntensity: 2.1,
      });
      break;
    }

    case 'pixel': {
      // White base so InstancedMesh per-voxel instanceColor carries exact calibrated hex
      primary = new THREE.MeshPhysicalMaterial({
        color: 0xffffff,
        roughness: 0.28,
        metalness: 0.04,
        clearcoat: 0.55,
        clearcoatRoughness: 0.14,
        envMap,
        envMapIntensity: 1.05,
      });
      break;
    }

    case 'lowpoly': {
      // Bold designer faceted geometric sculpture with crisp specular planes
      primary = new THREE.MeshPhysicalMaterial({
        color: base,
        roughness: 0.26,
        metalness: 0.16,
        flatShading: true,
        clearcoat: 0.42,
        clearcoatRoughness: 0.14,
        envMap,
        envMapIntensity: 1.45,
      });
      break;
    }

    case 'plastic':
    default: {
      // Collectible satin-gloss designer vinyl figurine
      primary = new THREE.MeshPhysicalMaterial({
        color: base,
        roughness: 0.16,
        metalness: 0.02,
        clearcoat: 1.0,
        clearcoatRoughness: 0.065,
        reflectivity: 0.95,
        envMap,
        envMapIntensity: 1.35,
      });
      break;
    }
  }

  const accentMat = new THREE.MeshPhysicalMaterial({
    color: accent,
    roughness: materialKind === 'metal' ? 0.14 : materialKind === 'plush' ? 0.88 : 0.22,
    metalness: materialKind === 'metal' ? 0.94 : 0.14,
    clearcoat: materialKind === 'plush' ? 0 : 0.75,
    flatShading: materialKind === 'lowpoly',
    envMap,
    envMapIntensity: materialKind === 'metal' ? 2.0 : 1.05,
  });

  // Signature refined matte dark-slate tucked pill feet harmonized subtly with the body hue
  const slateFeetColor = new THREE.Color(0x232836).lerp(deep, materialKind === 'metal' ? 0.32 : 0.14);
  const feetMat = new THREE.MeshPhysicalMaterial({
    color: slateFeetColor,
    roughness: materialKind === 'metal' ? 0.2 : 0.44,
    metalness: materialKind === 'metal' ? 0.88 : 0.06,
    clearcoat: materialKind === 'metal' ? 0.3 : 0.18,
    clearcoatRoughness: 0.35,
    flatShading: materialKind === 'lowpoly',
    envMap,
    envMapIntensity: materialKind === 'metal' ? 1.7 : 0.72,
  });

  const setColor = (colorHex: string) => {
    const next = makeColorVariants(THREE, colorHex);
    const prim = primary as THREE_NS.MeshPhysicalMaterial;

    switch (materialKind) {
      case 'flat':
        prim.color.copy(next.base);
        prim.sheenColor?.copy(next.light);
        break;
      case 'plush':
        prim.color.copy(next.base).lerp(next.deep, 0.34);
        prim.sheenColor?.copy(next.light);
        break;
      case 'crystal':
        prim.color.copy(next.vibrant).lerp(next.deep, 0.22);
        prim.attenuationColor?.copy(next.deep).lerp(next.vibrant, 0.45);
        if (crystalCore) {
          const core = crystalCore as THREE_NS.MeshPhysicalMaterial;
          core.color.copy(next.vibrant);
          core.emissive.copy(next.deep).lerp(next.vibrant, 0.55);
        }
        break;
      case 'metal':
        prim.color.copy(next.base).lerp(new THREE.Color(0xe6dfd4), 0.34);
        break;
      case 'pixel':
        break;
      default:
        prim.color.copy(next.base);
        break;
    }

    accentMat.color.copy(next.accent);
    feetMat.color
      .setHex(0x232836)
      .lerp(next.deep, materialKind === 'metal' ? 0.32 : 0.14);
  };

  const dispose = () => {
    primary.dispose();
    accentMat.dispose();
    feetMat.dispose();
    crystalCore?.dispose();
  };

  return {
    primary,
    accent: accentMat,
    feet: feetMat,
    crystalCore,
    get furStrandMap() {
      return textures.furStrandMap;
    },
    setColor,
    dispose,
  };
}
