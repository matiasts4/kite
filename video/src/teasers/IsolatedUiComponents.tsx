import React from 'react';
import { Easing, Img, interpolate, spring, staticFile, useVideoConfig } from 'remotion';
import { KITE_THEME } from '../theme';
import { AnimeHeroSprite, HalftoneField, TeaserCursor } from './HalftonePrimitives';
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

const LayersIcon: React.FC<{ size?: number; color?: string }> = ({ size = 18, color = '#fafafa' }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={1.85} strokeLinecap="round" strokeLinejoin="round">
    <polygon points="12 2 2 7 12 12 22 7 12 2" />
    <polyline points="2 17 12 22 22 17" />
    <polyline points="2 12 12 17 22 12" />
  </svg>
);

const CheckCircleIcon: React.FC<{ size?: number; color?: string }> = ({ size = 18, color = '#4ade80' }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
    <circle cx="12" cy="12" r="9.5" />
    <path d="m9 12 2 2 4-4" />
  </svg>
);

/**
 * Kinetic UI Beat 1 — `Spot & ship.` (`300..390f`, 90f = 1.50s)
 * Flagship 2-stage 3D perspective crossover:
 *  - Stage A (`0..36f`): Authentic Kite Diff Window (dual-line-number gutter, clean header, hairline depth)
 *    + Ichigo (`issue` + `!!`).
 *  - Stage B (`28..90f`): Layered Obsidian Worktree Commit Panel (per-file diff table, subtle top specular rim)
 *    swoops across in foreground; cursor clicks dead-center on `Apply & Commit` @ local=62 (`362f`) ->
 *    `Committed ✓`, Zoro (`done`) celebrates, and the shipped panel lifts cleanly up-right (`76..90f`).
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

  const ichigoEnter = spring({
    frame: localFrame,
    fps,
    config: { stiffness: 280, damping: 22, mass: 0.85 },
  });
  const ichigoExit = interpolate(localFrame, [30, 44], [0, 1], {
    easing: Easing.in(Easing.cubic),
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const ichigoX =
    interpolate(ichigoEnter, [0, 1], [300, 0]) +
    interpolate(ichigoExit, [0, 1], [0, 340]) +
    Math.sin(localFrame * 1.1) * (1 - ichigoExit) * 3;

  // Stage B — Flagship Obsidian Commit Panel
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

  // Exact click interaction at localFrame = 62 (`362f`), dead-center on CTA `(1440, 612)`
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
  const cursorX = interpolate(cursorT, [0, 1], [1080, 1440]) + interpolate(shipLift, [0, 1], [0, 190]);
  const cursorY =
    interpolate(cursorT, [0, 1], [860, 612]) + cursorArcY + interpolate(shipLift, [0, 1], [0, -120]);
  const ripple = committed
    ? interpolate(localFrame, [clickLocal, clickLocal + 16], [0, 1], {
        extrapolateLeft: 'clamp',
        extrapolateRight: 'clamp',
      })
    : 0;

  const zoroPop =
    localFrame < 32
      ? 0
      : spring({
          frame: localFrame - 32,
          fps,
          config: { stiffness: 250, damping: 21, mass: 0.88 },
        });
  const zoroX = interpolate(zoroPop, [0, 1], [-340, 0]);

  const diffRows = [
    { oldNo: '41', newNo: '41', sign: ' ', text: 'export async function dispatch(job: Task) {', kind: 'ctx' as const },
    { oldNo: '42', newNo: '', sign: '-', text: '  queue.push(job); // unbounded growth', kind: 'del' as const },
    { oldNo: '', newNo: '42', sign: '+', text: '  if (queue.size >= MAX_DEPTH) return reject();', kind: 'add' as const },
    { oldNo: '', newNo: '43', sign: '+', text: '  dedupe.set(job.id, TTL_300S);', kind: 'add' as const },
  ];

  const changedFiles = [
    { name: 'src/runtime.ts', role: 'Bounded queue + TTL guard', add: '+28', del: '−4' },
    { name: 'src/queue.rs', role: 'Backpressure lock-free ring', add: '+10', del: '−5' },
    { name: 'src/worker.ts', role: 'Graceful retry handoff', add: '+4', del: '−2' },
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

      {/* Stage A — Authentic Kite Code Diff Window */}
      <div
        style={{
          position: 'absolute',
          left: 176,
          top: 238,
          width: 970,
          borderRadius: 20,
          background: '#ffffff',
          border: '1.5px solid rgba(11,12,15,0.11)',
          boxShadow: '0 38px 92px -28px rgba(11,12,15,0.22), 0 8px 22px -10px rgba(11,12,15,0.08)',
          overflow: 'hidden',
          opacity: bugOpacity,
          transform: `perspective(1500px) translate3d(${bugX.toFixed(1)}px, ${bugY.toFixed(1)}px, 0) rotateY(${bugRotY.toFixed(2)}deg) rotateZ(${bugRotZ.toFixed(2)}deg) scale(${bugScale.toFixed(3)})`,
          zIndex: 10,
        }}
      >
        {/* Clean Editor Diff Chrome Header */}
        <div
          style={{
            height: 62,
            padding: '0 28px',
            background: '#f8f7f4',
            borderBottom: '1px solid rgba(11,12,15,0.08)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <FileCodeIcon size={20} color="#475569" />
            <span style={{ fontFamily: KITE_THEME.fontMono, fontSize: 22, fontWeight: 600, color: TEASER_PALETTE.inkDark }}>
              src/runtime.ts
            </span>
            <span style={{ fontFamily: KITE_THEME.fontMono, fontSize: 18, color: TEASER_PALETTE.mutedOnLight }}>
              @@ -41,2 +41,3 @@
            </span>
          </div>
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 8,
              padding: '6px 14px',
              borderRadius: 999,
              background: 'rgba(239,68,68,0.10)',
              border: '1px solid rgba(239,68,68,0.22)',
              color: '#dc2626',
              fontFamily: KITE_THEME.fontSans,
              fontSize: 17,
              fontWeight: 600,
            }}
          >
            <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#ef4444' }} />
            Race condition flagged
          </div>
        </div>

        {/* Crisp Dual-Line-Number Diff Viewport */}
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

      {/* Ichigo (`issue` + `!!`) during Stage A */}
      {ichigoExit < 0.99 ? (
        <div
          style={{
            position: 'absolute',
            right: 166,
            top: 300,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            opacity: 1 - ichigoExit,
            transform: `translate3d(${ichigoX.toFixed(1)}px, 0, 0)`,
            zIndex: 12,
          }}
        >
          <div
            style={{
              fontFamily: KITE_THEME.fontSans,
              fontSize: 104,
              fontWeight: 900,
              letterSpacing: '-0.06em',
              color: TEASER_PALETTE.inkDark,
              lineHeight: 0.85,
              marginBottom: -12,
            }}
          >
            !!
          </div>
          <AnimeHeroSprite hero="hunter" state="issue" size={316} fps={14} aura="alert" auraOpacity={0.78} groundShadow />
        </div>
      ) : null}

      {/* Zoro gliding in on left for Stage B */}
      {localFrame >= 32 ? (
        <div
          style={{
            position: 'absolute',
            left: 118,
            top: 416,
            transform: `translate3d(${zoroX.toFixed(1)}px, 0, 0)`,
            zIndex: 18,
          }}
        >
          <AnimeHeroSprite
            hero="sentinel"
            state={committed ? 'done' : 'working'}
            size={344}
            fps={14}
            aura={committed ? 'surge' : 'active'}
            auraOpacity={0.84}
            groundShadow
          />
        </div>
      ) : null}

      {/* Stage B — Flagship Layered Obsidian Worktree Commit Panel */}
      {localFrame >= 28 ? (
        <div
          style={{
            position: 'absolute',
            left: 556,
            top: 266,
            width: 1060,
            borderRadius: 22,
            background: 'linear-gradient(180deg, #141720 0%, #0c0e13 100%)',
            border: '1px solid rgba(255,255,255,0.14)',
            boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.12), 0 46px 110px -24px rgba(0,0,0,0.68)',
            overflow: 'hidden',
            transform: `perspective(1500px) translate3d(${patchX.toFixed(1)}px, ${patchY.toFixed(1)}px, 0) rotateY(${patchRotY.toFixed(2)}deg) rotateZ(${patchRotZ.toFixed(2)}deg)`,
            zIndex: 25,
          }}
        >
          {/* Panel Header (`height: 62px`) */}
          <div
            style={{
              height: 62,
              padding: '0 36px',
              background: 'rgba(255,255,255,0.03)',
              borderBottom: '1px solid rgba(255,255,255,0.08)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <GitBranchIcon size={19} color={TEASER_PALETTE.brandBright} />
              <span style={{ fontFamily: KITE_THEME.fontMono, fontSize: 22, fontWeight: 600, color: '#fafafa' }}>
                feat/realtime-sync
              </span>
              <span
                style={{
                  padding: '3px 10px',
                  borderRadius: 6,
                  background: 'rgba(255,255,255,0.06)',
                  fontFamily: KITE_THEME.fontMono,
                  fontSize: 15,
                  color: '#9aa0aa',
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
                padding: '5px 14px',
                borderRadius: 8,
                background: 'rgba(255,255,255,0.05)',
                border: '1px solid rgba(255,255,255,0.08)',
                fontFamily: KITE_THEME.fontMono,
                fontSize: 19,
                fontWeight: 600,
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              <span style={{ color: '#4ade80' }}>+42</span>
              <span style={{ color: '#f87171' }}>−11</span>
            </div>
          </div>

          {/* Panel Body (`padding: 28px 36px 32px`) */}
          <div style={{ padding: '28px 36px 32px' }}>
            <div
              style={{
                height: 40,
                fontFamily: KITE_THEME.fontSans,
                fontSize: 30,
                fontWeight: 600,
                letterSpacing: '-0.02em',
                color: '#fafafa',
                marginBottom: 22,
              }}
            >
              Bounded queue patch isolated in clean worktree
            </div>

            {/* Structured 3-File Diff Table (`132px` height) */}
            <div
              style={{
                borderRadius: 12,
                background: '#090b0f',
                border: '1px solid rgba(255,255,255,0.08)',
                overflow: 'hidden',
                marginBottom: 28,
              }}
            >
              {changedFiles.map((f, idx) => (
                <div
                  key={f.name}
                  style={{
                    height: 44,
                    padding: '0 20px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    borderTop: idx === 0 ? 'none' : '1px solid rgba(255,255,255,0.06)',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
                    <FileCodeIcon size={16} color="#64748b" />
                    <span style={{ fontFamily: KITE_THEME.fontMono, fontSize: 18, fontWeight: 500, color: '#e2e8f0' }}>
                      {f.name}
                    </span>
                    <span style={{ fontFamily: KITE_THEME.fontSans, fontSize: 17, color: '#7b8394' }}>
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

            {/* Footer Action Row (`height: 64px` -> center at stage `(1440, 612)`) */}
            <div style={{ height: 64, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <CheckCircleIcon size={20} color={committed ? '#4ade80' : '#64748b'} />
                <span style={{ fontFamily: KITE_THEME.fontMono, fontSize: 19, color: '#9aa0aa' }}>
                  {committed ? 'Merged cleanly · rollback snapshot saved' : '3 files staged · zero conflicts'}
                </span>
              </div>

              <div
                style={{
                  width: 280,
                  height: 64,
                  borderRadius: 12,
                  background: committed ? TEASER_PALETTE.emerald : '#f5f6f8',
                  color: '#090a0c',
                  fontFamily: KITE_THEME.fontSans,
                  fontSize: 24,
                  fontWeight: 700,
                  letterSpacing: '-0.02em',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  transform: `scale(${pressed ? 0.94 : 1})`,
                  boxShadow: committed
                    ? '0 0 0 5px rgba(34,197,94,0.28)'
                    : 'inset 0 1px 0 rgba(255,255,255,0.6), 0 10px 26px -12px rgba(255,255,255,0.28)',
                }}
              >
                {committed ? 'Committed ✓' : 'Apply & Commit'}
              </div>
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
 * Kinetic UI Beat 2 — `Just say it.` (`390..480f`, 90f = 1.50s)
 * Flagship Obsidian Glass Argos Voice Console over atmospheric monochrome `tokyo-rain.jpg`
 * with the signature luminous Argos Orb, 42-bar fine studio audio spectrum, crisp transcript,
 * and 3 strictly non-overlapping dispatched action cards below + Levi (`watcher`).
 */
export const ArgosVoiceFlyBeat: React.FC<{ localFrame: number }> = ({ localFrame }) => {
  const { fps } = useVideoConfig();

  const dockEnter = spring({
    frame: localFrame,
    fps,
    config: { stiffness: 230, damping: 23, mass: 0.9 },
  });
  const dockX = interpolate(dockEnter, [0, 1], [-260, 0]);
  const dockRotY = interpolate(dockEnter, [0, 1], [11, 1.5]);
  const dockFloatY = Math.sin(localFrame * 0.11) * 4;

  const words = ['Split', 'auth', 'into', 'a', 'worktree', '&', 'wire', 'OAuth'];
  const activeWords = Math.min(words.length, Math.floor(localFrame / 4.2) + 1);

  const eqBars = Array.from({ length: 42 }, (_, i) => {
    const centerWeight = 1 - Math.abs(i - 20.5) / 22;
    const wave =
      0.46 +
      0.32 * Math.sin(localFrame * 0.44 + i * 0.56) +
      0.22 * Math.cos(localFrame * 0.28 - i * 0.88);
    const height = Math.max(8, Math.round((10 + wave * 58) * (0.36 + centerWeight * 0.78)));
    return { height, bright: Math.abs(i - 20.5) < 10 };
  });

  const orbPulse = 1 + Math.sin(localFrame * 0.28) * 0.055;

  // Strictly non-overlapping 3-column grid below the voice console (`left: 112, 504, 896`, width `368`, gap `24`)
  const launchedCards = [
    {
      step: '01',
      title: 'Worktree isolated',
      meta: 'feat/oauth-sync',
      accent: TEASER_PALETTE.brandBright,
      delay: 24,
      left: 112,
      icon: 'branch' as const,
    },
    {
      step: '02',
      title: '3 Agents spawned',
      meta: 'Architect · Builder · Guard',
      accent: '#cbd5e1',
      delay: 34,
      left: 504,
      icon: 'layers' as const,
    },
    {
      step: '03',
      title: 'Auto-Diff live',
      meta: 'Ready for review',
      accent: TEASER_PALETTE.emerald,
      delay: 44,
      left: 896,
      icon: 'check' as const,
    },
  ];

  const leviEnter = spring({
    frame: Math.max(0, localFrame - 6),
    fps,
    config: { stiffness: 230, damping: 22 },
  });
  const leviX = interpolate(leviEnter, [0, 1], [280, 0]) + interpolate(localFrame, [0, 90], [18, -22]);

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
          filter: 'grayscale(1) contrast(1.2) brightness(0.36)',
          transform: `scale(${interpolate(localFrame, [0, 90], [1.02, 1.09]).toFixed(3)}) translate3d(${interpolate(localFrame, [0, 90], [0, -22]).toFixed(1)}px, 0, 0)`,
        }}
      />
      <div
        aria-hidden="true"
        style={{
          position: 'absolute',
          inset: 0,
          background: 'linear-gradient(180deg, rgba(5,6,8,0.52) 0%, rgba(5,6,8,0.28) 46%, rgba(5,6,8,0.74) 100%)',
        }}
      />

      <div
        style={{
          position: 'absolute',
          top: 58,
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

      {/* Flagship Obsidian Argos Voice Console (`width: 1152`, matches 3 cards cleanly!) */}
      <div
        style={{
          position: 'absolute',
          left: 112,
          top: 214,
          width: 1152,
          borderRadius: 24,
          background: 'linear-gradient(180deg, rgba(20, 23, 32, 0.96) 0%, rgba(11, 13, 18, 0.98) 100%)',
          border: '1px solid rgba(255,255,255,0.14)',
          boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.12), 0 42px 104px -24px rgba(0,0,0,0.90)',
          padding: '32px 40px 34px',
          transform: `perspective(1500px) translate3d(${dockX.toFixed(1)}px, ${dockFloatY.toFixed(1)}px, 0) rotateY(${dockRotY.toFixed(2)}deg)`,
          zIndex: 15,
        }}
      >
        {/* Top Console Status Strip */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            paddingBottom: 22,
            borderBottom: '1px solid rgba(255,255,255,0.08)',
            marginBottom: 28,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
            {/* Luminous Sculptural Argos Orb (pure radial gradients, zero blur filter) */}
            <div
              style={{
                width: 44,
                height: 44,
                borderRadius: '50%',
                padding: 2,
                background: 'linear-gradient(145deg, #cbd5e1 0%, #3b82f6 52%, #1e293b 100%)',
                boxShadow: '0 0 0 5px rgba(79,144,255,0.15)',
                transform: `scale(${orbPulse.toFixed(3)})`,
              }}
            >
              <div
                style={{
                  width: '100%',
                  height: '100%',
                  borderRadius: '50%',
                  background: 'radial-gradient(circle at 34% 30%, #e0f2fe 0%, #4f90ff 42%, #121c33 88%)',
                }}
              />
            </div>
            <div>
              <div style={{ fontFamily: KITE_THEME.fontSans, fontSize: 24, fontWeight: 600, color: '#fafafa', letterSpacing: '-0.02em' }}>
                Argos Voice
              </div>
              <div style={{ fontFamily: KITE_THEME.fontMono, fontSize: 15, color: '#8b95a5' }}>
                Natural command router · kite-core
              </div>
            </div>
          </div>

          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 10,
              padding: '7px 16px',
              borderRadius: 999,
              background: 'rgba(79,144,255,0.12)',
              border: '1px solid rgba(79,144,255,0.30)',
              color: '#93c5fd',
              fontFamily: KITE_THEME.fontMono,
              fontSize: 17,
              fontWeight: 600,
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            <span style={{ width: 8, height: 8, borderRadius: '50%', background: TEASER_PALETTE.brandBright }} />
            Listening · 00:0{Math.min(5, Math.floor(localFrame / 18) + 1)}
          </div>
        </div>

        {/* Crisp Live Spoken Transcript */}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px 14px', marginBottom: 32, minHeight: 94 }}>
          {words.map((word, idx) => {
            const spoken = idx < activeWords;
            return (
              <span
                key={`${word}-${idx}`}
                style={{
                  fontFamily: KITE_THEME.fontSans,
                  fontSize: 44,
                  fontWeight: 600,
                  letterSpacing: '-0.032em',
                  lineHeight: 1.14,
                  color: spoken ? '#fafafa' : 'rgba(255,255,255,0.20)',
                }}
              >
                {word}
              </span>
            );
          })}
        </div>

        {/* Fine 42-Bar Studio Spectrum */}
        <div
          style={{
            height: 70,
            padding: '0 18px',
            borderRadius: 14,
            background: 'rgba(5, 6, 9, 0.72)',
            border: '1px solid rgba(255,255,255,0.07)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          {eqBars.map((bar, idx) => (
            <div
              key={idx}
              style={{
                width: 4,
                height: bar.height,
                borderRadius: 999,
                background: bar.bright ? TEASER_PALETTE.brandBright : 'rgba(203,213,225,0.34)',
              }}
            />
          ))}
        </div>
      </div>

      {/* 3 Strictly Non-Overlapping Dispatched Action Cards (`y: 676`, equal widths & 24px gutters) */}
      {launchedCards.map((card, idx) => {
        const p =
          localFrame < card.delay
            ? 0
            : spring({
                frame: localFrame - card.delay,
                fps,
                config: { stiffness: 240, damping: 23, mass: 0.88 },
              });
        if (p <= 0.01) return null;
        const fromY = interpolate(p, [0, 1], [96, 0]);
        const rotX = interpolate(p, [0, 1], [14, 0]);

        return (
          <div
            key={card.step}
            style={{
              position: 'absolute',
              left: card.left,
              top: 676,
              width: 368,
              borderRadius: 18,
              background: 'linear-gradient(180deg, rgba(22, 26, 36, 0.96) 0%, rgba(12, 14, 20, 0.98) 100%)',
              border: '1px solid rgba(255,255,255,0.13)',
              boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.11), 0 26px 64px -18px rgba(0,0,0,0.86)',
              padding: '22px 24px',
              opacity: Math.min(1, p * 1.35),
              transform: `perspective(1300px) translate3d(0, ${fromY.toFixed(1)}px, 0) rotateX(${rotX.toFixed(2)}deg)`,
              zIndex: 20 + idx,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
              <div
                style={{
                  width: 34,
                  height: 34,
                  borderRadius: 9,
                  background: 'rgba(255,255,255,0.06)',
                  border: '1px solid rgba(255,255,255,0.10)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                {card.icon === 'branch' ? (
                  <GitBranchIcon size={17} color={card.accent} />
                ) : card.icon === 'layers' ? (
                  <LayersIcon size={17} color={card.accent} />
                ) : (
                  <CheckCircleIcon size={17} color={card.accent} />
                )}
              </div>
              <span style={{ fontFamily: KITE_THEME.fontMono, fontSize: 14, fontWeight: 600, color: card.accent }}>
                {card.step} · Dispatched
              </span>
            </div>
            <div style={{ fontFamily: KITE_THEME.fontSans, fontSize: 24, fontWeight: 600, letterSpacing: '-0.02em', color: '#fafafa', marginBottom: 6 }}>
              {card.title}
            </div>
            <div style={{ fontFamily: KITE_THEME.fontMono, fontSize: 16, color: '#94a3b8' }}>
              {card.meta}
            </div>
          </div>
        );
      })}

      {/* Levi (`watcher`) gliding smoothly on the right foreground */}
      <div
        style={{
          position: 'absolute',
          right: 112,
          top: 332,
          transform: `translate3d(${leviX.toFixed(1)}px, 0, 0)`,
          zIndex: 25,
        }}
      >
        <AnimeHeroSprite hero="watcher" state="working" size={372} fps={13} aura="active" auraOpacity={0.84} groundShadow />
      </div>
    </div>
  );
};
