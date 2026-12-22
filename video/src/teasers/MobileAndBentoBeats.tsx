import React from 'react';
import { Easing, interpolate, spring, useVideoConfig } from 'remotion';
import { KITE_THEME } from '../theme';
import { AnimeHeroSprite, HalftoneField, TeaserCursor } from './HalftonePrimitives';
import { TEASER_PALETTE } from './teaserConfig';

/**
 * Kinetic UI Beat 4 — `Built-in browser.` (`570..660f`, 90f = 1.50s)
 * Sleek Kite RightDock Embedded Browser framing a realistic dark checkout/studio app preview
 * (left sidebar strip, crisp top bar, live Pro checkout card). Cursor grabs bottom-right corner
 * handle of `#14 · button.pay-cta` at local=30 (`600f`) and live drag-resizes it (`276×58 -> 396×76px`)
 * with architectural 1px full-span Cobalt guides and CSS token readout HUD + Goku Kamehameha.
 */
export const BrowserLiveDragBeat: React.FC<{ localFrame: number }> = ({ localFrame }) => {
  const { fps } = useVideoConfig();

  const browserEnter = spring({
    frame: localFrame,
    fps,
    config: { stiffness: 230, damping: 23, mass: 0.92 },
  });
  const browserX = interpolate(browserEnter, [0, 1], [-240, 0]);
  const browserRotY = interpolate(browserEnter, [0, 1], [10, 1.2]);

  const grabLocal = 30; // `600f`
  const dragEndLocal = 62;
  const inspected = localFrame >= grabLocal;
  const dragging = localFrame >= grabLocal && localFrame <= dragEndLocal;
  const updated = localFrame >= dragEndLocal - 2;

  const dragProgress = interpolate(localFrame, [grabLocal, dragEndLocal], [0, 1], {
    easing: Easing.bezier(0.22, 1, 0.36, 1),
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  // Button centered precisely at stage `(818, 557)` inside main studio preview pane
  const btnWidth = Math.round(interpolate(dragProgress, [0, 1], [276, 396]));
  const btnHeight = Math.round(interpolate(dragProgress, [0, 1], [58, 76]));

  const approachT = interpolate(localFrame, [8, grabLocal], [0, 1], {
    easing: Easing.bezier(0.22, 1, 0.36, 1),
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const handleX = 818 + btnWidth / 2;
  const handleY = 557 + btnHeight / 2;
  const cursorX = localFrame < grabLocal ? interpolate(approachT, [0, 1], [520, 818 + 276 / 2]) : handleX;
  const cursorY =
    localFrame < grabLocal
      ? interpolate(approachT, [0, 1], [820, 557 + 58 / 2]) - Math.sin(approachT * Math.PI) * 36
      : handleY;

  const ripple = inspected
    ? interpolate(localFrame, [grabLocal, grabLocal + 16], [0, 1], {
        extrapolateLeft: 'clamp',
        extrapolateRight: 'clamp',
      })
    : 0;

  const gokuEnter = spring({
    frame: Math.max(0, localFrame - 4),
    fps,
    config: { stiffness: 230, damping: 21 },
  });
  const gokuX = interpolate(gokuEnter, [0, 1], [300, 0]) - dragProgress * 18;

  return (
    <div style={{ position: 'absolute', inset: 0, background: TEASER_PALETTE.paper, overflow: 'hidden' }}>
      <HalftoneField polar="light" dotSize={2.2} spacing={18} opacity={0.13} vignette="radial-edge" />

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
          color: TEASER_PALETTE.inkDark,
        }}
      >
        Built-in browser.
      </div>

      {/* Flagship 2.5D RightDock Browser Shell (`left: 146, top: 214, width: 1140`) */}
      <div
        style={{
          position: 'absolute',
          left: 146,
          top: 214,
          width: 1140,
          borderRadius: 22,
          background: '#0d0f14',
          border: '1.5px solid rgba(11,12,15,0.16)',
          boxShadow: '0 44px 104px -26px rgba(11,12,15,0.34), 0 10px 26px -12px rgba(11,12,15,0.16)',
          overflow: 'hidden',
          transform: `perspective(1550px) translate3d(${browserX.toFixed(1)}px, 0, 0) rotateY(${browserRotY.toFixed(2)}deg)`,
          zIndex: 15,
        }}
      >
        {/* Crisp RightDock Browser Chrome (`height: 68px`) */}
        <div
          style={{
            height: 68,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '0 24px',
            borderBottom: '1px solid rgba(255,255,255,0.08)',
            background: '#14171f',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
            <div style={{ display: 'flex', gap: 8 }}>
              <div style={{ width: 11, height: 11, borderRadius: '50%', background: 'rgba(255,255,255,0.24)' }} />
              <div style={{ width: 11, height: 11, borderRadius: '50%', background: 'rgba(255,255,255,0.15)' }} />
              <div style={{ width: 11, height: 11, borderRadius: '50%', background: 'rgba(255,255,255,0.15)' }} />
            </div>
            <div style={{ display: 'flex', gap: 10, color: '#64748b', marginLeft: 8 }}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M15 18l-6-6 6-6" />
              </svg>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M9 18l6-6-6-6" />
              </svg>
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M21 12a9 9 0 1 1-2.64-6.36" />
                <polyline points="21 3 21 9 15 9" />
              </svg>
            </div>
          </div>

          <div
            style={{
              height: 36,
              padding: '0 22px',
              borderRadius: 10,
              background: '#0b0d12',
              border: '1px solid rgba(255,255,255,0.09)',
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              fontFamily: KITE_THEME.fontMono,
              fontSize: 17,
              color: '#cbd5e1',
            }}
          >
            <span style={{ width: 7, height: 7, borderRadius: '50%', background: TEASER_PALETTE.emerald }} />
            localhost:5173/checkout
          </div>

          <div
            style={{
              padding: '6px 14px',
              borderRadius: 8,
              background: inspected ? 'rgba(37,99,235,0.22)' : 'rgba(255,255,255,0.06)',
              border: `1px solid ${inspected ? 'rgba(79,144,255,0.55)' : 'rgba(255,255,255,0.10)'}`,
              color: inspected ? '#93c5fd' : '#94a3b8',
              fontFamily: KITE_THEME.fontMono,
              fontSize: 15,
              fontWeight: 600,
            }}
          >
            {inspected ? 'DOM Inspector · Active' : 'Inspect DOM'}
          </div>
        </div>

        {/* Embedded Realistic Dark App Studio Viewport (`height: 476px`) */}
        <div style={{ display: 'flex', height: 476, background: '#090b0f' }}>
          {/* Left Studio Mini Sidebar (`width: 204px`) */}
          <div
            style={{
              width: 204,
              borderRight: '1px solid rgba(255,255,255,0.07)',
              background: '#0c0e13',
              padding: '22px 18px',
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'space-between',
            }}
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
              <div style={{ fontFamily: KITE_THEME.fontSans, fontSize: 16, fontWeight: 600, color: '#fafafa' }}>
                Acme Cloud
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {[
                  { label: 'Overview', active: false },
                  { label: 'Checkout', active: true },
                  { label: 'Billing', active: false },
                  { label: 'Webhooks', active: false },
                ].map((nav) => (
                  <div
                    key={nav.label}
                    style={{
                      padding: '8px 12px',
                      borderRadius: 8,
                      background: nav.active ? 'rgba(255,255,255,0.08)' : 'transparent',
                      fontFamily: KITE_THEME.fontSans,
                      fontSize: 15,
                      fontWeight: nav.active ? 600 : 400,
                      color: nav.active ? '#fafafa' : '#64748b',
                    }}
                  >
                    {nav.label}
                  </div>
                ))}
              </div>
            </div>

            <div
              style={{
                padding: '10px 12px',
                borderRadius: 10,
                background: 'rgba(255,255,255,0.04)',
                border: '1px solid rgba(255,255,255,0.07)',
                fontFamily: KITE_THEME.fontMono,
                fontSize: 13,
                color: '#94a3b8',
              }}
            >
              vite · HMR 14ms
            </div>
          </div>

          {/* Main Interactive Checkout Preview (`width: 936px`, center `x = 818` on stage) */}
          <div
            style={{
              position: 'relative',
              flex: 1,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              paddingTop: 48,
              textAlign: 'center',
              overflow: 'hidden',
            }}
          >
            {/* Subtle Architectural 1px Alignment Guides when inspecting */}
            {inspected ? (
              <>
                <div
                  aria-hidden="true"
                  style={{
                    position: 'absolute',
                    top: 0,
                    bottom: 0,
                    left: 468 - btnWidth / 2,
                    width: 1,
                    background: 'rgba(79,144,255,0.28)',
                  }}
                />
                <div
                  aria-hidden="true"
                  style={{
                    position: 'absolute',
                    top: 0,
                    bottom: 0,
                    left: 468 + btnWidth / 2,
                    width: 1,
                    background: 'rgba(79,144,255,0.28)',
                  }}
                />
                <div
                  aria-hidden="true"
                  style={{
                    position: 'absolute',
                    left: 0,
                    right: 0,
                    top: 275 - btnHeight / 2,
                    height: 1,
                    background: 'rgba(79,144,255,0.28)',
                  }}
                />
                <div
                  aria-hidden="true"
                  style={{
                    position: 'absolute',
                    left: 0,
                    right: 0,
                    top: 275 + btnHeight / 2,
                    height: 1,
                    background: 'rgba(79,144,255,0.28)',
                  }}
                />
              </>
            ) : null}

            <div style={{ height: 28, display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
              <span style={{ fontFamily: KITE_THEME.fontMono, fontSize: 15, color: '#93c5fd', fontWeight: 600 }}>
                Pro Workspace · $24/mo
              </span>
            </div>

            <div
              style={{
                height: 52,
                fontFamily: KITE_THEME.fontSans,
                fontSize: 44,
                fontWeight: 700,
                letterSpacing: '-0.035em',
                color: '#fafafa',
                lineHeight: 1.1,
                marginBottom: 10,
              }}
            >
              Upgrade your checkout CTA
            </div>

            <div style={{ height: 28, fontFamily: KITE_THEME.fontSans, fontSize: 20, color: '#8b95a5', marginBottom: 42 }}>
              Select any node, drag bounds, and patch CSS tokens live.
            </div>

            {/* Fixed 110px Vertical Center Slot (`y = 502..612` -> center `(818, 557)`) */}
            <div style={{ height: 110, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <div
                style={{
                  position: 'relative',
                  width: btnWidth,
                  height: btnHeight,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                {inspected ? (
                  <div
                    style={{
                      position: 'absolute',
                      left: -6,
                      right: -6,
                      top: -6,
                      bottom: -6,
                      borderRadius: 16,
                      border: `2px solid ${TEASER_PALETTE.brandBright}`,
                      pointerEvents: 'none',
                    }}
                  >
                    <div
                      style={{
                        position: 'absolute',
                        left: 0,
                        top: -34,
                        padding: '3px 11px',
                        borderRadius: 6,
                        background: TEASER_PALETTE.brandBlue,
                        color: '#fafafa',
                        fontFamily: KITE_THEME.fontMono,
                        fontSize: 15,
                        fontWeight: 600,
                        whiteSpace: 'nowrap',
                      }}
                    >
                      #14 · button.pay-cta {updated ? '· Patched ✓' : '· Dragging'}
                    </div>

                    {/* Crisp CSS Token Readout HUD (bottom-left — clear of bottom-right drag cursor) */}
                    <div
                      style={{
                        position: 'absolute',
                        left: 0,
                        bottom: -36,
                        padding: '4px 12px',
                        borderRadius: 7,
                        background: '#141822',
                        border: '1px solid rgba(79,144,255,0.48)',
                        color: '#bfdbfe',
                        fontFamily: KITE_THEME.fontMono,
                        fontSize: 14.5,
                        fontWeight: 600,
                        fontVariantNumeric: 'tabular-nums',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {btnWidth} × {btnHeight}px · r:12 · {updated ? '#2563EB' : '#FAFAFA'}
                    </div>

                    {[
                      { left: -5, top: -5 },
                      { right: -5, top: -5 },
                      { left: -5, bottom: -5 },
                      { right: -5, bottom: -5 },
                    ].map((pos, idx) => (
                      <div
                        key={idx}
                        style={{
                          position: 'absolute',
                          width: 10,
                          height: 10,
                          borderRadius: 2.5,
                          background: '#fafafa',
                          border: `2px solid ${TEASER_PALETTE.brandBlue}`,
                          ...pos,
                        }}
                      />
                    ))}
                  </div>
                ) : null}

                <div
                  style={{
                    width: '100%',
                    height: '100%',
                    borderRadius: 12,
                    background: updated ? TEASER_PALETTE.brandBlue : '#f5f6f8',
                    color: updated ? '#fafafa' : '#090a0c',
                    fontFamily: KITE_THEME.fontSans,
                    fontSize: 24,
                    fontWeight: 700,
                    letterSpacing: '-0.02em',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    boxShadow: updated
                      ? 'inset 0 1px 0 rgba(255,255,255,0.22), 0 16px 38px -12px rgba(37,99,235,0.62)'
                      : 'inset 0 1px 0 rgba(255,255,255,0.65), 0 12px 28px -12px rgba(0,0,0,0.55)',
                  }}
                >
                  {updated ? 'Continue to Checkout →' : 'Start Pro Plan'}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Super Saiyan Goku charging & firing Kamehameha */}
      <div
        style={{
          position: 'absolute',
          right: 88,
          top: 374,
          transform: `translate3d(${gokuX.toFixed(1)}px, 0, 0)`,
          zIndex: 22,
        }}
      >
        <AnimeHeroSprite hero="coordinator" state="special" size={376} fps={18} aura="surge" auraOpacity={0.94} groundShadow />
      </div>

      <TeaserCursor
        x={cursorX}
        y={cursorY}
        pressed={localFrame >= grabLocal && localFrame < grabLocal + 4}
        dragging={dragging}
        rippleProgress={ripple}
        rippleColor={TEASER_PALETTE.brandBright}
      />
    </div>
  );
};

/**
 * Kinetic UI Beat 6 — `All in one.` Flagship Flying Exploded Bento (`810..900f`, 90f = 1.50s)
 * Zero empty voids! All 4 quadrants fly in from the 4 outer corners as rich, intentional
 * miniature Kite Code product surfaces (`Threads`, `Swarm`, `Voice & Skills`, `Browser & Mobile`)
 * with subtle hairlines, real icons, and balanced hierarchy, then fan smoothly out into the Hero Wave.
 */
export const ExplodedBentoBeat: React.FC<{ localFrame: number }> = ({ localFrame }) => {
  const { fps } = useVideoConfig();

  const exitOut = interpolate(localFrame, [76, 90], [0, 1], {
    easing: Easing.in(Easing.cubic),
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const containerScale = interpolate(exitOut, [0, 1], [1.0, 1.07]);

  const miniEq = Array.from({ length: 24 }, (_, i) =>
    Math.max(10, Math.round(14 + (0.5 + 0.5 * Math.sin(localFrame * 0.42 + i * 0.62)) * 38)),
  );

  const cornerSpring = (delay: number) =>
    spring({
      frame: Math.max(0, localFrame - delay),
      fps,
      config: { stiffness: 220, damping: 23, mass: 0.9 },
    });

  const pTL = cornerSpring(0);
  const pTR = cornerSpring(3);
  const pBL = cornerSpring(6);
  const pBR = cornerSpring(9);

  const cardLight: React.CSSProperties = {
    position: 'relative',
    borderRadius: 24,
    background: '#ffffff',
    border: '1.5px solid rgba(11,12,15,0.10)',
    boxShadow: '0 24px 60px -24px rgba(11,12,15,0.16), 0 4px 12px -6px rgba(11,12,15,0.06)',
    padding: '32px 38px',
    display: 'flex',
    flexDirection: 'column',
    justifyContent: 'space-between',
    overflow: 'hidden',
  };

  const cardDark: React.CSSProperties = {
    position: 'relative',
    borderRadius: 24,
    background: 'linear-gradient(180deg, #13161e 0%, #0b0d12 100%)',
    border: '1px solid rgba(255,255,255,0.12)',
    boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.10), 0 28px 66px -22px rgba(0,0,0,0.48)',
    padding: '32px 38px',
    display: 'flex',
    flexDirection: 'column',
    justifyContent: 'space-between',
    overflow: 'hidden',
  };

  const swarmPreview = [
    { hero: 'coordinator' as const, state: 'working' as const, label: 'Coordinator', branch: 'wt/main', pct: 86, color: TEASER_PALETTE.emerald },
    { hero: 'alpha' as const, state: 'special' as const, label: 'Builder', branch: 'wt/oauth', pct: 74, color: TEASER_PALETTE.brandBright },
    { hero: 'sentinel' as const, state: 'done' as const, label: 'Sentinel', branch: 'wt/audit', pct: 100, color: '#a78bfa' },
    { hero: 'arctic' as const, state: 'special' as const, label: 'Scout', branch: 'wt/dom', pct: 91, color: '#38bdf8' },
  ];

  return (
    <div
      style={{
        position: 'absolute',
        inset: 0,
        background: TEASER_PALETTE.paperSurface,
        padding: 40,
        display: 'grid',
        gridTemplateColumns: '1fr 1fr',
        gridTemplateRows: '1fr 1fr',
        gap: 28,
        transform: `scale(${containerScale.toFixed(3)})`,
      }}
    >
      {/* Top-Left: Threads (Rich Mini Thread & Trace Preview) */}
      <div
        style={{
          ...cardLight,
          transform: `translate3d(${(interpolate(pTL, [0, 1], [-380, 0]) - exitOut * 70).toFixed(1)}px, ${(interpolate(pTL, [0, 1], [-220, 0]) - exitOut * 45).toFixed(1)}px, 0)`,
        }}
      >
        <div
          style={{
            borderRadius: 16,
            background: '#f8f7f4',
            border: '1px solid rgba(11,12,15,0.08)',
            padding: '20px 24px',
            display: 'flex',
            flexDirection: 'column',
            gap: 14,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span style={{ fontFamily: KITE_THEME.fontMono, fontSize: 16, fontWeight: 600, color: TEASER_PALETTE.inkDark }}>
              feat/oauth-sync
            </span>
            <span style={{ padding: '3px 10px', borderRadius: 6, background: 'rgba(34,197,94,0.12)', fontFamily: KITE_THEME.fontMono, fontSize: 15, fontWeight: 600, color: '#16a34a' }}>
              +42 −11 · 3 files
            </span>
          </div>

          <div style={{ alignSelf: 'flex-end', padding: '10px 18px', borderRadius: 12, background: '#111318', color: '#fafafa', fontFamily: KITE_THEME.fontSans, fontSize: 19, fontWeight: 500 }}>
            Split auth into an isolated worktree &amp; wire OAuth
          </div>

          <div style={{ borderLeft: '2px solid rgba(11,12,15,0.14)', paddingLeft: 16, display: 'flex', flexDirection: 'column', gap: 8, fontFamily: KITE_THEME.fontMono, fontSize: 16, color: '#475569' }}>
            <div>Read src/oauth.ts · L80-96</div>
            <div style={{ color: '#0f172a', fontWeight: 600 }}>Patched cleanly · Ready for instant rollback ✓</div>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between' }}>
          <span style={{ fontFamily: KITE_THEME.fontSans, fontSize: 52, fontWeight: 800, letterSpacing: '-0.04em', color: TEASER_PALETTE.inkDark }}>
            Threads
          </span>
          <span style={{ fontFamily: KITE_THEME.fontMono, fontSize: 17, color: TEASER_PALETTE.mutedOnLight }}>
            Isolated worktrees · 1-click diff
          </span>
        </div>
      </div>

      {/* Top-Right: Swarm (Rich 4-Agent Worktree Panel with Anime Legends) */}
      <div
        style={{
          ...cardDark,
          transform: `translate3d(${(interpolate(pTR, [0, 1], [380, 0]) + exitOut * 70).toFixed(1)}px, ${(interpolate(pTR, [0, 1], [-220, 0]) - exitOut * 45).toFixed(1)}px, 0)`,
        }}
      >
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14 }}>
          {swarmPreview.map((item, idx) => (
            <div
              key={item.label}
              style={{
                borderRadius: 14,
                background: 'rgba(255,255,255,0.04)',
                border: '1px solid rgba(255,255,255,0.08)',
                padding: '12px 16px',
                display: 'flex',
                alignItems: 'center',
                gap: 14,
              }}
            >
              <div style={{ transform: `translate3d(0, ${Math.sin(localFrame * 0.28 + idx) * 4}px, 0)` }}>
                <AnimeHeroSprite hero={item.hero} state={item.state} size={74} fps={16} />
              </div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontFamily: KITE_THEME.fontSans, fontSize: 18, fontWeight: 600, color: '#fafafa' }}>{item.label}</div>
                <div style={{ fontFamily: KITE_THEME.fontMono, fontSize: 13.5, color: '#8b95a5', marginBottom: 8 }}>{item.branch}</div>
                <div style={{ height: 4, borderRadius: 999, background: 'rgba(255,255,255,0.09)', overflow: 'hidden' }}>
                  <div style={{ width: `${item.pct}%`, height: '100%', background: item.color }} />
                </div>
              </div>
            </div>
          ))}
        </div>

        <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between' }}>
          <span style={{ fontFamily: KITE_THEME.fontMono, fontSize: 17, color: '#8b95a5' }}>
            Parallel agents · Any model
          </span>
          <span style={{ fontFamily: KITE_THEME.fontSans, fontSize: 52, fontWeight: 800, letterSpacing: '-0.04em', color: '#fafafa' }}>
            Swarm
          </span>
        </div>
      </div>

      {/* Bottom-Left: Voice & Skills (Argos Orb Console + Slash Commands) */}
      <div
        style={{
          ...cardDark,
          transform: `translate3d(${(interpolate(pBL, [0, 1], [-380, 0]) - exitOut * 70).toFixed(1)}px, ${(interpolate(pBL, [0, 1], [220, 0]) + exitOut * 45).toFixed(1)}px, 0)`,
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
          <div
            style={{
              borderRadius: 16,
              background: 'rgba(255,255,255,0.04)',
              border: '1px solid rgba(255,255,255,0.09)',
              padding: '16px 20px',
              display: 'flex',
              alignItems: 'center',
              gap: 18,
            }}
          >
            <div
              style={{
                width: 48,
                height: 48,
                borderRadius: '50%',
                padding: 2,
                background: 'linear-gradient(145deg, #cbd5e1 0%, #3b82f6 55%, #1e293b 100%)',
                flexShrink: 0,
              }}
            >
              <div style={{ width: '100%', height: '100%', borderRadius: '50%', background: 'radial-gradient(circle at 34% 30%, #e0f2fe 0%, #4f90ff 44%, #121c33 88%)' }} />
            </div>
            <div style={{ flex: 1 }}>
              <div style={{ fontFamily: KITE_THEME.fontSans, fontSize: 20, fontWeight: 600, color: '#fafafa', marginBottom: 8 }}>
                “Run /review on auth &amp; push preview”
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 5, height: 34 }}>
                {miniEq.map((h, i) => (
                  <div
                    key={i}
                    style={{
                      width: 4,
                      height: Math.round(h * 0.68),
                      borderRadius: 999,
                      background: i > 6 && i < 18 ? TEASER_PALETTE.brandBright : 'rgba(203,213,225,0.30)',
                    }}
                  />
                ))}
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
            {['/swarm', '/browser', '/diffs', '/mcp', '/review'].map((tag, i) => (
              <span
                key={tag}
                style={{
                  padding: '9px 18px',
                  borderRadius: 10,
                  background: i === 0 ? '#f5f6f8' : 'rgba(255,255,255,0.06)',
                  border: `1px solid ${i === 0 ? 'transparent' : 'rgba(255,255,255,0.10)'}`,
                  color: i === 0 ? '#090a0c' : '#cbd5e1',
                  fontFamily: KITE_THEME.fontMono,
                  fontSize: 18,
                  fontWeight: 600,
                }}
              >
                {tag}
              </span>
            ))}
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between' }}>
          <span style={{ fontFamily: KITE_THEME.fontSans, fontSize: 52, fontWeight: 800, letterSpacing: '-0.04em', color: '#fafafa' }}>
            Voice &amp; Skills
          </span>
          <span style={{ fontFamily: KITE_THEME.fontMono, fontSize: 17, color: '#8b95a5' }}>
            Argos · MCP · Slash tools
          </span>
        </div>
      </div>

      {/* Bottom-Right: Browser & Mobile (Dual Mini RightDock + Synced Kite Mobile Chassis) */}
      <div
        style={{
          ...cardLight,
          transform: `translate3d(${(interpolate(pBR, [0, 1], [380, 0]) + exitOut * 70).toFixed(1)}px, ${(interpolate(pBR, [0, 1], [220, 0]) + exitOut * 45).toFixed(1)}px, 0)`,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'stretch', gap: 18, height: 248 }}>
          {/* Mini RightDock Browser Card */}
          <div
            style={{
              flex: 1.35,
              borderRadius: 16,
              background: '#0d0f14',
              border: '1px solid rgba(11,12,15,0.14)',
              overflow: 'hidden',
              display: 'flex',
              flexDirection: 'column',
            }}
          >
            <div style={{ height: 34, padding: '0 14px', background: '#151822', borderBottom: '1px solid rgba(255,255,255,0.08)', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span style={{ fontFamily: KITE_THEME.fontMono, fontSize: 13, color: '#cbd5e1' }}>localhost:5173</span>
              <span style={{ fontFamily: KITE_THEME.fontMono, fontSize: 12, color: '#93c5fd', fontWeight: 600 }}>#14 Live</span>
            </div>
            <div style={{ flex: 1, padding: '20px 20px', display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: 12 }}>
              <div style={{ height: 14, width: '65%', borderRadius: 4, background: 'rgba(255,255,255,0.18)' }} />
              <div style={{ height: 10, width: '82%', borderRadius: 4, background: 'rgba(255,255,255,0.08)' }} />
              <div
                style={{
                  marginTop: 8,
                  height: 44,
                  borderRadius: 10,
                  background: TEASER_PALETTE.brandBlue,
                  border: '2px solid #93c5fd',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontFamily: KITE_THEME.fontMono,
                  fontSize: 14,
                  fontWeight: 600,
                  color: '#fafafa',
                }}
              >
                button.pay-cta · 396×76
              </div>
            </div>
          </div>

          {/* Mini Machined Kite Mobile Companion Card */}
          <div
            style={{
              flex: 0.9,
              borderRadius: 22,
              padding: 3,
              background: 'linear-gradient(145deg, rgba(148,163,184,0.6) 0%, rgba(30,41,59,0.8) 100%)',
            }}
          >
            <div
              style={{
                width: '100%',
                height: '100%',
                borderRadius: 19,
                background: '#0c0e13',
                padding: '16px 16px',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'space-between',
                boxSizing: 'border-box',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span style={{ fontFamily: KITE_THEME.fontSans, fontSize: 15, fontWeight: 700, color: '#fafafa' }}>Kite Mobile</span>
                <span style={{ fontFamily: KITE_THEME.fontMono, fontSize: 12, fontWeight: 600, color: '#4ade80' }}>38ms</span>
              </div>
              <div style={{ padding: '10px 12px', borderRadius: 10, background: 'rgba(255,255,255,0.06)', fontFamily: KITE_THEME.fontMono, fontSize: 12.5, color: '#cbd5e1' }}>
                OAuth Relay<br />+14 −2 · Synced
              </div>
              <div style={{ height: 34, borderRadius: 9, background: TEASER_PALETTE.emerald, color: '#050608', fontFamily: KITE_THEME.fontSans, fontSize: 14, fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                Approved ✓
              </div>
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between' }}>
          <span style={{ fontFamily: KITE_THEME.fontMono, fontSize: 17, color: TEASER_PALETTE.mutedOnLight }}>
            RightDock DOM · 38ms Android sync
          </span>
          <span style={{ fontFamily: KITE_THEME.fontSans, fontSize: 52, fontWeight: 800, letterSpacing: '-0.04em', color: TEASER_PALETTE.inkDark }}>
            Browser &amp; Mobile
          </span>
        </div>
      </div>
    </div>
  );
};
