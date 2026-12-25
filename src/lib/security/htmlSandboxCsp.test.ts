import { describe, expect, it } from 'vitest';
import {
  buildMcpAppCspPolicy,
  buildPrototypeCspPolicy,
  injectCspMetaIntoHtml,
  inspectHtmlExternalAssets,
  preparePrototypeSrcDoc,
  PROTOTYPE_EXTERNAL_ASSET_ORIGINS,
  sanitizeBareOrigin,
  sanitizeOriginArray,
} from './htmlSandboxCsp';

describe('htmlSandboxCsp', () => {
  it('sanitizes bare origins and rejects wildcards, paths, queries, and unsafe schemes', () => {
    expect(sanitizeBareOrigin('HTTPS://Example.COM:8443')).toBe('https://example.com:8443');
    expect(sanitizeBareOrigin('wss://stream.example.com')).toBe('wss://stream.example.com');
    expect(sanitizeBareOrigin('https://*.wildcard.com')).toBeNull();
    expect(sanitizeBareOrigin('https://example.com/path')).toBeNull();
    expect(sanitizeBareOrigin('https://example.com?a=1')).toBeNull();
    expect(sanitizeBareOrigin('https://user:pass@example.com')).toBeNull();
    expect(sanitizeBareOrigin('javascript:alert(1)')).toBeNull();
    expect(sanitizeBareOrigin('data:text/html,hi')).toBeNull();

    expect(
      sanitizeOriginArray([
        'https://cdn.example.com',
        'HTTPS://CDN.EXAMPLE.COM',
        'https://bad.com/path',
        'ftp://files.example.com',
      ])
    ).toEqual(['https://cdn.example.com']);
  });

  it('builds strict offline prototype CSP by default', () => {
    const policy = buildPrototypeCspPolicy();
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain("script-src 'unsafe-inline';");
    expect(policy).toContain("style-src 'unsafe-inline';");
    expect(policy).toContain('img-src data: blob:;');
    expect(policy).toContain('font-src data:;');
    expect(policy).toContain("connect-src 'none'");
    expect(policy).toContain("frame-src 'none'");
    expect(policy).toContain("base-uri 'none'");
    expect(policy).toContain("object-src 'none'");
    expect(policy).toContain("form-action 'none'");
    for (const origin of PROTOTYPE_EXTERNAL_ASSET_ORIGINS) {
      expect(policy).not.toContain(origin);
    }
  });

  it('allows only curated external asset origins when allowExternalAssets is true', () => {
    const policy = buildPrototypeCspPolicy(true);
    for (const origin of PROTOTYPE_EXTERNAL_ASSET_ORIGINS) {
      expect(policy).toContain(origin);
    }
    expect(policy).toContain("connect-src 'none'");
    expect(policy).toContain("frame-src 'none'");
    expect(policy).toContain("base-uri 'none'");
    expect(policy).toContain("object-src 'none'");
    expect(policy).toContain("form-action 'none'");
  });

  it('strips untrusted CSP meta and base tags before injecting hardened prototype CSP', () => {
    const maliciousHtml = `<!doctype html>
<html>
  <head>
    <base href="https://evil.example/">
    <meta http-equiv="Content-Security-Policy" content="default-src * 'unsafe-eval'">
    <meta HTTP-EQUIV='content-security-policy' content='connect-src *'>
    <title>Proto</title>
  </head>
  <body><main>Hello</main></body>
</html>`;

    const prepared = preparePrototypeSrcDoc(maliciousHtml, false);
    expect(prepared).not.toContain('evil.example');
    expect(prepared).not.toContain('unsafe-eval');
    expect(prepared).not.toContain('connect-src *');
    expect(prepared).toContain('<meta http-equiv="Content-Security-Policy"');
    expect(prepared).toContain("connect-src 'none'");
    expect(prepared).toContain("base-uri 'none'");
    expect(prepared.match(/Content-Security-Policy/gi)?.length).toBe(1);
  });

  it('handles HTML fragments without head/html tags and preserves MCP App CSP behavior', () => {
    const fragment = '<div>Fragment</div>';
    const prepared = preparePrototypeSrcDoc(fragment, true);
    expect(prepared.startsWith('<head><meta http-equiv="Content-Security-Policy"')).toBe(true);
    expect(prepared).toContain('https://cdn.tailwindcss.com');

    const mcpPolicy = buildMcpAppCspPolicy({
      connectDomains: ['https://api.example.com'],
      resourceDomains: ['https://cdn.example.com'],
      frameDomains: [],
      baseUriDomains: [],
    });
    expect(mcpPolicy).toContain('connect-src https://api.example.com');
    const injected = injectCspMetaIntoHtml('<html><body>Hi</body></html>', null);
    expect(injected).toContain("connect-src 'none'");
  });

  it('inspects curated CDN origins, non-curated external origins, and relative local assets accurately', () => {
    const stitchHtml = `<!doctype html>
<html>
  <head>
    <!-- <script src="https://ignored-comment.example/app.js"></script> -->
    <link rel="preconnect" href="https://fonts.googleapis.com">
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
    <link href="https://fonts.googleapis.com/css2?family=Geist&display=swap" rel="stylesheet">
    <script src="https://cdn.tailwindcss.com?plugins=forms,container-queries"></script>
  </head>
  <body>
    <img src="https://lh3.googleusercontent.com/aida-public/hero.png">
    <img src="data:image/png;base64,AAA">
  </body>
</html>`;
    expect(inspectHtmlExternalAssets(stitchHtml)).toEqual({
      curatedOrigins: [
        'https://cdn.tailwindcss.com',
        'https://fonts.googleapis.com',
        'https://fonts.gstatic.com',
        'https://lh3.googleusercontent.com',
      ],
      blockedExternalOrigins: [],
      hasRelativeAssets: false,
    });

    const mixedHtml = `<html><head>
      <base href="https://evil.test/">
      <link rel="stylesheet" href="./styles.css">
      <script src="https://unpkg.com/alpinejs@3/dist/cdn.min.js"></script>
      <style>body { background-image: url("assets/bg.png"); }</style>
    </head><body><a href="other.html">Link</a></body></html>`;
    expect(inspectHtmlExternalAssets(mixedHtml)).toEqual({
      curatedOrigins: [],
      blockedExternalOrigins: ['https://unpkg.com'],
      hasRelativeAssets: true,
    });

    const offlineHtml = '<html><head><base href="https://evil.test/"></head><body><h1>Plain</h1></body></html>';
    expect(inspectHtmlExternalAssets(offlineHtml)).toEqual({
      curatedOrigins: [],
      blockedExternalOrigins: [],
      hasRelativeAssets: false,
    });
  });
});
