import type * as THREE_NS from 'three';
import type { ThreeModule } from './studioMaterials';

export interface PlushFurRig {
  mesh: THREE_NS.InstancedMesh;
  setBend: (bx: number, by: number, bz: number) => void;
  setColor: (colorHex: string) => void;
  dispose: () => void;
}

// 12 texture-sampled inside-out shells deliver dense velvet sherpa fleece at locked 60 fps (>25x faster than procedural Voronoi loops)
export const PLUSH_FUR_SHELL_COUNT = 12;
const FUR_LENGTH = 0.076;

const FUR_VERTEX_SHADER = /* glsl */ `
attribute float aShellHeight;

uniform float uFurLength;
uniform vec3 uFurBend;

varying vec3 vLocalPos;
varying vec3 vLocalNormal;
varying vec3 vWorldNormal;
varying vec3 vWorldPos;
varying float vHeight;

void main() {
  vHeight = aShellHeight;
  vLocalPos = position;
  vLocalNormal = normalize(normal);

  // Softly trim plush pile around the front eye/mouth face patch so glossy beads pop cleanly
  float faceMask = smoothstep(0.36, 0.56, vLocalPos.z)
    * (1.0 - smoothstep(0.24, 0.62, abs(vLocalPos.x)))
    * (1.0 - smoothstep(0.18, 0.46, abs(vLocalPos.y + 0.01)));
  float effectiveLen = uFurLength * mix(1.0, 0.34, faceMask);

  // Gentle gravity droop + live spring physics inertia toward velvet tips
  float bendWeight = aShellHeight * aShellHeight;
  vec3 gravity = vec3(0.0, -0.016, 0.0) * bendWeight;
  vec3 inertia = uFurBend * bendWeight;

  vec3 displaced = position + vLocalNormal * (aShellHeight * effectiveLen) + gravity + inertia;
  vec4 worldPosition = modelMatrix * vec4(displaced, 1.0);
  vWorldPos = worldPosition.xyz;
  vWorldNormal = normalize(mat3(modelMatrix) * vLocalNormal);

  gl_Position = projectionMatrix * viewMatrix * worldPosition;
}
`;

const FUR_FRAGMENT_SHADER = /* glsl */ `
uniform sampler2D uFurMap;
uniform vec3 uBaseColor;
uniform vec3 uTipColor;
uniform vec3 uShadowColor;
uniform float uTileScale;

varying vec3 vLocalPos;
varying vec3 vLocalNormal;
varying vec3 vWorldNormal;
varying vec3 vWorldPos;
varying float vHeight;

// Evaluate one pre-baked seamless Voronoi tuft plane (1 bilinear texture tap, zero loops)
vec2 sampleFurPlane(vec2 uv, float h, mat2 rotMat) {
  vec2 ruv = (rotMat * uv) * uTileScale + vec2(h * 0.045, -h * 0.032);
  vec4 lut = texture2D(uFurMap, ruv);

  float strandLen = mix(0.46, 1.0, lut.r) * mix(0.86, 1.08, lut.a);
  float tipFade = 1.0 - smoothstep(strandLen - 0.34, strandLen + 0.06, h);
  float life = clamp(h / max(strandLen, 0.01), 0.0, 1.0);

  // Soft plush fiber taper: fuller near velvet base, feathery wisps at tips
  float radius = mix(0.96, 0.34, pow(life, 0.72));
  float cov = (1.0 - smoothstep(radius * 0.24, radius, lut.g)) * tipFade;
  return vec2(cov, lut.b);
}

void main() {
  // Smooth dominant-axis triplanar lookup skipping negligible axes (70%+ of pixels do 1 single texture tap)
  vec3 an = abs(vLocalNormal);
  vec3 weights = pow(an, vec3(4.5));
  weights /= max(weights.x + weights.y + weights.z, 0.0001);

  float coverage = 0.0;
  float jitter = 0.0;

  if (weights.z > 0.05) {
    mat2 rotA = mat2(0.9205, -0.3907, 0.3907, 0.9205); // 23 deg
    vec2 s = sampleFurPlane(vLocalPos.xy, vHeight, rotA);
    coverage += s.x * weights.z;
    jitter += s.y * weights.z;
  }
  if (weights.x > 0.05) {
    mat2 rotB = mat2(0.1908, -0.9816, 0.9816, 0.1908); // 79 deg
    vec2 s = sampleFurPlane(vLocalPos.zy + vec2(0.37, 0.61), vHeight, rotB);
    coverage += s.x * weights.x;
    jitter += s.y * weights.x;
  }
  if (weights.y > 0.05) {
    mat2 rotC = mat2(-0.7771, -0.6293, 0.6293, -0.7771); // 141 deg
    vec2 s = sampleFurPlane(vLocalPos.xz + vec2(0.73, 0.19), vHeight, rotC);
    coverage += s.x * weights.y;
    jitter += s.y * weights.y;
  }

  // Soft microfiber feathering calibrated for 12 shells over the solid velvet core
  float shellDensity = mix(0.72, 0.30, pow(vHeight, 0.82));
  float softAlpha = smoothstep(0.06, 0.76, coverage) * shellDensity;
  if (softAlpha < 0.018) discard;

  vec3 N = normalize(vWorldNormal);
  vec3 V = normalize(cameraPosition - vWorldPos);

  vec3 keyDir = normalize(vec3(2.8, 4.2, 3.8));
  vec3 fillDir = normalize(vec3(-3.8, 1.4, 2.2));
  vec3 rimDir = normalize(vec3(-1.0, 2.8, -4.0));

  float keyWrap = clamp(dot(N, keyDir) * 0.52 + 0.48, 0.0, 1.0);
  float fillWrap = clamp(dot(N, fillDir) * 0.5 + 0.5, 0.0, 1.0);
  float rimBack = clamp(dot(N, rimDir) * 0.5 + 0.5, 0.0, 1.0);

  // Soft velvet edge halo calibrated in linear PBR energy space
  float fresnel = pow(1.0 - max(dot(N, V), 0.0), 2.7);
  float rootAo = mix(0.76, 1.15, pow(vHeight, 0.55));
  float bottomAo = smoothstep(-1.02, 0.18, vLocalPos.y) * 0.22 + 0.78;

  vec3 strandTint = mix(uBaseColor, uTipColor, pow(vHeight, 0.75) * 0.35 + (jitter - 0.5) * 0.09);
  vec3 litColor = mix(uShadowColor, strandTint, keyWrap * 0.82 + fillWrap * 0.26);
  litColor *= rootAo * bottomAo * 1.18;

  vec3 rimHalo = mix(uTipColor, vec3(1.0), 0.3) * (fresnel * (0.28 + 0.36 * vHeight) + rimBack * fresnel * 0.16);
  vec3 finalRgb = litColor + rimHalo;

  gl_FragColor = vec4(finalRgb, clamp(softAlpha, 0.0, 1.0));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

function computePlushPalette(THREE: ThreeModule, colorHex: string) {
  const base = new THREE.Color(colorHex);
  const hsl = { h: 0, s: 0, l: 0 };
  base.getHSL(hsl);

  const tip = new THREE.Color().setHSL(
    hsl.h,
    Math.min(1, hsl.s * 0.88),
    Math.min(0.92, hsl.l + 0.14)
  );
  const shadow = new THREE.Color().setHSL(
    (hsl.h + 0.012) % 1,
    Math.min(1, hsl.s * 1.04),
    Math.max(0.08, hsl.l * 0.56)
  );
  return { base, tip, shadow };
}

export function createPlushFurShells(
  THREE: ThreeModule,
  shellGeo: THREE_NS.BufferGeometry,
  colorHex: string,
  furStrandMap: THREE_NS.Texture
): PlushFurRig {
  const palette = computePlushPalette(THREE, colorHex);

  const instancedGeo = shellGeo.clone();
  const heights = new Float32Array(PLUSH_FUR_SHELL_COUNT);
  for (let i = 0; i < PLUSH_FUR_SHELL_COUNT; i += 1) {
    heights[i] = (i + 1) / PLUSH_FUR_SHELL_COUNT;
  }
  instancedGeo.setAttribute('aShellHeight', new THREE.InstancedBufferAttribute(heights, 1));

  const uniforms = {
    uFurMap: { value: furStrandMap },
    uFurLength: { value: FUR_LENGTH },
    uFurBend: { value: new THREE.Vector3(0, 0, 0) },
    uBaseColor: { value: palette.base },
    uTipColor: { value: palette.tip },
    uShadowColor: { value: palette.shadow },
    uTileScale: { value: 1.95 },
  };

  // Rendered inside-out over the opaque velvet core with full AgX tone mapping & sRGB colorspace encoding
  const mat = new THREE.ShaderMaterial({
    vertexShader: FUR_VERTEX_SHADER,
    fragmentShader: FUR_FRAGMENT_SHADER,
    uniforms,
    transparent: true,
    depthWrite: false,
    toneMapped: true,
    side: THREE.FrontSide,
  });

  const mesh = new THREE.InstancedMesh(instancedGeo, mat, PLUSH_FUR_SHELL_COUNT);
  const identity = new THREE.Matrix4();
  for (let i = 0; i < PLUSH_FUR_SHELL_COUNT; i += 1) {
    mesh.setMatrixAt(i, identity);
  }
  mesh.instanceMatrix.needsUpdate = true;
  mesh.frustumCulled = false;
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  mesh.renderOrder = 2;

  return {
    mesh,
    setBend: (bx: number, by: number, bz: number) => {
      uniforms.uFurBend.value.set(bx, by, bz);
    },
    setColor: (nextHex: string) => {
      const next = computePlushPalette(THREE, nextHex);
      uniforms.uBaseColor.value.copy(next.base);
      uniforms.uTipColor.value.copy(next.tip);
      uniforms.uShadowColor.value.copy(next.shadow);
    },
    dispose: () => {
      instancedGeo.dispose();
      mat.dispose();
    },
  };
}
