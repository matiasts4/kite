import React from 'react';
import { AbsoluteFill } from 'remotion';
import { AgentsBridgeHero } from '../components/AgentsBridgeHero';
import { ArgosVoiceStage } from '../components/ArgosVoiceStage';
import { ObsidianCanvas } from '../components/ObsidianCanvas';
import { SwarmBridgeHero } from '../components/SwarmBridgeHero';
import { KITE_THEME } from '../theme';

/**
 * DesignSystemPreview (`90f` @ 60fps, `1920x1080`)
 *
 * Side-by-side contact-sheet composition rendering all 3 unified editorial bridge cards
 * (`SwarmBridgeHero`, `ArgosVoiceStage`, `AgentsBridgeHero`) on the warm-obsidian stage
 * so visual synchronization (chassis geometry, 1px specular rim, header bar, typography)
 * can be verified in a single mid-frame still (`f=45`).
 */
export const DesignSystemPreview: React.FC = () => {
  return (
    <ObsidianCanvas mood="neutral">
      <AbsoluteFill
        style={{
          padding: '38px 52px',
          boxSizing: 'border-box',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          gap: 24,
        }}
      >
        {/* Top Studio Contact-Sheet Header */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            borderBottom: '1px solid rgba(255, 255, 255, 0.08)',
            paddingBottom: 14,
          }}
        >
          <span
            style={{
              fontFamily: KITE_THEME.fontSans,
              fontSize: 20,
              fontWeight: 600,
              letterSpacing: '-0.02em',
              color: KITE_THEME.textPrimary,
            }}
          >
            Kite Code · Unified Editorial Stage Design System
          </span>
          <span
            style={{
              fontFamily: KITE_THEME.fontMono,
              fontSize: 12,
              fontWeight: 500,
              letterSpacing: '0.1em',
              textTransform: 'uppercase',
              color: KITE_THEME.champagneGold,
            }}
          >
            980×410 CHASSIS · 14PX / 13PX CONCENTRIC · WEIGHTED SPRINGS
          </span>
        </div>

        {/* Balanced 2-Top + 1-Bottom Contact Grid */}
        <div
          style={{
            flex: 1,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 26,
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 36,
              width: '100%',
            }}
          >
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10 }}>
              <span
                style={{
                  fontFamily: KITE_THEME.fontMono,
                  fontSize: 11.5,
                  fontWeight: 600,
                  letterSpacing: '0.14em',
                  color: KITE_THEME.champagneGold,
                }}
              >
                01 · SWARM
              </span>
              <div style={{ zoom: 0.78 }}>
                <SwarmBridgeHero snapFrame={0} sceneFrames={90} kicker="01 · SWARM" />
              </div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10 }}>
              <span
                style={{
                  fontFamily: KITE_THEME.fontMono,
                  fontSize: 11.5,
                  fontWeight: 600,
                  letterSpacing: '0.14em',
                  color: KITE_THEME.opticalCyan,
                }}
              >
                02 · ARGOS VOICE
              </span>
              <div style={{ zoom: 0.78 }}>
                <ArgosVoiceStage
                  phase2Frame={0}
                  phase3Frame={999}
                  sceneFrames={90}
                  kicker="02 · ARGOS VOICE"
                />
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10 }}>
            <span
              style={{
                fontFamily: KITE_THEME.fontMono,
                fontSize: 11.5,
                fontWeight: 600,
                letterSpacing: '0.14em',
                color: KITE_THEME.accent,
              }}
            >
              03 · AGENTS &amp; TOOLS
            </span>
            <div style={{ zoom: 0.78 }}>
              <AgentsBridgeHero snapFrame={0} sceneFrames={90} kicker="03 · AGENTS & TOOLS" />
            </div>
          </div>
        </div>
      </AbsoluteFill>
    </ObsidianCanvas>
  );
};
