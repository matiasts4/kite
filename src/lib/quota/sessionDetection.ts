import { type DetectedCliAccount, type CredentialStatusItem } from '../ipc';
import { translate } from '../i18n';
import { settingsRuntimeMessages } from '../i18n/messages/settingsRuntime';
import {
  getSettingsConfigurableProviderIds,
  matchesProviderAlias,
} from '../providers/providerRegistry';
import { normalizeTerminalEngine, type ActiveAgentTerminal } from '../terminalRegistry';
import { type ProviderQuotaStatus } from './types';
import { getProviderConnectionMeta } from './connectionMethods';

export interface ProviderDetectedSession {
  providerId: string;
  hasSession: boolean;
  sessionType:
    | 'terminal_agent'
    | 'cli_authenticated'
    | 'api_key_vault'
    | 'api_key_env'
    | 'cli_installed'
    | 'quota_active'
    | 'none';
  statusLabel: string;
  statusTone: 'ok' | 'warn' | 'idle';
  email?: string;
  accountLabel?: string;
  planName?: string;
  terminalTitle?: string;
  binaryPath?: string;
  configPath?: string;
  details?: string;
}

export function matchEngineToProvider(engine: string, providerId: string): boolean {
  if (!engine || !providerId) return false;
  return matchesProviderAlias(normalizeTerminalEngine(engine), providerId);
}

function extractQuotaPlanName(quota?: ProviderQuotaStatus): string | undefined {
  const meta = quota?.metadata;
  if (!meta) return undefined;
  const candidate = meta.planType ?? meta.planName ?? meta.plan ?? meta.tier;
  if (typeof candidate !== 'string') return undefined;
  const trimmed = candidate.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function resolveProviderDetectedSession(
  providerId: string,
  cliAccounts: DetectedCliAccount[] = [],
  terminals: ActiveAgentTerminal[] = [],
  quota?: ProviderQuotaStatus,
  credentials: CredentialStatusItem[] = []
): ProviderDetectedSession {
  // Find matching CLI account strictly for this provider (no cross-contamination)
  const cli = cliAccounts.find((a) => a.provider === providerId);
  const liveQuotaPlan = extractQuotaPlanName(quota);

  // 1. Terminal Agent: Active live process running in terminal pane
  const activeTerm = terminals.find(
    (t) => matchEngineToProvider(t.engine, providerId) && t.state !== 'exited'
  );
  if (activeTerm) {
    const fallbackEmail =
      cli?.email || (quota?.metadata?.email ? String(quota.metadata.email) : undefined);
    const fallbackPlan = liveQuotaPlan || cli?.planName;
    const fallbackAccountLabel =
      cli?.accountLabel || (quota?.metadata?.userName ? String(quota.metadata.userName) : undefined);

    return {
      providerId,
      hasSession: true,
      sessionType: 'terminal_agent',
      statusLabel: translate(settingsRuntimeMessages, 'sessionStatusTerminalAgent'),
      statusTone: 'ok',
      email: fallbackEmail,
      accountLabel: fallbackAccountLabel,
      planName: fallbackPlan,
      terminalTitle: activeTerm.who || activeTerm.title,
      details: translate(settingsRuntimeMessages, 'sessionDetailTerminalActive', {
        title: activeTerm.title,
      }),
    };
  }

  // 2. Local CLI Account (tokens/oauth files in OS credential manager or local configs)
  if (cli && cli.authState === 'authenticated') {
    return {
      providerId,
      hasSession: true,
      sessionType: 'cli_authenticated',
      statusLabel: translate(settingsRuntimeMessages, 'sessionStatusCliDetected'),
      statusTone: 'ok',
      email: cli.email,
      accountLabel: cli.accountLabel,
      planName: liveQuotaPlan || cli.planName,
      binaryPath: cli.binaryPath,
      configPath: cli.configPath,
      details: cli.details || translate(settingsRuntimeMessages, 'sessionDetailCliLocalActive'),
    };
  }

  // 3. Vault API Key or Environment Variable
  const meta = getProviderConnectionMeta(providerId);
  const credKey = meta?.apiKeyProviderKey ?? providerId;
  const cred = credentials.find(
    (c) => c.provider === credKey || c.provider === providerId
  );
  if (cred && cred.isConfigured) {
    return {
      providerId,
      hasSession: true,
      sessionType: cred.source === 'vault' ? 'api_key_vault' : 'api_key_env',
      statusLabel: translate(
        settingsRuntimeMessages,
        cred.source === 'vault' ? 'sessionStatusVaultKey' : 'sessionStatusEnvKey'
      ),
      statusTone: 'ok',
      email: cred.preview
        ? `API Key (${cred.preview})`
        : translate(settingsRuntimeMessages, 'sessionApiKeyConfigured'),
      planName: translate(settingsRuntimeMessages, 'sessionPlanDirectVault'),
      details:
        cred.source === 'vault'
          ? translate(settingsRuntimeMessages, 'sessionDetailVaultSaved')
          : translate(settingsRuntimeMessages, 'sessionDetailEnvDetected', {
              envVar: meta?.envVars?.[0] || 'ENV',
            }),
    };
  }

  // 4. Quota Status: Live network verified quota or verified connection
  if (quota?.isAuth) {
    return {
      providerId,
      hasSession: true,
      sessionType: 'quota_active',
      statusLabel: translate(settingsRuntimeMessages, 'sessionStatusQuotaActive'),
      statusTone: 'ok',
      email: quota.metadata?.email ? String(quota.metadata.email) : undefined,
      planName: liveQuotaPlan,
      details: translate(settingsRuntimeMessages, 'sessionDetailQuotaVerified'),
    };
  }

  // 5. Installed CLI binary (unauthenticated)
  if (cli && cli.authState === 'unauthenticated') {
    return {
      providerId,
      hasSession: false,
      sessionType: 'cli_installed',
      statusLabel: translate(settingsRuntimeMessages, 'sessionStatusCliInstalled'),
      statusTone: 'warn',
      binaryPath: cli.binaryPath,
      configPath: cli.configPath,
      details: cli.details || translate(settingsRuntimeMessages, 'sessionDetailCliNeedsLogin'),
    };
  }

  // 6. Default: No session or install detected
  return {
    providerId,
    hasSession: false,
    sessionType: 'none',
    statusLabel: translate(settingsRuntimeMessages, 'sessionStatusNotInstalled'),
    statusTone: 'idle',
    details: translate(settingsRuntimeMessages, 'sessionDetailNoneDetected'),
  };
}

export function detectAllProviderSessions(
  cliAccounts: DetectedCliAccount[] = [],
  terminals: ActiveAgentTerminal[] = [],
  quotas: Record<string, ProviderQuotaStatus> = {},
  credentials: CredentialStatusItem[] = []
): Record<string, ProviderDetectedSession> {
  const result: Record<string, ProviderDetectedSession> = {};
  for (const id of getSettingsConfigurableProviderIds()) {
    result[id] = resolveProviderDetectedSession(
      id,
      cliAccounts,
      terminals,
      quotas[id],
      credentials
    );
  }
  return result;
}

export function getAutoEnableSuggestedProviders(
  detectedSessions: Record<string, ProviderDetectedSession>
): string[] {
  return Object.values(detectedSessions)
    .filter((s) => s.hasSession)
    .map((s) => s.providerId);
}
