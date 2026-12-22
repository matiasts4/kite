import type * as THREE_NS from 'three';
import type { ThreeModule } from './studioMaterials';

export interface JellyBubbleSpec {
  x: number;
  y: number;
  z: number;
  radius: number;
  phase: number;
}

export interface JellyRig {
  group: THREE_NS.Group;
  update: (elapsed: number, wobble: number) => void;
  setColor: (colorHex: string) => void;
  dispose: () => void;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function buildBubbleSpecs(): readonly JellyBubbleSpec[] {
  // Sparse, organic asymmetric air pockets suspended inside the gelatin volume:
  // varied sizes and natural buoyant clusters with zero artificial 4-corner symmetry.
  const raw: Array<[number, number, number, number, number]> = [
    // Rising cluster drifting up the upper-right flank
    [0.44, 0.48, 0.08, 0.058, 0.4],
    [0.54, 0.34, -0.05, 0.032, 1.8],
    [0.36, 0.36, -0.14, 0.022, 3.1],

    // Delicate mid-high left pocket (smaller & offset from the right cluster)
    [-0.48, 0.32, 0.10, 0.042, 2.3],
    [-0.36, 0.52, -0.09, 0.024, 4.7],

    // Asymmetric lower-left buoyant pair
    [-0.40, -0.36, 0.12, 0.052, 1.1],
    [-0.52, -0.22, -0.06, 0.026, 3.9],

    // Subtle lower-right micro trailing bubbles
    [0.34, -0.44, -0.04, 0.034, 5.2],
    [0.50, -0.30, 0.09, 0.020, 0.9],

    // Deep interior parallax micro-bubbles (read softly through the belly when orbiting)
    [-0.14, 0.40, -0.18, 0.028, 2.8],
    [0.18, -0.28, -0.20, 0.030, 4.2],
    [-0.22, -0.08, -0.24, 0.020, 1.5],
    [0.10, 0.18, -0.22, 0.018, 5.6],
  ];

  return raw.map(([x, y, z, radius, phase]) => ({ x, y, z, radius, phase }));
}

export const JELLY_BUBBLE_SPECS: readonly JellyBubbleSpec[] = buildBubbleSpecs();

const JELLY_SHELL_VERTEX = /* glsl */ `
varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec3 vLocalPos;

void main() {
  vLocalPos = position;
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  vWorldNormal = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

// Back-wall gelatin shell: gives thick optical internal wall depth & edge saturation through translucent center
const JELLY_BACK_FRAGMENT = /* glsl */ `
uniform vec3 uBaseColor;
uniform vec3 uDeepColor;
uniform vec3 uGlowColor;

varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec3 vLocalPos;

void main() {
  vec3 N = normalize(-vWorldNormal);
  vec3 V = normalize(cameraPosition - vWorldPos);
  float ndv = max(dot(N, V), 0.0);
  float fresnel = pow(1.0 - ndv, 2.1);

  float verticalGrad = smoothstep(-0.95, 0.85, vLocalPos.y);
  vec3 col = mix(uDeepColor, uBaseColor, 0.42 + verticalGrad * 0.42);
  col += uGlowColor * (fresnel * 0.58 + 0.14);

  // Subtle rear edge translucency so internal volume glows cleanly on both dark & light themes
  float alpha = mix(0.16, 0.44, fresnel);
  gl_FragColor = vec4(col, alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

// Soft backlit subsurface core: radiates juicy candy luminescence from inside without hard geometry seams
const JELLY_CORE_FRAGMENT = /* glsl */ `
uniform vec3 uGlowColor;
uniform vec3 uBaseColor;

varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec3 vLocalPos;

void main() {
  vec3 N = normalize(vWorldNormal);
  vec3 V = normalize(cameraPosition - vWorldPos);
  float ndv = max(dot(N, V), 0.0);
  // Smooth radial falloff toward zero at the core's edge so no inner outline is ever visible
  float coreMask = pow(ndv, 1.85);
  float topBounce = smoothstep(-0.6, 0.75, vLocalPos.y) * 0.25 + 0.75;
  vec3 col = mix(uBaseColor, uGlowColor, 0.65) * (1.15 * topBounce);
  float alpha = coreMask * 0.34;
  gl_FragColor = vec4(col, alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

// Front wet-gloss translucent gelatin shell: clearer center revealing internal bubbles + rich luminous rim + wet speculars
const JELLY_FRONT_FRAGMENT = /* glsl */ `
uniform vec3 uBaseColor;
uniform vec3 uDeepColor;
uniform vec3 uGlowColor;

varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec3 vLocalPos;

void main() {
  vec3 N = normalize(vWorldNormal);
  vec3 V = normalize(cameraPosition - vWorldPos);
  float ndv = max(dot(N, V), 0.0);

  // Optical Beer-Lambert / Fresnel thickness: see-through belly, thick jewel-saturated curved lobes
  float fresnel = pow(1.0 - ndv, 2.25);
  float rimSharp = pow(1.0 - ndv, 4.2);

  vec3 keyDir = normalize(vec3(2.6, 4.2, 4.0));
  vec3 fillDir = normalize(vec3(-3.8, 1.6, 2.4));
  vec3 rimDir = normalize(vec3(-1.0, 3.0, -4.0));

  vec3 Hkey = normalize(keyDir + V);
  vec3 Hfill = normalize(fillDir + V);
  vec3 Hrim = normalize(rimDir + V);

  // Wrapped subsurface diffuse lighting (gelatin scatters light softly around curves)
  float keyWrap = clamp(dot(N, keyDir) * 0.45 + 0.55, 0.0, 1.0);
  float fillWrap = clamp(dot(N, fillDir) * 0.45 + 0.55, 0.0, 1.0);
  float backScatter = pow(clamp(dot(V, -keyDir) * 0.5 + 0.5, 0.0, 1.0), 2.0) * 0.22;

  // Wet mirror-gloss clearcoat highlights (dual studio softboxes + sharp catchlight kicker)
  float specKeySharp = pow(max(dot(N, Hkey), 0.0), 110.0) * 1.45;
  float specKeyBroad = pow(max(dot(N, Hkey), 0.0), 22.0) * 0.26;
  float specFill = pow(max(dot(N, Hfill), 0.0), 56.0) * 0.48;
  float specRim = pow(max(dot(N, Hrim), 0.0), 28.0) * 0.42;
  float totalSpec = specKeySharp + specKeyBroad + specFill + specRim;

  // Rich candy-tinted body + glowing translucent rim
  float bottomTint = smoothstep(-0.95, 0.35, vLocalPos.y);
  vec3 bodyCol = mix(uDeepColor, uBaseColor, 0.48 + bottomTint * 0.36);
  bodyCol = mix(bodyCol, uGlowColor, fresnel * 0.54 + backScatter);
  bodyCol *= (0.76 + keyWrap * 0.42 + fillWrap * 0.16);

  // Subtle luminous studio reflection sheen along the curved clover lobes
  vec3 rimGlow = mix(uGlowColor, vec3(1.0), 0.42) * (rimSharp * 0.72);
  vec3 specCol = vec3(1.0, 0.995, 0.985) * totalSpec;
  vec3 finalRgb = bodyCol + rimGlow + specCol;

  // Genuine translucency in the center (~0.34) thickening smoothly at curved edges (~0.88),
  // while dielectric wet speculars always gleam crisply on top.
  float bodyAlpha = mix(0.32, 0.88, pow(1.0 - ndv, 1.55));
  float finalAlpha = clamp(bodyAlpha + clamp(totalSpec, 0.0, 1.0) * 0.62, 0.0, 0.97);

  gl_FragColor = vec4(finalRgb, finalAlpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

// Instanced suspended air bubbles with GPU-animated buoyant drift (zero CPU matrix updates per frame)
const BUBBLE_VERTEX = /* glsl */ `
attribute vec3 aBubbleOffset;
attribute float aBubbleRadius;
attribute float aBubblePhase;

uniform float uTime;
uniform float uWobble;

varying vec3 vWorldPos;
varying vec3 vWorldNormal;

void main() {
  float driftY = sin(uTime * 1.15 + aBubblePhase) * 0.015 + uWobble * 0.022;
  float driftX = cos(uTime * 0.85 + aBubblePhase * 1.7) * 0.009;
  vec3 localPos = aBubbleOffset + vec3(driftX, driftY, 0.0) + position * aBubbleRadius;

  vec4 wp = modelMatrix * vec4(localPos, 1.0);
  vWorldPos = wp.xyz;
  vWorldNormal = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const BUBBLE_FRAGMENT = /* glsl */ `
uniform vec3 uGlowColor;

varying vec3 vWorldPos;
varying vec3 vWorldNormal;

void main() {
  vec3 N = normalize(vWorldNormal);
  vec3 V = normalize(cameraPosition - vWorldPos);
  float ndv = max(dot(N, V), 0.0);

  // Subtle refractive air-pocket rim + soft top-right specular catchlight + delicate lower caustic
  float ring = pow(1.0 - ndv, 2.35);
  vec3 keyDir = normalize(vec3(2.8, 4.4, 4.2));
  vec3 H = normalize(keyDir + V);
  float glint = pow(max(dot(N, H), 0.0), 56.0) * 1.45;
  float softSpot = pow(max(dot(N, H), 0.0), 12.0) * 0.22;
  float bottomCaustic = clamp(-N.y * 0.5 + 0.5, 0.0, 1.0) * ring * 0.42;

  vec3 col = mix(uGlowColor, vec3(1.0), 0.52) * (ring * 0.78 + softSpot + bottomCaustic)
    + vec3(1.0) * glint;
  float alpha = clamp(0.08 + ring * 0.52 + clamp(glint, 0.0, 1.0) * 0.68, 0.0, 0.88);

  gl_FragColor = vec4(col, alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

function computeJellyPalette(THREE: ThreeModule, colorHex: string) {
  const base = new THREE.Color(colorHex);
  const hsl = { h: 0, s: 0, l: 0 };
  base.getHSL(hsl);

  // Keep gelatin vibrant & juicy even for pastel or dark user colors
  const jellyBase = new THREE.Color().setHSL(
    hsl.h,
    clamp(hsl.s * 1.28, 0.28, 1.0),
    clamp(hsl.l * 1.02, 0.26, 0.72)
  );
  const deep = new THREE.Color().setHSL(
    hsl.h,
    clamp(hsl.s * 1.32, 0.3, 1.0),
    clamp(hsl.l * 0.56, 0.12, 0.46)
  );
  const glow = new THREE.Color().setHSL(
    (hsl.h + 0.02) % 1,
    clamp(hsl.s * 1.18, 0.24, 1.0),
    clamp(hsl.l + 0.2, 0.54, 0.88)
  );
  return { base: jellyBase, deep, glow };
}

export function createJellyRig(
  THREE: ThreeModule,
  bodyGeo: THREE_NS.BufferGeometry,
  colorHex: string
): JellyRig {
  const palette = computeJellyPalette(THREE, colorHex);
  const group = new THREE.Group();

  const sharedUniforms = {
    uBaseColor: { value: palette.base.clone() },
    uDeepColor: { value: palette.deep.clone() },
    uGlowColor: { value: palette.glow.clone() },
  };

  // 1. Back-wall gelatin shell
  const backMat = new THREE.ShaderMaterial({
    vertexShader: JELLY_SHELL_VERTEX,
    fragmentShader: JELLY_BACK_FRAGMENT,
    uniforms: sharedUniforms,
    transparent: true,
    depthWrite: false,
    toneMapped: true,
    side: THREE.BackSide,
  });
  const backMesh = new THREE.Mesh(bodyGeo, backMat);
  backMesh.renderOrder = 1;
  group.add(backMesh);

  // 2. Soft backlit subsurface interior glow
  const coreGeo = bodyGeo.clone();
  coreGeo.scale(0.75, 0.75, 0.72);
  const coreMat = new THREE.ShaderMaterial({
    vertexShader: JELLY_SHELL_VERTEX,
    fragmentShader: JELLY_CORE_FRAGMENT,
    uniforms: sharedUniforms,
    transparent: true,
    depthWrite: false,
    toneMapped: true,
    side: THREE.FrontSide,
  });
  const coreMesh = new THREE.Mesh(coreGeo, coreMat);
  coreMesh.renderOrder = 2;
  group.add(coreMesh);

  // 3. 28 instanced suspended 3D air bubbles (1 draw call, GPU-animated buoyant drift)
  const bubbleSphere = new THREE.SphereGeometry(1, 14, 12);
  const count = JELLY_BUBBLE_SPECS.length;
  const offsets = new Float32Array(count * 3);
  const radii = new Float32Array(count);
  const phases = new Float32Array(count);

  for (let i = 0; i < count; i += 1) {
    const b = JELLY_BUBBLE_SPECS[i];
    offsets[i * 3] = b.x;
    offsets[i * 3 + 1] = b.y;
    offsets[i * 3 + 2] = b.z;
    radii[i] = b.radius;
    phases[i] = b.phase;
  }
  bubbleSphere.setAttribute('aBubbleOffset', new THREE.InstancedBufferAttribute(offsets, 3));
  bubbleSphere.setAttribute('aBubbleRadius', new THREE.InstancedBufferAttribute(radii, 1));
  bubbleSphere.setAttribute('aBubblePhase', new THREE.InstancedBufferAttribute(phases, 1));

  const bubbleUniforms = {
    uGlowColor: sharedUniforms.uGlowColor,
    uTime: { value: 0 },
    uWobble: { value: 0 },
  };
  const bubbleMat = new THREE.ShaderMaterial({
    vertexShader: BUBBLE_VERTEX,
    fragmentShader: BUBBLE_FRAGMENT,
    uniforms: bubbleUniforms,
    transparent: true,
    depthWrite: false,
    toneMapped: true,
    side: THREE.FrontSide,
  });
  const bubbleMesh = new THREE.InstancedMesh(bubbleSphere, bubbleMat, count);
  const identity = new THREE.Matrix4();
  for (let i = 0; i < count; i += 1) {
    bubbleMesh.setMatrixAt(i, identity);
  }
  bubbleMesh.instanceMatrix.needsUpdate = true;
  bubbleMesh.frustumCulled = false;
  bubbleMesh.renderOrder = 3;
  group.add(bubbleMesh);

  // 4. Front wet-gloss translucent Fresnel gelatin shell
  const frontMat = new THREE.ShaderMaterial({
    vertexShader: JELLY_SHELL_VERTEX,
    fragmentShader: JELLY_FRONT_FRAGMENT,
    uniforms: sharedUniforms,
    transparent: true,
    depthWrite: false,
    toneMapped: true,
    side: THREE.FrontSide,
  });
  const frontMesh = new THREE.Mesh(bodyGeo, frontMat);
  frontMesh.renderOrder = 4;
  group.add(frontMesh);

  return {
    group,
    update: (elapsed: number, wobble: number) => {
      bubbleUniforms.uTime.value = elapsed;
      bubbleUniforms.uWobble.value = wobble;
    },
    setColor: (nextHex: string) => {
      const next = computeJellyPalette(THREE, nextHex);
      sharedUniforms.uBaseColor.value.copy(next.base);
      sharedUniforms.uDeepColor.value.copy(next.deep);
      sharedUniforms.uGlowColor.value.copy(next.glow);
    },
    dispose: () => {
      coreGeo.dispose();
      bubbleSphere.dispose();
      backMat.dispose();
      coreMat.dispose();
      bubbleMat.dispose();
      frontMat.dispose();
    },
  };
}
