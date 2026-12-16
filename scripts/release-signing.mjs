#!/usr/bin/env node
/**
 * Windows Authenticode code signing resolver, runner, and verifier for Kite Code releases.
 *
 * Supported backends (in precedence order):
 *   1. Custom sign command (`KITE_WIN_SIGN_COMMAND` or `--sign-command=...`, must contain `%1`).
 *   2. Microsoft Trusted Signing (`KITE_TRUSTED_SIGNING_ENDPOINT`,
 *      `KITE_TRUSTED_SIGNING_ACCOUNT`, `KITE_TRUSTED_SIGNING_PROFILE`, optional
 *      `KITE_TRUSTED_SIGNING_DLIB`).
 *   3. Windows Certificate Store thumbprint (`KITE_WIN_CERT_THUMBPRINT`).
 *   4. PFX / PKCS#12 file (`KITE_WIN_PFX_PATH` + `KITE_WIN_PFX_PASSWORD`).
 *
 * Security invariant: PFX passwords and signing credentials are never written
 * into temporary Tauri `--config` JSON files or logged to stdout/stderr. Tauri
 * invokes `node "<this-script>" --sign-file "%1"`, which reads credentials from
 * `process.env` and passes them directly to `signtool.exe` via argv (no shell).
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const THIS_SCRIPT_PATH = path.resolve(fileURLToPath(import.meta.url));
const DEFAULT_TIMESTAMP_DIGICERT = 'http://timestamp.digicert.com';
const DEFAULT_TIMESTAMP_TRUSTED_SIGNING = 'http://timestamp.acs.microsoft.com';
const HEX_THUMBPRINT_RE = /^[0-9a-fA-F]{40}$|^[0-9a-fA-F]{64}$/;

function readCliFlagValue(argv, name) {
  const prefix = `--${name}=`;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (typeof arg !== 'string') continue;
    if (arg.startsWith(prefix)) {
      return arg.slice(prefix.length);
    }
    if (arg === `--${name}`) {
      const next = argv[i + 1];
      if (typeof next === 'string' && !next.startsWith('--')) {
        return next;
      }
      return '';
    }
  }
  return '';
}

function assertValidTimestampUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid Windows Authenticode timestamp URL: '${trimmed}'.`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Windows Authenticode timestamp URL must use http:// or https:// (received '${trimmed}').`);
  }
  return parsed.toString().replace(/\/+$/, '');
}

export function buildUnifiedSignCommand(scriptPath = THIS_SCRIPT_PATH, nodeExecPath = process.execPath) {
  return `"${nodeExecPath}" "${scriptPath}" --sign-file "%1"`;
}

/**
 * Resolves Windows Authenticode signing configuration from environment variables and CLI args.
 */
export function resolveWindowsSigningConfig(env = process.env, argv = [], options = {}) {
  const scriptPath = options.scriptPath || THIS_SCRIPT_PATH;
  const nodeExecPath = options.nodeExecPath || process.execPath;

  const customCmd = (readCliFlagValue(argv, 'sign-command') || env.KITE_WIN_SIGN_COMMAND || '').trim();
  if (customCmd) {
    if (!customCmd.includes('%1')) {
      throw new Error(
        'KITE_WIN_SIGN_COMMAND / --sign-command must include the %1 target file placeholder required by Tauri.',
      );
    }
    return {
      enabled: true,
      mode: 'custom',
      label: 'Custom Windows sign command',
      signCommand: customCmd,
      timestampUrl: null,
    };
  }

  const tsEndpoint = (env.KITE_TRUSTED_SIGNING_ENDPOINT || '').trim();
  const tsAccount = (env.KITE_TRUSTED_SIGNING_ACCOUNT || '').trim();
  const tsProfile = (env.KITE_TRUSTED_SIGNING_PROFILE || '').trim();
  if (tsEndpoint || tsAccount || tsProfile) {
    const missing = [];
    if (!tsEndpoint) missing.push('KITE_TRUSTED_SIGNING_ENDPOINT');
    if (!tsAccount) missing.push('KITE_TRUSTED_SIGNING_ACCOUNT');
    if (!tsProfile) missing.push('KITE_TRUSTED_SIGNING_PROFILE');
    if (missing.length > 0) {
      throw new Error(
        `Incomplete Microsoft Trusted Signing configuration; missing: ${missing.join(', ')}.`,
      );
    }
    let parsedEndpoint;
    try {
      parsedEndpoint = new URL(tsEndpoint);
    } catch {
      throw new Error(`KITE_TRUSTED_SIGNING_ENDPOINT must be a valid https:// URL (received '${tsEndpoint}').`);
    }
    if (parsedEndpoint.protocol !== 'https:') {
      throw new Error(`KITE_TRUSTED_SIGNING_ENDPOINT must use https:// (received '${tsEndpoint}').`);
    }
    const timestampUrl = assertValidTimestampUrl(
      env.KITE_WIN_TIMESTAMP_URL || DEFAULT_TIMESTAMP_TRUSTED_SIGNING,
    );
    return {
      enabled: true,
      mode: 'trusted-signing',
      label: `Microsoft Trusted Signing (${tsAccount}/${tsProfile})`,
      signCommand: buildUnifiedSignCommand(scriptPath, nodeExecPath),
      timestampUrl,
      trustedSigning: {
        endpoint: parsedEndpoint.toString().replace(/\/+$/, ''),
        account: tsAccount,
        profile: tsProfile,
        dlibPath: (env.KITE_TRUSTED_SIGNING_DLIB || '').trim() || null,
      },
    };
  }

  const rawThumbprint = (env.KITE_WIN_CERT_THUMBPRINT || '').trim().replace(/\s+/g, '');
  if (rawThumbprint) {
    if (!HEX_THUMBPRINT_RE.test(rawThumbprint)) {
      throw new Error(
        'KITE_WIN_CERT_THUMBPRINT must be a 40-character SHA-1 or 64-character SHA-256 hex string.',
      );
    }
    const timestampUrl = assertValidTimestampUrl(
      env.KITE_WIN_TIMESTAMP_URL || DEFAULT_TIMESTAMP_DIGICERT,
    );
    return {
      enabled: true,
      mode: 'thumbprint',
      label: `Windows Certificate Store (${rawThumbprint.slice(0, 8)}...)`,
      signCommand: buildUnifiedSignCommand(scriptPath, nodeExecPath),
      timestampUrl,
      thumbprint: rawThumbprint.toUpperCase(),
      machineStore: /^(1|true|yes)$/i.test(String(env.KITE_WIN_CERT_MACHINE_STORE || '')),
    };
  }

  const pfxPath = (env.KITE_WIN_PFX_PATH || '').trim();
  if (pfxPath) {
    const timestampUrl = assertValidTimestampUrl(
      env.KITE_WIN_TIMESTAMP_URL || DEFAULT_TIMESTAMP_DIGICERT,
    );
    return {
      enabled: true,
      mode: 'pfx',
      label: `PFX Certificate (${path.basename(pfxPath)})`,
      signCommand: buildUnifiedSignCommand(scriptPath, nodeExecPath),
      timestampUrl,
      pfxPath,
      hasPassword: Boolean(env.KITE_WIN_PFX_PASSWORD),
    };
  }

  return {
    enabled: false,
    mode: 'none',
    label: 'Unsigned (no Windows Authenticode backend configured)',
    signCommand: null,
    timestampUrl: null,
  };
}

/**
 * Enforces Authenticode signing for `--channel public` unless `--allow-unsigned-public` is set.
 */
export function assertPublicSigningPolicy({
  channel = 'local',
  signingConfig,
  allowUnsignedPublic = false,
  platform = process.platform,
} = {}) {
  if (channel !== 'public' || platform !== 'win32') {
    return { allowed: true, warning: null };
  }
  if (signingConfig?.enabled) {
    return { allowed: true, warning: null };
  }
  if (allowUnsignedPublic) {
    return {
      allowed: true,
      warning:
        'Public release proceeding WITHOUT Windows Authenticode signing (--allow-unsigned-public). External users will see SmartScreen / Unknown Publisher warnings.',
    };
  }
  throw new Error(
    'Public Windows releases require Authenticode code signing to avoid SmartScreen and Defender false positives.\n' +
      'Configure one of:\n' +
      '  - Microsoft Trusted Signing: KITE_TRUSTED_SIGNING_ENDPOINT, KITE_TRUSTED_SIGNING_ACCOUNT, KITE_TRUSTED_SIGNING_PROFILE\n' +
      '  - Certificate Store:         KITE_WIN_CERT_THUMBPRINT\n' +
      '  - PFX file:                  KITE_WIN_PFX_PATH (+ optional KITE_WIN_PFX_PASSWORD)\n' +
      '  - Custom signer:             KITE_WIN_SIGN_COMMAND="... %1"\n' +
      'Or pass --allow-unsigned-public explicitly for internal/staging test builds.',
  );
}

export function locateSignTool(env = process.env, fsApi = fs) {
  const explicit = (env.KITE_WIN_SIGNTOOL_PATH || '').trim();
  if (explicit && fsApi.existsSync(explicit)) {
    return explicit;
  }

  const kitRoots = [
    path.join(env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Windows Kits', '10', 'bin'),
    path.join(env.ProgramFiles || 'C:\\Program Files', 'Windows Kits', '10', 'bin'),
  ];

  const found = [];
  for (const kitRoot of kitRoots) {
    if (!fsApi.existsSync(kitRoot)) continue;
    try {
      for (const entry of fsApi.readdirSync(kitRoot)) {
        const candidate = path.join(kitRoot, entry, 'x64', 'signtool.exe');
        if (fsApi.existsSync(candidate)) {
          found.push(candidate);
        }
      }
    } catch {
      // Ignore unreadable SDK folders.
    }
  }

  if (found.length > 0) {
    found.sort();
    return found[found.length - 1];
  }

  return 'signtool.exe';
}

export function locateTrustedSigningDlib(env = process.env, fsApi = fs) {
  const explicit = (env.KITE_TRUSTED_SIGNING_DLIB || '').trim();
  if (explicit && fsApi.existsSync(explicit)) {
    return explicit;
  }

  const candidates = [];
  if (env.LOCALAPPDATA) {
    candidates.push(
      path.join(
        env.LOCALAPPDATA,
        'Microsoft',
        'MicrosoftArtifactSigningClientTools',
        'Azure.CodeSigning.Dlib.dll',
      ),
      path.join(
        env.LOCALAPPDATA,
        'Microsoft',
        'TrustedSigningClientTools',
        'Azure.CodeSigning.Dlib.dll',
      ),
    );
  }
  if (env.USERPROFILE) {
    const nugetDir = path.join(
      env.USERPROFILE,
      '.nuget',
      'packages',
      'microsoft.trusted.signing.client',
    );
    if (fsApi.existsSync(nugetDir)) {
      try {
        const versions = fsApi.readdirSync(nugetDir).sort();
        for (let i = versions.length - 1; i >= 0; i -= 1) {
          candidates.push(
            path.join(nugetDir, versions[i], 'bin', 'x64', 'Azure.CodeSigning.Dlib.dll'),
          );
        }
      } catch {
        // Ignore unreadable NuGet cache.
      }
    }
  }

  for (const candidate of candidates) {
    if (fsApi.existsSync(candidate)) return candidate;
  }
  return null;
}

export function buildSignToolArgs(signingConfig, filePath, { env = process.env, dlibPath = null, metadataPath = null } = {}) {
  const target = path.resolve(filePath);
  const commonDescription = ['/d', 'Kite Code', '/du', 'https://kitecode.dev'];

  if (signingConfig.mode === 'trusted-signing') {
    if (!dlibPath) {
      throw new Error(
        'Azure.CodeSigning.Dlib.dll not found. Install Microsoft.Trusted.Signing.Client or set KITE_TRUSTED_SIGNING_DLIB.',
      );
    }
    if (!metadataPath) {
      throw new Error('Trusted Signing metadata JSON path is required.');
    }
    return [
      'sign',
      '/v',
      '/fd',
      'SHA256',
      '/tr',
      signingConfig.timestampUrl,
      '/td',
      'SHA256',
      '/dlib',
      dlibPath,
      '/dmdf',
      metadataPath,
      ...commonDescription,
      target,
    ];
  }

  if (signingConfig.mode === 'thumbprint') {
    const args = ['sign', '/fd', 'SHA256', '/sha1', signingConfig.thumbprint];
    if (signingConfig.machineStore) {
      args.push('/sm');
    }
    args.push('/tr', signingConfig.timestampUrl, '/td', 'SHA256', ...commonDescription, target);
    return args;
  }

  if (signingConfig.mode === 'pfx') {
    const args = ['sign', '/fd', 'SHA256', '/f', signingConfig.pfxPath];
    const password = env.KITE_WIN_PFX_PASSWORD || '';
    if (password) {
      args.push('/p', password);
    }
    args.push('/tr', signingConfig.timestampUrl, '/td', 'SHA256', ...commonDescription, target);
    return args;
  }

  throw new Error(`Unsupported signtool mode: '${signingConfig.mode}'.`);
}

export function signWindowsBinary(filePath, signingConfig, { env = process.env, fsApi = fs, execFile = execFileSync } = {}) {
  const target = path.resolve(filePath);
  if (!fsApi.existsSync(target)) {
    throw new Error(`Cannot sign missing binary: ${target}`);
  }
  if (!signingConfig?.enabled) {
    return { signed: false, skipped: true, file: target };
  }

  if (signingConfig.mode === 'custom') {
    const expanded = signingConfig.signCommand.replaceAll('%1', target);
    execFile('cmd.exe', ['/d', '/s', '/c', expanded], {
      env,
      stdio: 'inherit',
      windowsHide: true,
    });
    return { signed: true, skipped: false, file: target, mode: 'custom' };
  }

  const signToolPath = locateSignTool(env, fsApi);
  let tempMetaPath = null;
  try {
    let dlibPath = null;
    if (signingConfig.mode === 'trusted-signing') {
      dlibPath = locateTrustedSigningDlib(env, fsApi);
      tempMetaPath = path.join(os.tmpdir(), `kite-trusted-signing-${process.pid}-${Date.now()}.json`);
      const metadata = {
        Endpoint: signingConfig.trustedSigning.endpoint,
        CodeSigningAccountName: signingConfig.trustedSigning.account,
        CertificateProfileName: signingConfig.trustedSigning.profile,
      };
      fsApi.writeFileSync(tempMetaPath, JSON.stringify(metadata, null, 2), 'utf8');
    }

    const args = buildSignToolArgs(signingConfig, target, {
      env,
      dlibPath,
      metadataPath: tempMetaPath,
    });

    execFile(signToolPath, args, {
      env,
      stdio: 'inherit',
      windowsHide: true,
    });
    return { signed: true, skipped: false, file: target, mode: signingConfig.mode };
  } finally {
    if (tempMetaPath) {
      try {
        fsApi.rmSync(tempMetaPath, { force: true });
      } catch {
        // Ignore cleanup errors.
      }
    }
  }
}

export function parseAuthenticodeCheckOutput(rawJson = '') {
  const trimmed = String(rawJson || '').trim();
  if (!trimmed) {
    throw new Error('Empty output from PowerShell Get-AuthenticodeSignature.');
  }
  const parsed = JSON.parse(trimmed);
  const status = String(parsed.Status ?? 'Unknown');
  const valid = status === 'Valid';
  return {
    valid,
    status,
    statusMessage: String(parsed.StatusMessage ?? ''),
    subject: parsed.Subject ? String(parsed.Subject) : null,
    thumbprint: parsed.Thumbprint ? String(parsed.Thumbprint) : null,
    timestamped: Boolean(parsed.Timestamped),
  };
}

export function verifyAuthenticodeSignature(filePath, { execFile = execFileSync } = {}) {
  const target = path.resolve(filePath);
  const escaped = target.replace(/'/g, "''");
  const psScript = [
    `$sig = Get-AuthenticodeSignature -LiteralPath '${escaped}';`,
    '[PSCustomObject]@{',
    'Status = [string]$sig.Status;',
    'StatusMessage = [string]$sig.StatusMessage;',
    'Subject = if ($sig.SignerCertificate) { [string]$sig.SignerCertificate.Subject } else { $null };',
    'Thumbprint = if ($sig.SignerCertificate) { [string]$sig.SignerCertificate.Thumbprint } else { $null };',
    'Timestamped = [bool]($null -ne $sig.TimeStamperCertificate)',
    '} | ConvertTo-Json -Compress',
  ].join(' ');

  const raw = execFile(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', psScript],
    {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    },
  );
  return parseAuthenticodeCheckOutput(raw);
}

function runCli() {
  const argv = process.argv.slice(2);
  const signFile = readCliFlagValue(argv, 'sign-file');
  const verifyFile = readCliFlagValue(argv, 'verify-file');

  if (signFile) {
    const config = resolveWindowsSigningConfig(process.env, argv);
    if (!config.enabled) {
      console.error('✖ [release-signing] No Windows Authenticode signing backend configured in environment.');
      process.exit(1);
    }
    try {
      signWindowsBinary(signFile, config);
      process.exit(0);
    } catch (err) {
      console.error(`✖ [release-signing] Signing failed: ${err instanceof Error ? err.message : String(err)}`);
      process.exit(1);
    }
  }

  if (verifyFile) {
    try {
      const result = verifyAuthenticodeSignature(verifyFile);
      console.log(JSON.stringify(result, null, 2));
      process.exit(result.valid ? 0 : 1);
    } catch (err) {
      console.error(`✖ [release-signing] Verification failed: ${err instanceof Error ? err.message : String(err)}`);
      process.exit(1);
    }
  }

  const config = resolveWindowsSigningConfig(process.env, argv);
  console.log(
    JSON.stringify(
      {
        enabled: config.enabled,
        mode: config.mode,
        label: config.label,
        timestampUrl: config.timestampUrl,
      },
      null,
      2,
    ),
  );
}

const isDirectExecution =
  process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isDirectExecution) {
  runCli();
}
