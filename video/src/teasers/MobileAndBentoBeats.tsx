import React from 'react';
import { Easing, interpolate, spring, useVideoConfig } from 'remotion';
import { KITE_THEME } from '../theme';
import {
  HalftoneField,
  PixelPackSprite,
  Studio3DSprite,
  TeaserCursor,
  VoiceWaveRibbonSvg,
} from './HalftonePrimitives';
import {
  DockChangesIcon,
  DockSettingsIcon,
  DockThreadsIcon,
} from '../components/mobile/mobileTheme';
import { V2ADockAgentsDiamondIcon, V2ADockVoiceBarsIcon } from './TeaserMobileScreens';
import { TEASER_PALETTE } from './teaserConfig';

const BotBadgeIcon: React.FC<{ size?: number; color?: string }> = ({ size = 13, color = '#93c5fd' }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
    <rect x="3" y="8" width="18" height="12" rx="3" />
    <path d="M12 4v4" />
    <circle cx="9" cy="14" r="1.2" fill={color} />
    <circle cx="15" cy="14" r="1.2" fill={color} />
  </svg>
);

const GlobeIcon: React.FC<{ size?: number; color?: string }> = ({ size = 13, color = '#94a3b8' }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round">
    <circle cx="12" cy="12" r="9.5" />
    <line x1="2.5" y1="12" x2="21.5" y2="12" />
    <path d="M12 2.5a14 14 0 0 1 0 19M12 2.5a14 14 0 0 0 0 19" />
  </svg>
);

const ElementPickIcon: React.FC<{ size?: number; color?: string }> = ({ size = 14, color = '#93c5fd' }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
    <path d="M12 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v7" />
    <path d="m14 14 7 3-3 1-1 3-3-7Z" />
  </svg>
);

const CameraSmallIcon: React.FC<{ size?: number; color?: string }> = ({ size = 14, color = '#94a3b8' }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round">
    <path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3Z" />
    <circle cx="12" cy="13" r="3" />
  </svg>
);

const ServerSmallIcon: React.FC<{ size?: number; color?: string }> = ({ size = 14, color = '#94a3b8' }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round">
    <rect x="3" y="4" width="18" height="6" rx="1.5" />
    <rect x="3" y="14" width="18" height="6" rx="1.5" />
  </svg>
);

const CodeSmallIcon: React.FC<{ size?: number; color?: string }> = ({ size = 14, color = '#94a3b8' }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
    <polyline points="16 18 22 12 16 6" />
    <polyline points="8 6 2 12 8 18" />
  </svg>
);

/**
 * Kinetic UI Beat 4 — `Built-in browser.` (`570..660f`, 90f = 1.50s)
 * Authentic Kite RightDock Browser (`BrowserTabBar` with `[Agent]` badge + compact `BrowserToolbar`
 * with `BrowserOmnibox`, local servers, camera, `$` cost, active Element Picker, DevTools & viewport pill)
 * + real `BrowserDomAnnotatorOverlay` (`[Bot] UI QA · button.pay-cta`, pin `#1`) + live drag-resize
 * paired with Original Pixel `Astro Bots · V-Fin Commander` casting `Ion Pulse` PixelFX!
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

  // Button centered at stage `(818, 577)` inside main RightDock viewport
  const btnWidth = Math.round(interpolate(dragProgress, [0, 1], [276, 396]));
  const btnHeight = Math.round(interpolate(dragProgress, [0, 1], [58, 76]));

  const approachT = interpolate(localFrame, [8, grabLocal], [0, 1], {
    easing: Easing.bezier(0.22, 1, 0.36, 1),
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const handleX = 818 + btnWidth / 2;
  const handleY = 577 + btnHeight / 2;
  const cursorX = localFrame < grabLocal ? interpolate(approachT, [0, 1], [520, 818 + 276 / 2]) : handleX;
  const cursorY =
    localFrame < grabLocal
      ? interpolate(approachT, [0, 1], [820, 577 + 58 / 2]) - Math.sin(approachT * Math.PI) * 36
      : handleY;

  const ripple = inspected
    ? interpolate(localFrame, [grabLocal, grabLocal + 16], [0, 1], {
        extrapolateLeft: 'clamp',
        extrapolateRight: 'clamp',
      })
    : 0;

  const botEnter = spring({
    frame: Math.max(0, localFrame - 4),
    fps,
    config: { stiffness: 230, damping: 21 },
  });
  const botX = interpolate(botEnter, [0, 1], [300, 0]) - dragProgress * 18;

  return (
    <div style={{ position: 'absolute', inset: 0, background: TEASER_PALETTE.paper, overflow: 'hidden' }}>
      <HalftoneField polar="light" dotSize={2.2} spacing={18} opacity={0.13} vignette="radial-edge" />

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
          color: TEASER_PALETTE.inkDark,
        }}
      >
        Built-in browser.
      </div>

      {/* Authentic 2.5D Kite RightDock Browser Shell (`left: 146, top: 206, width: 1140`) */}
      <div
        style={{
          position: 'absolute',
          left: 146,
          top: 206,
          width: 1140,
          borderRadius: 16,
          background: '#0d0f14',
          border: '1px solid rgba(255,255,255,0.12)',
          boxShadow: '0 44px 104px -26px rgba(11,12,15,0.36), 0 10px 26px -12px rgba(11,12,15,0.18)',
          overflow: 'hidden',
          transform: `perspective(1550px) translate3d(${browserX.toFixed(1)}px, 0, 0) rotateY(${browserRotY.toFixed(2)}deg)`,
          zIndex: 15,
        }}
      >
        {/* Row 1: Authentic `BrowserTabBar` (`height: 44px`) */}
        <div
          style={{
            height: 44,
            padding: '0 14px',
            background: '#11141c',
            borderBottom: '1px solid rgba(255,255,255,0.07)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            {/* Active Agent Tab (`browser-tabbar__item--active browser-tabbar__item--agent`) */}
            <div
              style={{
                height: 30,
                padding: '0 12px',
                borderRadius: 8,
                background: '#1a1f2c',
                border: '1px solid rgba(79,144,255,0.34)',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 8,
              }}
            >
              <BotBadgeIcon size={13} color="#60a5fa" />
              <span style={{ fontFamily: KITE_THEME.fontSans, fontSize: 13.5, fontWeight: 600, color: '#f4f4f5' }}>
                Checkout Preview
              </span>
              <span
                style={{
                  padding: '1.5px 6px',
                  borderRadius: 5,
                  background: 'rgba(79,144,255,0.20)',
                  color: '#93c5fd',
                  fontFamily: KITE_THEME.fontMono,
                  fontSize: 11,
                  fontWeight: 600,
                }}
              >
                Agent
              </span>
            </div>

            {/* Secondary Tab */}
            <div
              style={{
                height: 30,
                padding: '0 12px',
                borderRadius: 8,
                background: 'transparent',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 7,
                color: '#71717a',
              }}
            >
              <GlobeIcon size={12} color="#71717a" />
              <span style={{ fontFamily: KITE_THEME.fontSans, fontSize: 13, fontWeight: 500 }}>API Docs</span>
            </div>

            <div
              style={{
                width: 26,
                height: 26,
                borderRadius: 7,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: '#71717a',
                fontFamily: KITE_THEME.fontSans,
                fontSize: 16,
              }}
            >
              +
            </div>
          </div>

          <span style={{ fontFamily: KITE_THEME.fontMono, fontSize: 12, color: '#64748b' }}>
            RightDock · WebView2
          </span>
        </div>

        {/* Row 2: Authentic Compact `BrowserToolbar` (`height: 46px`) */}
        <div
          style={{
            height: 46,
            padding: '0 14px',
            background: '#141720',
            borderBottom: '1px solid rgba(255,255,255,0.08)',
            display: 'flex',
            alignItems: 'center',
            gap: 8,
          }}
        >
          {/* Nav arrows */}
          <div style={{ display: 'flex', gap: 4, color: '#64748b' }}>
            <div style={{ width: 28, height: 28, borderRadius: 7, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M15 18l-6-6 6-6" /></svg>
            </div>
            <div style={{ width: 28, height: 28, borderRadius: 7, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M9 18l6-6-6-6" /></svg>
            </div>
          </div>

          {/* Authentic `BrowserOmnibox` */}
          <div
            style={{
              flex: 1,
              height: 30,
              padding: '0 12px',
              borderRadius: 8,
              background: '#0b0d12',
              border: '1px solid rgba(255,255,255,0.09)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <GlobeIcon size={12.5} color="#4ade80" />
              <span style={{ fontFamily: KITE_THEME.fontMono, fontSize: 14, color: '#e2e8f0' }}>
                localhost:5173/checkout
              </span>
            </div>
            <span style={{ fontFamily: KITE_THEME.fontMono, fontSize: 12, color: '#64748b' }}>HMR 14ms</span>
          </div>

          {/* Compact Real Toolbar Actions (`Server`, `Camera`, `$`, `Element Picker`, `Code`, `Viewport`) */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
            <div style={{ width: 28, height: 28, borderRadius: 7, background: 'rgba(255,255,255,0.04)', border: '1px solid rgba(255,255,255,0.08)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <ServerSmallIcon size={13} color="#94a3b8" />
            </div>
            <div style={{ width: 28, height: 28, borderRadius: 7, background: 'rgba(255,255,255,0.04)', border: '1px solid rgba(255,255,255,0.08)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <CameraSmallIcon size={13} color="#94a3b8" />
            </div>
            <div style={{ width: 28, height: 28, borderRadius: 7, background: 'rgba(255,255,255,0.04)', border: '1px solid rgba(255,255,255,0.08)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: KITE_THEME.fontMono, fontSize: 13, color: '#94a3b8' }}>
              $
            </div>
            <div
              style={{
                height: 28,
                padding: '0 10px',
                borderRadius: 7,
                background: inspected ? 'rgba(37,99,235,0.24)' : 'rgba(255,255,255,0.05)',
                border: `1px solid ${inspected ? 'rgba(79,144,255,0.58)' : 'rgba(255,255,255,0.10)'}`,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                color: inspected ? '#93c5fd' : '#cbd5e1',
                fontFamily: KITE_THEME.fontMono,
                fontSize: 12.5,
                fontWeight: 600,
              }}
            >
              <ElementPickIcon size={13} color={inspected ? '#93c5fd' : '#94a3b8'} />
              <span>{inspected ? 'Pick · Active' : 'Pick'}</span>
            </div>
            <div style={{ width: 28, height: 28, borderRadius: 7, background: 'rgba(255,255,255,0.04)', border: '1px solid rgba(255,255,255,0.08)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <CodeSmallIcon size={13} color="#94a3b8" />
            </div>
            <div style={{ height: 28, padding: '0 9px', borderRadius: 7, background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.08)', display: 'flex', alignItems: 'center', fontFamily: KITE_THEME.fontMono, fontSize: 12, color: '#cbd5e1' }}>
              1280×800
            </div>
          </div>
        </div>

        {/* Embedded Realistic Dark App Studio Viewport (`height: 468px`) */}
        <div style={{ display: 'flex', height: 468, background: '#090b0f' }}>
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
                padding: '9px 12px',
                borderRadius: 9,
                background: 'rgba(255,255,255,0.04)',
                border: '1px solid rgba(255,255,255,0.07)',
                fontFamily: KITE_THEME.fontMono,
                fontSize: 12.5,
                color: '#94a3b8',
              }}
            >
              DOM pins · 1 active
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
              paddingTop: 46,
              textAlign: 'center',
              overflow: 'hidden',
            }}
          >
            {/* Subtle Architectural 1px Alignment Guides when inspecting */}
            {inspected ? (
              <>
                <div aria-hidden="true" style={{ position: 'absolute', top: 0, bottom: 0, left: 468 - btnWidth / 2, width: 1, background: 'rgba(79,144,255,0.28)' }} />
                <div aria-hidden="true" style={{ position: 'absolute', top: 0, bottom: 0, left: 468 + btnWidth / 2, width: 1, background: 'rgba(79,144,255,0.28)' }} />
                <div aria-hidden="true" style={{ position: 'absolute', left: 0, right: 0, top: 281 - btnHeight / 2, height: 1, background: 'rgba(79,144,255,0.28)' }} />
                <div aria-hidden="true" style={{ position: 'absolute', left: 0, right: 0, top: 281 + btnHeight / 2, height: 1, background: 'rgba(79,144,255,0.28)' }} />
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
              Pick any DOM node, drop numbered pins, and patch live.
            </div>

            {/* Fixed 110px Vertical Center Slot (`center at (818, 577)`) */}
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
                    {/* Real `browser-annotator__agent-label` Pill */}
                    <div
                      style={{
                        position: 'absolute',
                        left: 0,
                        top: -34,
                        padding: '3px 11px',
                        borderRadius: 7,
                        background: TEASER_PALETTE.brandBlue,
                        color: '#fafafa',
                        fontFamily: KITE_THEME.fontMono,
                        fontSize: 14,
                        fontWeight: 600,
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 6,
                        whiteSpace: 'nowrap',
                      }}
                    >
                      <BotBadgeIcon size={12} color="#fafafa" />
                      <span>UI QA · button.pay-cta {updated ? '· Patched ✓' : '· Resizing'}</span>
                    </div>

                    {/* Numbered Studio Pin Marker (`#1`) cleanly clear of corner resize handle */}
                    <div
                      style={{
                        position: 'absolute',
                        right: -34,
                        top: -32,
                        width: 28,
                        height: 28,
                        borderRadius: '50%',
                        background: '#2563EB',
                        border: '2px solid #fafafa',
                        color: '#fafafa',
                        fontFamily: KITE_THEME.fontMono,
                        fontSize: 13,
                        fontWeight: 700,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        boxShadow: '0 6px 14px rgba(0,0,0,0.45)',
                      }}
                    >
                      1
                    </div>

                    {/* Crisp CSS Token Readout HUD (bottom-left — clear of drag handle) */}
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
                        fontSize: 14,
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

      {/* Original Pixel `Astro Bots · V-Fin Commander` casting `Ion Pulse` PixelFX (zero-judder 15fps + 60fps float)! */}
      <div
        style={{
          position: 'absolute',
          right: 84,
          top: 374,
          transform: `translate3d(${botX.toFixed(1)}px, 0, 0)`,
          zIndex: 22,
        }}
      >
        <PixelPackSprite
          packId="bots"
          archetype="coordinator"
          state="special"
          size={370}
          fps={15}
          aura="surge"
          auraOpacity={0.94}
          groundShadow
        />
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
 * Kinetic UI Beat 6 — `All in one.` Real-Product Exploded Bento (`810..900f`, 90f = 1.50s — ~Second 14)
 * ZERO generic boxes, ZERO gray skeleton bars! Every single quadrant is a high-craft miniature
 * authentic Kite surface (`Threads & Diffs`, `Swarm & 3D Studio`, `Argos Voice`, `RightDock & Mobile V2`).
 */
export const ExplodedBentoBeat: React.FC<{ localFrame: number }> = ({ localFrame }) => {
  const { fps } = useVideoConfig();

  const exitOut = interpolate(localFrame, [76, 90], [0, 1], {
    easing: Easing.in(Easing.cubic),
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const containerScale = interpolate(exitOut, [0, 1], [1.0, 1.07]);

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
    borderRadius: 22,
    background: '#ffffff',
    border: '1px solid rgba(11,12,15,0.11)',
    boxShadow: '0 24px 60px -24px rgba(11,12,15,0.16), 0 4px 12px -6px rgba(11,12,15,0.06)',
    padding: '28px 34px',
    display: 'flex',
    flexDirection: 'column',
    justifyContent: 'space-between',
    overflow: 'hidden',
  };

  const cardDark: React.CSSProperties = {
    position: 'relative',
    borderRadius: 22,
    background: 'linear-gradient(180deg, #13161f 0%, #0b0d13 100%)',
    border: '1px solid rgba(255,255,255,0.12)',
    boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.10), 0 28px 66px -22px rgba(0,0,0,0.48)',
    padding: '28px 34px',
    display: 'flex',
    flexDirection: 'column',
    justifyContent: 'space-between',
    overflow: 'hidden',
  };

  const hybridSwarmCards = [
    { kind: 'studio3d' as const, packId: 'studio3d' as const, archetype: 'coordinator' as const, title: 'OAuth Relay', branch: 'wt/oauth-sync', pct: 88, color: '#22c55e' },
    { kind: 'studio3d' as const, packId: 'studio3d-plush' as const, archetype: 'alpha' as const, title: 'Retry Queue', branch: 'wt/retry-queue', pct: 76, color: '#4f90ff' },
    { kind: 'pixel' as const, packId: 'anime' as const, archetype: 'coordinator' as const, title: 'DOM Guard', branch: 'wt/live-dom', pct: 96, color: '#a78bfa' },
    { kind: 'pixel' as const, packId: 'anime' as const, archetype: 'arctic' as const, title: 'Auth Audit', branch: 'wt/security', pct: 100, color: '#38bdf8' },
  ];

  return (
    <div
      style={{
        position: 'absolute',
        inset: 0,
        background: TEASER_PALETTE.paperSurface,
        padding: 36,
        display: 'grid',
        gridTemplateColumns: '1fr 1fr',
        gridTemplateRows: '1fr 1fr',
        gap: 24,
        transform: `scale(${containerScale.toFixed(3)})`,
      }}
    >
      {/* Top-Left: Real Kite Desktop `Threads & Diffs` (Obsidian Glass — Zero Dead Void) */}
      <div
        style={{
          ...cardDark,
          transform: `translate3d(${(interpolate(pTL, [0, 1], [-380, 0]) - exitOut * 70).toFixed(1)}px, ${(interpolate(pTL, [0, 1], [-220, 0]) - exitOut * 45).toFixed(1)}px, 0)`,
        }}
      >
        <div
          style={{
            borderRadius: 15,
            background: '#090b10',
            border: '1px solid rgba(255,255,255,0.09)',
            overflow: 'hidden',
          }}
        >
          {/* Authentic Thread Header Strip */}
          <div style={{ height: 42, padding: '0 16px', background: 'rgba(255,255,255,0.03)', borderBottom: '1px solid rgba(255,255,255,0.07)', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ width: 7, height: 7, borderRadius: 999, background: '#22c55e' }} />
              <span style={{ fontFamily: KITE_THEME.fontMono, fontSize: 14, fontWeight: 600, color: '#f4f4f5' }}>feat/oauth-sync</span>
              <span style={{ padding: '2px 7px', borderRadius: 5, background: 'rgba(255,255,255,0.06)', fontFamily: KITE_THEME.fontMono, fontSize: 11.5, color: '#94a3b8' }}>worktree</span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <span style={{ fontFamily: KITE_THEME.fontMono, fontSize: 13.5, fontWeight: 600, color: '#4ade80' }}>+42 <span style={{ color: '#fb7185' }}>−11</span></span>
              <span style={{ padding: '2px 9px', borderRadius: 999, background: 'rgba(34,197,94,0.16)', border: '1px solid rgba(34,197,94,0.36)', fontFamily: KITE_THEME.fontMono, fontSize: 11.5, fontWeight: 600, color: '#4ade80' }}>
                Committed ✓
              </span>
            </div>
          </div>

          {/* Authentic User Prompt + Work Trace + Real Inline Diff + Changed Files */}
          <div style={{ padding: '14px 18px 16px', display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ alignSelf: 'flex-end', padding: '8px 14px', borderRadius: 11, background: 'rgba(255,255,255,0.07)', border: '1px solid rgba(255,255,255,0.11)', fontFamily: KITE_THEME.fontSans, fontSize: 15.5, fontWeight: 500, color: '#f4f4f5' }}>
              Rotate OAuth tokens &amp; wire 38ms mobile approval relay
            </div>

            <div style={{ borderLeft: '2px solid rgba(255,255,255,0.15)', paddingLeft: 12, display: 'flex', justifyContent: 'space-between', fontFamily: KITE_THEME.fontMono, fontSize: 13.5, color: '#94a3b8' }}>
              <span>Edited <span style={{ color: '#f4f4f5' }}>src/oauth.ts</span> · <span style={{ color: '#f4f4f5' }}>src/relay.ts</span></span>
              <span style={{ color: '#4ade80' }}>3 files staged</span>
            </div>

            <div style={{ borderRadius: 10, background: '#05070b', border: '1px solid rgba(255,255,255,0.07)', padding: '9px 12px', fontFamily: KITE_THEME.fontMono, fontSize: 13.5, display: 'flex', flexDirection: 'column', gap: 4 }}>
              <div style={{ color: '#fca5a5', background: 'rgba(244,63,94,0.12)', padding: '2px 6px', borderRadius: 4 }}>− await session.write(ev.token);</div>
              <div style={{ color: '#86efac', background: 'rgba(34,197,94,0.12)', padding: '2px 6px', borderRadius: 4 }}>+ const key = signSession(ev);</div>
              <div style={{ color: '#86efac', background: 'rgba(34,197,94,0.12)', padding: '2px 6px', borderRadius: 4 }}>+ await relay.broadcast(key, 38);</div>
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between' }}>
          <span style={{ fontFamily: KITE_THEME.fontSans, fontSize: 48, fontWeight: 800, letterSpacing: '-0.04em', color: '#fafafa' }}>
            Threads &amp; Diffs
          </span>
          <span style={{ fontFamily: KITE_THEME.fontMono, fontSize: 16, color: '#94a3b8' }}>
            Isolated worktrees · 1-click commit
          </span>
        </div>
      </div>

      {/* Top-Right: Real Kite `Swarm & 3D Studio` (Editorial Paper — Single-Row Toolbar + Mission Cards) */}
      <div
        style={{
          ...cardLight,
          transform: `translate3d(${(interpolate(pTR, [0, 1], [380, 0]) + exitOut * 70).toFixed(1)}px, ${(interpolate(pTR, [0, 1], [-220, 0]) - exitOut * 45).toFixed(1)}px, 0)`,
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {/* Authentic Single-Row Swarm Territory Toolbar (`Open | Hex` + Pack Selector Pill) */}
          <div style={{ height: 38, padding: '0 12px', borderRadius: 11, background: '#f4f3ef', border: '1px solid rgba(11,12,15,0.09)', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ width: 7, height: 7, borderRadius: 999, background: '#22c55e' }} />
              <span style={{ fontFamily: KITE_THEME.fontMono, fontSize: 13, fontWeight: 600, color: TEASER_PALETTE.inkDark }}>4 active worktrees</span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ padding: '3px 9px', borderRadius: 7, background: '#ffffff', border: '1px solid rgba(11,12,15,0.10)', fontFamily: KITE_THEME.fontMono, fontSize: 12, fontWeight: 600, color: '#334155' }}>
                Studio 3D · CLOVER-POD ▾
              </span>
              <span style={{ padding: '2px', borderRadius: 7, background: 'rgba(11,12,15,0.06)', display: 'inline-flex', gap: 2, fontFamily: KITE_THEME.fontSans, fontSize: 11.5, fontWeight: 600 }}>
                <span style={{ padding: '2px 8px', borderRadius: 5, background: '#ffffff', color: TEASER_PALETTE.inkDark }}>Open</span>
                <span style={{ padding: '2px 7px', color: '#64748b' }}>Hex</span>
              </span>
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            {hybridSwarmCards.map((item, idx) => (
              <div
                key={item.title}
                style={{
                  borderRadius: 14,
                  background: '#f7f6f2',
                  border: '1px solid rgba(11,12,15,0.09)',
                  padding: '10px 14px',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 12,
                }}
              >
                <div style={{ transform: `translate3d(0, ${(Math.sin(localFrame * 0.2 + idx * 1.1) * 3).toFixed(2)}px, 0)` }}>
                  {item.kind === 'studio3d' ? (
                    <Studio3DSprite packId={item.packId} archetype={item.archetype} emotion="working" tier="wave" size={74} fps={60} phaseOffsetFrames={idx * 14} />
                  ) : (
                    <PixelPackSprite packId={item.packId} archetype={item.archetype} state="special" size={68} fps={15} aura="active" auraOpacity={0.78} phaseOffsetFrames={idx * 8} liveMotion={false} />
                  )}
                </div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontFamily: KITE_THEME.fontSans, fontSize: 17.5, fontWeight: 700, color: TEASER_PALETTE.inkDark, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {item.title}
                  </div>
                  <div style={{ fontFamily: KITE_THEME.fontMono, fontSize: 13, color: '#64748b', marginBottom: 8 }}>{item.branch}</div>
                  <div style={{ height: 4, borderRadius: 999, background: 'rgba(11,12,15,0.09)', overflow: 'hidden' }}>
                    <div style={{ width: `${item.pct}%`, height: '100%', background: item.color }} />
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between' }}>
          <span style={{ fontFamily: KITE_THEME.fontMono, fontSize: 16, color: TEASER_PALETTE.mutedOnLight }}>
            Studio 3D + PixelFX · Parallel lanes
          </span>
          <span style={{ fontFamily: KITE_THEME.fontSans, fontSize: 48, fontWeight: 800, letterSpacing: '-0.04em', color: TEASER_PALETTE.inkDark }}>
            Swarm
          </span>
        </div>
      </div>

      {/* Bottom-Left: Real Kite `Argos Voice` (`VoiceCallBar` + Karaoke + Multi-Harmonic `VoiceWaveRibbonSvg`) */}
      <div
        style={{
          ...cardDark,
          transform: `translate3d(${(interpolate(pBL, [0, 1], [-380, 0]) - exitOut * 70).toFixed(1)}px, ${(interpolate(pBL, [0, 1], [220, 0]) + exitOut * 45).toFixed(1)}px, 0)`,
        }}
      >
        <div
          style={{
            borderRadius: 15,
            background: '#0a0c12',
            border: '1px solid rgba(255,255,255,0.10)',
            overflow: 'hidden',
          }}
        >
          {/* Real Mini `VoiceCallBar` */}
          <div style={{ height: 42, padding: '0 16px', borderBottom: '1px solid rgba(255,255,255,0.08)', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <span style={{ padding: '3px 10px', borderRadius: 999, background: 'rgba(92,143,255,0.16)', border: '1px solid rgba(92,143,255,0.36)', fontFamily: KITE_THEME.fontSans, fontSize: 13, fontWeight: 600, color: '#f4f4f5' }}>
                ● Argos
              </span>
              <span style={{ fontFamily: KITE_THEME.fontMono, fontSize: 13, color: '#94a3b8' }}>00:08</span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ padding: '2px 8px', borderRadius: 999, background: 'rgba(255,255,255,0.06)', fontFamily: KITE_THEME.fontMono, fontSize: 12, color: '#cbd5e1' }}>1.0×</span>
              <span style={{ padding: '2px 9px', borderRadius: 999, background: 'rgba(239,68,68,0.14)', border: '1px solid rgba(239,68,68,0.36)', fontFamily: KITE_THEME.fontSans, fontSize: 12, fontWeight: 600, color: '#f87171' }}>× End</span>
            </div>
          </div>

          <div style={{ padding: '14px 18px 8px' }}>
            <div style={{ fontFamily: KITE_THEME.fontSans, fontSize: 21, fontWeight: 600, letterSpacing: '-0.02em', color: '#f4f4f5', marginBottom: 8 }}>
              “Shipping OAuth patch &amp; <span style={{ color: '#b4e1ff' }}>syncing mobile…</span>”
            </div>
            <VoiceWaveRibbonSvg localFrame={localFrame} width={760} height={54} amplitude={0.86} idSuffix="bento-voice" />
          </div>

          <div style={{ padding: '0 16px 12px', display: 'flex', gap: 8 }}>
            {['/swarm', '/browser', '/diffs', '/mcp', '/review'].map((tag, i) => (
              <span
                key={tag}
                style={{
                  padding: '5px 12px',
                  borderRadius: 8,
                  background: i === 0 ? '#f4f4f5' : 'rgba(255,255,255,0.06)',
                  border: `1px solid ${i === 0 ? 'transparent' : 'rgba(255,255,255,0.10)'}`,
                  color: i === 0 ? '#090a0c' : '#cbd5e1',
                  fontFamily: KITE_THEME.fontMono,
                  fontSize: 14,
                  fontWeight: 600,
                }}
              >
                {tag}
              </span>
            ))}
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between' }}>
          <span style={{ fontFamily: KITE_THEME.fontSans, fontSize: 48, fontWeight: 800, letterSpacing: '-0.04em', color: '#fafafa' }}>
            Argos Voice
          </span>
          <span style={{ fontFamily: KITE_THEME.fontMono, fontSize: 16, color: '#94a3b8' }}>
            Live teleprompter · Slash skills
          </span>
        </div>
      </div>

      {/* Bottom-Right: Real Mini `RightDock Browser` + Real Mini `Kite Mobile V2-A Liquid Glass` (ZERO skeletons!) */}
      <div
        style={{
          ...cardLight,
          transform: `translate3d(${(interpolate(pBR, [0, 1], [380, 0]) + exitOut * 70).toFixed(1)}px, ${(interpolate(pBR, [0, 1], [220, 0]) + exitOut * 45).toFixed(1)}px, 0)`,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'stretch', gap: 16, height: 256 }}>
          {/* Authentic Mini RightDock Browser (real tab, omnibox, real Checkout CTA + Inspector box) */}
          <div
            style={{
              flex: 1.32,
              borderRadius: 14,
              background: '#0b0d12',
              border: '1px solid rgba(11,12,15,0.16)',
              overflow: 'hidden',
              display: 'flex',
              flexDirection: 'column',
            }}
          >
            <div style={{ height: 30, padding: '0 10px', background: '#11141c', borderBottom: '1px solid rgba(255,255,255,0.07)', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontFamily: KITE_THEME.fontSans, fontSize: 11.5, fontWeight: 600, color: '#f4f4f5' }}>
                <BotBadgeIcon size={11} color="#60a5fa" /> Checkout · <span style={{ color: '#93c5fd' }}>Agent</span>
              </span>
              <span style={{ fontFamily: KITE_THEME.fontMono, fontSize: 10.5, color: '#64748b' }}>1280×800</span>
            </div>
            <div style={{ height: 30, padding: '0 10px', background: '#151923', borderBottom: '1px solid rgba(255,255,255,0.07)', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span style={{ fontFamily: KITE_THEME.fontMono, fontSize: 11.5, color: '#cbd5e1' }}>localhost:5173/checkout</span>
              <span style={{ padding: '1.5px 7px', borderRadius: 5, background: 'rgba(37,99,235,0.28)', color: '#93c5fd', fontFamily: KITE_THEME.fontMono, fontSize: 10.5, fontWeight: 600 }}>Pick</span>
            </div>
            <div style={{ flex: 1, padding: '14px 18px 16px', display: 'flex', flexDirection: 'column', justifyContent: 'center', alignItems: 'center', gap: 5, textAlign: 'center' }}>
              <div style={{ fontFamily: KITE_THEME.fontMono, fontSize: 10.5, color: '#93c5fd', fontWeight: 600 }}>Pro Workspace · $24/mo</div>
              <div style={{ fontFamily: KITE_THEME.fontSans, fontSize: 17, fontWeight: 700, color: '#fafafa', letterSpacing: '-0.02em', marginBottom: 18 }}>
                Upgrade your checkout CTA
              </div>
              <div
                style={{
                  width: '90%',
                  height: 42,
                  borderRadius: 10,
                  background: TEASER_PALETTE.brandBlue,
                  border: '2px solid #93c5fd',
                  position: 'relative',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontFamily: KITE_THEME.fontSans,
                  fontSize: 14,
                  fontWeight: 700,
                  color: '#fafafa',
                }}
              >
                Continue to Checkout →
                <span style={{ position: 'absolute', left: -2, top: -21, padding: '1.5px 7px', borderRadius: 4, background: '#2563EB', fontFamily: KITE_THEME.fontMono, fontSize: 10, color: '#fff' }}>
                  #14 · 396×76
                </span>
              </div>
            </div>
          </div>

          {/* Authentic Mini Kite Mobile V2-A Liquid Glass Phone (`ApprovalHeroCard` + 5-Tab Capsule!) */}
          <div
            style={{
              flex: 0.94,
              borderRadius: 24,
              padding: 3,
              background: 'linear-gradient(145deg, rgba(148,163,184,0.65) 0%, rgba(30,41,59,0.88) 100%)',
            }}
          >
            <div
              style={{
                width: '100%',
                height: '100%',
                borderRadius: 21,
                background: 'linear-gradient(180deg, #1b2c4e 0%, #101a30 50%, #090e1a 100%)',
                padding: '12px 12px 9px',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'space-between',
                boxSizing: 'border-box',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span style={{ fontFamily: KITE_THEME.fontSans, fontSize: 14, fontWeight: 700, color: '#ffffff' }}>Threads</span>
                <span style={{ padding: '2px 7px', borderRadius: 999, background: 'rgba(255,255,255,0.10)', border: '1px solid rgba(255,255,255,0.18)', fontFamily: KITE_THEME.fontMono, fontSize: 10.5, fontWeight: 600, color: '#4ade80' }}>
                  ● 38ms
                </span>
              </div>

              {/* Mini V2-A `ApprovalHeroCard` */}
              <div
                style={{
                  borderRadius: 13,
                  background: 'rgba(18, 27, 46, 0.72)',
                  border: '1px solid rgba(255,255,255,0.14)',
                  borderTopColor: 'rgba(251,191,36,0.45)',
                  padding: '9px 10px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                }}
              >
                <div style={{ fontFamily: KITE_THEME.fontSans, fontSize: 10, fontWeight: 600, color: '#fbbf24' }}>● Needs approval</div>
                <div style={{ fontFamily: KITE_THEME.fontSans, fontSize: 12, fontWeight: 700, color: '#ffffff', lineHeight: 1.2 }}>
                  OAuth token rotation
                </div>
                <div style={{ height: 3.5, borderRadius: 999, display: 'flex', overflow: 'hidden' }}>
                  <div style={{ width: '86%', background: '#22c55e' }} />
                  <div style={{ width: '14%', background: '#fb7185' }} />
                </div>
                <div style={{ height: 26, borderRadius: 999, background: '#f3f4f6', color: '#090b10', fontFamily: KITE_THEME.fontSans, fontSize: 11.5, fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                  Approve ✓
                </div>
              </div>

              {/* Mini Unified 5-Tab Liquid Glass Capsule */}
              <div
                style={{
                  height: 30,
                  padding: '0 8px',
                  borderRadius: 999,
                  background: 'rgba(17, 24, 40, 0.84)',
                  border: '1px solid rgba(255,255,255,0.16)',
                  borderTopColor: 'rgba(255,255,255,0.28)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                }}
              >
                <span style={{ padding: '3px 7px', borderRadius: 999, background: 'rgba(255,255,255,0.16)', display: 'flex', alignItems: 'center' }}>
                  <DockThreadsIcon size={12} color="#ffffff" focused />
                </span>
                <V2ADockAgentsDiamondIcon size={12} color="#94a3b8" />
                <V2ADockVoiceBarsIcon size={12} color="#94a3b8" />
                <DockChangesIcon size={12} color="#94a3b8" />
                <DockSettingsIcon size={12} color="#94a3b8" />
              </div>
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between' }}>
          <span style={{ fontFamily: KITE_THEME.fontMono, fontSize: 16, color: TEASER_PALETTE.mutedOnLight }}>
            RightDock DOM · Mobile Liquid Glass V2
          </span>
          <span style={{ fontFamily: KITE_THEME.fontSans, fontSize: 48, fontWeight: 800, letterSpacing: '-0.04em', color: TEASER_PALETTE.inkDark }}>
            Browser &amp; Mobile
          </span>
        </div>
      </div>
    </div>
  );
};
