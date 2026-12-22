import type * as THREE_NS from 'three';
import {
  evaluatePodFrontZ,
  evaluatePodSurface,
  hasFullCoverageHat,
} from './kitePodGeometry';
import type { ThreeModule } from './studioMaterials';
import {
  resolveFeatureInkColor,
  type StudioBot3DConfig,
  type StudioBotEmotion,
} from './types';

export interface FaceRig {
  faceGroup: THREE_NS.Group;
  eyesGroup: THREE_NS.Group;
  gazeTargets: THREE_NS.Object3D[];
  dispose: () => void;
}

function addRoundedCurveTube(
  THREE: ThreeModule,
  points: THREE_NS.Vector3[],
  radius: number,
  segments: number,
  material: THREE_NS.Material,
  target: THREE_NS.Group,
  geometries: THREE_NS.BufferGeometry[]
): void {
  const curve = new THREE.CatmullRomCurve3(points);
  const tubeGeo = new THREE.TubeGeometry(curve, segments, radius, 10, false);
  const capGeo = new THREE.SphereGeometry(radius, 10, 8);
  geometries.push(tubeGeo, capGeo);

  const tube = new THREE.Mesh(tubeGeo, material);
  tube.castShadow = true;
  target.add(tube);

  const startCap = new THREE.Mesh(capGeo, material);
  startCap.position.copy(points[0]);
  const endCap = new THREE.Mesh(capGeo, material);
  endCap.position.copy(points[points.length - 1]);
  target.add(startCap, endCap);
}

export function buildStudioFace(
  THREE: ThreeModule,
  config: StudioBot3DConfig,
  emotion: StudioBotEmotion,
  envMap: THREE_NS.Texture
): FaceRig {
  const faceGroup = new THREE.Group();
  const eyesGroup = new THREE.Group();
  const gazeTargets: THREE_NS.Object3D[] = [];
  faceGroup.add(eyesGroup);

  const geometries: THREE_NS.BufferGeometry[] = [];
  const materials: THREE_NS.Material[] = [];
  const faceted = config.material === 'lowpoly';
  const hatCovered = hasFullCoverageHat(config.accessories.hat);

  // Push features cleanly forward on plush velvet & stepped voxels so glossy eyes pop crisply
  const surfaceOffset =
    config.material === 'plush'
      ? 0.048
      : config.material === 'pixel'
        ? 0.056
        : 0.015;

  const frontZ = (x: number, y: number, extra = 0) =>
    evaluatePodFrontZ(x, y, config.appendage, hatCovered) + surfaceOffset + extra;

  const inkHex = resolveFeatureInkColor(config.color, config.featureInk);
  const inkMat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(inkHex),
    roughness: 0.08,
    metalness: 0.06,
    clearcoat: 1.0,
    clearcoatRoughness: 0.04,
    envMap,
    envMapIntensity: 1.55,
  });
  const matteInkMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(inkHex),
    roughness: 0.32,
    metalness: 0.04,
    envMap,
    envMapIntensity: 0.65,
  });
  const catchlightMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  const softCatchlightMat = new THREE.MeshBasicMaterial({
    color: 0xe0f2fe,
    transparent: true,
    opacity: 0.72,
  });
  const blushMat = new THREE.MeshStandardMaterial({
    color: 0xff7b9c,
    roughness: 0.82,
    metalness: 0,
    transparent: true,
    opacity: 0.44,
  });
  materials.push(inkMat, matteInkMat, catchlightMat, softCatchlightMat, blushMat);

  // Eyes positioned gently near CLOVER-POD center for iconic Kindchenschema warmth
  const effectiveEyeShape =
    emotion === 'happy' && config.eyes.shape !== 'visor' ? 'happy' : config.eyes.shape;
  const eyeScale = config.eyes.size * (emotion === 'alert' ? 1.12 : 1);
  const eyeSpacing = 0.295 * config.eyes.spacing;
  const eyeY = 0.03;
  const tiltRad = (config.eyes.tilt * Math.PI) / 180;

  if (effectiveEyeShape === 'visor') {
    const visorCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-0.6 * config.eyes.spacing, eyeY, frontZ(-0.6, eyeY, 0.018)),
      new THREE.Vector3(-0.26, eyeY, frontZ(-0.26, eyeY, 0.028)),
      new THREE.Vector3(0.26, eyeY, frontZ(0.26, eyeY, 0.028)),
      new THREE.Vector3(0.6 * config.eyes.spacing, eyeY, frontZ(0.6, eyeY, 0.018)),
    ]);
    const visorGeo = new THREE.TubeGeometry(
      visorCurve,
      faceted ? 10 : 28,
      0.132 * eyeScale,
      faceted ? 6 : 16,
      false
    );
    geometries.push(visorGeo);
    const visorMat = new THREE.MeshPhysicalMaterial({
      color: 0x090d16,
      roughness: 0.06,
      metalness: 0.22,
      clearcoat: 1.0,
      clearcoatRoughness: 0.04,
      envMap,
      envMapIntensity: 2.0,
    });
    materials.push(visorMat);
    const visorMesh = new THREE.Mesh(visorGeo, visorMat);
    visorMesh.castShadow = true;
    eyesGroup.add(visorMesh);

    const glowMat = new THREE.MeshBasicMaterial({
      color: emotion === 'error' ? 0xf87171 : emotion === 'alert' ? 0xfbbf24 : 0x38bdf8,
    });
    materials.push(glowMat);
    const dotGeo = new THREE.CapsuleGeometry(0.036 * eyeScale, 0.045 * eyeScale, 6, 10);
    geometries.push(dotGeo);
    for (const side of [-1, 1] as const) {
      const ex = side * 0.27 * config.eyes.spacing;
      const dotHolder = new THREE.Group();
      dotHolder.position.set(ex, eyeY, frontZ(ex, eyeY, 0.148 * eyeScale));
      const dot = new THREE.Mesh(dotGeo, glowMat);
      dotHolder.add(dot);
      eyesGroup.add(dotHolder);
      gazeTargets.push(dotHolder);
    }
  } else {
    const zAxis = new THREE.Vector3(0, 0, 1);
    for (const side of [-1, 1] as const) {
      const ex = side * eyeSpacing;
      const surf = evaluatePodSurface(ex, eyeY, config.appendage, hatCovered);
      const holder = new THREE.Group();
      holder.position.set(
        surf.position[0] + surf.normal[0] * surfaceOffset,
        surf.position[1] + surf.normal[1] * surfaceOffset,
        surf.position[2] + surf.normal[2] * surfaceOffset
      );

      // Align eye holder naturally with local sculpted face normal
      const nVec = new THREE.Vector3(surf.normal[0], surf.normal[1], surf.normal[2]).normalize();
      holder.quaternion.setFromUnitVectors(zAxis, nVec);

      const emoTilt =
        emotion === 'working'
          ? side * -0.14
          : emotion === 'error'
            ? side * 0.24
            : 0;
      holder.rotateZ(side * tiltRad + emoTilt);

      const pupilGroup = new THREE.Group();
      holder.add(pupilGroup);
      gazeTargets.push(pupilGroup);

      if (effectiveEyeShape === 'happy') {
        addRoundedCurveTube(
          THREE,
          [
            new THREE.Vector3(-0.105 * eyeScale, -0.028 * eyeScale, 0.015),
            new THREE.Vector3(0, 0.062 * eyeScale, 0.036),
            new THREE.Vector3(0.105 * eyeScale, -0.028 * eyeScale, 0.015),
          ],
          0.028 * eyeScale,
          16,
          inkMat,
          pupilGroup,
          geometries
        );
      } else if (emotion === 'error') {
        const barGeo = new THREE.CapsuleGeometry(0.024 * eyeScale, 0.135 * eyeScale, 6, 10);
        geometries.push(barGeo);
        const a = new THREE.Mesh(barGeo, inkMat);
        a.rotation.z = Math.PI / 4;
        const b = new THREE.Mesh(barGeo, inkMat);
        b.rotation.z = -Math.PI / 4;
        pupilGroup.add(a, b);
      } else {
        const isOval = effectiveEyeShape === 'oval';
        const isSlim = effectiveEyeShape === 'slim';
        const curiousBoost = emotion === 'curious' && side === 1 ? 1.14 : 1;
        const s = eyeScale * curiousBoost;
        const eyeGeo = new THREE.SphereGeometry(0.106 * s, faceted ? 10 : 28, faceted ? 8 : 20);
        eyeGeo.scale(
          isSlim ? 0.68 : isOval ? 0.82 : 1.0,
          isSlim ? 1.24 : isOval ? 1.32 : 1.0,
          0.56
        );
        geometries.push(eyeGeo);
        const eyeMesh = new THREE.Mesh(eyeGeo, inkMat);
        eyeMesh.castShadow = true;
        pupilGroup.add(eyeMesh);

        // Dual studio catchlights (crisp primary gleam + subtle secondary bounce dot)
        const hlMainGeo = new THREE.SphereGeometry(0.031 * s, 12, 10);
        const hlSubGeo = new THREE.SphereGeometry(0.015 * s, 10, 8);
        geometries.push(hlMainGeo, hlSubGeo);

        const hlMain = new THREE.Mesh(hlMainGeo, catchlightMat);
        hlMain.position.set(0.032 * s, 0.044 * s, 0.056 * s);

        const hlSub = new THREE.Mesh(hlSubGeo, softCatchlightMat);
        hlSub.position.set(-0.028 * s, -0.036 * s, 0.056 * s);

        pupilGroup.add(hlMain, hlSub);
      }
      eyesGroup.add(holder);
    }
  }

  // Nose
  if (config.face.nose !== 'none') {
    const ny = -0.055;
    const nz = frontZ(0, ny, 0.022);
    if (config.face.nose === 'button') {
      const noseGeo = new THREE.SphereGeometry(0.048, 16, 12);
      noseGeo.scale(1.28, 0.82, 0.72);
      geometries.push(noseGeo);
      const nose = new THREE.Mesh(noseGeo, inkMat);
      nose.position.set(0, ny, nz);
      faceGroup.add(nose);
    } else {
      const triGeo = new THREE.ConeGeometry(0.054, 0.082, 3);
      geometries.push(triGeo);
      const nose = new THREE.Mesh(triGeo, inkMat);
      nose.position.set(0, ny, nz);
      nose.rotation.x = Math.PI;
      faceGroup.add(nose);
    }
  }

  // Mouth (smoothly curved with rounded ink end-caps)
  const effectiveMouth =
    emotion === 'error'
      ? 'straight'
      : emotion === 'happy' && config.face.mouth === 'none'
        ? 'smile'
        : config.face.mouth;

  if (effectiveMouth !== 'none') {
    const mw = 0.104 * config.face.mouthWidth;
    const my = -0.075 + config.face.mouthHeight * 0.22;
    const mouthPoints: THREE_NS.Vector3[] = [];
    if (effectiveMouth === 'smile') {
      const dip = emotion === 'happy' ? -0.062 : -0.038;
      mouthPoints.push(
        new THREE.Vector3(-mw, my + 0.018, frontZ(-mw, my + 0.018, 0.013)),
        new THREE.Vector3(0, my + dip, frontZ(0, my + dip, 0.017)),
        new THREE.Vector3(mw, my + 0.018, frontZ(mw, my + 0.018, 0.013))
      );
    } else if (effectiveMouth === 'cat') {
      mouthPoints.push(
        new THREE.Vector3(-mw * 1.15, my + 0.012, frontZ(-mw * 1.15, my, 0.012)),
        new THREE.Vector3(-mw * 0.45, my - 0.04, frontZ(-mw * 0.45, my - 0.04, 0.017)),
        new THREE.Vector3(0, my + 0.016, frontZ(0, my + 0.016, 0.019)),
        new THREE.Vector3(mw * 0.45, my - 0.04, frontZ(mw * 0.45, my - 0.04, 0.017)),
        new THREE.Vector3(mw * 1.15, my + 0.012, frontZ(mw * 1.15, my, 0.012))
      );
    } else {
      const curveLift = emotion === 'error' ? 0.03 : 0;
      mouthPoints.push(
        new THREE.Vector3(-mw * 0.85, my - curveLift * 0.5, frontZ(-mw * 0.85, my, 0.013)),
        new THREE.Vector3(0, my + curveLift, frontZ(0, my, 0.017)),
        new THREE.Vector3(mw * 0.85, my - curveLift * 0.5, frontZ(mw * 0.85, my, 0.013))
      );
    }
    addRoundedCurveTube(THREE, mouthPoints, 0.017, 20, matteInkMat, faceGroup, geometries);
  }

  // Cheeks
  if (config.face.cheeks === 'blush') {
    const padGeo = new THREE.SphereGeometry(0.095, 16, 12);
    padGeo.scale(1.32, 0.66, 0.22);
    geometries.push(padGeo);
    for (const side of [-1, 1] as const) {
      const cx = side * 0.48;
      const cy = -0.11;
      const surf = evaluatePodSurface(cx, cy, config.appendage, hatCovered);
      const pad = new THREE.Mesh(padGeo, blushMat);
      pad.position.set(
        surf.position[0] + surf.normal[0] * (surfaceOffset - 0.004),
        surf.position[1] + surf.normal[1] * (surfaceOffset - 0.004),
        surf.position[2] + surf.normal[2] * (surfaceOffset - 0.004)
      );
      pad.rotation.y = side * 0.34;
      faceGroup.add(pad);
    }
  } else if (config.face.cheeks === 'whiskers') {
    for (const side of [-1, 1] as const) {
      for (const row of [-1, 1] as const) {
        const y0 = -0.075 + row * 0.055;
        const x0 = side * 0.44;
        const x1 = side * 0.72;
        const y1 = y0 + row * 0.036;
        addRoundedCurveTube(
          THREE,
          [
            new THREE.Vector3(x0, y0, frontZ(x0, y0, 0.012)),
            new THREE.Vector3((x0 + x1) * 0.5, (y0 + y1) * 0.5, frontZ((x0 + x1) * 0.5, y0, 0.02)),
            new THREE.Vector3(x1, y1, frontZ(x1, y1, 0.014)),
          ],
          0.013,
          10,
          matteInkMat,
          faceGroup,
          geometries
        );
      }
    }
  } else if (config.face.cheeks === 'vents') {
    const slotGeo = new THREE.CapsuleGeometry(0.012, 0.095, 4, 8);
    slotGeo.rotateZ(Math.PI / 2);
    geometries.push(slotGeo);
    for (const side of [-1, 1] as const) {
      const cx = side * 0.54;
      for (const row of [-0.048, 0, 0.048]) {
        const cy = -0.08 + row;
        const slot = new THREE.Mesh(slotGeo, matteInkMat);
        slot.position.set(cx, cy, frontZ(cx, cy, 0.008));
        slot.rotation.y = side * 0.38;
        faceGroup.add(slot);
      }
    }
  }

  return {
    faceGroup,
    eyesGroup,
    gazeTargets,
    dispose: () => {
      for (const g of geometries) g.dispose();
      for (const m of materials) m.dispose();
    },
  };
}
