import React from 'react';
import { SquareTerminalIcon } from '../../code/codeIcons';
import { getAppLocale, translate, type AppLocale } from '../../../lib/i18n';
import {
  browserMarketplacePanelsMessages,
  type BrowserMarketplacePanelsMessageKey,
} from '../../../lib/i18n/messages/browserMarketplacePanels';

export type EngineInstallSupport = 'auto' | 'manual' | 'unavailable';

export interface EngineMeta {
  displayName: string;
  vendor: string | null;
  installHint?: string;
  installSupport?: EngineInstallSupport;
  logoVariant:
    | { file: string }
    | { onDark: string; onLight: string }
    | null;
  supportsChat: boolean;
}

export const ENGINE_METADATA: Record<string, EngineMeta> = {
  'claude-code': {
    displayName: 'Claude Code',
    vendor: 'Anthropic',
    installHint: 'irm https://claude.ai/install.ps1 | iex',
    installSupport: 'auto',
    logoVariant: { file: 'agent-claude' },
    supportsChat: true,
  },
  codex: {
    displayName: 'Codex',
    vendor: 'OpenAI',
    installHint: 'irm https://chatgpt.com/codex/install.ps1 | iex',
    installSupport: 'auto',
    logoVariant: { onDark: 'agent-codex-onDark', onLight: 'agent-codex-onLight' },
    supportsChat: true,
  },
  cursor: {
    displayName: 'Cursor Agent',
    vendor: 'Cursor',
    installHint: 'irm https://cursor.com/install?win32=true | iex',
    installSupport: 'auto',
    logoVariant: { onDark: 'agent-cursor-onDark', onLight: 'agent-cursor-onLight' },
    supportsChat: true,
  },
  gemini: {
    displayName: 'Gemini CLI',
    vendor: 'Google',
    installHint: 'npm install -g @google/gemini-cli',
    installSupport: 'auto',
    logoVariant: { onDark: 'agent-gemini-onDark', onLight: 'agent-gemini-onLight' },
    supportsChat: true,
  },
  'github-copilot': {
    displayName: 'GitHub Copilot',
    vendor: 'GitHub',
    installHint: 'winget install --id GitHub.Copilot --exact --accept-source-agreements --accept-package-agreements',
    installSupport: 'auto',
    logoVariant: { onDark: 'agent-copilot-onDark', onLight: 'agent-copilot-onLight' },
    supportsChat: true,
  },
  droid: {
    displayName: 'Droid',
    vendor: 'Factory',
    installHint: 'irm https://app.factory.ai/cli/windows | iex',
    installSupport: 'auto',
    logoVariant: { onDark: 'agent-droid-onDark', onLight: 'agent-droid-onLight' },
    supportsChat: true,
  },
  'open-code': {
    displayName: 'OpenCode',
    vendor: 'OpenCode',
    installHint: 'npm install -g opencode-ai',
    installSupport: 'auto',
    logoVariant: { onDark: 'agent-opencode-onDark', onLight: 'agent-opencode-onLight' },
    supportsChat: true,
  },
  opencode2: {
    displayName: 'OpenCode ACP',
    vendor: 'OpenCode',
    installHint: 'Install opencode-ai and configure an opencode2 binary on PATH.',
    installSupport: 'manual',
    logoVariant: { onDark: 'agent-opencode-onDark', onLight: 'agent-opencode-onLight' },
    supportsChat: true,
  },
  'deep-seek': {
    displayName: 'DeepSeek Harness',
    vendor: 'DeepSeek',
    installHint: 'DeepSeek has not shipped an official CLI yet.',
    installSupport: 'unavailable',
    logoVariant: { file: 'agent-deepseek' },
    supportsChat: false,
  },
  grok: {
    displayName: 'Grok Build',
    vendor: 'xAI',
    installHint: 'irm https://x.ai/cli/install.ps1 | iex',
    installSupport: 'auto',
    logoVariant: { onDark: 'agent-grok-onDark', onLight: 'agent-grok-onLight' },
    supportsChat: true,
  },
  kimi: {
    displayName: 'Kimi Code',
    vendor: 'Moonshot AI',
    installHint: 'irm https://code.kimi.com/kimi-code/install.ps1 | iex',
    installSupport: 'auto',
    logoVariant: { onDark: 'agent-kimi-onDark', onLight: 'agent-kimi-onLight' },
    supportsChat: true,
  },
  kiro: {
    displayName: 'Kiro',
    vendor: 'Amazon',
    installHint: 'Install Kiro CLI from kiro.dev/docs/cli and ensure kiro-cli is on PATH.',
    installSupport: 'manual',
    logoVariant: { file: 'agent-kiro' },
    supportsChat: true,
  },
  cline: {
    displayName: 'Cline',
    vendor: 'Cline',
    installHint: 'npm install -g cline',
    installSupport: 'auto',
    logoVariant: { onDark: 'agent-cline-onDark', onLight: 'agent-cline-onLight' },
    supportsChat: true,
  },
  goose: {
    displayName: 'Goose',
    vendor: 'Block',
    installHint: 'Install Goose CLI from block.github.io/goose/docs/getting-started/installation.',
    installSupport: 'manual',
    logoVariant: { onDark: 'agent-goose-onDark', onLight: 'agent-goose-onLight' },
    supportsChat: true,
  },
  'qwen-code': {
    displayName: 'Qwen Code',
    vendor: 'Alibaba',
    installHint: 'npm install -g @qwen-code/qwen-code',
    installSupport: 'auto',
    logoVariant: { onDark: 'agent-qwen-code-onDark', onLight: 'agent-qwen-code-onLight' },
    supportsChat: true,
  },
  hermes: {
    displayName: 'Hermes',
    vendor: 'Nous Research',
    installHint: 'pip install hermes-agent',
    installSupport: 'manual',
    logoVariant: { onDark: 'agent-hermes-onDark', onLight: 'agent-hermes-onLight' },
    supportsChat: true,
  },
  aug: {
    displayName: 'Augment',
    vendor: 'Augment Code',
    installHint: 'npm install -g @augmentcode/auggie',
    installSupport: 'auto',
    logoVariant: { onDark: 'agent-aug-onDark', onLight: 'agent-aug-onLight' },
    supportsChat: true,
  },
  devin: {
    displayName: 'Devin',
    vendor: 'Cognition',
    installHint: 'Install Devin CLI from docs.devin.ai and ensure devin is on PATH.',
    installSupport: 'manual',
    logoVariant: { file: 'agent-devin' },
    supportsChat: true,
  },
  omp: {
    displayName: 'Oh My Pi',
    vendor: 'Oh My Pi',
    installHint: 'npm install -g @oh-my-pi/pi-coding-agent',
    installSupport: 'auto',
    logoVariant: { file: 'agent-omp' },
    supportsChat: true,
  },
  kilo: {
    displayName: 'Kilo Code',
    vendor: 'Kilo',
    installHint: 'npm install -g @kilocode/cli',
    installSupport: 'auto',
    logoVariant: { onDark: 'agent-kilo-onDark', onLight: 'agent-kilo-onLight' },
    supportsChat: true,
  },
  'mimo-code': {
    displayName: 'MiMo Code',
    vendor: 'Xiaomi',
    installHint: 'Install MiMo Code CLI from Xiaomi docs and ensure mimo is on PATH.',
    installSupport: 'manual',
    logoVariant: { onDark: 'agent-mimo-code-onDark', onLight: 'agent-mimo-code-onLight' },
    supportsChat: true,
  },
  codebuddy: {
    displayName: 'CodeBuddy',
    vendor: 'Tencent',
    installHint: 'npm install -g @tencent-ai/codebuddy-code',
    installSupport: 'auto',
    logoVariant: { file: 'agent-codebuddy' },
    supportsChat: true,
  },
  pi: {
    displayName: 'Pi',
    vendor: 'Pi',
    installHint: 'npm install -g @mariozechner/pi-coding-agent',
    installSupport: 'auto',
    logoVariant: { onDark: 'agent-pi-onDark', onLight: 'agent-pi-onLight' },
    supportsChat: true,
  },
  amp: {
    displayName: 'Amp',
    vendor: 'Sourcegraph',
    installHint: 'irm https://ampcode.com/install.ps1 | iex',
    installSupport: 'auto',
    logoVariant: { file: 'agent-amp' },
    supportsChat: false,
  },
  antigravity: {
    displayName: 'Antigravity',
    vendor: 'Google',
    installHint: 'irm https://antigravity.google/cli/install.ps1 | iex',
    installSupport: 'auto',
    logoVariant: { file: 'agent-antigravity' },
    supportsChat: true,
  },
  'gentle-shell': {
    displayName: 'Gentle Shell',
    vendor: 'Gentle AI',
    installHint: 'npm install -g gentle-pi',
    installSupport: 'auto',
    logoVariant: { file: 'agent-gentle-shell' },
    supportsChat: false,
  },
  gentle: {
    displayName: 'Gentle Shell',
    vendor: 'Gentle AI',
    installHint: 'npm install -g gentle-pi',
    installSupport: 'auto',
    logoVariant: { file: 'agent-gentle-shell' },
    supportsChat: false,
  },
  gentleshell: {
    displayName: 'Gentle Shell',
    vendor: 'Gentle AI',
    installHint: 'npm install -g gentle-pi',
    installSupport: 'auto',
    logoVariant: { file: 'agent-gentle-shell' },
    supportsChat: false,
  },
  aider: {
    displayName: 'Aider',
    vendor: 'Aider',
    installHint: 'irm https://aider.chat/install.ps1 | iex',
    installSupport: 'auto',
    logoVariant: { onDark: 'agent-aider-onDark', onLight: 'agent-aider-onLight' },
    supportsChat: false,
  },
  muse: {
    displayName: 'Muse Code',
    vendor: 'Meta',
    installHint: 'No native Windows installer',
    installSupport: 'unavailable',
    logoVariant: { file: 'agent-muse' },
    supportsChat: false,
  },
  terminal: {
    displayName: 'Terminal',
    vendor: null,
    installHint: undefined,
    installSupport: 'unavailable',
    logoVariant: null,
    supportsChat: false,
  },
  qoder: {
    displayName: 'Qoder',
    vendor: 'Qoder',
    installHint: 'Download Qoder CLI from qoder.com and ensure qodercli is on PATH.',
    installSupport: 'manual',
    logoVariant: { onDark: 'agent-qoder-onDark', onLight: 'agent-qoder-onLight' },
    supportsChat: false,
  },
  qodercli: {
    displayName: 'Qoder CLI',
    vendor: 'Qoder',
    installHint: 'Download Qoder CLI from qoder.com and ensure qodercli is on PATH.',
    installSupport: 'manual',
    logoVariant: { onDark: 'agent-qoder-onDark', onLight: 'agent-qoder-onLight' },
    supportsChat: false,
  },
  claude: {
    displayName: 'Claude Code',
    vendor: 'Anthropic',
    installHint: 'irm https://claude.ai/install.ps1 | iex',
    installSupport: 'auto',
    logoVariant: { file: 'agent-claude' },
    supportsChat: true,
  },
  copilot: {
    displayName: 'GitHub Copilot',
    vendor: 'GitHub',
    installHint: 'winget install --id GitHub.Copilot --exact --accept-source-agreements --accept-package-agreements',
    installSupport: 'auto',
    logoVariant: { onDark: 'agent-copilot-onDark', onLight: 'agent-copilot-onLight' },
    supportsChat: true,
  },
  opencode: {
    displayName: 'OpenCode',
    vendor: 'OpenCode',
    installHint: 'npm install -g opencode-ai',
    installSupport: 'auto',
    logoVariant: { onDark: 'agent-opencode-onDark', onLight: 'agent-opencode-onLight' },
    supportsChat: true,
  },
  deepseek: {
    displayName: 'DeepSeek Harness',
    vendor: 'DeepSeek',
    installHint: 'DeepSeek has not shipped an official CLI yet.',
    installSupport: 'unavailable',
    logoVariant: { file: 'agent-deepseek' },
    supportsChat: false,
  },
};

export const TEAMMATE_ENGINE_IDS = [
  'claude-code',
  'codex',
  'cursor',
  'gemini',
  'github-copilot',
  'droid',
  'open-code',
  'opencode2',
  'deep-seek',
  'grok',
  'kimi',
  'kiro',
  'cline',
  'goose',
  'qwen-code',
  'hermes',
  'aug',
  'devin',
  'omp',
  'kilo',
  'mimo-code',
  'codebuddy',
  'pi',
  'amp',
  'antigravity',
  'gentle-shell',
  'qoder',
  'aider',
  'muse',
] as const;

export function normalizeEngineKey(engine?: string | null): string {
  if (!engine) return '';
  const raw = engine.toLowerCase().trim();
  const aliasMap: Record<string, string> = {
    agy: 'antigravity',
    claude: 'claude-code',
    copilot: 'github-copilot',
    'gemini-cli': 'gemini',
    opencode: 'open-code',
    'open-code-2': 'opencode2',
    'opencode-2': 'opencode2',
    'opencode-acp': 'opencode2',
    'cursor-agent': 'cursor',
    'kimi-code': 'kimi',
    'kiro-cli': 'kiro',
    qwen: 'qwen-code',
    'hermes-agent': 'hermes',
    auggie: 'aug',
    augment: 'aug',
    'oh-my-pi': 'omp',
    kilocode: 'kilo',
    'kilo-code': 'kilo',
    mimo: 'mimo-code',
    mimocode: 'mimo-code',
    'code-buddy': 'codebuddy',
    'pi-cli': 'pi',
    'pi-coding-agent': 'pi',
    qodercli: 'qoder',
    deepseek: 'deep-seek',
    gentle: 'gentle-shell',
    gentleshell: 'gentle-shell',
    'gentle-pi': 'gentle-shell',
  };
  return aliasMap[raw] || raw;
}

const PROSE_INSTALL_HINT_KEYS: Record<string, BrowserMarketplacePanelsMessageKey> = {
  opencode2: 'engineHintOpencode2',
  'deep-seek': 'engineHintDeepseek',
  deepseek: 'engineHintDeepseek',
  kiro: 'engineHintKiro',
  goose: 'engineHintGoose',
  devin: 'engineHintDevin',
  'mimo-code': 'engineHintMimo',
  muse: 'engineHintMuse',
  qoder: 'engineHintQoder',
  qodercli: 'engineHintQoder',
};

export function getEngineDisplayName(
  engine?: string | null,
  locale: AppLocale = getAppLocale(),
): string {
  if (!engine) {
    return translate(browserMarketplacePanelsMessages, 'engineFallbackDisplayName', undefined, locale);
  }
  const raw = engine.toLowerCase().trim();
  const meta = ENGINE_METADATA[raw] || ENGINE_METADATA[normalizeEngineKey(raw)];
  return meta?.displayName || engine;
}

export function getEngineVendor(engine?: string | null): string | null {
  if (!engine) return null;
  const raw = engine.toLowerCase().trim();
  const meta = ENGINE_METADATA[raw] || ENGINE_METADATA[normalizeEngineKey(raw)];
  return meta?.vendor ?? null;
}

export function getEngineInstallHint(
  engine?: string | null,
  locale: AppLocale = getAppLocale(),
): string {
  if (!engine) {
    return translate(browserMarketplacePanelsMessages, 'engineDefaultInstallHint', undefined, locale);
  }
  const raw = engine.toLowerCase().trim();
  const canonical = normalizeEngineKey(raw);
  const proseKey = PROSE_INSTALL_HINT_KEYS[raw] ?? PROSE_INSTALL_HINT_KEYS[canonical];
  if (proseKey) {
    return translate(browserMarketplacePanelsMessages, proseKey, undefined, locale);
  }
  const meta = ENGINE_METADATA[raw] || ENGINE_METADATA[canonical];
  return (
    meta?.installHint ||
    translate(browserMarketplacePanelsMessages, 'engineDefaultInstallHint', undefined, locale)
  );
}

export function getEngineInstallSupport(engine?: string | null): EngineInstallSupport {
  if (!engine) return 'manual';
  const raw = engine.toLowerCase().trim();
  const meta = ENGINE_METADATA[raw] || ENGINE_METADATA[normalizeEngineKey(raw)];
  return meta?.installSupport ?? 'manual';
}

export function getEngineInstallCommand(engine?: string | null): string | null {
  if (!engine) return null;
  const raw = engine.toLowerCase().trim();
  const meta = ENGINE_METADATA[raw] || ENGINE_METADATA[normalizeEngineKey(raw)];
  if (!meta?.installHint) return null;
  const support = meta.installSupport ?? 'manual';
  if (support === 'unavailable') return null;
  const hint = meta.installHint.trim();
  if (
    support === 'auto' ||
    /^(irm\s+|npm\s+install|winget\s+install|pip\s+install)/i.test(hint)
  ) {
    return hint;
  }
  return null;
}

export function supportsAgentChat(engine?: string | null): boolean {
  if (!engine) return false;
  const raw = engine.toLowerCase().trim();
  const meta = ENGINE_METADATA[raw] || ENGINE_METADATA[normalizeEngineKey(raw)];
  return Boolean(meta?.supportsChat);
}

export function isTerminalEngine(engine?: string | null): boolean {
  return !supportsAgentChat(engine);
}

export type BrandLogoVariant =
  | { file: string }
  | { onDark: string; onLight: string };

const EXTRA_BRAND_VARIANTS: Record<string, BrandLogoVariant> = {
  vercel: { onDark: 'plugin-vercel-onDark', onLight: 'plugin-vercel-onLight' },
  cloudflare: { onDark: 'plugin-cloudflare-onDark', onLight: 'plugin-cloudflare-onLight' },
};

export function resolveBrandLogoVariant(engine?: string | null): BrandLogoVariant | null {
  const raw = (engine || '').toLowerCase().trim();
  if (!raw) return null;
  if (raw in EXTRA_BRAND_VARIANTS) {
    return EXTRA_BRAND_VARIANTS[raw];
  }
  const meta = ENGINE_METADATA[raw] || ENGINE_METADATA[normalizeEngineKey(raw)];
  return meta?.logoVariant ?? null;
}

export const BrandLogo: React.FC<{
  engine: string;
  size: number;
  label?: string;
}> = ({ engine, size, label = '' }) => {
  const variant = resolveBrandLogoVariant(engine);
  const style = { '--brand-logo-size': `${size}px` } as React.CSSProperties;

  if (variant === null) {
    return React.createElement(
      'span',
      { 'aria-hidden': 'true', className: 'brand-logo brand-logo--fallback', style },
      React.createElement(SquareTerminalIcon, { size: Math.round(size * 0.92) })
    );
  }

  if ('file' in variant) {
    return React.createElement('img', {
      alt: label,
      className: 'brand-logo',
      height: size,
      src: `/assets/logos/${variant.file}.png`,
      style,
      width: size,
    });
  }

  return React.createElement(
    'span',
    { 'aria-hidden': 'true', className: 'brand-logo-pair', style },
    React.createElement('img', {
      alt: '',
      className: 'brand-logo brand-logo--dark',
      height: size,
      src: `/assets/logos/${variant.onDark}.png`,
      width: size,
    }),
    React.createElement('img', {
      alt: label,
      className: 'brand-logo brand-logo--light',
      height: size,
      src: `/assets/logos/${variant.onLight}.png`,
      width: size,
    })
  );
};
