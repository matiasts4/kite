#!/usr/bin/env node
// One-command release: bump -> build -> sign -> latest.json -> publish.
//
//   npm run release -- patch                  # feed LOCAL (por defecto)
//   npm run release -- 1.2.0
//   npm run release -- patch --dry-run        # build + manifiestos en dist/release; restaura versión
//   npm run release -- patch --github         # publica en GitHub Releases (requiere gh + origin)
//   npm run release -- patch --channel=public # artefactos firmados para CDN/HTTPS sin feed local
//   flags: --notes="texto"  --skip-tests  --feed-url=http://host:puerto  --channel=local|public
//
// Modo local (por defecto): copia instalador + firma + latest.json a dist/feed/<producto>/ y
// ARRANCA SOLO el servidor de feed (scripts/feed-server.mjs) si no está corriendo.
// Requiere clave de firma (TAURI_SIGNING_PRIVATE_KEY o ~/.tauri/kite.key).

import { execSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { ensureFeedServer } from './feed-server.mjs';
import { cleanArtifacts, formatBytes } from './clean-artifacts.mjs';
import { matchesAnyGlob, resolveTargetFiles } from './quality/git-diff-files.mjs';
import {
  HIGH_FAN_IN_VITEST_PATTERNS,
  MAX_VITEST_RELATED_FILES,
  resolveAffectedVitestFiles,
} from './quality/verify-gate.mjs';
import {
  buildPublicGitHubReleaseNotes,
  buildTauriBuildOverrideConfig,
  buildUpdaterManifest,
  computeFileSha256,
  extractReleaseBumpArg,
  formatSha256File,
  parseGitHubRepoSlug,
  parseReleaseChannelOptions,
  resolveCargoTargetDir,
  resolveTauriOverrideConfigPath,
  syncDirectoryExact,
  verifySignatureContent,
} from './release-channel.mjs';
import {
  assertPublicSigningPolicy,
  resolveWindowsSigningConfig,
  signWindowsBinary,
  verifyAuthenticodeSignature,
} from './release-signing.mjs';
import { scanFilesWithDefender } from './quality/verify-defender.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const flag = (n, d) => (args.find((a) => a.startsWith(`--${n}=`)) || '').split('=').slice(1).join('=') || d;
const has = (n) => args.includes(`--${n}`);
const bumpArg = extractReleaseBumpArg(args, 'patch');
const dryRun = has('dry-run');
const github = has('github') && !dryRun;

const PRODUCTS = {
  studio: { label: 'Kite Code', file: 'Kite-Code', match: /Kite/i, extra: [] },
};

const releaseStart = Date.now();
const formatDuration = (ms) => {
  const totalSec = Math.round(ms / 1000);
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return min > 0 ? `${min}m ${sec}s` : `${sec}s`;
};
const step = (m) => console.log(`\n\x1b[36m▶ ${m}\x1b[0m`);
const run = (cmd, extraEnv = null) =>
  execSync(cmd, {
    cwd: root,
    stdio: 'inherit',
    windowsHide: true,
    ...(extraEnv ? { env: { ...process.env, ...extraEnv } } : {}),
  });
const runAsync = (cmd) =>
  new Promise((resolve, reject) => {
    const child = spawn(cmd, { cwd: root, shell: true, stdio: 'inherit', windowsHide: true });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`Command failed (${code}): ${cmd}`));
    });
  });
const out = (cmd) => execSync(cmd, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).trim();

const VERSION_FILES = [
  'package.json',
  'src-tauri/tauri.conf.json',
  'src-tauri/Cargo.toml',
  'src/lib/changelogData.ts',
  'CHANGELOG.md',
];
let originals = null;
const saveOriginals = () => {
  originals = Object.fromEntries(
    VERSION_FILES.filter((f) => fs.existsSync(path.join(root, f))).map((f) => [f, fs.readFileSync(path.join(root, f), 'utf8')])
  );
};
const restore = () => {
  if (originals) {
    for (const [f, content] of Object.entries(originals)) {
      fs.writeFileSync(path.join(root, f), content);
    }
  }
};
const fail = (m) => {
  restore();
  console.error(`\n\x1b[31m✖ RELEASE ABORTADO: ${m}\x1b[0m`);
  process.exit(1);
};

// ---- helpers de changelog y notas -------------------------------------------

function getChangelogEntry(filePath, version) {
  if (!fs.existsSync(filePath)) return null;
  const content = fs.readFileSync(filePath, 'utf8');
  const verPattern = new RegExp(`version:\\s*['"]${version.replace(/\\./g, '\\\\.')}['"]`);
  if (!verPattern.test(content)) return null;

  const startIdx = content.search(new RegExp(`{\\s*version:\\s*['"]${version.replace(/\\./g, '\\\\.')}['"]`));
  if (startIdx === -1) return null;
  const slice = content.slice(startIdx);
  const endMatch = slice.match(/\r?\n  \},/);
  const endIdx = endMatch ? endMatch.index : -1;
  const block = endIdx !== -1 ? slice.slice(0, endIdx + 5) : slice.slice(0, 2000);

  const titleMatch = block.match(/title:\s*['"]([^'"]+)['"]/);
  const title = titleMatch ? titleMatch[1] : `Kite Code v${version}`;

  const items = [];
  const itemRegex = /kind:\s*['"]([^'"]+)['"],\s*description:\s*['"]([^'"]+)['"]/g;
  let m;
  while ((m = itemRegex.exec(block)) !== null) {
    items.push({ kind: m[1], description: m[2] });
  }
  return { title, items };
}

function parseNotesToItems(rawNotes) {
  const lines = rawNotes
    .split(/\r?\n/)
    .map((l) => l.trim().replace(/^[-*•]\s*/, ''))
    .filter(Boolean);

  const items = [];
  for (const line of lines) {
    let kind = 'changed';
    let clean = line;

    if (/^(fixed|fix|bugfix|correccion|corregido)[:\s-]/i.test(line)) {
      kind = 'fixed';
      clean = line.replace(/^(fixed|fix|bugfix|correccion|corregido)[:\s-]*/i, '').trim();
    } else if (/^(added|add|feature|feat|nuevo|anadido|añadido)[:\s-]/i.test(line)) {
      kind = 'added';
      clean = line.replace(/^(added|add|feature|feat|nuevo|anadido|añadido)[:\s-]*/i, '').trim();
    } else if (/^(security|seguridad|sec)[:\s-]/i.test(line)) {
      kind = 'security';
      clean = line.replace(/^(security|seguridad|sec)[:\s-]*/i, '').trim();
    } else if (/^(changed|change|updated|update|refactor|cambio)[:\s-]/i.test(line)) {
      kind = 'changed';
      clean = line.replace(/^(changed|change|updated|update|refactor|cambio)[:\s-]*/i, '').trim();
    }
    if (clean) items.push({ kind, description: clean });
  }
  if (items.length === 0 && rawNotes.trim()) {
    items.push({ kind: 'changed', description: rawNotes.trim() });
  }
  return items;
}

function addChangelogEntry(filePath, { version, title, items, dateStr }) {
  if (!fs.existsSync(filePath)) return false;
  const content = fs.readFileSync(filePath, 'utf8');
  const targetRegex = /export const KITE_RELEASES: RawReleaseNote\[\] = \[\r?\n/;
  const match = content.match(targetRegex);
  if (!match) return false;
  const idx = match.index;
  const targetLen = match[0].length;
  const isCRLF = content.includes('\r\n');
  const eol = isCRLF ? '\r\n' : '\n';

  const itemsFormatted = items
    .map(
      (it) => `      {\n        kind: '${it.kind}',\n        description: '${it.description.replace(/'/g, "\\'")}',\n      },`
    )
    .join('\n')
    .replace(/\n/g, eol);

  const entry = `  {\n    version: '${version}',\n    tag: 'v${version}',\n    date: '${dateStr}',\n    title: '${title.replace(/'/g, "\\'")}',\n    items: [\n${itemsFormatted}\n    ],\n  },\n`.replace(/\n/g, eol);

  const newContent = content.slice(0, idx + targetLen) + entry + content.slice(idx + targetLen);
  fs.writeFileSync(filePath, newContent, 'utf8');
  return true;
}

function addMarkdownChangelogEntry(filePath, { version, title, items, isoDate }) {
  if (!fs.existsSync(filePath)) return false;
  const content = fs.readFileSync(filePath, 'utf8');
  const target = '## [';
  const idx = content.indexOf(target);
  if (idx === -1) return false;

  const grouped = { added: [], changed: [], fixed: [], security: [] };
  for (const it of items) {
    if (grouped[it.kind]) grouped[it.kind].push(it.description);
    else grouped.changed.push(it.description);
  }

  const isCRLF = content.includes('\r\n');
  const eol = isCRLF ? '\r\n' : '\n';

  let entry = `## [${version}] - ${isoDate}\n\n`;
  if (title) entry += `> ${title}\n\n`;
  if (grouped.added.length > 0) {
    entry += `### Added\n` + grouped.added.map((d) => `- ${d}`).join('\n') + '\n\n';
  }
  if (grouped.changed.length > 0) {
    entry += `### Changed\n` + grouped.changed.map((d) => `- ${d}`).join('\n') + '\n\n';
  }
  if (grouped.fixed.length > 0) {
    entry += `### Fixed\n` + grouped.fixed.map((d) => `- ${d}`).join('\n') + '\n\n';
  }
  if (grouped.security.length > 0) {
    entry += `### Security\n` + grouped.security.map((d) => `- ${d}`).join('\n') + '\n\n';
  }
  entry += '---\n\n';
  entry = entry.replace(/\n/g, eol);

  const newContent = content.slice(0, idx) + entry + content.slice(idx);
  fs.writeFileSync(filePath, newContent, 'utf8');
  return true;
}

function formatManifestNotes(title, items, fallback) {
  if (items && items.length > 0) {
    const bulletLines = items.map((it) => `- ${it.description}`).join('\n');
    return title ? `${title}\n\n${bulletLines}` : bulletLines;
  }
  return fallback || `Versión ${next}`;
}

// ---- preflight --------------------------------------------------------------
step('Preflight');
const which = flag('product', 'studio');
const selected = which === 'both' ? Object.keys(PRODUCTS) : [which];
if (selected.some((p) => !PRODUCTS[p])) fail(`--product inválido: ${which}`);

let channelOpts;
try {
  channelOpts = parseReleaseChannelOptions(args, process.env);
} catch (err) {
  fail(err instanceof Error ? err.message : String(err));
}
const channel = channelOpts.channel;
const feedBase = channelOpts.feedBase;

let signingConfig;
try {
  signingConfig = resolveWindowsSigningConfig(process.env, args);
  const policy = assertPublicSigningPolicy({
    channel,
    signingConfig,
    allowUnsignedPublic: has('allow-unsigned-public'),
  });
  if (policy.warning) {
    console.log(`\x1b[33m⚠ ${policy.warning}\x1b[0m`);
  }
} catch (err) {
  fail(err instanceof Error ? err.message : String(err));
}

const keyPath = path.join(os.homedir(), '.tauri', 'kite.key');
if (!process.env.TAURI_SIGNING_PRIVATE_KEY) {
  if (!fs.existsSync(keyPath)) fail(`Falta la clave de firma (${keyPath}). Genera una con: npx tauri signer generate`);
  process.env.TAURI_SIGNING_PRIVATE_KEY = fs.readFileSync(keyPath, 'utf8');
  process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD ??= '';
}

let repo = '';
if (github) {
  try { out('gh auth status'); } catch { fail('`gh` no está instalado o no ha iniciado sesión (gh auth login).'); }
  try { repo = parseGitHubRepoSlug(out('git remote get-url origin')); } catch { /* below */ }
  if (!repo) fail('No hay remote `origin` de GitHub. Añádelo o usa el modo local (sin --github).');
}

const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const cur = pkg.version.split('.').map(Number);
let next;
if (/^\d+\.\d+\.\d+$/.test(bumpArg)) next = bumpArg;
else if (bumpArg === 'major') next = `${cur[0] + 1}.0.0`;
else if (bumpArg === 'minor') next = `${cur[0]}.${cur[1] + 1}.0`;
else if (bumpArg === 'patch') next = `${cur[0]}.${cur[1]}.${cur[2] + 1}`;
else fail(`Versión inválida: ${bumpArg}`);
const gt = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]; return false; };
if (!gt(next, pkg.version)) fail(`La nueva versión (${next}) debe ser mayor que la actual (${pkg.version}).`);
const destLabel = dryRun
  ? `dry-run (${channel})`
  : github
    ? `GitHub ${repo} (${channel})`
    : channel === 'public'
      ? `public (${channelOpts.publicEndpoint})`
      : `feed local ${feedBase}`;
console.log(`Versión: ${pkg.version} → ${next} | productos: ${selected.join(', ')} | canal: ${channel} | destino: ${destLabel} | Authenticode: ${signingConfig.label}`);

// Guardar originales antes de cualquier modificación
saveOriginals();

// ---- changelog & release notes ----------------------------------------------
step(`Resolución de notas de versión v${next}`);

const changelogPath = path.join(root, 'src', 'lib', 'changelogData.ts');
const changelogMdPath = path.join(root, 'CHANGELOG.md');

let releaseTitle = flag('title', '');
let notesRaw = flag('notes', '');
const notesFile = flag('notes-file', '');
if (notesFile) {
  const p = path.resolve(root, notesFile);
  if (!fs.existsSync(p)) fail(`No existe el archivo de notas: ${notesFile}`);
  notesRaw = fs.readFileSync(p, 'utf8');
}

// 1. Comprobar si changelogData.ts ya tiene la entrada de esta versión
const existingChangelog = getChangelogEntry(changelogPath, next);

if (existingChangelog) {
  if (!releaseTitle) releaseTitle = existingChangelog.title;
  if (!notesRaw) {
    notesRaw = formatManifestNotes(existingChangelog.title, existingChangelog.items);
  }
} else if (!notesRaw && process.stdin.isTTY) {
  // Solicitud interactiva en consola si es TTY
  console.log(`\n\x1b[33mℹ Ingrese las notas para la versión v${next} (se incluirán en el feed y el changelog):\x1b[0m`);
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const question = (q) => new Promise((res) => rl.question(q, res));
  if (!releaseTitle) {
    releaseTitle = (await question('Título de la versión (ej: Mejoras en Terminal y Rendimiento): ')).trim();
  }
  console.log('Ingresa los cambios (uno por línea, o con prefijo feat:, fix:, change:). Línea vacía para terminar:');
  const lines = [];
  while (true) {
    const l = (await question('- ')).trim();
    if (!l) break;
    lines.push(l);
  }
  rl.close();
  if (lines.length > 0) {
    notesRaw = lines.join('\n');
  }
}

// 2. Validación estricta: NO se permiten notas vacías ni mensajes repetidos por defecto
if (!notesRaw && !existingChangelog) {
  fail(
    `No se proporcionaron notas para la versión v${next}.\n` +
    `Para garantizar la recopilación de información por versión y evitar mensajes repetidos, es obligatorio indicar qué cambios incluye la actualización.\n\n` +
    `Opciones:\n` +
    `  1. Registrar v${next} en 'src/lib/changelogData.ts' y 'CHANGELOG.md'.\n` +
    `  2. O pasar los flags al comando:\n` +
    `     npm run release -- ${bumpArg} --title="Título descriptivo" --notes="feat: descripción\\nfix: descripción"\n` +
    `  3. O usar un archivo de notas:\n` +
    `     npm run release -- ${bumpArg} --notes-file=./mis-notas.txt`
  );
}

// 3. Si no estaba en el changelog, agregarlo ahora antes del build
let finalItems = [];
if (!existingChangelog) {
  finalItems = parseNotesToItems(notesRaw);
  if (!releaseTitle) {
    releaseTitle = `Kite Code v${next}`;
  }
  const dateStr = new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  const isoDate = new Date().toISOString().split('T')[0];

  addChangelogEntry(changelogPath, {
    version: next,
    title: releaseTitle,
    items: finalItems,
    dateStr,
  });
  console.log(`✔ Actualizado 'src/lib/changelogData.ts' con la versión v${next}`);

  addMarkdownChangelogEntry(changelogMdPath, {
    version: next,
    title: releaseTitle,
    items: finalItems,
    isoDate,
  });
  console.log(`✔ Actualizado 'CHANGELOG.md' con la versión v${next}`);
} else {
  finalItems = existingChangelog.items;
  if (!releaseTitle) releaseTitle = existingChangelog.title;
}

// 4. Formatear notas para el manifiesto de actualización (latest.json)
const notes = formatManifestNotes(releaseTitle, finalItems, notesRaw);
console.log(`\n\x1b[32m✔ Notas preparadas para v${next} (${finalItems.length} cambios):\x1b[0m\n${notes}\n`);

const fast = has('fast') || has('quick');

if (!has('skip-tests')) {
  step('Verificación previa');
  const testsStart = Date.now();
  try {
    if (fast) {
      console.log('⚡ Modo rápido: ejecutando verify:ipc + tsc en paralelo y Vitest acotado a cambios en src/...');
      await Promise.all([
        runAsync('node scripts/quality/verify-ipc.mjs'),
        runAsync('npx tsc --noEmit'),
      ]);
      const changed = resolveTargetFiles(root, { scanDirs: ['src'] });
      const changedSrc = changed.files.filter(
        (f) => f.startsWith('src/') && /\.(ts|tsx|js|jsx|mjs|cjs)$/i.test(f) && fs.existsSync(path.join(root, f)),
      );
      const touchedI18n = changed.files.some((f) => f.startsWith('src/lib/i18n/'));
      const scopedSrc = changedSrc.filter((f) => !matchesAnyGlob(f, HIGH_FAN_IN_VITEST_PATTERNS));
      if (changedSrc.length === 0) {
        console.log('ℹ Sin cambios en código src/; omitiendo Vitest en modo --fast.');
      } else if (scopedSrc.length === 0 && touchedI18n) {
        run('npx vitest run --bail 1 src/lib/i18n/i18n.test.ts');
      } else if (scopedSrc.length > 0 && scopedSrc.length <= MAX_VITEST_RELATED_FILES && scopedSrc.join(' ').length <= 6000) {
        const targets = [...new Set([...scopedSrc, ...(touchedI18n ? ['src/lib/i18n/i18n.test.ts'] : [])])];
        const resolvedTests = resolveAffectedVitestFiles(root, targets);
        if (resolvedTests.length > 0) {
          run(`npx vitest run --bail 1 ${resolvedTests.join(' ')}`);
        } else {
          console.log('ℹ Ninguna suite Vitest importa los archivos modificados; omitiendo Vitest en modo --fast.');
        }
      } else {
        const changedTests = changedSrc.filter((f) => /\.(test|spec)\.(ts|tsx|js|jsx)$/i.test(f));
        if (changedTests.length > 0) {
          console.log(`ℹ ${changedSrc.length} archivos modificados en src/; ejecutando ${changedTests.length} suite(s) modificadas (usa --skip-tests si el ODD ya pasó).`);
          run(`npx vitest run --bail 1 ${changedTests.join(' ')}`);
        } else {
          console.log(`ℹ ${changedSrc.length} archivos modificados en src/; ejecutando vitest --changed (usa --skip-tests si el ODD ya pasó).`);
          run('npx vitest run --changed --bail 1');
        }
      }
    } else {
      run('node scripts/quality/verify-ipc.mjs');
      run('npm test -- --bail 1');
    }
    console.log(`✔ Tests completados (${formatDuration(Date.now() - testsStart)})`);
  } catch {
    fail('Los tests fallan. Corrige o usa --skip-tests.');
  }
}

// ---- higiene de dist/ (previene recursión matrioska en tauri-build) --------------
const distDir = path.join(root, 'dist');
if (fs.existsSync(distDir)) {
  for (const f of fs.readdirSync(distDir)) {
    if (f.endsWith('.exe') || f.endsWith('.zip') || f.endsWith('.sig') || f === 'feed' || f === 'release') {
      fs.rmSync(path.join(distDir, f), { recursive: true, force: true });
    }
  }
}

// ---- bump (única fuente: package.json) ------------------------------------------
step(`Bump a ${next}`);
const sub = (file, re, rep) => {
  const p = path.join(root, file);
  const t = fs.readFileSync(p, 'utf8');
  if (!re.test(t)) fail(`No pude actualizar la versión en ${file}`);
  const nextText = t.replace(re, rep);
  if (nextText !== t) fs.writeFileSync(p, nextText);
};
sub('package.json', /("version":\s*")[^"]+(")/, `$1${next}$2`);
sub('src-tauri/tauri.conf.json', /("version":\s*")[^"]+(")/, `$1${next}$2`);
sub('src-tauri/Cargo.toml', /(^version\s*=\s*")[^"]+(")/m, `$1${next}$2`);

// ---- build + manifiestos ----------------------------------------------------------
const outDir = path.join(root, 'releases', `v${next}`);
fs.mkdirSync(outDir, { recursive: true });
const cargoTargetDir = resolveCargoTargetDir(root, process.env);
const releaseTargetDir = path.join(cargoTargetDir, 'release');
const bundleDir = path.join(releaseTargetDir, 'bundle', 'nsis');
const built = [];

for (const key of selected) {
  const prod = PRODUCTS[key];
  step(`Build ${prod.label}`);
  const buildStart = Date.now();
  let overrideConfigPath = null;
  try {
    const extraArgs = [...prod.extra];
    const skipFrontend = has('skip-frontend');
    if (skipFrontend) {
      if (!fs.existsSync(path.join(root, 'dist', 'index.html'))) {
        fail('--skip-frontend requiere un build previo en dist/index.html.');
      }
      console.log('⚡ Reutilizando dist/ existente (--skip-frontend).');
    }
    const overrideConfig = buildTauriBuildOverrideConfig({
      channel,
      localEndpoint: channel === 'local' ? `${channelOpts.feedBase}/${key}/latest.json` : null,
      publicEndpoint: channelOpts.publicEndpoint,
      skipFrontend,
      windowsSignCommand: signingConfig.enabled ? signingConfig.signCommand : null,
    });
    if (overrideConfig) {
      overrideConfigPath = resolveTauriOverrideConfigPath(os.tmpdir(), key, overrideConfig);
      fs.writeFileSync(overrideConfigPath, JSON.stringify(overrideConfig, null, 2), 'utf8');
      extraArgs.push('--config', `"${overrideConfigPath}"`);
      if (channel === 'public') {
        console.log(`🌐 Override temporal de updater (--channel public): ${channelOpts.publicEndpoint}`);
      }
      if (signingConfig.enabled) {
        console.log(`🔏 Firma Authenticode activa (${signingConfig.label})`);
      }
    }
    const useLocalIncremental = channel === 'local' && !github && !has('no-incremental');
    if (useLocalIncremental) {
      console.log('⚡ Perfil local incremental activo (CARGO_PROFILE_RELEASE_INCREMENTAL=true)');
    }
    run(
      `npx tauri build --bundles nsis --features custom-protocol --ci ${extraArgs.join(' ')}`,
      useLocalIncremental ? { CARGO_PROFILE_RELEASE_INCREMENTAL: 'true' } : null,
    );
  } catch {
    fail(`Falló el build de ${prod.label}. Versión restaurada.`);
  } finally {
    if (overrideConfigPath) {
      try { fs.rmSync(overrideConfigPath, { force: true }); } catch { /* ignore */ }
    }
  }

  const allFiles = fs.readdirSync(bundleDir);
  let artifact = allFiles.find((f) => f.includes(next) && prod.match.test(f) && f.endsWith('.nsis.zip') && fs.existsSync(path.join(bundleDir, `${f}.sig`)));
  if (!artifact) {
    artifact = allFiles.find((f) => f.includes(next) && prod.match.test(f) && f.endsWith('.exe') && fs.existsSync(path.join(bundleDir, `${f}.sig`)));
  }
  if (!artifact) {
    artifact = allFiles.find((f) => f.endsWith(`_${next}_x64-setup.exe`) && prod.match.test(f));
  }
  if (!artifact) fail(`No encontré el artefacto ${prod.label} ${next} en ${bundleDir}`);

  let sigSrc = path.join(bundleDir, `${artifact}.sig`);
  if (!fs.existsSync(sigSrc) && artifact.endsWith('.exe')) {
    const zipSig = path.join(bundleDir, `${artifact.replace(/\.exe$/, '')}.nsis.zip.sig`);
    if (fs.existsSync(zipSig)) sigSrc = zipSig;
  }
  if (!fs.existsSync(sigSrc)) fail(`Falta firma para ${artifact} en ${bundleDir}`);

  const ext = path.extname(artifact) === '.zip' ? '.nsis.zip' : path.extname(artifact);
  const assetName = `${prod.file}_${next}_x64-setup${ext}`; // sin espacios
  fs.mkdirSync(outDir, { recursive: true });
  const assetOutPath = path.join(outDir, assetName);
  fs.copyFileSync(path.join(bundleDir, artifact), assetOutPath);
  if (signingConfig.enabled && process.platform === 'win32') {
    const verifyTargets = [
      path.join(releaseTargetDir, 'kite-code.exe'),
      ...(assetOutPath.endsWith('.exe') ? [assetOutPath] : []),
    ].filter((p) => fs.existsSync(p));
    for (const signedPath of verifyTargets) {
      let sigCheck;
      try {
        sigCheck = verifyAuthenticodeSignature(signedPath);
      } catch (err) {
        fail(`Error verificando firma Authenticode de ${path.basename(signedPath)}: ${err instanceof Error ? err.message : String(err)}`);
      }
      if (!sigCheck.valid) {
        fail(`Firma Authenticode inválida en ${path.basename(signedPath)}: ${sigCheck.status} (${sigCheck.statusMessage})`);
      }
      console.log(`✔ Authenticode válido: ${path.basename(signedPath)} (${sigCheck.subject || 'verified'}${sigCheck.timestamped ? ', timestamped' : ''})`);
    }
  }
  if (!has('skip-av-scan') && process.platform === 'win32') {
    const avTargets = [
      path.join(releaseTargetDir, 'kite-code.exe'),
      ...(assetOutPath.endsWith('.exe') ? [assetOutPath] : []),
    ].filter((p) => fs.existsSync(p));
    const avReport = scanFilesWithDefender(avTargets);
    if (!avReport.ok) {
      const flagged = avReport.results
        .filter((r) => !r.clean)
        .map((r) => `${path.basename(r.file)} (${r.summary})`)
        .join('; ');
      fail(`Windows Defender marcó artefacto(s) de release: ${flagged}. Corrige la detección o usa --skip-av-scan bajo tu responsabilidad.`);
    }
    if (!avReport.skipped) {
      console.log(`✔ Windows Defender limpio (${avReport.scanned} binario(s) verificados)`);
    }
  }
  let signature;
  try {
    signature = verifySignatureContent(fs.readFileSync(sigSrc, 'utf8'), assetName);
  } catch (err) {
    fail(err instanceof Error ? err.message : String(err));
  }
  fs.writeFileSync(path.join(outDir, `${assetName}.sig`), signature);
  const sha256 = computeFileSha256(assetOutPath);
  fs.writeFileSync(path.join(outDir, `${assetName}.sha256`), formatSha256File(sha256, assetName), 'utf8');

  let base;
  if (github) {
    base = `https://github.com/${repo}/releases/download/v${next}`;
  } else if (channel === 'public') {
    if (!channelOpts.publicAssetBase) {
      fail('No se pudo resolver la URL base HTTPS de descarga para --channel public. Define KITE_PUBLIC_ASSET_BASE_URL o --public-asset-base.');
    }
    base = channelOpts.publicAssetBase;
  } else {
    base = `${feedBase}/${key}`;
  }

  let manifest;
  try {
    manifest = buildUpdaterManifest({
      version: next,
      notes,
      pubDate: new Date().toISOString(),
      signature,
      assetUrl: `${base}/${assetName}`,
      channel,
    });
  } catch (err) {
    fail(err instanceof Error ? err.message : String(err));
  }

  const mName = github ? `latest-${key}.json` : 'latest.json';
  const manifestJson = JSON.stringify(manifest, null, 2);
  fs.writeFileSync(path.join(outDir, `${key}-${mName}`), manifestJson);
  if (channel === 'public') {
    fs.writeFileSync(path.join(outDir, 'latest.json'), manifestJson);
  }
  built.push({ key, assetName, sha256, mName, manifest, assetBaseUrl: base });
  console.log(`✔ ${assetName} (${formatDuration(Date.now() - buildStart)})`);
}

function pruneOldArtifacts(dir, keepCount = 2) {
  if (!fs.existsSync(dir)) return;
  const exes = fs.readdirSync(dir)
    .filter((f) => f.endsWith('.exe'))
    .map((f) => ({
      name: f,
      time: fs.statSync(path.join(dir, f)).mtimeMs,
    }))
    .sort((a, b) => b.time - a.time);

  const toRemove = exes.slice(keepCount);
  for (const item of toRemove) {
    try {
      fs.rmSync(path.join(dir, item.name), { force: true });
      const sig = path.join(dir, `${item.name}.sig`);
      if (fs.existsSync(sig)) fs.rmSync(sig, { force: true });
      console.log(`🧹 Podado instalador antiguo: ${item.name}`);
    } catch { /* ignore */ }
  }
}

// ---- publicar ------------------------------------------------------------------------
if (dryRun) {
  restore();
  console.log(`\n\x1b[32m✔ Dry-run OK en ${formatDuration(Date.now() - releaseStart)}. Artefactos en ${outDir} (versión restaurada, nada publicado).\x1b[0m`);
  process.exit(0);
}

pruneOldArtifacts(bundleDir, 1);

try {
  const cleanSummary = cleanArtifacts({ repoRoot: root, includeTemp: true, quiet: true });
  if (cleanSummary.reclaimedBytes > 0) {
    console.log(`🧹 Podados artefactos obsoletos de build/temp: ${formatBytes(cleanSummary.reclaimedBytes)} (${cleanSummary.removedEntries} entradas)`);
  }
} catch { /* non-fatal post-release hygiene */ }

if (github) {
  step('Commit + tag + push');
  const publishStart = Date.now();
  const files = 'package.json src-tauri/tauri.conf.json src-tauri/Cargo.toml src-tauri/Cargo.lock src/lib/changelogData.ts CHANGELOG.md';
  run(`git commit -m "chore(release): v${next}" --only ${files}`);
  run(`git tag v${next}`);
  run(`git push origin HEAD v${next}`);
  step('Crear GitHub Release');
  const noteFile = path.join(outDir, 'NOTES.md');
  const ghNotes =
    channel === 'public'
      ? buildPublicGitHubReleaseNotes({
          version: next,
          title: releaseTitle,
          items: finalItems,
          assets: built,
          authenticodeEnabled: signingConfig.enabled,
        })
      : notes;
  fs.writeFileSync(noteFile, ghNotes, 'utf8');
  const assetSet = new Set(
    built.flatMap((b) => [
      path.join(outDir, b.assetName),
      path.join(outDir, `${b.assetName}.sha256`),
      path.join(outDir, `${b.assetName}.sig`),
      ...(channel === 'public' && built.length === 1 ? [] : [path.join(outDir, `${b.key}-${b.mName}`)]),
    ]),
  );
  if (channel === 'public') {
    assetSet.add(path.join(outDir, 'latest.json'));
  }
  const assets = [...assetSet];
  const ghTitle =
    channel === 'public' && !signingConfig.enabled
      ? `Kite Code v${next} (Windows x64 Preview)`
      : `Kite Code v${next}`;
  const r = spawnSync('gh', ['release', 'create', `v${next}`, ...assets, '--title', ghTitle, '--notes-file', noteFile], { cwd: root, stdio: 'inherit', windowsHide: true });
  if (r.status !== 0) { console.error('gh release create falló. Artefactos en ' + outDir); process.exit(1); }
  console.log(`\n\x1b[32m✔ Release v${next} publicada en GitHub (${formatDuration(Date.now() - publishStart)} | Total: ${formatDuration(Date.now() - releaseStart)}).\x1b[0m`);
  process.exit(0);
}

if (channel === 'public') {
  step('Resumen de release pública (--channel public)');
  const summaryPath = path.join(outDir, 'channel-summary.json');
  fs.writeFileSync(
    summaryPath,
    JSON.stringify(
      {
        version: next,
        channel: 'public',
        updaterEndpoint: channelOpts.publicEndpoint,
        assetBaseUrl: channelOpts.publicAssetBase,
        authenticode: {
          enabled: signingConfig.enabled,
          mode: signingConfig.mode,
          label: signingConfig.label,
        },
        generatedAt: new Date().toISOString(),
        artifacts: built.map((b) => ({
          product: b.key,
          installer: b.assetName,
          sha256: b.sha256,
          checksumFile: `${b.assetName}.sha256`,
          signature: `${b.assetName}.sig`,
          manifest: 'latest.json',
          productManifest: `${b.key}-${b.mName}`,
          assetUrl: b.manifest.platforms['windows-x86_64'].url,
        })),
      },
      null,
      2,
    ),
    'utf8',
  );
  console.log(`\n\x1b[32m✔ Artefactos públicos listos en ${outDir} (${formatDuration(Date.now() - releaseStart)}).\x1b[0m`);
  console.log('Próximos pasos para publicar en CDN / almacenamiento HTTPS:');
  console.log(`  1. Sube ${built.map((b) => b.assetName).join(', ')}, su archivo .sig y latest.json a: ${channelOpts.publicAssetBase}`);
  console.log(`  2. Verifica que ${channelOpts.publicEndpoint} sirva el latest.json publicado con HTTPS válido.`);
  console.log('  3. No se inició el feed local ni se modificó feed/studio/.');
  process.exit(0);
}

step('Publicar en feed local');
const publishStart = Date.now();

function pruneOldReleases(releasesDir, keepCount = 2) {
  if (!fs.existsSync(releasesDir)) return;
  const versions = fs.readdirSync(releasesDir)
    .map((d) => ({
      name: d,
      path: path.join(releasesDir, d),
      time: fs.statSync(path.join(releasesDir, d)).mtimeMs,
    }))
    .filter((d) => {
      try { return fs.statSync(d.path).isDirectory(); } catch { return false; }
    })
    .sort((a, b) => b.time - a.time);

  for (const oldVer of versions.slice(keepCount)) {
    try {
      fs.rmSync(oldVer.path, { recursive: true, force: true });
      console.log(`🧹 Podada release archivada antigua: ${oldVer.name}`);
    } catch { /* ignore */ }
  }
}

for (const b of built) {
  const dir = path.join(root, 'feed', b.key);
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(path.join(outDir, b.assetName), path.join(dir, b.assetName));
  fs.writeFileSync(path.join(dir, 'latest.json'), JSON.stringify(b.manifest, null, 2));
  pruneOldArtifacts(dir, 1);

  const installedAppDir = process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Kite Code') : '';
  if (installedAppDir && fs.existsSync(installedAppDir)) {
    const installedFeedDir = path.join(installedAppDir, 'feed', b.key);
    fs.mkdirSync(installedFeedDir, { recursive: true });
    fs.copyFileSync(path.join(outDir, b.assetName), path.join(installedFeedDir, b.assetName));
    fs.writeFileSync(path.join(installedFeedDir, 'latest.json'), JSON.stringify(b.manifest, null, 2));
    pruneOldArtifacts(installedFeedDir, 1);

    // Local channel only: sync on-demand Marketplace dist (catalogs + ZIP packs) alongside the
    // local updater feed so installed release builds can install Characters & Wallpapers locally
    // without bloating the NSIS installer.
    const localDistDir = path.join(root, 'template-packs', 'dist');
    if (fs.existsSync(localDistDir)) {
      const installedMarketplaceDir = path.join(installedAppDir, 'feed', 'marketplace');
      const syncStats = syncDirectoryExact(localDistDir, installedMarketplaceDir);
      console.log(
        `✔ Sincronizado Marketplace local en ${installedMarketplaceDir} (+${syncStats.copied} actualizados, ${syncStats.skipped} iguales, -${syncStats.pruned} huérfanos podados)`,
      );
    }
  }
}
pruneOldReleases(path.join(root, 'releases'), 2);

if (!has('no-kite-cli')) {
  step('Sincronizar CLI acompañante (kite.exe)');
  try {
    const cliStart = Date.now();
    run('cargo build --manifest-path src-tauri/Cargo.toml --release -p kite-cli --bin kite');
    const cliSrc = path.join(releaseTargetDir, process.platform === 'win32' ? 'kite.exe' : 'kite');
    if (fs.existsSync(cliSrc)) {
      if (signingConfig.enabled && process.platform === 'win32') {
        signWindowsBinary(cliSrc, signingConfig);
        const cliSig = verifyAuthenticodeSignature(cliSrc);
        if (!cliSig.valid) {
          throw new Error(`Firma Authenticode inválida en kite.exe (${cliSig.status})`);
        }
        console.log(`✔ Authenticode válido en kite.exe (${cliSig.subject || 'verified'})`);
      }
      if (!has('skip-av-scan') && process.platform === 'win32') {
        const cliAv = scanFilesWithDefender([cliSrc]);
        if (!cliAv.ok) {
          const summary = cliAv.results.filter((r) => !r.clean).map((r) => r.summary).join(', ');
          throw new Error(`Windows Defender marcó kite.exe (${summary}); omitiendo sincronización a AppData/LocalAppData`);
        }
        if (!cliAv.skipped) {
          console.log('✔ Windows Defender limpio en kite.exe');
        }
      }
      const syncTargets = [];
      if (process.env.LOCALAPPDATA) {
        const localDir = path.join(process.env.LOCALAPPDATA, 'Kite Code');
        if (fs.existsSync(localDir)) syncTargets.push(path.join(localDir, 'kite.exe'));
      }
      if (process.env.APPDATA) {
        const roamingDir = path.join(process.env.APPDATA, 'Kite Code');
        if (fs.existsSync(roamingDir)) {
          syncTargets.push(path.join(roamingDir, 'kite.exe'));
          const roamingBin = path.join(roamingDir, 'bin');
          if (fs.existsSync(roamingBin)) syncTargets.push(path.join(roamingBin, 'kite.exe'));
        }
      }
      for (const dst of syncTargets) {
        const tmpDst = `${dst}.new.tmp`;
        try {
          fs.copyFileSync(cliSrc, tmpDst);
          fs.renameSync(tmpDst, dst);
          console.log(`✔ Sincronizado ${dst}`);
        } catch (err) {
          try { if (fs.existsSync(tmpDst)) fs.rmSync(tmpDst, { force: true }); } catch { /* ignore */ }
          console.log(`\x1b[33m⚠ Omitido ${dst} (${err.code || err.message}; se actualizará al reiniciar Kite Code)\x1b[0m`);
        }
      }
      console.log(`✔ kite.exe listo (${formatDuration(Date.now() - cliStart)})`);
    }
  } catch (err) {
    console.log(`\x1b[33m⚠ No pude sincronizar kite.exe (${err.message}); continúa la publicación del feed.\x1b[0m`);
  }
}

const ok = await ensureFeedServer();
if (!ok) console.log('\x1b[33m⚠ No pude arrancar el feed server; ejecuta: npm run feed\x1b[0m');
for (const b of built) {
  try {
    const j = await (await fetch(`${feedBase}/${b.key}/latest.json`)).json();
    console.log(j.version === next ? `✔ ${b.key}: feed OK (${next})` : `⚠ ${b.key}: el feed sirve ${j.version}`);
  } catch (e) { console.log(`⚠ ${b.key}: no pude verificar el feed (${e.message})`); }
}
console.log(`\n\x1b[32m✔ v${next} publicada en el feed local (${formatDuration(Date.now() - publishStart)} | Total: ${formatDuration(Date.now() - releaseStart)}). Las apps instaladas la detectarán al abrir o desde "Buscar actualizaciones".\x1b[0m`);
