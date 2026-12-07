import type { InstalledTemplateDto } from '../ipc/templateCatalog';

export interface LegacyV1LayoutInfo {
  id: string;
  legacyName: string;
  replacementId: string;
  replacementName: string;
  reason: string;
}

export const LEGACY_V1_LAYOUT_REPLACEMENTS: Readonly<Record<string, LegacyV1LayoutInfo>> = {
  'atelier-editorial': {
    id: 'atelier-editorial',
    legacyName: 'Editorial Atelier',
    replacementId: 'focus-studio',
    replacementName: 'Focus Studio',
    reason:
      'Pack estético v1 retirado (sin vista previa real); reemplazado por Focus Studio v2.',
  },
  'obsidian-grid': {
    id: 'obsidian-grid',
    legacyName: 'Obsidian Grid',
    replacementId: 'ide-workbench',
    replacementName: 'IDE Workbench',
    reason:
      'Pack estético v1 retirado (sin vista previa real); reemplazado por IDE Workbench v2.',
  },
  'prism-liquid': {
    id: 'prism-liquid',
    legacyName: 'Prism Liquid',
    replacementId: 'agent-kanban',
    replacementName: 'Agent Board',
    reason:
      'Pack estético v1 retirado (sin vista previa real); reemplazado por Agent Board v2.',
  },
};

export function getLegacyV1LayoutInfo(id: string): LegacyV1LayoutInfo | null {
  return LEGACY_V1_LAYOUT_REPLACEMENTS[id] ?? null;
}

export function isLegacyV1LayoutId(id: string): boolean {
  return Object.prototype.hasOwnProperty.call(LEGACY_V1_LAYOUT_REPLACEMENTS, id);
}

export function filterLegacyV1InstalledLayouts(
  installed: readonly InstalledTemplateDto[]
): InstalledTemplateDto[] {
  return installed.filter((pack) => isLegacyV1LayoutId(pack.id));
}
