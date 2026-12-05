import type { ShowFlowBlock } from './types';
import {
  type DiagramDirection,
  type DiagramEdge,
  type DiagramGraph,
  type DiagramNode,
  type DiagramNodeShape,
  type DiagramNodeStatus,
  type LaidOutEdge,
  type LaidOutGraph,
  type LaidOutNode,
  layoutDiagramGraph,
} from './dagLayout';
import {
  extractMermaidFrontmatter,
  type LaidOutSequenceActor,
  type LaidOutSequenceDiagram,
  type LaidOutSequenceMessage,
  type LaidOutSequenceNote,
  layoutSequenceDiagram,
  parseMermaidSequence,
} from './sequenceLayout';

export {
  layoutDiagramGraph,
  layoutSequenceDiagram,
  parseMermaidSequence,
  type DiagramDirection,
  type DiagramEdge,
  type DiagramGraph,
  type DiagramNode,
  type DiagramNodeShape,
  type DiagramNodeStatus,
  type LaidOutEdge,
  type LaidOutGraph,
  type LaidOutNode,
  type LaidOutSequenceActor,
  type LaidOutSequenceDiagram,
  type LaidOutSequenceMessage,
  type LaidOutSequenceNote,
};

function normalizeStatus(raw?: string): DiagramNodeStatus {
  const lower = raw?.trim().toLowerCase();
  if (lower === 'done') return 'done';
  if (lower === 'active' || lower === 'current' || lower === 'in-progress') return 'active';
  if (lower === 'todo' || lower === 'pending') return 'todo';
  if (lower === 'error' || lower === 'failed') return 'error';
  return 'default';
}

function splitMultilineLabel(raw: string): { title: string; subtitle?: string } {
  const cleaned = raw
    .trim()
    .replace(/^["'](.*)["']$/, '$1')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/\\n/g, '\n');
  const lines = cleaned
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) return { title: '' };
  if (lines.length === 1) return { title: lines[0] };
  return {
    title: lines[0],
    subtitle: lines.slice(1).join(' · '),
  };
}

/** Detects whether Mermaid source is a flowchart, sequence diagram, or unsupported kind. */
export function detectMermaidKind(src: string): 'flowchart' | 'sequence' | 'unsupported' {
  const { body } = extractMermaidFrontmatter(src || '');
  const lines = body
    .split('\n')
    .map((line) => line.replace(/%%.*$/, '').trim())
    .filter(Boolean);
  const first = lines[0] ?? '';
  if (/^(?:flowchart|graph)\b/i.test(first)) return 'flowchart';
  if (/^sequenceDiagram\b/i.test(first)) return 'sequence';
  return 'unsupported';
}

interface ParsedNodeToken {
  id: string;
  title?: string;
  subtitle?: string;
  shape?: DiagramNodeShape;
  status?: DiagramNodeStatus;
  hasExplicitShape: boolean;
}

function parseNodeToken(rawToken: string): ParsedNodeToken | null {
  let token = rawToken.trim();
  if (!token) return null;

  let status: DiagramNodeStatus | undefined;
  const classMatch = token.match(/:::([A-Za-z0-9_-]+)\s*$/);
  if (classMatch) {
    status = normalizeStatus(classMatch[1]);
    token = token.slice(0, classMatch.index).trim();
  }

  const shapePatterns: Array<{ re: RegExp; shape: DiagramNodeShape }> = [
    { re: /^([A-Za-z0-9_.-]+)\s*\[\[([\s\S]*)\]\]$/, shape: 'box' },
    { re: /^([A-Za-z0-9_.-]+)\s*\[([\s\S]*)\]$/, shape: 'box' },
    { re: /^([A-Za-z0-9_.-]+)\s*\(\[([\s\S]*)\]\)$/, shape: 'round' },
    { re: /^([A-Za-z0-9_.-]+)\s*\(\(([\s\S]*)\)\)$/, shape: 'round' },
    { re: /^([A-Za-z0-9_.-]+)\s*\(([\s\S]*)\)$/, shape: 'round' },
    { re: /^([A-Za-z0-9_.-]+)\s*\{\{([\s\S]*)\}\}$/, shape: 'decision' },
    { re: /^([A-Za-z0-9_.-]+)\s*\{([\s\S]*)\}$/, shape: 'decision' },
  ];

  for (const { re, shape } of shapePatterns) {
    const match = token.match(re);
    if (match) {
      const id = match[1];
      const { title, subtitle } = splitMultilineLabel(match[2]);
      return {
        id,
        title: title || id,
        subtitle,
        shape,
        status,
        hasExplicitShape: true,
      };
    }
  }

  const bareMatch = token.match(/^([A-Za-z0-9_.-]+)$/);
  if (bareMatch) {
    return {
      id: bareMatch[1],
      status,
      hasExplicitShape: false,
    };
  }

  return null;
}

const EDGE_OP_RE =
  /(-\.\s*([^.\n]+?)\s*\.->|-\.->|==\s*([^=\n]+?)\s*==>|==>|-->\|([^|\n]+)\||--\s+([^->\n]+?)\s+-->|-->|---\|([^|\n]+)\||---)/g;

/**
 * Parses Mermaid flowchart syntax (`flowchart TD|LR|...` or `graph ...`) into a `DiagramGraph`.
 */
export function parseMermaidFlowchart(src: string): DiagramGraph {
  const { title, body } = extractMermaidFrontmatter(src || '');
  let direction: DiagramDirection = 'TD';
  const nodeMap = new Map<string, DiagramNode>();
  const classOverrides = new Map<string, DiagramNodeStatus>();
  const edges: DiagramEdge[] = [];
  const groupStack: string[] = [];

  const upsertNode = (parsed: ParsedNodeToken): string => {
    const existing = nodeMap.get(parsed.id);
    if (!existing) {
      const nodeTitle = parsed.title ?? parsed.id;
      nodeMap.set(parsed.id, {
        id: parsed.id,
        label: nodeTitle,
        title: nodeTitle,
        subtitle: parsed.subtitle,
        shape: parsed.shape ?? 'box',
        status: parsed.status ?? 'default',
        group: groupStack[groupStack.length - 1],
      });
    } else {
      if (parsed.hasExplicitShape && parsed.title) {
        existing.title = parsed.title;
        existing.label = parsed.title;
        existing.subtitle = parsed.subtitle;
        if (parsed.shape) existing.shape = parsed.shape;
      }
      if (parsed.status && parsed.status !== 'default') {
        existing.status = parsed.status;
      }
      if (!existing.group && groupStack.length > 0) {
        existing.group = groupStack[groupStack.length - 1];
      }
    }
    return parsed.id;
  };

  for (const rawLine of body.split('\n')) {
    const line = rawLine.replace(/%%.*$/, '').trim();
    if (!line) continue;

    const headerMatch = line.match(/^(?:flowchart|graph)\s+(TD|TB|LR|RL)\b/i);
    if (headerMatch) {
      direction = headerMatch[1].toUpperCase() as DiagramDirection;
      continue;
    }
    if (/^(?:flowchart|graph)\b/i.test(line)) {
      continue;
    }

    if (/^(?:classDef|style|linkStyle|click|direction)\b/i.test(line)) {
      continue;
    }

    const subMatch = line.match(/^subgraph\s+(.+)$/i);
    if (subMatch) {
      const labelMatch = subMatch[1].match(/\[([^\]]+)\]/);
      const groupName = (labelMatch ? labelMatch[1] : subMatch[1]).trim();
      groupStack.push(groupName);
      continue;
    }
    if (/^end$/i.test(line)) {
      if (groupStack.length > 0) groupStack.pop();
      continue;
    }

    const classStmtMatch = line.match(/^class\s+([A-Za-z0-9_,.\s-]+?)\s+([A-Za-z0-9_-]+)\s*;?$/);
    if (classStmtMatch) {
      const status = normalizeStatus(classStmtMatch[2]);
      for (const rawId of classStmtMatch[1].split(',')) {
        const id = rawId.trim();
        if (id) classOverrides.set(id, status);
      }
      continue;
    }

    EDGE_OP_RE.lastIndex = 0;
    const segments: string[] = [];
    const operators: Array<{ label?: string; style: 'solid' | 'dashed' }> = [];
    let lastIndex = 0;
    let opMatch: RegExpExecArray | null;

    while ((opMatch = EDGE_OP_RE.exec(line)) !== null) {
      segments.push(line.slice(lastIndex, opMatch.index).trim());
      const fullOp = opMatch[1];
      const opLabel = opMatch[2] ?? opMatch[3] ?? opMatch[4] ?? opMatch[5] ?? opMatch[6];
      operators.push({
        label: opLabel?.trim() || undefined,
        style: fullOp.startsWith('-.') ? 'dashed' : 'solid',
      });
      lastIndex = opMatch.index + opMatch[0].length;
    }
    segments.push(line.slice(lastIndex).trim());

    if (operators.length === 0) {
      const single = parseNodeToken(line.replace(/;$/, ''));
      if (single) upsertNode(single);
      continue;
    }

    const segmentNodeIds: string[][] = segments.map((seg) => {
      const cleanSeg = seg.replace(/;$/, '').trim();
      const ids: string[] = [];
      for (const part of cleanSeg.split('&')) {
        const parsed = parseNodeToken(part);
        if (parsed) {
          ids.push(upsertNode(parsed));
        }
      }
      return ids;
    });

    for (let i = 0; i < operators.length; i += 1) {
      const sources = segmentNodeIds[i] ?? [];
      const targets = segmentNodeIds[i + 1] ?? [];
      const op = operators[i];
      for (const from of sources) {
        for (const to of targets) {
          edges.push({
            from,
            to,
            label: op.label,
            style: op.style,
          });
        }
      }
    }
  }

  for (const [id, status] of classOverrides.entries()) {
    const existing = nodeMap.get(id);
    if (existing) {
      existing.status = status;
    }
  }

  return {
    title,
    direction,
    nodes: Array.from(nodeMap.values()),
    edges,
  };
}

/** Converts a structured `ShowFlowBlock` into a normalized `DiagramGraph`. */
export function buildFlowGraph(block: ShowFlowBlock): DiagramGraph {
  const nodes: DiagramNode[] = (block.nodes ?? []).map((node) => {
    const split = splitMultilineLabel(node.label || node.id);
    return {
      id: node.id,
      label: split.title || node.id,
      title: split.title || node.id,
      subtitle: node.subtitle ?? split.subtitle,
      shape: node.shape ?? 'box',
      status: normalizeStatus(node.status),
      group: node.group,
    };
  });
  const edges: DiagramEdge[] = (block.edges ?? []).map((edge) => ({
    from: edge.from,
    to: edge.to,
    label: edge.label,
    style: edge.style ?? 'solid',
  }));
  return {
    title: block.title,
    direction: block.direction ?? 'TD',
    nodes,
    edges,
  };
}
