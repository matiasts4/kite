import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  Copy,
  Image as ImageIcon,
  Pause,
  Play,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  pickGalleryPreviewUrl,
  type GalleryPreviewImagesMap,
} from '../../../lib/ipc/galleryPreviews';
import type { ModCatalogEntryDto } from '../../../lib/ipc/modCatalog';
import { hasModRenderer } from '../../../lib/mods/modRendererRegistry';
import type {
  ModCategory,
  ModDataSliceKey,
  ModDataSource,
  ModExtensionSlot,
  ModIconName,
  ModRegion,
  ModRuntimeKind,
  ModWidgetConfig,
} from '../../../lib/mods/modTypes';
import type { ShowViewSpec } from '../../../lib/show/types';
import { ShowBlueprintBlock } from '../../mods/show/ShowBlueprintBlock';
import { ShowChartBlock } from '../../mods/show/ShowChartBlock';
import { ShowSidebarWidget } from '../../mods/show/ShowSidebarWidget';
import { ShowStatsBlock } from '../../mods/show/ShowStatsBlock';
import { SLOT_LABELS, SOURCE_LABELS } from './ModGalleryCards';
import { resolvePreviewRegions, type PreviewRegionKey } from './ModPreviewMini';
import { useGalleryPreviewImage } from './useGalleryPreviewImage';

export interface ModQuickPreviewItem {
  kind: 'mod';
  id: string;
  name: string;
  version: string;
  description: string;
  category: ModCategory;
  runtimeKind: ModRuntimeKind;
  iconName: ModIconName;
  allowedRegions: readonly ModRegion[];
  allowedSlots: readonly ModExtensionSlot[];
  defaultRegion: ModRegion;
  dataSlices: readonly (ModDataSource | ModDataSliceKey)[];
  sizeLabel: string;
  previewImageUrl?: string | null;
  previewImages?: GalleryPreviewImagesMap | null;
  isOfficial: boolean;
  isInstalled: boolean;
  isEnabled: boolean;
  hasUpdate: boolean;
  widgets?: readonly ModWidgetConfig[];
  catalogEntry?: ModCatalogEntryDto;
}

const REGION_LABELS: Record<PreviewRegionKey, string> = {
  'right-dock': 'Dock derecho',
  sidebar: 'Barra lateral',
  'status-bar': 'Barra de estado',
};

const CATEGORY_LABELS: Record<ModCategory, string> = {
  telemetry: 'Telemetría',
  workflow: 'Flujo',
  navigation: 'Navegación',
  extension: 'Extensión',
};

function resolvePreviewRuntimeLabel(kind: ModRuntimeKind, modId: string): string {
  if (kind === 'sandboxed-mcp') return 'MCP aislado';
  if (kind === 'sandboxed-sidecar') return 'Sidecar aislado';
  if (modId === 'show' || hasModRenderer(modId)) return 'Interactivo';
  return 'Declarativo';
}

const SHOW_SAMPLE_STATS = {
  type: 'stats' as const,
  title: 'Telemetría del pipeline',
  items: [
    { label: 'Latencia p95', value: '142 ms', delta: '-18%', good: true, note: 'Últimos 15 min', spark: [210, 188, 174, 156, 142] },
    { label: 'Gate OK', value: '98.4%', delta: '+2.1%', good: true, note: '42/42 checks', spark: [91, 93, 95, 97, 98.4] },
    { label: 'Tokens', value: '48.2k', delta: '+34%', good: true, note: 'Ahorro kite-ctx', spark: [18, 24, 31, 39, 48.2] },
  ],
};

const SHOW_SAMPLE_CHART = {
  type: 'chart' as const,
  title: 'Latencia vs Cache Hit',
  kind: 'area' as const,
  x: 'paso',
  y: ['Cache %', 'Latencia'],
  rows: [
    { paso: '10:00', 'Cache %': 62, Latencia: 190 },
    { paso: '10:05', 'Cache %': 71, Latencia: 172 },
    { paso: '10:10', 'Cache %': 79, Latencia: 160 },
    { paso: '10:15', 'Cache %': 85, Latencia: 148 },
    { paso: '10:20', 'Cache %': 91, Latencia: 142 },
  ],
};

const SHOW_SAMPLE_BLUEPRINT = {
  type: 'blueprint' as const,
  title: 'Plan vivo de entrega',
  code: [
    'flowchart LR',
    '  A[Captura]:::done --> B[Análisis]:::done',
    '  B --> C[Validación]:::active',
    '  C --> D[Despliegue]:::todo',
  ].join('\n'),
};

const SHOW_PREVIEW_VIEWS: ShowViewSpec[] = [
  {
    threadId: 'preview',
    pane: 'telemetria',
    title: 'Telemetría del pipeline',
    placement: 'right',
    at: 1700000000,
    updatedAt: 1700000000,
    blocks: [SHOW_SAMPLE_STATS, SHOW_SAMPLE_CHART],
  },
  {
    threadId: 'preview',
    pane: 'decision',
    title: 'Confirmar despliegue',
    placement: 'right',
    at: 1700000000,
    updatedAt: 1700000000,
    blocks: [
      {
        type: 'choice',
        id: 'deploy-target',
        prompt: '¿En qué entorno deseas validar este paquete?',
        options: [
          { id: 'local', label: 'Local CDP' },
          { id: 'staging', label: 'Staging' },
        ],
      },
    ],
  },
];

const CURATED_SUMMARIES: Record<string, { sidebarLine: string; sidebarPill: string; statusText: string }> = {
  'approvals-triage': { sidebarLine: '2 aprobaciones pendientes', sidebarPill: 'Triage', statusText: '2 aprobaciones · Triage' },
  'git-worktree-pulse': { sidebarLine: 'feat/agents-v4 · 2 worktrees', sidebarPill: '+4M', statusText: 'feat/v4 ↑2 · 4M' },
  'swarm-mini-tree': { sidebarLine: 'coord → 3 workers activos', sidebarPill: 'Swarm', statusText: 'Swarm 3/3 · Activo' },
  'quality-gate-pulse': { sidebarLine: 'Gate PASS · 42/42 checks', sidebarPill: 'OK', statusText: 'Gate ✓ · 0 err' },
  'context-cost-meter': { sidebarLine: 'Contexto 64% · 128k/200k', sidebarPill: '64%', statusText: 'Ctx 64% · /compact' },
  'local-ports-watcher': { sidebarLine: ':5173 Vite · :3000 API', sidebarPill: '3 activos', statusText: '3 puertos · :5173' },
  'focus-timer': { sidebarLine: '25:00 · Sesión de enfoque', sidebarPill: 'Sprint', statusText: '25:00 · Sprint' },
  scratchpad: { sidebarLine: '3 notas fijadas · @file', sidebarPill: 'Pins', statusText: '3 notas · 2 pins' },
  'odd-tracker': { sidebarLine: 'ODD 7/10 tareas · S1', sidebarPill: '70%', statusText: 'ODD 7/10 · S1' },
  quotas: { sidebarLine: 'Cuota 78% · Reinicia 2h 15m', sidebarPill: 'OK', statusText: 'Cuota 78% · OK' },
  skills: { sidebarLine: '6 skills fijados (/plan, /review)', sidebarPill: 'Skills', statusText: '6 skills listas' },
  'kite-verse': { sidebarLine: 'Observatorio · 3 pods en vivo', sidebarPill: '3', statusText: 'Observatorio · 3 pods' },
  'scripts-runner': { sidebarLine: 'dev · test · verify:gate (npm/cargo)', sidebarPill: 'Scripts', statusText: 'Scripts · 4 detectados' },
  'git-timeline': { sidebarLine: 'feat/agents-v4 · 16 commits · ↑2', sidebarPill: 'Git', statusText: 'feat/v4 · 16 commits' },
  'prompt-deck': { sidebarLine: '4 macros con {{branch}} y {{file}}', sidebarPill: 'Prompts', statusText: '4 macros listos' },
  'agent-trail': { sidebarLine: '3 agentes · 5 archivos tocados', sidebarPill: 'Trail', statusText: 'Trail · 5 archivos' },
  'session-radar': { sidebarLine: 'Ctx 42% · Cuota 78% · 18m', sidebarPill: '78%', statusText: 'Ctx 42% · Cuota 78%' },
};

const ModDockBody: React.FC<{ item: ModQuickPreviewItem }> = ({ item }) => {
  const [approvals, setApprovals] = useState(['bash: npm run verify:gate', 'write: src/App.tsx']);
  const [worktree, setWorktree] = useState<'feat/v4' | 'main'>('feat/v4');
  const [gatePulse, setGatePulse] = useState('PASS');
  const [copiedPort, setCopiedPort] = useState<string | null>(null);
  const [timerRunning, setTimerRunning] = useState(false);
  const [timerMode, setTimerMode] = useState<'Foco' | 'Descanso'>('Foco');
  const [pins, setPins] = useState([
    { label: 'App.tsx:42 — Revisar layout shell', done: false },
    { label: 'odd/tasks/gallery-quick-preview.md', done: true },
  ]);
  const [quotaView, setQuotaView] = useState<'bars' | 'compact'>('bars');
  const [selectedSkill, setSelectedSkill] = useState('/review');
  const [selectedPod, setSelectedPod] = useState('orchestrator');
  const [showToast, setShowToast] = useState<string | null>(null);

  if (item.id === 'show') {
    return (
      <div className="show-panel gqp-show-dock-preview" data-testid="quick-preview-show-native">
        {showToast && (
          <div className="gqp-show-toast" role="status">
            {showToast}
          </div>
        )}
        <ShowStatsBlock block={SHOW_SAMPLE_STATS} />
        <ShowChartBlock block={SHOW_SAMPLE_CHART} />
        <ShowBlueprintBlock
          block={SHOW_SAMPLE_BLUEPRINT}
          onSubmitNodeRequest={(_nodeId, nodeLabel) =>
            setShowToast(`Vista previa: ajuste simulado para «${nodeLabel}»`)
          }
        />
      </div>
    );
  }

  switch (item.id) {
    case 'approvals-triage':
      return (
        <div className="gqp-mod-list">
          {approvals.length === 0 ? (
            <div className="gqp-mod-row">
              <span className="gqp-mod-row__title">Sin aprobaciones pendientes</span>
              <button className="gqp-mini-btn" onClick={() => setApprovals(['bash: npm run verify:gate', 'write: src/App.tsx'])} type="button">
                <RotateCcw size={11} /> Restablecer
              </button>
            </div>
          ) : (
            approvals.map((req) => (
              <div key={req} className="gqp-mod-row">
                <div className="gqp-mod-row__copy">
                  <span className="gqp-mod-row__title">{req}</span>
                  <span className="gqp-mod-row__sub">Esperando confirmación del usuario</span>
                </div>
                <div className="gqp-mod-row__actions">
                  <button
                    className="gqp-mini-btn gqp-mini-btn--accent"
                    onClick={() => setApprovals((prev) => prev.filter((x) => x !== req))}
                    type="button"
                  >
                    <Check size={11} /> Aprobar
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      );

    case 'git-worktree-pulse':
      return (
        <div className="gqp-mod-list">
          <div className="gqp-segmented" role="group" aria-label="Worktree de ejemplo">
            {(['feat/v4', 'main'] as const).map((branch) => (
              <button
                key={branch}
                aria-pressed={worktree === branch}
                className="gqp-segmented__btn"
                onClick={() => setWorktree(branch)}
                type="button"
              >
                {branch}
              </button>
            ))}
          </div>
          <div className="gqp-mod-row">
            <span className="gqp-mod-row__title">{worktree === 'feat/v4' ? 'App.tsx · +42 -8' : 'README.md · +4 -1'}</span>
            <span className="gqp-meta-chip gqp-meta-chip--accent">{worktree === 'feat/v4' ? '↑2 commits' : 'Sincronizado'}</span>
          </div>
          <div className="gqp-mod-row">
            <span className="gqp-mod-row__title">{worktree === 'feat/v4' ? 'modRuntime.ts · +14 -3' : 'package.json · 0 cambios'}</span>
            <span className="gqp-meta-chip">Worktree activo</span>
          </div>
        </div>
      );

    case 'swarm-mini-tree':
      return (
        <div className="gqp-mod-list">
          <div className="gqp-mod-row">
            <div className="gqp-mod-row__copy">
              <span className="gqp-mod-row__title">coordinator · Orquestador principal</span>
              <span className="gqp-mod-row__sub">3 subagentes coordinados</span>
            </div>
            <span className="gqp-meta-chip gqp-meta-chip--accent">Activo</span>
          </div>
          <div className="gqp-mod-row">
            <span className="gqp-mod-row__title">↳ worker-ui · Galería y modales</span>
            <span className="gqp-meta-chip gqp-meta-chip--accent">En curso</span>
          </div>
          <div className="gqp-mod-row">
            <span className="gqp-mod-row__title">↳ verifier · Revisión visual</span>
            <span className="gqp-meta-chip">En espera</span>
          </div>
        </div>
      );

    case 'quality-gate-pulse':
      return (
        <div className="gqp-mod-list">
          <div className="gqp-mod-row">
            <div className="gqp-mod-row__copy">
              <span className="gqp-mod-row__title">IPC · Tokens de diseño · TypeScript</span>
              <span className="gqp-mod-row__sub">42/42 pruebas Vitest superadas</span>
            </div>
            <button
              className="gqp-mini-btn gqp-mini-btn--accent"
              onClick={() => setGatePulse((prev) => (prev === 'PASS' ? 'VERIFICADO' : 'PASS'))}
              type="button"
            >
              {gatePulse}
            </button>
          </div>
        </div>
      );

    case 'context-cost-meter':
      return (
        <div className="gqp-mod-list">
          <div className="gqp-mod-row">
            <span className="gqp-mod-row__title">Ventana de contexto</span>
            <span className="gqp-meta-chip gqp-meta-chip--accent">64% · 128k / 200k</span>
          </div>
          <div className="gqp-meter-track">
            <span className="gqp-meter-fill gqp-meter-fill--warn" style={{ '--gqp-pct': '64%' } as React.CSSProperties} />
          </div>
          <div className="gqp-mod-row">
            <span className="gqp-mod-row__sub">Sistema 18% · Código 32% · Historial 14%</span>
            <span className="gqp-meta-chip">/compact listo</span>
          </div>
        </div>
      );

    case 'local-ports-watcher':
      return (
        <div className="gqp-mod-list">
          {[
            { port: ':5173', label: 'Vite Dev Server' },
            { port: ':3000', label: 'API Local' },
          ].map((srv) => (
            <div key={srv.port} className="gqp-mod-row">
              <div className="gqp-mod-row__copy">
                <span className="gqp-mod-row__title">{`${srv.port} · ${srv.label}`}</span>
                <span className="gqp-mod-row__sub">{copiedPort === srv.port ? 'URL copiada en vista previa' : 'Escuchando en localhost'}</span>
              </div>
              <button className="gqp-mini-btn" onClick={() => setCopiedPort(srv.port)} type="button">
                <Copy size={11} /> {copiedPort === srv.port ? 'Copiado' : 'Copiar'}
              </button>
            </div>
          ))}
        </div>
      );

    case 'focus-timer':
      return (
        <div className="gqp-mod-list">
          <div className="gqp-timer-display">
            <div>
              <div className="gqp-timer-clock">{timerMode === 'Foco' ? '25:00' : '05:00'}</div>
              <div className="gqp-mod-row__sub">{timerRunning ? `${timerMode} en curso · 3 ciclos hoy` : `${timerMode} en pausa · 3 ciclos hoy`}</div>
            </div>
            <div className="gqp-mod-row__actions">
              <button className="gqp-mini-btn gqp-mini-btn--accent" onClick={() => setTimerRunning((v) => !v)} type="button">
                {timerRunning ? <Pause size={11} /> : <Play size={11} />}
                <span>{timerRunning ? 'Pausar' : 'Iniciar'}</span>
              </button>
              <button className="gqp-mini-btn" onClick={() => setTimerMode((m) => (m === 'Foco' ? 'Descanso' : 'Foco'))} type="button">
                {timerMode === 'Foco' ? 'Descanso' : 'Foco'}
              </button>
            </div>
          </div>
        </div>
      );

    case 'scratchpad':
      return (
        <div className="gqp-mod-list">
          {pins.map((pin) => (
            <div key={pin.label} className="gqp-mod-row">
              <span className="gqp-mod-row__title">{pin.done ? `✓ ${pin.label}` : pin.label}</span>
              <button
                className="gqp-mini-btn"
                onClick={() => setPins((prev) => prev.map((p) => (p.label === pin.label ? { ...p, done: !p.done } : p)))}
                type="button"
              >
                {pin.done ? 'Reabrir' : 'Marcar'}
              </button>
            </div>
          ))}
        </div>
      );

    case 'odd-tracker':
      return (
        <div className="gqp-mod-list">
          <div className="gqp-mod-row">
            <span className="gqp-mod-row__title">Progreso ODD activo</span>
            <span className="gqp-meta-chip gqp-meta-chip--accent">7 / 10 tareas</span>
          </div>
          <div className="gqp-meter-track">
            <span className="gqp-meter-fill gqp-meter-fill--ok" style={{ '--gqp-pct': '70%' } as React.CSSProperties} />
          </div>
          <div className="gqp-mod-row">
            <span className="gqp-mod-row__title">S1 · Vista rápida en galerías</span>
            <span className="gqp-meta-chip gqp-meta-chip--accent">En curso</span>
          </div>
        </div>
      );

    case 'quotas':
      return (
        <div className="gqp-mod-list">
          <div className="gqp-segmented" role="group" aria-label="Estilo de cuotas">
            <button aria-pressed={quotaView === 'bars'} className="gqp-segmented__btn" onClick={() => setQuotaView('bars')} type="button">
              Barras
            </button>
            <button aria-pressed={quotaView === 'compact'} className="gqp-segmented__btn" onClick={() => setQuotaView('compact')} type="button">
              Compacto
            </button>
          </div>
          <div className="gqp-mod-row">
            <span className="gqp-mod-row__title">Sesión (5h)</span>
            <span className="gqp-meta-chip gqp-meta-chip--accent">78% disponible</span>
          </div>
          {quotaView === 'bars' && (
            <div className="gqp-meter-track">
              <span className="gqp-meter-fill gqp-meter-fill--ok" style={{ '--gqp-pct': '78%' } as React.CSSProperties} />
            </div>
          )}
          <div className="gqp-mod-row">
            <span className="gqp-mod-row__title">Cuota semanal</span>
            <span className="gqp-meta-chip">32% · Reinicia 2h 15m</span>
          </div>
        </div>
      );

    case 'skills':
      return (
        <div className="gqp-mod-list">
          <div className="gqp-chips-wrap">
            {['/review', '/plan', '/verify', 'ODD Sync', 'Diff Review'].map((sk) => (
              <button
                key={sk}
                aria-pressed={selectedSkill === sk}
                className="gqp-skill-chip"
                onClick={() => setSelectedSkill(sk)}
                type="button"
              >
                <Sparkles size={11} />
                <span>{sk}</span>
              </button>
            ))}
          </div>
          <div className="gqp-mod-row">
            <span className="gqp-mod-row__title">{`Macro seleccionado: ${selectedSkill}`}</span>
            <span className="gqp-meta-chip gqp-meta-chip--accent">Listo para insertar</span>
          </div>
        </div>
      );

    case 'kite-verse':
      return (
        <div className="gqp-mod-list">
          <svg aria-label="Observatorio KiteVerse" className="gqp-diorama-svg" viewBox="0 0 320 110">
            <line className="gqp-diorama-link" x1="70" x2="160" y1="68" y2="34" />
            <line className="gqp-diorama-link" x1="160" x2="250" y1="34" y2="68" />
            <g className="gqp-diorama-pod" onClick={() => setSelectedPod('telemetry')}>
              <circle className="gqp-diorama-pod--ok" cx="70" cy="68" r="18" />
              <text className="gqp-diorama-label" x="70" y="72">Telemetría</text>
            </g>
            <g className="gqp-diorama-pod" onClick={() => setSelectedPod('orchestrator')}>
              <circle className="gqp-diorama-pod--accent" cx="160" cy="34" r="22" />
              <text className="gqp-diorama-label" x="160" y="38">Orquestador</text>
            </g>
            <g className="gqp-diorama-pod" onClick={() => setSelectedPod('sandbox')}>
              <circle className="gqp-diorama-pod--warn" cx="250" cy="68" r="18" />
              <text className="gqp-diorama-label" x="250" y="72">Sandbox</text>
            </g>
          </svg>
          <div className="gqp-mod-row">
            <span className="gqp-mod-row__title">{`Pod seleccionado: ${selectedPod}`}</span>
            <span className="gqp-meta-chip gqp-meta-chip--accent">3 pods en vivo</span>
          </div>
        </div>
      );

    case 'scripts-runner':
      return (
        <div className="gqp-mod-list">
          {[
            { name: 'verify:gate', cmd: 'npm run verify:gate', runner: 'npm' },
            { name: 'test', cmd: 'cargo test --bin kite-code', runner: 'cargo' },
          ].map((sc) => (
            <div key={sc.name} className="gqp-mod-row">
              <div className="gqp-mod-row__copy">
                <span className="gqp-mod-row__title">{sc.name}</span>
                <span className="gqp-mod-row__sub">{`${sc.runner} · ${sc.cmd}`}</span>
              </div>
              <button className="gqp-mini-btn gqp-mini-btn--accent" type="button">
                <Play size={11} /> Ejecutar
              </button>
            </div>
          ))}
        </div>
      );

    case 'git-timeline':
      return (
        <div className="gqp-mod-list">
          <div className="gqp-mod-row">
            <span className="gqp-mod-row__title">feat/agents-platform-v4 · ↑2 ↓0</span>
            <span className="gqp-meta-chip gqp-meta-chip--accent">2 worktrees</span>
          </div>
          <div className="gqp-mod-row">
            <div className="gqp-mod-row__copy">
              <span className="gqp-mod-row__title">61b49f0 · fix(acp): harden places isolation</span>
              <span className="gqp-mod-row__sub">hace 12m · HEAD</span>
            </div>
            <span className="gqp-meta-chip">Analizar</span>
          </div>
        </div>
      );

    case 'prompt-deck':
      return (
        <div className="gqp-mod-list">
          <div className="gqp-mod-row">
            <div className="gqp-mod-row__copy">
              <span className="gqp-mod-row__title">Auditar diff actual</span>
              <span className="gqp-mod-row__sub">{'Rama {{branch}} · {{workspace}}'}</span>
            </div>
            <span className="gqp-meta-chip gqp-meta-chip--accent">Insertar</span>
          </div>
          <div className="gqp-mod-row">
            <div className="gqp-mod-row__copy">
              <span className="gqp-mod-row__title">Correr tests y corregir</span>
              <span className="gqp-mod-row__sub">Preset de pruebas</span>
            </div>
            <span className="gqp-meta-chip">Insertar</span>
          </div>
        </div>
      );

    case 'agent-trail':
      return (
        <div className="gqp-mod-list">
          <div className="gqp-mod-row">
            <div className="gqp-mod-row__copy">
              <span className="gqp-mod-row__title">coordinator · Editando MarketplaceView.tsx</span>
              <span className="gqp-mod-row__sub">En curso · 1m 24s</span>
            </div>
            <span className="gqp-meta-chip gqp-meta-chip--accent">Activo</span>
          </div>
          <div className="gqp-mod-row">
            <span className="gqp-mod-row__title">5 archivos tocados en la sesión</span>
            <span className="gqp-meta-chip">Abrir</span>
          </div>
        </div>
      );

    case 'session-radar':
      return (
        <div className="gqp-mod-list">
          <div className="gqp-mod-row">
            <span className="gqp-mod-row__title">Presión de contexto · 42%</span>
            <span className="gqp-meta-chip gqp-meta-chip--accent">/compact</span>
          </div>
          <div className="gqp-meter-track">
            <span className="gqp-meter-fill gqp-meter-fill--ok" style={{ '--gqp-pct': '42%' } as React.CSSProperties} />
          </div>
          <div className="gqp-mod-row">
            <span className="gqp-mod-row__title">Claude 78% · Antigravity 91%</span>
            <span className="gqp-meta-chip">Cuotas OK</span>
          </div>
        </div>
      );

    default:
      return (
        <div className="gqp-mod-list">
          <div className="gqp-mod-row">
            <div className="gqp-mod-row__copy">
              <span className="gqp-mod-row__title">{item.name}</span>
              <span className="gqp-mod-row__sub">{resolvePreviewRuntimeLabel(item.runtimeKind, item.id)}</span>
            </div>
            <span className="gqp-meta-chip gqp-meta-chip--accent">
              {item.runtimeKind === 'declarative' ? 'Widgets en vivo' : 'Aislado CSP'}
            </span>
          </div>
          {(item.widgets ?? []).slice(0, 3).map((w) => (
            <div key={w.id} className="gqp-mod-row">
              <span className="gqp-mod-row__title">{w.label}</span>
              <span className="gqp-meta-chip">{w.kind}</span>
            </div>
          ))}
        </div>
      );
  }
};

type ModPreviewViewMode = 'image' | 'interactive';

export interface GalleryModPreviewStageProps {
  item: ModQuickPreviewItem;
}

export const GalleryModPreviewStage: React.FC<GalleryModPreviewStageProps> = ({ item }) => {
  const regions = useMemo(
    () => resolvePreviewRegions(item.allowedRegions, item.allowedSlots, item.defaultRegion),
    [item.allowedRegions, item.allowedSlots, item.defaultRegion]
  );
  const initialRegion: PreviewRegionKey = regions.includes(item.defaultRegion as PreviewRegionKey)
    ? (item.defaultRegion as PreviewRegionKey)
    : regions[0];
  const [selectedRegion, setSelectedRegion] = useState<PreviewRegionKey>(initialRegion);
  const [userViewMode, setUserViewMode] = useState<ModPreviewViewMode | null>(null);
  const [isZoomed, setIsZoomed] = useState(false);
  const [failedDataUrl, setFailedDataUrl] = useState<string | null>(null);

  useEffect(() => {
    setSelectedRegion(initialRegion);
    setUserViewMode(null);
    setIsZoomed(false);
    setFailedDataUrl(null);
  }, [item.id, initialRegion]);

  const previewImages = item.previewImages ?? item.catalogEntry?.previewImages ?? null;
  const previewImageUrl = item.previewImageUrl ?? item.catalogEntry?.previewImageUrl ?? null;
  const previewUrl = pickGalleryPreviewUrl({
    kind: 'mod',
    variant: selectedRegion,
    previewImages,
    previewImageUrl,
  });

  const preview = useGalleryPreviewImage({
    kind: 'mod',
    id: item.id,
    variant: selectedRegion,
    previewUrl,
    eager: true,
  });

  const displayDataUrl =
    preview.dataUrl && preview.dataUrl !== failedDataUrl ? preview.dataUrl : null;
  const hasRealImage = displayDataUrl !== null;
  const effectiveView: ModPreviewViewMode =
    userViewMode === 'interactive' ? 'interactive' : hasRealImage ? 'image' : 'interactive';

  const handleSelectRegion = (nextRegion: PreviewRegionKey) => {
    setSelectedRegion(nextRegion);
    setIsZoomed(false);
    setFailedDataUrl(null);
  };

  const handleSelectViewMode = (nextView: ModPreviewViewMode) => {
    setUserViewMode(nextView);
    setIsZoomed(false);
  };

  const summary = CURATED_SUMMARIES[item.id] ?? {
    sidebarLine: `${item.name} · ${resolvePreviewRuntimeLabel(item.runtimeKind, item.id)}`,
    sidebarPill: item.runtimeKind === 'declarative' ? 'OK' : 'Aislado',
    statusText: `${item.name} · ${resolvePreviewRuntimeLabel(item.runtimeKind, item.id)}`,
  };

  return (
    <div className="gqp-stage" data-testid="gallery-mod-preview-stage">
      <div className="gqp-stage__bar">
        <div aria-label="Tipo de vista previa del mod" className="gqp-segmented" role="group">
          <button
            aria-pressed={effectiveView === 'image'}
            className="gqp-segmented__btn"
            data-testid="mod-preview-view-image"
            disabled={!hasRealImage}
            onClick={() => handleSelectViewMode('image')}
            title={
              hasRealImage
                ? 'Ver captura real del mod en esta región'
                : 'Captura real no disponible para esta región'
            }
            type="button"
          >
            <ImageIcon aria-hidden="true" size={12} />
            <span>Captura real</span>
          </button>
          <button
            aria-pressed={effectiveView === 'interactive'}
            className="gqp-segmented__btn"
            data-testid="mod-preview-view-interactive"
            onClick={() => handleSelectViewMode('interactive')}
            type="button"
          >
            <SlidersHorizontal aria-hidden="true" size={12} />
            <span>Vista interactiva</span>
          </button>
        </div>

        <div aria-label={`Regiones de vista previa para ${item.name}`} className="gqp-segmented" role="tablist">
          {regions.map((region) => (
            <button
              key={region}
              aria-selected={selectedRegion === region}
              className="gqp-segmented__btn"
              data-testid={`gallery-mod-region-${region}`}
              onClick={() => handleSelectRegion(region)}
              role="tab"
              type="button"
            >
              {REGION_LABELS[region]}
            </button>
          ))}
        </div>
      </div>

      {effectiveView === 'image' && displayDataUrl ? (
        <>
          <div
            className="gqp-real-frame gqp-real-frame--mod"
            data-preview-region={selectedRegion}
            data-testid="mod-real-preview-frame"
            data-zoomed={isZoomed ? 'true' : 'false'}
          >
            <div className="gqp-real-frame__head">
              <div className="gqp-real-frame__head-left">
                <span className="gqp-real-frame__title">
                  {`${REGION_LABELS[selectedRegion]} · ${item.name}`}
                </span>
                <span className="gqp-meta-chip gqp-meta-chip--accent">
                  {resolvePreviewRuntimeLabel(item.runtimeKind, item.id)}
                </span>
              </div>

              <div className="gqp-real-frame__head-right">
                <button
                  aria-label={isZoomed ? 'Restaurar zoom 1x' : 'Acercar captura 1.5x'}
                  aria-pressed={isZoomed}
                  className="gqp-zoom-btn"
                  data-testid="mod-preview-zoom-toggle"
                  onClick={() => setIsZoomed((z) => !z)}
                  type="button"
                >
                  {isZoomed ? <ZoomOut aria-hidden="true" size={13} /> : <ZoomIn aria-hidden="true" size={13} />}
                  <span>{isZoomed ? '1.5×' : '1×'}</span>
                </button>
              </div>
            </div>

            <div
              className={`gqp-real-frame__viewport${isZoomed ? ' gqp-real-frame__viewport--zoomed' : ''}`}
            >
              <img
                alt={`Vista previa real del mod ${item.name} en ${REGION_LABELS[selectedRegion]}`}
                className={`gqp-real-frame__img${isZoomed ? ' gqp-real-frame__img--zoomed' : ''}`}
                data-preview-region={selectedRegion}
                data-testid="mod-real-preview-img"
                decoding="async"
                onClick={() => setIsZoomed((z) => !z)}
                onError={() => setFailedDataUrl(displayDataUrl)}
                src={displayDataUrl}
              />
            </div>
          </div>
        </>
      ) : (
        <div className="gqp-mod-grid">
        <div className="gqp-mod-canvas" data-preview-region={selectedRegion}>
          {selectedRegion === 'right-dock' && (
            <div className="gqp-chrome-frame">
              <div className="gqp-chrome-frame__head">
                <span className="gqp-chrome-frame__head-left">
                  <span>Dock derecho · {item.name}</span>
                </span>
                <span className="gqp-meta-chip gqp-meta-chip--accent">
                  {resolvePreviewRuntimeLabel(item.runtimeKind, item.id)}
                </span>
              </div>
              <div className="gqp-chrome-frame__body">
                <ModDockBody item={item} />
              </div>
            </div>
          )}

          {selectedRegion === 'sidebar' && (
            <div className="gqp-sidebar-shell">
              <div className="gqp-sidebar-col">
                <span className="gqp-ghost-bar" />
                <span className="gqp-ghost-bar gqp-ghost-bar--short" />
                {item.id === 'show' ? (
                  <ShowSidebarWidget effectiveMode="chat" prefetchedViews={SHOW_PREVIEW_VIEWS} region="sidebar" />
                ) : (
                  <div className="gqp-mod-row">
                    <span className="gqp-mod-row__title">{summary.sidebarLine}</span>
                    <span className="gqp-meta-chip gqp-meta-chip--accent">{summary.sidebarPill}</span>
                  </div>
                )}
                <span className="gqp-ghost-bar" />
              </div>
              <div aria-hidden="true" className="gqp-sidebar-ghost-area">
                <span className="gqp-ghost-bar" />
                <span className="gqp-ghost-bar gqp-ghost-bar--short" />
                <span className="gqp-ghost-bar" />
              </div>
            </div>
          )}

          {selectedRegion === 'status-bar' && (
            <div className="gqp-statusbar-shell">
              <div aria-hidden="true" className="gqp-statusbar-canvas">
                <span className="gqp-ghost-bar" />
                <span className="gqp-ghost-bar gqp-ghost-bar--short" />
              </div>
              <div className="gqp-statusbar-bar">
                <div className="gqp-statusbar-group">
                  {item.id === 'show' ? (
                    <ShowSidebarWidget effectiveMode="chat" prefetchedViews={SHOW_PREVIEW_VIEWS} region="status-bar" />
                  ) : (
                    <span className="gqp-meta-chip gqp-meta-chip--accent">{summary.statusText}</span>
                  )}
                  <span className="gqp-meta-chip">feat/agents-platform-v4</span>
                </div>
                <span className="gqp-meta-chip">Kite Code</span>
              </div>
            </div>
          )}
        </div>

        <aside className="gqp-detail-card">
          <div className="gqp-detail-section">
            <span className="gqp-detail-label">Descripción</span>
            <p className="gqp-detail-text">{item.description}</p>
          </div>

          <div className="gqp-detail-section">
            <span className="gqp-detail-label">Regiones y slots</span>
            <div className="gqp-chip-list">
              {item.allowedSlots.map((slot) => (
                <span key={slot} className="gqp-meta-chip">
                  {SLOT_LABELS[slot] ?? slot}
                </span>
              ))}
            </div>
          </div>

          {item.dataSlices.length > 0 && (
            <div className="gqp-detail-section">
              <span className="gqp-detail-label">Fuentes de datos</span>
              <div className="gqp-chip-list">
                {item.dataSlices.map((src) => (
                  <span key={src} className="gqp-meta-chip">
                    {SOURCE_LABELS[src] ?? src}
                  </span>
                ))}
              </div>
            </div>
          )}

          <div className="gqp-detail-section">
            <span className="gqp-detail-label">Runtime y peso</span>
            <div className="gqp-chip-list">
              <span className="gqp-meta-chip gqp-meta-chip--accent">
                {resolvePreviewRuntimeLabel(item.runtimeKind, item.id)}
              </span>
              <span className="gqp-meta-chip">{CATEGORY_LABELS[item.category]}</span>
              <span className="gqp-meta-chip">{item.sizeLabel}</span>
            </div>
          </div>
        </aside>
        </div>
      )}
    </div>
  );
};
