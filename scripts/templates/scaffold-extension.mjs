#!/usr/bin/env node
/**
 * 1-Command Extension Scaffold CLI (schemaVersion: 3)
 * Generates clean-room schema-valid Layout, Mod, or Plugin boilerplate.
 *
 * Usage:
 *   node scripts/templates/scaffold-extension.mjs \
 *     --kind layout|mod|plugin \
 *     --id <slug> \
 *     --name "<Display Name>" \
 *     [--description "..."] \
 *     [--out <dir>] \
 *     [--dry-run]
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const VALID_KINDS = ['layout', 'mod', 'plugin'];
export const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}$/;
export const RESERVED_SLUGS = new Set(['default', '.', '..']);

export function validateSlug(raw) {
  if (typeof raw !== 'string' || raw.length === 0) {
    throw new Error('Extension --id is required.');
  }
  if (raw.includes('/') || raw.includes('\\') || raw.includes('..')) {
    throw new Error(`Invalid extension id "${raw}": path traversal is not allowed.`);
  }
  if (RESERVED_SLUGS.has(raw)) {
    throw new Error(`Invalid extension id "${raw}": reserved identifier.`);
  }
  if (!SLUG_PATTERN.test(raw)) {
    throw new Error(
      `Invalid extension id "${raw}": must match ^[a-z0-9][a-z0-9-]{0,62}$ (lowercase alphanumeric and hyphens).`
    );
  }
  return raw;
}

export function toPascalCase(slug) {
  return slug
    .split('-')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join('');
}

export function parseCliArgs(argv) {
  const args = {
    kind: '',
    id: '',
    name: '',
    description: '',
    out: '',
    dryRun: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--dry-run') {
      args.dryRun = true;
      continue;
    }
    if (!token.startsWith('--')) continue;
    const eqIdx = token.indexOf('=');
    const key = eqIdx >= 0 ? token.slice(2, eqIdx) : token.slice(2);
    const value = eqIdx >= 0 ? token.slice(eqIdx + 1) : argv[i + 1];
    if (eqIdx < 0) {
      i += 1;
    }
    if (value === undefined) {
      throw new Error(`Missing value for --${key}`);
    }
    switch (key) {
      case 'kind':
        args.kind = value;
        break;
      case 'id':
        args.id = value;
        break;
      case 'name':
        args.name = value;
        break;
      case 'description':
        args.description = value;
        break;
      case 'out':
        args.out = value;
        break;
      default:
        throw new Error(`Unknown flag --${key}`);
    }
  }

  return args;
}

function defaultOutDir(kind, cwd) {
  switch (kind) {
    case 'layout':
      return path.resolve(cwd, 'template-packs/packs');
    case 'mod':
      return path.resolve(cwd, 'template-packs/mods');
    case 'plugin':
      return path.resolve(cwd, 'template-packs/plugins');
    default:
      return path.resolve(cwd, 'template-packs');
  }
}

function buildLayoutFiles({ id, name, description }) {
  const manifest = {
    schemaVersion: 3,
    id,
    name,
    version: '1.0.0',
    description:
      description ||
      `${name} composable workspace layout with paired companion surface and live thread stage.`,
    author: 'Kite Code',
    minKiteVersion: '0.1.0',
    tags: [id, 'composable', 'surface-tree'],
    preview: {
      wireframe: {
        sidebarPosition: 'left',
        dockPosition: 'right',
        surfaceStyle: 'flush-ide',
        stagePreset: 'default',
        stageArrangement: 'single',
        readingMeasure: 'fluid',
        statusBar: 'hidden',
        sidebarVariant: 'full',
        sidebarMode: 'files-first',
        sideDockSplit: false,
        bottomDrawerVisibility: 'closed',
        topBand: 'none',
        bottomBand: 'none',
        workspaceCompanion: 'code-editor-left',
        frameWorkspace: false,
        recommendedMods: [],
        accent: '#38bdf8',
        surface: '#0b1416',
        ink: '#e6f4f1',
        muted: '#132226',
        palette: ['#0b1416', '#132226', '#38bdf8', '#e6f4f1'],
        badge: 'V3',
      },
      swatches: ['#0b1416', '#132226', '#38bdf8', '#e6f4f1'],
    },
    shapes: {
      radiusPreset: 'default',
      borderProfile: 'hairline',
    },
    density: 'compact',
    surfaceStyle: {
      chrome: 'flush-ide',
      tabStrip: 'underline',
    },
    iconProfile: 'thin-editorial',
    layout: {
      stagePreset: 'default',
      stageArrangement: 'single',
      readingMeasure: 'fluid',
      sidebarPosition: 'left',
      sidebarVariant: 'full',
      sidebarMode: 'files-first',
      sidebarVisibility: 'visible',
      dockPosition: 'right',
      dockVisibility: 'hidden',
      sideDockSplit: false,
      bottomDrawer: {
        visibility: 'closed',
        heightPx: 200,
        defaultPanels: ['terminal'],
      },
      statusBar: 'hidden',
      proportions: {
        sidebarWidthPx: 236,
        dockRatioPct: 32,
        bottomDockHeightPx: 200,
      },
      surfaceTree: {
        kind: 'row',
        id: 'root-row',
        gapPx: 0,
        chrome: 'canvas',
        children: [
          {
            kind: 'surface',
            id: 'companion-pane',
            surface: 'files',
            title: 'Files',
            size: { weight: 1 },
            minPx: 260,
            resizable: true,
          },
          {
            kind: 'surface',
            id: 'main-workspace',
            surface: 'workspace',
            title: 'Workspace',
            size: { weight: 2 },
            minPx: 360,
          },
        ],
      },
      recommendedMods: [],
      defaultDockPanels: ['diffs', 'show'],
    },
    options: [
      {
        id: 'companion-surface',
        label: 'Companion view',
        kind: 'choice',
        defaultValue: 'files',
        choices: [
          {
            value: 'files',
            label: 'Files Explorer',
            patch: { shellComposition: { workspaceCompanion: 'code-editor-left' } },
          },
          {
            value: 'diffs',
            label: 'Diffs Review',
            patch: { shellComposition: { workspaceCompanion: 'code-editor-top' } },
          },
        ],
      },
      {
        id: 'sidebar-mode',
        label: 'Left sidebar',
        kind: 'choice',
        defaultValue: 'files-first',
        choices: [
          {
            value: 'files-first',
            label: 'Files Explorer',
            patch: { sidebarMode: 'files-first' },
          },
          {
            value: 'workspace-tree',
            label: 'Workspaces',
            patch: { sidebarMode: 'workspace-tree' },
          },
        ],
      },
    ],
    themeDefaults: {
      appearanceMode: 'dark',
      darkThemeId: 'catppuccin-mocha',
      lightThemeId: 'catppuccin-latte',
      backdropPreset: 'none',
      accent: '#38bdf8',
      surfaceTranslucent: false,
      surfaceOpacity: 94,
      surfaceBlur: 0,
      surfaceContrast: 64,
    },
  };

  return [
    {
      relativePath: 'template.json',
      content: `${JSON.stringify(manifest, null, 2)}\n`,
    },
  ];
}

function buildModFiles({ id, name, description }) {
  const pascal = toPascalCase(id);
  const componentName = `${pascal}Mod`;
  const manifest = {
    schemaVersion: 3,
    id,
    name,
    version: '1.0.0',
    description:
      description || `${name} Studio Instrument mod with overlay and palette integration.`,
    author: 'Kite Code',
    minKiteVersion: '0.1.0',
    category: 'workflow',
    runtimeKind: 'declarative',
    tags: [id, 'instrument'],
    iconName: 'activity',
    allowedRegions: ['right-dock', 'sidebar.mod-dock', 'bottom-drawer'],
    defaultRegion: 'right-dock',
    allowedSlots: ['right-dock', 'sidebar.mod-dock', 'bottom-drawer'],
    defaultSlots: ['right-dock'],
    dataSlices: ['agents', 'threads'],
    defaultScope: 'workspace',
    overlay: {
      kind: 'dialog',
      widthPx: 680,
      heightPx: 480,
      anchor: 'center',
      closeOnBackdrop: true,
    },
    paletteCommands: [
      {
        id: `${id}-open`,
        title: `Open ${name}`,
        subtitle: `Launch ${name} overlay`,
        keywords: [id, 'mod', 'instrument'],
        intent: {
          type: 'overlay.open',
          modId: id,
          title: name,
          overlayKind: 'dialog',
        },
      },
    ],
    configSchema: [
      {
        key: 'compactRows',
        label: 'Compact rows',
        description: 'Use compact density for instrument rows.',
        kind: 'boolean',
        defaultValue: true,
        scope: 'workspace',
      },
    ],
    widgets: [
      {
        id: `${id}-summary`,
        kind: 'status-pill',
        label: name,
        dataKey: 'threads.activeCount',
        tone: 'accent',
      },
    ],
  };

  const componentSource = `import React from 'react';
import {
  InstrumentEmpty,
  InstrumentHeader,
  InstrumentRow,
  InstrumentSection,
  InstrumentShell,
  InstrumentTelemetryStrip,
} from '../../../src/components/mods/kit/InstrumentPrimitives';

export interface ${componentName}Item {
  id: string;
  label: string;
  detail?: string;
  meta?: string;
}

export interface ${componentName}Props {
  items?: readonly ${componentName}Item[];
  onSelectItem?: (id: string) => void;
}

export const ${componentName}: React.FC<${componentName}Props> = ({
  items = [],
  onSelectItem,
}) => {
  return (
    <InstrumentShell surface="canvas" density="compact">
      <InstrumentHeader title="${name}" count={items.length} tone="accent" />
      <InstrumentTelemetryStrip
        items={[
          { label: 'Status', value: items.length > 0 ? 'Active' : 'Idle', tone: items.length > 0 ? 'ok' : 'neutral' },
          { label: 'Items', value: items.length },
        ]}
      />
      {items.length === 0 ? (
        <InstrumentEmpty
          title="No ${name} entries"
          hint="Entries will appear here as workspace activity updates."
        />
      ) : (
        <InstrumentSection title="Entries" divider={false}>
          {items.map((item) => (
            <InstrumentRow
              key={item.id}
              primary={item.label}
              secondary={item.detail}
              trailing={item.meta}
              onClick={onSelectItem ? () => onSelectItem(item.id) : undefined}
            />
          ))}
        </InstrumentSection>
      )}
    </InstrumentShell>
  );
};
`;

  const testSource = `import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ${componentName} } from './${componentName}';

describe('${componentName}', () => {
  it('renders empty state when no items are present', () => {
    render(<${componentName} />);
    expect(screen.getByRole('heading', { name: '${name}' })).toBeTruthy();
    expect(screen.getByText('No ${name} entries')).toBeTruthy();
  });

  it('renders rows and forwards selection clicks', () => {
    const onSelect = vi.fn();
    render(
      <${componentName}
        items={[{ id: 'item-1', label: 'Primary task', detail: 'Ready', meta: '1ms' }]}
        onSelectItem={onSelect}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Primary task/ }));
    expect(onSelect).toHaveBeenCalledWith('item-1');
  });
});
`;

  return [
    { relativePath: 'mod.json', content: `${JSON.stringify(manifest, null, 2)}\n` },
    { relativePath: `${componentName}.tsx`, content: componentSource },
    { relativePath: `${componentName}.test.tsx`, content: testSource },
  ];
}

function buildPluginFiles({ id, name, description }) {
  const manifest = {
    name: id,
    displayName: name,
    version: '1.0.0',
    category: 'developer-tools',
    description:
      description || `${name} plugin with declarative UI contributions and config schema.`,
    author: 'Kite Code',
    license: 'MIT',
    keywords: [id, 'plugin', 'kite'],
    uiContributions: [
      {
        id: `${id}-panel`,
        title: name,
        kind: 'sidecar-view',
        target: `${id}-sidecar`,
        placement: 'right-dock',
        paletteKeywords: [id, name.toLowerCase()],
      },
    ],
    configSchema: [
      {
        key: 'enabled',
        label: 'Enable integration',
        kind: 'boolean',
        defaultValue: true,
        secret: false,
      },
    ],
    sidecars: [
      {
        id: `${id}-sidecar`,
        displayName: `${name} Sidecar`,
        description: `Local sidecar service for ${name}.`,
        command: 'node',
        args: ['sidecar.mjs'],
        hasWebUi: false,
        views: [],
      },
    ],
    skills: [
      {
        id: `${id}-skill`,
        name,
        description: `Workflow guidance for ${name}.`,
        path: 'skills/SKILL.md',
      },
    ],
  };

  const readme = `# ${name}

${manifest.description}

## Structure

- \`plugin.json\`: Plugin manifest with \`uiContributions\`, \`configSchema\`, \`sidecars\`, and \`skills\` stubs.
`;

  return [
    { relativePath: 'plugin.json', content: `${JSON.stringify(manifest, null, 2)}\n` },
    { relativePath: 'README.md', content: readme },
  ];
}

export function scaffoldExtension({
  kind,
  id,
  name,
  description = '',
  outDir,
  dryRun = false,
  cwd = process.cwd(),
}) {
  if (!VALID_KINDS.includes(kind)) {
    throw new Error(`Invalid --kind "${kind}": expected one of ${VALID_KINDS.join(', ')}.`);
  }
  const safeId = validateSlug(id);
  const displayName = typeof name === 'string' && name.trim().length > 0 ? name.trim() : '';
  if (!displayName) {
    throw new Error('Extension --name is required.');
  }

  const baseOut = outDir ? path.resolve(cwd, outDir) : defaultOutDir(kind, cwd);
  const targetDir = path.resolve(baseOut, safeId);
  const relative = path.relative(baseOut, targetDir);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error(`Target directory escapes output root: ${targetDir}`);
  }

  const files =
    kind === 'layout'
      ? buildLayoutFiles({ id: safeId, name: displayName, description })
      : kind === 'mod'
        ? buildModFiles({ id: safeId, name: displayName, description })
        : buildPluginFiles({ id: safeId, name: displayName, description });

  const written = [];
  for (const file of files) {
    const absPath = path.join(targetDir, file.relativePath);
    if (!dryRun) {
      fs.mkdirSync(path.dirname(absPath), { recursive: true });
      fs.writeFileSync(absPath, file.content, 'utf8');
    }
    written.push({
      path: absPath,
      relativePath: file.relativePath,
      bytes: Buffer.byteLength(file.content, 'utf8'),
    });
  }

  return {
    kind,
    id: safeId,
    name: displayName,
    targetDir,
    dryRun,
    files: written,
  };
}

function isMainModule() {
  if (!process.argv[1]) return false;
  return import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
}

if (isMainModule()) {
  try {
    const parsed = parseCliArgs(process.argv.slice(2));
    const result = scaffoldExtension({
      kind: parsed.kind,
      id: parsed.id,
      name: parsed.name,
      description: parsed.description,
      outDir: parsed.out || undefined,
      dryRun: parsed.dryRun,
    });
    console.log(JSON.stringify(result, null, 2));
  } catch (err) {
    console.error(`[scaffold-extension] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
