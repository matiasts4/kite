import type * as THREE_NS from 'three';
import { buildKitePodBody } from './kitePodGeometry';
import type { PlushFurRig } from './studioFur';
import type { JellyRig } from './studioJelly';
import { buildFaceAndAccessories } from './studioFaceAndAccessories';
import {
  createBodyMaterialBundle,
  getOrCreateStudioEnvMap,
  type ThreeModule,
} from './studioMaterials';
import { getOrCreateProceduralTextures } from './studioProceduralTextures';
import { computeCloverPodSockets } from './studioSockets';
import type { StudioBot3DConfig, StudioBotEmotion } from './types';

export type { ThreeModule };

let cachedThreePromise: Promise<ThreeModule> | null = null;

export function loadThreeModule(): Promise<ThreeModule> {
  if (!cachedThreePromise) {
    cachedThreePromise = import('three');
  }
  return cachedThreePromise;
}

export interface AssembledBotRig {
  root: THREE_NS.Group;
  bodyGroup: THREE_NS.Group;
  eyesGroup: THREE_NS.Group;
  gazeTargets: THREE_NS.Object3D[];
  accessoriesGroup: THREE_NS.Group;
  contactShadow: THREE_NS.Mesh;
  furRig: PlushFurRig | null;
  jellyRig: JellyRig | null;
  setColor: (colorHex: string) => void;
  dispose: () => void;
}

export function configureStudioRenderer(
  THREE: ThreeModule,
  renderer: THREE_NS.WebGLRenderer
): void {
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.AgXToneMapping ?? THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.06;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
}

export function createStudioLighting(THREE: ThreeModule, scene: THREE_NS.Scene): void {
  // Balanced hemisphere bounce keeps shadowed contours deep and sculptural
  const hemi = new THREE.HemisphereLight(0xf8fafc, 0x0f172a, 0.74);
  scene.add(hemi);

  // Soft warm key light casting real PCF shadows from hats, glasses & scarves onto the face/body
  const key = new THREE.DirectionalLight(0xfff9f0, 1.9);
  key.position.set(2.8, 4.4, 3.8);
  key.castShadow = true;
  key.shadow.mapSize.set(512, 512);
  key.shadow.camera.near = 0.5;
  key.shadow.camera.far = 14;
  key.shadow.camera.left = -2.1;
  key.shadow.camera.right = 2.1;
  key.shadow.camera.top = 2.1;
  key.shadow.camera.bottom = -2.1;
  key.shadow.bias = -0.0014;
  key.shadow.normalBias = 0.028;
  key.shadow.radius = 4;
  scene.add(key);

  // Cool side fill for sculpted studio modeling contrast
  const fill = new THREE.DirectionalLight(0xcfe7ff, 0.68);
  fill.position.set(-4.0, 1.4, 2.2);
  scene.add(fill);

  // Crisp studio rim backlight separating silhouettes cleanly from both dark & light backdrops
  const rim = new THREE.DirectionalLight(0xe0f2fe, 1.45);
  rim.position.set(-1.1, 2.9, -4.2);
  scene.add(rim);
}

export function createStudioCamera(THREE: ThreeModule, aspect = 1): THREE_NS.PerspectiveCamera {
  const camera = new THREE.PerspectiveCamera(32, aspect, 0.1, 30);
  camera.position.set(0, 0.18, 5.25);
  camera.lookAt(0, -0.04, 0);
  return camera;
}

export interface AssembleBotRigOptions {
  thumbnailMode?: boolean;
  sharedFaceAndAccessories?: ReturnType<typeof buildFaceAndAccessories>;
}

export function assembleBotRig(
  THREE: ThreeModule,
  renderer: THREE_NS.WebGLRenderer,
  config: StudioBot3DConfig,
  emotion: StudioBotEmotion = 'neutral',
  options?: AssembleBotRigOptions
): AssembledBotRig {
  const envMap = getOrCreateStudioEnvMap(THREE, renderer);
  const textures = getOrCreateProceduralTextures(THREE, renderer);
  const materialBundle = createBodyMaterialBundle(THREE, renderer, config, envMap);
  const pod = buildKitePodBody(THREE, config, materialBundle, Boolean(options?.thumbnailMode));
  const ownsFaceAcc = !options?.sharedFaceAndAccessories;
  const faceAcc =
    options?.sharedFaceAndAccessories ??
    buildFaceAndAccessories(THREE, renderer, config, emotion, envMap);
  const sockets = computeCloverPodSockets(config);

  const root = new THREE.Group();
  root.add(pod.group);
  pod.bodyGroup.add(faceAcc.faceGroup);
  pod.bodyGroup.add(faceAcc.accessoriesGroup);

  // Subtle royal-cobalt studio rim light when the companion is happily celebrating or working
  let moodRim: THREE_NS.PointLight | null = null;
  if (emotion === 'happy' || emotion === 'working') {
    moodRim = new THREE.PointLight(0x60a5fa, emotion === 'happy' ? 1.85 : 1.3, 6.5, 1.6);
    moodRim.position.set(0, 0.45, -1.65);
    root.add(moodRim);
  }

  // Grounded studio contact shadow directly under CLOVER-POD's tucked pill feet
  const shadowGeo = new THREE.PlaneGeometry(2.35, 1.9);
  const shadowMat = new THREE.MeshBasicMaterial({
    map: textures.contactShadow,
    transparent: true,
    opacity: 0.72,
    depthWrite: false,
  });
  const contactShadow = new THREE.Mesh(shadowGeo, shadowMat);
  contactShadow.rotation.x = -Math.PI / 2;
  contactShadow.position.set(0, -1.06, 0.02);
  root.add(contactShadow);

  // Dynamically frame & gently scale tall headwear or headphone arches so nothing clips viewport bounds
  root.scale.setScalar(sockets.rootScale);
  root.position.y = sockets.rootOffsetY;

  const dispose = () => {
    shadowGeo.dispose();
    shadowMat.dispose();
    if (moodRim) root.remove(moodRim);
    if (!ownsFaceAcc) {
      pod.bodyGroup.remove(faceAcc.faceGroup);
      pod.bodyGroup.remove(faceAcc.accessoriesGroup);
    } else {
      faceAcc.dispose();
    }
    pod.dispose();
    materialBundle.dispose();
  };

  const setColor = (colorHex: string) => {
    materialBundle.setColor(colorHex);
    pod.furRig?.setColor(colorHex);
    pod.jellyRig?.setColor(colorHex);
  };

  return {
    root,
    bodyGroup: pod.bodyGroup,
    eyesGroup: faceAcc.eyesGroup,
    gazeTargets: faceAcc.gazeTargets,
    accessoriesGroup: faceAcc.accessoriesGroup,
    contactShadow,
    furRig: pod.furRig,
    jellyRig: pod.jellyRig,
    setColor,
    dispose,
  };
}
