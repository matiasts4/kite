import { getAppLocale, type AppLocale } from '../i18n';

export interface LocalizedModCopy {
  name: string;
  description: string;
}

const MOD_LOCALIZED_COPY: Readonly<Record<string, Record<AppLocale, LocalizedModCopy>>> = {
  prompts: {
    en: {
      name: 'Prompts',
      description: 'Reusable prompt library and quick templates accessible from the dock or sidebar.',
    },
    es: {
      name: 'Prompts',
      description: 'Biblioteca de prompts reutilizables y plantillas rápidas en el dock o la barra lateral.',
    },
  },
  quotas: {
    en: {
      name: 'Quotas & Usage',
      description: 'Live per-provider quota usage, reset countdowns, and compact telemetry in the dock or sidebar.',
    },
    es: {
      name: 'Cuotas y Costos',
      description: 'Uso de cuotas por proveedor en vivo, cuenta regresiva de reinicio y telemetría compacta en el dock o la barra lateral.',
    },
  },
  skills: {
    en: {
      name: 'Pinned Skills & Macros',
      description: 'One-click launcher for pinned skills and prompt macros in the dock, sidebar, and composer toolbar.',
    },
    es: {
      name: 'Skills y Macros Fijados',
      description: 'Barra rápida de skills fijados y macros de prompt en un clic para el dock, la barra lateral y el compositor.',
    },
  },
  'odd-tracker': {
    en: {
      name: 'ODD Tracker',
      description: 'Live tracking of workspace ODD specifications, task checklists, and pending verification steps.',
    },
    es: {
      name: 'ODD Tracker',
      description: 'Seguimiento en vivo de especificaciones ODD del workspace, listas de tareas y verificaciones pendientes.',
    },
  },
  'project-roadmap': {
    en: {
      name: 'Project Roadmap',
      description: 'Module roadmap, WIP limits, ODD progress, and shared workspace memory overview.',
    },
    es: {
      name: 'Hoja de Ruta del Proyecto',
      description: 'Mapa de módulos, límite WIP, progreso de ODDs y resumen de memoria compartida del workspace.',
    },
  },
  show: {
    en: {
      name: 'Show Canvas',
      description: 'Interactive visual canvas beside conversations: charts, KPIs, tables, diagrams, diffs, and pending questions.',
    },
    es: {
      name: 'Lienzo Show',
      description: 'Lienzo visual interactivo junto a conversaciones: gráficos, KPIs, tablas, diagramas, diffs y preguntas pendientes.',
    },
  },
  'agent-radar': {
    en: {
      name: 'Agent Radar',
      description: 'Unified hierarchy tree and live activity trail for active agents, subagents, touched files, and thread focus.',
    },
    es: {
      name: 'Radar de Agentes',
      description: 'Vista unificada de árbol de subagentes y línea temporal de actividad con archivos tocados y salto directo al hilo.',
    },
  },
  'approvals-triage': {
    en: {
      name: 'Approvals Queue',
      description: 'Centralized queue of pending approvals, errors, and Show questions across threads with one-click resolution.',
    },
    es: {
      name: 'Cola de Aprobaciones',
      description: 'Cola centralizada de aprobaciones pendientes, errores y preguntas de Show en todos los hilos con resolución en un clic.',
    },
  },
  'context-radar': {
    en: {
      name: 'Context Radar',
      description: 'Compact TitleBar pill and popover tracking active thread context occupancy, token savings, and one-click compaction.',
    },
    es: {
      name: 'Radar de Contexto',
      description: 'Píldora compacta en la barra de título con ocupación de contexto del hilo activo, ahorro de tokens y compactación en un clic.',
    },
  },
  'focus-timer': {
    en: {
      name: 'Focus Timer & Sprints',
      description: 'Pomodoro timer, 3–15 min focus sprints with daily streaks, and session stopwatch linked to your active thread.',
    },
    es: {
      name: 'Focus Timer y Sprints',
      description: 'Temporizador Pomodoro, sprints de 3 a 15 min con racha diaria y cronómetro vinculado a tu hilo activo.',
    },
  },
  'git-timeline': {
    en: {
      name: 'Git Timeline & Branches',
      description: 'Commit graph, local branches, active worktrees, and dirty status with direct jump to Diffs.',
    },
    es: {
      name: 'Historial y Ramas Git',
      description: 'Grafo visual de commits, ramas locales, worktrees activos y estado dirty con salto directo a Diffs.',
    },
  },
  'kite-verse': {
    en: {
      name: 'KiteVerse (Showcase)',
      description: 'Live interactive studio diorama reflecting active agents, subagents, approvals, and workspace activity.',
    },
    es: {
      name: 'KiteVerse (Showcase)',
      description: 'Diorama interactivo en vivo que refleja agentes activos, subagentes, aprobaciones y actividad del workspace.',
    },
  },
  'local-ports-watcher': {
    en: {
      name: 'Local Ports Monitor',
      description: 'Detects active local dev servers with one-click Kite Browser launch and quick URL copy.',
    },
    es: {
      name: 'Monitor de Puertos Locales',
      description: 'Detecta servidores de desarrollo locales activos con apertura en un clic en Kite Browser y copia rápida de URL.',
    },
  },
  'mcp-hub': {
    en: {
      name: 'MCP Hub',
      description: 'Compact TitleBar pill and popover showing active MCP servers, real tool counts, live connection tests, and quick custom MCP setup.',
    },
    es: {
      name: 'Centro MCP',
      description: 'Píldora compacta en la barra de título con servidores MCP activos, herramientas reales, prueba de conexión y alta rápida.',
    },
  },
  'prompt-deck': {
    en: {
      name: 'Prompt Deck',
      description: 'Quick-access prompt macros synced with your Prompts library for the dock, sidebar, and composer toolbar.',
    },
    es: {
      name: 'Biblioteca de Prompts',
      description: 'Macros de prompts sincronizados con tu biblioteca de Prompts para el dock, la barra lateral y el compositor.',
    },
  },
  'quick-notes': {
    en: {
      name: 'Quick Notes & Ideas',
      description: 'Fast TitleBar and Dock idea-capture inbox synced with Kite Mobile and visible to Evolution Architect & Argos for investigation and suggestion handoff.',
    },
    es: {
      name: 'Notas Rápidas e Ideas',
      description: 'Bandeja rápida en la barra superior y dock sincronizada con Kite Mobile y visible para Evolution y Argos para investigar y devolver sugerencias.',
    },
  },
  scratchpad: {
    en: {
      name: 'Workspace Scratchpad',
      description: 'Persistent workspace notes, quick checklists, and scratch snippets ready to insert into any thread.',
    },
    es: {
      name: 'Tablero del Workspace',
      description: 'Notas persistentes del workspace, checklists rápidos y fragmentos listos para insertar en cualquier hilo.',
    },
  },
  'scripts-runner': {
    en: {
      name: 'Scripts Runner',
      description: 'Discovers npm, Cargo, and workspace scripts with one-click terminal execution from dock, sidebar, or composer.',
    },
    es: {
      name: 'Ejecutor de Scripts',
      description: 'Descubre scripts de npm, Cargo y el workspace con ejecución en un clic desde dock, barra lateral o compositor.',
    },
  },
  'kitespace-spaces': {
    en: {
      name: 'Spaces',
      description: 'Create warm-pool isolated Chat or Terminal Spaces, inspect diffs, land or discard safely, and surface peer conflicts only when multiple spaces overlap.',
    },
    es: {
      name: 'Espacios',
      description: 'Creá espacios aislados para Chat o Terminal desde el warm-pool, inspeccioná diffs, aterrizá o descartá con seguridad y detectá conflictos entre espacios.',
    },
  },
  'kitespace-slots': {
    en: {
      name: 'KiteSpace Slots',
      description: 'Displays active workspace backend (Native Git or KiteSpace), detected strategy, warm/leased/dirty slot counts, backend switch, and one-click slot pruning.',
    },
    es: {
      name: 'Slots KiteSpace',
      description: 'Muestra el backend activo (Native Git o KiteSpace), estrategia detectada, conteo de slots warm/leased/dirty, cambio rápido de backend y limpieza de slots.',
    },
  },
  'peer-radar-mini': {
    en: {
      name: 'Peer Radar Mini',
      description: 'Compact StatusBar and Dock peer radar tracking active transactions, token budget, overlap alerts (advisory / conflict likely), and semantic symbol conflicts.',
    },
    es: {
      name: 'Radar de Pares Mini',
      description: 'Versión compacta para StatusBar y Dock con transacciones activas, presupuesto de tokens, alertas de overlap y conflictos semánticos.',
    },
  },
  'kitespace-bridge': {
    en: {
      name: 'Space × Context Pulse',
      description: 'Unified pulse combining KiteSpace slot pool state with kite-ctx daemon status, token savings, cache hit rate, and manual refresh.',
    },
    es: {
      name: 'Puente Space × Context',
      description: 'Vista compacta que combina el estado de slots de KiteSpace con el daemon kite-ctx, ahorro de tokens, tasa de caché y refresh manual.',
    },
  },
};

export function getLocalizedModMeta(
  id: string,
  fallbackName: string,
  fallbackDescription: string,
  locale: AppLocale = getAppLocale()
): LocalizedModCopy {
  const localized = MOD_LOCALIZED_COPY[id]?.[locale];
  if (localized) return localized;
  return { name: fallbackName, description: fallbackDescription };
}

export function getLocalizedModName(
  id: string,
  fallbackName: string,
  locale: AppLocale = getAppLocale()
): string {
  return MOD_LOCALIZED_COPY[id]?.[locale]?.name ?? fallbackName;
}

export interface LocalizedModWidgetCopy {
  label?: string;
  actionLabel?: string;
  itemActionLabel?: string;
}

const MOD_WIDGET_LOCALIZED_COPY: Readonly<
  Record<string, Record<AppLocale, LocalizedModWidgetCopy>>
> = {
  'prompts:prompts-open-panel': {
    en: { label: 'Prompts Library', actionLabel: 'Open Prompts' },
    es: { label: 'Biblioteca de Prompts', actionLabel: 'Abrir Prompts' },
  },
  'quotas:quotas-summary': {
    en: { label: 'Quota usage', actionLabel: 'Quotas' },
    es: { label: 'Uso de cuota', actionLabel: 'Cuotas' },
  },
  'quotas:quotas-health-pill': {
    en: { label: 'Quota status', actionLabel: 'Status' },
    es: { label: 'Estado de cuota', actionLabel: 'Estado' },
  },
  'skills:skills-pinned-list': {
    en: { label: 'Pinned skills & macros', itemActionLabel: 'Insert' },
    es: { label: 'Skills y macros fijados', itemActionLabel: 'Insertar' },
  },
  'skills:skills-quick-open': {
    en: { label: 'Skills Launcher', actionLabel: 'Open Skills' },
    es: { label: 'Lanzador de Skills', actionLabel: 'Abrir Skills' },
  },
  'odd-tracker:odd-pending-tasks': {
    en: { label: 'Open ODD tasks', actionLabel: 'ODD Tracker' },
    es: { label: 'Tareas ODD abiertas', actionLabel: 'ODD Tracker' },
  },
  'odd-tracker:odd-open-panel': {
    en: { label: 'ODD progress', actionLabel: 'Open ODD Tracker' },
    es: { label: 'Progreso ODD', actionLabel: 'Abrir ODD Tracker' },
  },
  'project-roadmap:roadmap-open-modules': {
    en: { label: 'Modules & WIP focus', actionLabel: 'Roadmap' },
    es: { label: 'Módulos y foco WIP', actionLabel: 'Roadmap' },
  },
  'project-roadmap:roadmap-open-panel': {
    en: { label: 'Project Roadmap', actionLabel: 'Open Roadmap' },
    es: { label: 'Roadmap del Proyecto', actionLabel: 'Abrir Roadmap' },
  },
  'show:show-pending-questions': {
    en: { label: 'Show questions', actionLabel: 'Show' },
    es: { label: 'Preguntas Show', actionLabel: 'Show' },
  },
  'approvals-triage:pending-approvals-strip': {
    en: { label: 'Pending approvals', actionLabel: 'Review' },
    es: { label: 'Aprobaciones pendientes', actionLabel: 'Revisar' },
  },
  'approvals-triage:pending-asks-list': {
    en: { label: 'Waiting requests', actionLabel: 'Open queue' },
    es: { label: 'Solicitudes en espera', actionLabel: 'Abrir cola' },
  },
  'prompt-deck:prompt-explain-diff': {
    en: { label: 'Explain current changes', actionLabel: 'Explain diff' },
    es: { label: 'Explicar cambios actuales', actionLabel: 'Explicar diff' },
  },
  'prompt-deck:prompt-fix-tests': {
    en: { label: 'Fix failing tests', actionLabel: 'Fix tests' },
    es: { label: 'Corregir tests fallidos', actionLabel: 'Fix tests' },
  },
  'scripts-runner:scripts-workspace-pill': {
    en: { label: 'Workspace scripts', actionLabel: 'Terminal' },
    es: { label: 'Scripts del proyecto', actionLabel: 'Terminal' },
  },
  'scripts-runner:scripts-debug-action': {
    en: { label: 'Debug script with agent', actionLabel: 'Ask agent' },
    es: { label: 'Depurar script con agente', actionLabel: 'Pedir al agente' },
  },
  'scratchpad:workspace-scratchpad': {
    en: { label: 'Scratchpad notes' },
    es: { label: 'Tablero de notas' },
  },
  'kitespace-spaces:kitespace-spaces-pill': {
    en: { label: 'Spaces', actionLabel: 'Spaces' },
    es: { label: 'Espacios', actionLabel: 'Espacios' },
  },
  'kitespace-slots:kitespace-slots-pill': {
    en: { label: 'KiteSpace Slots', actionLabel: 'Slots' },
    es: { label: 'Slots KiteSpace', actionLabel: 'Slots' },
  },
  'peer-radar-mini:peer-radar-mini-pill': {
    en: { label: 'Peer Radar Mini', actionLabel: 'Peers' },
    es: { label: 'Radar de Pares Mini', actionLabel: 'Pares' },
  },
  'kitespace-bridge:kitespace-bridge-pill': {
    en: { label: 'Space × Context Pulse', actionLabel: 'Pulse' },
    es: { label: 'Puente Space × Context', actionLabel: 'Pulso' },
  },
};

export function getLocalizedModWidgetCopy(
  modId: string,
  widgetId: string,
  fallbackLabel: string,
  fallbackActionLabel?: string,
  locale: AppLocale = getAppLocale()
): { label: string; actionLabel?: string; itemActionLabel?: string } {
  const entry = MOD_WIDGET_LOCALIZED_COPY[`${modId}:${widgetId}`]?.[locale];
  return {
    label: entry?.label ?? fallbackLabel,
    actionLabel: entry?.actionLabel ?? fallbackActionLabel,
    itemActionLabel: entry?.itemActionLabel,
  };
}
