import React from 'react';
import { interpolate, spring, useCurrentFrame, useVideoConfig } from 'remotion';
import { KITE_MOTION, KITE_THEME, LINEAR_STAGE, innerRadius } from '../theme';

export interface WorkbenchBridgeHeroProps {
  /** Local frame when the unified workbench splits cleanly into Thread + Terminal + Diffs (default 54). */
  snapFrame?: number;
  /** Total duration of the bridge in frames (default 150 = 2.50s @ 60fps). */
  sceneFrames?: number;
  /** Optional chapter kicker override (default `"06 · UNIFIED WORKBENCH"`). */
  kicker?: string;
}

const DIFF_LINES = [
  { no: '41', sign: ' ', text: 'export async function dispatch(job) {', kind: 'ctx' as const },
  { no: '42', sign: '−', text: '  queue.push(job);', kind: 'del' as const },
  { no: '42', sign: '+', text: '  if (queue.size >= MAX) return reject();', kind: 'add' as const },
  { no: '43', sign: '+', text: '  dedupe.set(job.id, TTL_300S);', kind: 'add' as const },
] as const;

/**
 * Linear-Grade 2.5D Unified Center Workbench & Splits Choreographer (`06 · WORKBENCH & DIFFS`).
 *
 * Replaces the retired `Code | Thread` ModePillHero with Kite `v0.1.157`'s real full-height `y=0`
 * shell architecture: animates smoothly at `snapFrame` from a single centered Thread pane into a
 * crisp 3-pane split (`Thread | Terminal agy | Diffs +28 -4`) crowned by the `y=0` Workbench Tab
 * Strip, KiteSpace isolated worktree pill, and `26px` bottom telemetry StatusBar.
 */
export const WorkbenchBridgeHero: React.FC<WorkbenchBridgeHeroProps> = ({
  snapFrame = 54,
  sceneFrames = 150,
  kicker = '06 · UNIFIED WORKBENCH',
}) => {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const isPortrait = height > width;
  const isInstant = snapFrame <= 0;

  const enterOpacity = isInstant
    ? 1
    : interpolate(frame, [0, 22], [0, 1], {
        easing: KITE_MOTION.easeCinematic,
        extrapolateLeft: 'clamp',
        extrapolateRight: 'clamp',
      });

  const splitSpring = isInstant
    ? 1
    : frame >= snapFrame
      ? spring({
          frame: frame - snapFrame,
          fps,
          config: { stiffness: 170, damping: 24, mass: 1.08 },
        })
      : 0;
  const split = Math.max(0, Math.min(1, splitSpring));

  const rotX = isInstant ? 0 : interpolate(split, [0, 1], [6.5, 0]);
  const rotY = isInstant ? 0 : interpolate(split, [0, 1], [2.4, 0]);
  const driftScale = interpolate(frame, [0, Math.max(1, sceneFrames - 1)], [0.99, 1.012], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  // Glowing split resizer flash right as panes separate
  const dividerGlow = isInstant
    ? 0.28
    : interpolate(frame, [snapFrame - 2, snapFrame + 8, snapFrame + 32], [0, 1, 0.25], {
        extrapolateLeft: 'clamp',
        extrapolateRight: 'clamp',
      });

  // Pane flex ratios morph smoothly from single full-width Thread -> balanced 3-pane split
  const threadFlex = interpolate(split, [0, 1], [1.0, 0.30]);
  const terminalFlex = interpolate(split, [0, 1], [0.001, 0.33]);
  const diffFlex = interpolate(split, [0, 1], [0.001, 0.37]);
  const secondaryOpacity = interpolate(split, [0.18, 0.72], [0, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const stageW = isPortrait ? 880 : 1220;
  const windowH = isPortrait ? 480 : 448;

  return (
    <div
      style={{
        width: stageW,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 24,
        opacity: enterOpacity,
        transform: `perspective(1600px) rotateX(${rotX.toFixed(2)}deg) rotateY(${rotY.toFixed(2)}deg) scale(${driftScale.toFixed(5)})`,
        willChange: 'transform, opacity',
      }}
    >
      {/* Architectural Header */}
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10, textAlign: 'center' }}>
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
          <span
            style={{
              width: 7,
              height: 7,
              borderRadius: KITE_THEME.radiusPill,
              backgroundColor: KITE_THEME.accent,
              boxShadow: '0 0 0 3px rgba(92, 143, 255, 0.20)',
            }}
          />
          <span
            style={{
              fontFamily: KITE_THEME.fontMono,
              fontSize: 12,
              fontWeight: 600,
              letterSpacing: '0.15em',
              color: '#93c5fd',
            }}
          >
            {kicker}
          </span>
          <span style={{ color: 'rgba(255,255,255,0.18)', fontFamily: KITE_THEME.fontMono, fontSize: 12 }}>/</span>
          <span style={{ fontFamily: KITE_THEME.fontMono, fontSize: 12, color: KITE_THEME.champagneGold }}>
            FULL-HEIGHT SPLITS · KITESPACE
          </span>
        </div>

        <div
          style={{
            fontFamily: KITE_THEME.fontSans,
            fontSize: isPortrait ? 36 : 46,
            fontWeight: 600,
            letterSpacing: '-0.036em',
            lineHeight: 1.06,
            color: KITE_THEME.textPrimary,
          }}
        >
          Threads, terminals &amp; diffs. One native surface.
        </div>
      </div>

      {/* Machined `v0.1.157` Full-Height Shell Window Schematic */}
      <div
        style={{
          width: '100%',
          height: windowH,
          borderRadius: KITE_THEME.radiusDialog,
          padding: 1,
          background:
            'linear-gradient(180deg, rgba(92, 143, 255, 0.42) 0%, rgba(255, 255, 255, 0.12) 38%, rgba(255, 255, 255, 0.05) 100%)',
          boxShadow: LINEAR_STAGE.shadowDeep,
          boxSizing: 'border-box',
        }}
      >
        <div
          style={{
            position: 'relative',
            width: '100%',
            height: '100%',
            borderRadius: innerRadius(KITE_THEME.radiusDialog),
            background: 'linear-gradient(180deg, #0d1017 0%, #090b10 100%)',
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden',
          }}
        >
          {/* Top 1px Specular Rim */}
          <div
            aria-hidden="true"
            style={{
              position: 'absolute',
              left: '10%',
              right: '10%',
              top: 0,
              height: 1.5,
              background: LINEAR_STAGE.cobaltRim,
              opacity: 0.78,
              pointerEvents: 'none',
            }}
          />

          {/* Real `v0.1.157` Full-Height `y=0` Workbench Tab Strip (`38px`) */}
          <div
            style={{
              height: 38,
              padding: '0 16px',
              backgroundColor: '#0b0d13',
              borderBottom: '1px solid rgba(255, 255, 255, 0.07)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexShrink: 0,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              {[
                { label: 'Thread · Webhook v2', active: split < 0.45, accent: '#93c5fd', always: true },
                { label: 'Terminal · agy', active: split >= 0.45, accent: '#4ade80', always: false },
                { label: 'Diff · src/runtime.ts', active: false, accent: '#E2C086', always: false },
              ].map((tab) => (
                <div
                  key={tab.label}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 7,
                    padding: '6px 12px',
                    borderRadius: KITE_THEME.radiusSm,
                    backgroundColor: tab.active ? 'rgba(255, 255, 255, 0.07)' : 'transparent',
                    border: `1px solid ${tab.active ? 'rgba(255, 255, 255, 0.12)' : 'transparent'}`,
                    opacity: tab.always ? 1 : secondaryOpacity,
                    transform: tab.always ? undefined : `translate3d(${interpolate(secondaryOpacity, [0, 1], [-10, 0]).toFixed(1)}px, 0, 0)`,
                  }}
                >
                  <span
                    style={{
                      width: 6,
                      height: 6,
                      borderRadius: KITE_THEME.radiusPill,
                      backgroundColor: tab.accent,
                    }}
                  />
                  <span
                    style={{
                      fontFamily: KITE_THEME.fontMono,
                      fontSize: 11.5,
                      fontWeight: tab.active ? 600 : 500,
                      color: tab.active ? KITE_THEME.textPrimary : LINEAR_STAGE.textInkMuted,
                    }}
                  >
                    {tab.label}
                  </span>
                </div>
              ))}
            </div>

            {/* KiteSpace Isolated Worktree Badge */}
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 7,
                padding: '4px 10px',
                borderRadius: KITE_THEME.radiusPill,
                backgroundColor: 'rgba(226, 192, 134, 0.10)',
                border: '1px solid rgba(226, 192, 134, 0.28)',
              }}
            >
              <span style={{ width: 6, height: 6, borderRadius: 999, backgroundColor: KITE_THEME.champagneGold }} />
              <span style={{ fontFamily: KITE_THEME.fontMono, fontSize: 10.5, fontWeight: 600, color: KITE_THEME.champagneGold }}>
                KiteSpace · wt/idempotency-v2
              </span>
            </div>
          </div>

          {/* Animated Multi-Pane Split Surface */}
          <div style={{ flex: 1, display: 'flex', minHeight: 0, position: 'relative' }}>
            {/* Pane 1: Thread */}
            <div
              style={{
                flex: threadFlex,
                minWidth: 0,
                padding: '20px 22px',
                display: 'flex',
                flexDirection: 'column',
                gap: 14,
                overflow: 'hidden',
              }}
            >
              <span style={{ fontFamily: KITE_THEME.fontMono, fontSize: 10.5, letterSpacing: '0.12em', color: '#93c5fd' }}>
                THREAD
              </span>
              <div
                style={{
                  padding: '12px 14px',
                  borderRadius: KITE_THEME.radiusControl,
                  backgroundColor: 'rgba(92, 143, 255, 0.08)',
                  border: '1px solid rgba(92, 143, 255, 0.22)',
                  fontFamily: KITE_THEME.fontSans,
                  fontSize: 13.5,
                  color: KITE_THEME.textPrimary,
                  lineHeight: 1.4,
                }}
              >
                Enforce 256-slot backpressure cap &amp; 300s dedupe TTL in runtime.ts
              </div>
              <div style={{ borderLeft: '2px solid rgba(255,255,255,0.12)', paddingLeft: 12, display: 'flex', flexDirection: 'column', gap: 9 }}>
                <div style={{ fontFamily: KITE_THEME.fontMono, fontSize: 12, color: LINEAR_STAGE.textInkMuted }}>
                  Read <span style={{ color: '#e2e8f0' }}>src/runtime.ts</span>
                </div>
                <div style={{ fontFamily: KITE_THEME.fontMono, fontSize: 12, color: '#93c5fd' }}>
                  Edited <span style={{ color: '#e2e8f0' }}>src/runtime.ts</span>{' '}
                  <span style={{ color: '#4ade80' }}>+28</span> <span style={{ color: '#fb7185' }}>−4</span>
                </div>
                <div style={{ fontFamily: KITE_THEME.fontMono, fontSize: 12, color: '#4ade80' }}>
                  Verified · 24/24 green
                </div>
              </div>
            </div>

            {/* Split Resizer 1 */}
            {split > 0.02 ? (
              <div
                style={{
                  width: 1.5,
                  background: `linear-gradient(180deg, rgba(92,143,255,${(0.25 + dividerGlow * 0.75).toFixed(2)}) 0%, rgba(255,255,255,0.08) 100%)`,
                  boxShadow: dividerGlow > 0.2 ? `0 0 14px rgba(92, 143, 255, ${(dividerGlow * 0.65).toFixed(2)})` : undefined,
                  flexShrink: 0,
                }}
              />
            ) : null}

            {/* Pane 2: Live Terminal (`agy`) */}
            {split > 0.02 ? (
              <div
                style={{
                  flex: terminalFlex,
                  minWidth: 0,
                  padding: '20px 22px',
                  backgroundColor: '#08090d',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 12,
                  opacity: secondaryOpacity,
                  overflow: 'hidden',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <span style={{ fontFamily: KITE_THEME.fontMono, fontSize: 10.5, letterSpacing: '0.12em', color: '#4ade80' }}>
                    TERMINAL · AGY
                  </span>
                  <span style={{ fontFamily: KITE_THEME.fontMono, fontSize: 10.5, color: LINEAR_STAGE.textInkDim }}>
                    ConPTY · 0.4ms
                  </span>
                </div>
                <div style={{ fontFamily: KITE_THEME.fontMono, fontSize: 12.5, color: '#e2e8f0', lineHeight: 1.55 }}>
                  <div>
                    <span style={{ color: '#4ade80' }}>❯</span> agy review src/runtime.ts
                  </div>
                  <div style={{ color: '#93c5fd', marginTop: 8 }}>
                    ✓ Lock-free 256-slot cap verified
                  </div>
                  <div style={{ color: '#4ade80', marginTop: 4 }}>
                    ✓ 300s TTL eviction race-free
                  </div>
                  <div style={{ color: KITE_THEME.champagneGold, marginTop: 4 }}>
                    ✓ Zero breaking IPC regressions
                  </div>
                </div>
              </div>
            ) : null}

            {/* Split Resizer 2 */}
            {split > 0.02 ? (
              <div
                style={{
                  width: 1.5,
                  background: `linear-gradient(180deg, rgba(226,192,134,${(0.22 + dividerGlow * 0.72).toFixed(2)}) 0%, rgba(255,255,255,0.08) 100%)`,
                  flexShrink: 0,
                }}
              />
            ) : null}

            {/* Pane 3: Focused Diffs */}
            {split > 0.02 ? (
              <div
                style={{
                  flex: diffFlex,
                  minWidth: 0,
                  padding: '20px 0 18px',
                  backgroundColor: '#0b0d13',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                  opacity: secondaryOpacity,
                  overflow: 'hidden',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0 20px' }}>
                  <span style={{ fontFamily: KITE_THEME.fontMono, fontSize: 11.5, fontWeight: 600, color: '#e2e8f0' }}>
                    src/runtime.ts
                  </span>
                  <span style={{ fontFamily: KITE_THEME.fontMono, fontSize: 11.5, fontWeight: 600 }}>
                    <span style={{ color: '#4ade80' }}>+28</span>{' '}
                    <span style={{ color: '#fb7185' }}>−4</span>
                  </span>
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', marginTop: 4 }}>
                  {DIFF_LINES.map((row, idx) => {
                    const bg =
                      row.kind === 'add'
                        ? 'rgba(34, 197, 94, 0.12)'
                        : row.kind === 'del'
                          ? 'rgba(239, 68, 68, 0.14)'
                          : 'transparent';
                    const color =
                      row.kind === 'add'
                        ? '#86efac'
                        : row.kind === 'del'
                          ? '#fca5a5'
                          : '#94a3b8';
                    return (
                      <div
                        key={idx}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          height: 36,
                          padding: '0 18px',
                          backgroundColor: bg,
                          borderLeft: `2.5px solid ${row.kind === 'add' ? '#22c55e' : row.kind === 'del' ? '#ef4444' : 'transparent'}`,
                          fontFamily: KITE_THEME.fontMono,
                          fontSize: 12.5,
                          whiteSpace: 'nowrap',
                        }}
                      >
                        <span style={{ width: 30, color: '#475569', fontVariantNumeric: 'tabular-nums' }}>{row.no}</span>
                        <span style={{ width: 16, color, fontWeight: 700 }}>{row.sign}</span>
                        <span style={{ color }}>{row.text}</span>
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : null}
          </div>

          {/* Authentic `v0.1.157` `26px` Bottom Telemetry StatusBar */}
          <div
            style={{
              height: 30,
              padding: '0 16px',
              backgroundColor: '#07080c',
              borderTop: '1px solid rgba(255, 255, 255, 0.07)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              fontFamily: KITE_THEME.fontMono,
              fontSize: 10.5,
              color: LINEAR_STAGE.textInkMuted,
              flexShrink: 0,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
              <span style={{ color: '#4ade80' }}>● KiteSpace: clean</span>
              <span>kite-ctx · 86% saved</span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
              <span style={{ color: '#93c5fd' }}>A 93%</span>
              <span>Ctx 34%</span>
              <span style={{ color: KITE_THEME.champagneGold }}>● Argos</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
