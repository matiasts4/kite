import {
  resolvePedestalHeightForWidth,
  type Studio3DPedestalAccent,
} from '../../agent-presence/studio3d/studio3dPedestalBuilder';
import type { SwarmLivingMember, SwarmLivingModel } from './swarmPackModel';

export type PedestalAccent = Studio3DPedestalAccent;
export type SpatialTier = 'primary' | 'secondary' | 'archived';
export type SpatialOrientation = 'vertical' | 'horizontal';

export interface SpatialRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SpatialAlpha {
  living: SwarmLivingMember;
  x: number;
  y: number;
  daisW: number;
  daisH: number;
  rigSize: number;
  accent: PedestalAccent;
  isActive: boolean;
  bounds: SpatialRect;
}

export interface SpatialNode {
  living: SwarmLivingMember;
  tier: 'primary' | 'secondary';
  x: number;
  y: number;
  pedestalW: number;
  pedestalH: number;
  pedestalRx: number;
  pedestalRy: number;
  rigSize: number;
  scale: number;
  accent: PedestalAccent;
  isActiveBeam: boolean;
  bounds: SpatialRect;
}

export interface SpatialArchive {
  members: SwarmLivingMember[];
  x: number;
  y: number;
  width: number;
  height: number;
  bounds: SpatialRect;
}

export interface SpatialFilament {
  id: string;
  targetKey: string;
  tier: 'primary' | 'secondary' | 'archive';
  accent: PedestalAccent;
  isActive: boolean;
  ribbonPath: string;
  centerPath: string;
  startX: number;
  startY: number;
  endX: number;
  endY: number;
}

export interface SwarmSpatialLayout {
  orientation: SpatialOrientation;
  worldW: number;
  worldH: number;
  alpha: SpatialAlpha;
  primaryNodes: SpatialNode[];
  secondaryNodes: SpatialNode[];
  allNodes: SpatialNode[];
  archivedMembers: SwarmLivingMember[];
  archive: SpatialArchive | null;
  filaments: SpatialFilament[];
  posByMember: Map<string, { x: number; y: number }>;
  minCenterDist: number;
}

// ── Horizontal (wide dock >= 660px) geometry constants ───────────────────
const HORIZ_PAD_X = 48;
const HORIZ_PAD_Y = 36;
const HORIZ_ALPHA_W = 196;
const HORIZ_ALPHA_RIG = 120;
const HORIZ_PRIMARY_W = 128;
const HORIZ_PRIMARY_RIG = 92;
const HORIZ_SECONDARY_W = 104;
const HORIZ_SECONDARY_RIG = 72;
const HORIZ_ARCHIVE_W = 268;
const HORIZ_ARCHIVE_H = 98;

// ── Vertical (portrait sidebar < 660px) geometry constants ───────────────
const VERT_PAD_X = 28;
const VERT_PAD_TOP = 24;
const VERT_PAD_BOTTOM = 24;
const VERT_ALPHA_W = 186;
const VERT_ALPHA_RIG = 108;
const VERT_PRIMARY_W = 120;
const VERT_PRIMARY_RIG = 86;
const VERT_SECONDARY_W = 96;
const VERT_SECONDARY_RIG = 68;
const VERT_ARCHIVE_W = 296;
const VERT_ARCHIVE_H = 82;

const SECONDARY_SCALE = 0.86;
const PRIMARY_ACCENT_POOL: readonly PedestalAccent[] = ['mint', 'cobalt', 'lilac', 'ochre'];

const STATUS_PRIORITY: Record<SwarmLivingMember['status'], number> = {
  needs_you: 0,
  issue: 1,
  working: 2,
  waiting_on: 3,
  parked: 4,
  done: 5,
  retired: 6,
  unborn: 7,
};

// Portrait-first RightDock slots (Alpha centered at [0, 0], cascading cleanly downward)
const VERT_PRIMARY_SLOTS: Record<number, ReadonlyArray<readonly [number, number]>> = {
  1: [[0, 186]],
  2: [
    [-104, 182],
    [104, 182],
  ],
  3: [
    [-124, 178],
    [124, 178],
    [0, 314],
  ],
  4: [
    [-112, 176],
    [112, 176],
    [-82, 316],
    [82, 316],
  ],
  5: [
    [-114, 176],
    [114, 176],
    [-114, 316],
    [114, 316],
    [0, 454],
  ],
};

const VERT_SECONDARY_SLOTS: Record<number, ReadonlyArray<readonly [number, number]>> = {
  1: [[0, 0]],
  2: [
    [-86, 0],
    [86, 0],
  ],
  3: [
    [-122, 0],
    [0, 12],
    [122, 0],
  ],
};

// Wide horizontal slots (Alpha on left-center, sweeping arcs to right)
const HORIZ_PRIMARY_SLOTS: Record<number, ReadonlyArray<readonly [number, number]>> = {
  1: [[262, -18]],
  2: [
    [258, -98],
    [272, 92],
  ],
  3: [
    [238, -142],
    [408, -50],
    [252, 62],
  ],
  4: [
    [226, -158],
    [386, -198],
    [546, -162],
    [694, -88],
  ],
  5: [
    [226, -162],
    [382, -204],
    [540, -196],
    [694, -138],
    [838, -46],
  ],
};

const HORIZ_SECONDARY_SLOTS: Record<number, ReadonlyArray<readonly [number, number]>> = {
  1: [[428, 36]],
  2: [
    [332, 34],
    [524, 48],
  ],
  3: [
    [268, 36],
    [432, 22],
    [596, 52],
  ],
  4: [
    [242, 38],
    [388, 20],
    [534, 38],
    [678, 82],
  ],
};

export function packIdentityProps(living: SwarmLivingMember) {
  let state: string = 'waiting_on';
  if (living.status === 'working') state = 'working';
  else if (living.status === 'done') state = 'done';
  else if (living.status === 'retired') state = 'killed';
  else if (living.status === 'needs_you') state = 'needs_you';
  else if (living.status === 'issue') state = 'issue';

  return {
    name: living.rawName,
    role: living.member.role,
    systemRole: living.member.systemRole,
    isCoordinator: living.isCoordinator,
    state,
    failureKind: living.member.failureKind,
    isStalled: living.status === 'issue',
  };
}

export function isSpatialMemberVisible(living: SwarmLivingMember, hideInactive: boolean): boolean {
  if (living.status === 'unborn') return false;
  if (!hideInactive) return true;
  const st = (living.member.state ?? 'waiting').toLowerCase();
  return st !== 'killed' && st !== 'stopped' && living.status !== 'retired';
}

export function rectsOverlap(a: SpatialRect, b: SpatialRect, gap = 0): boolean {
  return (
    a.x - gap < b.x + b.width &&
    a.x + a.width + gap > b.x &&
    a.y - gap < b.y + b.height &&
    a.y + a.height + gap > b.y
  );
}

function makeAlphaBounds(x: number, y: number, orientation: SpatialOrientation): SpatialRect {
  if (orientation === 'vertical') {
    return { x: x - 96, y: y - 94, width: 192, height: 174 };
  }
  return { x: x - 102, y: y - 122, width: 204, height: 210 };
}

function makeNodeBounds(
  x: number,
  y: number,
  tier: 'primary' | 'secondary',
  orientation: SpatialOrientation,
): SpatialRect {
  if (orientation === 'vertical') {
    if (tier === 'primary') {
      return { x: x - 62, y: y - 78, width: 124, height: 132 };
    }
    return { x: x - 52, y: y - 62, width: 104, height: 112 };
  }
  if (tier === 'primary') {
    return { x: x - 68, y: y - 100, width: 136, height: 162 };
  }
  return { x: x - 58, y: y - 80, width: 116, height: 128 };
}

function makeArchiveBounds(x: number, y: number, width: number, height: number): SpatialRect {
  return {
    x: x - width / 2,
    y: y - height / 2,
    width,
    height,
  };
}

function sortWorkersForSpatialArc(members: SwarmLivingMember[]): SwarmLivingMember[] {
  return [...members].sort((a, b) => {
    const rankDiff = (STATUS_PRIORITY[a.status] ?? 9) - (STATUS_PRIORITY[b.status] ?? 9);
    if (rankDiff !== 0) return rankDiff;
    const seqDiff = (b.lastSeq ?? -1) - (a.lastSeq ?? -1);
    if (seqDiff !== 0) return seqDiff;
    const postDiff = b.postCount - a.postCount;
    if (postDiff !== 0) return postDiff;
    return a.key.localeCompare(b.key);
  });
}

function resolveAlphaAccent(model: SwarmLivingModel): PedestalAccent {
  if (model.needsYou.length > 0 || model.issues.length > 0) return 'ochre';
  if (model.activeWorkers.length > 0) return 'mint';
  return 'cobalt';
}

function resolveNodeAccent(
  living: SwarmLivingMember,
  tier: 'primary' | 'secondary',
  index: number,
): PedestalAccent {
  if (tier === 'secondary') {
    if (living.status === 'issue' || living.status === 'needs_you') return 'ochre';
    return 'slate';
  }
  if (living.status === 'issue' || living.status === 'needs_you' || living.status === 'waiting_on') {
    return 'ochre';
  }
  if (living.status === 'working') {
    return index % 2 === 0 ? 'mint' : 'cobalt';
  }
  return PRIMARY_ACCENT_POOL[index % PRIMARY_ACCENT_POOL.length];
}

function quadPoint(
  x1: number,
  y1: number,
  cx: number,
  cy: number,
  x2: number,
  y2: number,
  t: number,
): [number, number] {
  const mt = 1 - t;
  return [
    mt * mt * x1 + 2 * mt * t * cx + t * t * x2,
    mt * mt * y1 + 2 * mt * t * cy + t * t * y2,
  ];
}

function quadTangent(
  x1: number,
  y1: number,
  cx: number,
  cy: number,
  x2: number,
  y2: number,
  t: number,
): [number, number] {
  const mt = 1 - t;
  return [
    2 * mt * (cx - x1) + 2 * t * (x2 - cx),
    2 * mt * (cy - y1) + 2 * t * (y2 - cy),
  ];
}

function computeControlPoint(x1: number, y1: number, x2: number, y2: number, bend: number): [number, number] {
  const dx = x2 - x1;
  const dy = y2 - y1;
  return [(x1 + x2) / 2 - dy * bend, (y1 + y2) / 2 + dx * bend];
}

export function buildCenterlinePath(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  bend = -0.14,
): string {
  const [cx, cy] = computeControlPoint(x1, y1, x2, y2, bend);
  return `M ${x1.toFixed(1)} ${y1.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${x2.toFixed(1)} ${y2.toFixed(1)}`;
}

/**
 * Generates a closed variable-width SVG ribbon path that flares gracefully at Alpha's 3D dais rim
 * and tapers smoothly to a crisp hairline at the target 3D pedestal rim.
 */
export function buildTaperedFilamentPath(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  startWidth = 5.4,
  endWidth = 1.2,
  bend = -0.14,
  steps = 16,
): string {
  const dx = x2 - x1;
  const dy = y2 - y1;
  if (Math.hypot(dx, dy) < 2) {
    return `M ${x1.toFixed(1)} ${y1.toFixed(1)} L ${x2.toFixed(1)} ${y2.toFixed(1)} Z`;
  }
  const [cx, cy] = computeControlPoint(x1, y1, x2, y2, bend);
  const left: string[] = [];
  const right: string[] = [];
  const safeSteps = Math.max(4, steps);

  for (let i = 0; i <= safeSteps; i += 1) {
    const t = i / safeSteps;
    const [px, py] = quadPoint(x1, y1, cx, cy, x2, y2, t);
    const [tx, ty] = quadTangent(x1, y1, cx, cy, x2, y2, t);
    const len = Math.hypot(tx, ty) || 1;
    const nx = -ty / len;
    const ny = tx / len;
    const halfW = 0.5 * (endWidth + (startWidth - endWidth) * Math.pow(1 - t, 1.45));
    left.push(`${(px + nx * halfW).toFixed(1)} ${(py + ny * halfW).toFixed(1)}`);
    right.push(`${(px - nx * halfW).toFixed(1)} ${(py - ny * halfW).toFixed(1)}`);
  }

  return `M ${left[0]} L ${left.slice(1).join(' L ')} L ${right.reverse().join(' L ')} Z`;
}

function projectToEllipseRim(
  targetX: number,
  targetY: number,
  rx: number,
  ry: number,
  fromX: number,
  fromY: number,
): [number, number] {
  const dx = fromX - targetX;
  const dy = fromY - targetY;
  const angle = Math.atan2(dy / ry, dx / rx);
  return [targetX + Math.cos(angle) * rx * 0.88, targetY + Math.sin(angle) * ry * 0.88];
}

function computeAlphaAnchorHorizontal(
  alpha: SpatialAlpha,
  slotIndex: number,
  slotTotal: number,
  targetY: number,
): [number, number] {
  const spread = slotTotal <= 1 ? 0 : (slotIndex / (slotTotal - 1) - 0.5) * 32;
  const verticalBias = Math.max(-14, Math.min(18, (targetY - alpha.y) * 0.06));
  return [
    alpha.x + alpha.daisW * 0.38,
    alpha.y + Math.max(-16, Math.min(20, spread * 0.55 + verticalBias)),
  ];
}

function computeAlphaAnchorVertical(
  alpha: SpatialAlpha,
  targetX: number,
): [number, number] {
  const dx = targetX - alpha.x;
  const clampedX = Math.max(-alpha.daisW * 0.39, Math.min(alpha.daisW * 0.39, dx * 0.44));
  // Anchor along Alpha's glowing outer front bevel so cables sweep cleanly around the nameplate
  const arcLift = Math.abs(clampedX) / Math.max(1, alpha.daisW * 0.39);
  return [alpha.x + clampedX, alpha.y + alpha.daisH * (0.26 - arcLift * 0.12)];
}

export function buildSwarmSpatialLayout(
  model: SwarmLivingModel,
  hideInactive = false,
  orientation: SpatialOrientation = 'vertical',
): SwarmSpatialLayout {
  const isVert = orientation === 'vertical';
  const visibleWorkers = Array.from(model.membersByKey.values()).filter(
    (m) => !m.isCoordinator && !m.isRoleWorker && isSpatialMemberVisible(m, hideInactive),
  );
  const sorted = sortWorkersForSpatialArc(visibleWorkers);

  const urgentCount = sorted.filter(
    (m) =>
      m.status === 'working' ||
      m.status === 'needs_you' ||
      m.status === 'issue' ||
      m.status === 'waiting_on',
  ).length;

  const primaryCount = Math.min(sorted.length, urgentCount >= 5 ? 5 : 4);
  const maxSecondary = isVert ? 3 : 4;
  const secondaryCount =
    sorted.length > primaryCount ? Math.min(maxSecondary, sorted.length - primaryCount) : 0;

  const primaryMembers = sorted.slice(0, primaryCount);
  const secondaryMembers = sorted.slice(primaryCount, primaryCount + secondaryCount);
  const archivedMembers = sorted.slice(primaryCount + secondaryCount);

  const beamTargets = new Set<string>(model.latestBeam?.to ?? []);
  const beamFrom = model.latestBeam?.from ?? '';

  const alphaW = isVert ? VERT_ALPHA_W : HORIZ_ALPHA_W;
  const alphaH = resolvePedestalHeightForWidth(alphaW);
  const alphaRig = isVert ? VERT_ALPHA_RIG : HORIZ_ALPHA_RIG;
  const primaryW = isVert ? VERT_PRIMARY_W : HORIZ_PRIMARY_W;
  const primaryH = resolvePedestalHeightForWidth(primaryW);
  const primaryRig = isVert ? VERT_PRIMARY_RIG : HORIZ_PRIMARY_RIG;
  const secondaryW = isVert ? VERT_SECONDARY_W : HORIZ_SECONDARY_W;
  const secondaryH = resolvePedestalHeightForWidth(secondaryW);
  const secondaryRig = isVert ? VERT_SECONDARY_RIG : HORIZ_SECONDARY_RIG;
  const archiveW = isVert ? VERT_ARCHIVE_W : HORIZ_ARCHIVE_W;
  const archiveH = isVert ? VERT_ARCHIVE_H : HORIZ_ARCHIVE_H;

  const relAlpha: SpatialAlpha = {
    living: model.coordinator,
    x: 0,
    y: 0,
    daisW: alphaW,
    daisH: alphaH,
    rigSize: alphaRig,
    accent: resolveAlphaAccent(model),
    isActive:
      model.activeWorkers.length > 0 ||
      model.coordinator.status === 'working' ||
      model.needsYou.length > 0,
    bounds: makeAlphaBounds(0, 0, orientation),
  };

  const primarySlots = (isVert ? VERT_PRIMARY_SLOTS : HORIZ_PRIMARY_SLOTS)[primaryMembers.length] ?? [];
  const relPrimary: SpatialNode[] = primaryMembers.map((living, idx) => {
    const [x, y] = primarySlots[idx] ?? (isVert ? [0, 180 + idx * 140] : [250 + idx * 150, -140]);
    return {
      living,
      tier: 'primary',
      x,
      y,
      pedestalW: primaryW,
      pedestalH: primaryH,
      pedestalRx: Math.round(primaryW * 0.42),
      pedestalRy: Math.round(primaryH * 0.28),
      rigSize: primaryRig,
      scale: 1,
      accent: resolveNodeAccent(living, 'primary', idx),
      isActiveBeam:
        living.status === 'working' || beamTargets.has(living.key) || beamFrom === living.key,
      bounds: makeNodeBounds(x, y, 'primary', orientation),
    };
  });

  const primaryBottom = relPrimary.reduce(
    (max, n) => Math.max(max, n.bounds.y + n.bounds.height),
    relAlpha.bounds.y + relAlpha.bounds.height,
  );

  const secondarySlots = (isVert ? VERT_SECONDARY_SLOTS : HORIZ_SECONDARY_SLOTS)[secondaryMembers.length] ?? [];
  const vertSecondaryBaseY = primaryBottom + 74;
  const horizSecondaryYOffset = primaryMembers.length >= 5 ? 10 : 0;

  const relSecondary: SpatialNode[] = secondaryMembers.map((living, idx) => {
    const [rawX, rawY] = secondarySlots[idx] ?? (isVert ? [0, 0] : [240 + idx * 144, 34]);
    const x = rawX;
    const y = isVert ? vertSecondaryBaseY + rawY : rawY + horizSecondaryYOffset;
    return {
      living,
      tier: 'secondary',
      x,
      y,
      pedestalW: secondaryW,
      pedestalH: secondaryH,
      pedestalRx: Math.round(secondaryW * 0.42),
      pedestalRy: Math.round(secondaryH * 0.28),
      rigSize: secondaryRig,
      scale: SECONDARY_SCALE,
      accent: resolveNodeAccent(living, 'secondary', idx),
      isActiveBeam: beamTargets.has(living.key) || beamFrom === living.key,
      bounds: makeNodeBounds(x, y, 'secondary', orientation),
    };
  });

  // Safe placement for translucent Archive Capsule
  let relArchive: SpatialArchive | null = null;
  if (archivedMembers.length > 0) {
    const lowerFloor = relSecondary.reduce(
      (max, n) => Math.max(max, n.bounds.y + n.bounds.height),
      primaryBottom,
    );
    const archX = isVert ? 0 : 464;
    const archY = isVert
      ? lowerFloor + 18 + archiveH / 2
      : Math.max(204, lowerFloor + 24 + archiveH / 2);
    relArchive = {
      members: archivedMembers,
      x: archX,
      y: archY,
      width: archiveW,
      height: archiveH,
      bounds: makeArchiveBounds(archX, archY, archiveW, archiveH),
    };
  }

  // Normalize relative coordinates to positive world coordinates
  const allBounds: SpatialRect[] = [
    relAlpha.bounds,
    ...relPrimary.map((n) => n.bounds),
    ...relSecondary.map((n) => n.bounds),
    ...(relArchive ? [relArchive.bounds] : []),
  ];
  const minX = Math.min(...allBounds.map((b) => b.x));
  const maxX = Math.max(...allBounds.map((b) => b.x + b.width));
  const minY = Math.min(...allBounds.map((b) => b.y));
  const maxY = Math.max(...allBounds.map((b) => b.y + b.height));

  const padX = isVert ? VERT_PAD_X : HORIZ_PAD_X;
  const padTop = isVert ? VERT_PAD_TOP : HORIZ_PAD_Y;
  const padBottom = isVert ? VERT_PAD_BOTTOM : HORIZ_PAD_Y;

  const contentW = maxX - minX + padX * 2;
  const contentH = maxY - minY + padTop + padBottom;
  const worldW = Math.max(isVert ? 340 : 380, Math.round(contentW));
  const worldH = Math.max(280, Math.round(contentH));

  const extraX = (worldW - contentW) / 2;
  const extraY = (worldH - contentH) / 2;
  const shiftX = -minX + padX + extraX;
  const shiftY = -minY + padTop + extraY;

  const alpha: SpatialAlpha = {
    ...relAlpha,
    x: relAlpha.x + shiftX,
    y: relAlpha.y + shiftY,
    bounds: {
      ...relAlpha.bounds,
      x: relAlpha.bounds.x + shiftX,
      y: relAlpha.bounds.y + shiftY,
    },
  };

  const shiftNode = (n: SpatialNode): SpatialNode => ({
    ...n,
    x: n.x + shiftX,
    y: n.y + shiftY,
    bounds: { ...n.bounds, x: n.bounds.x + shiftX, y: n.bounds.y + shiftY },
  });

  const primaryNodes = relPrimary.map(shiftNode);
  const secondaryNodes = relSecondary.map(shiftNode);
  const allNodes = [...primaryNodes, ...secondaryNodes];

  const archive: SpatialArchive | null = relArchive
    ? {
        ...relArchive,
        x: relArchive.x + shiftX,
        y: relArchive.y + shiftY,
        bounds: {
          ...relArchive.bounds,
          x: relArchive.bounds.x + shiftX,
          y: relArchive.bounds.y + shiftY,
        },
      }
    : null;

  const posByMember = new Map<string, { x: number; y: number }>();
  posByMember.set('coordinator', { x: alpha.x, y: alpha.y });
  for (const node of allNodes) {
    posByMember.set(node.living.key, { x: node.x, y: node.y });
  }
  if (archive) {
    for (const member of archive.members) {
      posByMember.set(member.key, { x: archive.x, y: archive.y });
    }
  }

  // Build tapered luminous filaments from Alpha's 3D dais rim to each 3D pedestal + archive capsule
  const totalFilamentTargets = allNodes.length + (archive ? 1 : 0);
  const filaments: SpatialFilament[] = [];

  primaryNodes.forEach((node, idx) => {
    const [sx, sy] = isVert
      ? computeAlphaAnchorVertical(alpha, node.x)
      : computeAlphaAnchorHorizontal(alpha, idx, totalFilamentTargets, node.y);
    const [ex, ey] = projectToEllipseRim(node.x, node.y, node.pedestalRx, node.pedestalRy, sx, sy);
    const bend = isVert
      ? node.x < alpha.x
        ? 0.16
        : node.x > alpha.x
          ? -0.16
          : 0.04
      : node.y < alpha.y
        ? -0.14
        : 0.12;
    filaments.push({
      id: `fil-${node.living.key}`,
      targetKey: node.living.key,
      tier: 'primary',
      accent: node.accent,
      isActive: node.isActiveBeam,
      ribbonPath: buildTaperedFilamentPath(sx, sy, ex, ey, isVert ? 4.8 : 5.6, 1.2, bend),
      centerPath: buildCenterlinePath(sx, sy, ex, ey, bend),
      startX: sx,
      startY: sy,
      endX: ex,
      endY: ey,
    });
  });

  secondaryNodes.forEach((node, idx) => {
    const [sx, sy] = isVert
      ? computeAlphaAnchorVertical(alpha, node.x)
      : computeAlphaAnchorHorizontal(alpha, primaryNodes.length + idx, totalFilamentTargets, node.y);
    const [ex, ey] = projectToEllipseRim(node.x, node.y, node.pedestalRx, node.pedestalRy, sx, sy);
    const bend = isVert
      ? node.x < alpha.x
        ? 0.14
        : node.x > alpha.x
          ? -0.14
          : 0
      : 0.13;
    filaments.push({
      id: `fil-${node.living.key}`,
      targetKey: node.living.key,
      tier: 'secondary',
      accent: node.accent,
      isActive: node.isActiveBeam,
      ribbonPath: buildTaperedFilamentPath(sx, sy, ex, ey, 3.6, 0.95, bend),
      centerPath: buildCenterlinePath(sx, sy, ex, ey, bend),
      startX: sx,
      startY: sy,
      endX: ex,
      endY: ey,
    });
  });

  if (archive) {
    const [sx, sy] = isVert
      ? [alpha.x, alpha.y + alpha.daisH * 0.28]
      : computeAlphaAnchorHorizontal(alpha, allNodes.length, totalFilamentTargets, archive.y);
    const ex = isVert ? archive.x : archive.x - archive.width / 2 + 6;
    const ey = isVert ? archive.y - archive.height / 2 + 2 : archive.y;
    const bend = isVert ? 0 : 0.2;
    filaments.push({
      id: 'fil-archive-capsule',
      targetKey: '__archive__',
      tier: 'archive',
      accent: 'slate',
      isActive: false,
      ribbonPath: buildTaperedFilamentPath(sx, sy, ex, ey, 3.0, 0.85, bend),
      centerPath: buildCenterlinePath(sx, sy, ex, ey, bend),
      startX: sx,
      startY: sy,
      endX: ex,
      endY: ey,
    });
  }

  const centers: Array<{ x: number; y: number }> = [
    { x: alpha.x, y: alpha.y },
    ...allNodes.map((n) => ({ x: n.x, y: n.y })),
  ];
  let minCenterDist = Number.POSITIVE_INFINITY;
  for (let i = 0; i < centers.length; i += 1) {
    for (let j = i + 1; j < centers.length; j += 1) {
      const d = Math.hypot(centers[i].x - centers[j].x, centers[i].y - centers[j].y);
      if (d < minCenterDist) minCenterDist = d;
    }
  }

  return {
    orientation,
    worldW,
    worldH,
    alpha,
    primaryNodes,
    secondaryNodes,
    allNodes,
    archivedMembers,
    archive,
    filaments,
    posByMember,
    minCenterDist: Number.isFinite(minCenterDist) ? Math.round(minCenterDist) : 0,
  };
}
