import type {
  MobileUpdateStatus,
  RemoteGatewayStatus,
  RemoteRelayStatus,
  RemoteTailscaleStatus,
} from '../../../lib/ipc/remote';
import { translate, type AppLocale } from '../../../lib/i18n';
import { settingsRuntimeMessages } from '../../../lib/i18n/messages/settingsRuntime';

export const DEFAULT_MOBILE_UPDATE: MobileUpdateStatus = {
  available: false,
  feedDir: '',
  versionName: null,
  versionCode: null,
  filename: null,
  sha256: null,
  sizeBytes: null,
  releaseNotes: null,
  publishedAtUnixMs: null,
  downloadPath: '/mobile/app/latest.apk',
};

export const DEFAULT_TAILSCALE_STATUS: RemoteTailscaleStatus = {
  installed: false,
  cliPath: null,
  backendState: 'NotInstalled',
  running: false,
  ipv4: null,
  dnsName: null,
  magicDnsSuffix: null,
  funnelCapable: false,
  configuredMode: 'off',
  activeMode: 'off',
  httpsUrl: null,
  directIpUrl: null,
  approvalUrl: null,
  lastError: null,
};

export const DEFAULT_RELAY_STATUS: RemoteRelayStatus = {
  state: 'disabled',
  hubNodeId: null,
  hubNodeName: null,
  hubBaseUrl: null,
  peerNodeId: null,
  publicRelayUrl: null,
  activeStreams: 0,
  lastError: null,
};

export const DEFAULT_GATEWAY_STATUS: RemoteGatewayStatus = {
  enabled: false,
  running: false,
  port: 17420,
  bindMode: 'lan',
  autoStart: false,
  publicUrl: null,
  tailscaleMode: 'off',
  connectedClients: 0,
  mobileUpdate: DEFAULT_MOBILE_UPDATE,
  relay: DEFAULT_RELAY_STATUS,
};

export function extractErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim()) return err.message;
  if (typeof err === 'string' && err.trim()) return err;
  return fallback;
}

export function formatCountdown(totalSeconds: number): string {
  const clamped = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function formatPlatformLabel(platform: string, locale?: AppLocale): string {
  const normalized = platform.trim().toLowerCase();
  if (normalized === 'android') return 'Android';
  if (normalized === 'ios') return 'iOS';
  if (normalized === 'web') return 'Web';
  return platform || translate(settingsRuntimeMessages, 'remoteDeviceFallback', undefined, locale);
}

export function formatLocaleDateTime(unixMs: number, locale?: AppLocale): string {
  try {
    const tag = locale === 'es' ? 'es-ES' : 'en-US';
    return new Intl.DateTimeFormat(tag, { dateStyle: 'short', timeStyle: 'short' }).format(
      new Date(unixMs)
    );
  } catch (err) {
    console.warn('[RemoteTab] Failed to format timestamp:', err);
    return new Date(unixMs).toLocaleString();
  }
}

export function formatLastSeen(unixMs: number, locale?: AppLocale): string {
  if (!Number.isFinite(unixMs) || unixMs <= 0) {
    return translate(settingsRuntimeMessages, 'remoteJustPaired', undefined, locale);
  }
  return formatLocaleDateTime(unixMs, locale);
}

export function formatPublishedAt(unixMs: number | null | undefined, locale?: AppLocale): string | null {
  if (unixMs == null || !Number.isFinite(unixMs) || unixMs <= 0) return null;
  return formatLocaleDateTime(unixMs, locale);
}

export function formatMemorySyncTimestamp(
  unixTs: number | null | undefined,
  locale?: AppLocale
): string {
  if (unixTs == null || !Number.isFinite(unixTs) || unixTs <= 0) {
    return translate(settingsRuntimeMessages, 'remoteNodesMemorySyncNever', undefined, locale);
  }
  const unixMs = unixTs < 1_000_000_000_000 ? unixTs * 1000 : unixTs;
  return formatLocaleDateTime(unixMs, locale);
}
