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
    replacementId: 'zen',
    replacementName: 'Zen Focus',
    reason:
      'Pack estético v1 retirado; reemplazado por Zen Focus con workspace vivo centrado.',
  },
  'obsidian-grid': {
    id: 'obsidian-grid',
    legacyName: 'Obsidian Grid',
    replacementId: 'workbench',
    replacementName: 'Code Workbench',
    reason:
      'Pack estético v1 retirado; reemplazado por Code Workbench con editor y agente vivos.',
  },
  'prism-liquid': {
    id: 'prism-liquid',
    legacyName: 'Prism Liquid',
    replacementId: 'board',
    replacementName: 'Agent Board',
    reason:
      'Pack estético v1 retirado; reemplazado por Agent Board con tablero y workspace vivo.',
  },
  'agent-kanban': {
    id: 'agent-kanban',
    legacyName: 'Agent Board (v2)',
    replacementId: 'board',
    replacementName: 'Agent Board',
    reason:
      'Layout v2 reemplazado por Agent Board v3 con tablero arriba y workspace vivo siempre visible abajo.',
  },
  'mission-control': {
    id: 'mission-control',
    legacyName: 'Mission Control (v2)',
    replacementId: 'mission',
    replacementName: 'Mission Control',
    reason:
      'Layout v2 reemplazado por Mission Control v3 con feeds vivos en el centro y matriz táctica inferior.',
  },
  'threads-inbox': {
    id: 'threads-inbox',
    legacyName: 'Threads & Review (v2)',
    replacementId: 'threads',
    replacementName: 'Threads Inbox',
    reason:
      'Layout v2 reemplazado por Threads Inbox v3 con bandeja de triaje y panel de revisión bajo demanda.',
  },
  'focus-studio': {
    id: 'focus-studio',
    legacyName: 'Focus Studio (v2)',
    replacementId: 'zen',
    replacementName: 'Zen Focus',
    reason:
      'Layout v2 reemplazado por Zen Focus v3 con barra superior mínima y tira inferior de puntos.',
  },
  'ide-workbench': {
    id: 'ide-workbench',
    legacyName: 'IDE Workbench (v2)',
    replacementId: 'workbench',
    replacementName: 'Code Workbench',
    reason:
      'Layout v2 reemplazado por Code Workbench v3 con explorador, visor de código superior y agente vivo abajo.',
  },
  'review-studio': {
    id: 'review-studio',
    legacyName: 'Review Studio (v2)',
    replacementId: 'review',
    replacementName: 'Review Split',
    reason:
      'Layout v2 reemplazado por Review Split v3 con diff amplio a la izquierda y conversación viva a la derecha.',
  },
  'plans-workspace': {
    id: 'plans-workspace',
    legacyName: 'Plans & Board (v2)',
    replacementId: 'plans',
    replacementName: 'Plans & Execution',
    reason:
      'Layout v2 reemplazado por Plans & Execution v3 con tablero superior, workspace vivo y vista previa de spec.',
  },
  'code-cockpit': {
    id: 'code-cockpit',
    legacyName: 'Code Cockpit (v2)',
    replacementId: 'workbench',
    replacementName: 'Code Workbench',
    reason:
      'Layout v2 retirado por solapamiento; consolidado en Code Workbench v3.',
  },
  'swarm-deck': {
    id: 'swarm-deck',
    legacyName: 'Swarm Deck (v2)',
    replacementId: 'mission',
    replacementName: 'Mission Control',
    reason:
      'Layout v2 retirado por solapamiento; consolidado en Mission Control v3 (con opción Dual Feed).',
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
