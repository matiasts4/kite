import { invokeFlatCommand, isTauriEnvironment } from './core';
import type {
  ShowAnswerRequest,
  ShowAnswerResult,
  ShowBlock,
  ShowBlockType,
  ShowBrowserExportResult,
  ShowChartDatum,
  ShowFlowDirection,
  ShowFlowNodeShape,
  ShowLogOutput,
  ShowLogRunRequest,
  ShowSequenceActor,
  ShowSequenceMessage,
  ShowSequenceNote,
  ShowUpdatedEventPayload,
  ShowUpsertInput,
  ShowUpsertResult,
  ShowViewSpec,
  ShowViewVersionSummary,
} from '../show/types';

export const SHOW_UPDATED_EVENT = 'kite-show-updated';
export const OPEN_SHOW_PANE_EVENT = 'kite:open-show-pane';

export interface OpenShowPaneDetail {
  threadId?: string;
  pane?: string;
}

function asObj(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function mapFlowDirection(raw: unknown): ShowFlowDirection | undefined {
  if (raw === 'down' || raw === 'TD') return 'TD';
  if (raw === 'TB') return 'TB';
  if (raw === 'right' || raw === 'LR') return 'LR';
  if (raw === 'RL') return 'RL';
  return undefined;
}

/**
 * Normalizes a raw backend/MCP block payload into the canonical TypeScript `ShowBlock` shape.
 * Supports both agent MCP wire fields (`text`, tuple `columns`/`rows`, `resolved_patch`, string
 * `before`/`after`, string `answered`) and already-normalized TS fields seamlessly.
 */
export function normalizeShowBlock(raw: unknown): ShowBlock {
  const b = asObj(raw);
  if (!b || typeof b.type !== 'string') {
    return { type: 'markdown', body: '' };
  }
  const title = typeof b.title === 'string' ? b.title : undefined;

  switch (b.type) {
    case 'markdown':
      return {
        type: 'markdown',
        ...(title ? { title } : {}),
        body:
          typeof b.body === 'string'
            ? b.body
            : typeof b.text === 'string'
              ? b.text
              : '',
      };

    case 'mermaid':
      return {
        type: 'mermaid',
        ...(title ? { title } : {}),
        code:
          typeof b.code === 'string'
            ? b.code
            : typeof b.text === 'string'
              ? b.text
              : '',
      };

    case 'blueprint':
      return {
        type: 'blueprint',
        ...(title ? { title } : {}),
        code:
          typeof b.code === 'string'
            ? b.code
            : typeof b.text === 'string'
              ? b.text
              : '',
        ...(typeof b.filePath === 'string' ? { filePath: b.filePath } : {}),
        ...(typeof b.updatedAt === 'number'
          ? { updatedAt: b.updatedAt }
          : typeof b.updated_at === 'number'
            ? { updatedAt: b.updated_at }
            : {}),
      };

    case 'stats': {
      const items = Array.isArray(b.items)
        ? b.items.map((rawItem) => {
            const it = asObj(rawItem) ?? {};
            const deltaVal = it.delta;
            return {
              label: typeof it.label === 'string' ? it.label : '',
              value:
                typeof it.value === 'string' || typeof it.value === 'number'
                  ? it.value
                  : '',
              ...(typeof deltaVal === 'string'
                ? { delta: deltaVal }
                : typeof deltaVal === 'number'
                  ? { delta: String(deltaVal) }
                  : {}),
              ...(typeof it.good === 'boolean' ? { good: it.good } : {}),
              ...(typeof it.note === 'string' ? { note: it.note } : {}),
              ...(Array.isArray(it.spark)
                ? { spark: it.spark.filter((v): v is number => typeof v === 'number') }
                : {}),
            };
          })
        : [];
      return { type: 'stats', ...(title ? { title } : {}), items };
    }

    case 'chart': {
      const rawColumns = Array.isArray(b.columns)
        ? b.columns.filter((c): c is string => typeof c === 'string')
        : [];
      const rawRows = Array.isArray(b.rows) ? b.rows : [];
      let rows: Array<Record<string, ShowChartDatum>>;
      let xKey: string;
      let yKeys: string | string[];

      if (rawRows.length > 0 && Array.isArray(rawRows[0]) && rawColumns.length > 0) {
        rows = rawRows.map((tuple) => {
          const arr = Array.isArray(tuple) ? tuple : [];
          const rec: Record<string, ShowChartDatum> = {};
          rawColumns.forEach((col, i) => {
            rec[col] = (arr[i] as ShowChartDatum) ?? null;
          });
          return rec;
        });
        xKey = typeof b.x === 'string' ? b.x : rawColumns[0] ?? 'x';
        yKeys =
          typeof b.y === 'string'
            ? b.y
            : Array.isArray(b.y)
              ? b.y.filter((c): c is string => typeof c === 'string')
              : rawColumns.filter((c) => c !== xKey);
      } else if (rawRows.length > 0) {
        rows = rawRows.filter((r): r is Record<string, ShowChartDatum> => asObj(r) !== null);
        xKey = typeof b.x === 'string' ? b.x : rows[0] ? Object.keys(rows[0])[0] ?? 'x' : 'x';
        yKeys =
          typeof b.y === 'string'
            ? b.y
            : Array.isArray(b.y)
              ? b.y.filter((c): c is string => typeof c === 'string')
              : rows[0]
                ? Object.keys(rows[0]).filter((k) => k !== xKey)
                : [];
      } else if (Array.isArray(b.y) && b.y.length > 0) {
        const xArr = Array.isArray(b.x) ? b.x : [];
        const firstY = b.y[0];
        if (typeof firstY === 'number') {
          const nums = b.y as number[];
          rows = nums.map((val, i) => ({
            label: xArr[i] != null ? String(xArr[i]) : String(i + 1),
            value: val,
          }));
          xKey = 'label';
          yKeys = ['value'];
        } else if (asObj(firstY)) {
          const seriesList = b.y.map((s, idx) => {
            const so = asObj(s) ?? {};
            const name = typeof so.name === 'string' && so.name.trim() ? so.name : `Series ${idx + 1}`;
            const vals = Array.isArray(so.values)
              ? (so.values as number[])
              : Array.isArray(so.data)
                ? (so.data as number[])
                : [];
            return { name, vals };
          });
          const len = Math.max(xArr.length, ...seriesList.map((s) => s.vals.length));
          rows = Array.from({ length: len }, (_, i) => {
            const rec: Record<string, ShowChartDatum> = {
              label: xArr[i] != null ? String(xArr[i]) : String(i + 1),
            };
            for (const s of seriesList) {
              rec[s.name] = s.vals[i] ?? null;
            }
            return rec;
          });
          xKey = 'label';
          yKeys = seriesList.map((s) => s.name);
        } else {
          rows = [];
          xKey = 'x';
          yKeys = [];
        }
      } else {
        rows = [];
        xKey = typeof b.x === 'string' ? b.x : 'x';
        yKeys = typeof b.y === 'string' ? b.y : [];
      }
      return {
        type: 'chart',
        ...(title ? { title } : {}),
        kind: (b.kind as 'line' | 'area' | 'bar' | 'donut') ?? 'line',
        rows,
        x: xKey,
        y: yKeys,
        ...(typeof b.horizontal === 'boolean' ? { horizontal: b.horizontal } : {}),
        ...(typeof b.stacked === 'boolean' ? { stacked: b.stacked } : {}),
        ...(typeof b.percent === 'boolean' ? { percent: b.percent } : {}),
        ...(typeof b.showValues === 'boolean'
          ? { showValues: b.showValues }
          : typeof b.show_values === 'boolean'
            ? { showValues: b.show_values }
            : {}),
        ...(typeof b.unit === 'string' ? { unit: b.unit } : {}),
        ...(typeof b.height === 'number' ? { height: b.height } : {}),
      };
    }

    case 'flow': {
      const nodes = Array.isArray(b.nodes)
        ? b.nodes.map((rawNode) => {
            const n = asObj(rawNode) ?? {};
            const shape = (n.shape ?? n.kind) as ShowFlowNodeShape | undefined;
            return {
              id: typeof n.id === 'string' ? n.id : '',
              label: typeof n.label === 'string' ? n.label : '',
              ...(typeof n.subtitle === 'string' ? { subtitle: n.subtitle } : {}),
              ...(shape ? { shape } : {}),
              ...(typeof n.status === 'string'
                ? { status: n.status as 'done' | 'active' | 'todo' | 'error' | 'default' | 'current' }
                : {}),
            };
          })
        : [];
      const edges = Array.isArray(b.edges)
        ? b.edges.map((rawEdge) => {
            const e = asObj(rawEdge) ?? {};
            return {
              from: typeof e.from === 'string' ? e.from : '',
              to: typeof e.to === 'string' ? e.to : '',
              ...(typeof e.label === 'string' ? { label: e.label } : {}),
              ...(e.style === 'dashed' || e.style === 'solid'
                ? { style: e.style as 'solid' | 'dashed' }
                : {}),
            };
          })
        : [];
      const direction = mapFlowDirection(b.direction);
      return {
        type: 'flow',
        ...(title ? { title } : {}),
        ...(direction ? { direction } : {}),
        nodes,
        edges,
      };
    }

    case 'sequence': {
      const actors: ShowSequenceActor[] = Array.isArray(b.actors)
        ? b.actors
            .map((a): ShowSequenceActor | null => {
              if (typeof a === 'string') return { id: a, label: a };
              const rec = asObj(a);
              if (rec && typeof rec.id === 'string') {
                return {
                  id: rec.id,
                  label: typeof rec.label === 'string' ? rec.label : rec.id,
                };
              }
              return null;
            })
            .filter((a): a is ShowSequenceActor => a !== null)
        : [];
      const messages: ShowSequenceMessage[] = [];
      const notes: ShowSequenceNote[] = Array.isArray(b.notes)
        ? (b.notes as ShowSequenceNote[])
        : [];
      const rawMsgs = Array.isArray(b.messages) ? b.messages : [];
      for (const rawMsg of rawMsgs) {
        const m = asObj(rawMsg);
        if (!m) continue;
        if (typeof m.note === 'string' && typeof m.over === 'string') {
          notes.push({
            actor: m.over,
            text: m.note,
            afterIndex: Math.max(0, messages.length - 1),
          });
          continue;
        }
        if (typeof m.from === 'string' && typeof m.to === 'string') {
          messages.push({
            from: m.from,
            to: m.to,
            label: typeof m.label === 'string' ? m.label : '',
            kind:
              m.kind === 'reply' || m.kind === 'async' || m.kind === 'sync'
                ? m.kind
                : m.reply === true
                  ? 'reply'
                  : 'sync',
          });
        }
      }
      return {
        type: 'sequence',
        ...(title ? { title } : {}),
        actors,
        messages,
        ...(notes.length > 0 ? { notes } : {}),
      };
    }

    case 'image':
      return {
        type: 'image',
        ...(title ? { title } : {}),
        src:
          typeof b.src === 'string'
            ? b.src
            : typeof b.url === 'string'
              ? b.url
              : typeof b.path === 'string'
                ? b.path
                : '',
        ...(typeof b.alt === 'string' ? { alt: b.alt } : {}),
        ...(typeof b.caption === 'string' ? { caption: b.caption } : {}),
        ...(typeof b.width === 'number' ? { width: b.width } : {}),
        ...(typeof b.height === 'number' ? { height: b.height } : {}),
      };

    case 'compare': {
      const normalizeSide = (side: unknown, fallbackLabel: string) => {
        if (typeof side === 'string') {
          return { src: side, label: fallbackLabel };
        }
        const rec = asObj(side);
        return {
          src: typeof rec?.src === 'string' ? rec.src : '',
          label: typeof rec?.label === 'string' ? rec.label : fallbackLabel,
          ...(typeof rec?.alt === 'string' ? { alt: rec.alt } : {}),
        };
      };
      return {
        type: 'compare',
        ...(title ? { title } : {}),
        before: normalizeSide(b.before, 'Antes'),
        after: normalizeSide(b.after, 'Después'),
        ...(typeof b.caption === 'string' ? { caption: b.caption } : {}),
      };
    }

    case 'diff':
      return {
        type: 'diff',
        ...(title ? { title } : {}),
        ...(typeof b.repo === 'string' ? { repo: b.repo } : {}),
        ...(typeof b.base === 'string' ? { base: b.base } : {}),
        patch:
          typeof b.resolved_patch === 'string'
            ? b.resolved_patch
            : typeof b.patch === 'string'
              ? b.patch
              : '',
        ...(b.viewMode === 'unified' || b.viewMode === 'split'
          ? { viewMode: b.viewMode }
          : {}),
      };

    case 'choice': {
      const answeredRaw = b.answered;
      const answered =
        typeof answeredRaw === 'string' && answeredRaw.trim().length > 0
          ? { label: answeredRaw, answeredAt: Date.now() }
          : asObj(answeredRaw)
            ? (answeredRaw as { optionId?: string; label: string; freeText?: string; answeredAt: number })
            : null;
      return {
        type: 'choice',
        ...(title ? { title } : {}),
        prompt: typeof b.prompt === 'string' ? b.prompt : title ?? '',
        options: Array.isArray(b.options)
          ? (b.options as Array<{ id?: string; label: string; description?: string; preview?: string }>)
          : [],
        allowFreeText: typeof b.allowFreeText === 'boolean' ? b.allowFreeText : true,
        answered,
      };
    }

    case 'confirm': {
      const answeredRaw = b.answered;
      const answered =
        typeof answeredRaw === 'string' && answeredRaw.trim().length > 0
          ? {
              confirmed: !/^(declin|cancel|no|reject)/i.test(answeredRaw.trim()),
              answeredAt: Date.now(),
            }
          : asObj(answeredRaw)
            ? (answeredRaw as { confirmed: boolean; note?: string; answeredAt: number })
            : null;
      return {
        type: 'confirm',
        ...(title ? { title } : {}),
        summary: typeof b.summary === 'string' ? b.summary : '',
        ...(typeof b.consequence === 'string' ? { consequence: b.consequence } : {}),
        ...(typeof b.confirmLabel === 'string'
          ? { confirmLabel: b.confirmLabel }
          : typeof b.confirm_label === 'string'
            ? { confirmLabel: b.confirm_label }
            : {}),
        ...(typeof b.declineLabel === 'string' ? { declineLabel: b.declineLabel } : {}),
        answered,
      };
    }

    case 'prototype': {
      const htmlPath =
        typeof b.htmlPath === 'string'
          ? b.htmlPath
          : typeof b.html_path === 'string'
            ? b.html_path
            : typeof b.path === 'string'
              ? b.path
              : undefined;
      const screenshotPath =
        typeof b.screenshotPath === 'string'
          ? b.screenshotPath
          : typeof b.screenshot_path === 'string'
            ? b.screenshot_path
            : undefined;
      const screenshotUrl =
        typeof b.screenshotUrl === 'string'
          ? b.screenshotUrl
          : typeof b.screenshot_url === 'string'
            ? b.screenshot_url
            : undefined;
      const projectId =
        typeof b.projectId === 'string'
          ? b.projectId
          : typeof b.project_id === 'string'
            ? b.project_id
            : undefined;
      const screenId =
        typeof b.screenId === 'string'
          ? b.screenId
          : typeof b.screen_id === 'string'
            ? b.screen_id
            : undefined;
      const variantLabel =
        typeof b.variantLabel === 'string'
          ? b.variantLabel
          : typeof b.variant_label === 'string'
            ? b.variant_label
            : undefined;
      const allowExternalAssets =
        typeof b.allowExternalAssets === 'boolean'
          ? b.allowExternalAssets
          : typeof b.allow_external_assets === 'boolean'
            ? b.allow_external_assets
            : undefined;
      const viewport =
        b.viewport === 'desktop' || b.viewport === 'tablet' || b.viewport === 'mobile'
          ? b.viewport
          : undefined;
      return {
        type: 'prototype',
        ...(title ? { title } : {}),
        ...(typeof b.html === 'string' ? { html: b.html } : {}),
        ...(htmlPath ? { htmlPath } : {}),
        ...(screenshotPath ? { screenshotPath } : {}),
        ...(screenshotUrl ? { screenshotUrl } : {}),
        ...(viewport ? { viewport } : {}),
        ...(typeof b.width === 'number' ? { width: b.width } : {}),
        ...(typeof b.height === 'number' ? { height: b.height } : {}),
        ...(typeof b.caption === 'string' ? { caption: b.caption } : {}),
        ...(typeof b.source === 'string' ? { source: b.source } : {}),
        ...(projectId ? { projectId } : {}),
        ...(screenId ? { screenId } : {}),
        ...(variantLabel ? { variantLabel } : {}),
        ...(allowExternalAssets !== undefined ? { allowExternalAssets } : {}),
      };
    }

    default:
      return raw as ShowBlock;
  }
}

const VALID_SHOW_BLOCK_TYPES = new Set<ShowBlockType>([
  'markdown',
  'stats',
  'table',
  'chart',
  'flow',
  'sequence',
  'mermaid',
  'blueprint',
  'image',
  'compare',
  'diff',
  'log',
  'choice',
  'confirm',
  'prototype',
]);

function normalizePositiveInt(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 1
    ? Math.floor(value)
    : fallback;
}

export function normalizeShowView(view: ShowViewSpec): ShowViewSpec {
  const raw = view as ShowViewSpec & {
    version_count?: unknown;
    updated_at?: unknown;
    thread_id?: unknown;
    blueprint_path?: unknown;
  };
  const version = normalizePositiveInt(raw.version, 1);
  const versionCount = Math.max(
    version,
    normalizePositiveInt(raw.versionCount ?? raw.version_count, 1)
  );
  return {
    ...view,
    threadId: typeof raw.threadId === 'string' ? raw.threadId : String(raw.thread_id ?? ''),
    updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : Number(raw.updated_at ?? raw.at ?? 0),
    ...(raw.blueprintPath !== undefined || raw.blueprint_path !== undefined
      ? { blueprintPath: raw.blueprintPath ?? (typeof raw.blueprint_path === 'string' ? raw.blueprint_path : undefined) }
      : {}),
    version,
    versionCount,
    blocks: Array.isArray(view.blocks) ? view.blocks.map(normalizeShowBlock) : [],
  };
}

function normalizeShowVersionSummary(raw: unknown): ShowViewVersionSummary | null {
  const obj = asObj(raw);
  if (!obj) return null;
  const version = normalizePositiveInt(obj.version, 0);
  if (version < 1) return null;
  const rawTypes = Array.isArray(obj.blockTypes ?? obj.block_types)
    ? ((obj.blockTypes ?? obj.block_types) as unknown[])
    : [];
  const blockTypes = rawTypes.filter(
    (item): item is ShowBlockType =>
      typeof item === 'string' && VALID_SHOW_BLOCK_TYPES.has(item as ShowBlockType)
  );
  const rawCount = obj.blockCount ?? obj.block_count;
  const blockCount =
    typeof rawCount === 'number' && Number.isFinite(rawCount) && rawCount >= 0
      ? Math.floor(rawCount)
      : blockTypes.length;
  const rawUpdatedAt = obj.updatedAt ?? obj.updated_at;
  const updatedAt =
    typeof rawUpdatedAt === 'number' && Number.isFinite(rawUpdatedAt) ? rawUpdatedAt : 0;

  return {
    version,
    title: typeof obj.title === 'string' ? obj.title : '',
    updatedAt,
    blockCount,
    blockTypes,
  };
}

function normalizeRequiredString(value: string, label: string): string {
  const trimmed = value.trim();
  if (!trimmed) {
    throw new Error(`[ShowCanvas] ${label} is required.`);
  }
  return trimmed;
}

function isDirectImageUrl(src: string): boolean {
  const lower = src.trim().toLowerCase();
  return (
    lower.startsWith('http://') ||
    lower.startsWith('https://') ||
    lower.startsWith('data:') ||
    lower.startsWith('blob:') ||
    lower.startsWith('kite-media://')
  );
}

/** Lists persisted Show views for a thread (returns [] outside Tauri). */
export async function listShowViews(threadId: string): Promise<ShowViewSpec[]> {
  const normalizedThreadId = threadId.trim();
  if (!normalizedThreadId || !isTauriEnvironment()) {
    return [];
  }
  const views = await invokeFlatCommand<ShowViewSpec[]>('show_list_views', {
    threadId: normalizedThreadId,
  });
  return Array.isArray(views) ? views.map(normalizeShowView) : [];
}

/** Fetches a single Show view by thread ID and pane slug (returns null outside Tauri). */
export async function getShowView(
  threadId: string,
  pane: string
): Promise<ShowViewSpec | null> {
  const normalizedThreadId = threadId.trim();
  const normalizedPane = pane.trim();
  if (!normalizedThreadId || !normalizedPane || !isTauriEnvironment()) {
    return null;
  }
  const view = await invokeFlatCommand<ShowViewSpec | null>('show_get_view', {
    threadId: normalizedThreadId,
    pane: normalizedPane,
  });
  return view ? normalizeShowView(view) : null;
}

/** Lists persisted version snapshots for a Show pane (newest first; returns [] outside Tauri). */
export async function listShowVersions(
  threadId: string,
  pane: string
): Promise<ShowViewVersionSummary[]> {
  const normalizedThreadId = threadId.trim();
  const normalizedPane = pane.trim();
  if (!normalizedThreadId || !normalizedPane || !isTauriEnvironment()) {
    return [];
  }
  try {
    const rawList = await invokeFlatCommand<unknown[]>('show_list_versions', {
      threadId: normalizedThreadId,
      pane: normalizedPane,
    });
    if (!Array.isArray(rawList)) return [];
    return rawList
      .map(normalizeShowVersionSummary)
      .filter((item): item is ShowViewVersionSummary => item !== null);
  } catch (err) {
    console.warn('[ShowCanvas] Failed listing Show pane versions:', err);
    return [];
  }
}

/** Fetches a specific historical version snapshot for a Show pane (returns null outside Tauri). */
export async function getShowVersion(
  threadId: string,
  pane: string,
  version: number
): Promise<ShowViewSpec | null> {
  const normalizedThreadId = threadId.trim();
  const normalizedPane = pane.trim();
  if (
    !normalizedThreadId ||
    !normalizedPane ||
    !Number.isFinite(version) ||
    version < 1 ||
    !isTauriEnvironment()
  ) {
    return null;
  }
  try {
    const view = await invokeFlatCommand<ShowViewSpec | null>('show_get_version', {
      threadId: normalizedThreadId,
      pane: normalizedPane,
      version: Math.floor(version),
    });
    return view ? normalizeShowView(view) : null;
  } catch (err) {
    console.warn('[ShowCanvas] Failed fetching Show pane version:', err);
    return null;
  }
}

/** Creates or updates a Show view in the backend store and triggers a live update event. */
export async function upsertShowView(input: ShowUpsertInput): Promise<ShowUpsertResult> {
  const threadId = normalizeRequiredString(input.threadId, 'threadId');
  const pane = normalizeRequiredString(input.pane, 'pane');
  const raw = await invokeFlatCommand<ShowUpsertResult>('show_upsert_view', {
    input: {
      ...input,
      threadId,
      pane,
    },
  });
  return {
    ...raw,
    created: raw.created ?? !raw.updated,
    view: normalizeShowView(raw.view),
  };
}

/** Deletes a Show view from a thread's store. */
export async function deleteShowView(threadId: string, pane: string): Promise<boolean> {
  const normalizedThreadId = normalizeRequiredString(threadId, 'threadId');
  const normalizedPane = normalizeRequiredString(pane, 'pane');
  return invokeFlatCommand<boolean>('show_delete_view', {
    threadId: normalizedThreadId,
    pane: normalizedPane,
  });
}

function toBackendAnswerPayload(
  request: ShowAnswerRequest,
  threadId: string,
  pane: string
): Record<string, unknown> {
  if (request.kind === 'choice') {
    const label = request.freeText?.trim() || request.optionLabel?.trim() || 'Selected';
    return {
      threadId,
      pane,
      blockIndex: request.blockIndex,
      answerType: 'choice',
      label,
      value: request.optionId ?? label,
    };
  }
  if (request.kind === 'confirm') {
    const confirmed = Boolean(request.confirmed);
    return {
      threadId,
      pane,
      blockIndex: request.blockIndex,
      answerType: 'confirm',
      label: confirmed ? 'Confirmed' : 'Declined',
      value: confirmed,
    };
  }
  if (request.kind === 'blueprint_change') {
    return {
      threadId,
      pane,
      blockIndex: request.blockIndex,
      answerType: 'blueprint',
      label: request.nodeLabel?.trim() || request.nodeId || 'step',
      value: {
        node: request.nodeId ?? '',
        text: request.changeRequest?.trim() || '',
      },
    };
  }
  if (request.kind === 'prototype') {
    const action = request.prototypeAction === 'feedback' ? 'feedback' : 'implement';
    return {
      threadId,
      pane,
      blockIndex: request.blockIndex,
      answerType: 'prototype',
      label:
        request.prototypeLabel?.trim() ||
        (action === 'implement' ? 'Implement this view' : 'Request adjustment'),
      value: {
        action,
        ...(request.note?.trim() ? { note: request.note.trim() } : {}),
        ...(request.screenId ? { screenId: request.screenId } : {}),
        ...(request.variantLabel ? { variantLabel: request.variantLabel } : {}),
        ...(request.htmlPath ? { htmlPath: request.htmlPath } : {}),
        ...(request.screenshotPath ? { screenshotPath: request.screenshotPath } : {}),
      },
    };
  }
  const comments = request.diffComments ?? [];
  if (comments.length === 1) {
    return {
      threadId,
      pane,
      blockIndex: request.blockIndex,
      answerType: 'comment',
      label: `${comments[0].file}:${comments[0].line}`,
      value: {
        path: comments[0].file,
        line: comments[0].line,
        text: comments[0].comment,
      },
    };
  }
  const summary =
    request.note?.trim() ||
    comments.map((c) => `${c.file}:${c.line} - ${c.comment}`).join(' | ');
  return {
    threadId,
    pane,
    blockIndex: request.blockIndex,
    answerType: 'review',
    label: summary,
    value: { comments },
  };
}

/** Submits an interactive answer (choice, confirm, diff comment, blueprint change) back to the thread. */
export async function submitShowAnswer(request: ShowAnswerRequest): Promise<ShowAnswerResult> {
  const threadId = normalizeRequiredString(request.threadId, 'threadId');
  const pane = normalizeRequiredString(request.pane, 'pane');
  const wireRequest = toBackendAnswerPayload(request, threadId, pane);
  const raw = await invokeFlatCommand<
    ShowAnswerResult & {
      formattedPrompt?: string;
      deliveredToThread?: boolean;
    }
  >('show_submit_answer', {
    request: wireRequest,
  });
  return {
    view: normalizeShowView(raw.view),
    dispatched: raw.dispatched ?? Boolean(raw.deliveredToThread),
    formattedMessage: raw.formattedMessage ?? raw.formattedPrompt ?? '',
  };
}

/** Executes an explicitly user-approved log command and returns captured output lines. */
export async function runShowLogCommand(request: ShowLogRunRequest): Promise<ShowLogOutput> {
  const threadId = normalizeRequiredString(request.threadId, 'threadId');
  const pane = normalizeRequiredString(request.pane, 'pane');
  const command = normalizeRequiredString(request.command, 'command');
  const raw = await invokeFlatCommand<
    ShowLogOutput & { ranAtMs?: number; requiresApproval?: boolean }
  >('show_run_log_command', {
    request: {
      threadId,
      pane,
      blockIndex: request.blockIndex,
      command,
      approve: request.approved,
      approved: request.approved,
    },
  });
  const stdout = raw.stdout ?? '';
  return {
    command: raw.command ?? command,
    exitCode: raw.exitCode ?? null,
    stdout,
    stderr: raw.stderr ?? '',
    lines: Array.isArray(raw.lines)
      ? raw.lines
      : stdout
        ? stdout.split(/\r?\n/)
        : [],
    truncated: Boolean(raw.truncated),
    timedOut: Boolean(raw.timedOut),
    ranAt: raw.ranAt ?? raw.ranAtMs ?? Date.now(),
    approved: Boolean(raw.approved),
  };
}

/** Exports a Show view into a self-contained HTML artifact suitable for Kite's Browser pane. */
export async function exportShowBrowserPage(
  threadId: string,
  pane: string
): Promise<ShowBrowserExportResult> {
  const normalizedThreadId = normalizeRequiredString(threadId, 'threadId');
  const normalizedPane = normalizeRequiredString(pane, 'pane');
  const raw = await invokeFlatCommand<
    ShowBrowserExportResult & { fileUrl?: string }
  >('show_export_browser_page', {
    threadId: normalizedThreadId,
    pane: normalizedPane,
  });
  return {
    pane: raw.pane ?? normalizedPane,
    threadId: raw.threadId ?? normalizedThreadId,
    url: raw.url ?? raw.fileUrl ?? '',
    filePath: raw.filePath,
    html: raw.html,
  };
}

/**
 * Resolves an image source for display: passes through HTTP(S)/data/blob URLs directly,
 * and loads local filesystem image paths via Tauri as a data URL.
 */
export async function readShowLocalImage(pathOrUrl: string): Promise<string> {
  const normalized = normalizeRequiredString(pathOrUrl, 'pathOrUrl');
  if (isDirectImageUrl(normalized) || !isTauriEnvironment()) {
    return normalized;
  }
  return invokeFlatCommand<string>('show_read_local_image', {
    path: normalized,
  });
}

/**
 * Loads a confined local prototype HTML file via Tauri (`show_read_local_html`).
 * Rejects outside the desktop runtime so callers can surface a clear error or fallback.
 */
export async function readShowLocalHtml(path: string): Promise<string> {
  const normalized = normalizeRequiredString(path, 'path');
  if (!isTauriEnvironment()) {
    throw new Error('Local prototype HTML loading requires the desktop runtime.');
  }
  return invokeFlatCommand<string>('show_read_local_html', {
    path: normalized,
  });
}

/**
 * Subscribes to `kite-show-updated` notifications from both Tauri backend events
 * and local window custom events.
 */
export function subscribeShowUpdated(
  listener: (payload: ShowUpdatedEventPayload) => void
): () => void {
  if (typeof window === 'undefined') {
    return () => {};
  }

  let disposed = false;
  let tauriUnlisten: (() => void) | null = null;

  const onWindowEvent = (event: Event): void => {
    if (disposed) return;
    const customEvent = event as CustomEvent<ShowUpdatedEventPayload | undefined>;
    if (customEvent.detail) {
      listener(customEvent.detail);
    }
  };

  window.addEventListener(SHOW_UPDATED_EVENT, onWindowEvent);

  if (isTauriEnvironment()) {
    void import('@tauri-apps/api/event')
      .then(async ({ listen }) => {
        const unlisten = await listen<ShowUpdatedEventPayload>(SHOW_UPDATED_EVENT, (ev) => {
          if (!disposed && ev.payload) {
            listener(ev.payload);
          }
        });
        if (disposed) {
          void Promise.resolve(unlisten()).catch((err) => {
            console.warn('[ShowCanvas] Failed to unlisten kite-show-updated:', err);
          });
        } else {
          tauriUnlisten = unlisten;
        }
      })
      .catch((err) => {
        console.warn('[ShowCanvas] Failed to subscribe to kite-show-updated Tauri event:', err);
      });
  }

  return () => {
    disposed = true;
    window.removeEventListener(SHOW_UPDATED_EVENT, onWindowEvent);
    if (tauriUnlisten) {
      const fn = tauriUnlisten;
      tauriUnlisten = null;
      void Promise.resolve(fn()).catch((err) => {
        console.warn('[ShowCanvas] Failed to unlisten kite-show-updated:', err);
      });
    }
  };
}

/** Requests opening and focusing a specific Show view pane in RightDock. */
export function requestOpenShowPane(detail: OpenShowPaneDetail): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<OpenShowPaneDetail>(OPEN_SHOW_PANE_EVENT, { detail }));
}
