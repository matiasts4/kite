export type PackBreedId =
  | 'b1-prowl'
  | 'b2-alpha'
  | 'b3-tracker'
  | 'b4-arctic'
  | 'b5-hunter'
  | 'b6-sentinel';

export type PackRigGait = 'idle' | 'walk' | 'run';

export interface PackLegManifest {
  upper: string;
  mid: string;
  paw: string;
  upperW: number;
  upperH: number;
  midW: number;
  midH: number;
  pawW: number;
  pawH: number;
  topPivX: number;
  topPivY: number;
  midPivX: number;
  midPivY: number;
  pawPivX: number;
  pawPivY: number;
  midOffsetY: number;
  pawOffsetY: number;
}

export interface PackTailManifest {
  base: string;
  tip: string;
  baseW: number;
  baseH: number;
  tipW: number;
  tipH: number;
  rootX: number;
  rootY: number;
  midX: number;
  midY: number;
  baseOffsetX: number;
  baseOffsetY: number;
  tipOffsetX: number;
  tipOffsetY: number;
}

export interface PackRigBreedManifest {
  id: PackBreedId;
  label: string;
  role: string;
  basePath: string;
  torsoW: number;
  torsoH: number;
  normTorsoScale: number;
  normLegScale: number;
  normTailScale: number;
  baseTorsoX: number;
  baseTorsoY: number;
  neckPivX: number;
  neckPivY: number;
  sockets: {
    tail: [number, number];
    hindNear: [number, number];
    hindFar: [number, number];
    frontNear: [number, number];
    frontFar: [number, number];
  };
  tail: PackTailManifest;
  legs: {
    frontNear: PackLegManifest;
    frontFar: PackLegManifest;
    hindNear: PackLegManifest;
    hindFar: PackLegManifest;
  };
}

export interface PackRigManifest {
  version: number;
  breeds: PackRigBreedManifest[];
}

export interface LegPose3 {
  upperDeg: number;
  midDeg: number;
  pawDeg: number;
}

export interface PackRigFramePose {
  frontNear: LegPose3;
  frontFar: LegPose3;
  hindNear: LegPose3;
  hindFar: LegPose3;
  bobNormY: number; // normalized to canvas size (256 baseline)
  pitchDeg: number;
  tailBaseDeg: number;
  tailTipDeg: number;
  headWorldDeg: number;
}

export const PACK_GAIT_CYCLE_SECONDS: Record<PackRigGait, number> = {
  idle: 2.6,
  walk: 1.32,
  run: 0.72,
};

export const PACK_RIG_MAX_FPS_CEILING = 60;

/**
 * Computes the adaptive frame-rate budget for a live Pack rig canvas.
 * - Never exceeds 60 FPS even on 120/144/240 Hz displays.
 * - `idle`: 15 FPS (slow breathing).
 * - `run` or large canvases (`size >= 160`): 60 FPS.
 * - Compact `walk` (`size < 160`, e.g. Swarm nodes): 30 FPS.
 * - Optional `maxFps` acts as a ceiling (never increases idle above 15 FPS).
 */
export function resolvePackRigTargetFps(
  gait: PackRigGait,
  size: number,
  maxFps?: number
): number {
  const adaptive = gait === 'idle' ? 15 : gait === 'run' || size >= 160 ? 60 : 30;
  if (typeof maxFps === 'number' && Number.isFinite(maxFps)) {
    const ceiling = Math.max(1, Math.min(PACK_RIG_MAX_FPS_CEILING, Math.round(maxFps)));
    return Math.min(adaptive, ceiling);
  }
  return adaptive;
}

function smoothStep(x: number): number {
  const t = Math.max(0, Math.min(1, x));
  return t * t * (3 - 2 * t);
}

function earlySwingBell(s: number): number {
  if (s <= 0 || s >= 1) return 0;
  return Math.min(1, (Math.pow(s, 0.78) * Math.pow(1 - s, 1.55)) / 0.236);
}

function wrap01(v: number): number {
  const m = v % 1;
  return m < 0 ? m + 1 : m;
}

function evalFrontWalk(p: number): LegPose3 {
  const stanceEnd = 0.6;
  if (p < stanceEnd) {
    const u = p / stanceEnd;
    const upper = -14.5 + u * 30;
    const mid = 3 * Math.sin(u * Math.PI);
    const flat = -(upper + mid) * 0.92;
    const roll =
      u < 0.15
        ? 8 * (1 - u / 0.15)
        : u > 0.76
          ? -16 * smoothStep((u - 0.76) / 0.24)
          : 0;
    return { upperDeg: upper, midDeg: mid, pawDeg: flat + roll };
  }
  const s = (p - stanceEnd) / (1 - stanceEnd);
  const ease = 0.5 - 0.5 * Math.cos(s * Math.PI);
  const upper = 15.5 - ease * 30;
  const mid = 38 * earlySwingBell(s);
  const pawDrop = Math.sin(Math.pow(s, 0.8) * Math.PI);
  const flat = -(upper + mid) * 0.92;
  return { upperDeg: upper, midDeg: mid, pawDeg: flat * (1 - pawDrop) + 46 * pawDrop };
}

function evalHindWalk(p: number): LegPose3 {
  const stanceEnd = 0.6;
  if (p < stanceEnd) {
    const u = p / stanceEnd;
    const upper = -13 + u * 29;
    const mid = -4 * Math.sin(u * Math.PI);
    const flat = -(upper + mid) * 0.88;
    const roll = u > 0.74 ? -14 * smoothStep((u - 0.74) / 0.26) : 0;
    return { upperDeg: upper, midDeg: mid, pawDeg: flat + roll };
  }
  const s = (p - stanceEnd) / (1 - stanceEnd);
  const ease = 0.5 - 0.5 * Math.cos(s * Math.PI);
  const upper = 16 - ease * 29;
  const mid = 30 * earlySwingBell(s);
  const pawDrop = Math.sin(Math.pow(s, 0.8) * Math.PI);
  const flat = -(upper + mid) * 0.88;
  return { upperDeg: upper, midDeg: mid, pawDeg: flat * (1 - pawDrop) + 36 * pawDrop };
}

function evalFrontRun(p: number): LegPose3 {
  const stanceEnd = 0.38;
  if (p < stanceEnd) {
    const u = p / stanceEnd;
    const upper = -27 + u * 55;
    const mid = 8 * Math.sin(u * Math.PI);
    const flat = -(upper + mid) * 0.88;
    const push = u > 0.65 ? -20 * smoothStep((u - 0.65) / 0.35) : 0;
    return { upperDeg: upper, midDeg: mid, pawDeg: flat + push };
  }
  const s = (p - stanceEnd) / (1 - stanceEnd);
  const ease = 0.5 - 0.5 * Math.cos(s * Math.PI);
  const upper = 28 - ease * 55;
  const mid = 52 * earlySwingBell(s);
  const pawWhip = Math.sin(Math.pow(s, 0.75) * Math.PI);
  const flat = -(upper + mid) * 0.88;
  return { upperDeg: upper, midDeg: mid, pawDeg: flat * (1 - pawWhip) + 52 * pawWhip };
}

function evalHindRun(p: number): LegPose3 {
  const stanceEnd = 0.38;
  if (p < stanceEnd) {
    const u = p / stanceEnd;
    const upper = -25 + u * 55;
    const mid = -8 * Math.sin(u * Math.PI);
    const flat = -(upper + mid) * 0.85;
    const push = u > 0.6 ? -22 * smoothStep((u - 0.6) / 0.4) : 0;
    return { upperDeg: upper, midDeg: mid, pawDeg: flat + push };
  }
  const s = (p - stanceEnd) / (1 - stanceEnd);
  const ease = 0.5 - 0.5 * Math.cos(s * Math.PI);
  const upper = 30 - ease * 55;
  const mid = 40 * earlySwingBell(s);
  const pawWhip = Math.sin(Math.pow(s, 0.75) * Math.PI);
  const flat = -(upper + mid) * 0.85;
  return { upperDeg: upper, midDeg: mid, pawDeg: flat * (1 - pawWhip) + 42 * pawWhip };
}

export function evaluatePackRigPose(phase: number, gait: PackRigGait): PackRigFramePose {
  const t = wrap01(phase);
  if (gait === 'idle') {
    const breath = Math.sin(t * 2 * Math.PI);
    const zeroLeg: LegPose3 = { upperDeg: 0, midDeg: 0, pawDeg: 0 };
    return {
      frontNear: { upperDeg: -3, midDeg: 2, pawDeg: 1 },
      frontFar: { upperDeg: 3, midDeg: -1, pawDeg: -2 },
      hindNear: { upperDeg: 2, midDeg: -1, pawDeg: -1 },
      hindFar: zeroLeg,
      bobNormY: (-1.4 * breath) / 256,
      pitchDeg: 0.65 * breath,
      tailBaseDeg: 4.5 * Math.sin((t - 0.12) * 2 * Math.PI),
      tailTipDeg: 7.5 * Math.sin((t - 0.3) * 2 * Math.PI),
      headWorldDeg: -1.4 * Math.sin((t - 0.08) * 2 * Math.PI),
    };
  }

  if (gait === 'run') {
    return {
      frontNear: evalFrontRun(wrap01(t + 0.0)),
      frontFar: evalFrontRun(wrap01(t + 0.13)),
      hindNear: evalHindRun(wrap01(t + 0.5)),
      hindFar: evalHindRun(wrap01(t + 0.63)),
      bobNormY: (-4.6 * Math.sin(t * 2 * Math.PI) - 7.5) / 256,
      pitchDeg: 4.8 * Math.cos(t * 2 * Math.PI),
      tailBaseDeg: 9 * Math.sin((t - 0.18) * 2 * Math.PI) + 10,
      tailTipDeg: 14 * Math.sin((t - 0.38) * 2 * Math.PI),
      headWorldDeg: 0.6 * Math.sin(t * 2 * Math.PI),
    };
  }

  // Smooth 4-beat canine walk
  return {
    frontNear: evalFrontWalk(wrap01(t + 0.0)),
    hindFar: evalHindWalk(wrap01(t + 0.25)),
    frontFar: evalFrontWalk(wrap01(t + 0.5)),
    hindNear: evalHindWalk(wrap01(t + 0.75)),
    bobNormY: (-1.5 * Math.cos((t - 0.3) * 4 * Math.PI)) / 256,
    pitchDeg: 0.8 * Math.sin(t * 2 * Math.PI),
    tailBaseDeg: 5 * Math.sin((t - 0.14) * 2 * Math.PI),
    tailTipDeg: 8.5 * Math.sin((t - 0.34) * 2 * Math.PI),
    headWorldDeg: 1.2 * Math.sin((t - 0.2) * 4 * Math.PI),
  };
}

function lerp(a: number, b: number, k: number): number {
  return a + (b - a) * k;
}

function blendLeg(a: LegPose3, b: LegPose3, k: number): LegPose3 {
  return {
    upperDeg: lerp(a.upperDeg, b.upperDeg, k),
    midDeg: lerp(a.midDeg, b.midDeg, k),
    pawDeg: lerp(a.pawDeg, b.pawDeg, k),
  };
}

export function blendPackRigPoses(
  a: PackRigFramePose,
  b: PackRigFramePose,
  alpha: number
): PackRigFramePose {
  const k = smoothStep(alpha);
  return {
    frontNear: blendLeg(a.frontNear, b.frontNear, k),
    frontFar: blendLeg(a.frontFar, b.frontFar, k),
    hindNear: blendLeg(a.hindNear, b.hindNear, k),
    hindFar: blendLeg(a.hindFar, b.hindFar, k),
    bobNormY: lerp(a.bobNormY, b.bobNormY, k),
    pitchDeg: lerp(a.pitchDeg, b.pitchDeg, k),
    tailBaseDeg: lerp(a.tailBaseDeg, b.tailBaseDeg, k),
    tailTipDeg: lerp(a.tailTipDeg, b.tailTipDeg, k),
    headWorldDeg: lerp(a.headWorldDeg, b.headWorldDeg, k),
  };
}

export function transformTorsoSocket(
  worldPivX: number,
  worldPivY: number,
  torsoW: number,
  torsoH: number,
  pitchDeg: number,
  nx: number,
  ny: number
): { x: number; y: number } {
  const rad = (pitchDeg * Math.PI) / 180;
  const cosA = Math.cos(rad);
  const sinA = Math.sin(rad);
  const lx = (nx - 0.45) * torsoW;
  const ly = (ny - 0.5) * torsoH;
  return {
    x: worldPivX + lx * cosA - ly * sinA,
    y: worldPivY + lx * sinA + ly * cosA,
  };
}

export interface PackRigImageMap {
  [filename: string]: HTMLImageElement;
}

function drawRotatedImg(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement | undefined,
  worldX: number,
  worldY: number,
  pivNormX: number,
  pivNormY: number,
  scale: number,
  deg: number,
  srcW: number,
  srcH: number
): void {
  if (!img) return;
  ctx.save();
  ctx.translate(worldX, worldY);
  ctx.rotate((deg * Math.PI) / 180);
  const dw = srcW * scale;
  const dh = srcH * scale;
  ctx.drawImage(img, -dw * pivNormX, -dh * pivNormY, dw, dh);
  ctx.restore();
}

function draw3BoneLeg(
  ctx: CanvasRenderingContext2D,
  images: PackRigImageMap,
  leg: PackLegManifest,
  sockX: number,
  sockY: number,
  scale: number,
  pose: LegPose3
): void {
  const upperImg = images[leg.upper];
  const midImg = images[leg.mid];
  const pawImg = images[leg.paw];
  if (!upperImg || !midImg || !pawImg) return;

  ctx.save();
  ctx.translate(sockX, sockY);
  ctx.rotate((pose.upperDeg * Math.PI) / 180);

  const j1x = (leg.midPivX - leg.topPivX) * scale;
  const j1y = (leg.midPivY - leg.topPivY) * scale;

  ctx.save();
  ctx.translate(j1x, j1y);
  ctx.rotate((pose.midDeg * Math.PI) / 180);

  const j2x = (leg.pawPivX - leg.midPivX) * scale;
  const j2y = (leg.pawPivY - leg.midPivY) * scale;

  ctx.save();
  ctx.translate(j2x, j2y);
  ctx.rotate((pose.pawDeg * Math.PI) / 180);
  ctx.drawImage(
    pawImg,
    -leg.pawPivX * scale,
    -(leg.pawPivY - leg.pawOffsetY) * scale,
    leg.pawW * scale,
    leg.pawH * scale
  );
  ctx.restore();

  ctx.drawImage(
    midImg,
    -leg.midPivX * scale,
    -(leg.midPivY - leg.midOffsetY) * scale,
    leg.midW * scale,
    leg.midH * scale
  );
  ctx.restore();

  ctx.drawImage(
    upperImg,
    -leg.topPivX * scale,
    -leg.topPivY * scale,
    leg.upperW * scale,
    leg.upperH * scale
  );
  ctx.restore();
}

function draw2BoneTail(
  ctx: CanvasRenderingContext2D,
  images: PackRigImageMap,
  tail: PackTailManifest,
  worldX: number,
  worldY: number,
  scale: number,
  baseDeg: number,
  tipDeg: number
): void {
  const baseImg = images[tail.base];
  const tipImg = images[tail.tip];
  if (!baseImg || !tipImg) return;

  ctx.save();
  ctx.translate(worldX, worldY);
  ctx.rotate((baseDeg * Math.PI) / 180);

  const jx = (tail.midX - tail.rootX) * scale;
  const jy = (tail.midY - tail.rootY) * scale;

  ctx.save();
  ctx.translate(jx, jy);
  ctx.rotate((tipDeg * Math.PI) / 180);
  ctx.drawImage(
    tipImg,
    -(tail.midX - tail.tipOffsetX) * scale,
    -(tail.midY - tail.tipOffsetY) * scale,
    tail.tipW * scale,
    tail.tipH * scale
  );
  ctx.restore();

  ctx.drawImage(
    baseImg,
    -(tail.rootX - tail.baseOffsetX) * scale,
    -(tail.rootY - tail.baseOffsetY) * scale,
    tail.baseW * scale,
    tail.baseH * scale
  );
  ctx.restore();
}

export interface RenderPackRigOptions {
  separateHead?: boolean;
  headExtraDeg?: number;
  showGroundGuide?: boolean;
}

export function renderPackRigFrame(
  ctx: CanvasRenderingContext2D,
  breed: PackRigBreedManifest,
  images: PackRigImageMap,
  canvasSize: number,
  pose: PackRigFramePose,
  options: RenderPackRigOptions = {}
): void {
  const scale = breed.normTorsoScale * canvasSize;
  const legScale = breed.normLegScale * canvasSize;
  const tailScale = breed.normTailScale * canvasSize;
  const torsoW = breed.torsoW * scale;
  const torsoH = breed.torsoH * scale;

  const baseX = breed.baseTorsoX * canvasSize;
  const baseY = (breed.baseTorsoY + pose.bobNormY) * canvasSize;
  const worldPivX = baseX + torsoW * 0.45;
  const worldPivY = baseY + torsoH * 0.5;

  const sock = (pair: [number, number]) =>
    transformTorsoSocket(worldPivX, worldPivY, torsoW, torsoH, pose.pitchDeg, pair[0], pair[1]);

  const pTail = sock(breed.sockets.tail);
  const pHF = sock(breed.sockets.hindFar);
  const pFF = sock(breed.sockets.frontFar);
  const pHN = sock(breed.sockets.hindNear);
  const pFN = sock(breed.sockets.frontNear);

  ctx.clearRect(0, 0, canvasSize, canvasSize);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = canvasSize <= 96 ? 'medium' : 'high';

  // Z1: Far Hind Leg
  draw3BoneLeg(ctx, images, breed.legs.hindFar, pHF.x, pHF.y, legScale, pose.hindFar);
  // Z2: Far Front Leg
  draw3BoneLeg(ctx, images, breed.legs.frontFar, pFF.x, pFF.y, legScale, pose.frontFar);
  // Z3: 2-Bone Welded Flowing Tail (strictly parented inside rotated rump!)
  draw2BoneTail(
    ctx,
    images,
    breed.tail,
    pTail.x,
    pTail.y,
    tailScale,
    pose.pitchDeg + pose.tailBaseDeg,
    pose.tailTipDeg
  );

  // Z4: Torso (Unified vs Option 3 Body + Gimbal-Stabilized Separated Head)
  if (options.separateHead && images['body.png'] && images['head.png']) {
    drawRotatedImg(
      ctx,
      images['body.png'],
      worldPivX,
      worldPivY,
      0.45,
      0.5,
      scale,
      pose.pitchDeg,
      breed.torsoW,
      breed.torsoH
    );
    const neckNx = breed.neckPivX / breed.torsoW;
    const neckNy = breed.neckPivY / breed.torsoH;
    const pNeck = transformTorsoSocket(
      worldPivX,
      worldPivY,
      torsoW,
      torsoH,
      pose.pitchDeg,
      neckNx,
      neckNy
    );
    drawRotatedImg(
      ctx,
      images['head.png'],
      pNeck.x,
      pNeck.y,
      neckNx,
      neckNy,
      scale,
      pose.headWorldDeg + (options.headExtraDeg ?? 0),
      breed.torsoW,
      breed.torsoH
    );
  } else {
    drawRotatedImg(
      ctx,
      images['torso.png'],
      worldPivX,
      worldPivY,
      0.45,
      0.5,
      scale,
      pose.pitchDeg,
      breed.torsoW,
      breed.torsoH
    );
  }

  // Z5: Near Hind Leg
  draw3BoneLeg(ctx, images, breed.legs.hindNear, pHN.x, pHN.y, legScale, pose.hindNear);
  // Z6: Near Front Leg
  draw3BoneLeg(ctx, images, breed.legs.frontNear, pFN.x, pFN.y, legScale, pose.frontNear);

  if (options.showGroundGuide) {
    ctx.save();
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.45)';
    ctx.setLineDash([4, 4]);
    ctx.lineWidth = 1;
    const gy = canvasSize * 0.815;
    ctx.beginPath();
    ctx.moveTo(canvasSize * 0.06, gy);
    ctx.lineTo(canvasSize * 0.94, gy);
    ctx.stroke();
    ctx.restore();
  }
}
