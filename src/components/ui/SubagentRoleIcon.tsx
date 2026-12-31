import React from 'react';
import {
  Bot,
  Bug,
  Code2,
  Compass,
  Globe,
  Search,
  ShieldCheck,
  Waypoints,
  type LucideIcon,
} from 'lucide-react';
import {
  resolvePackCharacter,
  resolvePackPixelState,
  type PackPixelState,
} from '../../lib/packCharacters';
import {
  getPackPixelSpriteDataUri,
  mapKiteArchetypeToPixel,
} from '../../lib/pack/packPixelPack';
import {
  getBakedCharacterEntry,
  isBakedPixelCharacterPreset,
} from '../pixelfx/PixelFxCharacterStage';
import {
  resolveSubagentVisualMode,
  type SubagentCanonicalStatus,
  type SubagentLucideIconName,
  type SubagentVisualScope,
} from '../../lib/subagentIdentity/subagentPresentation';
import { BrandLogo } from './BrandLogo';
import { usePackPixelPreset } from './PackCharacterAvatar';
import { useCharacterPackRegistryVersion } from '../../lib/pack/characterPackRegistry';
import { isStudio3DCharacterPack } from '../../lib/pack/studio3dCharacterPacks';
import { useStudio3DPrefs } from '../agent-presence/studio3d/studio3dPrefs';
import { Studio3DPackActor } from './Studio3DPackActor';
import './agent-indicators.css';

export type AgentRoleKind =
  | 'browser'
  | 'explore'
  | 'review'
  | 'architect'
  | 'debug'
  | 'code'
  | 'orchestrator'
  | 'bot';

const ROLE_LUCIDE_ICONS: Readonly<Record<SubagentLucideIconName, LucideIcon>> = {
  Globe,
  Search,
  ShieldCheck,
  Compass,
  Bug,
  Code2,
  Waypoints,
  Bot,
};

function mapCanonicalStatusClass(status: SubagentCanonicalStatus): string {
  switch (status) {
    case 'running':
      return 'subagent-role-icon--running';
    case 'waiting_approval':
    case 'waiting_input':
      return 'subagent-role-icon--waiting';
    case 'completed':
      return 'subagent-role-icon--completed';
    case 'failed':
      return 'subagent-role-icon--failed';
    case 'stopped':
      return 'subagent-role-icon--killed';
  }
}

const ROLE_MATCHERS: Array<{ kind: AgentRoleKind; keywords: string[] }> = [
  {
    kind: 'browser',
    keywords: ['browser', 'web', 'playwright', 'cdp', 'chrome', 'dom'],
  },
  {
    kind: 'explore',
    keywords: ['explore', 'research', 'scout', 'search', 'finder', 'lookup', 'discover'],
  },
  {
    kind: 'review',
    keywords: ['review', 'audit', 'verify', 'verifier', 'judge', 'security', 'qa', 'guard', 'aegis'],
  },
  {
    kind: 'architect',
    keywords: ['architect', 'plan', 'planner', 'design', 'spec', 'schema', 'orion'],
  },
  {
    kind: 'debug',
    keywords: ['debug', 'debugger', 'trace', 'fix', 'root-cause', 'sherlock', 'diagnos'],
  },
  {
    kind: 'code',
    keywords: ['code', 'coder', 'implement', 'backend', 'frontend', 'systems', 'build', 'nova', 'atlas'],
  },
  {
    kind: 'orchestrator',
    keywords: ['swarm', 'coordinator', 'orchestrat', 'lead', 'release', 'hermes', 'dispatch'],
  },
];

/** Classifies an agent or subagent into a semantic role icon category using role, typeName, id, or name. */
export function resolveAgentRoleKind(input: {
  typeName?: string | null;
  role?: string | null;
  id?: string | null;
  name?: string | null;
}): AgentRoleKind {
  const haystack = [input.typeName, input.role, input.id, input.name]
    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    .join(' ')
    .toLowerCase();

  if (!haystack) return 'bot';
  for (const matcher of ROLE_MATCHERS) {
    if (matcher.keywords.some((kw) => haystack.includes(kw))) {
      return matcher.kind;
    }
  }
  return 'bot';
}

function resolveRolePixelState(status?: string | null): PackPixelState {
  const normalized = (status ?? '').trim().toLowerCase();
  if (!normalized) return 'working';
  if (normalized === 'blocked' || normalized === 'needsinput' || normalized === 'pendingapproval') {
    return 'needs_you';
  }
  if (normalized === 'cancelled') {
    return 'retired';
  }
  return resolvePackPixelState(status);
}

export interface SubagentRoleIconProps {
  typeName?: string | null;
  role?: string | null;
  id?: string | null;
  name?: string | null;
  status?: string | null;
  provider?: string | null;
  model?: string | null;
  scope?: SubagentVisualScope | null;
  hasPendingApproval?: boolean;
  hasPendingUserInput?: boolean;
  isSwarmMember?: boolean;
  debugSurface?: boolean;
  debugOptInPack?: boolean;
  size?: number;
  variant?: 'plain' | 'badge';
  className?: string;
}

/**
 * Identity avatar for subagents, swarms, and autonomous agents.
 * - Individual subagents (`scope="subagent"`, default) render a normalized provider logo
 *   (falling back to a semantic Lucide role icon) inside a semantic status ring + optional corner dot.
 * - Swarms (`scope="swarm"`), autonomous agents (`scope="autonomous-agent"`), and explicit
 *   debug opt-ins preserve Character Pack pixel sprites.
 */
export const SubagentRoleIcon: React.FC<SubagentRoleIconProps> = ({
  typeName,
  role,
  id,
  name,
  status,
  provider,
  model,
  scope,
  hasPendingApproval = false,
  hasPendingUserInput = false,
  isSwarmMember = false,
  debugSurface = false,
  debugOptInPack = false,
  size = 20,
  variant = 'plain',
  className = '',
}) => {
  const [pixelPreset] = usePackPixelPreset();
  const studio3dEnabled = useStudio3DPrefs().qualityMode !== 'off';
  useCharacterPackRegistryVersion();

  const resolved = resolveSubagentVisualMode({
    scope,
    provider,
    model,
    typeName,
    role,
    id,
    name,
    status,
    hasPendingApproval,
    hasPendingUserInput,
    isSwarmMember,
    debugSurface,
    debugOptInPack,
  });
  const kind = resolved.roleKind;
  const { statusDescriptor } = resolved;
  const statusClass = mapCanonicalStatusClass(statusDescriptor.status);
  const ringModifier = statusDescriptor.classNameModifier;

  const variantClass =
    variant === 'badge'
      ? ` subagent-role-icon--badge subagent-role-icon--kind-${kind}`
      : '';

  const badgePx = Math.max(24, Math.min(36, Math.round(size * 1.4)));
  const framePx = variant === 'badge' ? badgePx : size;
  const glyphPx =
    variant === 'badge'
      ? Math.max(12, Math.round(badgePx * 0.56))
      : Math.max(12, Math.round(size * 0.78));
  const dotPx = Math.max(5, Math.min(8, Math.round(framePx * 0.26)));

  const ringBorderStyle: React.CSSProperties['borderStyle'] =
    statusDescriptor.ringStyle === 'dashed'
      ? 'dashed'
      : statusDescriptor.ringStyle === 'none'
        ? 'none'
        : 'solid';

  const statusRingStyle: React.CSSProperties = {
    position: 'relative',
    width: `${framePx}px`,
    height: `${framePx}px`,
    borderRadius: 'var(--vl-radius-sm)',
    borderWidth: statusDescriptor.ringStyle === 'none' ? 0 : '1px',
    borderStyle: ringBorderStyle,
    borderColor: `var(${statusDescriptor.ringColorToken})`,
    boxSizing: 'border-box',
    overflow: 'visible',
    ...(variant === 'badge'
      ? ({ '--role-badge-size': `${badgePx}px` } as React.CSSProperties)
      : {}),
  };

  if (resolved.mode !== 'pack') {
    const RoleIcon = ROLE_LUCIDE_ICONS[resolved.lucideIconName];
    return (
      <span
        aria-hidden="true"
        data-testid="subagent-role-icon"
        data-role-kind={kind}
        data-visual-mode={resolved.mode}
        data-visual-scope={resolved.scope}
        data-status-ring={statusDescriptor.status}
        data-ring-style={statusDescriptor.ringStyle}
        data-brand-engine={resolved.brandEngine ?? undefined}
        style={statusRingStyle}
        className={`subagent-role-icon${variantClass} ${statusClass} ${ringModifier}${className ? ` ${className}` : ''}`}
      >
        {resolved.mode === 'provider' && resolved.brandEngine ? (
          <BrandLogo engine={resolved.brandEngine} size={glyphPx} />
        ) : (
          <RoleIcon size={glyphPx} strokeWidth={1.75} aria-hidden="true" />
        )}
        {statusDescriptor.showCornerDot ? (
          <span
            aria-hidden="true"
            data-testid="subagent-status-dot"
            data-status-dot={statusDescriptor.status}
            data-pulse={statusDescriptor.cornerDotPulse ? 'true' : 'false'}
            style={{
              position: 'absolute',
              right: '-2px',
              bottom: '-2px',
              width: `${dotPx}px`,
              height: `${dotPx}px`,
              borderRadius: 'var(--pill-radius)',
              background: `var(${statusDescriptor.dotColorToken})`,
              boxShadow: '0 0 0 1px var(--pane)',
              pointerEvents: 'none',
            }}
          />
        ) : null}
      </span>
    );
  }

  const isCoordinator =
    kind === 'orchestrator' ||
    (name ?? '').trim().replace(/^@/, '').toLowerCase() === 'coordinator';
  const packChar = resolvePackCharacter({
    name: name ?? id,
    role,
    typeName,
    isCoordinator,
  });
  const pixelArchetype = mapKiteArchetypeToPixel(packChar.id, isCoordinator);
  const pixelState = resolveRolePixelState(status);
  const effectivePreset =
    !studio3dEnabled && isStudio3DCharacterPack(pixelPreset) ? 'pack' : pixelPreset;
  const isStudio3D = isStudio3DCharacterPack(effectivePreset);
  const useBakedStrip = !isStudio3D && isBakedPixelCharacterPreset(effectivePreset);
  const v2Entry = useBakedStrip
    ? getBakedCharacterEntry(effectivePreset, pixelArchetype, pixelState)
    : null;
  const spriteUri =
    isStudio3D || useBakedStrip
      ? ''
      : getPackPixelSpriteDataUri(pixelArchetype, pixelState, effectivePreset);
  const spritePx =
    variant === 'badge'
      ? Math.max(22, badgePx - 2)
      : Math.max(22, Math.round(size * 1.35));
  const engineAttr = isStudio3D
    ? 'studio3d'
    : effectivePreset === 'prowl'
      ? 'pixelfx-prowl'
      : useBakedStrip
        ? 'v2-sculpted'
        : 'preset-svg';
  const renderAttr = isStudio3D ? 'studio3d' : 'pixel';

  return (
    <span
      aria-hidden="true"
      data-testid="subagent-role-icon"
      data-role-kind={kind}
      data-visual-mode="pack"
      data-visual-scope={resolved.scope}
      data-status-ring={statusDescriptor.status}
      data-pack-render={renderAttr}
      data-pack-engine={engineAttr}
      data-pack-pixel-archetype={pixelArchetype}
      data-pack-pixel-state={pixelState}
      data-pack-preset={effectivePreset}
      style={
        variant === 'badge'
          ? ({ '--role-badge-size': `${badgePx}px` } as React.CSSProperties)
          : undefined
      }
      className={`subagent-role-icon${variantClass} ${statusClass} ${ringModifier}${className ? ` ${className}` : ''}`}
    >
      {isStudio3D ? (
        <Studio3DPackActor
          presetId={effectivePreset}
          archetype={pixelArchetype}
          pixelState={pixelState}
          size={spritePx}
          mode="snapshot"
          className="subagent-role-icon__studio3d"
        />
      ) : v2Entry ? (
        <span
          className={`subagent-role-icon__v2-crop${effectivePreset === 'prowl' ? ' subagent-role-icon__v2-crop--prowl' : ''}`}
          style={
            {
              '--role-icon-size': `${spritePx}px`,
              '--px-frames': v2Entry.frames,
            } as React.CSSProperties
          }
        >
          <img
            src={v2Entry.src}
            width={v2Entry.width * v2Entry.frames}
            height={v2Entry.height}
            alt=""
            decoding="async"
            draggable={false}
            className="subagent-role-icon__v2-strip"
          />
        </span>
      ) : (
        <img
          src={spriteUri}
          width={spritePx}
          height={spritePx}
          alt=""
          decoding="async"
          draggable={false}
          className="subagent-role-icon__pixel"
        />
      )}
    </span>
  );
};
