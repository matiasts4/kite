export type Osc8ActionId = 'open_kite_browser' | 'open_system_browser' | 'copy_url';

export interface Osc8ValidationResult {
  safe: boolean;
  normalizedUrl: string | null;
  protocol: string | null;
  reason?: string;
}

export interface Osc8Link {
  url: string;
  normalizedUrl: string | null;
  label: string;
  start: number;
  end: number;
  id?: string;
  params: Record<string, string>;
  safe: boolean;
  protocol: string | null;
  reason?: string;
}

export interface Osc8ActionDescriptor {
  id: Osc8ActionId;
  label: string;
  targetUrl: string;
  primary?: boolean;
}

const ALLOWED_PROTOCOLS = new Set(['http:', 'https:', 'file:']);
const CONTROL_CHAR_REGEX = /[\u0000-\u001f\u007f]/;

// Matches OSC 8 open sequence: ESC ] 8 ; params ; uri (BEL | ESC \)
const OSC8_OPEN_REGEX = /\u001b\]8;([^;\u0007\u001b]*);([^\u0007\u001b]*)(?:\u0007|\u001b\\)/g;

export function parseOsc8Params(rawParams: string): Record<string, string> {
  const params: Record<string, string> = {};
  if (!rawParams) return params;
  for (const part of rawParams.split(':')) {
    if (!part) continue;
    const eqIndex = part.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = part.slice(0, eqIndex).trim();
    const value = part.slice(eqIndex + 1);
    if (key) params[key] = value;
  }
  return params;
}

export function validateOsc8Url(rawUrl: string): Osc8ValidationResult {
  if (typeof rawUrl !== 'string') {
    return { safe: false, normalizedUrl: null, protocol: null, reason: 'URL must be a string' };
  }
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { safe: false, normalizedUrl: null, protocol: null, reason: 'URL is empty' };
  }
  if (CONTROL_CHAR_REGEX.test(rawUrl)) {
    return {
      safe: false,
      normalizedUrl: null,
      protocol: null,
      reason: 'URL contains forbidden control characters',
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { safe: false, normalizedUrl: null, protocol: null, reason: 'Malformed URL' };
  }

  const protocol = parsed.protocol.toLowerCase();
  if (!ALLOWED_PROTOCOLS.has(protocol)) {
    return {
      safe: false,
      normalizedUrl: null,
      protocol,
      reason: `Unsupported or unsafe URL scheme: ${protocol}`,
    };
  }

  return {
    safe: true,
    normalizedUrl: parsed.href,
    protocol,
  };
}

export function parseOsc8Links(rawText: string): Osc8Link[] {
  if (!rawText || !rawText.includes('\u001b]8;')) return [];

  const links: Osc8Link[] = [];
  const regex = new RegExp(OSC8_OPEN_REGEX.source, 'g');
  let activeOpen: {
    start: number;
    contentStart: number;
    url: string;
    params: Record<string, string>;
  } | null = null;

  let match: RegExpExecArray | null;
  while ((match = regex.exec(rawText)) !== null) {
    const rawParams = match[1] ?? '';
    const uri = match[2] ?? '';
    const seqStart = match.index;
    const seqEnd = seqStart + match[0].length;

    if (uri.length === 0) {
      // Closing sequence: ESC ] 8 ; ; ST
      if (activeOpen) {
        const label = rawText.slice(activeOpen.contentStart, seqStart);
        const validation = validateOsc8Url(activeOpen.url);
        links.push({
          url: activeOpen.url,
          normalizedUrl: validation.normalizedUrl,
          label,
          start: activeOpen.start,
          end: seqEnd,
          id: activeOpen.params.id,
          params: activeOpen.params,
          safe: validation.safe,
          protocol: validation.protocol,
          reason: validation.reason,
        });
        activeOpen = null;
      }
      continue;
    }

    // If a new non-empty link starts before closing the previous one, finalize the previous gracefully
    if (activeOpen) {
      const label = rawText.slice(activeOpen.contentStart, seqStart);
      const validation = validateOsc8Url(activeOpen.url);
      links.push({
        url: activeOpen.url,
        normalizedUrl: validation.normalizedUrl,
        label,
        start: activeOpen.start,
        end: seqStart,
        id: activeOpen.params.id,
        params: activeOpen.params,
        safe: validation.safe,
        protocol: validation.protocol,
        reason: validation.reason,
      });
    }

    activeOpen = {
      start: seqStart,
      contentStart: seqEnd,
      url: uri,
      params: parseOsc8Params(rawParams),
    };
  }

  return links;
}

export function getOsc8LinkActions(rawUrl: string): Osc8ActionDescriptor[] {
  const validation = validateOsc8Url(rawUrl);
  if (!validation.safe || !validation.normalizedUrl) return [];

  const targetUrl = validation.normalizedUrl;
  const actions: Osc8ActionDescriptor[] = [];

  if (validation.protocol === 'http:' || validation.protocol === 'https:') {
    actions.push({
      id: 'open_kite_browser',
      label: 'Open in Kite Browser',
      targetUrl,
      primary: true,
    });
    actions.push({
      id: 'open_system_browser',
      label: 'Open in System Browser',
      targetUrl,
    });
  } else {
    actions.push({
      id: 'open_system_browser',
      label: 'Open in System Browser',
      targetUrl,
      primary: true,
    });
  }

  actions.push({
    id: 'copy_url',
    label: 'Copy URL',
    targetUrl,
  });

  return actions;
}

export function stripOsc8Sequences(rawText: string): string {
  if (!rawText || !rawText.includes('\u001b]8;')) return rawText;
  return rawText.replace(OSC8_OPEN_REGEX, '');
}
