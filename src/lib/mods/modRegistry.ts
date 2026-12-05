import { getManifestAllowedSlots, validateModManifest } from './modSchema';
import {
  matchesExtensionSlot,
  type KiteModManifest,
  type ModExtensionSlot,
  type ModRegion,
  type ModValidationResult,
  type RegisteredModEntry,
} from './modTypes';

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
  allowedRegions: ['right-dock', 'sidebar', 'status-bar'],
  defaultRegion: 'right-dock',
  allowedSlots: ['right-dock', 'sidebar.mod-dock', 'sidebar.footer-slot', 'status-bar'],
  defaultSlots: ['right-dock'],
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
      compactInStatusBar: true,
      slots: ['right-dock', 'sidebar.mod-dock', 'status-bar'],
      toneRules: [
        { when: { key: 'quotas.statusTone', op: 'eq', value: 'danger' }, tone: 'danger' },
        { when: { key: 'quotas.statusTone', op: 'eq', value: 'warn' }, tone: 'warn' },
        { when: { key: 'quotas.statusTone', op: 'eq', value: 'ok' }, tone: 'ok' },
      ],
    },
    {
      id: 'quotas-footer-chip',
      kind: 'status-pill',
      label: 'Cuota activa',
      itemsSource: 'quotas',
      tone: 'accent',
      action: 'panel.open:quotas',
      actionLabel: 'Cuotas',
      compactInStatusBar: false,
      slots: ['sidebar.footer-slot'],
    },
    {
      id: 'quotas-health-pill',
      kind: 'status-pill',
      label: 'Estado de cuota',
      dataKey: 'quotas.statusTone',
      tone: 'ok',
      action: 'panel.open:quotas',
      actionLabel: 'Estado',
      compactInStatusBar: true,
      slots: ['right-dock', 'sidebar.mod-dock', 'status-bar'],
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
  allowedRegions: ['right-dock', 'sidebar'],
  defaultRegion: 'right-dock',
  allowedSlots: ['right-dock', 'sidebar.mod-dock', 'composer.toolbar'],
  defaultSlots: ['right-dock'],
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
  allowedRegions: ['right-dock', 'sidebar', 'status-bar'],
  defaultRegion: 'right-dock',
  allowedSlots: ['right-dock', 'bottom-drawer', 'sidebar.mod-dock', 'status-bar'],
  defaultSlots: ['right-dock'],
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
  allowedRegions: ['right-dock', 'sidebar', 'status-bar'],
  defaultRegion: 'right-dock',
  allowedSlots: ['right-dock', 'bottom-drawer', 'sidebar.mod-dock', 'status-bar'],
  defaultSlots: ['right-dock'],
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
    manifest: OFFICIAL_SHOW_MOD,
    origin: 'built-in',
    builtInPanelId: 'show',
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
