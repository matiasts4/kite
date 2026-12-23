import { getManifestAllowedSlots, validateModManifest } from './modSchema';
import {
  matchesExtensionSlot,
  type KiteModManifest,
  type ModExtensionSlot,
  type ModRegion,
  type ModValidationResult,
  type RegisteredModEntry,
} from './modTypes';

export type { RegisteredModEntry };

export const MOD_REGISTRY_CHANGED_EVENT = 'kite:mod-registry-changed';

const OFFICIAL_QUOTAS_MOD: KiteModManifest = {
  schemaVersion: 2,
  id: 'quotas',
  name: 'Cuotas y Costos',
  version: '2.0.0',
  description:
    'Uso de cuotas por proveedor en vivo, cuenta regresiva de reinicio y telemetría compacta en barra de estado o pie lateral.',
  author: 'Kite Code',
  minKiteVersion: '0.1.0',
  category: 'telemetry',
  runtimeKind: 'declarative',
  tags: ['cuotas', 'telemetria', 'costos', 'oficial'],
  iconName: 'gauge',
  previewImageUrl: 'https://templates.kitecode.dev/v1/previews/mods/quotas.webp',
  previewImages: {
    default: 'https://templates.kitecode.dev/v1/previews/mods/quotas.webp',
    sidebar: 'https://templates.kitecode.dev/v1/previews/mods/quotas--sidebar.webp',
    context: 'https://templates.kitecode.dev/v1/previews/mods/quotas--context.webp',
  },
  previewImageSha256: '9ac8c02b29c68bd189720157a844a7269b4b09c51336aa3d33cf97f1b6e99ac5',
  allowedRegions: ['right-dock', 'sidebar'],
  defaultRegion: 'right-dock',
  allowedSlots: ['right-dock', 'sidebar.mod-dock'],
  defaultSlots: ['right-dock'],
  hasBuiltInPanel: true,
  dataSources: ['quotas'],
  dataSlices: ['quotas'],
  widgets: [
    {
      id: 'quotas-summary',
      kind: 'progress-meter',
      label: 'Uso de cuota',
      dataKey: 'quotas.summaryPct',
      secondaryDataKey: 'quotas.activeLabel',
      tone: 'accent',
      action: 'panel.open:quotas',
      actionLabel: 'Cuotas',
      compactInStatusBar: false,
      slots: ['right-dock', 'sidebar.mod-dock'],
      toneRules: [
        { when: { key: 'quotas.statusTone', op: 'eq', value: 'danger' }, tone: 'danger' },
        { when: { key: 'quotas.statusTone', op: 'eq', value: 'warn' }, tone: 'warn' },
        { when: { key: 'quotas.statusTone', op: 'eq', value: 'ok' }, tone: 'ok' },
      ],
    },
    {
      id: 'quotas-health-pill',
      kind: 'status-pill',
      label: 'Estado de cuota',
      dataKey: 'quotas.statusTone',
      tone: 'ok',
      action: 'panel.open:quotas',
      actionLabel: 'Estado',
      compactInStatusBar: false,
      slots: ['right-dock', 'sidebar.mod-dock'],
    },
  ],
};

const OFFICIAL_SKILLS_MOD: KiteModManifest = {
  schemaVersion: 2,
  id: 'skills',
  name: 'Skills y Macros Fijados',
  version: '2.0.0',
  description:
    'Barra rápida de skills fijados y macros de prompt en 1 clic para el Dock, la barra lateral y el compositor.',
  author: 'Kite Code',
  minKiteVersion: '0.1.0',
  category: 'workflow',
  runtimeKind: 'declarative',
  tags: ['skills', 'macros', 'acciones', 'oficial'],
  iconName: 'sparkles',
  previewImageUrl: 'https://templates.kitecode.dev/v1/previews/mods/skills.webp',
  previewImages: {
    default: 'https://templates.kitecode.dev/v1/previews/mods/skills.webp',
    sidebar: 'https://templates.kitecode.dev/v1/previews/mods/skills--sidebar.webp',
    composer: 'https://templates.kitecode.dev/v1/previews/mods/skills--composer.webp',
    context: 'https://templates.kitecode.dev/v1/previews/mods/skills--context.webp',
  },
  previewImageSha256: 'bd4908c1677813a5ad34d946dd0f973af0eb9d6adc8a8c459cbce2bf64fd7fb2',
  allowedRegions: ['right-dock', 'sidebar'],
  defaultRegion: 'right-dock',
  allowedSlots: ['right-dock', 'sidebar.mod-dock', 'composer.toolbar'],
  defaultSlots: ['right-dock'],
  hasBuiltInPanel: true,
  dataSources: ['skills', 'workspace'],
  dataSlices: ['skills'],
  configSchema: [
    {
      key: 'pinnedOnly',
      label: 'Solo skills fijados',
      description: 'Muestra únicamente skills fijados en la barra lateral y el compositor.',
      kind: 'boolean',
      defaultValue: false,
    },
    {
      key: 'pinnedTriggers',
      label: 'Triggers fijados',
      description: 'Triggers separados por coma para priorizar macros rápidos (ej. /plan, /review).',
      kind: 'string',
      defaultValue: '',
      maxLength: 200,
    },
    {
      key: 'maxMacros',
      label: 'Máximo de macros visibles',
      description: 'Cantidad máxima de skills mostrados en barra lateral y compositor.',
      kind: 'number',
      defaultValue: 6,
      min: 1,
      max: 8,
      step: 1,
    },
  ],
  widgets: [
    {
      id: 'skills-pinned-list',
      kind: 'item-list',
      label: 'Skills y macros fijados',
      itemsSource: 'skills',
      maxItems: 6,
      itemAction: {
        type: 'prompt.insert',
        params: { text: '{{trigger}} ' },
        label: 'Insertar',
      },
      slots: ['right-dock', 'sidebar.mod-dock', 'composer.toolbar'],
    },
    {
      id: 'skills-quick-open',
      kind: 'action-bar',
      label: 'Lanzador de Skills',
      dataKey: 'skills.totalCount',
      action: 'panel.open:skills',
      actionLabel: 'Abrir Skills',
      slots: ['right-dock', 'sidebar.mod-dock'],
    },
  ],
};

export const OFFICIAL_ODD_TRACKER_MOD: KiteModManifest = {
  schemaVersion: 2,
  id: 'odd-tracker',
  name: 'ODD Tracker',
  version: '2.0.0',
  description:
    'Seguimiento en vivo de especificaciones ODD del workspace, checklists T# y tareas pendientes.',
  author: 'Kite Code',
  minKiteVersion: '0.1.0',
  category: 'workflow',
  runtimeKind: 'declarative',
  tags: ['odd', 'specs', 'tareas', 'oficial'],
  iconName: 'list-todo',
  previewImageUrl: 'https://templates.kitecode.dev/v1/previews/mods/odd-tracker.webp',
  previewImages: {
    default: 'https://templates.kitecode.dev/v1/previews/mods/odd-tracker.webp',
    sidebar: 'https://templates.kitecode.dev/v1/previews/mods/odd-tracker--sidebar.webp',
    'status-bar': 'https://templates.kitecode.dev/v1/previews/mods/odd-tracker--status-bar.webp',
    context: 'https://templates.kitecode.dev/v1/previews/mods/odd-tracker--context.webp',
  },
  previewImageSha256: 'c651c91f4449e493bb77ddaac2a9f7bcc9427e595bb58e6c7e22961c782e5492',
  allowedRegions: ['right-dock', 'sidebar', 'status-bar'],
  defaultRegion: 'right-dock',
  allowedSlots: ['right-dock', 'bottom-drawer', 'sidebar.mod-dock', 'status-bar'],
  defaultSlots: ['right-dock'],
  hasBuiltInPanel: true,
  dataSources: ['tasks', 'workspace'],
  dataSlices: ['oddSpecs', 'tasks'],
  configSchema: [
    {
      key: 'includeInternal',
      label: 'Incluir ODDs internos (.kite/tasks)',
      description: 'Escanea especificaciones internas del workspace además de odd/tasks/*.md.',
      kind: 'boolean',
      defaultValue: false,
      scope: 'workspace',
    },
  ],
  widgets: [
    {
      id: 'odd-pending-tasks',
      kind: 'metric-row',
      label: 'Tareas ODD abiertas',
      dataKey: 'tasks.pendingCount',
      secondaryDataKey: 'workspace.name',
      tone: 'accent',
      action: 'panel.open:odd-tracker',
      actionLabel: 'ODD Tracker',
      compactInStatusBar: true,
    },
    {
      id: 'odd-open-panel',
      kind: 'action-bar',
      label: 'Progreso ODD',
      action: 'panel.open:odd-tracker',
      actionLabel: 'Abrir ODD Tracker',
    },
  ],
};

export const OFFICIAL_PROJECT_ROADMAP_MOD: KiteModManifest = {
  schemaVersion: 2,
  id: 'project-roadmap',
  name: 'Project Roadmap',
  version: '1.0.0',
  description:
    'Mapa maestro de módulos, límite WIP, progreso de ODDs y Memoria Base FTS5 compartida del workspace.',
  author: 'Kite Code',
  minKiteVersion: '0.1.0',
  category: 'workflow',
  runtimeKind: 'declarative',
  tags: ['roadmap', 'modulos', 'memoria', 'oficial'],
  iconName: 'layers',
  previewImageUrl: 'https://templates.kitecode.dev/v1/previews/mods/project-roadmap.webp',
  previewImages: {
    default: 'https://templates.kitecode.dev/v1/previews/mods/project-roadmap.webp',
    sidebar: 'https://templates.kitecode.dev/v1/previews/mods/project-roadmap--sidebar.webp',
    'status-bar': 'https://templates.kitecode.dev/v1/previews/mods/project-roadmap--status-bar.webp',
    context: 'https://templates.kitecode.dev/v1/previews/mods/project-roadmap--context.webp',
  },
  previewImageSha256: '9f5753923de0483851038758ed4ef3851e3dbcf8d99cea74cb965f1728adb6cf',
  allowedRegions: ['right-dock', 'sidebar', 'status-bar'],
  defaultRegion: 'right-dock',
  allowedSlots: ['right-dock', 'bottom-drawer', 'sidebar.mod-dock', 'status-bar'],
  defaultSlots: ['right-dock'],
  hasBuiltInPanel: true,
  dataSources: ['tasks', 'workspace'],
  dataSlices: ['oddSpecs', 'tasks'],
  widgets: [
    {
      id: 'roadmap-open-modules',
      kind: 'metric-row',
      label: 'Módulos y foco WIP',
      dataKey: 'tasks.inProgressCount',
      secondaryDataKey: 'workspace.name',
      tone: 'accent',
      action: 'panel.open:project-roadmap',
      actionLabel: 'Roadmap',
      compactInStatusBar: true,
    },
    {
      id: 'roadmap-open-panel',
      kind: 'action-bar',
      label: 'Roadmap del Proyecto',
      action: 'panel.open:project-roadmap',
      actionLabel: 'Abrir Roadmap',
    },
  ],
};

export const OFFICIAL_SHOW_MOD: KiteModManifest = {
  schemaVersion: 2,
  id: 'show',
  name: 'Show Canvas',
  version: '2.0.0',
  description:
    'Lienzo visual interactivo junto a conversaciones: gráficos, KPIs, tablas, diagramas, diffs y preguntas pendientes.',
  author: 'Kite Code',
  minKiteVersion: '0.1.0',
  category: 'workflow',
  runtimeKind: 'declarative',
  tags: ['show', 'graficos', 'diagramas', 'interactivo', 'oficial'],
  iconName: 'presentation',
  previewImageUrl: 'https://templates.kitecode.dev/v1/previews/mods/show.webp',
  previewImages: {
    default: 'https://templates.kitecode.dev/v1/previews/mods/show.webp',
    sidebar: 'https://templates.kitecode.dev/v1/previews/mods/show--sidebar.webp',
    'status-bar': 'https://templates.kitecode.dev/v1/previews/mods/show--status-bar.webp',
    context: 'https://templates.kitecode.dev/v1/previews/mods/show--context.webp',
  },
  previewImageSha256: 'f868a2ac93a1a5d57a7881a3d103246360ccfaf72e33ba483088c8d546682314',
  allowedRegions: ['right-dock', 'sidebar', 'status-bar'],
  defaultRegion: 'right-dock',
  allowedSlots: ['right-dock', 'bottom-drawer', 'sidebar.mod-dock', 'status-bar'],
  defaultSlots: ['right-dock'],
  hasBuiltInPanel: true,
  dataSources: ['threads', 'workspace'],
  dataSlices: ['asks', 'threads'],
  widgets: [
    {
      id: 'show-pending-questions',
      kind: 'status-pill',
      label: 'Preguntas Show',
      itemsSource: 'asks',
      tone: 'warn',
      action: 'panel.open:show',
      actionLabel: 'Show',
      compactInStatusBar: true,
      showWhen: { key: 'asks.length', op: 'gt', value: 0 },
      slots: ['status-bar'],
    },
    {
      id: 'show-open-panel',
      kind: 'action-bar',
      label: 'Lienzo Show',
      action: 'panel.open:show',
      actionLabel: 'Abrir Show',
      slots: ['right-dock', 'sidebar.mod-dock'],
    },
  ],
};

export const OFFICIAL_PROMPTS_MOD: KiteModManifest = {
  schemaVersion: 2,
  id: 'prompts',
  name: 'Prompts',
  version: '2.0.0',
  description:
    'Biblioteca de prompts reutilizables y plantillas rápidas en el Dock o la barra lateral.',
  author: 'Kite Code',
  minKiteVersion: '0.1.0',
  category: 'workflow',
  runtimeKind: 'declarative',
  tags: ['prompts', 'plantillas', 'macros', 'oficial'],
  iconName: 'notebook-pen',
  allowedRegions: ['right-dock', 'sidebar'],
  defaultRegion: 'right-dock',
  allowedSlots: ['right-dock', 'sidebar.mod-dock'],
  defaultSlots: ['right-dock'],
  hasBuiltInPanel: true,
  dataSources: ['workspace'],
  widgets: [
    {
      id: 'prompts-open-panel',
      kind: 'action-bar',
      label: 'Biblioteca de Prompts',
      action: 'panel.open:prompts',
      actionLabel: 'Abrir Prompts',
      slots: ['right-dock', 'sidebar.mod-dock'],
    },
  ],
};

export const OFFICIAL_KITESPACE_SLOTS_MOD: KiteModManifest = {
  schemaVersion: 2,
  id: 'kitespace-slots',
  name: 'KiteSpace Slots',
  version: '1.0.0',
  description:
    'Backend activo (Native Git o KiteSpace), estrategia detectada, conteo de slots warm/leased/dirty, cambio rápido y Prune slots.',
  author: 'Kite Code',
  minKiteVersion: '0.1.0',
  category: 'telemetry',
  runtimeKind: 'declarative',
  tags: ['kitespace', 'slots', 'worktrees', 'titlebar', 'oficial'],
  iconName: 'layers',
  allowedRegions: ['status-bar', 'right-dock', 'sidebar'],
  defaultRegion: 'status-bar',
  allowedSlots: ['titlebar.pill', 'status-bar', 'right-dock', 'sidebar.mod-dock'],
  defaultSlots: ['titlebar.pill'],
  dataSources: ['workspace'],
  dataSlices: ['git', 'session'],
  widgets: [
    {
      id: 'kitespace-slots-pill',
      kind: 'status-pill',
      label: 'KiteSpace Slots',
      dataKey: 'workspace.name',
      tone: 'accent',
      compactInStatusBar: true,
      slots: ['titlebar.pill', 'status-bar', 'right-dock', 'sidebar.mod-dock'],
    },
  ],
};

export const OFFICIAL_PEER_RADAR_MINI_MOD: KiteModManifest = {
  schemaVersion: 2,
  id: 'peer-radar-mini',
  name: 'Peer Radar Mini',
  version: '1.0.0',
  description:
    'Radar compacto para StatusBar y Dock con transacciones activas, presupuesto de tokens, alertas de overlap y conflictos semánticos.',
  author: 'Kite Code',
  minKiteVersion: '0.1.0',
  category: 'telemetry',
  runtimeKind: 'declarative',
  tags: ['kitespace', 'radar', 'swarm', 'titlebar', 'oficial'],
  iconName: 'radar',
  allowedRegions: ['status-bar', 'right-dock', 'sidebar'],
  defaultRegion: 'status-bar',
  allowedSlots: ['titlebar.pill', 'status-bar', 'right-dock', 'sidebar.mod-dock'],
  defaultSlots: ['titlebar.pill'],
  dataSources: ['workspace'],
  dataSlices: ['git', 'session', 'threads'],
  configSchema: [
    {
      key: 'maxTokens',
      label: 'Presupuesto de tokens',
      description: 'Límite máximo de tokens del snapshot compacto de Peer Radar.',
      kind: 'number',
      defaultValue: 250,
      min: 80,
      max: 1000,
      step: 10,
    },
  ],
  widgets: [
    {
      id: 'peer-radar-mini-pill',
      kind: 'status-pill',
      label: 'Peer Radar Mini',
      dataKey: 'workspace.name',
      tone: 'accent',
      compactInStatusBar: true,
      slots: ['titlebar.pill', 'status-bar', 'right-dock', 'sidebar.mod-dock'],
    },
  ],
};

export const OFFICIAL_KITESPACE_BRIDGE_MOD: KiteModManifest = {
  schemaVersion: 2,
  id: 'kitespace-bridge',
  name: 'Space × Context Pulse',
  version: '1.0.0',
  description:
    'Pulso unificado de slots de KiteSpace y motor kite-ctx con estado del daemon, ahorro de tokens, tasa de caché y refresh manual.',
  author: 'Kite Code',
  minKiteVersion: '0.1.0',
  category: 'telemetry',
  runtimeKind: 'declarative',
  tags: ['kitespace', 'context', 'bridge', 'titlebar', 'oficial'],
  iconName: 'activity',
  allowedRegions: ['status-bar', 'right-dock', 'sidebar'],
  defaultRegion: 'status-bar',
  allowedSlots: ['titlebar.pill', 'status-bar', 'right-dock', 'sidebar.mod-dock'],
  defaultSlots: ['titlebar.pill'],
  dataSources: ['workspace'],
  dataSlices: ['git', 'context', 'session'],
  widgets: [
    {
      id: 'kitespace-bridge-pill',
      kind: 'status-pill',
      label: 'Space × Context Pulse',
      dataKey: 'context.savedPct',
      tone: 'ok',
      compactInStatusBar: true,
      slots: ['titlebar.pill', 'status-bar', 'right-dock', 'sidebar.mod-dock'],
    },
  ],
};

export const OFFICIAL_BUILTIN_MODS: readonly RegisteredModEntry[] = [
  {
    manifest: OFFICIAL_QUOTAS_MOD,
    origin: 'built-in',
    builtInPanelId: 'quotas',
  },
  {
    manifest: OFFICIAL_SKILLS_MOD,
    origin: 'built-in',
    builtInPanelId: 'skills',
  },
  {
    manifest: OFFICIAL_ODD_TRACKER_MOD,
    origin: 'built-in',
    builtInPanelId: 'odd-tracker',
  },
  {
    manifest: OFFICIAL_PROJECT_ROADMAP_MOD,
    origin: 'built-in',
    builtInPanelId: 'project-roadmap',
  },
  {
    manifest: OFFICIAL_SHOW_MOD,
    origin: 'built-in',
    builtInPanelId: 'show',
  },
  {
    manifest: OFFICIAL_PROMPTS_MOD,
    origin: 'built-in',
    builtInPanelId: 'prompts',
  },
  {
    manifest: OFFICIAL_KITESPACE_SLOTS_MOD,
    origin: 'built-in',
  },
  {
    manifest: OFFICIAL_PEER_RADAR_MINI_MOD,
    origin: 'built-in',
  },
  {
    manifest: OFFICIAL_KITESPACE_BRIDGE_MOD,
    origin: 'built-in',
  },
] as const;

const BUILTIN_MOD_IDS = new Set(OFFICIAL_BUILTIN_MODS.map((entry) => entry.manifest.id));
const installedMods = new Map<string, RegisteredModEntry>();

function dispatchRegistryChanged(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(MOD_REGISTRY_CHANGED_EVENT));
}

export function listBuiltInMods(): RegisteredModEntry[] {
  return OFFICIAL_BUILTIN_MODS.map((entry) => ({ ...entry }));
}

export function listInstalledModsInRegistry(): RegisteredModEntry[] {
  return Array.from(installedMods.values()).sort((a, b) =>
    a.manifest.id.localeCompare(b.manifest.id)
  );
}

export function listRegisteredMods(): RegisteredModEntry[] {
  return [...listBuiltInMods(), ...listInstalledModsInRegistry()];
}

export function getRegisteredModById(id: string): RegisteredModEntry | null {
  const builtin = OFFICIAL_BUILTIN_MODS.find((entry) => entry.manifest.id === id);
  if (builtin) return builtin;
  return installedMods.get(id) ?? null;
}

export function modSupportsSlot(manifest: KiteModManifest, slot: ModExtensionSlot): boolean {
  const allowed = getManifestAllowedSlots(manifest);
  return allowed.some((candidate) => matchesExtensionSlot(candidate, slot));
}

export function modAllowsDock(manifest: KiteModManifest): boolean {
  return (
    manifest.allowedRegions.includes('right-dock') ||
    getManifestAllowedSlots(manifest).includes('right-dock')
  );
}

export function getModsForRegion(region: ModRegion): RegisteredModEntry[] {
  return listRegisteredMods().filter((entry) => entry.manifest.allowedRegions.includes(region));
}

export function getModsForSlot(slot: ModExtensionSlot): RegisteredModEntry[] {
  return listRegisteredMods().filter((entry) => modSupportsSlot(entry.manifest, slot));
}

export function registerInstalledMod(
  manifestInput: unknown,
  meta?: { installedAtMs?: number; sha256?: string }
): ModValidationResult {
  const validation = validateModManifest(manifestInput);
  if (!validation.ok) {
    return validation;
  }
  if (BUILTIN_MOD_IDS.has(validation.manifest.id)) {
    return {
      ok: false,
      errors: [`Mod id "${validation.manifest.id}" is reserved by an official built-in mod`],
    };
  }

  installedMods.set(validation.manifest.id, {
    manifest: validation.manifest,
    origin: 'installed',
    ...(meta?.installedAtMs !== undefined ? { installedAtMs: meta.installedAtMs } : {}),
    ...(meta?.sha256 ? { sha256: meta.sha256 } : {}),
  });
  dispatchRegistryChanged();
  return validation;
}

export function unregisterInstalledMod(id: string): boolean {
  if (BUILTIN_MOD_IDS.has(id)) return false;
  const removed = installedMods.delete(id);
  if (removed) {
    dispatchRegistryChanged();
  }
  return removed;
}

export function replaceInstalledMods(
  items: Array<{ manifest: unknown; installedAtMs?: number; sha256?: string }>
): {
  registered: RegisteredModEntry[];
  rejected: Array<{ id?: string; errors: string[] }>;
} {
  installedMods.clear();
  const registered: RegisteredModEntry[] = [];
  const rejected: Array<{ id?: string; errors: string[] }> = [];

  for (const item of items) {
    const candidateId =
      item.manifest &&
      typeof item.manifest === 'object' &&
      'id' in item.manifest &&
      typeof (item.manifest as { id?: unknown }).id === 'string'
        ? (item.manifest as { id: string }).id
        : undefined;

    const validation = validateModManifest(item.manifest);
    if (!validation.ok) {
      rejected.push({ id: candidateId, errors: validation.errors });
      continue;
    }
    if (BUILTIN_MOD_IDS.has(validation.manifest.id)) {
      rejected.push({
        id: validation.manifest.id,
        errors: [`Mod id "${validation.manifest.id}" is reserved by an official built-in mod`],
      });
      continue;
    }
    const entry: RegisteredModEntry = {
      manifest: validation.manifest,
      origin: 'installed',
      ...(item.installedAtMs !== undefined ? { installedAtMs: item.installedAtMs } : {}),
      ...(item.sha256 ? { sha256: item.sha256 } : {}),
    };
    installedMods.set(validation.manifest.id, entry);
    registered.push(entry);
  }

  dispatchRegistryChanged();
  return { registered, rejected };
}

export function resetModRegistryForTests(): void {
  installedMods.clear();
}
