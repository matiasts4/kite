import React from 'react';
import { pickLocale, type AppLocale } from '../../../lib/i18n';

export interface CuratedModSummary {
  sidebarLine: string;
  sidebarPill: string;
  statusText: string;
}

export function getCuratedSummary(
  modId: string,
  locale: AppLocale
): CuratedModSummary | null {
  switch (modId) {
    case 'approvals-triage':
      return pickLocale(
        {
          en: { sidebarLine: '2 pending approvals', sidebarPill: 'Triage', statusText: '2 approvals · Triage' },
          es: { sidebarLine: '2 aprobaciones pendientes', sidebarPill: 'Triage', statusText: '2 aprobaciones · Triage' },
        },
        locale
      );
    case 'local-ports-watcher':
      return pickLocale(
        {
          en: { sidebarLine: ':5173 Vite · :3000 API', sidebarPill: '3 active', statusText: '3 ports · :5173' },
          es: { sidebarLine: ':5173 Vite · :3000 API', sidebarPill: '3 activos', statusText: '3 puertos · :5173' },
        },
        locale
      );
    case 'focus-timer':
      return pickLocale(
        {
          en: { sidebarLine: '25:00 · Focus session', sidebarPill: 'Sprint', statusText: '25:00 · Sprint' },
          es: { sidebarLine: '25:00 · Sesión de enfoque', sidebarPill: 'Sprint', statusText: '25:00 · Sprint' },
        },
        locale
      );
    case 'scratchpad':
      return pickLocale(
        {
          en: { sidebarLine: '3 pinned notes · @file', sidebarPill: 'Pins', statusText: '3 notes · 2 pins' },
          es: { sidebarLine: '3 notas fijadas · @file', sidebarPill: 'Pins', statusText: '3 notas · 2 pins' },
        },
        locale
      );
    case 'odd-tracker':
      return pickLocale(
        {
          en: { sidebarLine: 'ODD 7/10 tasks · S1', sidebarPill: '70%', statusText: 'ODD 7/10 · S1' },
          es: { sidebarLine: 'ODD 7/10 tareas · S1', sidebarPill: '70%', statusText: 'ODD 7/10 · S1' },
        },
        locale
      );
    case 'project-roadmap':
      return pickLocale(
        {
          en: { sidebarLine: 'Roadmap · WIP 2/2 modules', sidebarPill: 'Focus', statusText: 'Roadmap: 4/9 modules · WIP 2/2' },
          es: { sidebarLine: 'Roadmap · WIP 2/2 módulos', sidebarPill: 'Foco', statusText: 'Roadmap: 4/9 módulos · WIP 2/2' },
        },
        locale
      );
    case 'quotas':
      return pickLocale(
        {
          en: { sidebarLine: 'Quota 78% · Resets 2h 15m', sidebarPill: 'OK', statusText: 'Quota 78% · OK' },
          es: { sidebarLine: 'Cuota 78% · Reinicia 2h 15m', sidebarPill: 'OK', statusText: 'Cuota 78% · OK' },
        },
        locale
      );
    case 'skills':
      return pickLocale(
        {
          en: { sidebarLine: '6 pinned skills (/plan, /review)', sidebarPill: 'Skills', statusText: '6 skills ready' },
          es: { sidebarLine: '6 skills fijados (/plan, /review)', sidebarPill: 'Skills', statusText: '6 skills listas' },
        },
        locale
      );
    case 'kite-verse':
      return pickLocale(
        {
          en: { sidebarLine: 'Observatory · 3 live pods', sidebarPill: '3', statusText: 'Observatory · 3 pods' },
          es: { sidebarLine: 'Observatorio · 3 pods en vivo', sidebarPill: '3', statusText: 'Observatorio · 3 pods' },
        },
        locale
      );
    case 'scripts-runner':
      return pickLocale(
        {
          en: { sidebarLine: 'dev · test · verify:gate (npm/cargo)', sidebarPill: 'Scripts', statusText: 'Scripts · 4 detected' },
          es: { sidebarLine: 'dev · test · verify:gate (npm/cargo)', sidebarPill: 'Scripts', statusText: 'Scripts · 4 detectados' },
        },
        locale
      );
    case 'git-timeline':
      return { sidebarLine: 'feat/agents-v4 · 16 commits · ↑2', sidebarPill: 'Git', statusText: 'feat/v4 · 16 commits' };
    case 'prompt-deck':
      return pickLocale(
        {
          en: { sidebarLine: '4 macros with {{branch}} & {{file}}', sidebarPill: 'Prompts', statusText: '4 macros ready' },
          es: { sidebarLine: '4 macros con {{branch}} y {{file}}', sidebarPill: 'Prompts', statusText: '4 macros listos' },
        },
        locale
      );
    case 'agent-radar':
      return pickLocale(
        {
          en: { sidebarLine: '3 agents · 5 files touched', sidebarPill: 'Radar', statusText: 'Radar · 5 files' },
          es: { sidebarLine: '3 agentes · 5 archivos tocados', sidebarPill: 'Radar', statusText: 'Radar · 5 archivos' },
        },
        locale
      );
    case 'mcp-hub':
      return pickLocale(
        {
          en: { sidebarLine: 'MCP 4/5 ready · 38 tools', sidebarPill: 'Status', statusText: 'MCP 4/5 ready' },
          es: { sidebarLine: 'MCP 4/5 listos · 38 herramientas', sidebarPill: 'Estado', statusText: 'MCP 4/5 listos' },
        },
        locale
      );
    case 'context-radar':
      return pickLocale(
        {
          en: { sidebarLine: 'CTX 42% · -31% saved', sidebarPill: 'Status', statusText: 'CTX 42% · /compact' },
          es: { sidebarLine: 'CTX 42% · -31% ahorro', sidebarPill: 'Estado', statusText: 'CTX 42% · /compact' },
        },
        locale
      );
    case 'git-workbench':
      return pickLocale(
        {
          en: { sidebarLine: 'feat/pilot · ↑2 ↓0 · 3 dirty', sidebarPill: 'PR #42', statusText: 'feat/pilot ↑2 · 3M · #42' },
          es: { sidebarLine: 'feat/pilot · ↑2 ↓0 · 3 cambios', sidebarPill: 'PR #42', statusText: 'feat/pilot ↑2 · 3M · #42' },
        },
        locale
      );
    case 'decisions-inbox':
      return pickLocale(
        {
          en: { sidebarLine: '2 asks · 3 finds · 1 PR', sidebarPill: '1–9', statusText: 'Decisions · 2 Asks' },
          es: { sidebarLine: '2 preguntas · 3 hallazgos · 1 PR', sidebarPill: '1–9', statusText: 'Decisiones · 2' },
        },
        locale
      );
    case 'usage-insights':
      return pickLocale(
        {
          en: { sidebarLine: 'CTX 42% · cache 91% · 53w', sidebarPill: 'exp 4m', statusText: 'CTX 42% · exp. 4m' },
          es: { sidebarLine: 'CTX 42% · caché 91% · 53 sem.', sidebarPill: 'exp 4m', statusText: 'CTX 42% · exp. 4m' },
        },
        locale
      );
    case 'plan-blueprint-map':
      return pickLocale(
        {
          en: { sidebarLine: 'ODD DAG · 4/6 done · 2 arcs', sidebarPill: 'DAG', statusText: 'Plan · 4/6 tasks' },
          es: { sidebarLine: 'DAG ODD · 4/6 · 2 arcos vivos', sidebarPill: 'DAG', statusText: 'Plan · 4/6 tareas' },
        },
        locale
      );
    case 'browser-annotator':
      return pickLocale(
        {
          en: { sidebarLine: 'Pick active · 3 DOM pins', sidebarPill: 'Pins', statusText: 'Annotator · 3 pins' },
          es: { sidebarLine: 'Pick activo · 3 pines DOM', sidebarPill: 'Pines', statusText: 'Anotador · 3 pines' },
        },
        locale
      );
    case 'interactive-docs':
      return pickLocale(
        {
          en: { sidebarLine: 'Tour stop 2/5 · Markdown', sidebarPill: 'Tour', statusText: 'Docs · Stop 2/5' },
          es: { sidebarLine: 'Tour parada 2/5 · Markdown', sidebarPill: 'Tour', statusText: 'Docs · Parada 2/5' },
        },
        locale
      );
    case 'database-explorer':
      return pickLocale(
        {
          en: { sidebarLine: 'sqlite · read-only · 4 tables', sidebarPill: 'SQL', statusText: 'SQLite · RO' },
          es: { sidebarLine: 'sqlite · solo lectura · 4 tablas', sidebarPill: 'SQL', statusText: 'SQLite · RO' },
        },
        locale
      );
    case 'services-hub':
      return pickLocale(
        {
          en: { sidebarLine: '3/3 running · :5173 :8787', sidebarPill: 'Up', statusText: 'Services 3/3 · :5173' },
          es: { sidebarLine: '3/3 activos · :5173 :8787', sidebarPill: 'Up', statusText: 'Servicios 3/3 · :5173' },
        },
        locale
      );
    case 'kitespace-spaces':
      return pickLocale(
        {
          en: { sidebarLine: 'Spaces · 2w/1a · + Chat / Terminal', sidebarPill: 'Spaces', statusText: 'Spaces 2w/1a · Land' },
          es: { sidebarLine: 'Espacios · 2w/1a · + Chat / Terminal', sidebarPill: 'Espacios', statusText: 'Espacios 2w/1a · Land' },
        },
        locale
      );
    case 'kitespace-slots':
      return pickLocale(
        {
          en: { sidebarLine: 'KiteSpace · Warm Pool · 3w/2l/0d', sidebarPill: 'Slots', statusText: 'Space 3w/2l · Prune' },
          es: { sidebarLine: 'KiteSpace · Warm Pool · 3w/2l/0d', sidebarPill: 'Slots', statusText: 'Space 3w/2l · Limpiar' },
        },
        locale
      );
    case 'peer-radar-mini':
      return pickLocale(
        {
          en: { sidebarLine: '2 active txs · ~180 tok · 1 advisory', sidebarPill: 'Peers', statusText: 'Peers 2tx · ~180 tok' },
          es: { sidebarLine: '2 txs activas · ~180 tok · 1 advisory', sidebarPill: 'Pares', statusText: 'Pares 2tx · ~180 tok' },
        },
        locale
      );
    case 'kitespace-bridge':
      return pickLocale(
        {
          en: { sidebarLine: '3w/2l slots · kite-ctx -34% · 78% cache', sidebarPill: 'Pulse', statusText: 'KS 3w/2l · -34%' },
          es: { sidebarLine: '3w/2l slots · kite-ctx -34% · 78% caché', sidebarPill: 'Pulso', statusText: 'KS 3w/2l · -34%' },
        },
        locale
      );
    default:
      return null;
  }
}

export function renderKiteSpaceModDockPreview(
  modId: string,
  locale: AppLocale
): React.ReactNode | null {
  const isEs = locale === 'es';
  switch (modId) {
    case 'kitespace-spaces':
      return (
        <div className="gqp-mod-list">
          <div className="gqp-mod-row">
            <div className="gqp-mod-row__copy">
              <span className="gqp-mod-row__title">KiteSpace · Warm Pool</span>
              <span className="gqp-mod-row__sub">
                {isEs ? '2 warm · 1 activo · + Chat / Terminal' : '2 warm · 1 active · + Chat / Terminal'}
              </span>
            </div>
            <span className="gqp-meta-chip gqp-meta-chip--accent">Warm +2</span>
          </div>
          <div className="gqp-mod-row">
            <div className="gqp-mod-row__copy">
              <span className="gqp-mod-row__title">
                {isEs ? 'Solo refactor · 2 archivos' : 'Solo refactor · 2 files'}
              </span>
              <span className="gqp-mod-row__sub">Diff · Land · Discard</span>
            </div>
            <span className="gqp-meta-chip">Land</span>
          </div>
        </div>
      );
    case 'kitespace-slots':
      return (
        <div className="gqp-mod-list">
          <div className="gqp-mod-row">
            <div className="gqp-mod-row__copy">
              <span className="gqp-mod-row__title">KiteSpace · Warm Pool</span>
              <span className="gqp-mod-row__sub">
                {isEs ? '3 warm · 2 en uso · 0 sucios' : '3 warm · 2 leased · 0 dirty'}
              </span>
            </div>
            <span className="gqp-meta-chip gqp-meta-chip--accent">KiteSpace</span>
          </div>
          <div className="gqp-mod-row">
            <div className="gqp-mod-row__copy">
              <span className="gqp-mod-row__title">
                {isEs ? 'Cambio rápido y limpieza' : 'Quick backend switch & prune'}
              </span>
              <span className="gqp-mod-row__sub">Native Git ↔ KiteSpace</span>
            </div>
            <span className="gqp-meta-chip">{isEs ? 'Limpiar slots' : 'Prune slots'}</span>
          </div>
        </div>
      );
    case 'peer-radar-mini':
      return (
        <div className="gqp-mod-list">
          <div className="gqp-mod-row">
            <span className="gqp-mod-row__title">
              {isEs ? '2 txs activas · ~180 / 250 tok' : '2 active txs · ~180 / 250 tok'}
            </span>
            <span className="gqp-meta-chip gqp-meta-chip--accent">advisory</span>
          </div>
          <div className="gqp-meter-track">
            <span className="gqp-meter-fill gqp-meter-fill--ok" style={{ '--gqp-pct': '72%' } as React.CSSProperties} />
          </div>
          <div className="gqp-mod-row">
            <div className="gqp-mod-row__copy">
              <span className="gqp-mod-row__title">@worker-slots · tx-56a1</span>
              <span className="gqp-mod-row__sub">symbolConflicts · publicDeltas</span>
            </div>
            <span className="gqp-meta-chip">conflict likely</span>
          </div>
        </div>
      );
    case 'kitespace-bridge':
      return (
        <div className="gqp-mod-list">
          <div className="gqp-mod-row">
            <span className="gqp-mod-row__title">KiteSpace · Warm Pool</span>
            <span className="gqp-meta-chip gqp-meta-chip--accent">
              {isEs ? 'En línea' : 'Online'}
            </span>
          </div>
          <div className="gqp-meter-track">
            <span className="gqp-meter-fill gqp-meter-fill--ok" style={{ '--gqp-pct': '78%' } as React.CSSProperties} />
          </div>
          <div className="gqp-mod-row">
            <div className="gqp-mod-row__copy">
              <span className="gqp-mod-row__title">
                {isEs ? '3w/2l slots · kite-ctx -34%' : '3w/2l slots · kite-ctx -34%'}
              </span>
              <span className="gqp-mod-row__sub">
                {isEs ? 'Caché 78% · 19 entradas' : 'Cache hit 78% · 19 entries'}
              </span>
            </div>
            <span className="gqp-meta-chip">{isEs ? 'Actualizar' : 'Refresh'}</span>
          </div>
        </div>
      );
    default:
      return null;
  }
}
