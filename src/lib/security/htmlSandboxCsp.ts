import type { McpAppCspDto } from '../ipc/pluginRuntime';

/** Curated HTTPS origins permitted when a `prototype` block opts into `allowExternalAssets`. */
export const PROTOTYPE_EXTERNAL_ASSET_ORIGINS = [
  'https://cdn.tailwindcss.com',
  'https://fonts.googleapis.com',
  'https://fonts.gstatic.com',
  'https://lh3.googleusercontent.com',
  'https://images.unsplash.com',
] as const;

/** Validates and normalizes a bare origin (`scheme://host[:port]`) with no path, query, hash, or credentials. */
export function sanitizeBareOrigin(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || /[\s*;,'"<>\\]/.test(trimmed)) return null;
  const sep = trimmed.indexOf('://');
  if (sep <= 0) return null;
  const scheme = trimmed.slice(0, sep).toLowerCase();
  if (scheme !== 'http' && scheme !== 'https' && scheme !== 'ws' && scheme !== 'wss') {
    return null;
  }
  const rest = trimmed.slice(sep + 3);
  if (!rest || /[/?#@]/.test(rest)) return null;
  try {
    const parsed = new URL(`${scheme}://${rest}`);
    if (
      parsed.pathname !== '/' ||
      parsed.search ||
      parsed.hash ||
      parsed.username ||
      parsed.password
    ) {
      return null;
    }
    return `${scheme}://${parsed.host.toLowerCase()}`;
  } catch {
    return null;
  }
}

/** Deduplicates and sanitizes an array of raw origin strings into canonical bare origins. */
export function sanitizeOriginArray(list: string[] | undefined): string[] {
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of list) {
    if (typeof item !== 'string') continue;
    const clean = sanitizeBareOrigin(item);
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

/** Escapes special HTML attribute characters for safe meta tag injection. */
function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** Injects a prebuilt `<meta http-equiv="Content-Security-Policy">` tag into an HTML document. */
function injectPolicyMetaTag(html: string, policy: string): string {
  const metaTag = `<meta http-equiv="Content-Security-Policy" content="${escapeHtmlAttr(policy)}">`;

  const headMatch = /<head(?:\s[^>]*)?>/i.exec(html);
  if (headMatch) {
    const insertAt = headMatch.index + headMatch[0].length;
    return `${html.slice(0, insertAt)}${metaTag}${html.slice(insertAt)}`;
  }

  const htmlMatch = /<html(?:\s[^>]*)?>/i.exec(html);
  if (htmlMatch) {
    const insertAt = htmlMatch.index + htmlMatch[0].length;
    return `${html.slice(0, insertAt)}<head>${metaTag}</head>${html.slice(insertAt)}`;
  }

  const doctypeMatch = /^\s*<!doctype\s+[^>]*>/i.exec(html);
  if (doctypeMatch) {
    const insertAt = doctypeMatch[0].length;
    return `${html.slice(0, insertAt)}<head>${metaTag}</head>${html.slice(insertAt)}`;
  }

  return `<head>${metaTag}</head>${html}`;
}

/** Builds a strict CSP policy string for sandboxed MCP App iframes. */
export function buildMcpAppCspPolicy(csp?: McpAppCspDto | null): string {
  const connect = sanitizeOriginArray(csp?.connectDomains);
  const resources = sanitizeOriginArray(csp?.resourceDomains);
  const frames = sanitizeOriginArray(csp?.frameDomains);
  const baseUri = sanitizeOriginArray(csp?.baseUriDomains);

  const resourceTail = resources.length > 0 ? ` ${resources.join(' ')}` : '';
  const directives = [
    "default-src 'none'",
    `script-src 'unsafe-inline'${resourceTail}`,
    `style-src 'unsafe-inline'${resourceTail}`,
    `img-src data: blob:${resourceTail}`,
    `font-src data:${resourceTail}`,
    `media-src data: blob:${resourceTail}`,
    `connect-src ${connect.length > 0 ? connect.join(' ') : "'none'"}`,
    `frame-src ${frames.length > 0 ? frames.join(' ') : "'none'"}`,
    `base-uri ${baseUri.length > 0 ? baseUri.join(' ') : "'none'"}`,
    "object-src 'none'",
    "form-action 'none'",
  ];
  return directives.join('; ');
}

/** Injects a strict MCP App CSP `<meta>` tag into raw HTML. */
export function injectCspMetaIntoHtml(html: string, csp?: McpAppCspDto | null): string {
  return injectPolicyMetaTag(html, buildMcpAppCspPolicy(csp));
}

/** Builds a strict CSP policy string for sandboxed `ShowPrototypeBlock` previews. */
export function buildPrototypeCspPolicy(allowExternalAssets = false): string {
  const externalTail = allowExternalAssets
    ? ` ${PROTOTYPE_EXTERNAL_ASSET_ORIGINS.join(' ')}`
    : '';
  const directives = [
    "default-src 'none'",
    `script-src 'unsafe-inline'${externalTail}`,
    `style-src 'unsafe-inline'${externalTail}`,
    `img-src data: blob:${externalTail}`,
    `font-src data:${externalTail}`,
    'media-src data: blob:',
    "connect-src 'none'",
    "frame-src 'none'",
    "base-uri 'none'",
    "object-src 'none'",
    "form-action 'none'",
  ];
  return directives.join('; ');
}

/**
 * Strips any existing `<meta http-equiv="Content-Security-Policy">` or `<base>` tags
 * from untrusted HTML so it cannot weaken CSP or hijack relative URL resolution.
 */
function stripUntrustedSecurityTags(html: string): string {
  return html
    .replace(
      /<meta\b[^>]*\bhttp-equiv\s*=\s*(?:"content-security-policy"|'content-security-policy'|content-security-policy)[^>]*>/gi,
      ''
    )
    .replace(/<base\b[^>]*>/gi, '');
}

/**
 * Sanitizes untrusted prototype HTML by stripping existing CSP/<base> tags and
 * injecting a hardened `<meta http-equiv="Content-Security-Policy">` directive.
 */
export function preparePrototypeSrcDoc(rawHtml: string, allowExternalAssets = false): string {
  const stripped = stripUntrustedSecurityTags(rawHtml);
  const policy = buildPrototypeCspPolicy(allowExternalAssets);
  return injectPolicyMetaTag(stripped, policy);
}

export interface HtmlExternalAssetReport {
  /** Curated HTTPS origins referenced by the HTML (subset of `PROTOTYPE_EXTERNAL_ASSET_ORIGINS`). */
  curatedOrigins: string[];
  /** Non-curated http(s) origins referenced by scripts, stylesheets, images, or CSS `url()`. */
  blockedExternalOrigins: string[];
  /** True when the HTML references relative local stylesheet/script/image assets that `srcDoc` cannot resolve. */
  hasRelativeAssets: boolean;
}

const CURATED_ORIGIN_SET = new Set<string>(PROTOTYPE_EXTERNAL_ASSET_ORIGINS);
const RESOURCE_LINK_REL_TOKENS = new Set([
  'stylesheet',
  'preload',
  'modulepreload',
  'icon',
  'shortcut',
  'apple-touch-icon',
]);

function readTagAttr(tag: string, attrName: string): string | null {
  const re = new RegExp(`\\b${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');
  const match = re.exec(tag);
  if (!match) return null;
  const raw = match[1] ?? match[2] ?? match[3] ?? '';
  return raw.replace(/&amp;/gi, '&').trim();
}

/**
 * Statically inspects an HTML document's asset references (`<script src>`, `<link href>`,
 * `<img src>`, `<source src>`, and inline `<style>` `url()` / `@import`) to determine whether
 * it requires curated external CDN origins, non-curated external origins, or relative local files.
 */
export function inspectHtmlExternalAssets(rawHtml: string): HtmlExternalAssetReport {
  if (!rawHtml) {
    return { curatedOrigins: [], blockedExternalOrigins: [], hasRelativeAssets: false };
  }

  const withoutComments = rawHtml.replace(/<!--[\s\S]*?-->/g, '');
  const curated = new Set<string>();
  const blocked = new Set<string>();
  let hasRelativeAssets = false;

  const classifyUrl = (raw: string | null, allowBlockedAndRelative: boolean): void => {
    if (!raw) return;
    const trimmed = raw.trim();
    if (
      !trimmed ||
      trimmed.startsWith('#') ||
      /^(?:data|blob|about|javascript|mailto|tel):/i.test(trimmed)
    ) {
      return;
    }
    const candidate = trimmed.startsWith('//') ? `https:${trimmed}` : trimmed;
    if (/^https?:\/\//i.test(candidate)) {
      try {
        const origin = new URL(candidate).origin.toLowerCase();
        if (CURATED_ORIGIN_SET.has(origin)) {
          curated.add(origin);
        } else if (allowBlockedAndRelative) {
          blocked.add(origin);
        }
      } catch {
        // Ignore malformed URLs.
      }
      return;
    }
    if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
      return;
    }
    if (allowBlockedAndRelative) {
      hasRelativeAssets = true;
    }
  };

  for (const match of withoutComments.matchAll(/<script\b[^>]*>/gi)) {
    classifyUrl(readTagAttr(match[0], 'src'), true);
  }

  for (const match of withoutComments.matchAll(/<link\b[^>]*>/gi)) {
    const tag = match[0];
    const href = readTagAttr(tag, 'href');
    if (!href) continue;
    const relRaw = readTagAttr(tag, 'rel');
    const relTokens = relRaw
      ? relRaw
          .toLowerCase()
          .split(/\s+/)
          .filter(Boolean)
      : [];
    const isResourceLink =
      relTokens.length === 0 || relTokens.some((tok) => RESOURCE_LINK_REL_TOKENS.has(tok));
    const isPreconnectOnly =
      !isResourceLink &&
      relTokens.some((tok) => tok === 'preconnect' || tok === 'dns-prefetch');
    if (isResourceLink) {
      classifyUrl(href, true);
    } else if (isPreconnectOnly) {
      classifyUrl(href, false);
    }
  }

  for (const match of withoutComments.matchAll(/<(?:img|source)\b[^>]*>/gi)) {
    classifyUrl(readTagAttr(match[0], 'src'), true);
  }

  for (const styleMatch of withoutComments.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) {
    const css = styleMatch[1] ?? '';
    for (const urlMatch of css.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s]+))\s*\)/gi)) {
      classifyUrl(urlMatch[1] ?? urlMatch[2] ?? urlMatch[3] ?? null, true);
    }
    for (const importMatch of css.matchAll(/@import\s+(?:"([^"]*)"|'([^']*)')/gi)) {
      classifyUrl(importMatch[1] ?? importMatch[2] ?? null, true);
    }
  }

  return {
    curatedOrigins: Array.from(curated).sort(),
    blockedExternalOrigins: Array.from(blocked).sort(),
    hasRelativeAssets,
  };
}
