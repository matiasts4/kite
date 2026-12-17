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
    replacementId: 'board',
    replacementName: 'Orchestrator Deck',
    reason:
      'Layout v2 consolidado en Orchestrator Deck v3 (jerarquía coordinador/subagentes, modo Focus y telemetría de caché).',
  },
  mission: {
    id: 'mission',
    legacyName: 'Mission Control (v3 legacy)',
    replacementId: 'board',
    replacementName: 'Orchestrator Deck',
    reason:
      'Consolidado en Orchestrator Deck v3 con opciones Top, Side y Split Telemetry.',
  },
  review: {
    id: 'review',
    legacyName: 'Review Split (v3 legacy)',
    replacementId: 'workbench',
    replacementName: 'Code Studio',
    reason:
      'Consolidado en Code Studio v3 con selector en vivo Code | Review y comentarios inline en DiffsView.',
  },
  'threads-inbox': {
    id: 'threads-inbox',
    legacyName: 'Threads & Review (v2)',
    replacementId: 'threads',
    replacementName: 'Calm Inbox',
    reason:
      'Layout v2 reemplazado por Calm Inbox v3 con bandejas plegables y revisión bajo demanda.',
  },
  'focus-studio': {
    id: 'focus-studio',
    legacyName: 'Focus Studio (v2)',
    replacementId: 'zen',
    replacementName: 'Zen Canvas',
    reason:
      'Layout v2 reemplazado por Zen Canvas v3 con riel mínimo en hover, Ctrl+Shift+Enter y píldora única de rescate.',
  },
  'ide-workbench': {
    id: 'ide-workbench',
    legacyName: 'IDE Workbench (v2)',
    replacementId: 'workbench',
    replacementName: 'Code Studio',
    reason:
      'Layout v2 reemplazado por Code Studio v3 con FilesView + DiffsView nativos y comentarios inline.',
  },
  'review-studio': {
    id: 'review-studio',
    legacyName: 'Review Studio (v2)',
    replacementId: 'workbench',
    replacementName: 'Code Studio',
    reason:
      'Layout v2 consolidado en Code Studio v3 con DiffsView nativo y comentarios inline.',
  },
  'plans-workspace': {
    id: 'plans-workspace',
    legacyName: 'Plans & Board (v2)',
    replacementId: 'plans',
    replacementName: 'Architecture & Plans',
    reason:
      'Layout v2 reemplazado por Architecture & Plans v3 con canvas DAG interactivo y editor de specs.',
  },
  'code-cockpit': {
    id: 'code-cockpit',
    legacyName: 'Code Cockpit (v2)',
    replacementId: 'workbench',
    replacementName: 'Code Studio',
    reason:
      'Layout v2 retirado por solapamiento; consolidado en Code Studio v3.',
  },
  'swarm-deck': {
    id: 'swarm-deck',
    legacyName: 'Swarm Deck (v2)',
    replacementId: 'board',
    replacementName: 'Orchestrator Deck',
    reason:
      'Layout v2 consolidado en Orchestrator Deck v3 con jerarquía de subagentes y modo Focus.',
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
