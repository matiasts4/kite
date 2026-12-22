import type * as THREE_NS from 'three';
import { buildStudioAccessories } from './studioAccessories';
import { buildStudioFace } from './studioFace';
import type { ThreeModule } from './studioMaterials';
import type { StudioBot3DConfig, StudioBotEmotion } from './types';

export interface FaceAndAccessoriesRig {
  faceGroup: THREE_NS.Group;
  eyesGroup: THREE_NS.Group;
  gazeTargets: THREE_NS.Object3D[];
  accessoriesGroup: THREE_NS.Group;
  dispose: () => void;
}

export function buildFaceAndAccessories(
  THREE: ThreeModule,
  renderer: THREE_NS.WebGLRenderer,
  config: StudioBot3DConfig,
  emotion: StudioBotEmotion,
  envMap: THREE_NS.Texture
): FaceAndAccessoriesRig {
  const face = buildStudioFace(THREE, config, emotion, envMap);
  const acc = buildStudioAccessories(THREE, renderer, config, envMap);
  return {
    faceGroup: face.faceGroup,
    eyesGroup: face.eyesGroup,
    gazeTargets: face.gazeTargets,
    accessoriesGroup: acc.accessoriesGroup,
    dispose: () => {
      face.dispose();
      acc.dispose();
    },
  };
}
