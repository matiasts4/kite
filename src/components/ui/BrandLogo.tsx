import React from 'react';
import { TerminalIcon } from '../views/chat/ChatIcons';
import { resolveBrandLogoVariant } from '../views/agents/engineMetadata';

const LOGO_BASE = '/assets/logos';

function logoUrl(file: string) {
  return `${LOGO_BASE}/${file}.png`;
}

export type BrandEngine =
  | 'claude-code'
  | 'claude'
  | 'codex'
  | 'cursor'
  | 'gemini'
  | 'github-copilot'
  | 'copilot'
  | 'droid'
  | 'open-code'
  | 'opencode'
  | 'opencode2'
  | 'deep-seek'
  | 'deepseek'
  | 'grok'
  | 'kimi'
  | 'kiro'
  | 'cline'
  | 'goose'
  | 'qwen-code'
  | 'hermes'
  | 'aug'
  | 'devin'
  | 'omp'
  | 'kilo'
  | 'mimo-code'
  | 'codebuddy'
  | 'pi'
  | 'qoder'
  | 'amp'
  | 'antigravity'
  | 'gentle-shell'
  | 'aider'
  | 'muse'
  | 'vercel'
  | 'cloudflare'
  | 'local'
  | 'terminal';

export interface BrandLogoProps {
  engine?: string;
  alt?: string;
  label?: string;
  size?: number;
  className?: string;
  style?: React.CSSProperties;
}

const LocalDeviceIcon: React.FC<{ size: number }> = ({ size }) => (
  <svg
    aria-hidden="true"
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <rect x="4" y="4" width="16" height="16" rx="2" />
    <rect x="9" y="9" width="6" height="6" />
    <path d="M9 1v3M15 1v3M9 20v3M15 20v3M20 9h3M20 14h3M1 9h3M1 14h3" />
  </svg>
);

export const BrandLogo: React.FC<BrandLogoProps> = ({
  engine = 'antigravity',
  alt = '',
  label = '',
  size = 13,
  className = '',
  style: customStyle,
}) => {
  const effectiveAlt = label || alt;
  const style: React.CSSProperties = {
    '--brand-logo-size': `${size}px`,
    flex: 'none',
    ...customStyle,
  } as React.CSSProperties;
  const normalizedEngine = (engine || 'antigravity').toLowerCase().trim();
  const variant = resolveBrandLogoVariant(normalizedEngine);
  const extraClass = className ? ` ${className}` : '';

  if (variant === null) {
    if (normalizedEngine === 'local') {
      return (
        <span aria-hidden="true" className={`brand-logo brand-logo--fallback${extraClass}`} style={style}>
          <LocalDeviceIcon size={Math.round(size * 0.92)} />
        </span>
      );
    }
    return (
      <span aria-hidden="true" className={`brand-logo brand-logo--fallback${extraClass}`} style={style}>
        <TerminalIcon aria-hidden="true" size={Math.round(size * 0.92)} strokeWidth={1.6} />
      </span>
    );
  }

  if ('file' in variant) {
    return (
      <img
        alt={effectiveAlt}
        className={`brand-logo${extraClass}`}
        height={size}
        width={size}
        src={logoUrl(variant.file)}
        style={style}
      />
    );
  }

  return (
    <span aria-hidden="true" className={`brand-logo-pair${extraClass}`} style={style}>
      <img
        alt=""
        className="brand-logo brand-logo--dark"
        height={size}
        width={size}
        src={logoUrl(variant.onDark)}
      />
      <img
        alt={effectiveAlt}
        className="brand-logo brand-logo--light"
        height={size}
        width={size}
        src={logoUrl(variant.onLight)}
      />
    </span>
  );
};
