import React from 'react';
import {
  Bug,
  Code2,
  Compass,
  Cpu,
  Globe,
  Layers,
  ShieldCheck,
  Waypoints,
} from 'lucide-react';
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

function renderRoleIcon(kind: AgentRoleKind, size: number): React.ReactNode {
  const iconProps = {
    size,
    strokeWidth: 1.65,
    'aria-hidden': true as const,
    focusable: false as const,
  };
  switch (kind) {
    case 'browser':
      return <Globe {...iconProps} />;
    case 'explore':
      return <Compass {...iconProps} />;
    case 'review':
      return <ShieldCheck {...iconProps} />;
    case 'architect':
      return <Layers {...iconProps} />;
    case 'debug':
      return <Bug {...iconProps} />;
    case 'code':
      return <Code2 {...iconProps} />;
    case 'orchestrator':
      return <Waypoints {...iconProps} />;
    case 'bot':
    default:
      return <Cpu {...iconProps} />;
  }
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

/** Crisp role-semantic Lucide icon used for specialist agents and subagents across sidebars and cards. */
export const SubagentRoleIcon: React.FC<SubagentRoleIconProps> = ({
  typeName,
  role,
  id,
  name,
  status,
  size = 14,
  variant = 'plain',
  className = '',
}) => {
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

  return (
    <span
      aria-hidden="true"
      data-testid="subagent-role-icon"
      data-role-kind={kind}
      className={`subagent-role-icon${variantClass}${statusClass ? ` ${statusClass}` : ''}${className ? ` ${className}` : ''}`}
    >
      {renderRoleIcon(kind, size)}
    </span>
  );
};
