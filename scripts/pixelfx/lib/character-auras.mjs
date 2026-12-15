#!/usr/bin/env node
/**
 * Kite On-Demand Per-Character Phase Aura Generator (`.kite/tools/pixelfx`).
 *
 * Bakes bespoke 64x64 x 12f @ 12fps depth-layered (`back` + `front`) signature
 * pixel-art auras into downloadable Character Packs (`template-packs/characters/<id>/auras/`).
 *
 * Coordinate contract (matches ArgosEmblemOrb & PixelFxArgosStage):
 * - Frame size: 64x64, origin: [32, 50]
 * - Local x in [-32, 31], y in [-50, 13]
 * - Ground / feet plane: y = 0
 * - Center actor safe zone on `front` layer: x in [-11, 11], y in [-34, -8]
 *   (kept clean so character face/hair stays 100% legible at 72px and 112px).
 * - Seamless 1.0s loop: duration = 1.0, t = frame / 12, zero Math.random.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../../..');
const PIXELFX_ROOT = path.join(REPO_ROOT, '.kite/tools/pixelfx');

const coreUrl = pathToFileURL(path.join(PIXELFX_ROOT, 'src/core/index.js')).href;
const pngUrl = pathToFileURL(path.join(PIXELFX_ROOT, 'tools/lib/png.mjs')).href;
const fxlibUrl = pathToFileURL(path.join(PIXELFX_ROOT, 'tools/lib/fxlib.mjs')).href;

const { createFrame, clearFrame, painterFor, composite, fit, cycle, lerp, clamp, TAU, WHITE, rng } =
  await import(coreUrl);
const { encodePNG } = await import(pngUrl);
const { edgeFade } = await import(fxlibUrl);

export const AURA_WIDTH = 64;
export const AURA_HEIGHT = 64;
export const AURA_ORIGIN = [32, 50];
export const AURA_FRAMES = 12;
export const AURA_FPS = 12;
export const AURA_DURATION = 1.0;

export const AURA_ARCHETYPES = [
  'coordinator',
  'alpha',
  'tracker',
  'hunter',
  'sentinel',
  'arctic',
  'watcher',
];

export const AURA_PHASES = ['idle', 'active', 'surge', 'alert'];

/* ============================================================================
   CURATED 8-STOP PIXEL-ART COLOR RAMPS (dark edge -> bright core)
   Darker C[0..2] ensure crisp silhouette readability on Light AND Dark themes.
   ============================================================================ */

const RAMPS = {
  gold: ['#422006', '#78350f', '#b45309', '#d97706', '#f59e0b', '#facc15', '#fef08a', '#ffffff'],
  ssjBlue: ['#082f49', '#0c4a6e', '#0369a1', '#0284c7', '#38bdf8', '#7dd3fc', '#e0f2fe', '#ffffff'],
  crimson: ['#450a0a', '#7f1d1d', '#991b1b', '#dc2626', '#ef4444', '#f87171', '#fecaca', '#ffffff'],
  fire: ['#431407', '#7c2d12', '#c2410c', '#ea580c', '#f97316', '#fb923c', '#fed7aa', '#ffffff'],
  steam: ['#4c0519', '#881337', '#be123c', '#e11d48', '#fb7185', '#fda4af', '#ffe4e6', '#ffffff'],
  cyan: ['#083344', '#164e63', '#0e7490', '#06b6d4', '#22d3ee', '#67e8f9', '#cffafe', '#ffffff'],
  azure: ['#172554', '#1e3a8a', '#1d4ed8', '#2563eb', '#3b82f6', '#60a5fa', '#bfdbfe', '#ffffff'],
  emerald: ['#022c22', '#064e3b', '#047857', '#059669', '#10b981', '#34d399', '#a7f3d0', '#ffffff'],
  leaf: ['#052e16', '#14532d', '#15803d', '#16a34a', '#22c55e', '#4ade80', '#bbf7d0', '#ffffff'],
  violet: ['#2e1065', '#4c1d95', '#6d28d9', '#7c3aed', '#a855f7', '#c084fc', '#e9d5ff', '#ffffff'],
  magenta: ['#4a044e', '#701a75', '#86198f', '#a21caf', '#c026d3', '#e879f9', '#f5d0fe', '#ffffff'],
  indigo: ['#1e1b4b', '#312e81', '#3730a3', '#4f46e5', '#6366f1', '#818cf8', '#c7d2fe', '#ffffff'],
  silver: ['#0f172a', '#1e293b', '#334155', '#475569', '#64748b', '#94a3b8', '#e2e8f0', '#ffffff'],
  blackCrimson: ['#050509', '#0d0c14', '#18131d', '#991b1b', '#dc2626', '#ef4444', '#fca5a5', '#ffffff'],
  ice: ['#0c2240', '#1e3a5f', '#1d4ed8', '#3b82f6', '#60a5fa', '#93c5fd', '#e0f2fe', '#ffffff'],
};

const FITTED_RAMPS = Object.fromEntries(
  Object.entries(RAMPS).map(([k, v]) => [k, fit(v, 8)]),
);

function getRamp(name) {
  return FITTED_RAMPS[name] ?? FITTED_RAMPS.gold;
}

/* ============================================================================
   SHARED PIXEL-ART PRIMITIVES (seamlessly looping on D = 1.0)
   ============================================================================ */

function inFaceSafeZone(x, y) {
  return Math.abs(x) <= 11 && y >= -34 && y <= -8;
}

/** Draw an elliptical ground energy ring split into far (back) and near (front) halves. */
function drawGroundRing(p, ph, C, near, opts = {}) {
  const rx = opts.rx ?? 21;
  const ry = opts.ry ?? 5.5;
  const py = opts.py ?? 1;
  const rippleCount = opts.ripples ?? 1;
  const dashMask = opts.dashed ?? false;
  const n = Math.max(48, Math.ceil(rx * 3.5));

  for (let i = 0; i < n; i += 1) {
    if (dashMask && (i & 2)) continue;
    const a = (i / n) * TAU;
    const sa = Math.sin(a);
    if ((sa >= 0) !== near) continue;
    const x = Math.cos(a) * rx;
    const y = py + sa * ry;
    const glint = Math.abs((((a - ph * TAU + Math.PI * 3) % TAU) - Math.PI));
    const col = glint < 0.35 ? WHITE : near ? C[5] : C[3];
    p.px(x, y, col);
    if (opts.thick && near) {
      p.px(x, y + 1, C[2]);
    }
  }

  for (let r = 0; r < rippleCount; r += 1) {
    const k = (ph + r / rippleCount) % 1;
    const rrx = lerp(7, rx + 3, k);
    const rry = rrx * (ry / rx);
    const rn = Math.max(28, Math.ceil(rrx * 3));
    const col = k < 0.25 ? C[6] : k < 0.65 ? C[4] : C[2];
    for (let i = 0; i < rn; i += 1) {
      if (k > 0.68 && (i & 1)) continue;
      const a = (i / rn) * TAU;
      const sa = Math.sin(a);
      if ((sa >= 0) !== near) continue;
      p.px(Math.cos(a) * rrx, py + sa * rry, col);
    }
  }
}

/** Draw a crisp jagged flame tongue rising from (bx, by) to height h with dark outline + bright core. */
function drawFlameTongue(p, bx, by, baseW, height, lean, sway, C, darkCore = false) {
  const steps = Math.max(6, Math.ceil(height));
  for (let i = 0; i <= steps; i += 1) {
    const u = i / steps; // 0 = base, 1 = sharp tip
    const y = by - u * height;
    // Taper to a crisp flame tip with subtle S-wave flicker
    const taper = Math.pow(1 - u, 0.72);
    const halfW = baseW * taper;
    const cx = bx + lean * u + Math.sin(u * Math.PI * 1.6 + sway) * (1.4 * u);
    const x0 = Math.floor(cx - halfW);
    const x1 = Math.ceil(cx + halfW);
    for (let x = x0; x <= x1; x += 1) {
      const dist = halfW > 0.1 ? Math.abs(x - cx) / halfW : 0;
      if (dist > 1.05) continue;
      let col;
      if (darkCore) {
        // Bankai / Haki style: vivid bright flame rim enclosing jet-black inner core
        if (dist > 0.72 || u > 0.78) col = u > 0.85 ? C[6] : C[5];
        else if (dist > 0.52) col = C[4];
        else col = C[0];
      } else {
        if (dist > 0.78 || u > 0.88) col = C[2];
        else if (dist > 0.55 || u > 0.68) col = C[4];
        else if (dist > 0.26 || u > 0.42) col = C[5];
        else col = u < 0.28 ? WHITE : C[6];
      }
      p.px(x, y, col);
    }
  }
}

/** Draw a jagged pixel lightning bolt between (x0,y0) and (x1,y1) with optional dark outline for contrast. */
function drawLightningBolt(p, x0, y0, x1, y1, jitter, seed, C, opts = {}) {
  const segs = opts.segs ?? 5;
  const r = rng(seed);
  const pts = [[x0, y0]];
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len;
  const ny = dx / len;
  for (let i = 1; i < segs; i += 1) {
    const u = i / segs;
    const off = r.range(-jitter, jitter) * Math.sin(u * Math.PI);
    pts.push([x0 + dx * u + nx * off, y0 + dy * u + ny * off]);
  }
  pts.push([x1, y1]);

  if (opts.outlineCol) {
    for (let i = 1; i < pts.length; i += 1) {
      const [ax, ay] = pts[i - 1];
      const [bx, by] = pts[i];
      p.line(ax - 1, ay, bx - 1, by, opts.outlineCol);
      p.line(ax + 1, ay, bx + 1, by, opts.outlineCol);
      p.line(ax, ay - 1, bx, by - 1, opts.outlineCol);
      p.line(ax, ay + 1, bx, by + 1, opts.outlineCol);
    }
  }

  const coreCol = opts.coreCol ?? WHITE;
  const rimCol = opts.rimCol ?? C[5];
  for (let i = 1; i < pts.length; i += 1) {
    const [ax, ay] = pts[i - 1];
    const [bx, by] = pts[i];
    if (opts.thick) {
      p.line(ax + 1, ay, bx + 1, by, rimCol);
    }
    p.line(ax, ay, bx, by, (u) => (u > 0.2 && u < 0.8 ? coreCol : rimCol));
    if (opts.glowK > 0) {
      p.glowLine(ax, ay, bx, by, 3.5, C[4], opts.glowK);
    }
  }

  // Optional tiny branch
  if (opts.branch && pts.length >= 4) {
    const [mx, my] = pts[Math.floor(pts.length / 2)];
    const bdx = r.range(-6, 6);
    const bdy = r.range(-6, 4);
    if (opts.outlineCol) {
      p.line(mx + 1, my, mx + bdx + 1, my + bdy, opts.outlineCol);
    }
    p.line(mx, my, mx + bdx, my + bdy, rimCol);
  }
}

/** Draw a 4-point pixel star sparkle at (x, y). */
function drawStarSpark(p, x, y, size, C, bright = true) {
  p.px(x, y, bright ? WHITE : C[6]);
  if (size >= 1) {
    p.px(x - 1, y, C[5]);
    p.px(x + 1, y, C[5]);
    p.px(x, y - 1, C[5]);
    p.px(x, y + 1, C[5]);
  }
  if (size >= 2) {
    p.px(x - 2, y, C[3]);
    p.px(x + 2, y, C[3]);
    p.px(x, y - 2, C[3]);
    p.px(x, y + 2, C[3]);
  }
}

/** Seamless rising sparks/embers respecting the front face-safe zone. */
function drawRisingSparks(p, t, C, seed, near, opts = {}) {
  const count = opts.count ?? 12;
  const minR = opts.minR ?? 6;
  const maxR = opts.maxR ?? 22;
  const minY = opts.minY ?? 2;
  const maxY = opts.maxY ?? -42;
  const starChance = opts.starChance ?? 0.25;
  const glowK = opts.glowK ?? 0.22;

  cycle(
    t,
    AURA_DURATION,
    count,
    seed + (near ? 97 : 13),
    (r) => r.range(0.45, 0.95),
    (age, life, r) => {
      const k = clamp(age / life, 0, 1);
      const ang = r.range(0, TAU);
      const rad = r.range(minR, maxR);
      const drift = Math.sin(k * TAU + r.range(0, TAU)) * (opts.drift ?? 2.2);
      const x = Math.cos(ang) * rad + drift;
      const y = lerp(minY, maxY, Math.pow(k, 0.85));
      if (near && inFaceSafeZone(x, y)) return;
      const col = k < 0.2 ? WHITE : k < 0.55 ? C[5] : k < 0.82 ? C[3] : C[2];
      if (r.chance(starChance) && k > 0.12 && k < 0.65) {
        drawStarSpark(p, x, y, 1, C, k < 0.35);
      } else {
        p.px(x, y, col);
        if (k < 0.5 && opts.tail) {
          p.px(x, y + 1, C[3]);
        }
      }
      if (near && glowK > 0 && k < 0.5) {
        p.glow(x, y, 3.2, C[4], glowK);
      }
    },
  );
}

/** Draw a tapered crescent slash / wind arc around center (cx, cy). */
function drawCrescentArc(p, cx, cy, r, maxW, a0, a1, C, bright = true) {
  p.arc(
    cx,
    cy,
    r,
    (u) => Math.sin(u * Math.PI) * maxW,
    a0,
    a1,
    (u, v) => {
      if (v > 0.72 && bright && u > 0.2 && u < 0.8) return WHITE;
      if (v > 0.45) return C[5];
      if (v > 0.2) return C[4];
      return C[2];
    },
  );
}

/* ============================================================================
   BESPOKE AURA STYLE ENGINES (14 DISTINCT VISUAL GRAMMARS)
   ============================================================================ */

/** 1. KI FLAMES — Goku SSJ / SSJ2 Blue / Kaioken, Charizard Dragonfire, Kurama */
function renderKiFlames(p, t, ph, near, spec) {
  const C = getRamp(spec.ramp);
  const C2 = spec.ramp2 ? getRamp(spec.ramp2) : null;
  const phase = spec.phase;
  const seed = spec.seed;

  if (phase === 'idle') {
    if (!near) {
      p.glow(0, -14, 18, C[4], 0.18 + 0.05 * Math.sin(ph * TAU));
      drawGroundRing(p, ph, C, false, { rx: 17, ry: 4.5, py: 2, ripples: 0, dashed: true });
      // Calm golden Ki wisps rising softly along left/right flanks
      for (let i = 0; i < 4; i += 1) {
        const side = i % 2 === 0 ? -1 : 1;
        const bx = side * (11 + Math.floor(i / 2) * 5);
        const h = 11 + 4 * Math.sin(ph * TAU + i * 1.7);
        drawFlameTongue(p, bx, 1, 2.2, h, side * 1.4, ph * TAU + i, C);
      }
    } else {
      drawGroundRing(p, ph, C, true, { rx: 17, ry: 4.5, py: 2, ripples: 0, dashed: true });
      drawRisingSparks(p, t, C, seed, true, { count: 8, minR: 11, maxR: 21, maxY: -36, glowK: 0.16 });
    }
    return;
  }

  // active / surge / alert: Iconic blazing jagged Ki flame tongues!
  const isSurge = phase === 'surge';
  const isAlert = phase === 'alert';
  const flameScale = isSurge ? 1.18 : isAlert ? 1.12 : 1.0;

  if (!near) {
    // Rich radiant Ki core behind the hero
    p.glow(0, -18, 25, C[4], (isSurge ? 0.34 : 0.28) + 0.06 * Math.sin(ph * TAU * 2));
    drawGroundRing(p, ph, C, false, { rx: 22, ry: 5.5, py: 2, ripples: isSurge ? 2 : 1, thick: true });

    // Unified organic arched inner Ki aura envelope so flame tongues fuse into one cohesive DBZ silhouette
    const envPulse = Math.sin(ph * TAU * 2) * 1.2;
    p.shade(-21, -40, 21, 3, (x, y, o) => {
      if (y > 2.5) return;
      const rx = 17.2 + envPulse + Math.sin(y * 0.36 + ph * TAU * 2 + (x > 0 ? 1.2 : 0)) * 1.3;
      const ny = (y + 14) / 24;
      const d2 = (x / Math.max(2, rx)) ** 2 + Math.max(0, -ny) ** 2.2;
      if (d2 > 1.0) return;
      const d = Math.sqrt(d2);
      if (d > 0.86) o.c = C[2];
      else if (d > 0.66) o.c = C[4];
      else if (d > 0.38) o.c = C[5];
      else o.c = C[6];
    });

    // Outer flanking jagged flame spears (9 tongues flaring cleanly out of the Ki envelope)
    const tongues = [
      { x: -18, w: 3.4, h: 21, lean: -3.5, freq: 2 },
      { x: -14, w: 4.0, h: 31, lean: -2.4, freq: 1 },
      { x: -9, w: 4.4, h: 38, lean: -1.2, freq: 2 },
      { x: -4, w: 4.2, h: 41, lean: -0.5, freq: 1 },
      { x: 0, w: 4.8, h: 43, lean: 0, freq: 2 },
      { x: 4, w: 4.2, h: 41, lean: 0.5, freq: 1 },
      { x: 9, w: 4.4, h: 38, lean: 1.2, freq: 2 },
      { x: 14, w: 4.0, h: 31, lean: 2.4, freq: 1 },
      { x: 18, w: 3.4, h: 21, lean: 3.5, freq: 2 },
    ];
    for (let i = 0; i < tongues.length; i += 1) {
      const tg = tongues[i];
      const pulse = Math.sin(ph * TAU * tg.freq + i * 1.15);
      const h = clamp(tg.h * flameScale + pulse * 3.8, 10, 44);
      const rampUse = C2 && i % 2 === 1 ? C2 : C;
      drawFlameTongue(p, tg.x, 3, tg.w, h, tg.lean, ph * TAU * 2 + i * 0.9, rampUse);
    }

    // Back-layer lightning arcs on surge (SSJ2 / SSJ Blue Overdrive)
    if (isSurge) {
      const fIdx = Math.floor(ph * AURA_FRAMES);
      const boltC = C2 ?? C;
      drawLightningBolt(p, -22, -4, -14, -37, 4.2, seed + fIdx * 7 + 1, boltC, {
        segs: 6,
        branch: true,
        glowK: 0.25,
        outlineCol: boltC[1],
      });
      drawLightningBolt(p, 22, -2, 14, -35, 4.2, seed + fIdx * 7 + 3, boltC, {
        segs: 6,
        branch: true,
        glowK: 0.25,
        outlineCol: boltC[1],
      });
    }
  } else {
    // Front layer: ground shockwave + crisp wispy flank flame licks + rising sparks
    drawGroundRing(p, ph, C, true, { rx: 22, ry: 5.5, py: 2, ripples: isSurge ? 2 : 1, thick: true });

    // Low foreground flame licks near feet & outer edges (never blocking face!)
    const frontLicks = [
      { x: -16, w: 2.6, h: 13, lean: -2.0 },
      { x: -12, w: 2.2, h: 9, lean: -1.0 },
      { x: 12, w: 2.2, h: 9, lean: 1.0 },
      { x: 16, w: 2.6, h: 13, lean: 2.0 },
    ];
    for (let i = 0; i < frontLicks.length; i += 1) {
      const lk = frontLicks[i];
      const h = lk.h + 3.2 * Math.sin(ph * TAU * 2 + i * 1.6);
      drawFlameTongue(p, lk.x, 4, lk.w, h, lk.lean, ph * TAU * 2 + i, C);
    }

    drawRisingSparks(p, t, C2 ?? C, seed, true, {
      count: isSurge ? 18 : 14,
      minR: 12,
      maxR: 25,
      maxY: -44,
      tail: true,
      starChance: 0.35,
      glowK: 0.22,
    });

    // Crisp foreground lightning crackles snapping across outer flanks on surge/alert
    if (isSurge || isAlert) {
      const fIdx = Math.floor(ph * AURA_FRAMES);
      const boltC = isSurge ? (C2 ?? C) : C;
      if (fIdx % 2 === 0) {
        drawLightningBolt(p, -22, -16, -13, -32, 3.2, seed + fIdx * 11 + 5, boltC, {
          segs: 4,
          glowK: 0.28,
          outlineCol: boltC[1],
        });
      } else {
        drawLightningBolt(p, 22, -14, 13, -30, 3.2, seed + fIdx * 11 + 9, boltC, {
          segs: 4,
          glowK: 0.28,
          outlineCol: boltC[1],
        });
      }
      // Occasional fast low lightning crackle across feet
      if (fIdx % 3 === 0) {
        drawLightningBolt(p, -15, 1, 15, -3, 2.4, seed + fIdx * 13 + 2, boltC, {
          segs: 5,
          glowK: 0.22,
        });
      }
    }
  }
}

/** 2. RASENGAN VORTEX & KURAMA CLOAK — Naruto */
function renderRasenganKurama(p, t, ph, near, spec) {
  const C = getRamp(spec.ramp);
  const phase = spec.phase;
  const seed = spec.seed;

  if (phase === 'idle') {
    // Drifting Konoha wind currents & fluttering pixel leaves
    if (!near) {
      p.glow(0, -14, 16, C[4], 0.14);
      drawCrescentArc(p, 0, -16, 20, 1.5, ph * TAU, ph * TAU + 1.4, C, false);
    } else {
      cycle(t, AURA_DURATION, 7, seed + 5, (r) => r.range(0.65, 1.0), (age, life, r) => {
        const k = clamp(age / life, 0, 1);
        const a = k * TAU + r.range(0, TAU);
        const x = Math.cos(a) * lerp(14, 23, Math.sin(k * Math.PI));
        const y = lerp(0, -38, k) + Math.sin(a * 2) * 3;
        if (inFaceSafeZone(x, y)) return;
        const leafC = getRamp('leaf');
        p.px(x, y, leafC[5]);
        p.px(x + 1, y - 1, leafC[4]);
        p.px(x - 1, y, leafC[2]);
      });
    }
    return;
  }

  if (phase === 'active') {
    // Swirling cyan Rasengan chakra vortex!
    if (!near) {
      p.glow(0, -18, 22, C[4], 0.28 + 0.06 * Math.sin(ph * TAU * 2));
      drawGroundRing(p, ph, C, false, { rx: 20, ry: 5, py: 2, ripples: 1 });
      // Swirling helical chakra bands climbing behind Naruto
      for (let s = 0; s < 3; s += 1) {
        const baseA = ph * TAU + (s / 3) * TAU;
        for (let i = 0; i < 36; i += 1) {
          const u = i / 35;
          const a = baseA + u * TAU * 1.4;
          if (Math.sin(a) >= 0) continue; // back half only
          const rad = lerp(21, 13, u);
          const x = Math.cos(a) * rad;
          const y = lerp(2, -38, u) + Math.sin(a) * 3.5;
          p.px(x, y, u > 0.7 ? C[6] : C[5]);
          p.px(x, y + 1, C[3]);
        }
      }
    } else {
      drawGroundRing(p, ph, C, true, { rx: 20, ry: 5, py: 2, ripples: 1 });
      // Lower front swirl sweep & fast orbiting chakra beads
      for (let s = 0; s < 3; s += 1) {
        const baseA = ph * TAU + (s / 3) * TAU;
        for (let i = 0; i < 36; i += 1) {
          const u = i / 35;
          const a = baseA + u * TAU * 1.4;
          if (Math.sin(a) < 0) continue; // front half only
          const rad = lerp(21, 14, u);
          const x = Math.cos(a) * rad;
          const y = lerp(2, -38, u) + Math.sin(a) * 3.5;
          if (inFaceSafeZone(x, y)) continue;
          p.px(x, y, i % 5 === 0 ? WHITE : C[5]);
          if (i % 7 === 0) p.glow(x, y, 3, C[4], 0.22);
        }
      }
      drawRisingSparks(p, t, C, seed, true, { count: 10, minR: 13, maxR: 23, glowK: 0.2 });
    }
    return;
  }

  // surge (Kurama Nine-Tails fiery cloak) or alert (crimson Bijuu flare)
  const isSurge = phase === 'surge';
  if (!near) {
    p.glow(0, -18, 25, C[4], 0.34);
    drawGroundRing(p, ph, C, false, { rx: 22, ry: 5.5, py: 2, ripples: 2, thick: true });
    // Sweeping fox-tail flame plumes fanning left & right behind Naruto!
    const tails = [
      { x: -17, w: 3.8, h: 26, lean: -7.5 },
      { x: -13, w: 4.5, h: 36, lean: -5.0 },
      { x: -7, w: 4.8, h: 42, lean: -2.0 },
      { x: 0, w: 4.6, h: 44, lean: 0 },
      { x: 7, w: 4.8, h: 42, lean: 2.0 },
      { x: 13, w: 4.5, h: 36, lean: 5.0 },
      { x: 17, w: 3.8, h: 26, lean: 7.5 },
    ];
    for (let i = 0; i < tails.length; i += 1) {
      const tl = tails[i];
      const wave = Math.sin(ph * TAU * 2 + i * 0.9) * 3.5;
      drawFlameTongue(p, tl.x, 2, tl.w, tl.h + wave, tl.lean + wave * 0.4, ph * TAU * 2 + i, C, !isSurge);
    }
  } else {
    drawGroundRing(p, ph, C, true, { rx: 22, ry: 5.5, py: 2, ripples: 2, thick: true });
    drawFlameTongue(p, -16, 4, 2.5, 14 + 2.5 * Math.sin(ph * TAU * 2), -2.5, ph * TAU, C);
    drawFlameTongue(p, 16, 4, 2.5, 14 + 2.5 * Math.cos(ph * TAU * 2), 2.5, ph * TAU + 1.4, C);
    drawRisingSparks(p, t, C, seed, true, { count: 16, minR: 13, maxR: 25, tail: true, glowK: 0.25 });
  }
}

/** 3. STEAM & CONQUEROR'S HAKI — Luffy */
function renderSteamHaki(p, t, ph, near, spec) {
  const C = getRamp(spec.ramp);
  const phase = spec.phase;
  const seed = spec.seed;

  if (phase === 'idle') {
    if (!near) {
      p.glow(0, -14, 15, C[4], 0.14);
    }
    drawRisingSparks(p, t, C, seed, near, { count: 7, minR: 10, maxR: 21, maxY: -36, starChance: 0.4, glowK: 0.16 });
    return;
  }

  if (phase === 'active') {
    // Gear 2 pressurized pinkish-white steam puffs!
    if (!near) {
      p.glow(0, -16, 20, C[4], 0.24);
      drawGroundRing(p, ph, C, false, { rx: 19, ry: 5, py: 2, ripples: 1 });
    } else {
      drawGroundRing(p, ph, C, true, { rx: 19, ry: 5, py: 2, ripples: 1 });
    }
    cycle(
      t,
      AURA_DURATION,
      near ? 10 : 14,
      seed + (near ? 41 : 7),
      (r) => r.range(0.55, 0.9),
      (age, life, r) => {
        const k = clamp(age / life, 0, 1);
        const side = r.chance(0.5) ? -1 : 1;
        const x = side * lerp(10, 23, k) + r.range(-3, 3);
        const y = lerp(-4, -40, Math.pow(k, 0.8)) + r.range(-3, 3);
        if (near && inFaceSafeZone(x, y)) return;
        const rad = lerp(2.2, 5.2, Math.sin(k * Math.PI));
        const alpha = Math.sin(k * Math.PI) * (near ? 0.68 : 0.78);
        p.disc(x, y, rad, (d) => (d < 0.45 ? WHITE : d < 0.78 ? C[6] : C[4]), alpha);
        if (k < 0.4) p.px(x - 1, y - 1, WHITE);
      },
    );
    return;
  }

  if (phase === 'surge') {
    // Conqueror's Haki — unmistakable BLACK-CORE & CRIMSON-OUTLINED jagged lightning + shockwave!
    const hakiC = getRamp('blackCrimson');
    if (!near) {
      p.glow(0, -18, 26, hakiC[4], 0.34);
      drawGroundRing(p, ph, hakiC, false, { rx: 23, ry: 6, py: 2, ripples: 2, thick: true });
      // Dark-red menacing aura silhouette behind Luffy
      for (let i = -3; i <= 3; i += 1) {
        const bx = i * 5.2;
        const h = 34 - Math.abs(i) * 4 + Math.sin(ph * TAU * 2 + i) * 4;
        drawFlameTongue(p, bx, 2, 4.2, h, i * 1.1, ph * TAU * 2 + i, hakiC, true);
      }
      // Radiating black-and-crimson Haki lightning bolts
      const fIdx = Math.floor(ph * AURA_FRAMES);
      for (let b = 0; b < 4; b += 1) {
        const a = (b / 4) * TAU + ph * TAU * 0.5 + 0.4;
        const x0 = Math.cos(a) * 10;
        const y0 = -18 + Math.sin(a) * 10;
        const x1 = Math.cos(a) * 26;
        const y1 = -18 + Math.sin(a) * 22;
        drawLightningBolt(p, x0, y0, x1, y1, 3.8, seed + fIdx * 17 + b * 5, hakiC, {
          segs: 5,
          coreCol: hakiC[0],
          rimCol: hakiC[5],
          outlineCol: hakiC[5],
          branch: true,
          glowK: 0.25,
        });
      }
    } else {
      drawGroundRing(p, ph, hakiC, true, { rx: 23, ry: 6, py: 2, ripples: 2, thick: true });
      const fIdx = Math.floor(ph * AURA_FRAMES);
      // Crisp foreground black+crimson Haki crackles on left/right flanks
      drawLightningBolt(p, -23, -10, -13, -34, 3.4, seed + fIdx * 19 + 1, hakiC, {
        segs: 4,
        coreCol: hakiC[0],
        rimCol: hakiC[5],
        outlineCol: hakiC[5],
        glowK: 0.24,
      });
      drawLightningBolt(p, 23, -12, 13, -34, 3.4, seed + fIdx * 19 + 3, hakiC, {
        segs: 4,
        coreCol: hakiC[0],
        rimCol: hakiC[5],
        outlineCol: hakiC[5],
        glowK: 0.24,
      });
      drawRisingSparks(p, t, hakiC, seed, true, { count: 14, minR: 13, maxR: 25, glowK: 0.22 });
    }
    return;
  }

  // alert: Red Hawk fiery ember burst
  renderKiFlames(p, t, ph, near, { ...spec, ramp: 'crimson', ramp2: 'fire', phase: 'alert' });
}

/** 4. REIATSU & BANKAI — Ichigo */
function renderReiatsuBankai(p, t, ph, near, spec) {
  const C = getRamp(spec.ramp);
  const phase = spec.phase;
  const seed = spec.seed;

  if (phase === 'idle') {
    if (!near) p.glow(0, -16, 16, C[4], 0.16);
    drawRisingSparks(p, t, C, seed, near, { count: 8, minR: 11, maxR: 21, maxY: -38, tail: true, glowK: 0.16 });
    return;
  }

  const isBankai = phase === 'surge' || phase === 'alert';
  const useC = isBankai ? getRamp('blackCrimson') : C;

  if (!near) {
    p.glow(0, -18, 25, useC[4], 0.3);
    drawGroundRing(p, ph, useC, false, { rx: 22, ry: 5.5, py: 2, ripples: isBankai ? 2 : 1, thick: true });

    // Cohesive arched spiritual pressure inner envelope behind Ichigo
    p.shade(-20, -40, 20, 3, (x, y, o) => {
      if (y > 2.5) return;
      const rx = 16.5 + Math.sin(y * 0.4 + ph * TAU * 2 + (x > 0 ? 1.5 : 0)) * 1.3;
      const ny = (y + 14) / 24;
      const d2 = (x / Math.max(2, rx)) ** 2 + Math.max(0, -ny) ** 2.2;
      if (d2 > 1.0) return;
      const d = Math.sqrt(d2);
      if (isBankai) {
        if (d > 0.8) o.c = useC[5];
        else if (d > 0.64) o.c = useC[4];
        else o.c = useC[0];
      } else {
        if (d > 0.84) o.c = useC[2];
        else if (d > 0.6) o.c = useC[4];
        else o.c = useC[5];
      }
    });

    // Tall sharp Reiatsu spiritual pressure pillars framing Ichigo
    const pillars = [
      { x: -17, w: 3.6, h: 31, lean: -2.0 },
      { x: -11, w: 4.2, h: 40, lean: -0.8 },
      { x: -4, w: 4.0, h: 43, lean: -0.2 },
      { x: 4, w: 4.0, h: 43, lean: 0.2 },
      { x: 11, w: 4.2, h: 40, lean: 0.8 },
      { x: 17, w: 3.6, h: 31, lean: 2.0 },
    ];
    for (let i = 0; i < pillars.length; i += 1) {
      const pl = pillars[i];
      const h = clamp(pl.h + Math.sin(ph * TAU * 2 + i * 1.3) * 4.0, 16, 44);
      drawFlameTongue(p, pl.x, 3, pl.w, h, pl.lean, ph * TAU * 2 + i, useC, isBankai);
    }
    // Sweeping Getsuga crescent energy arc behind on surge
    if (phase === 'surge') {
      const a0 = -2.4 + Math.sin(ph * TAU) * 0.35;
      drawCrescentArc(p, 0, -20, 24, 3.8, a0, a0 + 1.9, useC, true);
    }
  } else {
    drawGroundRing(p, ph, useC, true, { rx: 22, ry: 5.5, py: 2, ripples: isBankai ? 2 : 1, thick: true });
    drawFlameTongue(p, -16, 4, 2.4, 15 + 3 * Math.sin(ph * TAU * 2), -1.5, ph * TAU, useC, isBankai);
    drawFlameTongue(p, 16, 4, 2.4, 15 + 3 * Math.cos(ph * TAU * 2), 1.5, ph * TAU + 1.2, useC, isBankai);
    if (phase === 'alert') {
      const fIdx = Math.floor(ph * AURA_FRAMES);
      drawLightningBolt(p, -22, -8, -12, -34, 3.4, seed + fIdx * 11, useC, {
        segs: 5,
        coreCol: useC[0],
        rimCol: useC[5],
        outlineCol: useC[5],
        glowK: 0.24,
      });
      drawLightningBolt(p, 22, -8, 12, -34, 3.4, seed + fIdx * 11 + 3, useC, {
        segs: 5,
        coreCol: useC[0],
        rimCol: useC[5],
        outlineCol: useC[5],
        glowK: 0.24,
      });
    }
    drawRisingSparks(p, t, useC, seed, true, { count: 14, minR: 13, maxR: 25, tail: true, glowK: 0.22 });
  }
}

/** 5. WIND SLASH & ASURA — Zoro */
function renderWindSlashAsura(p, t, ph, near, spec) {
  const C = getRamp(spec.ramp);
  const phase = spec.phase;
  const seed = spec.seed;

  if (phase === 'idle') {
    // Subtle emerald blade glints
    if (!near) p.glow(0, -16, 14, C[4], 0.14);
    cycle(t, AURA_DURATION, 6, seed + (near ? 31 : 7), (r) => r.range(0.5, 0.85), (age, life, r) => {
      const k = clamp(age / life, 0, 1);
      const x = (r.chance(0.5) ? -1 : 1) * r.range(12, 22);
      const y = r.range(-36, -4);
      if (near && inFaceSafeZone(x, y)) return;
      if (k > 0.2 && k < 0.8) drawStarSpark(p, x, y, k > 0.35 && k < 0.65 ? 2 : 1, C, true);
    });
    return;
  }

  if (phase === 'active') {
    // Twisting Santoryu emerald wind-slash cyclone!
    if (!near) {
      p.glow(0, -18, 22, C[4], 0.26);
      drawGroundRing(p, ph, C, false, { rx: 21, ry: 5.5, py: 2, ripples: 1 });
      // Three slanted wind-slash ribbons climbing behind Zoro
      for (let w = 0; w < 3; w += 1) {
        const k = (ph + w / 3) % 1;
        const cy = lerp(2, -36, k);
        const rx = lerp(21, 16, k);
        for (let i = 0; i < 40; i += 1) {
          const a = (i / 40) * TAU;
          if (Math.sin(a) >= 0) continue;
          const x = Math.cos(a) * rx;
          const y = cy + Math.sin(a) * 4.2 + Math.cos(a) * 2.5;
          p.px(x, y, i % 4 === 0 ? WHITE : C[5]);
          p.px(x, y + 1, C[3]);
        }
      }
      drawCrescentArc(p, 0, -20, 23, 2.8, ph * TAU, ph * TAU + 1.6, C, true);
    } else {
      drawGroundRing(p, ph, C, true, { rx: 21, ry: 5.5, py: 2, ripples: 1 });
      for (let w = 0; w < 3; w += 1) {
        const k = (ph + w / 3) % 1;
        const cy = lerp(2, -36, k);
        const rx = lerp(21, 16, k);
        for (let i = 0; i < 40; i += 1) {
          const a = (i / 40) * TAU;
          if (Math.sin(a) < 0) continue;
          const x = Math.cos(a) * rx;
          const y = cy + Math.sin(a) * 4.2 + Math.cos(a) * 2.5;
          if (inFaceSafeZone(x, y)) continue;
          p.px(x, y, i % 5 === 0 ? WHITE : C[5]);
        }
      }
      drawRisingSparks(p, t, C, seed, true, { count: 10, minR: 13, maxR: 24, starChance: 0.4, glowK: 0.2 });
    }
    return;
  }

  if (phase === 'surge') {
    // Asura dark-violet & emerald demonic smoke-flames!
    const emC = getRamp('emerald');
    if (!near) {
      p.glow(0, -18, 25, C[4], 0.3);
      drawGroundRing(p, ph, C, false, { rx: 22, ry: 5.5, py: 2, ripples: 2 });
      // Billowing dark-violet demonic smoke-flames
      for (let i = -3; i <= 3; i += 1) {
        const h = 36 - Math.abs(i) * 4 + Math.sin(ph * TAU * 2 + i * 1.3) * 4;
        drawFlameTongue(p, i * 5.2, 3, 4.4, h, i * 1.2, ph * TAU * 2 + i, C);
      }
      // Vivid emerald demonic slash arcs cutting through the violet aura
      drawCrescentArc(p, 0, -20, 24, 3.0, ph * TAU, ph * TAU + 1.8, emC, true);
      drawCrescentArc(p, 0, -20, 21, 2.4, ph * TAU + Math.PI, ph * TAU + Math.PI + 1.5, emC, true);
    } else {
      drawGroundRing(p, ph, emC, true, { rx: 22, ry: 5.5, py: 2, ripples: 1 });
      drawRisingSparks(p, t, emC, seed, true, { count: 14, minR: 13, maxR: 25, starChance: 0.45, glowK: 0.24 });
    }
    return;
  }

  // alert: flashing crimson-emerald cross-slashes
  const emC = getRamp('emerald');
  if (!near) {
    p.glow(0, -18, 22, C[4], 0.28);
    drawGroundRing(p, ph, C, false, { rx: 21, ry: 5.5, py: 2, ripples: 1 });
    drawCrescentArc(p, 0, -20, 23, 3.2, -0.8 + ph * TAU, 0.8 + ph * TAU, C, true);
    drawCrescentArc(p, 0, -20, 20, 2.6, 2.2 - ph * TAU, 3.8 - ph * TAU, emC, true);
  } else {
    drawGroundRing(p, ph, C, true, { rx: 21, ry: 5.5, py: 2, ripples: 1 });
    drawRisingSparks(p, t, C, seed, true, { count: 14, minR: 12, maxR: 25, starChance: 0.5, glowK: 0.24 });
  }
}

/** 6. LIMITLESS INFINITY & HOLLOW PURPLE — Gojo */
function renderLimitlessGojo(p, t, ph, near, spec) {
  const C = getRamp(spec.ramp);
  const phase = spec.phase;
  const seed = spec.seed;

  if (phase === 'idle') {
    // Crystalline cyan Infinity spatial ripples
    if (!near) {
      p.glow(0, -18, 20, C[4], 0.18 + 0.04 * Math.sin(ph * TAU));
      const r1 = 19 + 2 * Math.sin(ph * TAU);
      p.ring(0, -20, r1, 1.2, (v, ang) => (Math.sin(ang * 4 + ph * TAU) > -0.2 ? C[5] : 0));
    } else {
      drawRisingSparks(p, t, C, seed, true, { count: 8, minR: 13, maxR: 23, starChance: 0.55, glowK: 0.18 });
    }
    return;
  }

  if (phase === 'active') {
    // Limitless Azure gravity rings & distortion motes
    if (!near) {
      p.glow(0, -18, 24, C[4], 0.28);
      drawGroundRing(p, ph, C, false, { rx: 21, ry: 5.5, py: 2, ripples: 1 });
      // Two tilted orbital spatial rings (back half)
      for (let ringIdx = 0; ringIdx < 2; ringIdx += 1) {
        const tilt = ringIdx === 0 ? 0.32 : -0.32;
        const n = 56;
        for (let i = 0; i < n; i += 1) {
          const a = (i / n) * TAU;
          if (Math.sin(a) >= 0) continue;
          const x = Math.cos(a) * 23;
          const y = -20 + Math.sin(a) * 7 + x * tilt;
          const glint = Math.abs((((a - ph * TAU + Math.PI * 3) % TAU) - Math.PI));
          p.px(x, y, glint < 0.4 ? WHITE : C[5]);
        }
      }
    } else {
      drawGroundRing(p, ph, C, true, { rx: 21, ry: 5.5, py: 2, ripples: 1 });
      for (let ringIdx = 0; ringIdx < 2; ringIdx += 1) {
        const tilt = ringIdx === 0 ? 0.32 : -0.32;
        const n = 56;
        for (let i = 0; i < n; i += 1) {
          const a = (i / n) * TAU;
          if (Math.sin(a) < 0) continue;
          const x = Math.cos(a) * 23;
          const y = -20 + Math.sin(a) * 7 + x * tilt;
          if (inFaceSafeZone(x, y)) continue;
          const glint = Math.abs((((a - ph * TAU + Math.PI * 3) % TAU) - Math.PI));
          p.px(x, y, glint < 0.4 ? WHITE : C[5]);
        }
      }
      drawRisingSparks(p, t, C, seed, true, { count: 12, minR: 14, maxR: 25, starChance: 0.5, glowK: 0.22 });
    }
    return;
  }

  if (phase === 'surge') {
    // HOLLOW PURPLE — orbiting Crimson (Reversal Red) + Azure (Lapse Blue) orbs + Violet Void Shimmer!
    const redC = getRamp('crimson');
    const blueC = getRamp('ssjBlue');
    const purpC = getRamp('violet');

    if (!near) {
      p.glow(0, -20, 26, purpC[4], 0.34);
      drawGroundRing(p, ph, purpC, false, { rx: 22, ry: 5.5, py: 2, ripples: 2 });
      // Violet void halo behind Gojo
      p.ring(0, -20, 21 + Math.sin(ph * TAU * 2) * 1.5, 2.4, (v, ang) => {
        if (Math.sin(ang * 6 - ph * TAU * 2) < -0.4) return 0;
        return v > 0.6 ? purpC[5] : purpC[3];
      });
    } else {
      drawGroundRing(p, ph, purpC, true, { rx: 22, ry: 5.5, py: 2, ripples: 2 });
    }

    // Orbiting Red & Blue orbs (depth-sorted: sin(a) < 0 -> back, sin(a) >= 0 -> front)
    const orbs = [
      { ang: ph * TAU, ramp: redC },
      { ang: ph * TAU + Math.PI, ramp: blueC },
    ];
    for (const orb of orbs) {
      const sa = Math.sin(orb.ang);
      const isOrbFront = sa >= 0;
      if (isOrbFront !== near) continue;
      const ox = Math.cos(orb.ang) * 21;
      const oy = -20 + sa * 8 + Math.cos(orb.ang) * 4;
      if (near && inFaceSafeZone(ox, oy)) {
        // Shift slightly outward so orb never covers Gojo's face
        const safeX = ox >= 0 ? Math.max(ox, 15) : Math.min(ox, -15);
        p.circle(safeX, oy, 3.2, (d) => (d < 0.4 ? WHITE : d < 0.78 ? orb.ramp[5] : orb.ramp[3]));
        p.glow(safeX, oy, 7, orb.ramp[4], 0.36);
      } else {
        p.circle(ox, oy, 3.6, (d) => (d < 0.4 ? WHITE : d < 0.78 ? orb.ramp[5] : orb.ramp[3]));
        p.glow(ox, oy, 8, orb.ramp[4], 0.36);
      }
      // Trailing energy ribbon
      for (let tr = 1; tr <= 6; tr += 1) {
        const ta = orb.ang - tr * 0.16;
        const tx = Math.cos(ta) * 21;
        const ty = -20 + Math.sin(ta) * 8 + Math.cos(ta) * 4;
        if (near && inFaceSafeZone(tx, ty)) continue;
        p.px(tx, ty, tr < 3 ? orb.ramp[6] : orb.ramp[4]);
      }
    }

    if (near) {
      drawRisingSparks(p, t, purpC, seed, true, { count: 14, minR: 14, maxR: 25, starChance: 0.5, glowK: 0.24 });
    }
    return;
  }

  // alert: Magenta-violet Domain fracture arcs
  if (!near) {
    p.glow(0, -18, 24, C[4], 0.32);
    drawGroundRing(p, ph, C, false, { rx: 22, ry: 5.5, py: 2, ripples: 2 });
    const fIdx = Math.floor(ph * AURA_FRAMES);
    for (let i = 0; i < 4; i += 1) {
      const a = (i / 4) * TAU + 0.5;
      drawLightningBolt(
        p,
        Math.cos(a) * 10,
        -20 + Math.sin(a) * 10,
        Math.cos(a) * 26,
        -20 + Math.sin(a) * 22,
        3.5,
        seed + fIdx * 9 + i * 3,
        C,
        { segs: 4, glowK: 0.25, outlineCol: C[1] },
      );
    }
  } else {
    drawGroundRing(p, ph, C, true, { rx: 22, ry: 5.5, py: 2, ripples: 2 });
    drawRisingSparks(p, t, C, seed, true, { count: 14, minR: 13, maxR: 25, starChance: 0.45, glowK: 0.24 });
  }
}

/** 7. ODM CABLES, GAS JETS & SPIN SLASH — Levi */
function renderOdmBlades(p, t, ph, near, spec) {
  const C = getRamp(spec.ramp);
  const silverC = getRamp('silver');
  const phase = spec.phase;
  const seed = spec.seed;

  if (phase === 'idle') {
    if (!near) p.glow(0, -16, 14, silverC[4], 0.14);
    cycle(t, AURA_DURATION, 6, seed + (near ? 29 : 5), (r) => r.range(0.5, 0.85), (age, life, r) => {
      const k = clamp(age / life, 0, 1);
      const x = (r.chance(0.5) ? -1 : 1) * r.range(12, 22);
      const y = r.range(-36, -6);
      if (near && inFaceSafeZone(x, y)) return;
      if (k > 0.25 && k < 0.75) drawStarSpark(p, x, y, 1, silverC, true);
    });
    return;
  }

  if (phase === 'active') {
    // Diagonal ODM silver grappling cables + emerald-white gas-jet vapor puffs!
    if (!near) {
      p.glow(0, -14, 18, C[4], 0.22);
      drawGroundRing(p, ph, C, false, { rx: 19, ry: 5, py: 2, ripples: 1 });
      // Crisp diagonal ODM cable streaks shooting upward left/right behind Levi
      const shift = Math.sin(ph * TAU) * 2;
      p.line(-6, -12, -26, -42 + shift, (u) => (u > 0.7 ? WHITE : silverC[5]));
      p.line(6, -12, 26, -40 - shift, (u) => (u > 0.7 ? WHITE : silverC[5]));
      // Pressurized ODM hip gas-jet vapor plumes
      cycle(t, AURA_DURATION, 12, seed + 11, (r) => r.range(0.45, 0.75), (age, life, r) => {
        const k = clamp(age / life, 0, 1);
        const side = r.chance(0.5) ? -1 : 1;
        const x = side * lerp(10, 24, k);
        const y = lerp(-10, -2 + r.range(-3, 4), k);
        const rad = lerp(1.8, 4.4, Math.sin(k * Math.PI));
        p.disc(x, y, rad, (d) => (d < 0.5 ? WHITE : C[5]), Math.sin(k * Math.PI) * 0.72);
      });
    } else {
      drawGroundRing(p, ph, C, true, { rx: 19, ry: 5, py: 2, ripples: 1 });
      drawRisingSparks(p, t, C, seed, true, { count: 10, minR: 13, maxR: 24, starChance: 0.4, glowK: 0.18 });
    }
    return;
  }

  if (phase === 'surge') {
    // High-speed circular Spin-Slash twin-blade whirlwind!
    if (!near) {
      p.glow(0, -18, 24, C[4], 0.28);
      drawGroundRing(p, ph, C, false, { rx: 22, ry: 5.5, py: 2, ripples: 2 });
      const a0 = ph * TAU * 2;
      drawCrescentArc(p, 0, -18, 24, 3.6, a0, a0 + 2.2, C, true);
      drawCrescentArc(p, 0, -18, 20, 2.8, a0 + Math.PI, a0 + Math.PI + 2.2, silverC, true);
    } else {
      drawGroundRing(p, ph, C, true, { rx: 22, ry: 5.5, py: 2, ripples: 2 });
      // Outer crisp blade sparks flying off the spin
      drawRisingSparks(p, t, silverC, seed, true, { count: 14, minR: 15, maxR: 26, starChance: 0.55, glowK: 0.22 });
    }
    return;
  }

  // alert: flashing crimson blade-warning sparks
  if (!near) {
    p.glow(0, -18, 22, C[4], 0.28);
    drawGroundRing(p, ph, C, false, { rx: 21, ry: 5.5, py: 2, ripples: 1 });
    drawCrescentArc(p, 0, -18, 23, 3.0, ph * TAU, ph * TAU + 1.6, C, true);
  } else {
    drawGroundRing(p, ph, C, true, { rx: 21, ry: 5.5, py: 2, ripples: 1 });
    drawRisingSparks(p, t, C, seed, true, { count: 14, minR: 13, maxR: 25, starChance: 0.6, glowK: 0.24 });
  }
}

/** 8. ELECTRIC VOLT — Pikachu, Oni Thunder */
function renderElectricVolt(p, t, ph, near, spec) {
  const C = getRamp(spec.ramp);
  const C2 = spec.ramp2 ? getRamp(spec.ramp2) : null;
  const phase = spec.phase;
  const seed = spec.seed;
  const fIdx = Math.floor(ph * AURA_FRAMES);

  if (phase === 'idle') {
    if (!near) {
      p.glow(0, -14, 15, C[4], 0.16);
      if (fIdx % 3 === 0) {
        drawLightningBolt(p, -16, -8, -12, -22, 2.6, seed + fIdx * 5, C, { segs: 3, glowK: 0.18 });
      }
      if (fIdx % 3 === 1) {
        drawLightningBolt(p, 16, -10, 12, -24, 2.6, seed + fIdx * 5 + 2, C, { segs: 3, glowK: 0.18 });
      }
    } else {
      drawRisingSparks(p, t, C, seed, true, { count: 8, minR: 11, maxR: 21, starChance: 0.5, glowK: 0.18 });
    }
    return;
  }

  const isSurge = phase === 'surge';
  const isAlert = phase === 'alert';
  const boltC = C2 ?? C;

  if (!near) {
    p.glow(0, -18, 24, C[4], isSurge ? 0.34 : 0.26);
    drawGroundRing(p, ph, C, false, { rx: 21, ry: 5.5, py: 2, ripples: isSurge ? 2 : 1, thick: true });

    // Subtle crackling electric halo behind character
    p.ring(0, -18, 19 + Math.sin(ph * TAU * 2) * 1.5, 1.4, (v, ang) =>
      Math.sin(ang * 7 + ph * TAU * 3) > 0.15 ? C[5] : 0,
    );

    // Dynamic angled/branching lightning arcs radiating around the silhouette (never rigid vertical goalposts)
    const swing = Math.sin(ph * TAU * 2) * 4;
    drawLightningBolt(p, -21, -2, -11 - swing * 0.4, -40, 5.2, seed + fIdx * 13 + 1, boltC, {
      segs: 6,
      branch: true,
      thick: isSurge,
      glowK: 0.26,
      outlineCol: boltC[1],
    });
    drawLightningBolt(p, 21, -2, 11 + swing * 0.4, -40, 5.2, seed + fIdx * 13 + 7, C, {
      segs: 6,
      branch: true,
      thick: isSurge,
      glowK: 0.26,
      outlineCol: C[1],
    });
    // Diagonal side discharge arcs
    drawLightningBolt(p, -10, -24, -24, -14 + swing, 3.2, seed + fIdx * 15 + 2, C, {
      segs: 4,
      glowK: 0.22,
      outlineCol: C[1],
    });
    drawLightningBolt(p, 10, -24, 24, -16 - swing, 3.2, seed + fIdx * 15 + 5, boltC, {
      segs: 4,
      glowK: 0.22,
      outlineCol: boltC[1],
    });
    if (isSurge || isAlert) {
      // Dynamic jagged crown discharge above head
      drawLightningBolt(p, -15, -36, 15, -38, 4.2, seed + fIdx * 17 + 3, boltC, {
        segs: 5,
        branch: true,
        glowK: 0.28,
        outlineCol: boltC[1],
      });
    }
  } else {
    drawGroundRing(p, ph, C, true, { rx: 21, ry: 5.5, py: 2, ripples: isSurge ? 2 : 1, thick: true });
    // Crisp foreground flank static crackles
    if (fIdx % 2 === 0) {
      drawLightningBolt(p, -22, -12, -13, -28, 3.0, seed + fIdx * 19 + 2, C, {
        segs: 4,
        glowK: 0.26,
        outlineCol: C[1],
      });
    } else {
      drawLightningBolt(p, 22, -12, 13, -28, 3.0, seed + fIdx * 19 + 4, boltC, {
        segs: 4,
        glowK: 0.26,
        outlineCol: boltC[1],
      });
    }
    if (isSurge && fIdx % 3 === 0) {
      drawLightningBolt(p, -16, 2, 16, -2, 2.5, seed + fIdx * 23, boltC, { segs: 5, glowK: 0.22 });
    }
    drawRisingSparks(p, t, boltC, seed, true, {
      count: isSurge ? 16 : 12,
      minR: 12,
      maxR: 25,
      starChance: 0.55,
      glowK: 0.24,
    });
  }
}

/** 9. HYDRO TORRENT & BUBBLES — Squirtle */
function renderHydroTorrent(p, t, ph, near, spec) {
  const C = getRamp(spec.ramp);
  const phase = spec.phase;
  const seed = spec.seed;

  const drawBubble = (bx, by, r) => {
    if (r >= 2.2) {
      p.ring(bx, by, r, 1.1, C[5]);
      p.px(bx - Math.floor(r * 0.4), by - Math.floor(r * 0.4), WHITE);
    } else {
      p.px(bx, by, C[5]);
      p.px(bx - 1, by - 1, WHITE);
    }
  };

  if (phase === 'idle') {
    if (!near) p.glow(0, -14, 15, C[4], 0.14);
    cycle(t, AURA_DURATION, 8, seed + (near ? 37 : 9), (r) => r.range(0.65, 1.0), (age, life, r) => {
      const k = clamp(age / life, 0, 1);
      const side = r.chance(0.5) ? -1 : 1;
      const x = side * r.range(12, 22) + Math.sin(k * TAU + r.range(0, TAU)) * 2;
      const y = lerp(2, -38, k);
      if (near && inFaceSafeZone(x, y)) return;
      drawBubble(x, y, r.range(1.6, 2.8));
    });
    return;
  }

  const isSurge = phase === 'surge';
  if (!near) {
    p.glow(0, -16, 23, C[4], isSurge ? 0.3 : 0.24);
    drawGroundRing(p, ph, C, false, { rx: 21, ry: 5.5, py: 2, ripples: isSurge ? 2 : 1, thick: true });
    // Swirling aqua hydro ribbons climbing behind Squirtle
    for (let s = 0; s < (isSurge ? 4 : 2); s += 1) {
      const baseA = ph * TAU + (s / (isSurge ? 4 : 2)) * TAU;
      for (let i = 0; i < 36; i += 1) {
        const u = i / 35;
        const a = baseA + u * TAU * 1.25;
        if (Math.sin(a) >= 0) continue;
        const rad = lerp(21, 14, u);
        const x = Math.cos(a) * rad;
        const y = lerp(2, -38, u) + Math.sin(a) * 3.5;
        p.px(x, y, i % 4 === 0 ? WHITE : C[5]);
        p.px(x, y + 1, C[3]);
        if (isSurge) p.px(x, y - 1, C[6]);
      }
    }
    if (isSurge) {
      // Twin roaring Hydro Pump foam plumes flanking left/right
      drawFlameTongue(p, -17, 3, 4.0, 34 + 4 * Math.sin(ph * TAU * 2), -2.5, ph * TAU * 2, C);
      drawFlameTongue(p, 17, 3, 4.0, 34 + 4 * Math.cos(ph * TAU * 2), 2.5, ph * TAU * 2 + 1, C);
    }
  } else {
    drawGroundRing(p, ph, C, true, { rx: 21, ry: 5.5, py: 2, ripples: isSurge ? 2 : 1, thick: true });
    cycle(t, AURA_DURATION, isSurge ? 14 : 9, seed + 53, (r) => r.range(0.5, 0.9), (age, life, r) => {
      const k = clamp(age / life, 0, 1);
      const side = r.chance(0.5) ? -1 : 1;
      const x = side * r.range(13, 24) + Math.sin(k * TAU) * 2.5;
      const y = lerp(2, -40, k);
      if (inFaceSafeZone(x, y)) return;
      drawBubble(x, y, isSurge ? r.range(1.8, 3.1) : r.range(1.5, 2.5));
    });
  }
}

/** 10. SHADOW PHANTOM — Gengar, Tortie Void, Dusk Barred Owl */
function renderShadowPhantom(p, t, ph, near, spec) {
  const C = getRamp(spec.ramp);
  const phase = spec.phase;
  const seed = spec.seed;

  if (phase === 'idle') {
    if (!near) p.glow(0, -16, 16, C[4], 0.16);
    cycle(t, AURA_DURATION, 7, seed + (near ? 43 : 11), (r) => r.range(0.6, 1.0), (age, life, r) => {
      const k = clamp(age / life, 0, 1);
      const side = r.chance(0.5) ? -1 : 1;
      const x = side * r.range(12, 22) + Math.sin(k * TAU + r.range(0, TAU)) * 2.5;
      const y = lerp(0, -36, k);
      if (near && inFaceSafeZone(x, y)) return;
      p.disc(x, y, 2.2, C[4], Math.sin(k * Math.PI) * 0.7);
      p.px(x, y, C[6]);
    });
    return;
  }

  const isSurge = phase === 'surge';
  const isAlert = phase === 'alert';
  if (!near) {
    p.glow(0, -18, 24, C[4], isSurge ? 0.34 : 0.26);
    drawGroundRing(p, ph, C, false, { rx: 21, ry: 5.5, py: 2, ripples: isSurge ? 2 : 1 });
    // Creeping shadow mist puffs + eerie ghostly flames rising behind
    for (let i = -3; i <= 3; i += 1) {
      const h = (isSurge ? 38 : 29) - Math.abs(i) * 4 + Math.sin(ph * TAU * 2 + i * 1.4) * 3.5;
      drawFlameTongue(p, i * 5.2, 3, 4.2, h, Math.sin(ph * TAU + i) * 2.2, ph * TAU + i, C, isSurge || isAlert);
    }
    cycle(t, AURA_DURATION, 10, seed + 17, (r) => r.range(0.55, 0.95), (age, life, r) => {
      const k = clamp(age / life, 0, 1);
      const x = r.range(-21, 21);
      const y = lerp(2, -32, k);
      p.disc(x, y, lerp(2.5, 4.8, Math.sin(k * Math.PI)), C[1], Math.sin(k * Math.PI) * 0.65);
    });
  } else {
    drawGroundRing(p, ph, C, true, { rx: 21, ry: 5.5, py: 2, ripples: isSurge ? 2 : 1 });
    // Orbiting ghostly spirit wisps
    for (let i = 0; i < 3; i += 1) {
      const a = ph * TAU + (i / 3) * TAU;
      if (Math.sin(a) < 0) continue;
      const x = Math.cos(a) * 20;
      const y = -16 + Math.sin(a) * 6 + Math.sin(ph * TAU * 2 + i) * 3;
      if (inFaceSafeZone(x, y)) continue;
      p.circle(x, y, 2.2, (d) => (d < 0.5 ? WHITE : C[5]));
      p.glow(x, y, 5, C[4], 0.3);
    }
    drawRisingSparks(p, t, C, seed, true, { count: 12, minR: 13, maxR: 24, glowK: 0.22 });
  }
}

/** 11. NATURE & SOLAR — Bulbasaur, Forest Screech Owl, Leaf Sprite, Moss Golem */
function renderNatureSolar(p, t, ph, near, spec) {
  const C = getRamp(spec.ramp);
  const goldC = getRamp('gold');
  const phase = spec.phase;
  const seed = spec.seed;

  const drawLeaf = (lx, ly, flip, colRamp) => {
    const dir = flip ? -1 : 1;
    p.px(lx, ly, colRamp[5]);
    p.px(lx + dir, ly - 1, colRamp[6]);
    p.px(lx - dir, ly + 1, colRamp[3]);
    p.px(lx, ly - 1, colRamp[4]);
  };

  if (phase === 'idle') {
    if (!near) p.glow(0, -14, 15, C[4], 0.14);
    cycle(t, AURA_DURATION, 7, seed + (near ? 47 : 13), (r) => r.range(0.65, 1.0), (age, life, r) => {
      const k = clamp(age / life, 0, 1);
      const side = r.chance(0.5) ? -1 : 1;
      const x = side * r.range(12, 22) + Math.sin(k * TAU + r.range(0, TAU)) * 3;
      const y = lerp(0, -38, k);
      if (near && inFaceSafeZone(x, y)) return;
      drawLeaf(x, y, side > 0, C);
    });
    return;
  }

  const isSurge = phase === 'surge';
  if (!near) {
    p.glow(0, -18, 24, isSurge ? goldC[4] : C[4], isSurge ? 0.34 : 0.24);
    drawGroundRing(p, ph, isSurge ? goldC : C, false, { rx: 21, ry: 5.5, py: 2, ripples: isSurge ? 2 : 1 });
    if (isSurge) {
      // Radiant Solar Beam golden-green sunbeams fanning upward behind!
      for (let r = -3; r <= 3; r += 1) {
        const a = -Math.PI / 2 + r * 0.24 + Math.sin(ph * TAU) * 0.04;
        const len = 32 + (r % 2 === 0 ? 8 : 2);
        const x1 = Math.cos(a) * len;
        const y1 = -12 + Math.sin(a) * len;
        p.beam(0, -12, x1, y1, 2.2, (u) => (u < 0.35 ? WHITE : u < 0.7 ? goldC[5] : C[5]), (u) => 1 - u * 0.55);
      }
    } else {
      // Swirling breeze ribbon behind
      drawCrescentArc(p, 0, -18, 22, 2.4, ph * TAU, ph * TAU + 1.8, C, true);
    }
  } else {
    drawGroundRing(p, ph, isSurge ? goldC : C, true, { rx: 21, ry: 5.5, py: 2, ripples: isSurge ? 2 : 1 });
    // Swirling Razor-Leaves & golden pollen motes
    cycle(t, AURA_DURATION, isSurge ? 12 : 9, seed + 61, (r) => r.range(0.55, 0.9), (age, life, r) => {
      const k = clamp(age / life, 0, 1);
      const a = k * TAU * 1.2 + r.range(0, TAU);
      const rad = lerp(14, 24, Math.sin(k * Math.PI));
      const x = Math.cos(a) * rad;
      const y = lerp(2, -40, k);
      if (inFaceSafeZone(x, y)) return;
      if (r.chance(0.55)) drawLeaf(x, y, Math.cos(a) > 0, C);
      else drawStarSpark(p, x, y, 1, goldC, true);
    });
  }
}

/** 12. PSYCHIC COSMOS & ECLIPSE — Mewtwo, Umbreon, Starlight Owl */
function renderPsychicCosmos(p, t, ph, near, spec) {
  const C = getRamp(spec.ramp);
  const C2 = spec.ramp2 ? getRamp(spec.ramp2) : null;
  const phase = spec.phase;
  const seed = spec.seed;

  if (phase === 'idle') {
    if (!near) {
      p.glow(0, -18, 17, C[4], 0.16);
      p.ring(0, -18, 18 + Math.sin(ph * TAU) * 1.2, 1.0, (v, ang) =>
        Math.sin(ang * 3 + ph * TAU) > 0.1 ? C[5] : 0,
      );
    } else {
      drawRisingSparks(p, t, C, seed, true, { count: 8, minR: 13, maxR: 22, starChance: 0.6, glowK: 0.18 });
    }
    return;
  }

  const isSurge = phase === 'surge';
  const isAlert = phase === 'alert';
  if (!near) {
    p.glow(0, -18, 25, C[4], isSurge ? 0.34 : 0.26);
    drawGroundRing(p, ph, C2 ?? C, false, { rx: 21, ry: 5.5, py: 2, ripples: isSurge ? 2 : 1, thick: true });
    // Rippling psychic / eclipse concentric pulse rings expanding behind
    for (let r = 0; r < 2; r += 1) {
      const k = (ph + r * 0.5) % 1;
      const rad = lerp(11, 26, k);
      const col = k < 0.3 ? C[6] : k < 0.7 ? C[4] : C[2];
      p.ring(0, -20, rad, isSurge ? 2.2 : 1.5, (v, ang) => {
        if (k > 0.72 && Math.sin(ang * 8) < 0) return 0;
        return col;
      });
    }
    if (isSurge || isAlert) {
      // Orbiting Psystrike crystalline shards behind
      for (let i = 0; i < 6; i += 1) {
        const a = ph * TAU + (i / 6) * TAU;
        if (Math.sin(a) >= 0) continue;
        const sx = Math.cos(a) * 22;
        const sy = -20 + Math.sin(a) * 9;
        p.tri(sx, sy - 3, sx - 2, sy + 2, sx + 2, sy + 2, C[5]);
        p.px(sx, sy - 1, WHITE);
      }
    }
  } else {
    drawGroundRing(p, ph, C2 ?? C, true, { rx: 21, ry: 5.5, py: 2, ripples: isSurge ? 2 : 1, thick: true });
    // Glowing golden/psychic orbital nodes passing cleanly in front on flanks
    for (let i = 0; i < 4; i += 1) {
      const a = ph * TAU + (i / 4) * TAU;
      if (Math.sin(a) < 0) continue;
      const x = Math.cos(a) * 21;
      const y = -18 + Math.sin(a) * 7;
      if (inFaceSafeZone(x, y)) continue;
      drawStarSpark(p, x, y, isSurge ? 2 : 1, C2 ?? C, true);
      p.glow(x, y, 4, (C2 ?? C)[4], 0.28);
    }
    drawRisingSparks(p, t, C, seed, true, { count: 12, minR: 13, maxR: 25, starChance: 0.5, glowK: 0.22 });
  }
}

/** 13. COZY MAGIC — Kittens, Owls & Spirits (starlight, fireflies, frost, foxfire, feathers) */
function renderCozyMagic(p, t, ph, near, spec) {
  const C = getRamp(spec.ramp);
  const C2 = spec.ramp2 ? getRamp(spec.ramp2) : null;
  const phase = spec.phase;
  const motif = spec.motif ?? 'starlight';
  const seed = spec.seed;

  const isIdle = phase === 'idle';
  const isSurge = phase === 'surge';
  const isAlert = phase === 'alert';

  if (!near) {
    p.glow(0, -16, isIdle ? 15 : 23, C[4], isIdle ? 0.14 : isSurge ? 0.3 : 0.22);
    if (!isIdle) {
      drawGroundRing(p, ph, C, false, {
        rx: 20,
        ry: 5,
        py: 2,
        ripples: isSurge ? 2 : 1,
        dashed: motif === 'frost' || motif === 'starlight',
      });
    }
    if (motif === 'foxfire' && !isIdle) {
      // Ethereal dancing kitsune foxfire flames encircling behind
      for (let i = 0; i < 5; i += 1) {
        const a = ph * TAU + (i / 5) * TAU;
        if (Math.sin(a) >= 0) continue;
        const fx = Math.cos(a) * 20;
        const fy = -16 + Math.sin(a) * 6 + Math.sin(ph * TAU * 2 + i) * 3;
        drawFlameTongue(p, fx, fy + 4, 2.8, isSurge ? 12 : 9, Math.cos(a) * 1.2, ph * TAU + i, C);
      }
    } else if (motif === 'feathers' && !isIdle) {
      // Enchanted sweeping wing-gust arcs + glowing rune ring
      drawCrescentArc(p, 0, -18, 22, isSurge ? 3.0 : 2.2, ph * TAU, ph * TAU + 1.9, C, true);
      if (isSurge) {
        drawCrescentArc(p, 0, -18, 19, 2.2, ph * TAU + Math.PI, ph * TAU + Math.PI + 1.7, C2 ?? C, true);
      }
    } else if (motif === 'frost' && !isIdle) {
      // Crisp 6-pointed frost halo behind
      const r = 20 + Math.sin(ph * TAU) * 1.5;
      for (let i = 0; i < 6; i += 1) {
        const a = ph * TAU * 0.5 + (i / 6) * TAU;
        const x1 = Math.cos(a) * r;
        const y1 = -18 + Math.sin(a) * r * 0.85;
        drawStarSpark(p, x1, y1, isSurge ? 2 : 1, C, true);
      }
    } else if ((motif === 'starlight' || motif === 'fireflies') && isSurge) {
      // Radiant starlight crown arc behind
      drawCrescentArc(p, 0, -20, 22, 2.2, -2.5 + Math.sin(ph * TAU) * 0.3, -0.6 + Math.sin(ph * TAU) * 0.3, C2 ?? C, true);
    }
  } else {
    if (!isIdle) {
      drawGroundRing(p, ph, C, true, {
        rx: 20,
        ry: 5,
        py: 2,
        ripples: isSurge ? 2 : 1,
        dashed: motif === 'frost' || motif === 'starlight',
      });
    }
    const count = isIdle ? 7 : isSurge ? 16 : isAlert ? 14 : 11;
    cycle(t, AURA_DURATION, count, seed + 73, (r) => r.range(0.55, 0.95), (age, life, r) => {
      const k = clamp(age / life, 0, 1);
      const ang = r.range(0, TAU) + (motif === 'fireflies' ? Math.sin(k * TAU) * 0.4 : 0);
      const rad = r.range(12, 24);
      const x = Math.cos(ang) * rad;
      const y = lerp(2, -40, k);
      if (inFaceSafeZone(x, y)) return;
      const useC = C2 && r.chance(0.35) ? C2 : C;
      if (motif === 'frost') {
        drawStarSpark(p, x, y, k > 0.25 && k < 0.7 ? 1 : 0, useC, true);
      } else if (motif === 'feathers') {
        p.px(x, y, WHITE);
        p.px(x + 1, y + 1, useC[5]);
        p.px(x + 2, y + 2, useC[3]);
      } else if (motif === 'foxfire') {
        p.circle(x, y, 1.5, (d) => (d < 0.5 ? WHITE : useC[5]));
        p.px(x, y - 2, useC[4]);
      } else {
        drawStarSpark(p, x, y, k > 0.2 && k < 0.6 && !isIdle ? 2 : 1, useC, k < 0.5);
      }
      if (!isIdle && k < 0.5) p.glow(x, y, 3.5, useC[4], 0.22);
    });
  }
}

/** 14. MECHA REACTOR — Astro Bots (sleek per-unit reactor/thruster/ion/cryo/plasma rings — ZERO generic boxes!) */
function renderMechaReactor(p, t, ph, near, spec) {
  const C = getRamp(spec.ramp);
  const C2 = spec.ramp2 ? getRamp(spec.ramp2) : null;
  const phase = spec.phase;
  const motif = spec.motif ?? 'ion_ring';
  const seed = spec.seed;

  const isIdle = phase === 'idle';
  const isSurge = phase === 'surge';
  const isAlert = phase === 'alert';

  if (!near) {
    p.glow(0, -16, isIdle ? 15 : 23, C[4], isIdle ? 0.14 : isSurge ? 0.3 : 0.24);
    drawGroundRing(p, ph, C, false, {
      rx: isIdle ? 17 : 21,
      ry: 5,
      py: 2,
      ripples: isIdle ? 0 : isSurge ? 2 : 1,
      thick: !isIdle,
    });

    if (!isIdle) {
      if (motif === 'plasma_thruster') {
        // Twin angled jet-thruster plasma plumes venting cleanly behind flanks
        const h = isSurge ? 24 : 17;
        drawFlameTongue(p, -15, 2, 3.2, h + 3 * Math.sin(ph * TAU * 2), -4.5, ph * TAU * 2, C);
        drawFlameTongue(p, 15, 2, 3.2, h + 3 * Math.cos(ph * TAU * 2), 4.5, ph * TAU * 2 + 1, C);
      } else if (motif === 'radar_sweep') {
        // Sleek circular radar sweep arc (no corner brackets!)
        const a0 = ph * TAU;
        drawCrescentArc(p, 0, -20, 22, isSurge ? 3.2 : 2.2, a0, a0 + 1.5, C, true);
        p.ring(0, -20, 17, 1.0, (v, ang) => (Math.sin(ang * 6) > 0.3 ? C[3] : 0));
      } else if (motif === 'emp_arc') {
        const fIdx = Math.floor(ph * AURA_FRAMES);
        drawLightningBolt(p, -20, -6, -13, -34, 3.5, seed + fIdx * 11, C, {
          segs: 5,
          branch: isSurge,
          glowK: 0.24,
          outlineCol: C[1],
        });
        drawLightningBolt(p, 20, -6, 13, -34, 3.5, seed + fIdx * 11 + 3, C2 ?? C, {
          segs: 5,
          branch: isSurge,
          glowK: 0.24,
          outlineCol: (C2 ?? C)[1],
        });
      } else if (motif === 'aegis_hex') {
        // Curved hex-faceted energy shield ring behind Bastion
        const r = 21 + Math.sin(ph * TAU) * 1.2;
        const pts = [];
        for (let i = 0; i < 6; i += 1) {
          const a = (i / 6) * TAU + Math.PI / 6;
          pts.push([Math.cos(a) * r, -19 + Math.sin(a) * r * 0.9]);
        }
        pts.push(pts[0]);
        p.polyline(pts, C[5]);
        if (isSurge) {
          drawCrescentArc(p, 0, -19, 24, 2.5, ph * TAU, ph * TAU + 2.0, C, true);
        }
      } else if (motif === 'cryo_vent') {
        // Pressurized cryo mist plumes venting outward left/right
        cycle(t, AURA_DURATION, 12, seed + 19, (r) => r.range(0.5, 0.85), (age, life, r) => {
          const k = clamp(age / life, 0, 1);
          const side = r.chance(0.5) ? -1 : 1;
          const x = side * lerp(11, 24, k);
          const y = lerp(-12, -32 + r.range(-4, 4), k);
          p.disc(x, y, lerp(2.0, 4.5, Math.sin(k * Math.PI)), (d) => (d < 0.5 ? WHITE : C[5]), Math.sin(k * Math.PI) * 0.72);
        });
      } else {
        // ion_ring / orbital_halo: sleek tilted dual gyroscope rings
        for (let g = 0; g < (isSurge ? 2 : 1); g += 1) {
          const tilt = g === 0 ? 0.28 : -0.28;
          for (let i = 0; i < 48; i += 1) {
            const a = (i / 48) * TAU;
            if (Math.sin(a) >= 0) continue;
            const x = Math.cos(a) * 22;
            const y = -20 + Math.sin(a) * 6.5 + x * tilt;
            const glint = Math.abs((((a - ph * TAU + Math.PI * 3) % TAU) - Math.PI));
            p.px(x, y, glint < 0.4 ? WHITE : (g === 1 && C2 ? C2[5] : C[5]));
          }
        }
      }
    }
  } else {
    drawGroundRing(p, ph, C, true, {
      rx: isIdle ? 17 : 21,
      ry: 5,
      py: 2,
      ripples: isIdle ? 0 : isSurge ? 2 : 1,
      thick: !isIdle,
    });
    if (!isIdle && (motif === 'ion_ring' || motif === 'orbital_halo')) {
      for (let i = 0; i < 48; i += 1) {
        const a = (i / 48) * TAU;
        if (Math.sin(a) < 0) continue;
        const x = Math.cos(a) * 22;
        const y = -20 + Math.sin(a) * 6.5 + x * 0.28;
        if (inFaceSafeZone(x, y)) continue;
        const glint = Math.abs((((a - ph * TAU + Math.PI * 3) % TAU) - Math.PI));
        p.px(x, y, glint < 0.4 ? WHITE : C[5]);
      }
    }
    drawRisingSparks(p, t, C2 ?? C, seed, true, {
      count: isIdle ? 6 : isSurge ? 14 : isAlert ? 12 : 10,
      minR: 13,
      maxR: 24,
      starChance: 0.4,
      glowK: isIdle ? 0.14 : 0.22,
    });
  }
}

const STYLE_RENDERERS = {
  ki_flames: renderKiFlames,
  rasengan_kurama: renderRasenganKurama,
  steam_haki: renderSteamHaki,
  reiatsu_bankai: renderReiatsuBankai,
  wind_slash_asura: renderWindSlashAsura,
  limitless_gojo: renderLimitlessGojo,
  odm_blades: renderOdmBlades,
  electric_volt: renderElectricVolt,
  hydro_torrent: renderHydroTorrent,
  shadow_phantom: renderShadowPhantom,
  nature_solar: renderNatureSolar,
  psychic_cosmos: renderPsychicCosmos,
  cozy_magic: renderCozyMagic,
  mecha_reactor: renderMechaReactor,
};

/* ============================================================================
   PER-PACK x PER-ARCHETYPE x PER-PHASE AURA SPECIFICATIONS
   All accents are strict lowercase `#rrggbb` hex strings.
   ============================================================================ */

export const PACK_AURA_SPECS = {
  'anime-legends': {
    coordinator: {
      // Goku: Calm golden wisps -> Super Saiyan blazing Ki flames -> SSJ2/Blue lightning overdrive -> Kaioken crimson
      idle: { style: 'ki_flames', ramp: 'gold', accent: '#fde047', seed: 101 },
      active: { style: 'ki_flames', ramp: 'gold', accent: '#facc15', seed: 102 },
      surge: { style: 'ki_flames', ramp: 'ssjBlue', ramp2: 'gold', accent: '#38bdf8', seed: 103 },
      alert: { style: 'ki_flames', ramp: 'crimson', ramp2: 'fire', accent: '#ef4444', seed: 104 },
    },
    alpha: {
      // Naruto: Konoha wind/leaves -> Rasengan chakra vortex -> Kurama Nine-Tails flames -> Bijuu crimson flare
      idle: { style: 'rasengan_kurama', ramp: 'ssjBlue', accent: '#38bdf8', seed: 111 },
      active: { style: 'rasengan_kurama', ramp: 'ssjBlue', accent: '#38bdf8', seed: 112 },
      surge: { style: 'rasengan_kurama', ramp: 'fire', accent: '#f97316', seed: 113 },
      alert: { style: 'rasengan_kurama', ramp: 'crimson', accent: '#ef4444', seed: 114 },
    },
    tracker: {
      // Luffy: Warm sun-motes -> Gear 2 steam puffs -> Conqueror's Haki black+crimson lightning -> Red Hawk embers
      idle: { style: 'steam_haki', ramp: 'gold', accent: '#f59e0b', seed: 121 },
      active: { style: 'steam_haki', ramp: 'steam', accent: '#fb7185', seed: 122 },
      surge: { style: 'steam_haki', ramp: 'blackCrimson', accent: '#ef4444', seed: 123 },
      alert: { style: 'steam_haki', ramp: 'crimson', accent: '#dc2626', seed: 124 },
    },
    hunter: {
      // Ichigo: Cyan soul embers -> Shikai Reiatsu flames -> Bankai black-core crimson flames + Getsuga -> Hollow lightning
      idle: { style: 'reiatsu_bankai', ramp: 'ssjBlue', accent: '#38bdf8', seed: 131 },
      active: { style: 'reiatsu_bankai', ramp: 'ssjBlue', accent: '#38bdf8', seed: 132 },
      surge: { style: 'reiatsu_bankai', ramp: 'blackCrimson', accent: '#ef4444', seed: 133 },
      alert: { style: 'reiatsu_bankai', ramp: 'blackCrimson', accent: '#dc2626', seed: 134 },
    },
    sentinel: {
      // Zoro: Emerald blade glints -> Santoryu emerald wind-slash cyclone -> Asura dark-violet + emerald -> Crimson-emerald cross-slashes
      idle: { style: 'wind_slash_asura', ramp: 'emerald', accent: '#10b981', seed: 141 },
      active: { style: 'wind_slash_asura', ramp: 'emerald', accent: '#10b981', seed: 142 },
      surge: { style: 'wind_slash_asura', ramp: 'violet', accent: '#a855f7', seed: 143 },
      alert: { style: 'wind_slash_asura', ramp: 'crimson', accent: '#ef4444', seed: 144 },
    },
    arctic: {
      // Gojo: Infinity spatial ripples -> Limitless Azure gravity rings -> Hollow Purple (Red+Blue orbs + Violet void) -> Domain fracture
      idle: { style: 'limitless_gojo', ramp: 'ssjBlue', accent: '#38bdf8', seed: 151 },
      active: { style: 'limitless_gojo', ramp: 'azure', accent: '#3b82f6', seed: 152 },
      surge: { style: 'limitless_gojo', ramp: 'violet', accent: '#a855f7', seed: 153 },
      alert: { style: 'limitless_gojo', ramp: 'magenta', accent: '#c026d3', seed: 154 },
    },
    watcher: {
      // Levi: Silver glints -> ODM silver cables + emerald gas jets -> Spin-Slash whirlwind -> Crimson blade-warning sparks
      idle: { style: 'odm_blades', ramp: 'silver', accent: '#94a3b8', seed: 161 },
      active: { style: 'odm_blades', ramp: 'leaf', accent: '#22c55e', seed: 162 },
      surge: { style: 'odm_blades', ramp: 'leaf', accent: '#22c55e', seed: 163 },
      alert: { style: 'odm_blades', ramp: 'crimson', accent: '#ef4444', seed: 164 },
    },
  },

  'pocket-monsters': {
    coordinator: {
      // Pikachu: static sparks -> crackling electric arcs -> blue-gold Thunderbolt surge -> red-gold overcharge
      idle: { style: 'electric_volt', ramp: 'gold', accent: '#fde047', seed: 201 },
      active: { style: 'electric_volt', ramp: 'gold', accent: '#facc15', seed: 202 },
      surge: { style: 'electric_volt', ramp: 'ssjBlue', ramp2: 'gold', accent: '#38bdf8', seed: 203 },
      alert: { style: 'electric_volt', ramp: 'crimson', ramp2: 'gold', accent: '#ef4444', seed: 204 },
    },
    alpha: {
      // Charizard: warm embers -> roaring orange dragon flames -> blue-hot Mega dragonfire -> crimson flare
      idle: { style: 'ki_flames', ramp: 'fire', accent: '#fb923c', seed: 211 },
      active: { style: 'ki_flames', ramp: 'fire', ramp2: 'gold', accent: '#f97316', seed: 212 },
      surge: { style: 'ki_flames', ramp: 'ssjBlue', ramp2: 'cyan', accent: '#38bdf8', seed: 213 },
      alert: { style: 'ki_flames', ramp: 'crimson', ramp2: 'fire', accent: '#ef4444', seed: 214 },
    },
    tracker: {
      // Squirtle: water bubbles -> swirling aqua ribbons -> roaring foam Hydro Pump -> stormy tide
      idle: { style: 'hydro_torrent', ramp: 'ssjBlue', accent: '#38bdf8', seed: 221 },
      active: { style: 'hydro_torrent', ramp: 'ssjBlue', accent: '#0ea5e9', seed: 222 },
      surge: { style: 'hydro_torrent', ramp: 'cyan', accent: '#22d3ee', seed: 223 },
      alert: { style: 'hydro_torrent', ramp: 'gold', accent: '#f59e0b', seed: 224 },
    },
    hunter: {
      // Gengar: eerie violet wisps -> shadow mist & ghostly flames -> Phantom Nightmare -> crimson-purple curse
      idle: { style: 'shadow_phantom', ramp: 'violet', accent: '#a855f7', seed: 231 },
      active: { style: 'shadow_phantom', ramp: 'violet', accent: '#9333ea', seed: 232 },
      surge: { style: 'shadow_phantom', ramp: 'magenta', accent: '#c026d3', seed: 233 },
      alert: { style: 'shadow_phantom', ramp: 'crimson', accent: '#ef4444', seed: 234 },
    },
    sentinel: {
      // Bulbasaur: drifting leaves -> razor-leaf & pollen -> Solar Beam burst -> warning thorn sparks
      idle: { style: 'nature_solar', ramp: 'leaf', accent: '#22c55e', seed: 241 },
      active: { style: 'nature_solar', ramp: 'emerald', accent: '#10b981', seed: 242 },
      surge: { style: 'nature_solar', ramp: 'leaf', accent: '#facc15', seed: 243 },
      alert: { style: 'nature_solar', ramp: 'gold', accent: '#f59e0b', seed: 244 },
    },
    arctic: {
      // Mewtwo: lavender levitation motes -> magenta-violet psychic rings -> Psystrike shards -> crimson overload
      idle: { style: 'psychic_cosmos', ramp: 'violet', accent: '#c084fc', seed: 251 },
      active: { style: 'psychic_cosmos', ramp: 'violet', accent: '#a855f7', seed: 252 },
      surge: { style: 'psychic_cosmos', ramp: 'magenta', accent: '#e879f9', seed: 253 },
      alert: { style: 'psychic_cosmos', ramp: 'crimson', accent: '#ef4444', seed: 254 },
    },
    watcher: {
      // Umbreon: indigo moonlight mist -> golden ring halos -> Dark Pulse eclipse waves -> crimson blood-moon
      idle: { style: 'psychic_cosmos', ramp: 'indigo', accent: '#818cf8', seed: 261 },
      active: { style: 'psychic_cosmos', ramp: 'indigo', ramp2: 'gold', accent: '#facc15', seed: 262 },
      surge: { style: 'psychic_cosmos', ramp: 'indigo', ramp2: 'gold', accent: '#6366f1', seed: 263 },
      alert: { style: 'psychic_cosmos', ramp: 'crimson', accent: '#ef4444', seed: 264 },
    },
  },

  kittens: {
    coordinator: {
      idle: { style: 'cozy_magic', motif: 'starlight', ramp: 'ssjBlue', accent: '#93c5fd', seed: 301 },
      active: { style: 'cozy_magic', motif: 'starlight', ramp: 'ssjBlue', ramp2: 'gold', accent: '#38bdf8', seed: 302 },
      surge: { style: 'cozy_magic', motif: 'starlight', ramp: 'gold', ramp2: 'ssjBlue', accent: '#facc15', seed: 303 },
      alert: { style: 'cozy_magic', motif: 'starlight', ramp: 'crimson', accent: '#ef4444', seed: 304 },
    },
    alpha: {
      idle: { style: 'cozy_magic', motif: 'fireflies', ramp: 'gold', accent: '#fcd34d', seed: 311 },
      active: { style: 'cozy_magic', motif: 'fireflies', ramp: 'gold', accent: '#f59e0b', seed: 312 },
      surge: { style: 'cozy_magic', motif: 'fireflies', ramp: 'fire', ramp2: 'gold', accent: '#f97316', seed: 313 },
      alert: { style: 'cozy_magic', motif: 'fireflies', ramp: 'crimson', accent: '#ef4444', seed: 314 },
    },
    tracker: {
      idle: { style: 'cozy_magic', motif: 'frost', ramp: 'cyan', accent: '#67e8f9', seed: 321 },
      active: { style: 'cozy_magic', motif: 'frost', ramp: 'cyan', accent: '#22d3ee', seed: 322 },
      surge: { style: 'cozy_magic', motif: 'frost', ramp: 'ssjBlue', accent: '#38bdf8', seed: 323 },
      alert: { style: 'cozy_magic', motif: 'frost', ramp: 'gold', accent: '#f59e0b', seed: 324 },
    },
    hunter: {
      idle: { style: 'shadow_phantom', ramp: 'violet', accent: '#c084fc', seed: 331 },
      active: { style: 'shadow_phantom', ramp: 'violet', accent: '#a855f7', seed: 332 },
      surge: { style: 'shadow_phantom', ramp: 'magenta', accent: '#c026d3', seed: 333 },
      alert: { style: 'shadow_phantom', ramp: 'crimson', accent: '#ef4444', seed: 334 },
    },
    sentinel: {
      idle: { style: 'cozy_magic', motif: 'fireflies', ramp: 'emerald', accent: '#6ee7b7', seed: 341 },
      active: { style: 'cozy_magic', motif: 'fireflies', ramp: 'emerald', ramp2: 'gold', accent: '#10b981', seed: 342 },
      surge: { style: 'nature_solar', ramp: 'emerald', accent: '#34d399', seed: 343 },
      alert: { style: 'cozy_magic', motif: 'fireflies', ramp: 'gold', accent: '#f59e0b', seed: 344 },
    },
    arctic: {
      idle: { style: 'cozy_magic', motif: 'frost', ramp: 'ice', accent: '#bae6fd', seed: 351 },
      active: { style: 'cozy_magic', motif: 'frost', ramp: 'ice', accent: '#60a5fa', seed: 352 },
      surge: { style: 'cozy_magic', motif: 'frost', ramp: 'ssjBlue', accent: '#38bdf8', seed: 353 },
      alert: { style: 'cozy_magic', motif: 'frost', ramp: 'gold', accent: '#f59e0b', seed: 354 },
    },
    watcher: {
      idle: { style: 'psychic_cosmos', ramp: 'indigo', accent: '#a5b4fc', seed: 361 },
      active: { style: 'psychic_cosmos', ramp: 'indigo', ramp2: 'gold', accent: '#818cf8', seed: 362 },
      surge: { style: 'psychic_cosmos', ramp: 'gold', ramp2: 'indigo', accent: '#facc15', seed: 363 },
      alert: { style: 'psychic_cosmos', ramp: 'crimson', accent: '#ef4444', seed: 364 },
    },
  },

  owls: {
    coordinator: {
      idle: { style: 'cozy_magic', motif: 'feathers', ramp: 'ssjBlue', accent: '#7dd3fc', seed: 401 },
      active: { style: 'cozy_magic', motif: 'feathers', ramp: 'ssjBlue', ramp2: 'gold', accent: '#38bdf8', seed: 402 },
      surge: { style: 'cozy_magic', motif: 'feathers', ramp: 'gold', ramp2: 'ssjBlue', accent: '#facc15', seed: 403 },
      alert: { style: 'cozy_magic', motif: 'feathers', ramp: 'crimson', accent: '#ef4444', seed: 404 },
    },
    alpha: {
      idle: { style: 'cozy_magic', motif: 'feathers', ramp: 'fire', accent: '#fdba74', seed: 411 },
      active: { style: 'cozy_magic', motif: 'feathers', ramp: 'fire', ramp2: 'gold', accent: '#f97316', seed: 412 },
      surge: { style: 'ki_flames', ramp: 'fire', ramp2: 'gold', accent: '#facc15', seed: 413 },
      alert: { style: 'cozy_magic', motif: 'feathers', ramp: 'crimson', accent: '#ef4444', seed: 414 },
    },
    tracker: {
      idle: { style: 'cozy_magic', motif: 'feathers', ramp: 'cyan', accent: '#67e8f9', seed: 421 },
      active: { style: 'cozy_magic', motif: 'feathers', ramp: 'cyan', accent: '#22d3ee', seed: 422 },
      surge: { style: 'cozy_magic', motif: 'feathers', ramp: 'ssjBlue', accent: '#38bdf8', seed: 423 },
      alert: { style: 'cozy_magic', motif: 'feathers', ramp: 'gold', accent: '#f59e0b', seed: 424 },
    },
    hunter: {
      idle: { style: 'shadow_phantom', ramp: 'violet', accent: '#c084fc', seed: 431 },
      active: { style: 'shadow_phantom', ramp: 'violet', accent: '#a855f7', seed: 432 },
      surge: { style: 'shadow_phantom', ramp: 'magenta', accent: '#c026d3', seed: 433 },
      alert: { style: 'shadow_phantom', ramp: 'crimson', accent: '#ef4444', seed: 434 },
    },
    sentinel: {
      idle: { style: 'nature_solar', ramp: 'emerald', accent: '#6ee7b7', seed: 441 },
      active: { style: 'nature_solar', ramp: 'emerald', accent: '#10b981', seed: 442 },
      surge: { style: 'nature_solar', ramp: 'leaf', accent: '#22c55e', seed: 443 },
      alert: { style: 'nature_solar', ramp: 'gold', accent: '#f59e0b', seed: 444 },
    },
    arctic: {
      idle: { style: 'cozy_magic', motif: 'frost', ramp: 'ice', accent: '#bae6fd', seed: 451 },
      active: { style: 'cozy_magic', motif: 'frost', ramp: 'ice', accent: '#60a5fa', seed: 452 },
      surge: { style: 'cozy_magic', motif: 'frost', ramp: 'ssjBlue', accent: '#38bdf8', seed: 453 },
      alert: { style: 'cozy_magic', motif: 'frost', ramp: 'gold', accent: '#f59e0b', seed: 454 },
    },
    watcher: {
      idle: { style: 'psychic_cosmos', ramp: 'indigo', accent: '#a5b4fc', seed: 461 },
      active: { style: 'psychic_cosmos', ramp: 'indigo', ramp2: 'gold', accent: '#818cf8', seed: 462 },
      surge: { style: 'psychic_cosmos', ramp: 'gold', ramp2: 'indigo', accent: '#facc15', seed: 463 },
      alert: { style: 'psychic_cosmos', ramp: 'crimson', accent: '#ef4444', seed: 464 },
    },
  },

  bots: {
    coordinator: {
      idle: { style: 'mecha_reactor', motif: 'ion_ring', ramp: 'ssjBlue', accent: '#7dd3fc', seed: 501 },
      active: { style: 'mecha_reactor', motif: 'ion_ring', ramp: 'ssjBlue', ramp2: 'gold', accent: '#38bdf8', seed: 502 },
      surge: { style: 'mecha_reactor', motif: 'ion_ring', ramp: 'gold', ramp2: 'ssjBlue', accent: '#facc15', seed: 503 },
      alert: { style: 'mecha_reactor', motif: 'ion_ring', ramp: 'crimson', accent: '#ef4444', seed: 504 },
    },
    alpha: {
      idle: { style: 'mecha_reactor', motif: 'plasma_thruster', ramp: 'gold', accent: '#fcd34d', seed: 511 },
      active: { style: 'mecha_reactor', motif: 'plasma_thruster', ramp: 'gold', accent: '#f59e0b', seed: 512 },
      surge: { style: 'mecha_reactor', motif: 'plasma_thruster', ramp: 'fire', ramp2: 'gold', accent: '#f97316', seed: 513 },
      alert: { style: 'mecha_reactor', motif: 'plasma_thruster', ramp: 'crimson', accent: '#ef4444', seed: 514 },
    },
    tracker: {
      idle: { style: 'mecha_reactor', motif: 'radar_sweep', ramp: 'cyan', accent: '#67e8f9', seed: 521 },
      active: { style: 'mecha_reactor', motif: 'radar_sweep', ramp: 'cyan', accent: '#22d3ee', seed: 522 },
      surge: { style: 'mecha_reactor', motif: 'radar_sweep', ramp: 'ssjBlue', accent: '#38bdf8', seed: 523 },
      alert: { style: 'mecha_reactor', motif: 'radar_sweep', ramp: 'gold', accent: '#f59e0b', seed: 524 },
    },
    hunter: {
      idle: { style: 'mecha_reactor', motif: 'emp_arc', ramp: 'violet', accent: '#c084fc', seed: 531 },
      active: { style: 'mecha_reactor', motif: 'emp_arc', ramp: 'violet', accent: '#a855f7', seed: 532 },
      surge: { style: 'mecha_reactor', motif: 'emp_arc', ramp: 'magenta', ramp2: 'violet', accent: '#e879f9', seed: 533 },
      alert: { style: 'mecha_reactor', motif: 'emp_arc', ramp: 'crimson', accent: '#ef4444', seed: 534 },
    },
    sentinel: {
      idle: { style: 'mecha_reactor', motif: 'aegis_hex', ramp: 'emerald', accent: '#6ee7b7', seed: 541 },
      active: { style: 'mecha_reactor', motif: 'aegis_hex', ramp: 'emerald', accent: '#10b981', seed: 542 },
      surge: { style: 'mecha_reactor', motif: 'aegis_hex', ramp: 'emerald', ramp2: 'cyan', accent: '#34d399', seed: 543 },
      alert: { style: 'mecha_reactor', motif: 'aegis_hex', ramp: 'gold', accent: '#f59e0b', seed: 544 },
    },
    arctic: {
      idle: { style: 'mecha_reactor', motif: 'cryo_vent', ramp: 'ice', accent: '#bae6fd', seed: 551 },
      active: { style: 'mecha_reactor', motif: 'cryo_vent', ramp: 'ice', accent: '#60a5fa', seed: 552 },
      surge: { style: 'mecha_reactor', motif: 'cryo_vent', ramp: 'cyan', accent: '#22d3ee', seed: 553 },
      alert: { style: 'mecha_reactor', motif: 'cryo_vent', ramp: 'gold', accent: '#f59e0b', seed: 554 },
    },
    watcher: {
      idle: { style: 'mecha_reactor', motif: 'orbital_halo', ramp: 'indigo', accent: '#a5b4fc', seed: 561 },
      active: { style: 'mecha_reactor', motif: 'orbital_halo', ramp: 'indigo', ramp2: 'gold', accent: '#818cf8', seed: 562 },
      surge: { style: 'mecha_reactor', motif: 'orbital_halo', ramp: 'gold', ramp2: 'indigo', accent: '#facc15', seed: 563 },
      alert: { style: 'mecha_reactor', motif: 'orbital_halo', ramp: 'crimson', accent: '#ef4444', seed: 564 },
    },
  },

  spirits: {
    coordinator: {
      idle: { style: 'cozy_magic', motif: 'foxfire', ramp: 'ssjBlue', accent: '#7dd3fc', seed: 601 },
      active: { style: 'cozy_magic', motif: 'foxfire', ramp: 'ssjBlue', accent: '#38bdf8', seed: 602 },
      surge: { style: 'cozy_magic', motif: 'foxfire', ramp: 'azure', ramp2: 'cyan', accent: '#60a5fa', seed: 603 },
      alert: { style: 'cozy_magic', motif: 'foxfire', ramp: 'crimson', accent: '#ef4444', seed: 604 },
    },
    alpha: {
      idle: { style: 'cozy_magic', motif: 'fireflies', ramp: 'gold', accent: '#fcd34d', seed: 611 },
      active: { style: 'cozy_magic', motif: 'fireflies', ramp: 'gold', ramp2: 'fire', accent: '#f59e0b', seed: 612 },
      surge: { style: 'ki_flames', ramp: 'crimson', ramp2: 'gold', accent: '#ef4444', seed: 613 },
      alert: { style: 'ki_flames', ramp: 'crimson', accent: '#dc2626', seed: 614 },
    },
    tracker: {
      idle: { style: 'nature_solar', ramp: 'leaf', accent: '#86efac', seed: 621 },
      active: { style: 'nature_solar', ramp: 'leaf', accent: '#22c55e', seed: 622 },
      surge: { style: 'nature_solar', ramp: 'emerald', accent: '#10b981', seed: 623 },
      alert: { style: 'nature_solar', ramp: 'gold', accent: '#f59e0b', seed: 624 },
    },
    hunter: {
      idle: { style: 'electric_volt', ramp: 'violet', accent: '#c084fc', seed: 631 },
      active: { style: 'electric_volt', ramp: 'violet', accent: '#a855f7', seed: 632 },
      surge: { style: 'electric_volt', ramp: 'crimson', ramp2: 'violet', accent: '#ef4444', seed: 633 },
      alert: { style: 'electric_volt', ramp: 'crimson', accent: '#dc2626', seed: 634 },
    },
    sentinel: {
      idle: { style: 'nature_solar', ramp: 'emerald', accent: '#6ee7b7', seed: 641 },
      active: { style: 'nature_solar', ramp: 'emerald', accent: '#10b981', seed: 642 },
      surge: { style: 'nature_solar', ramp: 'emerald', accent: '#facc15', seed: 643 },
      alert: { style: 'nature_solar', ramp: 'gold', accent: '#f59e0b', seed: 644 },
    },
    arctic: {
      idle: { style: 'cozy_magic', motif: 'frost', ramp: 'ice', accent: '#bae6fd', seed: 651 },
      active: { style: 'cozy_magic', motif: 'frost', ramp: 'ice', accent: '#60a5fa', seed: 652 },
      surge: { style: 'cozy_magic', motif: 'frost', ramp: 'ssjBlue', accent: '#38bdf8', seed: 653 },
      alert: { style: 'cozy_magic', motif: 'frost', ramp: 'gold', accent: '#f59e0b', seed: 654 },
    },
    watcher: {
      idle: { style: 'cozy_magic', motif: 'starlight', ramp: 'gold', accent: '#fde047', seed: 661 },
      active: { style: 'cozy_magic', motif: 'starlight', ramp: 'gold', ramp2: 'indigo', accent: '#facc15', seed: 662 },
      surge: { style: 'psychic_cosmos', ramp: 'indigo', ramp2: 'gold', accent: '#818cf8', seed: 663 },
      alert: { style: 'cozy_magic', motif: 'starlight', ramp: 'crimson', accent: '#ef4444', seed: 664 },
    },
  },
};

/* ============================================================================
   STRIP PACKER & PACK AURA BAKER
   ============================================================================ */

function packHorizontalStrip(frames, w, h) {
  const totalW = w * frames.length;
  const rgba = new Uint8ClampedArray(totalW * h * 4);
  for (let i = 0; i < frames.length; i += 1) {
    const src = frames[i];
    const xOff = i * w;
    for (let y = 0; y < h; y += 1) {
      const dstRow = (y * totalW + xOff) * 4;
      const srcRow = y * w * 4;
      rgba.set(src.subarray(srcRow, srcRow + w * 4), dstRow);
    }
  }
  return encodePNG(totalW, h, rgba);
}

function renderAuraPair(spec) {
  const renderer = STYLE_RENDERERS[spec.style];
  if (!renderer) {
    throw new Error(`Unknown aura style: ${spec.style}`);
  }
  const [ox, oy] = AURA_ORIGIN;
  const bufBack = createFrame(AURA_WIDTH, AURA_HEIGHT);
  const bufFront = createFrame(AURA_WIDTH, AURA_HEIGHT);
  const backFrames = [];
  const frontFrames = [];

  for (let f = 0; f < AURA_FRAMES; f += 1) {
    const t = f / AURA_FPS;
    const ph = (t / AURA_DURATION) % 1;
    clearFrame(bufBack);
    clearFrame(bufFront);

    const pBack = painterFor(bufBack).reset().place(ox, oy);
    const pFront = painterFor(bufFront).reset().place(ox, oy);

    renderer(pBack, t, ph, false, spec);
    renderer(pFront, t, ph, true, spec);

    edgeFade(bufBack, 3);
    edgeFade(bufFront, 3);

    backFrames.push(composite(bufBack, new Uint8ClampedArray(AURA_WIDTH * AURA_HEIGHT * 4), null));
    frontFrames.push(composite(bufFront, new Uint8ClampedArray(AURA_WIDTH * AURA_HEIGHT * 4), null));
  }

  return {
    backPng: packHorizontalStrip(backFrames, AURA_WIDTH, AURA_HEIGHT),
    frontPng: packHorizontalStrip(frontFrames, AURA_WIDTH, AURA_HEIGHT),
  };
}

/**
 * Bake all 7 archetypes x 4 phases x 2 layers (56 PNG strips) into `<packDir>/auras/`
 * and return the manifest fields ready to spread into `character-pack.json`.
 */
export function bakePackAuras(packId, packDir) {
  const packSpecs = PACK_AURA_SPECS[packId];
  if (!packSpecs) {
    throw new Error(`No aura specifications defined for pack "${packId}"`);
  }

  const aurasDir = path.join(packDir, 'auras');
  fs.mkdirSync(aurasDir, { recursive: true });

  const aurasManifest = {};
  let totalBytes = 0;
  let fileCount = 0;

  for (const arch of AURA_ARCHETYPES) {
    const archSpecs = packSpecs[arch];
    if (!archSpecs) {
      throw new Error(`Missing aura specs for ${packId}/${arch}`);
    }
    aurasManifest[arch] = {};
    for (const phase of AURA_PHASES) {
      const spec = archSpecs[phase];
      if (!spec) {
        throw new Error(`Missing aura spec for ${packId}/${arch}/${phase}`);
      }
      if (!/^#[0-9a-f]{6}$/.test(spec.accent)) {
        throw new Error(`Invalid lowercase #rrggbb accent "${spec.accent}" for ${packId}/${arch}/${phase}`);
      }

      const { backPng, frontPng } = renderAuraPair({ ...spec, phase });
      const backFile = `${arch}-${phase}-back.png`;
      const frontFile = `${arch}-${phase}-front.png`;
      fs.writeFileSync(path.join(aurasDir, backFile), backPng);
      fs.writeFileSync(path.join(aurasDir, frontFile), frontPng);
      totalBytes += backPng.length + frontPng.length;
      fileCount += 2;

      aurasManifest[arch][phase] = {
        back: `auras/${backFile}`,
        front: `auras/${frontFile}`,
        accent: spec.accent,
      };
    }
  }

  return {
    auraWidth: AURA_WIDTH,
    auraHeight: AURA_HEIGHT,
    auraFrames: AURA_FRAMES,
    auraFps: AURA_FPS,
    auras: aurasManifest,
    totalBytes,
    fileCount,
  };
}
