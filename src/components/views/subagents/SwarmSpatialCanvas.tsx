import React, { useId, useMemo } from 'react';
import type { AppLocale } from '../../../lib/i18n';
import type { PackPixelPresetInput } from '../../../lib/pack/packPixelPack';
import { PACK_CHARACTERS } from '../../../lib/packCharacters';
import type { SwarmMember } from '../../../types';
import { PEDESTAL_ACCENT_HEX } from '../../agent-presence/studio3d/studio3dPedestalBuilder';
import { PackCharacterAvatar, PackPoseFigure } from '../../ui/PackCharacterAvatar';
import { formatCompactSwarmActivity } from './swarmBoardHelpers';
import type { SwarmLivingMember, SwarmLivingModel } from './swarmPackModel';
import {
  buildCenterlinePath,
  packIdentityProps,
  type SwarmSpatialLayout,
} from './swarmSpatialLayout';
import { Studio3DPedestal } from './Studio3DPedestal';
import { SwarmArchiveCapsule } from './SwarmArchiveCapsule';
import './swarm-spatial-canvas.css';

export interface SwarmSpatialCanvasProps {
  model: SwarmLivingModel;
  layout: SwarmSpatialLayout;
  lod: 'full' | 'mid' | 'tiny';
  pixelPreset: PackPixelPresetInput;
  locale: AppLocale;
  prefersReducedMotion: boolean;
  archiveOpen: boolean;
  alphaSubtitle: string;
  alphaTitle: string;
  ariaLabel: string;
  statusLabel: (living: SwarmLivingMember, locale: AppLocale) => string;
  onSelectAlpha: () => void;
  onToggleArchive: () => void;
  onInspectWorker?: (member: SwarmMember) => void;
}

export const SwarmSpatialCanvas: React.FC<SwarmSpatialCanvasProps> = ({
  model,
  layout,
  lod,
  pixelPreset,
  locale,
  prefersReducedMotion,
  archiveOpen,
  alphaSubtitle,
  alphaTitle,
  ariaLabel,
  statusLabel,
  onSelectAlpha,
  onToggleArchive,
  onInspectWorker,
}) => {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const waitMarkerId = `${uid}-spatial-wait-arrow`;

  const waitArrows = useMemo(() => {
    const out: Array<{ id: string; d: string }> = [];
    for (const node of layout.allNodes) {
      if (node.living.status !== 'waiting_on' || !node.living.waitingOn) continue;
      const targetPos = layout.posByMember.get(node.living.waitingOn.toLowerCase());
      if (!targetPos || Math.hypot(targetPos.x - node.x, targetPos.y - node.y) < 16) continue;
      out.push({
        id: `${node.living.key}->${node.living.waitingOn}`,
        d: buildCenterlinePath(node.x, node.y, targetPos.x, targetPos.y, 0.14),
      });
    }
    return out;
  }, [layout]);

  const alphaMeta = PACK_CHARACTERS[layout.alpha.living.archetype];

  return (
    <>
      <svg
        data-testid="swarm-territory-svg"
        className="swarm-territory__svg swarm-spatial-stage__svg"
        viewBox={`0 0 ${layout.worldW} ${layout.worldH}`}
        width={layout.worldW}
        height={layout.worldH}
        aria-label={ariaLabel}
      >
        <defs>
          <marker
            id={waitMarkerId}
            viewBox="0 0 10 10"
            refX="8"
            refY="5"
            markerWidth="5"
            markerHeight="5"
            orient="auto-start-reverse"
          >
            <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" className="swarm-spatial__wait-marker" />
          </marker>
          {layout.filaments.map((fil) => {
            const hex = PEDESTAL_ACCENT_HEX[fil.accent];
            const startOp =
              fil.tier === 'primary'
                ? fil.isActive
                  ? 0.92
                  : 0.64
                : fil.tier === 'secondary'
                  ? 0.34
                  : 0.26;
            const endOp =
              fil.tier === 'primary'
                ? fil.isActive
                  ? 0.68
                  : 0.38
                : fil.tier === 'secondary'
                  ? 0.16
                  : 0.1;
            return (
              <linearGradient
                key={`grad-${fil.id}`}
                id={`${uid}-${fil.id}`}
                gradientUnits="userSpaceOnUse"
                x1={fil.startX}
                y1={fil.startY}
                x2={fil.endX}
                y2={fil.endY}
              >
                <stop offset="0%" stopColor={hex} stopOpacity={startOp} />
                <stop offset="55%" stopColor={hex} stopOpacity={(startOp + endOp) / 2} />
                <stop offset="100%" stopColor={hex} stopOpacity={endOp} />
              </linearGradient>
            );
          })}
        </defs>

        <g className="swarm-spatial__filaments" aria-hidden="true">
          {layout.filaments.map((fil) => {
            const hex = PEDESTAL_ACCENT_HEX[fil.accent];
            const tierClass =
              fil.tier === 'secondary'
                ? ' swarm-spatial__filament-ribbon--secondary'
                : fil.tier === 'archive'
                  ? ' swarm-spatial__filament-ribbon--archive'
                  : '';
            return (
              <g key={fil.id} data-testid={`swarm-filament-${fil.targetKey}`} data-tier={fil.tier}>
                {fil.isActive && (
                  <path
                    d={fil.centerPath}
                    stroke={hex}
                    className="swarm-spatial__filament-glow"
                  />
                )}
                <path
                  d={fil.ribbonPath}
                  fill={`url(#${uid}-${fil.id})`}
                  className={`swarm-spatial__filament-ribbon${tierClass}`}
                />
                {fil.isActive && !prefersReducedMotion && (
                  <circle
                    cx={fil.startX}
                    cy={fil.startY}
                    r={3.2}
                    fill={hex}
                    className="swarm-spatial__filament-pulse-dot"
                    style={
                      {
                        '--filament-dx': `${fil.endX - fil.startX}px`,
                        '--filament-dy': `${fil.endY - fil.startY}px`,
                      } as React.CSSProperties
                    }
                  />
                )}
              </g>
            );
          })}
          {waitArrows.map((arrow) => (
            <path
              key={arrow.id}
              d={arrow.d}
              className="swarm-spatial__wait-arrow"
              markerEnd={`url(#${waitMarkerId})`}
            />
          ))}
        </g>
      </svg>

      <div className="swarm-spatial__nodes-layer">
        {/* Alpha Flagship Three.js 3D Sculpted Command Dais */}
        <button
          type="button"
          data-testid="swarm-alpha-dais"
          data-accent={layout.alpha.accent}
          className="swarm-alpha-dais"
          style={{
            left: layout.alpha.x,
            top: layout.alpha.y,
          }}
          aria-label={alphaTitle}
          title={`Alpha (@coordinator) · ${alphaMeta.name} (${statusLabel(layout.alpha.living, locale)})`}
          onClick={(e) => {
            e.stopPropagation();
            onSelectAlpha();
          }}
        >
          <span
            className="swarm-alpha-dais__platform-wrap"
            data-testid="swarm-territory-member-coordinator"
            style={{
              width: layout.alpha.daisW,
              height: layout.alpha.daisH,
            }}
          >
            <span className="swarm-alpha-dais__ambient" aria-hidden="true" />
            <Studio3DPedestal
              kind="alpha"
              accent={layout.alpha.accent}
              active={layout.alpha.isActive}
              width={layout.alpha.daisW}
            />
            <span className="swarm-alpha-dais__actor">
              {lod !== 'tiny' ? (
                <PackPoseFigure
                  {...packIdentityProps(layout.alpha.living)}
                  variant="floating"
                  animated={
                    layout.alpha.living.status === 'working' ||
                    layout.alpha.living.status === 'needs_you' ||
                    layout.alpha.living.status === 'issue'
                  }
                  pixelPreset={pixelPreset}
                  size="stage"
                  rigSize={layout.alpha.rigSize}
                />
              ) : (
                <PackCharacterAvatar
                  {...packIdentityProps(layout.alpha.living)}
                  pixelPreset={pixelPreset}
                  size="md"
                  showStateDot
                />
              )}
            </span>
          </span>
          {lod !== 'tiny' && (
            <span className="swarm-alpha-dais__nameplate">
              <span className="swarm-alpha-dais__name-row">
                <span
                  className={`swarm-pedestal__dot swarm-pedestal__dot--${layout.alpha.living.status}`}
                  aria-hidden="true"
                />
                <span>Alpha</span>
              </span>
              {alphaSubtitle && (
                <span className="swarm-alpha-dais__subtitle">{alphaSubtitle}</span>
              )}
            </span>
          )}
        </button>

        {/* Subagent Three.js 3D Sculpted Ceramic Coaster Pedestals */}
        {layout.allNodes.map((node) => {
          const { living, tier, accent, x, y, pedestalW, pedestalH, rigSize } = node;
          const charMeta = PACK_CHARACTERS[living.archetype];
          const isActive =
            living.status === 'working' ||
            living.status === 'needs_you' ||
            living.status === 'issue';
          const showMicroBubble =
            lod === 'full' &&
            tier === 'primary' &&
            Boolean(living.nowLine) &&
            (living.status === 'working' || model.latestBeam?.from === living.key);
          const bubbleText = showMicroBubble ? formatCompactSwarmActivity(living.nowLine) : '';

          return (
            <button
              key={living.key}
              type="button"
              data-testid={`swarm-territory-member-${living.key}`}
              data-accent={accent}
              data-tier={tier}
              className={`swarm-pedestal swarm-pedestal--${tier} swarm-pedestal--${living.status}`}
              style={{ left: x, top: y }}
              title={`@${living.rawName} · ${charMeta.name} (${statusLabel(living, locale)})`}
              onClick={(e) => {
                e.stopPropagation();
                onInspectWorker?.(living.member);
              }}
            >
              <span
                className="swarm-pedestal__surface"
                data-testid={`swarm-pedestal-${living.key}`}
                style={{
                  width: pedestalW,
                  height: pedestalH,
                }}
              >
                {isActive && (
                  <span
                    className={`swarm-pedestal__halo${!prefersReducedMotion ? ' swarm-pedestal__halo--active' : ''}`}
                    aria-hidden="true"
                  />
                )}
                <Studio3DPedestal
                  kind={tier}
                  accent={accent}
                  active={isActive}
                  width={pedestalW}
                />
                <span
                  className={`swarm-pedestal__actor${lod === 'tiny' ? ' swarm-pedestal__actor--tiny' : ''}`}
                >
                  {lod !== 'tiny' ? (
                    <PackPoseFigure
                      {...packIdentityProps(living)}
                      variant="floating"
                      animated={isActive}
                      pixelPreset={pixelPreset}
                      size="stage"
                      rigSize={rigSize}
                    />
                  ) : (
                    <PackCharacterAvatar
                      {...packIdentityProps(living)}
                      pixelPreset={pixelPreset}
                      size="sm"
                      showStateDot
                    />
                  )}
                </span>
              </span>

              {lod !== 'tiny' && (
                <span className="swarm-pedestal__label">
                  <span className="swarm-pedestal__name-pill">
                    <span
                      className={`swarm-pedestal__dot swarm-pedestal__dot--${living.status}`}
                      aria-hidden="true"
                    />
                    <span className="swarm-pedestal__name-text">@{living.rawName}</span>
                  </span>
                  {bubbleText && (
                    <span
                      className="swarm-pedestal__bubble"
                      data-testid={`swarm-territory-bubble-${living.key}`}
                    >
                      {bubbleText}
                    </span>
                  )}
                </span>
              )}
            </button>
          );
        })}

        {/* Translucent Smoked Glass Domed Archive Capsule */}
        {layout.archive && (
          <SwarmArchiveCapsule
            members={layout.archive.members}
            x={layout.archive.x}
            y={layout.archive.y}
            width={layout.archive.width}
            height={layout.archive.height}
            isExpanded={archiveOpen}
            pixelPreset={pixelPreset}
            locale={locale}
            onToggle={onToggleArchive}
          />
        )}
      </div>
    </>
  );
};
