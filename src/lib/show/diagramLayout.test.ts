import { describe, expect, it } from 'vitest';
import {
  buildFlowGraph,
  detectMermaidKind,
  layoutDiagramGraph,
  layoutSequenceDiagram,
  parseMermaidFlowchart,
  parseMermaidSequence,
} from './diagramLayout';

describe('diagramLayout', () => {
  it('detects Mermaid flowchart, sequence, and unsupported headers', () => {
    expect(
      detectMermaidKind('---\ntitle: Build\n---\n%% comment\nflowchart LR\nA-->B')
    ).toBe('flowchart');
    expect(detectMermaidKind('graph TD\nA-->B')).toBe('flowchart');
    expect(detectMermaidKind('sequenceDiagram\nA->>B: ping')).toBe('sequence');
    expect(detectMermaidKind('pie title Pets\n"Dogs" : 30')).toBe('unsupported');
  });

  it('parses Mermaid flowchart frontmatter, shapes, inline/class statuses, multiline labels, and edges', () => {
    const src = `---
title: Release Pipeline
---
flowchart LR
  A[Build<br/>Vite bundle]:::done --> B{Tests Pass?}
  B -->|yes| C([Deploy]):::current
  B -. retry .-> A
  D[Notify]
  class D,B active
`;
    const graph = parseMermaidFlowchart(src);
    expect(graph.title).toBe('Release Pipeline');
    expect(graph.direction).toBe('LR');

    const nodeA = graph.nodes.find((n) => n.id === 'A');
    expect(nodeA).toMatchObject({
      title: 'Build',
      subtitle: 'Vite bundle',
      shape: 'box',
      status: 'done',
    });

    const nodeB = graph.nodes.find((n) => n.id === 'B');
    expect(nodeB).toMatchObject({
      title: 'Tests Pass?',
      shape: 'decision',
      status: 'active',
    });

    const nodeC = graph.nodes.find((n) => n.id === 'C');
    expect(nodeC).toMatchObject({
      title: 'Deploy',
      shape: 'round',
      status: 'active',
    });

    expect(graph.edges).toEqual([
      { from: 'A', to: 'B', label: undefined, style: 'solid' },
      { from: 'B', to: 'C', label: 'yes', style: 'solid' },
      { from: 'B', to: 'A', label: 'retry', style: 'dashed' },
    ]);
  });

  it('lays out cyclic DAG graphs safely with bounding box and cubic-Bezier paths', () => {
    const graph = buildFlowGraph({
      type: 'flow',
      title: 'Cycle-safe DAG',
      direction: 'TD',
      nodes: [
        { id: 'start', label: 'Start\nInit', shape: 'round', status: 'done' },
        { id: 'check', label: 'Check', shape: 'decision', status: 'current' },
        { id: 'ship', label: 'Ship', shape: 'box', status: 'todo' },
      ],
      edges: [
        { from: 'start', to: 'check' },
        { from: 'check', to: 'ship', label: 'ok' },
        { from: 'check', to: 'start', label: 'retry' },
      ],
    });

    const layout = layoutDiagramGraph(graph);
    expect(layout.nodes).toHaveLength(3);
    expect(layout.edges).toHaveLength(3);
    expect(layout.width).toBeGreaterThan(150);
    expect(layout.height).toBeGreaterThan(150);

    const startNode = layout.nodes.find((n) => n.id === 'start')!;
    const checkNode = layout.nodes.find((n) => n.id === 'check')!;
    const shipNode = layout.nodes.find((n) => n.id === 'ship')!;
    expect(startNode.subtitle).toBe('Init');
    expect(checkNode.status).toBe('active');
    expect(startNode.y).toBeLessThan(checkNode.y);
    expect(checkNode.y).toBeLessThan(shipNode.y);

    for (const edge of layout.edges) {
      expect(edge.path).toMatch(/^M\s+\d+.*C\s+/);
      expect(Number.isFinite(edge.labelX)).toBe(true);
      expect(Number.isFinite(edge.labelY)).toBe(true);
    }

    const backEdge = layout.edges.find((e) => e.from === 'check' && e.to === 'start');
    expect(backEdge?.isBackEdge).toBe(true);
  });

  it('parses and lays out Mermaid sequence diagrams with actors, notes, and self-messages', () => {
    const src = `---
title: Auth Handshake
---
sequenceDiagram
  participant U as User
  participant S as Server
  U->>S: POST /login
  Note right of S: Verify token
  S->>S: Audit log
  S-->>U: 200 OK
`;
    const seq = parseMermaidSequence(src);
    expect(seq.title).toBe('Auth Handshake');
    expect(seq.actors).toEqual([
      { id: 'U', label: 'User' },
      { id: 'S', label: 'Server' },
    ]);
    expect(seq.messages).toHaveLength(3);
    expect(seq.messages[2].kind).toBe('reply');
    expect(seq.notes).toEqual([
      { actor: 'S', text: 'Verify token', afterIndex: 0 },
    ]);

    const laidOut = layoutSequenceDiagram(seq);
    expect(laidOut.actors).toHaveLength(2);
    expect(laidOut.actors[0].centerX).toBeLessThan(laidOut.actors[1].centerX);
    expect(laidOut.messages[1].isSelf).toBe(true);
    expect(laidOut.notes).toHaveLength(1);
    expect(laidOut.width).toBeGreaterThan(300);
    expect(laidOut.height).toBeGreaterThan(200);
  });
});
