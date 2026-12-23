import type * as THREE_NS from 'three';

export type ThreeModule = typeof THREE_NS;

export type ProceduralTextureSlot =
  | 'microGrain'
  | 'knit'
  | 'felt'
  | 'brushedMetal'
  | 'furStrand'
  | 'contactShadow';

export interface ProceduralTexturePack {
  readonly microGrainBump: THREE_NS.DataTexture;
  readonly knitBump: THREE_NS.CanvasTexture | THREE_NS.DataTexture;
  readonly feltBump: THREE_NS.DataTexture;
  readonly brushedMetalBump: THREE_NS.DataTexture;
  readonly furStrandMap: THREE_NS.DataTexture;
  readonly contactShadow: THREE_NS.CanvasTexture | THREE_NS.DataTexture;
  dispose: () => void;
}

const TEXTURE_SIZE = 128;

// Global immutable CPU pixel buffer cache: computed at most ONCE per process and lazily per slot.
const cpuBufferCache: Partial<Record<ProceduralTextureSlot, Uint8Array>> = {};
const cpuBuildCounts: Record<ProceduralTextureSlot, number> = {
  microGrain: 0,
  knit: 0,
  felt: 0,
  brushedMetal: 0,
  furStrand: 0,
  contactShadow: 0,
};

const texturePackCache = new WeakMap<THREE_NS.WebGLRenderer, ProceduralTexturePack>();

function seededRand(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967295;
  };
}

function buildMicroGrainBuffer(): Uint8Array {
  const size = TEXTURE_SIZE;
  const data = new Uint8Array(size * size * 4);
  const rand = seededRand(40219);
  for (let i = 0; i < size * size; i += 1) {
    const v = Math.round(112 + rand() * 32);
    const idx = i * 4;
    data[idx] = v;
    data[idx + 1] = v;
    data[idx + 2] = v;
    data[idx + 3] = 255;
  }
  return data;
}

function buildFeltBuffer(): Uint8Array {
  const size = TEXTURE_SIZE;
  const data = new Uint8Array(size * size * 4);
  const rand = seededRand(88123);
  const coarse = new Float32Array(size * size);
  for (let i = 0; i < size * size; i += 1) {
    coarse[i] = rand();
  }
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const idx0 = y * size + x;
      const idxR = y * size + ((x + 1) % size);
      const idxD = ((y + 1) % size) * size + x;
      const fiber = coarse[idx0] * 0.55 + coarse[idxR] * 0.25 + coarse[idxD] * 0.2;
      const v = Math.max(0, Math.min(255, Math.round(70 + fiber * 135)));
      const out = idx0 * 4;
      data[out] = v;
      data[out + 1] = v;
      data[out + 2] = v;
      data[out + 3] = 255;
    }
  }
  return data;
}

function buildBrushedMetalBuffer(): Uint8Array {
  const size = TEXTURE_SIZE;
  const data = new Uint8Array(size * size * 4);
  const rand = seededRand(19337);
  for (let y = 0; y < size; y += 1) {
    const rowBase = 110 + rand() * 44;
    for (let x = 0; x < size; x += 1) {
      const streak = Math.sin((x / size) * Math.PI * 4 + y * 0.7) * 8;
      const v = Math.max(0, Math.min(255, Math.round(rowBase + streak + (rand() - 0.5) * 14)));
      const out = (y * size + x) * 4;
      data[out] = v;
      data[out + 1] = v;
      data[out + 2] = v;
      data[out + 3] = 255;
    }
  }
  return data;
}

function buildKnitBuffer(): Uint8Array {
  const size = TEXTURE_SIZE;
  const data = new Uint8Array(size * size * 4);
  const rand = seededRand(55109);
  const cols = 16;
  const rows = 14;
  for (let y = 0; y < size; y += 1) {
    const vCoord = (y / size) * rows;
    for (let x = 0; x < size; x += 1) {
      const uCoord = (x / size) * cols;
      const uFrac = uCoord - Math.floor(uCoord);
      const chevron = Math.abs(uFrac - 0.5) * 2;
      const stitchWave = Math.sin((vCoord + chevron * 0.48) * Math.PI * 2);
      const ribWave = Math.cos(uCoord * Math.PI * 2);
      const ridge = 0.5 + 0.32 * stitchWave + 0.24 * ribWave + (rand() - 0.5) * 0.08;
      const val = Math.max(0, Math.min(255, Math.round(ridge * 255)));
      const out = (y * size + x) * 4;
      data[out] = val;
      data[out + 1] = val;
      data[out + 2] = val;
      data[out + 3] = 255;
    }
  }
  return data;
}

function buildFurStrandBuffer(): Uint8Array {
  // Pre-baked seamless tileable Voronoi plush-tuft LUT (computed once per process only if Plush is rendered)
  const size = TEXTURE_SIZE;
  const grid = 16;
  const data = new Uint8Array(size * size * 4);
  const rand = seededRand(73319);

  const cellOx = new Float32Array(grid * grid);
  const cellOy = new Float32Array(grid * grid);
  const cellLen = new Float32Array(grid * grid);
  const cellJit = new Float32Array(grid * grid);

  for (let i = 0; i < grid * grid; i += 1) {
    cellOx[i] = 0.14 + rand() * 0.72;
    cellOy[i] = 0.14 + rand() * 0.72;
    cellLen[i] = Math.pow(rand(), 0.62);
    cellJit[i] = rand();
  }

  const twoPi = Math.PI * 2;
  for (let y = 0; y < size; y += 1) {
    const v0 = y / size;
    for (let x = 0; x < size; x += 1) {
      const u0 = x / size;
      const wu = u0 + Math.sin(twoPi * v0 * 2 + Math.cos(twoPi * u0)) * 0.017;
      const wv = v0 + Math.cos(twoPi * u0 * 2 + Math.sin(twoPi * v0)) * 0.017;

      const gu = (((wu % 1) + 1) % 1) * grid;
      const gv = (((wv % 1) + 1) % 1) * grid;
      const baseX = Math.floor(gu);
      const baseY = Math.floor(gv);
      const fracX = gu - baseX;
      const fracY = gv - baseY;

      let bestDistSq = 99;
      let bestLen = 0.75;
      let bestJit = 0.5;

      for (let dy = -1; dy <= 1; dy += 1) {
        const cy = (((baseY + dy) % grid) + grid) % grid;
        const rowOff = cy * grid;
        for (let dx = -1; dx <= 1; dx += 1) {
          const cx = (((baseX + dx) % grid) + grid) % grid;
          const idx = rowOff + cx;
          const px = dx + cellOx[idx] - fracX;
          const py = dy + cellOy[idx] - fracY;
          const dSq = px * px + py * py;
          if (dSq < bestDistSq) {
            bestDistSq = dSq;
            bestLen = cellLen[idx];
            bestJit = cellJit[idx];
          }
        }
      }

      const radial = Math.min(1, Math.sqrt(bestDistSq) / 0.74);
      const clump =
        0.5 +
        0.26 * Math.sin(twoPi * (u0 * 3 + v0 * 2)) +
        0.24 * Math.cos(twoPi * (u0 * 2 - v0 * 4 + 0.35));

      const out = (y * size + x) * 4;
      data[out] = Math.round(Math.max(0, Math.min(1, bestLen)) * 255);
      data[out + 1] = Math.round(radial * 255);
      data[out + 2] = Math.round(Math.max(0, Math.min(1, bestJit)) * 255);
      data[out + 3] = Math.round(Math.max(0, Math.min(1, clump)) * 255);
    }
  }
  return data;
}

function buildContactShadowBuffer(): Uint8Array {
  const size = TEXTURE_SIZE;
  const data = new Uint8Array(size * size * 4);
  const half = (size - 1) * 0.5;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const nx = (x - half) / half;
      const ny = (y - half) / half;
      const r2 = nx * nx + ny * ny;
      const gaussian = Math.exp(-r2 * 4.4);
      const edgeFade = Math.max(0, 1 - Math.pow(Math.min(1, Math.sqrt(r2)), 2.2));
      const alpha = Math.max(0, Math.min(255, Math.round(gaussian * edgeFade * 155)));
      const out = (y * size + x) * 4;
      data[out] = 4;
      data[out + 1] = 6;
      data[out + 2] = 12;
      data[out + 3] = alpha;
    }
  }
  return data;
}

function getCachedCpuBuffer(slot: ProceduralTextureSlot): Uint8Array {
  const existing = cpuBufferCache[slot];
  if (existing) return existing;

  let built: Uint8Array;
  switch (slot) {
    case 'microGrain':
      built = buildMicroGrainBuffer();
      break;
    case 'knit':
      built = buildKnitBuffer();
      break;
    case 'felt':
      built = buildFeltBuffer();
      break;
    case 'brushedMetal':
      built = buildBrushedMetalBuffer();
      break;
    case 'furStrand':
      built = buildFurStrandBuffer();
      break;
    case 'contactShadow':
      built = buildContactShadowBuffer();
      break;
  }
  cpuBufferCache[slot] = built;
  cpuBuildCounts[slot] += 1;
  return built;
}

function createSlotTexture(THREE: ThreeModule, slot: ProceduralTextureSlot): THREE_NS.DataTexture {
  const data = getCachedCpuBuffer(slot);
  const tex = new THREE.DataTexture(data, TEXTURE_SIZE, TEXTURE_SIZE, THREE.RGBAFormat);

  switch (slot) {
    case 'microGrain':
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.RepeatWrapping;
      tex.repeat.set(6, 5);
      break;
    case 'knit':
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.RepeatWrapping;
      tex.repeat.set(3, 2);
      break;
    case 'felt':
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.RepeatWrapping;
      tex.repeat.set(4, 4);
      break;
    case 'brushedMetal':
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.RepeatWrapping;
      tex.repeat.set(2, 3);
      break;
    case 'furStrand':
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.RepeatWrapping;
      tex.magFilter = THREE.LinearFilter;
      tex.minFilter = THREE.LinearFilter;
      tex.generateMipmaps = false;
      break;
    case 'contactShadow':
      break;
  }
  tex.needsUpdate = true;
  return tex;
}

export function getOrCreateProceduralTextures(
  THREE: ThreeModule,
  renderer: THREE_NS.WebGLRenderer
): ProceduralTexturePack {
  const existing = texturePackCache.get(renderer);
  if (existing) return existing;

  const materialized: Partial<Record<ProceduralTextureSlot, THREE_NS.DataTexture>> = {};
  const ensure = (slot: ProceduralTextureSlot): THREE_NS.DataTexture => {
    const cached = materialized[slot];
    if (cached) return cached;
    const created = createSlotTexture(THREE, slot);
    materialized[slot] = created;
    return created;
  };

  const pack: ProceduralTexturePack = {
    get microGrainBump() {
      return ensure('microGrain');
    },
    get knitBump() {
      return ensure('knit');
    },
    get feltBump() {
      return ensure('felt');
    },
    get brushedMetalBump() {
      return ensure('brushedMetal');
    },
    get furStrandMap() {
      return ensure('furStrand');
    },
    get contactShadow() {
      return ensure('contactShadow');
    },
    dispose: () => {
      for (const tex of Object.values(materialized)) {
        tex?.dispose();
      }
      for (const key of Object.keys(materialized) as ProceduralTextureSlot[]) {
        delete materialized[key];
      }
    },
  };
  texturePackCache.set(renderer, pack);
  return pack;
}

export function disposeCachedProceduralTextures(renderer: THREE_NS.WebGLRenderer): void {
  const existing = texturePackCache.get(renderer);
  if (existing) {
    existing.dispose();
    texturePackCache.delete(renderer);
  }
}

export function getProceduralTextureCpuBuildCountForTests(slot: ProceduralTextureSlot): number {
  return cpuBuildCounts[slot];
}

export function resetProceduralTextureCacheForTests(): void {
  for (const key of Object.keys(cpuBuildCounts) as ProceduralTextureSlot[]) {
    delete cpuBufferCache[key];
    cpuBuildCounts[key] = 0;
  }
}
