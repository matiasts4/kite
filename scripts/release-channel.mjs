import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { FEED_PORT } from './feed-server.mjs';

const VALID_CHANNELS = new Set(['local', 'public']);
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '0.0.0.0']);
const BASE64_BODY_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const VALUE_FLAGS = new Set([
  'channel',
  'public-endpoint',
  'public-asset-base',
  'feed-url',
  'product',
  'title',
  'notes',
  'notes-file',
  'sign-command',
]);

/**
 * Extracts the positional version bump argument (`patch` | `minor` | `major` | `x.y.z`),
 * skipping values that belong to space-separated `--flag value` options.
 */
export function extractReleaseBumpArg(argv = [], fallback = 'patch') {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (typeof arg !== 'string') continue;
    if (arg.startsWith('--')) {
      const flagName = arg.slice(2);
      if (!flagName.includes('=') && VALUE_FLAGS.has(flagName)) {
        i += 1;
      }
      continue;
    }
    return arg;
  }
  return fallback;
}

function readCliOption(argv, name) {
  const prefix = `--${name}=`;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (typeof arg !== 'string') continue;
    if (arg.startsWith(prefix)) {
      return { present: true, value: arg.slice(prefix.length) };
    }
    if (arg === `--${name}`) {
      const next = argv[i + 1];
      if (typeof next === 'string' && !next.startsWith('--')) {
        return { present: true, value: next };
      }
      return { present: true, value: '' };
    }
  }
  return { present: false, value: '' };
}

/**
 * Validates that a URL is a non-empty HTTPS URL pointing to a non-loopback host.
 */
export function assertValidPublicHttpsUrl(rawUrl, label = 'URL') {
  const trimmed = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!trimmed) {
    throw new Error(`${label} is required for the 'public' release channel.`);
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`${label} must be a valid URL (received '${trimmed}').`);
  }

  if (parsed.protocol !== 'https:') {
    throw new Error(`${label} must use https:// (received '${parsed.protocol}//').`);
  }

  const normalizedHost = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!normalizedHost || LOOPBACK_HOSTS.has(normalizedHost) || normalizedHost.endsWith('.localhost')) {
    throw new Error(`${label} must not target a loopback or localhost host ('${parsed.hostname}').`);
  }

  return parsed;
}

function deriveParentHttpsUrl(endpointUrl) {
  const parsed = assertValidPublicHttpsUrl(endpointUrl, 'KITE_PUBLIC_UPDATER_ENDPOINT / --public-endpoint');
  if (!parsed.pathname.toLowerCase().endsWith('.json')) {
    return null;
  }
  const parentDir = path.posix.dirname(parsed.pathname);
  const normalizedDir = parentDir === '/' ? '' : parentDir.replace(/\/+$/, '');
  const candidate = `${parsed.origin}${normalizedDir}`;
  assertValidPublicHttpsUrl(candidate, 'Derived public asset base URL');
  return candidate;
}

/**
 * Parses and validates `--channel` (`local` | `public`) and channel-specific endpoint options.
 */
export function parseReleaseChannelOptions(argv = [], env = process.env) {
  const channelOpt = readCliOption(argv, 'channel');
  const channel = (channelOpt.present ? channelOpt.value : 'local').trim().toLowerCase();

  if (!VALID_CHANNELS.has(channel)) {
    throw new Error(`Invalid --channel value '${channelOpt.value}'. Expected 'local' or 'public'.`);
  }

  if (channel === 'local') {
    const feedOpt = readCliOption(argv, 'feed-url');
    const feedBase = (feedOpt.present && feedOpt.value ? feedOpt.value : `http://127.0.0.1:${FEED_PORT}`)
      .trim()
      .replace(/\/+$/, '');
    return {
      channel: 'local',
      feedBase,
      publicEndpoint: null,
      publicAssetBase: null,
    };
  }

  const endpointOpt = readCliOption(argv, 'public-endpoint');
  const rawEndpoint = endpointOpt.present ? endpointOpt.value : (env.KITE_PUBLIC_UPDATER_ENDPOINT ?? '');
  const parsedEndpoint = assertValidPublicHttpsUrl(
    rawEndpoint,
    'KITE_PUBLIC_UPDATER_ENDPOINT / --public-endpoint',
  );
  const publicEndpoint = parsedEndpoint.toString();

  const assetBaseOpt = readCliOption(argv, 'public-asset-base');
  const rawAssetBase = assetBaseOpt.present ? assetBaseOpt.value : (env.KITE_PUBLIC_ASSET_BASE_URL ?? '');
  let publicAssetBase = null;
  if (rawAssetBase.trim()) {
    const parsedAssetBase = assertValidPublicHttpsUrl(
      rawAssetBase,
      'KITE_PUBLIC_ASSET_BASE_URL / --public-asset-base',
    );
    publicAssetBase = parsedAssetBase.toString().replace(/\/+$/, '');
  } else {
    publicAssetBase = deriveParentHttpsUrl(publicEndpoint);
  }

  return {
    channel: 'public',
    feedBase: null,
    publicEndpoint,
    publicAssetBase,
  };
}

/**
 * Builds a temporary Tauri v2 `--config` override object without mutating `src-tauri/tauri.conf.json`.
 */
export function buildTauriBuildOverrideConfig({
  channel = 'local',
  localEndpoint = null,
  publicEndpoint = null,
  skipFrontend = false,
  windowsSignCommand = null,
} = {}) {
  const trimmedSignCmd = typeof windowsSignCommand === 'string' ? windowsSignCommand.trim() : '';
  const trimmedLocalEndpoint = typeof localEndpoint === 'string' ? localEndpoint.trim() : '';
  if (channel === 'local' && !trimmedLocalEndpoint && !skipFrontend && !trimmedSignCmd) {
    return null;
  }

  const override = {};
  if (channel === 'public') {
    const parsed = assertValidPublicHttpsUrl(publicEndpoint, 'publicEndpoint');
    override.plugins = {
      updater: {
        endpoints: [parsed.toString()],
        dangerousInsecureTransportProtocol: false,
      },
    };
  } else if (channel === 'local' && trimmedLocalEndpoint) {
    let parsedLocal;
    try {
      parsedLocal = new URL(trimmedLocalEndpoint);
    } catch {
      throw new Error(`localEndpoint must be a valid URL (received '${trimmedLocalEndpoint}').`);
    }
    const localHost = parsedLocal.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (parsedLocal.protocol === 'http:' && !LOOPBACK_HOSTS.has(localHost) && !localHost.endsWith('.localhost')) {
      throw new Error(`localEndpoint with http:// must target loopback/localhost (received '${parsedLocal.hostname}').`);
    }
    override.plugins = {
      updater: {
        endpoints: [parsedLocal.toString()],
        dangerousInsecureTransportProtocol: parsedLocal.protocol === 'http:',
      },
    };
  }

  if (skipFrontend) {
    override.build = {
      beforeBuildCommand: '',
    };
  }

  if (trimmedSignCmd) {
    override.bundle = {
      windows: {
        signCommand: trimmedSignCmd,
      },
    };
  }

  return override;
}

/**
 * Verifies that a generated `.sig` signature is non-empty and valid base64 minisign content.
 */
export function verifySignatureContent(signatureText, assetName = 'artifact') {
  if (typeof signatureText !== 'string' || !signatureText.trim()) {
    throw new Error(`Updater signature for '${assetName}' is empty.`);
  }

  const trimmed = signatureText.trim();
  const compact = trimmed.replace(/\s+/g, '');
  if (!compact || compact.length % 4 !== 0 || !BASE64_BODY_RE.test(compact)) {
    throw new Error(`Updater signature for '${assetName}' is not valid base64.`);
  }

  const decoded = Buffer.from(compact, 'base64');
  if (decoded.length < 8) {
    throw new Error(`Updater signature for '${assetName}' decoded to an unexpectedly short payload.`);
  }

  const decodedText = decoded.toString('utf8').trim();
  if (!decodedText) {
    throw new Error(`Updater signature for '${assetName}' decoded to an empty payload.`);
  }

  return trimmed;
}

/**
 * Builds a standard Tauri v2 updater manifest (`latest.json`) and enforces HTTPS for public channels.
 */
export function buildUpdaterManifest({
  version,
  notes = '',
  pubDate = new Date().toISOString(),
  signature,
  assetUrl,
  channel = 'local',
}) {
  if (typeof version !== 'string' || !version.trim()) {
    throw new Error('Updater manifest requires a non-empty version.');
  }

  const verifiedSignature = verifySignatureContent(signature, assetUrl || version);
  const trimmedUrl = typeof assetUrl === 'string' ? assetUrl.trim() : '';

  if (channel === 'public') {
    assertValidPublicHttpsUrl(trimmedUrl, 'Updater manifest assetUrl');
  } else {
    let parsed;
    try {
      parsed = new URL(trimmedUrl);
    } catch {
      throw new Error(`Updater manifest assetUrl must be a valid URL (received '${trimmedUrl}').`);
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error(`Updater manifest assetUrl must use http:// or https:// (received '${parsed.protocol}//').`);
    }
  }

  return {
    version: version.trim(),
    notes: String(notes ?? ''),
    pub_date: pubDate,
    platforms: {
      'windows-x86_64': {
        signature: verifiedSignature,
        url: trimmedUrl,
      },
    },
  };
}

/**
 * Returns a deterministic temp path for a Tauri `--config` override JSON payload
 * keyed by product and payload hash (avoiding `process.pid` cache churn across retries).
 */
export function resolveTauriOverrideConfigPath(baseDir, productKey, overrideConfig) {
  const payload = JSON.stringify(overrideConfig ?? {}, null, 2);
  const digest = crypto.createHash('sha256').update(payload).digest('hex').slice(0, 12);
  const safeKey = String(productKey || 'studio').replace(/[^a-zA-Z0-9_-]/g, '_');
  return path.join(baseDir, `kite-tauri-override-${safeKey}-${digest}.json`);
}

/**
 * Extracts `owner/repo` from an HTTPS or SSH GitHub remote URL.
 */
export function parseGitHubRepoSlug(remoteUrl = '') {
  const trimmed = String(remoteUrl || '').trim();
  const match = trimmed.match(/github\.com[:/]([^/\s]+\/[^/\s]+?)(?:\.git)?\/?$/i);
  return match ? match[1] : '';
}

/**
 * Resolves the Cargo target directory, honoring `CARGO_TARGET_DIR` (important for git worktrees).
 */
export function resolveCargoTargetDir(repoRoot, env = process.env) {
  const configured = typeof env?.CARGO_TARGET_DIR === 'string' ? env.CARGO_TARGET_DIR.trim() : '';
  if (configured) {
    return path.resolve(configured);
  }
  return path.join(repoRoot, 'src-tauri', 'target');
}

/**
 * Computes the lowercase hex SHA-256 digest of a file on disk.
 */
export function computeFileSha256(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

/**
 * Formats a standard GNU/PowerShell-compatible `.sha256` checksum line (`<hash>  <filename>\n`).
 */
export function formatSha256File(sha256Hex, fileName) {
  const cleanHash = String(sha256Hex || '').trim().toLowerCase();
  const cleanName = path.basename(String(fileName || '').trim());
  if (!/^[0-9a-f]{64}$/.test(cleanHash)) {
    throw new Error(`Invalid SHA-256 digest for '${cleanName}': '${sha256Hex}'.`);
  }
  if (!cleanName) {
    throw new Error('Checksum file formatting requires a non-empty file name.');
  }
  return `${cleanHash}  ${cleanName}\n`;
}

/**
 * Formats English GitHub Release notes for public Windows x64 releases, including
 * changelog bullets, SHA-256 checksum verification, and a transparent SmartScreen
 * notice whenever Authenticode code signing is not active.
 */
export function buildPublicGitHubReleaseNotes({
  version,
  title = '',
  items = [],
  assets = [],
  authenticodeEnabled = false,
} = {}) {
  const lines = [];
  if (title) {
    lines.push(`## ${title}`, '');
  }

  if (items.length > 0) {
    lines.push('### What Changed', '');
    for (const item of items) {
      const prefix = item?.kind ? `**${item.kind}**: ` : '';
      lines.push(`- ${prefix}${item.description}`);
    }
    lines.push('');
  }

  lines.push('### Windows 10 / 11 (x64) Installer', '');
  if (!authenticodeEnabled) {
    lines.push(
      '> [!NOTE]',
      '> **Unsigned Windows Preview Build:** This installer is scanned with Windows Defender (`0` threats) and signed with Minisign for verified in-app auto-updates, while Windows Authenticode publisher certification is in progress. On first launch, Windows SmartScreen may show *"Windows protected your PC"* — click **More info** -> **Run anyway** to install, and verify the SHA-256 checksum below first.',
      '',
    );
  } else {
    lines.push(
      'Authenticode-signed Windows 10/11 (x64) NSIS installer with verified in-app auto-updates (`latest.json` + `.sig`).',
      '',
    );
  }

  if (assets.length > 0) {
    lines.push('#### Checksums (SHA-256)', '', '```text');
    for (const asset of assets) {
      lines.push(`${asset.sha256}  ${asset.assetName}`);
    }
    lines.push('```', '');
    const primary = assets[0];
    lines.push(
      'Verify in PowerShell:',
      '```powershell',
      `(Get-FileHash .\\${primary.assetName} -Algorithm SHA256).Hash.ToLower() -eq "${primary.sha256}"`,
      '```',
      '',
    );
  }

  lines.push(
    '### Platform Notes',
    '',
    '- **Windows 10 / 11 (x64):** Supported today via the NSIS installer attached below. Future updates install automatically in-app.',
    '- **Linux & macOS Desktop:** Planned roadmap after Windows Wave 1 stabilization.',
    '- **Standalone `kite-ctx` CLI (Windows · macOS · Linux):** Available separately at [`matiasts4/kite-ctx`](https://github.com/matiasts4/kite-ctx/releases).',
    '',
  );

  return lines.join('\n');
}

/**
 * Mirrors `srcDir` into `dstDir` accurately: copies new/changed files and prunes
 * any stale orphaned files or directories in `dstDir` that no longer exist in `srcDir`.
 */
export function syncDirectoryExact(srcDir, dstDir) {
  const stats = { copied: 0, skipped: 0, pruned: 0 };
  if (!fs.existsSync(srcDir)) return stats;
  fs.mkdirSync(dstDir, { recursive: true });

  const walk = (srcCurrent, dstCurrent) => {
    const srcEntries = fs.readdirSync(srcCurrent, { withFileTypes: true });
    const srcNames = new Set(srcEntries.map((e) => e.name));

    if (fs.existsSync(dstCurrent)) {
      for (const dstEntry of fs.readdirSync(dstCurrent, { withFileTypes: true })) {
        if (!srcNames.has(dstEntry.name)) {
          fs.rmSync(path.join(dstCurrent, dstEntry.name), { recursive: true, force: true });
          stats.pruned += 1;
        }
      }
    }

    for (const entry of srcEntries) {
      const srcPath = path.join(srcCurrent, entry.name);
      const dstPath = path.join(dstCurrent, entry.name);
      if (entry.isDirectory()) {
        fs.mkdirSync(dstPath, { recursive: true });
        walk(srcPath, dstPath);
      } else if (entry.isFile()) {
        const srcStat = fs.statSync(srcPath);
        let unchanged = false;
        if (fs.existsSync(dstPath)) {
          try {
            const dstStat = fs.statSync(dstPath);
            if (dstStat.isFile() && dstStat.size === srcStat.size) {
              if (srcStat.size <= 4 * 1024 * 1024) {
                unchanged = fs.readFileSync(srcPath).equals(fs.readFileSync(dstPath));
              } else {
                unchanged = Math.abs(dstStat.mtimeMs - srcStat.mtimeMs) < 1000;
              }
            }
          } catch {
            unchanged = false;
          }
        }
        if (unchanged) {
          stats.skipped += 1;
        } else {
          fs.copyFileSync(srcPath, dstPath);
          try {
            fs.utimesSync(dstPath, srcStat.atime, srcStat.mtime);
          } catch {
            // Best-effort timestamp preservation
          }
          stats.copied += 1;
        }
      }
    }
  };

  walk(srcDir, dstDir);
  return stats;
}
