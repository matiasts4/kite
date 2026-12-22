export type ProfileKind = 'default' | 'ephemeral' | 'custom';
export type CookieSameSite = 'Strict' | 'Lax' | 'None';

export interface BrowserProfile {
  profileId: string; label: string; kind: ProfileKind;
  persistent: boolean; createdAtMs: number; description?: string;
}

export interface ProfileRegistryState { profiles: BrowserProfile[]; activeProfileId: string; }
export interface WebView2ProfileDescriptor { profileId: string; webView2ProfileName: string | null; incognito: boolean; persistent: boolean; }
export type SlugSanitizeResult = { ok: true; slug: string } | { ok: false; reason: string };

export interface BrowserCookieRecord {
  name: string; value: string; domain: string; path: string;
  httpOnly: boolean; secure: boolean; sameSite?: CookieSameSite; expiresAtSec?: number | null;
}

export interface RedactedCookieRecord extends Omit<BrowserCookieRecord, 'value'> {
  valueRedacted: string; valueLength: number;
}

export interface CookieGetCommandPayload {
  action: 'cookies'; op: 'cookie_get'; profileId: string; domain: string; name?: string;
}

export interface CookieSetCommandPayload {
  action: 'cookies'; op: 'cookie_set'; profileId: string; domain: string; name: string; value: string;
  path: string; secure: boolean; httpOnly: boolean; sameSite: CookieSameSite; expiresAtSec?: number;
}

export interface CookieDeleteCommandPayload {
  action: 'cookies'; op: 'cookie_delete'; profileId: string; domain: string; name?: string; path?: string;
}

export type CookiePayloadResult<T> = { ok: true; payload: T } | { ok: false; reason: string };

export const DEFAULT_PROFILE_ID = 'default';
export const EPHEMERAL_PROFILE_ID = 'ephemeral';
export const MIN_PROFILE_SLUG_LEN = 2;
export const MAX_PROFILE_SLUG_LEN = 48;

const SLUG_ALLOWED_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;
const RESERVED_WINDOWS_NAMES = new Set([
  'con', 'prn', 'aux', 'nul',
  'com1', 'com2', 'com3', 'com4', 'com5', 'com6', 'com7', 'com8', 'com9',
  'lpt1', 'lpt2', 'lpt3', 'lpt4', 'lpt5', 'lpt6', 'lpt7', 'lpt8', 'lpt9',
]);
const DOMAIN_HOSTNAME_RE = /^(?!-)[a-z0-9-]{1,63}(?<!-)(\.(?!-)[a-z0-9-]{1,63}(?<!-))*$/;

export function sanitizeProfileSlug(raw: string): SlugSanitizeResult {
  if (typeof raw !== 'string') return { ok: false, reason: 'Profile slug must be a string.' };
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return { ok: false, reason: 'Profile slug cannot be empty.' };
  if (trimmed.includes('..') || trimmed.includes('/') || trimmed.includes('\\')) {
    return { ok: false, reason: 'Profile slug must not contain path traversal segments.' };
  }
  const normalized = trimmed.replace(/[\s_]+/g, '-').replace(/[^a-z0-9-]/g, '').replace(/-+/g, '-').replace(/^-+|-+$/g, '');
  if (normalized.length < MIN_PROFILE_SLUG_LEN) return { ok: false, reason: `Profile slug must be at least ${MIN_PROFILE_SLUG_LEN} characters.` };
  if (normalized.length > MAX_PROFILE_SLUG_LEN) return { ok: false, reason: `Profile slug must not exceed ${MAX_PROFILE_SLUG_LEN} characters.` };
  if (!SLUG_ALLOWED_RE.test(normalized)) return { ok: false, reason: 'Profile slug contains invalid characters.' };
  if (RESERVED_WINDOWS_NAMES.has(normalized)) return { ok: false, reason: `"${normalized}" is a reserved system name.` };
  return { ok: true, slug: normalized };
}

export function resolveProfileIdFromLegacy(input: { profileId?: string | null; isolated?: boolean }): SlugSanitizeResult {
  if (input.profileId && input.profileId.trim().length > 0) return sanitizeProfileSlug(input.profileId);
  return { ok: true, slug: input.isolated ? EPHEMERAL_PROFILE_ID : DEFAULT_PROFILE_ID };
}

export function createProfileRegistry(createdAtMs = 0): ProfileRegistryState {
  return {
    profiles: [
      { profileId: DEFAULT_PROFILE_ID, label: 'Default', kind: 'default', persistent: true, createdAtMs, description: 'Primary persistent browser profile.' },
      { profileId: EPHEMERAL_PROFILE_ID, label: 'Ephemeral', kind: 'ephemeral', persistent: false, createdAtMs, description: 'In-memory session cleared when closed.' },
    ],
    activeProfileId: DEFAULT_PROFILE_ID,
  };
}

export function registerCustomProfile(
  state: ProfileRegistryState,
  input: { profileId: string; label?: string; description?: string; createdAtMs?: number }
): { ok: true; state: ProfileRegistryState; profile: BrowserProfile } | { ok: false; reason: string } {
  const slugResult = sanitizeProfileSlug(input.profileId);
  if (!slugResult.ok) return slugResult;
  if (state.profiles.some((p) => p.profileId === slugResult.slug)) {
    return { ok: false, reason: `Profile "${slugResult.slug}" already exists.` };
  }
  const profile: BrowserProfile = {
    profileId: slugResult.slug,
    label: (input.label?.trim() || slugResult.slug).slice(0, 48),
    kind: 'custom',
    persistent: true,
    createdAtMs: input.createdAtMs ?? Date.now(),
    description: input.description?.trim().slice(0, 160),
  };
  return { ok: true, profile, state: { ...state, profiles: [...state.profiles, profile] } };
}

export function removeCustomProfile(state: ProfileRegistryState, profileId: string): ProfileRegistryState {
  const target = state.profiles.find((p) => p.profileId === profileId);
  if (!target || target.kind !== 'custom') return state;
  const profiles = state.profiles.filter((p) => p.profileId !== profileId);
  return { profiles, activeProfileId: state.activeProfileId === profileId ? DEFAULT_PROFILE_ID : state.activeProfileId };
}

export function selectActiveProfile(state: ProfileRegistryState, profileId: string): ProfileRegistryState {
  return state.profiles.some((p) => p.profileId === profileId) ? { ...state, activeProfileId: profileId } : state;
}

export function buildWebView2ProfileDescriptor(profile: BrowserProfile): WebView2ProfileDescriptor {
  if (!profile.persistent || profile.kind === 'ephemeral') {
    return { profileId: profile.profileId, webView2ProfileName: null, incognito: true, persistent: false };
  }
  return { profileId: profile.profileId, webView2ProfileName: profile.profileId, incognito: false, persistent: true };
}

export function normalizeCookieDomain(rawDomain: string): SlugSanitizeResult {
  if (typeof rawDomain !== 'string') return { ok: false, reason: 'Cookie domain must be a string.' };
  let candidate = rawDomain.trim().toLowerCase();
  if (!candidate) return { ok: false, reason: 'Cookie domain cannot be empty.' };
  if (candidate.includes('*')) return { ok: false, reason: 'Wildcard cookie domains are not permitted.' };
  if (candidate.includes('://')) {
    try { candidate = new URL(candidate).hostname.toLowerCase(); } catch { return { ok: false, reason: 'Invalid cookie scope URL.' }; }
  }
  if (candidate.startsWith('.')) candidate = candidate.slice(1);
  if (candidate.includes('/') || candidate.includes('?') || candidate.includes('#') || candidate.includes(':')) {
    return { ok: false, reason: 'Cookie domain must be a bare hostname without path or port.' };
  }
  return candidate === 'localhost' || DOMAIN_HOSTNAME_RE.test(candidate)
    ? { ok: true, slug: candidate }
    : { ok: false, reason: `Invalid cookie domain: "${rawDomain}".` };
}

export function domainMatchesScope(cookieDomain: string, targetDomain: string): boolean {
  const cookieNorm = normalizeCookieDomain(cookieDomain);
  const targetNorm = normalizeCookieDomain(targetDomain);
  if (!cookieNorm.ok || !targetNorm.ok) return false;
  return cookieNorm.slug === targetNorm.slug || cookieNorm.slug.endsWith(`.${targetNorm.slug}`);
}

export function filterCookiesByDomain(cookies: readonly BrowserCookieRecord[], targetDomain: string, nameFilter?: string): BrowserCookieRecord[] {
  const normalizedTarget = normalizeCookieDomain(targetDomain);
  if (!normalizedTarget.ok) return [];
  const trimmedName = nameFilter?.trim();
  return cookies.filter((c) => domainMatchesScope(c.domain, normalizedTarget.slug) && (!trimmedName || c.name === trimmedName));
}

export function redactCookieValue(value: string): string {
  return value ? `<redacted:${value.length}>` : '';
}

export function sanitizeCookieForLog(cookie: BrowserCookieRecord): RedactedCookieRecord {
  const { value, ...rest } = cookie;
  return { ...rest, valueRedacted: redactCookieValue(value), valueLength: value.length };
}

export function buildCookieGetPayload(input: { profileId: string; domain: string; name?: string }): CookiePayloadResult<CookieGetCommandPayload> {
  const profile = sanitizeProfileSlug(input.profileId);
  if (!profile.ok) return profile;
  const domain = normalizeCookieDomain(input.domain);
  if (!domain.ok) return domain;
  const payload: CookieGetCommandPayload = { action: 'cookies', op: 'cookie_get', profileId: profile.slug, domain: domain.slug };
  if (input.name?.trim()) payload.name = input.name.trim();
  return { ok: true, payload };
}

export function buildCookieSetPayload(input: {
  profileId: string; domain: string; name: string; value: string;
  path?: string; secure?: boolean; httpOnly?: boolean; sameSite?: CookieSameSite; expiresAtSec?: number;
}): CookiePayloadResult<CookieSetCommandPayload> {
  const profile = sanitizeProfileSlug(input.profileId);
  if (!profile.ok) return profile;
  const domain = normalizeCookieDomain(input.domain);
  if (!domain.ok) return domain;
  const name = input.name.trim();
  if (!name) return { ok: false, reason: 'Cookie name cannot be empty.' };
  const payload: CookieSetCommandPayload = {
    action: 'cookies', op: 'cookie_set', profileId: profile.slug, domain: domain.slug, name, value: input.value,
    path: input.path?.trim().startsWith('/') ? input.path.trim() : '/',
    secure: input.secure ?? true, httpOnly: input.httpOnly ?? true, sameSite: input.sameSite ?? 'Lax',
  };
  if (typeof input.expiresAtSec === 'number' && Number.isFinite(input.expiresAtSec)) payload.expiresAtSec = Math.floor(input.expiresAtSec);
  return { ok: true, payload };
}

export function buildCookieDeletePayload(input: {
  profileId: string; domain: string; name?: string; path?: string;
}): CookiePayloadResult<CookieDeleteCommandPayload> {
  const profile = sanitizeProfileSlug(input.profileId);
  if (!profile.ok) return profile;
  const domain = normalizeCookieDomain(input.domain);
  if (!domain.ok) return domain;
  const payload: CookieDeleteCommandPayload = { action: 'cookies', op: 'cookie_delete', profileId: profile.slug, domain: domain.slug };
  if (input.name?.trim()) payload.name = input.name.trim();
  if (input.path?.trim()) payload.path = input.path.trim().startsWith('/') ? input.path.trim() : `/${input.path.trim()}`;
  return { ok: true, payload };
}
