import React from 'react';
import { Easing, Img, interpolate, spring, staticFile, useVideoConfig } from 'remotion';
import { KITE_MOTION, KITE_THEME } from '../theme';
import { MOBILE_COLORS, MOBILE_FONT, MOBILE_RADII } from '../components/mobile/mobileTheme';
import { Studio3DSprite } from './HalftonePrimitives';
import { TeaserMobileDetailView, TeaserMobileThreadsView } from './TeaserMobileScreens';
import { TEASER_PALETTE } from './teaserConfig';

/**
 * Dedicated Hero Spotlight — `Desktop & Mobile.` (`660..810f`, `150f = 2.50s`)
 *
 * Authentic Kite Mobile v0.7.3 Liquid Glass V2-A 2-screen experience (`ApprovalHeroCard` ->
 * native `slide_from_right` -> Thread Detail `✓ Allow`) paired with a polished 2.5D Kite Desktop
 * Thread Panel, luminous `38ms` sync relay arc, and Studio 3D `Blueberry Pop` (`alert -> happy` hop).
 */
export const KiteMobileHeroBeat: React.FC<{ localFrame: number }> = ({ localFrame }) => {
  const { fps } = useVideoConfig();

  const rowTapLocal = 42; // `702f` — Tap `Review` on ApprovalHeroCard
  const pushStart = 48;
  const pushEnd = 68;
  const approveTapLocal = 102; // `762f` — Tap `✓ Allow` in Thread Detail

  const stackPush = interpolate(localFrame, [pushStart, pushEnd], [0, 1], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const approved = localFrame >= approveTapLocal + 3;
  const resolveSpring =
    localFrame >= approveTapLocal + 3
      ? spring({ frame: localFrame - (approveTapLocal + 3), fps, config: KITE_MOTION.glide })
      : 0;
  const resolveProgress = Math.max(0, Math.min(1, resolveSpring));

  const desktopEnter = spring({ frame: localFrame, fps, config: { stiffness: 210, damping: 23, mass: 0.92 } });
  const desktopX = interpolate(desktopEnter, [0, 1], [-220, 0]) - interpolate(localFrame, [0, 150], [0, 22]);

  const phoneEnter = spring({ frame: Math.max(0, localFrame - 2), fps, config: { stiffness: 215, damping: 22, mass: 0.94 } });
  const phoneY = interpolate(phoneEnter, [0, 1], [280, 0]) + Math.sin(localFrame * 0.08) * 4;
  const phoneRotY = interpolate(phoneEnter, [0, 1], [-16, -5.5]) + interpolate(localFrame, [0, 150], [0, 3.2]);
  const phoneRotX = interpolate(phoneEnter, [0, 1], [8, 1.5]);

  const rowTapP = interpolate(localFrame, [rowTapLocal - 5, rowTapLocal + 10], [0, 1], {
    easing: KITE_MOTION.easeOut,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const rowTapOpacity =
    localFrame >= rowTapLocal - 5 && localFrame <= rowTapLocal + 12
      ? interpolate(rowTapP, [0, 0.35, 0.72, 1], [0, 0.92, 0.55, 0])
      : 0;
  const rowScale = interpolate(localFrame, [rowTapLocal - 3, rowTapLocal, rowTapLocal + 5], [1, 0.95, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const allowTapP = interpolate(localFrame, [approveTapLocal - 6, approveTapLocal + 12], [0, 1], {
    easing: KITE_MOTION.easeOut,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const allowTapOpacity =
    localFrame >= approveTapLocal - 6 && localFrame <= approveTapLocal + 14
      ? interpolate(allowTapP, [0, 0.3, 0.72, 1], [0, 0.95, 0.58, 0])
      : 0;
  const allowBtnScale = interpolate(localFrame, [approveTapLocal - 3, approveTapLocal, approveTapLocal + 6], [1, 0.94, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const outPacketT = interpolate(localFrame, [10, 42], [0, 1], {
    easing: Easing.bezier(0.35, 0, 0.25, 1),
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const backPacketT = interpolate(localFrame, [approveTapLocal, approveTapLocal + 22], [0, 1], {
    easing: Easing.bezier(0.35, 0, 0.25, 1),
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const quadPoint = (t: number) => {
    const u = 1 - t;
    return {
      x: u * u * 782 + 2 * u * t * 925 + t * t * 1068,
      y: u * u * 470 + 2 * u * t * 344 + t * t * 476,
    };
  };
  const sendDot = quadPoint(outPacketT);
  const returnDot = quadPoint(1 - backPacketT);

  const botPop = spring({ frame: Math.max(0, localFrame - 10), fps, config: { stiffness: 240, damping: 21 } });
  const botX = interpolate(botPop, [0, 1], [220, 0]);

  const phoneW = 382;
  const phoneH = 786;
  const threadsShiftX = interpolate(stackPush, [0, 1], [0, -86]);
  const threadsOpacity = interpolate(stackPush, [0, 0.92, 1], [1, 0.2, 0]);
  const detailShiftX = interpolate(stackPush, [0, 1], [phoneW, 0]);

  const approvalOpacity = interpolate(resolveProgress, [0, 0.52], [1, 0], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
  const approvalMaxH = interpolate(resolveProgress, [0, 0.72], [310, 0], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
  const resolvedOpacity = interpolate(resolveProgress, [0.35, 1], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
  const resolvedY = interpolate(resolveProgress, [0.35, 1], [10, 0], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });

  const phaseCaption =
    localFrame < pushStart
      ? 'Liquid Glass V2 · review approvals & live runs on the go'
      : !approved
        ? 'Inspect real diffs & approve in one tap'
        : 'Synced live back to Desktop in 38ms';

  return (
    <div style={{ position: 'absolute', inset: 0, background: TEASER_PALETTE.pitch, overflow: 'hidden' }}>
      <Img
        src={staticFile('brand/mobile-backdrop.jpg')}
        style={{
          position: 'absolute',
          inset: 0,
          width: '100%',
          height: '100%',
          objectFit: 'cover',
          filter: 'grayscale(0.55) contrast(1.16) brightness(0.36)',
          transform: `scale(${interpolate(localFrame, [0, 150], [1.02, 1.09]).toFixed(3)})`,
        }}
      />
      <div
        aria-hidden="true"
        style={{
          position: 'absolute',
          inset: 0,
          background: 'linear-gradient(180deg, rgba(6,10,20,0.62) 0%, rgba(8,14,28,0.38) 48%, rgba(5,7,14,0.80) 100%)',
        }}
      />

      <div style={{ position: 'absolute', top: 44, left: 0, right: 0, textAlign: 'center', zIndex: 30 }}>
        <div style={{ fontFamily: KITE_THEME.fontSans, fontSize: 88, fontWeight: 700, letterSpacing: '-0.045em', color: '#fafafa', lineHeight: 1.0, marginBottom: 10 }}>
          Desktop &amp; Mobile.
        </div>
        <div style={{ fontFamily: KITE_THEME.fontMono, fontSize: 19, fontWeight: 500, color: approved ? '#4ade80' : '#93c5fd', letterSpacing: '0.01em' }}>
          {phaseCaption}
        </div>
      </div>

      {/* Left-Back Authentic 2.5D Kite Desktop Thread Panel */}
      <div
        style={{
          position: 'absolute',
          left: 92,
          top: 244,
          width: 690,
          borderRadius: 18,
          background: 'linear-gradient(180deg, rgba(20, 23, 31, 0.96) 0%, rgba(11, 13, 18, 0.98) 100%)',
          border: `1px solid ${approved ? 'rgba(34,197,94,0.42)' : 'rgba(255,255,255,0.13)'}`,
          boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.11), 0 42px 104px -24px rgba(0,0,0,0.90)',
          overflow: 'hidden',
          transform: `perspective(1550px) translate3d(${desktopX.toFixed(1)}px, 0, 0) rotateY(8deg)`,
          zIndex: 14,
        }}
      >
        <div
          style={{
            height: 52,
            padding: '0 22px',
            background: 'rgba(255,255,255,0.03)',
            borderBottom: '1px solid rgba(255,255,255,0.08)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span style={{ width: 8, height: 8, borderRadius: '50%', background: approved ? '#22c55e' : '#fbbf24' }} />
            <span style={{ fontFamily: KITE_THEME.fontMono, fontSize: 15, fontWeight: 600, color: '#cbd5e1' }}>
              Kite Code Desktop · feat/oauth-sync
            </span>
          </div>
          <span
            style={{
              padding: '4px 12px',
              borderRadius: 999,
              background: approved ? 'rgba(34,197,94,0.16)' : 'rgba(245,158,11,0.16)',
              border: `1px solid ${approved ? 'rgba(34,197,94,0.38)' : 'rgba(245,158,11,0.38)'}`,
              color: approved ? '#4ade80' : '#fbbf24',
              fontFamily: KITE_THEME.fontMono,
              fontSize: 13.5,
              fontWeight: 600,
            }}
          >
            {approved ? 'Synced & Merged ✓' : 'Waiting on mobile'}
          </span>
        </div>

        <div style={{ padding: '24px 28px 26px', display: 'flex', flexDirection: 'column', gap: 18 }}>
          <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 12 }}>
            <span style={{ fontFamily: KITE_THEME.fontSans, fontSize: 27, fontWeight: 700, letterSpacing: '-0.025em', color: '#fafafa' }}>
              Refactor OAuth token rotation
            </span>
            <span style={{ fontFamily: KITE_THEME.fontMono, fontSize: 14, color: '#94a3b8', flexShrink: 0 }}>8 files</span>
          </div>

          <div style={{ borderLeft: '2px solid rgba(255,255,255,0.12)', marginLeft: 4, paddingLeft: 16, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontFamily: KITE_THEME.fontMono, fontSize: 16 }}>
              <span style={{ color: '#cbd5e1' }}><span style={{ color: '#7b8394' }}>Read</span> src/oauth.ts</span>
              <span style={{ color: '#64748b' }}>L80-96</span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontFamily: KITE_THEME.fontMono, fontSize: 16 }}>
              <span style={{ color: '#cbd5e1' }}><span style={{ color: '#5c8fff' }}>Edited</span> src/oauth.ts</span>
              <span style={{ display: 'inline-flex', gap: 8, fontWeight: 600 }}>
                <span style={{ color: '#4ade80' }}>+284</span>
                <span style={{ color: '#fb7185' }}>−41</span>
              </span>
            </div>
          </div>

          <div style={{ borderRadius: 12, background: '#080a0e', border: '1px solid rgba(255,255,255,0.08)', padding: '14px 18px', fontFamily: KITE_THEME.fontMono, fontSize: 17, display: 'flex', flexDirection: 'column', gap: 7 }}>
            <div style={{ color: '#fca5a5' }}>− await session.write(ev.token);</div>
            <div style={{ color: '#86efac' }}>+ const key = signSession(ev);</div>
            <div style={{ color: '#86efac' }}>+ await relay.broadcast(key, 38);</div>
          </div>

          <div
            style={{
              padding: '13px 16px',
              borderRadius: 12,
              background: approved ? 'rgba(34,197,94,0.11)' : 'rgba(92,143,255,0.10)',
              border: `1px solid ${approved ? 'rgba(34,197,94,0.32)' : 'rgba(92,143,255,0.28)'}`,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <span style={{ width: 9, height: 9, borderRadius: '50%', background: approved ? TEASER_PALETTE.emerald : TEASER_PALETTE.brandBright }} />
              <span style={{ fontFamily: KITE_THEME.fontSans, fontSize: 17, fontWeight: 500, color: '#e2e8f0' }}>
                {approved ? 'Approved remotely from Kite Mobile' : 'Approval pushed to Kite Studio +1 VPS'}
              </span>
            </div>
            <span style={{ fontFamily: KITE_THEME.fontMono, fontSize: 15, fontWeight: 600, color: approved ? '#4ade80' : '#93c5fd' }}>38ms</span>
          </div>
        </div>
      </div>

      {/* Luminous Sync Trajectory Arc */}
      <svg viewBox="0 0 1920 1080" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none', zIndex: 18 }}>
        <path
          d="M 782 470 Q 925 344 1068 476"
          fill="none"
          stroke={approved ? TEASER_PALETTE.emerald : TEASER_PALETTE.brandBright}
          strokeWidth="4.5"
          strokeLinecap="round"
          strokeDasharray="4 15"
          strokeDashoffset={-localFrame * 7}
          opacity={0.86}
        />
        {outPacketT > 0.02 && outPacketT < 0.98 ? <circle cx={sendDot.x} cy={sendDot.y} r="11" fill={TEASER_PALETTE.brandBright} /> : null}
        {backPacketT > 0.02 && backPacketT < 0.98 ? <circle cx={returnDot.x} cy={returnDot.y} r="12" fill={TEASER_PALETTE.emerald} /> : null}
      </svg>

      {/* Floating 38ms Sync Pill cleanly above Arc Apex */}
      <div
        style={{
          position: 'absolute',
          left: 836,
          top: 320,
          padding: '8px 18px',
          borderRadius: 999,
          background: 'rgba(13, 18, 30, 0.94)',
          border: `1.5px solid ${approved ? TEASER_PALETTE.emerald : TEASER_PALETTE.brandBright}`,
          color: approved ? '#4ade80' : '#93c5fd',
          fontFamily: KITE_THEME.fontMono,
          fontSize: 17,
          fontWeight: 600,
          boxShadow: '0 14px 32px rgba(0,0,0,0.72)',
          zIndex: 22,
        }}
      >
        {approved ? '38ms · Synced ✓' : '38ms · Live Sync'}
      </div>

      {/* Right-Front Machined Titanium Flagship Android Frame (Kite Mobile v0.7.3 Liquid Glass V2-A) */}
      <div
        style={{
          position: 'absolute',
          left: 1068,
          top: 204,
          transform: `perspective(1600px) translate3d(0, ${phoneY.toFixed(1)}px, 0) rotateY(${phoneRotY.toFixed(2)}deg) rotateX(${phoneRotX.toFixed(2)}deg)`,
          zIndex: 26,
        }}
      >
        <div
          style={{
            width: phoneW,
            height: phoneH,
            borderRadius: 44,
            padding: 3,
            background: 'linear-gradient(145deg, rgba(226, 232, 240, 0.38) 0%, rgba(148, 163, 184, 0.14) 38%, rgba(30, 41, 59, 0.48) 75%, rgba(226, 192, 134, 0.22) 100%)',
            boxShadow: '0 46px 110px -24px rgba(0, 0, 0, 0.94), 0 14px 34px -12px rgba(0, 0, 0, 0.84)',
            boxSizing: 'border-box',
          }}
        >
          <div style={{ width: '100%', height: '100%', borderRadius: 40, padding: 7, background: '#080a10', boxShadow: 'inset 0 1px 1px rgba(255, 255, 255, 0.18)', boxSizing: 'border-box' }}>
            <div style={{ position: 'relative', width: '100%', height: '100%', borderRadius: 34, overflow: 'hidden', backgroundColor: '#0c1528', display: 'flex', flexDirection: 'column' }}>
              {/* V2-A Deep Sapphire-to-Midnight CanvasGlow Gradient + Alpine Glass Backdrop */}
              <Img src={staticFile('brand/mobile-backdrop.jpg')} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover', opacity: 0.56 }} />
              <div style={{ position: 'absolute', inset: 0, background: 'linear-gradient(180deg, rgba(26, 46, 86, 0.58) 0%, rgba(16, 28, 56, 0.72) 45%, rgba(8, 13, 25, 0.90) 100%)' }} />
              <div style={{ position: 'absolute', inset: 0, background: 'radial-gradient(ellipse 92% 36% at 50% 0%, rgba(92, 143, 255, 0.26) 0%, rgba(92, 143, 255, 0) 70%)' }} />

              {/* Android Status Bar + Center Punch-Hole Camera */}
              <div style={{ position: 'relative', zIndex: 20, height: 34, padding: '0 22px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexShrink: 0 }}>
                <span style={{ fontFamily: MOBILE_FONT.sans, fontSize: 12, fontWeight: 600, color: MOBILE_COLORS.textPrimary, fontVariantNumeric: 'tabular-nums' }}>9:17</span>
                <div style={{ position: 'absolute', left: '50%', top: 11, width: 12, height: 12, marginLeft: -6, borderRadius: MOBILE_RADII.pill, backgroundColor: '#050608', border: '1px solid rgba(255, 255, 255, 0.10)' }} />
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span style={{ fontFamily: MOBILE_FONT.sans, fontSize: 10, fontWeight: 600, color: MOBILE_COLORS.textPrimary }}>5G</span>
                  <svg width={13} height={11} viewBox="0 0 16 12" fill="none">
                    <rect x={1} y={7} width={2.3} height={4} rx={0.7} fill={MOBILE_COLORS.textPrimary} />
                    <rect x={5} y={5} width={2.3} height={6} rx={0.7} fill={MOBILE_COLORS.textPrimary} />
                    <rect x={9} y={3} width={2.3} height={8} rx={0.7} fill={MOBILE_COLORS.textPrimary} />
                    <rect x={13} y={1} width={2.3} height={10} rx={0.7} fill={MOBILE_COLORS.textPrimary} />
                  </svg>
                  <div style={{ width: 18, height: 9.5, borderRadius: 2.5, border: '1.2px solid rgba(243,244,246,0.78)', padding: 1.2, boxSizing: 'border-box' }}>
                    <div style={{ width: '88%', height: '100%', borderRadius: 1, backgroundColor: MOBILE_COLORS.textPrimary }} />
                  </div>
                </div>
              </div>

              {/* Native Stack Viewport */}
              <div style={{ position: 'relative', zIndex: 10, flex: 1, minHeight: 0, overflow: 'hidden' }}>
                {threadsOpacity > 0.005 ? (
                  <div style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', opacity: threadsOpacity, transform: `translate3d(${threadsShiftX.toFixed(2)}px, 0, 0)` }}>
                    <TeaserMobileThreadsView localFrame={localFrame} rowScale={rowScale} rowTapP={rowTapP} rowTapOpacity={rowTapOpacity} />
                  </div>
                ) : null}

                {stackPush > 0.002 ? (
                  <div style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', backgroundColor: 'rgba(9, 14, 26, 0.34)', transform: `translate3d(${detailShiftX.toFixed(2)}px, 0, 0)`, boxShadow: stackPush < 0.99 ? '-18px 0 36px rgba(0,0,0,0.65)' : 'none' }}>
                    <TeaserMobileDetailView
                      approvalOpacity={approvalOpacity}
                      approvalMaxH={approvalMaxH}
                      resolvedOpacity={resolvedOpacity}
                      resolvedY={resolvedY}
                      allowBtnScale={allowBtnScale}
                      allowTapP={allowTapP}
                      allowTapOpacity={allowTapOpacity}
                    />
                  </div>
                ) : null}
              </div>

              <div style={{ position: 'relative', zIndex: 20, height: 15, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                <div style={{ width: 104, height: 3.5, borderRadius: MOBILE_RADII.pill, backgroundColor: 'rgba(243,244,246,0.34)' }} />
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Studio 3D `Jelly Squad · Blueberry Pop` cheering on far right (`alert -> happy` hop @ native 60fps!) */}
      <div
        style={{
          position: 'absolute',
          right: 42,
          top: 448,
          transform: `translate3d(${botX.toFixed(1)}px, ${(-Math.sin(resolveProgress * Math.PI) * 18).toFixed(1)}px, 0)`,
          zIndex: 28,
        }}
      >
        <Studio3DSprite
          packId="studio3d-jelly"
          archetype="coordinator"
          emotion={approved ? 'happy' : 'alert'}
          tier="hero"
          size={360}
          fps={60}
        />
      </div>
    </div>
  );
};
