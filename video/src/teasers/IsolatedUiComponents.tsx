import React from 'react';
import { Easing, Img, interpolate, spring, staticFile, useVideoConfig } from 'remotion';
import { KITE_THEME } from '../theme';
import {
  HalftoneField,
  PixelPackSprite,
  Studio3DSprite,
  TeaserCursor,
  VoiceWaveRibbonSvg,
} from './HalftonePrimitives';
import { TEASER_PALETTE } from './teaserConfig';

const GitBranchIcon: React.FC<{ size?: number; color?: string }> = ({ size = 18, color = '#93c5fd' }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round">
    <line x1="6" y1="3" x2="6" y2="15" />
    <circle cx="18" cy="6" r="3" />
    <circle cx="6" cy="18" r="3" />
    <path d="M18 9a9 9 0 0 1-9 9" />
  </svg>
);

const FileCodeIcon: React.FC<{ size?: number; color?: string }> = ({ size = 18, color = '#64748b' }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={1.85} strokeLinecap="round" strokeLinejoin="round">
    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
    <polyline points="14 2 14 8 20 8" />
    <path d="m10 13-2 2 2 2" />
    <path d="m14 17 2-2-2-2" />
  </svg>
);

const CheckIcon: React.FC<{ size?: number; color?: string }> = ({ size = 16, color = '#090a0c' }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round">
    <polyline points="20 6 9 17 4 12" />
  </svg>
);

const MicIcon: React.FC<{ size?: number; color?: string }> = ({ size = 16, color = '#e4e4e7' }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
    <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
    <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
    <line x1="12" y1="19" x2="12" y2="22" />
  </svg>
);

const VolumeIcon: React.FC<{ size?: number; color?: string }> = ({ size = 16, color = '#e4e4e7' }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
    <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
    <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
    <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
  </svg>
);

const ChevronDownIcon: React.FC<{ size?: number; color?: string }> = ({ size = 15, color = '#a1a1aa' }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
    <path d="m6 9 6 6 6-6" />
  </svg>
);

const EndCallIcon: React.FC<{ size?: number; color?: string }> = ({ size = 14, color = '#f87171' }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round">
    <path d="M18 6 6 18" />
    <path d="m6 6 12 12" />
  </svg>
);

/**
 * Kinetic UI Beat 1 — `Spot & ship.` (`300..390f`, 90f = 1.50s)
 * Real Kite DiffCodeViewer + Real Kite DiffsCommitBar worktree staging panel
 * paired with Studio 3D bots (`Obsidian Forge` worried -> `Emerald Aegis` celebratory hop).
 */
export const SpotAndShipBeat: React.FC<{ localFrame: number }> = ({ localFrame }) => {
  const { fps } = useVideoConfig();

  const bugEnter = spring({
    frame: localFrame,
    fps,
    config: { stiffness: 250, damping: 23, mass: 0.9 },
  });
  const bugRecede = interpolate(localFrame, [30, 48], [0, 1], {
    easing: Easing.bezier(0.22, 1, 0.36, 1),
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const bugX = interpolate(bugEnter, [0, 1], [-420, 0]) + interpolate(bugRecede, [0, 1], [0, -148]);
  const bugY = interpolate(bugRecede, [0, 1], [0, -52]);
  const bugScale = interpolate(bugRecede, [0, 1], [1.0, 0.83]);
  const bugRotY = interpolate(bugEnter, [0, 1], [15, 3]) + interpolate(bugRecede, [0, 1], [0, 9]);
  const bugRotZ = interpolate(bugRecede, [0, 1], [-2.0, -4.6]);
  const bugOpacity = interpolate(bugRecede, [0, 1], [1, 0.24]);

  const botAEnter = spring({
    frame: localFrame,
    fps,
    config: { stiffness: 280, damping: 22, mass: 0.85 },
  });
  const botAExit = interpolate(localFrame, [30, 44], [0, 1], {
    easing: Easing.in(Easing.cubic),
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const botAX =
    interpolate(botAEnter, [0, 1], [300, 0]) +
    interpolate(botAExit, [0, 1], [0, 340]);

  // Stage B — Authentic Kite DiffsCommitBar + Worktree Staging Panel
  const patchEnter =
    localFrame < 28
      ? 0
      : spring({
          frame: localFrame - 28,
          fps,
          config: { stiffness: 230, damping: 23, mass: 0.92 },
        });
  const shipLift = interpolate(localFrame, [76, 90], [0, 1], {
    easing: Easing.in(Easing.cubic),
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const patchX =
    interpolate(patchEnter, [0, 1], [660, 0]) + interpolate(shipLift, [0, 1], [0, 190]);
  const patchY =
    interpolate(patchEnter, [0, 1], [240, 0]) + interpolate(shipLift, [0, 1], [0, -120]);
  const patchRotY =
    interpolate(patchEnter, [0, 1], [-16, -1.2]) + interpolate(shipLift, [0, 1], [0, -7]);
  const patchRotZ =
    interpolate(patchEnter, [0, 1], [3.6, 0.3]) + interpolate(shipLift, [0, 1], [0, -2.2]);

  // Click interaction at localFrame = 62 (`362f`), dead-center on Commit CTA `(1454, 412)`
  const clickLocal = 62;
  const committed = localFrame >= clickLocal;
  const pressed = localFrame >= clickLocal && localFrame < clickLocal + 4;
  const cursorT = interpolate(localFrame, [42, clickLocal], [0, 1], {
    easing: Easing.bezier(0.22, 1, 0.36, 1),
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const cursorOpacity = interpolate(localFrame, [39, 44, 78, 86], [0, 1, 1, 0], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const cursorArcY = Math.sin(cursorT * Math.PI) * -40;
  const cursorX = interpolate(cursorT, [0, 1], [1120, 1458]) + interpolate(shipLift, [0, 1], [0, 190]);
  const cursorY =
    interpolate(cursorT, [0, 1], [760, 410]) + cursorArcY + interpolate(shipLift, [0, 1], [0, -120]);
  const ripple = committed
    ? interpolate(localFrame, [clickLocal, clickLocal + 16], [0, 1], {
        extrapolateLeft: 'clamp',
        extrapolateRight: 'clamp',
      })
    : 0;

  const botBPop =
    localFrame < 32
      ? 0
      : spring({
          frame: localFrame - 32,
          fps,
          config: { stiffness: 250, damping: 21, mass: 0.88 },
        });
  const botBX = interpolate(botBPop, [0, 1], [-340, 0]);

  const diffRows = [
    { oldNo: '41', newNo: '41', sign: ' ', text: 'export async function dispatch(job: Task) {', kind: 'ctx' as const },
    { oldNo: '42', newNo: '', sign: '-', text: '  queue.push(job); // unbounded growth', kind: 'del' as const },
    { oldNo: '', newNo: '42', sign: '+', text: '  if (queue.size >= MAX_DEPTH) return reject();', kind: 'add' as const },
    { oldNo: '', newNo: '43', sign: '+', text: '  dedupe.set(job.id, TTL_300S);', kind: 'add' as const },
  ];

  const changedFiles = [
    { name: 'src/runtime.ts', role: 'Bounded queue + TTL guard', add: '+28', del: '−4', status: 'M' },
    { name: 'src/queue.rs', role: 'Backpressure lock-free ring', add: '+10', del: '−5', status: 'M' },
    { name: 'src/worker.ts', role: 'Graceful retry handoff', add: '+4', del: '−2', status: 'M' },
  ];

  return (
    <div style={{ position: 'absolute', inset: 0, background: TEASER_PALETTE.paper, overflow: 'hidden' }}>
      <HalftoneField polar="light" dotSize={2.2} spacing={18} opacity={0.13} vignette="radial-edge" />

      <div
        style={{
          position: 'absolute',
          top: 60,
          left: 0,
          right: 0,
          textAlign: 'center',
          fontFamily: KITE_THEME.fontSans,
          fontSize: 96,
          fontWeight: 700,
          letterSpacing: '-0.045em',
          color: TEASER_PALETTE.inkDark,
        }}
      >
        {localFrame < 34 ? 'Spots the bug.' : 'Ships in one click.'}
      </div>

      {/* Stage A — Authentic Kite DiffCodeViewer Window */}
      <div
        style={{
          position: 'absolute',
          left: 176,
          top: 238,
          width: 970,
          borderRadius: 16,
          background: '#0d0f14',
          border: '1px solid rgba(255,255,255,0.12)',
          boxShadow: '0 38px 92px -28px rgba(11,12,15,0.32), 0 8px 22px -10px rgba(11,12,15,0.14)',
          overflow: 'hidden',
          opacity: bugOpacity,
          transform: `perspective(1500px) translate3d(${bugX.toFixed(1)}px, ${bugY.toFixed(1)}px, 0) rotateY(${bugRotY.toFixed(2)}deg) rotateZ(${bugRotZ.toFixed(2)}deg) scale(${bugScale.toFixed(3)})`,
          zIndex: 10,
        }}
      >
        <div
          style={{
            height: 58,
            padding: '0 24px',
            background: '#141720',
            borderBottom: '1px solid rgba(255,255,255,0.08)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <FileCodeIcon size={19} color="#94a3b8" />
            <span style={{ fontFamily: KITE_THEME.fontMono, fontSize: 21, fontWeight: 600, color: '#f4f4f5' }}>
              src/runtime.ts
            </span>
            <span style={{ fontFamily: KITE_THEME.fontMono, fontSize: 16, color: '#64748b' }}>
              @@ -41,2 +41,3 @@
            </span>
          </div>
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 8,
              padding: '5px 13px',
              borderRadius: 999,
              background: 'rgba(239,68,68,0.14)',
              border: '1px solid rgba(239,68,68,0.30)',
              color: '#fca5a5',
              fontFamily: KITE_THEME.fontSans,
              fontSize: 16,
              fontWeight: 600,
            }}
          >
            <span style={{ width: 7, height: 7, borderRadius: '50%', background: '#ef4444' }} />
            Race condition flagged
          </div>
        </div>

        <div style={{ background: '#0c0e13', padding: '18px 0' }}>
          {diffRows.map((row, idx) => {
            const rowBg =
              row.kind === 'add'
                ? 'rgba(34,197,94,0.13)'
                : row.kind === 'del'
                  ? 'rgba(239,68,68,0.15)'
                  : 'transparent';
            const lineAccent =
              row.kind === 'add' ? '#22c55e' : row.kind === 'del' ? '#ef4444' : 'transparent';
            const textColor =
              row.kind === 'add' ? '#86efac' : row.kind === 'del' ? '#fca5a5' : '#94a3b8';

            return (
              <div
                key={idx}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  height: 52,
                  paddingRight: 28,
                  background: rowBg,
                  borderLeft: `3px solid ${lineAccent}`,
                  fontFamily: KITE_THEME.fontMono,
                  fontSize: 22,
                }}
              >
                <span style={{ width: 58, textAlign: 'right', color: '#475569', paddingRight: 10, fontVariantNumeric: 'tabular-nums' }}>
                  {row.oldNo}
                </span>
                <span style={{ width: 54, textAlign: 'right', color: '#475569', paddingRight: 16, fontVariantNumeric: 'tabular-nums' }}>
                  {row.newNo}
                </span>
                <span style={{ width: 24, color: textColor, fontWeight: 700 }}>{row.sign}</span>
                <span style={{ color: textColor }}>{row.text}</span>
              </div>
            );
          })}
        </div>
      </div>

      {/* Studio 3D Plush `Berry Cub` reacting worriedly to the bug (`error` emotion @ native 60fps) */}
      {botAExit < 0.99 ? (
        <div
          style={{
            position: 'absolute',
            right: 146,
            top: 266,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            opacity: 1 - botAExit,
            transform: `translate3d(${botAX.toFixed(1)}px, 0, 0)`,
            zIndex: 12,
          }}
        >
          <div
            style={{
              fontFamily: KITE_THEME.fontSans,
              fontSize: 96,
              fontWeight: 900,
              letterSpacing: '-0.06em',
              color: TEASER_PALETTE.inkDark,
              lineHeight: 0.85,
              marginBottom: -18,
            }}
          >
            !!
          </div>
          <Studio3DSprite packId="studio3d-plush" archetype="hunter" emotion="error" size={360} fps={60} />
        </div>
      ) : null}

      {/* Studio 3D Plush `Moss Guard` gliding in on left (`working -> happy` hop @ native 60fps) */}
      {localFrame >= 32 ? (
        <div
          style={{
            position: 'absolute',
            left: 102,
            top: 390,
            transform: `translate3d(${botBX.toFixed(1)}px, 0, 0)`,
            zIndex: 18,
          }}
        >
          <Studio3DSprite
            packId="studio3d-plush"
            archetype="sentinel"
            emotion={committed ? 'happy' : 'working'}
            size={380}
            fps={60}
          />
        </div>
      ) : null}

      {/* Stage B — Authentic Kite DiffsView + DiffsCommitBar Panel */}
      {localFrame >= 28 ? (
        <div
          style={{
            position: 'absolute',
            left: 548,
            top: 260,
            width: 1072,
            borderRadius: 18,
            background: 'linear-gradient(180deg, #141720 0%, #0c0e13 100%)',
            border: '1px solid rgba(255,255,255,0.14)',
            boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.12), 0 46px 110px -24px rgba(0,0,0,0.68)',
            overflow: 'hidden',
            transform: `perspective(1500px) translate3d(${patchX.toFixed(1)}px, ${patchY.toFixed(1)}px, 0) rotateY(${patchRotY.toFixed(2)}deg) rotateZ(${patchRotZ.toFixed(2)}deg)`,
            zIndex: 25,
          }}
        >
          {/* DiffsToolbar Top Strip (`height: 58px`) */}
          <div
            style={{
              height: 58,
              padding: '0 32px',
              background: 'rgba(255,255,255,0.03)',
              borderBottom: '1px solid rgba(255,255,255,0.08)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <GitBranchIcon size={18} color={TEASER_PALETTE.brandBright} />
              <span style={{ fontFamily: KITE_THEME.fontMono, fontSize: 21, fontWeight: 600, color: '#fafafa' }}>
                feat/realtime-sync
              </span>
              <span
                style={{
                  padding: '3px 10px',
                  borderRadius: 6,
                  background: 'rgba(255,255,255,0.06)',
                  border: '1px solid rgba(255,255,255,0.09)',
                  fontFamily: KITE_THEME.fontMono,
                  fontSize: 14,
                  color: '#94a3b8',
                }}
              >
                worktree
              </span>
            </div>
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 12,
                padding: '4px 13px',
                borderRadius: 8,
                background: 'rgba(255,255,255,0.05)',
                border: '1px solid rgba(255,255,255,0.08)',
                fontFamily: KITE_THEME.fontMono,
                fontSize: 18,
                fontWeight: 600,
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              <span style={{ color: '#4ade80' }}>+42</span>
              <span style={{ color: '#f87171' }}>−11</span>
            </div>
          </div>

          <div style={{ padding: '24px 32px 28px', display: 'flex', flexDirection: 'column', gap: 20 }}>
            {/* Authentic `DiffsCommitBar` Input Row + Primary Commit Button (`center ~ 1458, 410`) */}
            <div style={{ display: 'flex', alignItems: 'stretch', gap: 14 }}>
              <div
                style={{
                  flex: 1,
                  minHeight: 72,
                  borderRadius: 10,
                  background: '#090b0f',
                  border: '1px solid rgba(255,255,255,0.11)',
                  padding: '14px 18px',
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'center',
                  gap: 4,
                }}
              >
                <span style={{ fontFamily: KITE_THEME.fontMono, fontSize: 19, fontWeight: 500, color: '#f4f4f5' }}>
                  fix(runtime): bound dispatch queue &amp; TTL guard
                </span>
                <span style={{ fontFamily: KITE_THEME.fontSans, fontSize: 15, color: '#71717a' }}>
                  Isolated worktree snapshot · zero conflicts
                </span>
              </div>

              <div
                style={{
                  width: 236,
                  borderRadius: 10,
                  background: committed ? TEASER_PALETTE.emerald : '#f4f4f5',
                  color: '#090a0c',
                  fontFamily: KITE_THEME.fontSans,
                  fontSize: 22,
                  fontWeight: 700,
                  letterSpacing: '-0.02em',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 10,
                  transform: `scale(${pressed ? 0.95 : 1})`,
                  boxShadow: committed
                    ? '0 0 0 5px rgba(34,197,94,0.28)'
                    : 'inset 0 1px 0 rgba(255,255,255,0.7), 0 10px 26px -12px rgba(255,255,255,0.28)',
                }}
              >
                <CheckIcon size={20} color="#090a0c" />
                <span>{committed ? 'Committed' : 'Commit All'}</span>
              </div>
            </div>

            {/* Authentic `diffs-commit-subbar`: Stage all • Unstage all | 3 changed files */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0 4px', fontFamily: KITE_THEME.fontSans, fontSize: 16, color: '#94a3b8' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <span style={{ color: '#e2e8f0', fontWeight: 500 }}>Stage all</span>
                <span style={{ opacity: 0.35 }}>•</span>
                <span>Unstage all</span>
              </div>
              <span style={{ fontFamily: KITE_THEME.fontMono, fontSize: 15, color: committed ? '#4ade80' : '#94a3b8' }}>
                {committed ? 'Merged cleanly · rollback snapshot saved' : '3 changed files'}
              </span>
            </div>

            {/* Structured 3-File Diff Table */}
            <div
              style={{
                borderRadius: 12,
                background: '#090b0f',
                border: '1px solid rgba(255,255,255,0.08)',
                overflow: 'hidden',
              }}
            >
              {changedFiles.map((f, idx) => (
                <div
                  key={f.name}
                  style={{
                    height: 50,
                    padding: '0 20px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    borderTop: idx === 0 ? 'none' : '1px solid rgba(255,255,255,0.06)',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
                    <span
                      style={{
                        width: 24,
                        height: 24,
                        borderRadius: 6,
                        background: 'rgba(79,144,255,0.14)',
                        border: '1px solid rgba(79,144,255,0.28)',
                        color: '#93c5fd',
                        fontFamily: KITE_THEME.fontMono,
                        fontSize: 13,
                        fontWeight: 700,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      {f.status}
                    </span>
                    <span style={{ fontFamily: KITE_THEME.fontMono, fontSize: 18, fontWeight: 500, color: '#e2e8f0' }}>
                      {f.name}
                    </span>
                    <span style={{ fontFamily: KITE_THEME.fontSans, fontSize: 16, color: '#71717a' }}>
                      {f.role}
                    </span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontFamily: KITE_THEME.fontMono, fontSize: 17, fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>
                    <span style={{ color: '#4ade80' }}>{f.add}</span>
                    <span style={{ color: '#f87171' }}>{f.del}</span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      ) : null}

      {cursorOpacity > 0.01 ? (
        <div style={{ opacity: cursorOpacity }}>
          <TeaserCursor x={cursorX} y={cursorY} pressed={pressed} rippleProgress={ripple} />
        </div>
      ) : null}
    </div>
  );
};

/**
 * Kinetic UI Beat 2 — `Just say it.` (`390..480f`, 90f = 1.50s — ~Second 7)
 * 100% faithful to Kite Desktop's real `VoiceTeleprompterDock` + `VoiceCallBar` +
 * 3-layer harmonic `VoiceWaveRibbon` + docked `VoiceModeFooterBar` (ZERO generic floating cards!).
 * Paired on the right with Original Pixel `The Pack · Argos Lead` wrapped in real PixelFX `argos-speaking`.
 */
export const ArgosVoiceFlyBeat: React.FC<{ localFrame: number }> = ({ localFrame }) => {
  const { fps } = useVideoConfig();

  const dockEnter = spring({
    frame: localFrame,
    fps,
    config: { stiffness: 230, damping: 23, mass: 0.9 },
  });
  const dockX = interpolate(dockEnter, [0, 1], [-220, 0]);
  const dockRotY = interpolate(dockEnter, [0, 1], [10, 1.4]);
  const dockFloatY = Math.sin(localFrame * 0.11) * 3.5;

  const isAgentSpeaking = localFrame >= 24;
  const replyTokens = [
    'Isolating',
    'feat/oauth-sync,',
    'spawning',
    '3',
    'parallel',
    'workers,',
    'and',
    'streaming',
    'live',
    'diffs',
    'to',
    'Kite',
    'Mobile.',
  ];
  const spokenCount = !isAgentSpeaking
    ? 0
    : Math.min(replyTokens.length, Math.floor((localFrame - 24) / 3.8) + 1);

  const argosEnter = spring({
    frame: Math.max(0, localFrame - 6),
    fps,
    config: { stiffness: 230, damping: 22 },
  });
  const argosX = interpolate(argosEnter, [0, 1], [280, 0]) + interpolate(localFrame, [0, 90], [16, -18]);

  const eqHeights = [
    Math.round(6 + Math.abs(Math.sin(localFrame * 0.34)) * 10),
    Math.round(8 + Math.abs(Math.cos(localFrame * 0.42)) * 12),
    Math.round(6 + Math.abs(Math.sin(localFrame * 0.29 + 1.1)) * 9),
  ];

  const footerEnter = spring({
    frame: Math.max(0, localFrame - 8),
    fps,
    config: { stiffness: 235, damping: 23 },
  });
  const footerY = interpolate(footerEnter, [0, 1], [54, 0]);

  return (
    <div style={{ position: 'absolute', inset: 0, background: TEASER_PALETTE.pitch, overflow: 'hidden' }}>
      <Img
        src={staticFile('brand/wallpapers/tokyo-rain.jpg')}
        style={{
          position: 'absolute',
          inset: 0,
          width: '100%',
          height: '100%',
          objectFit: 'cover',
          filter: 'grayscale(1) contrast(1.22) brightness(0.32)',
          transform: `scale(${interpolate(localFrame, [0, 90], [1.02, 1.09]).toFixed(3)}) translate3d(${interpolate(localFrame, [0, 90], [0, -22]).toFixed(1)}px, 0, 0)`,
        }}
      />
      <div
        aria-hidden="true"
        style={{
          position: 'absolute',
          inset: 0,
          background: 'linear-gradient(180deg, rgba(5,6,8,0.56) 0%, rgba(5,6,8,0.34) 46%, rgba(5,6,8,0.78) 100%)',
        }}
      />

      <div
        style={{
          position: 'absolute',
          top: 56,
          left: 0,
          right: 0,
          textAlign: 'center',
          fontFamily: KITE_THEME.fontSans,
          fontSize: 96,
          fontWeight: 700,
          letterSpacing: '-0.045em',
          color: '#fafafa',
        }}
      >
        Just say it.
      </div>

      {/* Real Kite Desktop Voice Stack (`VoiceTeleprompterDock` + `VoiceModeFooterBar`) */}
      <div
        style={{
          position: 'absolute',
          left: 118,
          top: 222,
          width: 1140,
          display: 'flex',
          flexDirection: 'column',
          gap: 16,
          transform: `perspective(1550px) translate3d(${dockX.toFixed(1)}px, ${dockFloatY.toFixed(1)}px, 0) rotateY(${dockRotY.toFixed(2)}deg)`,
          zIndex: 15,
        }}
      >
        {/* 1. Real `kite-voice-teleprompter` Card */}
        <div
          style={{
            borderRadius: 18,
            background: 'linear-gradient(180deg, rgba(20, 23, 32, 0.96) 0%, rgba(13, 15, 22, 0.98) 100%)',
            border: '1px solid rgba(255,255,255,0.12)',
            boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.12), 0 42px 96px -24px rgba(0,0,0,0.88)',
            overflow: 'hidden',
          }}
        >
          {/* Authentic `VoiceCallBar` Header */}
          <div
            style={{
              height: 62,
              padding: '0 24px',
              borderBottom: '1px solid rgba(255,255,255,0.08)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
              {/* Speaker Capsule (`kite-voice-callbar__speaker`) */}
              <div
                style={{
                  height: 36,
                  padding: '0 14px 0 12px',
                  borderRadius: 999,
                  background: 'rgba(255,255,255,0.05)',
                  border: `1px solid ${isAgentSpeaking ? 'rgba(92,143,255,0.38)' : 'rgba(16,185,129,0.42)'}`,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 9,
                }}
              >
                <span
                  style={{
                    width: 8,
                    height: 8,
                    borderRadius: 999,
                    background: isAgentSpeaking ? '#5c8fff' : '#10b981',
                  }}
                />
                {isAgentSpeaking ? (
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, height: 18 }}>
                    {eqHeights.map((h, i) => (
                      <span
                        key={i}
                        style={{
                          width: 3,
                          height: h,
                          borderRadius: 999,
                          background: '#5c8fff',
                        }}
                      />
                    ))}
                  </span>
                ) : (
                  <MicIcon size={15} color="#10b981" />
                )}
                <span style={{ fontFamily: KITE_THEME.fontSans, fontSize: 16, fontWeight: 600, color: '#f4f4f5' }}>
                  {isAgentSpeaking ? 'Argos' : 'You'}
                </span>
              </div>

              <span style={{ fontFamily: KITE_THEME.fontMono, fontSize: 16, fontWeight: 500, color: '#a1a1aa', fontVariantNumeric: 'tabular-nums' }}>
                00:0{Math.min(6, Math.floor(localFrame / 16) + 2)}
              </span>
            </div>

            {/* Right CallBar Controls (`1.0x`, collapse chevron, mic, speaker, End) */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
              <span
                style={{
                  height: 34,
                  padding: '0 13px',
                  borderRadius: 999,
                  background: 'rgba(255,255,255,0.05)',
                  border: '1px solid rgba(255,255,255,0.11)',
                  fontFamily: KITE_THEME.fontMono,
                  fontSize: 15,
                  fontWeight: 500,
                  color: '#f4f4f5',
                  display: 'inline-flex',
                  alignItems: 'center',
                }}
              >
                1.0×
              </span>
              {[
                <ChevronDownIcon key="chev" size={16} color="#e4e4e7" />,
                <MicIcon key="mic" size={16} color="#e4e4e7" />,
                <VolumeIcon key="vol" size={16} color="#e4e4e7" />,
              ].map((icon, idx) => (
                <div
                  key={idx}
                  style={{
                    width: 34,
                    height: 34,
                    borderRadius: 9,
                    background: 'rgba(255,255,255,0.05)',
                    border: '1px solid rgba(255,255,255,0.11)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  {icon}
                </div>
              ))}
              <span style={{ width: 1, height: 18, background: 'rgba(255,255,255,0.11)', margin: '0 3px' }} />
              <div
                style={{
                  height: 34,
                  padding: '0 14px',
                  borderRadius: 999,
                  background: 'rgba(239,68,68,0.13)',
                  border: '1px solid rgba(239,68,68,0.36)',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  color: '#f87171',
                  fontFamily: KITE_THEME.fontSans,
                  fontSize: 15,
                  fontWeight: 600,
                }}
              >
                <EndCallIcon size={14} color="#f87171" />
                <span>End</span>
              </div>
            </div>
          </div>

          {/* Editorial Karaoke Teleprompter Scroll Body (`kite-voice-teleprompter__scroll`) */}
          <div style={{ padding: '32px 36px 26px', display: 'flex', flexDirection: 'column', gap: 20 }}>
            {/* User Echo Line (`kite-voice-teleprompter__user-echo`) */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <span
                style={{
                  padding: '3px 10px',
                  borderRadius: 6,
                  background: 'rgba(16,185,129,0.12)',
                  border: '1px solid rgba(16,185,129,0.28)',
                  fontFamily: KITE_THEME.fontMono,
                  fontSize: 14,
                  fontWeight: 600,
                  color: '#34d399',
                }}
              >
                YOU
              </span>
              <span style={{ fontFamily: KITE_THEME.fontSans, fontSize: 25, fontWeight: 500, color: '#cbd5e1', letterSpacing: '-0.015em' }}>
                “Split OAuth rotation into a worktree &amp; wire mobile approvals”
              </span>
            </div>

            {/* Live Word-by-Word Karaoke Agent Lead Paragraph */}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px 13px', minHeight: 112, alignContent: 'flex-start' }}>
              {replyTokens.map((word, idx) => {
                const isSpoken = idx < spokenCount;
                const isCursor = isAgentSpeaking && idx === spokenCount;
                const color = isCursor
                  ? '#b4e1ff'
                  : isSpoken
                    ? '#f4f4f5'
                    : 'rgba(244,244,245,0.42)';
                return (
                  <span
                    key={`${word}-${idx}`}
                    style={{
                      fontFamily: word === 'feat/oauth-sync,' ? KITE_THEME.fontMono : KITE_THEME.fontSans,
                      fontSize: word === 'feat/oauth-sync,' ? 38 : 42,
                      fontWeight: 600,
                      letterSpacing: '-0.025em',
                      lineHeight: 1.24,
                      color,
                      textShadow: isCursor ? '0 0 18px rgba(92,143,255,0.65)' : 'none',
                    }}
                  >
                    {word}
                  </span>
                );
              })}
            </div>
          </div>

          {/* Authentic Multi-Harmonic `VoiceWaveRibbon` Horizon */}
          <div style={{ borderTop: '1px solid rgba(92,143,255,0.16)', padding: '6px 24px 14px', background: 'rgba(7, 9, 14, 0.52)' }}>
            <VoiceWaveRibbonSvg localFrame={localFrame} width={1092} height={84} amplitude={isAgentSpeaking ? 0.92 : 0.48} idSuffix="voice-main" />
          </div>
        </div>

        {/* 2. Authentic Docked `VoiceModeFooterBar` (`kite-voice-footer`) */}
        <div
          style={{
            height: 76,
            padding: '0 24px',
            borderRadius: 16,
            background: 'linear-gradient(180deg, rgba(20, 23, 32, 0.96) 0%, rgba(12, 14, 20, 0.98) 100%)',
            border: '1px solid rgba(255,255,255,0.12)',
            boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.11), 0 24px 56px -18px rgba(0,0,0,0.82)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            transform: `translate3d(0, ${footerY.toFixed(1)}px, 0)`,
            opacity: Math.min(1, footerEnter * 1.4),
          }}
        >
          {/* Left: Live Voice Status Capsule + Real Execution Context */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
            <div
              style={{
                height: 40,
                padding: '0 16px',
                borderRadius: 999,
                background: isAgentSpeaking ? 'rgba(92,143,255,0.14)' : 'rgba(16,185,129,0.14)',
                border: `1px solid ${isAgentSpeaking ? 'rgba(92,143,255,0.34)' : 'rgba(16,185,129,0.34)'}`,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 10,
              }}
            >
              <span style={{ width: 8, height: 8, borderRadius: 999, background: isAgentSpeaking ? '#5c8fff' : '#10b981' }} />
              <span style={{ fontFamily: KITE_THEME.fontSans, fontSize: 18, fontWeight: 600, color: '#f4f4f5' }}>
                {isAgentSpeaking ? 'Speaking & executing workspace' : 'Listening live'}
              </span>
            </div>

            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, padding: '6px 13px', borderRadius: 9, background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.09)', fontFamily: KITE_THEME.fontMono, fontSize: 15, color: '#cbd5e1' }}>
              <GitBranchIcon size={15} color="#93c5fd" />
              <span>feat/oauth-sync</span>
            </div>

            <div style={{ padding: '6px 13px', borderRadius: 9, background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.09)', fontFamily: KITE_THEME.fontMono, fontSize: 15, color: '#4ade80' }}>
              3 workers · 38ms relay
            </div>
          </div>

          <span style={{ fontFamily: KITE_THEME.fontMono, fontSize: 15, color: '#71717a' }}>
            Argos Realtime · kite-core
          </span>
        </div>
      </div>

      {/* Right Companion: Anime Legends (`arctic` Hollow Purple) with surge energy aura (zero-judder 15fps + 60fps float)! */}
      <div
        style={{
          position: 'absolute',
          right: 84,
          top: 382,
          transform: `translate3d(${argosX.toFixed(1)}px, 0, 0)`,
          zIndex: 25,
        }}
      >
        <PixelPackSprite
          packId="anime"
          archetype="arctic"
          state={isAgentSpeaking ? 'special' : 'working'}
          size={378}
          fps={15}
          aura={isAgentSpeaking ? 'surge' : 'active'}
          auraOpacity={0.95}
          groundShadow
        />
      </div>
    </div>
  );
};
