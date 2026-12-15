import { invokeCommand, isTauriEnvironment } from './core';

export type ProviderCategory = 'cli_agent' | 'api_inference' | 'speech_media' | 'infra';
export type ProviderAuthMode = 'cli_oauth' | 'api_key' | 'local_rpc';

export interface ProviderCapabilities {
  quota: boolean;
  multiAccountVault: boolean;
  argosInference: boolean;
  mcpHost: boolean;
}

export interface ProviderDescriptor {
  id: string;
  aliases: string[];
  displayName: string;
  shortLabel: string;
  vendor: string;
  category: ProviderCategory;
  authModes: ProviderAuthMode[];
  credentialKey: string;
  envVars: string[];
  cliBinary?: string | null;
  cliLoginCmd?: string | null;
  cliInstallCmd?: string | null;
  cliDocUrl?: string | null;
  portalUrl?: string | null;
  portalLabel?: string | null;
  apiKeyPlaceholder?: string | null;
  defaultSourceHint?: string | null;
  logoAsset: string;
  mcpEngineKey?: string | null;
  isAuxiliary: boolean;
  capabilities: ProviderCapabilities;
}

export async function listProviderDescriptors(): Promise<ProviderDescriptor[]> {
  if (!isTauriEnvironment()) return [];
  try {
    const res = await invokeCommand<ProviderDescriptor[]>('list_provider_descriptors');
    return Array.isArray(res) ? res : [];
  } catch (err) {
    console.warn('[IPC] listProviderDescriptors failed:', err);
    return [];
  }
}
