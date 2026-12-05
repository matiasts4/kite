import { invokeCommand } from './core';

export const NATIVE_SWARM_SIDECAR_ID = 'swarm/swarm_board';

export interface ThreadNativeSwarmInfo {
  ok: boolean;
  threadId: string;
  provider?: string | null;
  providerSessionId?: string | null;
  hasNativeSwarm: boolean;
  sidecarId: string;
}

export interface OpenNativeSwarmConversationParams {
  conversationId: string;
  parentThreadId?: string | null;
  workspaceId?: string | null;
}

export interface OpenNativeSwarmConversationResult {
  ok: boolean;
  threadId?: string;
  existing?: boolean;
  memberName?: string | null;
  error?: string;
}

export function isNativeSwarmSidecar(sidecarId?: string | null): boolean {
  const normalized = sidecarId?.trim().toLowerCase();
  return (
    normalized === 'swarm/swarm_board' ||
    normalized === 'swarm:swarm_board' ||
    normalized === 'swarm_board'
  );
}

export async function getThreadNativeSwarmInfo(
  threadId: string,
): Promise<ThreadNativeSwarmInfo> {
  return invokeCommand<ThreadNativeSwarmInfo>('chat_get_thread_native_swarm_info', {
    threadId,
  });
}

export async function openNativeSwarmConversation(
  params: OpenNativeSwarmConversationParams,
): Promise<OpenNativeSwarmConversationResult> {
  return invokeCommand<OpenNativeSwarmConversationResult>(
    'chat_open_native_swarm_conversation',
    {
      conversationId: params.conversationId,
      parentThreadId: params.parentThreadId ?? undefined,
      workspaceId: params.workspaceId ?? undefined,
    },
  );
}

/**
 * Reads Kite's active CSS tokens from the DOM and maps them onto the
 * CSS custom property contract expected by the `swarm_board` sidecar.
 */
export function buildSidecarThemeCssVariables(
  root?: HTMLElement | null,
): Record<string, string> {
  const docEl = typeof document !== 'undefined' ? document.documentElement : null;
  const target =
    root ??
    (typeof document !== 'undefined' ? document.body || docEl : null);
  const computed =
    target && typeof window !== 'undefined' && typeof window.getComputedStyle === 'function'
      ? window.getComputedStyle(target)
      : null;
  const rootComputed =
    docEl && docEl !== target && typeof window !== 'undefined' && typeof window.getComputedStyle === 'function'
      ? window.getComputedStyle(docEl)
      : null;

  const isLight =
    root?.getAttribute('data-theme') === 'light' ||
    docEl?.getAttribute('data-theme') === 'light' ||
    root?.classList.contains('light') ||
    docEl?.classList.contains('light') ||
    false;

  const readToken = (...names: string[]): string | null => {
    for (const name of names) {
      const val =
        computed?.getPropertyValue(name).trim() ||
        rootComputed?.getPropertyValue(name).trim() ||
        root?.style.getPropertyValue(name).trim() ||
        docEl?.style.getPropertyValue(name).trim() ||
        '';
      if (val) return val;
    }
    return null;
  };

  const background =
    readToken('--background', '--vl-surface-canvas', '--pane') ??
    (isLight ? '#e5e5e5' : '#0a0a0a');
  const foreground =
    readToken('--text-primary', '--vl-primary-ink') ??
    (isLight ? '#0a0a0a' : '#fafafa');
  const card =
    readToken('--glass-elevated-bg', '--vl-surface-raised', '--composer', '--pane') ??
    (isLight ? '#ffffff' : '#18181b');
  const popover =
    readToken('--glass-overlay-bg', '--vl-surface-overlay', '--menu-plate', '--pane') ??
    (isLight ? '#ffffff' : '#1c1c1f');
  const primary =
    readToken('--accent', '--accent-fill') ??
    (isLight ? '#1d4ed8' : '#5c8fff');
  const primaryForeground =
    readToken('--accent-on-fill', '--accent-ink') ?? '#ffffff';
  const secondary =
    readToken('--control-fill', '--block-fill') ??
    (isLight ? 'rgba(0, 0, 0, 0.05)' : 'rgba(255, 255, 255, 0.07)');
  const muted =
    readToken('--block-fill', '--chip-fill') ??
    (isLight ? 'rgba(0, 0, 0, 0.04)' : 'rgba(255, 255, 255, 0.04)');
  const mutedForeground =
    readToken('--text-secondary', '--text-faint') ??
    (isLight ? '#525252' : '#a1a1a1');
  const accent =
    readToken('--hover-fill', '--selected-fill', '--accent-tint') ??
    (isLight ? 'rgba(0, 0, 0, 0.06)' : 'rgba(255, 255, 255, 0.08)');
  const destructive =
    readToken('--status-failed', '--danger-ink') ??
    (isLight ? '#e40014' : '#ff6568');
  const border =
    readToken('--vl-stroke', '--block-stroke', '--separator') ??
    (isLight ? 'rgba(0, 0, 0, 0.12)' : 'rgba(255, 255, 255, 0.12)');
  const input =
    readToken('--control-stroke', '--vl-stroke', '--block-stroke') ??
    (isLight ? 'rgba(0, 0, 0, 0.16)' : 'rgba(255, 255, 255, 0.14)');
  const ring =
    readToken('--vl-focus', '--accent') ??
    (isLight ? '#1d4ed8' : '#5c8fff');
  const fontFamily =
    readToken('--font-sans') ??
    '"Geist Variable", "Geist", -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif';
  const fontMono =
    readToken('--font-mono') ??
    '"Cascadia Mono", "Cascadia Code", ui-monospace, "SFMono-Regular", Consolas, monospace';

  return {
    '--background': background,
    '--foreground': foreground,
    '--card': card,
    '--card-foreground': foreground,
    '--popover': popover,
    '--popover-foreground': foreground,
    '--primary': primary,
    '--primary-foreground': primaryForeground,
    '--secondary': secondary,
    '--secondary-foreground': foreground,
    '--muted': muted,
    '--muted-foreground': mutedForeground,
    '--accent': accent,
    '--accent-foreground': foreground,
    '--destructive': destructive,
    '--border': border,
    '--input': input,
    '--ring': ring,
    '--font-family': fontFamily,
    '--font-mono': fontMono,
  };
}

/**
 * Safely converts a `file://` URI (Windows `file:///C:/...` or POSIX `file:///home/...`)
 * into a local filesystem path, rejecting non-`file:` schemes and invalid paths.
 */
export function fileUriToLocalPath(uri: string): string | null {
  if (typeof uri !== 'string') return null;
  const trimmed = uri.trim();
  if (!/^file:\/\//i.test(trimmed)) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'file:') return null;
  if (parsed.hostname && parsed.hostname.toLowerCase() !== 'localhost') {
    return null;
  }

  let decoded: string;
  try {
    decoded = decodeURIComponent(parsed.pathname);
  } catch {
    return null;
  }

  if (!decoded || decoded === '/' || decoded.includes('\0')) {
    return null;
  }

  // Windows drive paths arrive from WHATWG URL as `/C:/...`
  if (/^\/[A-Za-z]:(?:\/|$)/.test(decoded)) {
    const winPath = decoded.slice(1);
    return winPath.length > 2 ? winPath : null;
  }

  return decoded;
}
