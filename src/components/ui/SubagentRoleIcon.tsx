import React from 'react';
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
import { usePackPixelPreset } from './PackCharacterAvatar';
import { useCharacterPackRegistryVersion } from '../../lib/pack/characterPackRegistry';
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
  size?: number;
  variant?: 'plain' | 'badge';
  className?: string;
}

/** Pixel Pack role avatar used for specialist agents and subagents across sidebars and cards. */
export const SubagentRoleIcon: React.FC<SubagentRoleIconProps> = ({
  typeName,
  role,
  id,
  name,
  status,
  size = 20,
  variant = 'plain',
  className = '',
}) => {
  const [pixelPreset] = usePackPixelPreset();
  useCharacterPackRegistryVersion();
  const kind = resolveAgentRoleKind({ typeName, role, id, name });
  const normalizedStatus = (status ?? '').trim().toLowerCase();
  const statusClass =
    normalizedStatus === 'running' ||
    normalizedStatus === 'queued' ||
    normalizedStatus === 'pending' ||
    normalizedStatus === 'inprogress'
      ? 'subagent-role-icon--running'
      : normalizedStatus === 'waiting' ||
          normalizedStatus === 'blocked' ||
          normalizedStatus === 'needsinput' ||
          normalizedStatus === 'pendingapproval'
        ? 'subagent-role-icon--waiting'
        : normalizedStatus === 'completed' || normalizedStatus === 'done'
          ? 'subagent-role-icon--completed'
          : normalizedStatus === 'failed' || normalizedStatus === 'error'
            ? 'subagent-role-icon--failed'
            : normalizedStatus === 'killed' || normalizedStatus === 'cancelled'
              ? 'subagent-role-icon--killed'
              : '';

  const variantClass =
    variant === 'badge'
      ? ` subagent-role-icon--badge subagent-role-icon--kind-${kind}`
      : '';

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
  const useBakedStrip = isBakedPixelCharacterPreset(pixelPreset);
  const v2Entry = useBakedStrip
    ? getBakedCharacterEntry(pixelPreset, pixelArchetype, pixelState)
    : null;
  const spriteUri = useBakedStrip
    ? ''
    : getPackPixelSpriteDataUri(pixelArchetype, pixelState, pixelPreset);
  const badgePx = Math.max(24, Math.min(36, Math.round(size * 1.4)));
  const spritePx =
    variant === 'badge'
      ? Math.max(22, badgePx - 2)
      : Math.max(22, Math.round(size * 1.35));
  const engineAttr =
    pixelPreset === 'prowl'
      ? 'pixelfx-prowl'
      : useBakedStrip
        ? 'v2-sculpted'
        : 'preset-svg';

  return (
    <span
      aria-hidden="true"
      data-testid="subagent-role-icon"
      data-role-kind={kind}
      data-pack-render="pixel"
      data-pack-engine={engineAttr}
      data-pack-pixel-archetype={pixelArchetype}
      data-pack-pixel-state={pixelState}
      data-pack-preset={pixelPreset}
      style={
        variant === 'badge'
          ? ({ '--role-badge-size': `${badgePx}px` } as React.CSSProperties)
          : undefined
      }
      className={`subagent-role-icon${variantClass}${statusClass ? ` ${statusClass}` : ''}${className ? ` ${className}` : ''}`}
    >
      {v2Entry ? (
        <span
          className={`subagent-role-icon__v2-crop${pixelPreset === 'prowl' ? ' subagent-role-icon__v2-crop--prowl' : ''}`}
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
