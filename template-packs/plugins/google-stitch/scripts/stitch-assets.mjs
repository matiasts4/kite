import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const MAX_HTML_BYTES = 2 * 1024 * 1024; // 2 MiB
export const MAX_PNG_BYTES = 10 * 1024 * 1024; // 10 MiB
export const RETENTION_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
export const DEFAULT_SERVER_NAME = 'google-stitch_stitch';

const SAFE_SEGMENT_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/;

export function assertSafeSlug(raw, label = 'slug') {
  if (typeof raw !== 'string') {
    throw new Error(`Invalid ${label}: expected a non-empty string.`);
  }
  const trimmed = raw.trim();
  if (
    !trimmed ||
    trimmed === '.' ||
    trimmed === '..' ||
    trimmed.includes('..') ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    trimmed.includes('\0') ||
    trimmed.includes(':') ||
    !SAFE_SEGMENT_RE.test(trimmed)
  ) {
    throw new Error(`Unsafe ${label}: '${raw}'.`);
  }
  return trimmed;
}

export function resolveInsideRoot(rootDir, ...segments) {
  const base = path.resolve(rootDir);
  const target = path.resolve(base, ...segments);
  const prefix = base.endsWith(path.sep) ? base : `${base}${path.sep}`;
  if (target !== base && !target.startsWith(prefix)) {
    throw new Error(`Path escapes allowed root directory: '${target}'.`);
  }
  return target;
}

export function parseScreenRef(screenArg, projectArg, screenIdArg) {
  if (screenArg) {
    const trimmed = String(screenArg).trim().replace(/^\/+|\/+$/g, '');
    const parts = trimmed.split('/').filter(Boolean);
    // Support `projects/<projectId>/screens/<screenId>` or bare `<screenId>`
    if (parts.length === 4 && parts[0] === 'projects' && parts[2] === 'screens') {
      const projectId = assertSafeSlug(parts[1], 'projectId');
      const screenId = assertSafeSlug(parts[3], 'screenId');
      return {
        resourceName: `projects/${projectId}/screens/${screenId}`,
        projectId,
        screenId,
      };
    }
    if (parts.length === 1) {
      const screenId = assertSafeSlug(parts[0], 'screenId');
      const projectId = projectArg ? assertSafeSlug(projectArg, 'projectId') : null;
      return {
        resourceName: projectId ? `projects/${projectId}/screens/${screenId}` : screenId,
        projectId,
        screenId,
      };
    }
    throw new Error(
      `Invalid --screen format '${screenArg}'. Expected 'projects/<id>/screens/<id>' or '<screenId>'.`,
    );
  }

  if (projectArg && screenIdArg) {
    const projectId = assertSafeSlug(projectArg, 'projectId');
    const screenId = assertSafeSlug(screenIdArg, 'screenId');
    return {
      resourceName: `projects/${projectId}/screens/${screenId}`,
      projectId,
      screenId,
    };
  }

  if (screenIdArg) {
    const screenId = assertSafeSlug(screenIdArg, 'screenId');
    return { resourceName: screenId, projectId: null, screenId };
  }

  throw new Error('Missing screen identifier. Provide --screen or --project + --screen-id.');
}

function candidateAppDataDirs(env = process.env, platform = process.platform, homeDir = os.homedir()) {
  const dirs = [];
  if (env.KITE_APP_DATA_DIR?.trim()) {
    dirs.push(env.KITE_APP_DATA_DIR.trim());
  }
  if (platform === 'win32') {
    const appData = env.APPDATA?.trim() || (homeDir ? path.join(homeDir, 'AppData', 'Roaming') : '');
    if (appData) {
      dirs.push(path.join(appData, 'Kite Code'));
      dirs.push(path.join(appData, 'Kite Code Dev'));
    }
  } else if (platform === 'darwin') {
    if (homeDir) {
      dirs.push(path.join(homeDir, 'Library', 'Application Support', 'Kite Code'));
      dirs.push(path.join(homeDir, 'Library', 'Application Support', 'Kite Code Dev'));
      dirs.push(path.join(homeDir, '.local', 'share', 'kite-code'));
    }
  } else {
    const xdgData = env.XDG_DATA_HOME?.trim() || (homeDir ? path.join(homeDir, '.local', 'share') : '');
    const xdgConfig = env.XDG_CONFIG_HOME?.trim() || (homeDir ? path.join(homeDir, '.config') : '');
    if (xdgData) {
      dirs.push(path.join(xdgData, 'kite-code'));
      dirs.push(path.join(xdgData, 'kite-code-dev'));
    }
    if (xdgConfig) {
      dirs.push(path.join(xdgConfig, 'Kite Code'));
      dirs.push(path.join(xdgConfig, 'kite-code'));
    }
  }
  return [...new Set(dirs)];
}

export function discoverMcpHubConfig(env = process.env, platform = process.platform, homeDir = os.homedir()) {
  const envUrl = env.KITE_MCP_HUB_URL?.trim();
  const envToken = env.KITE_MCP_HUB_TOKEN?.trim();
  if (envUrl && envToken) {
    return { url: envUrl.replace(/\/+$/, ''), token: envToken, source: 'env' };
  }

  for (const dir of candidateAppDataDirs(env, platform, homeDir)) {
    const hubPath = path.join(dir, 'mcp-hub.json');
    if (!fs.existsSync(hubPath)) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(hubPath, 'utf8'));
      const url = typeof parsed.url === 'string' ? parsed.url.trim().replace(/\/+$/, '') : '';
      const token = typeof parsed.token === 'string' ? parsed.token.trim() : '';
      if (url && token) {
        return { url, token, source: hubPath };
      }
    } catch {
      // Try next candidate
    }
  }

  throw new Error(
    'Could not locate Kite MCP Hub discovery file (mcp-hub.json) or KITE_MCP_HUB_URL/KITE_MCP_HUB_TOKEN.',
  );
}

export function defaultPluginDataDir(env = process.env, platform = process.platform, homeDir = os.homedir()) {
  if (env.PLUGIN_DATA?.trim()) {
    return path.resolve(env.PLUGIN_DATA.trim());
  }
  const base = candidateAppDataDirs(env, platform, homeDir)[0] || path.join(os.tmpdir(), 'kite-code');
  return path.join(base, 'plugin_data', 'google-stitch');
}

function atomicWriteFile(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(
    dir,
    `.${path.basename(filePath)}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`,
  );
  fs.writeFileSync(tmpPath, data);
  fs.renameSync(tmpPath, filePath);
}

async function callHubJsonRpc(hub, serverName, method, params, requestId, sessionState = {}) {
  const endpoint = `${hub.url}/mcp/pool/${encodeURIComponent(serverName)}`;
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    Authorization: `Bearer ${hub.token}`,
    'X-Kite-Raw-Response': '1',
  };
  if (sessionState.sessionId) {
    headers['Mcp-Session-Id'] = sessionState.sessionId;
  }

  const res = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: requestId,
      method,
      params,
    }),
  });

  const respSessionId = res.headers.get('mcp-session-id');
  if (respSessionId) {
    sessionState.sessionId = respSessionId;
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`MCP Hub HTTP ${res.status} calling '${method}' on '${serverName}': ${errText.slice(0, 300)}`);
  }

  const contentType = res.headers.get('content-type') || '';
  const rawBody = await res.text();
  let rpcPayload;

  if (contentType.includes('text/event-stream') || rawBody.trimStart().startsWith('data:')) {
    const dataLines = rawBody
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trim())
      .filter((line) => line && line !== '[DONE]');
    if (dataLines.length === 0) {
      throw new Error(`Empty SSE response from MCP Hub for '${method}'.`);
    }
    rpcPayload = JSON.parse(dataLines[dataLines.length - 1]);
  } else {
    rpcPayload = JSON.parse(rawBody);
  }

  if (rpcPayload.error) {
    throw new Error(
      `MCP tool '${method}' returned error (${rpcPayload.error.code ?? 'unknown'}): ${rpcPayload.error.message ?? JSON.stringify(rpcPayload.error)}`,
    );
  }
  return rpcPayload.result;
}

function tryParseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function extractScreenMetadata(result) {
  if (!result || typeof result !== 'object') return {};
  if (result.structuredContent && typeof result.structuredContent === 'object') {
    return result.structuredContent;
  }
  const content = Array.isArray(result.content) ? result.content : [];
  for (const block of content) {
    if (block?.type === 'text' && typeof block.text === 'string') {
      const parsed = tryParseJson(block.text);
      if (parsed && typeof parsed === 'object') {
        return parsed;
      }
    }
  }
  return result;
}

function extractFilePayload(result, kind) {
  if (!result || typeof result !== 'object') {
    throw new Error(`Empty MCP download_file result for ${kind}.`);
  }

  const content = Array.isArray(result.content) ? result.content : [];
  const structured =
    result.structuredContent && typeof result.structuredContent === 'object'
      ? result.structuredContent
      : null;

  if (kind === 'html') {
    if (typeof result.html === 'string') return Buffer.from(result.html, 'utf8');
    if (structured && typeof structured.html === 'string') {
      return Buffer.from(structured.html, 'utf8');
    }
    if (typeof result.content === 'string') return Buffer.from(result.content, 'utf8');

    for (const block of content) {
      if (block?.type === 'resource' && block.resource) {
        if (typeof block.resource.text === 'string') {
          return Buffer.from(block.resource.text, 'utf8');
        }
        if (typeof block.resource.blob === 'string') {
          return Buffer.from(block.resource.blob, 'base64');
        }
      }
      if (block?.type === 'text' && typeof block.text === 'string') {
        const parsed = tryParseJson(block.text);
        if (parsed && typeof parsed === 'object') {
          if (typeof parsed.content === 'string') return Buffer.from(parsed.content, 'utf8');
          if (typeof parsed.html === 'string') return Buffer.from(parsed.html, 'utf8');
          if (typeof parsed.data === 'string' && parsed.encoding === 'base64') {
            return Buffer.from(parsed.data, 'base64');
          }
        }
        return Buffer.from(block.text, 'utf8');
      }
    }
    throw new Error('Could not extract HTML content from download_file response.');
  }

  // kind === 'png'
  const directB64 =
    result.image ??
    structured?.image ??
    structured?.data ??
    structured?.base64 ??
    structured?.bytes;
  if (typeof directB64 === 'string' && directB64.trim().length > 0) {
    return Buffer.from(directB64.trim(), 'base64');
  }
  for (const block of content) {
    if (block?.type === 'image' && typeof block.data === 'string') {
      return Buffer.from(block.data, 'base64');
    }
    if (block?.type === 'resource' && block.resource) {
      if (typeof block.resource.blob === 'string') {
        return Buffer.from(block.resource.blob, 'base64');
      }
    }
    if (block?.type === 'text' && typeof block.text === 'string') {
      const parsed = tryParseJson(block.text);
      if (parsed && typeof parsed === 'object') {
        const b64 = parsed.image ?? parsed.data ?? parsed.base64 ?? parsed.bytes;
        if (typeof b64 === 'string' && b64.trim().length > 0) {
          return Buffer.from(b64.trim(), 'base64');
        }
      }
      const trimmed = block.text.trim();
      const dataUrlMatch = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(trimmed);
      if (dataUrlMatch) {
        return Buffer.from(dataUrlMatch[1], 'base64');
      }
    }
  }
  throw new Error('Could not extract PNG bytes from download_file response.');
}

export function pruneExpiredScreens(screensRoot, nowMs = Date.now()) {
  if (!fs.existsSync(screensRoot)) return 0;
  let pruned = 0;
  for (const threadEntry of fs.readdirSync(screensRoot, { withFileTypes: true })) {
    if (!threadEntry.isDirectory()) continue;
    const threadDir = path.join(screensRoot, threadEntry.name);
    for (const screenEntry of fs.readdirSync(threadDir, { withFileTypes: true })) {
      if (!screenEntry.isDirectory()) continue;
      const screenDir = path.join(threadDir, screenEntry.name);
      const metaPath = path.join(screenDir, 'meta.json');
      try {
        let fetchedAtMs = null;
        if (fs.existsSync(metaPath)) {
          const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
          if (typeof meta.fetchedAt === 'string') {
            const parsedTime = Date.parse(meta.fetchedAt);
            if (!Number.isNaN(parsedTime)) fetchedAtMs = parsedTime;
          }
        }
        if (fetchedAtMs === null) {
          fetchedAtMs = fs.statSync(screenDir).mtimeMs;
        }
        if (nowMs - fetchedAtMs > RETENTION_MS) {
          fs.rmSync(screenDir, { recursive: true, force: true });
          pruned += 1;
        }
      } catch {
        // Best-effort pruning
      }
    }
  }
  return pruned;
}

export async function fetchScreen(options) {
  const screenRef = parseScreenRef(options.screen, options.project, options.screenId);
  const threadSlug = assertSafeSlug(options.thread || 'default', 'thread');
  const serverName = (options.server || DEFAULT_SERVER_NAME).trim();
  const pluginDataDir = path.resolve(options.pluginData || defaultPluginDataDir());
  const screensRoot = resolveInsideRoot(pluginDataDir, 'screens');
  const targetDir = resolveInsideRoot(screensRoot, threadSlug, screenRef.screenId);

  pruneExpiredScreens(screensRoot);

  const hub = discoverMcpHubConfig();
  const sessionState = {};

  await callHubJsonRpc(
    hub,
    serverName,
    'initialize',
    {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'stitch-assets', version: '1.0.0' },
    },
    1,
    sessionState,
  );

  const screenResult = await callHubJsonRpc(
    hub,
    serverName,
    'tools/call',
    {
      name: 'get_screen',
      arguments: { name: screenRef.resourceName },
    },
    2,
    sessionState,
  );

  const screenMeta = extractScreenMetadata(screenResult);
  const htmlFileName = screenMeta?.htmlCode?.name || `${screenRef.resourceName}/html`;
  const screenshotFileName = screenMeta?.screenshot?.name || null;

  const htmlResult = await callHubJsonRpc(
    hub,
    serverName,
    'tools/call',
    {
      name: 'download_file',
      arguments: { name: htmlFileName },
    },
    3,
    sessionState,
  );

  const htmlBytes = extractFilePayload(htmlResult, 'html');
  if (htmlBytes.length === 0) {
    throw new Error('Downloaded HTML payload is empty.');
  }
  if (htmlBytes.length > MAX_HTML_BYTES) {
    throw new Error(`Downloaded HTML exceeds 2 MiB limit (${htmlBytes.length} bytes).`);
  }

  let pngBytes = null;
  if (screenshotFileName) {
    const pngResult = await callHubJsonRpc(
      hub,
      serverName,
      'tools/call',
      {
        name: 'download_file',
        arguments: { name: screenshotFileName },
      },
      4,
      sessionState,
    );
    pngBytes = extractFilePayload(pngResult, 'png');
    if (pngBytes.length > MAX_PNG_BYTES) {
      throw new Error(`Downloaded PNG exceeds 10 MiB limit (${pngBytes.length} bytes).`);
    }
  }

  const htmlPath = resolveInsideRoot(targetDir, 'index.html');
  const screenshotPath = pngBytes ? resolveInsideRoot(targetDir, 'preview.png') : null;
  const metaPath = resolveInsideRoot(targetDir, 'meta.json');

  atomicWriteFile(htmlPath, htmlBytes);
  if (screenshotPath && pngBytes) {
    atomicWriteFile(screenshotPath, pngBytes);
  }

  const htmlText = htmlBytes.toString('utf8');
  const allowExternalAssets =
    htmlText.includes('cdn.tailwindcss.com') ||
    htmlText.includes('fonts.googleapis.com') ||
    htmlText.includes('fonts.gstatic.com');

  const meta = {
    schemaVersion: 1,
    screen: screenRef.resourceName,
    projectId: screenRef.projectId,
    screenId: screenRef.screenId,
    thread: threadSlug,
    variantLabel: options.variantLabel || null,
    htmlPath,
    screenshotPath,
    htmlBytes: htmlBytes.length,
    screenshotBytes: pngBytes ? pngBytes.length : 0,
    fetchedAt: new Date().toISOString(),
  };
  atomicWriteFile(metaPath, JSON.stringify(meta, null, 2));

  let workspaceMirror = null;
  if (options.copyToWorkspace && options.workspace) {
    const wsRoot = path.resolve(options.workspace);
    const mirrorDir = resolveInsideRoot(wsRoot, '.stitch', 'designs', screenRef.screenId);
    const mirrorHtml = resolveInsideRoot(mirrorDir, 'index.html');
    atomicWriteFile(mirrorHtml, htmlBytes);
    let mirrorPng = null;
    if (pngBytes) {
      mirrorPng = resolveInsideRoot(mirrorDir, 'preview.png');
      atomicWriteFile(mirrorPng, pngBytes);
    }
    workspaceMirror = { dir: mirrorDir, htmlPath: mirrorHtml, screenshotPath: mirrorPng };
  }

  const prototypeBlock = {
    type: 'prototype',
    htmlPath,
    ...(screenshotPath ? { screenshotPath } : {}),
    viewport: 'desktop',
    source: 'google-stitch',
    screenId: screenRef.screenId,
    ...(screenRef.projectId ? { projectId: screenRef.projectId } : {}),
    ...(options.variantLabel ? { variantLabel: options.variantLabel } : {}),
    allowExternalAssets,
  };

  return {
    htmlPath,
    screenshotPath,
    metaPath,
    screen: screenRef.resourceName,
    prototypeBlock,
    ...(workspaceMirror ? { workspaceMirror } : {}),
  };
}

function collectCssCustomProperties(cssText) {
  const props = [];
  const seen = new Set();
  const re = /(--[a-zA-Z0-9_-]+)\s*:\s*([^;{}\n]+);/g;
  let match;
  while ((match = re.exec(cssText)) !== null) {
    const name = match[1].trim();
    const value = match[2].trim();
    if (seen.has(name)) continue;
    seen.add(name);
    props.push({ name, value });
  }
  return props;
}

export function exportDesignMd(options) {
  if (!options.workspace) {
    throw new Error('Missing --workspace <dir> for export-design-md.');
  }
  const workspaceRoot = path.resolve(options.workspace);
  const outPath = options.out
    ? path.resolve(options.out)
    : resolveInsideRoot(workspaceRoot, '.stitch', 'DESIGN.md');

  const candidateCssFiles = [
    path.join(workspaceRoot, 'src', 'visual-language.css'),
    path.join(workspaceRoot, 'src', 'index.css'),
    path.join(workspaceRoot, 'src', 'styles', 'tokens.css'),
    path.join(workspaceRoot, 'packages', 'tokens', 'src', 'index.css'),
  ];

  const scannedFiles = [];
  const allProps = [];
  for (const filePath of candidateCssFiles) {
    if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
      scannedFiles.push(path.relative(workspaceRoot, filePath).replace(/\\/g, '/'));
      const text = fs.readFileSync(filePath, 'utf8');
      allProps.push(...collectCssCustomProperties(text));
    }
  }

  const radiusTokens = allProps.filter((p) => p.name.includes('radius'));
  const controlTokens = allProps.filter((p) => p.name.includes('control'));
  const fontTokens = allProps.filter((p) => p.name.includes('font') || p.name.includes('text-'));
  const surfaceTokens = allProps.filter(
    (p) =>
      p.name.includes('surface') ||
      p.name.includes('glass') ||
      p.name.includes('background') ||
      p.name.includes('pane') ||
      p.name.includes('stroke') ||
      p.name.includes('accent'),
  );

  const lines = [
    '# Workspace Design System (`DESIGN.md`)',
    '',
    `Generated from workspace: \`${path.basename(workspaceRoot)}\``,
    scannedFiles.length > 0
      ? `Inspected token sources: ${scannedFiles.map((f) => `\`${f}\``).join(', ')}`
      : 'Inspected token sources: default semantic fallback (no CSS token file found).',
    '',
    '## Hard Constraints',
    '- **Zero hardcoded hex colors** in production CSS/TSX — consume semantic CSS custom properties.',
    '- **Zero arbitrary pixel radii** — use the workspace corner-radius scale strictly.',
    '- **Consistent control heights** — align buttons, inputs, and compact toolbar controls to the control height tiers.',
    '- **Dark & light mode parity** — every surface and border must adapt cleanly across themes.',
    '',
    '## Corner Radius Scale',
  ];

  if (radiusTokens.length > 0) {
    for (const tok of radiusTokens.slice(0, 12)) {
      lines.push(`- \`${tok.name}\`: \`${tok.value}\``);
    }
  } else {
    lines.push('- Micro: `4px` / `6px` (`--vl-radius-xs`, `--vl-radius-sm`)');
    lines.push('- Control: `8px` (`--control-radius`)');
    lines.push('- Card / Container: `12px` (`--card-radius`)');
    lines.push('- Dialog / Overlay: `14px` (`--dialog-radius`)');
    lines.push('- Pill: `9999px` (`--pill-radius`)');
  }

  lines.push('', '## Control Sizing');
  if (controlTokens.length > 0) {
    for (const tok of controlTokens.slice(0, 8)) {
      lines.push(`- \`${tok.name}\`: \`${tok.value}\``);
    }
  } else {
    lines.push('- Compact: `26px` / `28px`');
    lines.push('- Standard: `32px`');
    lines.push('- Hero / Large: `38px`');
  }

  lines.push('', '## Typography');
  if (fontTokens.length > 0) {
    for (const tok of fontTokens.slice(0, 10)) {
      lines.push(`- \`${tok.name}\`: \`${tok.value}\``);
    }
  } else {
    lines.push('- Sans: `Geist, -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif`');
  }

  lines.push('', '## Semantic Surface & Stroke Tokens');
  if (surfaceTokens.length > 0) {
    for (const tok of surfaceTokens.slice(0, 20)) {
      lines.push(`- \`${tok.name}\`: \`${tok.value}\``);
    }
  } else {
    lines.push('- Use semantic `--background`, `--pane`, `--text-primary`, `--text-secondary`, `--accent`, and `--vl-stroke` tokens.');
  }

  const content = `${lines.join('\n')}\n`;
  atomicWriteFile(outPath, content);
  return { outPath, scannedFiles, tokenCount: allProps.length };
}

export function listCachedScreens(options = {}) {
  const pluginDataDir = path.resolve(options.pluginData || defaultPluginDataDir());
  const screensRoot = resolveInsideRoot(pluginDataDir, 'screens');
  if (!fs.existsSync(screensRoot)) {
    return { screens: [] };
  }

  const threadFilter = options.thread ? assertSafeSlug(options.thread, 'thread') : null;
  const results = [];

  const threadDirs = fs
    .readdirSync(screensRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory() && (!threadFilter || d.name === threadFilter))
    .sort((a, b) => a.name.localeCompare(b.name));

  for (const threadDir of threadDirs) {
    const threadPath = path.join(screensRoot, threadDir.name);
    const screenDirs = fs
      .readdirSync(threadPath, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .sort((a, b) => a.name.localeCompare(b.name));

    for (const screenDir of screenDirs) {
      const metaPath = path.join(threadPath, screenDir.name, 'meta.json');
      if (!fs.existsSync(metaPath)) continue;
      try {
        const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
        results.push(meta);
      } catch {
        // Ignore corrupt metadata
      }
    }
  }

  return { screens: results };
}

function parseCliArgs(argv) {
  const [subcommand, ...rest] = argv;
  const opts = {};
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (!arg.startsWith('--')) continue;
    const key = arg.slice(2);
    if (key === 'copy-to-workspace') {
      opts.copyToWorkspace = true;
      continue;
    }
    const next = rest[i + 1];
    if (next === undefined || next.startsWith('--')) {
      throw new Error(`Missing value for flag '--${key}'.`);
    }
    i += 1;
    switch (key) {
      case 'screen':
        opts.screen = next;
        break;
      case 'project':
        opts.project = next;
        break;
      case 'screen-id':
        opts.screenId = next;
        break;
      case 'thread':
        opts.thread = next;
        break;
      case 'server':
        opts.server = next;
        break;
      case 'plugin-data':
        opts.pluginData = next;
        break;
      case 'workspace':
        opts.workspace = next;
        break;
      case 'variant-label':
        opts.variantLabel = next;
        break;
      case 'out':
        opts.out = next;
        break;
      default:
        throw new Error(`Unknown flag '--${key}'.`);
    }
  }
  return { subcommand, opts };
}

async function main() {
  const { subcommand, opts } = parseCliArgs(process.argv.slice(2));
  let output;
  if (subcommand === 'fetch-screen') {
    output = await fetchScreen(opts);
  } else if (subcommand === 'export-design-md') {
    output = exportDesignMd(opts);
  } else if (subcommand === 'list-cached') {
    output = listCachedScreens(opts);
  } else {
    throw new Error(
      `Unknown or missing subcommand '${subcommand ?? ''}'. Expected: fetch-screen | export-design-md | list-cached`,
    );
  }
  process.stdout.write(`${JSON.stringify(output, null, 2)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((err) => {
    process.stderr.write(`${err?.message || String(err)}\n`);
    process.exit(1);
  });
}
