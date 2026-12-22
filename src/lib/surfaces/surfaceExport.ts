/**
 * Multi-format export engine for all 12 Kite Inline Interactive Surface kinds:
 * Mermaid, standalone SVG, GFM Markdown, RFC-4180 CSV, PNG rasterization,
 * JSON form answers, raw HTML, unified diff `.patch`, and "Add to docs" prompts.
 */

import { layoutDiagram } from './layoutEngine';
import type {
  ChartPoint,
  ChartSpec,
  ChecklistSpec,
  DiagramSpec,
  ErdSpec,
  FormSpec,
  HtmlSpec,
  KanbanSpec,
  ReviewSpec,
  SequenceSpec,
  StateSpec,
  SurfaceColor,
  SurfaceKind,
  SurfaceSpec,
  TableCellValue,
  TableSpec,
  TimelineSpec,
} from './types';

export type ExportFormat =
  | 'mermaid'
  | 'svg'
  | 'markdown'
  | 'csv'
  | 'png'
  | 'json'
  | 'html'
  | 'patch';

const FORMATS_BY_KIND: Record<SurfaceKind, readonly ExportFormat[]> = {
  diagram: ['mermaid', 'svg'],
  sequence: ['mermaid'],
  erd: ['mermaid'],
  state: ['mermaid'],
  timeline: ['mermaid'],
  table: ['markdown', 'csv'],
  checklist: ['markdown'],
  kanban: ['markdown'],
  chart: ['png', 'csv'],
  form: ['json'],
  html: ['html'],
  review: ['patch'],
};

const DOCS_FORMAT_BY_KIND: Record<SurfaceKind, ExportFormat> = {
  diagram: 'mermaid',
  sequence: 'mermaid',
  erd: 'mermaid',
  state: 'mermaid',
  timeline: 'mermaid',
  table: 'markdown',
  checklist: 'markdown',
  kanban: 'markdown',
  chart: 'csv',
  form: 'json',
  html: 'html',
  review: 'patch',
};

const EXT_BY_FORMAT: Record<ExportFormat, string> = {
  mermaid: 'mmd',
  svg: 'svg',
  markdown: 'md',
  csv: 'csv',
  png: 'png',
  json: 'json',
  html: 'html',
  patch: 'patch',
};

/** Returns the supported export formats for a given surface kind. */
export function formatsForKind(kind: SurfaceKind): ExportFormat[] {
  return [...FORMATS_BY_KIND[kind]];
}

/** Returns the canonical documentation-friendly format for a surface kind. */
export function docsFormatForKind(kind: SurfaceKind): ExportFormat {
  return DOCS_FORMAT_BY_KIND[kind];
}

/** Suggests a sanitized filename with the proper extension for a title and export format. */
export function suggestedExportFileName(title: string, format: ExportFormat): string {
  const slug = title
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  const base = slug || 'surface';
  return `${base}.${EXT_BY_FORMAT[format]}`;
}

// ---------------------------------------------------------------------------
// Escaping helpers
// ---------------------------------------------------------------------------

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeMermaidId(id: string): string {
  const clean = id.replace(/[^a-zA-Z0-9_]/g, '_');
  return /^[a-zA-Z_]/.test(clean) ? clean : `n_${clean}`;
}

function escapeMermaidLabel(label: string): string {
  return label.replace(/"/g, "'").replace(/\r?\n/g, ' ');
}

function escapeCsvField(raw: unknown): string {
  const str = raw == null ? '' : String(raw);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function cellToString(val: TableCellValue): string {
  if (val == null) return '';
  if (typeof val === 'object' && 'label' in val) return String(val.label ?? '');
  return String(val);
}

// ---------------------------------------------------------------------------
// Mermaid exporters
// ---------------------------------------------------------------------------

function diagramToMermaid(spec: DiagramSpec): string {
  const lines: string[] = [`flowchart ${spec.direction ?? 'LR'}`];
  const grouped = new Map<string, typeof spec.nodes>();
  const ungrouped: typeof spec.nodes = [];

  for (const n of spec.nodes) {
    if (n.group) {
      let arr = grouped.get(n.group);
      if (!arr) {
        arr = [];
        grouped.set(n.group, arr);
      }
      arr.push(n);
    } else {
      ungrouped.push(n);
    }
  }

  const renderNode = (n: DiagramSpec['nodes'][number]): string => {
    const id = sanitizeMermaidId(n.id);
    const label = escapeMermaidLabel(n.tech ? `${n.label} (${n.tech})` : n.label);
    if (n.kind === 'database' || n.kind === 'storage') return `${id}[("${label}")]`;
    if (n.kind === 'queue') return `${id}[["${label}"]]`;
    if (n.kind === 'client' || n.kind === 'external') return `${id}(["${label}"])`;
    return `${id}["${label}"]`;
  };

  for (const g of spec.groups ?? []) {
    const members = grouped.get(g.id) ?? [];
    if (members.length === 0) continue;
    lines.push(`  subgraph ${sanitizeMermaidId(g.id)}["${escapeMermaidLabel(g.label)}"]`);
    for (const n of members) {
      lines.push(`    ${renderNode(n)}`);
    }
    lines.push('  end');
    grouped.delete(g.id);
  }
  for (const [gId, members] of grouped.entries()) {
    lines.push(`  subgraph ${sanitizeMermaidId(gId)}["${escapeMermaidLabel(gId)}"]`);
    for (const n of members) {
      lines.push(`    ${renderNode(n)}`);
    }
    lines.push('  end');
  }
  for (const n of ungrouped) {
    lines.push(`  ${renderNode(n)}`);
  }

  for (const e of spec.edges) {
    const from = sanitizeMermaidId(e.from);
    const to = sanitizeMermaidId(e.to);
    const arrow = e.style === 'async' || e.style === 'dependency' ? '-.->' : '-->';
    const lbl = e.label ? `|"${escapeMermaidLabel(e.label)}"|` : '';
    lines.push(`  ${from} ${arrow}${lbl} ${to}`);
  }
  return lines.join('\n');
}

function sequenceToMermaid(spec: SequenceSpec): string {
  const lines: string[] = ['sequenceDiagram'];
  for (const p of spec.participants) {
    const keyword = p.kind === 'actor' ? 'actor' : 'participant';
    lines.push(`  ${keyword} ${sanitizeMermaidId(p.id)} as ${escapeMermaidLabel(p.label)}`);
  }

  const frags = spec.fragments ?? [];
  const startFrags = new Map<number, typeof frags>();
  const endFrags = new Map<number, typeof frags>();
  const divMap = new Map<number, string[]>();

  for (const f of frags) {
    const s = startFrags.get(f.fromIndex) ?? [];
    s.push(f);
    startFrags.set(f.fromIndex, s);
    const e = endFrags.get(f.toIndex) ?? [];
    e.push(f);
    endFrags.set(f.toIndex, e);
    for (const d of f.dividers ?? []) {
      const list = divMap.get(d.beforeMessageIndex) ?? [];
      list.push(d.label);
      divMap.set(d.beforeMessageIndex, list);
    }
  }

  spec.messages.forEach((m, idx) => {
    for (const f of startFrags.get(idx) ?? []) {
      lines.push(`  ${f.kind} ${escapeMermaidLabel(f.label)}`);
    }
    for (const divLabel of divMap.get(idx) ?? []) {
      lines.push(`  else ${escapeMermaidLabel(divLabel)}`);
    }
    const from = sanitizeMermaidId(m.from);
    const to = sanitizeMermaidId(m.to);
    const arrow = m.kind === 'return' ? '-->>' : m.kind === 'async' ? '-)' : '->>';
    lines.push(`  ${from}${arrow}${to}: ${escapeMermaidLabel(m.label)}`);
    for (const _f of endFrags.get(idx) ?? []) {
      lines.push('  end');
    }
  });
  return lines.join('\n');
}

function erdToMermaid(spec: ErdSpec): string {
  const lines: string[] = ['erDiagram'];
  for (const t of spec.tables) {
    const id = sanitizeMermaidId(t.id);
    lines.push(`  ${id} {`);
    for (const c of t.columns) {
      const colType = (c.type ?? 'string').replace(/\s+/g, '_');
      const keys: string[] = [];
      if (c.pk) keys.push('PK');
      if (c.fk) keys.push('FK');
      if (c.unique) keys.push('UK');
      const keyStr = keys.length > 0 ? ` ${keys.join(',')}` : '';
      lines.push(`    ${colType} ${sanitizeMermaidId(c.name)}${keyStr}`);
    }
    lines.push('  }');
  }
  const cardMap: Record<ErdSpec['relations'][number]['cardinality'], string> = {
    '1-1': '||--||',
    '1-n': '||--o{',
    'n-1': '}o--||',
    'n-n': '}o--o{',
  };
  for (const r of spec.relations) {
    const from = sanitizeMermaidId(r.from);
    const to = sanitizeMermaidId(r.to);
    const lbl = escapeMermaidLabel(r.label ?? 'relates');
    lines.push(`  ${from} ${cardMap[r.cardinality]} ${to} : "${lbl}"`);
  }
  return lines.join('\n');
}

function stateToMermaid(spec: StateSpec): string {
  const lines: string[] = ['stateDiagram-v2'];
  if (spec.direction === 'LR') {
    lines.push('  direction LR');
  }
  for (const s of spec.states) {
    if (s.kind === 'initial' || s.kind === 'final') continue;
    const id = sanitizeMermaidId(s.id);
    lines.push(`  ${id} : ${escapeMermaidLabel(s.label)}`);
  }
  const stateById = new Map(spec.states.map((s) => [s.id, s]));
  for (const t of spec.transitions) {
    const fromS = stateById.get(t.from);
    const toS = stateById.get(t.to);
    const from = fromS?.kind === 'initial' ? '[*]' : sanitizeMermaidId(t.from);
    const to = toS?.kind === 'final' ? '[*]' : sanitizeMermaidId(t.to);
    const parts: string[] = [];
    if (t.event) parts.push(t.event);
    if (t.guard) parts.push(`[${t.guard}]`);
    if (t.action) parts.push(`/ ${t.action}`);
    const lbl = parts.length > 0 ? ` : ${escapeMermaidLabel(parts.join(' '))}` : '';
    lines.push(`  ${from} --> ${to}${lbl}`);
  }
  return lines.join('\n');
}

function timelineToMermaid(spec: TimelineSpec, title: string): string {
  const lines: string[] = [
    'gantt',
    `  title ${escapeMermaidLabel(title || 'Timeline')}`,
    '  dateFormat YYYY-MM-DD',
  ];
  let currentGroup: string | undefined;
  for (const t of spec.tasks) {
    if (t.group && t.group !== currentGroup) {
      currentGroup = t.group;
      lines.push(`  section ${escapeMermaidLabel(currentGroup)}`);
    }
    const tags: string[] = [];
    if (t.milestone) tags.push('milestone');
    else if ((t.progress ?? 0) >= 100) tags.push('done');
    else if ((t.progress ?? 0) > 0) tags.push('active');
    const tagPrefix = tags.length > 0 ? `${tags.join(', ')}, ` : '';
    lines.push(
      `  ${escapeMermaidLabel(t.label)} :${tagPrefix}${sanitizeMermaidId(t.id)}, ${t.start}, ${t.end}`
    );
  }
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Standalone SVG exporters (diagram & chart)
// ---------------------------------------------------------------------------

const SVG_TINT_PALETTE: Record<SurfaceColor, { fill: string; stroke: string; accent: string }> = {
  blue: { fill: '#172554', stroke: '#3b82f6', accent: '#60a5fa' },
  green: { fill: '#14532d', stroke: '#22c55e', accent: '#4ade80' },
  yellow: { fill: '#451a03', stroke: '#f59e0b', accent: '#fbbf24' },
  red: { fill: '#450a0a', stroke: '#ef4444', accent: '#f87171' },
  purple: { fill: '#2e1065', stroke: '#8b5cf6', accent: '#a78bfa' },
  teal: { fill: '#134e4a', stroke: '#14b8a6', accent: '#2dd4bf' },
  pink: { fill: '#500724', stroke: '#ec4899', accent: '#f472b6' },
  gold: { fill: '#422006', stroke: '#eab308', accent: '#facc15' },
  gray: { fill: '#1e293b', stroke: '#64748b', accent: '#94a3b8' },
};

function diagramToSvg(spec: DiagramSpec, title: string): string {
  const layout = layoutDiagram(spec);
  const { x, y, w, h } = layout.bounds;
  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${x} ${y} ${w} ${h}" width="${Math.ceil(w)}" height="${Math.ceil(h)}" role="img" aria-label="${escapeXml(title)}">`,
    `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="#0f172a"/>`,
  ];

  for (const g of spec.groups ?? []) {
    const r = layout.groups.get(g.id);
    if (!r) continue;
    const pal = SVG_TINT_PALETTE[g.color ?? 'gray'];
    parts.push(
      `<rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" rx="12" fill="${pal.fill}" fill-opacity="0.35" stroke="${pal.stroke}" stroke-opacity="0.55" stroke-width="1.25"/>`,
      `<text x="${r.x + 12}" y="${r.y + 19}" fill="${pal.accent}" font-family="system-ui, sans-serif" font-size="11" font-weight="600">${escapeXml(g.label.toUpperCase())}</text>`
    );
  }

  for (const e of spec.edges) {
    const route = layout.edges.get(e.id);
    if (!route) continue;
    const pal = SVG_TINT_PALETTE[e.color ?? 'gray'];
    const dash = e.style === 'async' || e.style === 'dependency' ? ' stroke-dasharray="6 4"' : '';
    parts.push(
      `<path d="${route.d}" fill="none" stroke="${pal.accent}" stroke-width="1.75"${dash}/>`
    );
    // Open chevron arrowhead at tip
    const { tip, dir } = route;
    const ax = tip.x - dir.x * 8 - dir.y * 5;
    const ay = tip.y - dir.y * 8 + dir.x * 5;
    const bx = tip.x - dir.x * 8 + dir.y * 5;
    const by = tip.y - dir.y * 8 - dir.x * 5;
    parts.push(
      `<polyline points="${ax},${ay} ${tip.x},${tip.y} ${bx},${by}" fill="none" stroke="${pal.accent}" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"/>`
    );
    if (e.label) {
      parts.push(
        `<text x="${route.labelPos.x}" y="${route.labelPos.y}" text-anchor="middle" fill="#cbd5e1" font-family="system-ui, sans-serif" font-size="11">${escapeXml(e.label)}</text>`
      );
    }
  }

  for (const n of spec.nodes) {
    const r = layout.nodes.get(n.id);
    if (!r) continue;
    const pal = SVG_TINT_PALETTE[n.color ?? 'blue'];
    parts.push(
      `<rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" rx="12" fill="${pal.fill}" stroke="${pal.stroke}" stroke-width="1.5"/>`,
      `<text x="${r.x + 14}" y="${r.y + 26}" fill="#f8fafc" font-family="system-ui, sans-serif" font-size="13" font-weight="600">${escapeXml(n.label)}</text>`
    );
    if (n.description) {
      parts.push(
        `<text x="${r.x + 14}" y="${r.y + 48}" fill="#cbd5e1" font-family="system-ui, sans-serif" font-size="11">${escapeXml(n.description.slice(0, 36))}</text>`
      );
    }
    const footer = [n.kind.toUpperCase(), n.tech].filter(Boolean).join(' · ');
    parts.push(
      `<text x="${r.x + 14}" y="${r.y + r.h - 12}" fill="${pal.accent}" font-family="ui-monospace, monospace" font-size="10">${escapeXml(footer)}</text>`
    );
  }

  parts.push('</svg>');
  return parts.join('\n');
}

function chartPointValue(item: number | ChartPoint): number {
  return typeof item === 'number' ? item : item.y;
}

function chartToSvg(spec: ChartSpec, title: string): string {
  const width = 640;
  const height = spec.height ?? 320;
  const padL = 52;
  const padR = 24;
  const padT = 36;
  const padB = 40;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;
  const colors = ['#60a5fa', '#4ade80', '#fbbf24', '#f87171', '#a78bfa', '#2dd4bf'];

  const allVals = spec.series.flatMap((s) => s.data.map(chartPointValue));
  const maxVal = Math.max(1, ...allVals);

  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${escapeXml(title)}">`,
    `<rect x="0" y="0" width="${width}" height="${height}" fill="#0f172a"/>`,
    `<text x="${padL}" y="22" fill="#f8fafc" font-family="system-ui, sans-serif" font-size="13" font-weight="600">${escapeXml(title)}</text>`,
  ];

  if (spec.chartType === 'pie' || spec.chartType === 'donut') {
    const cx = width / 2;
    const cy = height / 2 + 8;
    const r = Math.min(plotW, plotH) * 0.42;
    const vals = (spec.series[0]?.data ?? []).map(chartPointValue);
    const total = Math.max(1, vals.reduce((a, b) => a + Math.max(0, b), 0));
    let angle = -Math.PI / 2;
    vals.forEach((v, i) => {
      const sweep = (Math.max(0, v) / total) * Math.PI * 2;
      const x1 = cx + r * Math.cos(angle);
      const y1 = cy + r * Math.sin(angle);
      const x2 = cx + r * Math.cos(angle + sweep);
      const y2 = cy + r * Math.sin(angle + sweep);
      const large = sweep > Math.PI ? 1 : 0;
      const d = `M ${cx} ${cy} L ${x1} ${y1} A ${r} ${r} 0 ${large} 1 ${x2} ${y2} Z`;
      parts.push(`<path d="${d}" fill="${colors[i % colors.length]}"/>`);
      angle += sweep;
    });
    if (spec.chartType === 'donut') {
      parts.push(`<circle cx="${cx}" cy="${cy}" r="${r * 0.55}" fill="#0f172a"/>`);
    }
  } else {
    const count = Math.max(
      1,
      spec.categories?.length ?? Math.max(...spec.series.map((s) => s.data.length), 1)
    );
    parts.push(
      `<line x1="${padL}" y1="${padT + plotH}" x2="${padL + plotW}" y2="${padT + plotH}" stroke="#334155" stroke-width="1"/>`
    );
    spec.series.forEach((series, sIdx) => {
      const color = colors[sIdx % colors.length]!;
      if (spec.chartType === 'bar') {
        const groupW = plotW / count;
        const barW = Math.max(6, (groupW * 0.72) / Math.max(1, spec.series.length));
        series.data.forEach((pt, idx) => {
          const val = chartPointValue(pt);
          const bh = (Math.max(0, val) / maxVal) * plotH;
          const bx = padL + idx * groupW + groupW * 0.14 + sIdx * barW;
          const by = padT + plotH - bh;
          parts.push(`<rect x="${bx}" y="${by}" width="${barW - 2}" height="${bh}" rx="3" fill="${color}"/>`);
        });
      } else {
        const coords = series.data.map((pt, idx) => {
          const val = chartPointValue(pt);
          const px = padL + (count === 1 ? plotW / 2 : (idx / (count - 1)) * plotW);
          const py = padT + plotH - (Math.max(0, val) / maxVal) * plotH;
          return `${px},${py}`;
        });
        if (coords.length > 0) {
          parts.push(
            `<polyline points="${coords.join(' ')}" fill="none" stroke="${color}" stroke-width="2"/>`
          );
        }
      }
    });
  }

  parts.push('</svg>');
  return parts.join('\n');
}

// ---------------------------------------------------------------------------
// Markdown, CSV, JSON, HTML, Patch exporters
// ---------------------------------------------------------------------------

function tableToMarkdown(spec: TableSpec): string {
  const header = `| ${spec.columns.map((c) => c.label.replace(/\|/g, '\\|')).join(' | ')} |`;
  const sep = `| ${spec.columns.map(() => '---').join(' | ')} |`;
  const rows = spec.rows.map(
    (r) =>
      `| ${spec.columns
        .map((c) => cellToString(r.cells[c.key]).replace(/\|/g, '\\|').replace(/\r?\n/g, ' '))
        .join(' | ')} |`
  );
  return [header, sep, ...rows].join('\n');
}

function tableToCsv(spec: TableSpec): string {
  const header = spec.columns.map((c) => escapeCsvField(c.label)).join(',');
  const rows = spec.rows.map((r) =>
    spec.columns.map((c) => escapeCsvField(cellToString(r.cells[c.key]))).join(',')
  );
  return [header, ...rows].join('\n');
}

function chartToCsv(spec: ChartSpec): string {
  const header = ['Category', ...spec.series.map((s) => s.name)].map(escapeCsvField).join(',');
  const count = Math.max(
    spec.categories?.length ?? 0,
    ...spec.series.map((s) => s.data.length)
  );
  const rows: string[] = [];
  for (let i = 0; i < count; i++) {
    const cat =
      spec.categories?.[i] ??
      (() => {
        const pt = spec.series[0]?.data[i];
        return typeof pt === 'object' && pt !== null ? String(pt.x) : String(i + 1);
      })();
    const vals = spec.series.map((s) => {
      const pt = s.data[i];
      if (pt === undefined) return '';
      return chartPointValue(pt);
    });
    rows.push([cat, ...vals].map(escapeCsvField).join(','));
  }
  return [header, ...rows].join('\n');
}

function checklistToMarkdown(spec: ChecklistSpec, title: string): string {
  const lines: string[] = [`# ${title}`];
  for (const item of spec.items) {
    const mark = item.done || item.status === 'done' ? 'x' : ' ';
    const statusSuffix =
      item.status && item.status !== 'pending' && item.status !== 'done'
        ? ` _(${item.status})_`
        : '';
    lines.push(`- [${mark}] ${item.label}${statusSuffix}`);
    for (const sub of item.items ?? []) {
      const subMark = sub.done || sub.status === 'done' ? 'x' : ' ';
      lines.push(`  - [${subMark}] ${sub.label}`);
    }
  }
  return lines.join('\n');
}

function kanbanToMarkdown(spec: KanbanSpec, title: string): string {
  const lines: string[] = [`# ${title}`];
  for (const col of spec.columns) {
    lines.push('', `## ${col.label}`);
    const cards = spec.cards.filter((c) => c.column === col.id);
    if (cards.length === 0) {
      lines.push('- _(empty)_');
      continue;
    }
    for (const card of cards) {
      const meta: string[] = [];
      if (card.assignee) meta.push(`@${card.assignee}`);
      if (card.tags && card.tags.length > 0) meta.push(card.tags.map((t) => `#${t}`).join(' '));
      const suffix = meta.length > 0 ? ` (${meta.join(' · ')})` : '';
      lines.push(`- **${card.title}**${suffix}`);
    }
  }
  return lines.join('\n');
}

function reviewToPatch(spec: ReviewSpec): string {
  const chunks: string[] = [];
  for (const file of spec.files) {
    chunks.push(`--- a/${file.path}`);
    chunks.push(`+++ b/${file.path}`);
    for (const hunk of file.hunks) {
      const header =
        hunk.header && hunk.header.startsWith('@@')
          ? hunk.header
          : `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`;
      chunks.push(header);
      for (const line of hunk.lines) {
        const prefix = line.type === 'add' ? '+' : line.type === 'del' ? '-' : ' ';
        chunks.push(`${prefix}${line.content}`);
      }
    }
  }
  return chunks.join('\n');
}

// ---------------------------------------------------------------------------
// Public renderExportText & Add-to-docs prompt
// ---------------------------------------------------------------------------

/** Renders a surface spec into its requested export text format. */
export function renderExportText(
  kind: SurfaceKind,
  title: string,
  spec: SurfaceSpec,
  format: ExportFormat
): string {
  if (format === 'mermaid') {
    switch (kind) {
      case 'diagram':
        return diagramToMermaid(spec as DiagramSpec);
      case 'sequence':
        return sequenceToMermaid(spec as SequenceSpec);
      case 'erd':
        return erdToMermaid(spec as ErdSpec);
      case 'state':
        return stateToMermaid(spec as StateSpec);
      case 'timeline':
        return timelineToMermaid(spec as TimelineSpec, title);
      default:
        return '';
    }
  }

  if (format === 'svg' || format === 'png') {
    if (kind === 'diagram') return diagramToSvg(spec as DiagramSpec, title);
    if (kind === 'chart') return chartToSvg(spec as ChartSpec, title);
    return '';
  }

  if (format === 'markdown') {
    if (kind === 'table') return tableToMarkdown(spec as TableSpec);
    if (kind === 'checklist') return checklistToMarkdown(spec as ChecklistSpec, title);
    if (kind === 'kanban') return kanbanToMarkdown(spec as KanbanSpec, title);
    return '';
  }

  if (format === 'csv') {
    if (kind === 'table') return tableToCsv(spec as TableSpec);
    if (kind === 'chart') return chartToCsv(spec as ChartSpec);
    return '';
  }

  if (format === 'json') {
    if (kind === 'form') {
      const formSpec = spec as FormSpec;
      return JSON.stringify(formSpec.values ?? {}, null, 2);
    }
    return JSON.stringify(spec, null, 2);
  }

  if (format === 'html') {
    return kind === 'html' ? (spec as HtmlSpec).html : '';
  }

  if (format === 'patch') {
    return kind === 'review' ? reviewToPatch(spec as ReviewSpec) : '';
  }

  return '';
}

/** Formats a structured "Add to docs" prompt containing the rendered surface artifact. */
export function formatAddToDocsPrompt(
  kind: SurfaceKind,
  title: string,
  spec: SurfaceSpec
): string {
  const fmt = docsFormatForKind(kind);
  const body = renderExportText(kind, title, spec, fmt);
  const fence = fmt === 'patch' ? 'diff' : fmt;
  return `Add the "${title}" (${kind}) surface to the project documentation:\n\n\`\`\`${fence}\n${body}\n\`\`\``;
}

/**
 * Rasterizes an SVG string into a base64-encoded PNG data payload using an offscreen Canvas.
 * Falls back cleanly to base64-encoded SVG in headless/jsdom environments without Canvas 2D.
 */
export async function rasterizeSvgToPngBase64(svgText: string, scale: number = 2): Promise<string> {
  const encodeUtf8Base64 = (text: string): string => {
    const bytes = new TextEncoder().encode(text);
    let binary = '';
    for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]!);
    return btoa(binary);
  };

  if (
    typeof document === 'undefined' ||
    typeof Image === 'undefined' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function'
  ) {
    return encodeUtf8Base64(svgText);
  }

  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext ? canvas.getContext('2d') : null;
  if (!ctx) {
    return encodeUtf8Base64(svgText);
  }

  const wMatch = /width="(\d+(?:\.\d+)?)"/.exec(svgText);
  const hMatch = /height="(\d+(?:\.\d+)?)"/.exec(svgText);
  const width = Math.max(1, Math.ceil(Number(wMatch?.[1] ?? 640)));
  const height = Math.max(1, Math.ceil(Number(hMatch?.[1] ?? 360)));
  canvas.width = Math.ceil(width * scale);
  canvas.height = Math.ceil(height * scale);

  const blob = new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = (err) => reject(err);
      el.src = url;
    });
    ctx.scale(scale, scale);
    ctx.drawImage(img, 0, 0, width, height);
    const dataUrl = canvas.toDataURL('image/png');
    const commaIdx = dataUrl.indexOf(',');
    return commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : encodeUtf8Base64(svgText);
  } catch (err) {
    console.warn('[SurfaceExport] Canvas PNG rasterization failed; falling back to SVG base64:', err);
    return encodeUtf8Base64(svgText);
  } finally {
    URL.revokeObjectURL(url);
  }
}
