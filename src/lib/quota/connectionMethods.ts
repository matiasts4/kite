import { openExternalLink } from '../terminalLinkNav';
import {
  saveProviderCredential,
  deleteProviderCredential,
  getProviderCredentials,
  type CredentialStatusItem,
} from '../ipc';
import { saveOperatorConfig } from '../operator/operatorConfig';
import { getProviderDescriptor } from '../providers/providerRegistry';
import { getAppLocale, translate } from '../i18n/core';
import { rightDockChromeMessages } from '../i18n/messages/rightDockChrome';
import type { rightDockChromeEn } from '../i18n/messages/rightDockChrome.en';

export interface ProviderConnectionMethodMeta {
  providerId: string;
  name: string;
  vendor: string;
  cliCommand?: string;
  cliInstallCommand?: string;
  cliDocUrl?: string;
  apiKeyProviderKey: string;
  apiKeyPlaceholder: string;
  apiKeyHelp: string;
  envVars: string[];
  portalUrl: string;
  portalLabel: string;
  supportsCli: boolean;
  supportsApiKey: boolean;
}

type RightDockChromeKey = keyof typeof rightDockChromeEn;

function resolveLocalizedApiKeyHelp(providerId: string, fallback: string): string {
  const key = `providerApiKeyHelp_${providerId}` as RightDockChromeKey;
  const dict = rightDockChromeMessages[getAppLocale()] ?? rightDockChromeMessages.en;
  if (key in dict) {
    return translate(rightDockChromeMessages, key);
  }
  return fallback;
}

export function getProviderConnectionMeta(providerId: string): ProviderConnectionMethodMeta | null {
  const desc = getProviderDescriptor(providerId);
  if (!desc) return null;
  const supportsCli =
    desc.authModes.includes('cli_oauth') ||
    desc.authModes.includes('local_rpc') ||
    Boolean(desc.cliLoginCmd);
  const supportsApiKey = desc.authModes.includes('api_key');
  const fallbackHelp = desc.defaultSourceHint
    ? `${desc.displayName} (${desc.defaultSourceHint})`
    : desc.displayName;

  return {
    providerId: desc.id,
    name: desc.displayName,
    vendor: desc.vendor,
    cliCommand: desc.cliLoginCmd ?? undefined,
    cliInstallCommand: desc.cliInstallCmd ?? undefined,
    cliDocUrl: desc.cliDocUrl ?? undefined,
    apiKeyProviderKey: desc.credentialKey || desc.id,
    apiKeyPlaceholder: desc.apiKeyPlaceholder ?? 'sk-...',
    apiKeyHelp: resolveLocalizedApiKeyHelp(desc.id, fallbackHelp),
    envVars: desc.envVars,
    portalUrl: desc.portalUrl ?? '',
    portalLabel: desc.portalLabel ?? desc.vendor,
    supportsCli,
    supportsApiKey,
  };
}

export function openProviderPortal(providerId: string): boolean {
  const meta = getProviderConnectionMeta(providerId);
  if (!meta?.portalUrl) return false;
  openExternalLink(meta.portalUrl);
  return true;
}

export function spawnProviderLoginTerminal(providerId: string): boolean {
  if (typeof window === 'undefined') return false;
  const meta = getProviderConnectionMeta(providerId);
  if (!meta?.cliCommand) return false;

  void navigator.clipboard?.writeText(meta.cliCommand).catch(() => {});
  window.dispatchEvent(new CustomEvent('kite:navigate-mode', { detail: 'code' }));
  return true;
}

export async function saveVaultApiKey(providerId: string, apiKey: string): Promise<boolean> {
  const meta = getProviderConnectionMeta(providerId);
  const targetKey = meta?.apiKeyProviderKey ?? providerId;
  const trimmed = apiKey.trim();
  const res = await saveProviderCredential(targetKey, trimmed);
  if (res.success && typeof window !== 'undefined') {
    if (targetKey === 'grok') {
      saveOperatorConfig({ grokApiKey: trimmed });
    } else if (targetKey === 'opencode') {
      saveOperatorConfig({ opencodeApiKey: trimmed });
    } else if (targetKey === 'vercel') {
      saveOperatorConfig({ vercelApiKey: trimmed });
    } else if (targetKey === 'cloudflare') {
      saveOperatorConfig({ cloudflareApiToken: trimmed });
    }
  }
  return res.success;
}

export async function removeVaultApiKey(providerId: string): Promise<boolean> {
  const meta = getProviderConnectionMeta(providerId);
  const targetKey = meta?.apiKeyProviderKey ?? providerId;
  const res = await deleteProviderCredential(targetKey);
  if (res.success && typeof window !== 'undefined') {
    if (targetKey === 'grok') {
      saveOperatorConfig({ grokApiKey: '' });
    } else if (targetKey === 'opencode') {
      saveOperatorConfig({ opencodeApiKey: '' });
    } else if (targetKey === 'vercel') {
      saveOperatorConfig({ vercelApiKey: '' });
    } else if (targetKey === 'cloudflare') {
      saveOperatorConfig({ cloudflareApiToken: '' });
    }
  }
  return res.success;
}

export async function fetchVaultCredentials(): Promise<Record<string, CredentialStatusItem>> {
  const res = await getProviderCredentials();
  const map: Record<string, CredentialStatusItem> = {};
  if (res.success && res.credentials) {
    for (const item of res.credentials) {
      map[item.provider] = item;
    }
  }
  return map;
}
