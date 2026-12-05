import type { ShowSequenceBlock, ShowSequenceMessageKind } from './types';

export interface LaidOutSequenceActor {
  id: string;
  label: string;
  index: number;
  x: number;
  y: number;
  width: number;
  height: number;
  centerX: number;
}

export interface LaidOutSequenceMessage {
  index: number;
  from: string;
  to: string;
  label: string;
  kind: ShowSequenceMessageKind;
  fromX: number;
  toX: number;
  y: number;
  isSelf: boolean;
}

export interface LaidOutSequenceNote {
  actor: string;
  text: string;
  afterIndex: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LaidOutSequenceDiagram {
  title?: string;
  width: number;
  height: number;
  lifelineTop: number;
  lifelineBottom: number;
  actors: LaidOutSequenceActor[];
  messages: LaidOutSequenceMessage[];
  notes: LaidOutSequenceNote[];
}

export function extractMermaidFrontmatter(src: string): { title?: string; body: string } {
  const normalized = src.replace(/\r\n/g, '\n');
  const match = normalized.match(/^---\n([\s\S]*?)\n---\n?/);
  if (!match) return { body: normalized };
  const fm = match[1];
  let title: string | undefined;
  for (const line of fm.split('\n')) {
    const titleMatch = line.match(/^\s*title\s*:\s*(.+)$/i);
    if (titleMatch) {
      title = titleMatch[1].trim().replace(/^["'](.*)["']$/, '$1');
      break;
    }
  }
  return {
    title,
    body: normalized.slice(match[0].length),
  };
}

/** Parses Mermaid `sequenceDiagram` text into a `ShowSequenceBlock`. */
export function parseMermaidSequence(src: string): ShowSequenceBlock {
  const { title, body } = extractMermaidFrontmatter(src || '');
  const actors = new Map<string, { id: string; label?: string }>();
  const messages: ShowSequenceBlock['messages'] = [];
  const notes: NonNullable<ShowSequenceBlock['notes']> = [];

  const ensureActor = (id: string, label?: string) => {
    const cleanId = id.trim();
    if (!cleanId) return;
    if (!actors.has(cleanId)) {
      actors.set(cleanId, { id: cleanId, label: label?.trim() || cleanId });
    } else if (label?.trim()) {
      actors.get(cleanId)!.label = label.trim();
    }
  };

  for (const rawLine of body.split('\n')) {
    const line = rawLine.replace(/%%.*$/, '').trim();
    if (!line || /^sequenceDiagram\b/i.test(line)) continue;

    const actorMatch = line.match(/^(?:participant|actor)\s+([A-Za-z0-9_.-]+)(?:\s+as\s+(.+))?$/i);
    if (actorMatch) {
      ensureActor(actorMatch[1], actorMatch[2]);
      continue;
    }

    const noteMatch = line.match(
      /^Note\s+(?:right of|left of|over)\s+([A-Za-z0-9_.-]+)(?:\s*,\s*[A-Za-z0-9_.-]+)?\s*:\s*(.+)$/i
    );
    if (noteMatch) {
      ensureActor(noteMatch[1]);
      notes.push({
        actor: noteMatch[1],
        text: noteMatch[2].trim(),
        afterIndex: messages.length - 1,
      });
      continue;
    }

    const msgMatch = line.match(
      /^([A-Za-z0-9_.]+(?:-[A-Za-z0-9_.]+)*)\s*(-->>|-->|--\)|->>|->|-\))[+-]?\s*([A-Za-z0-9_.]+(?:-[A-Za-z0-9_.]+)*)\s*:\s*(.*)$/
    );
    if (msgMatch) {
      const [, from, op, to, label] = msgMatch;
      ensureActor(from);
      ensureActor(to);
      let kind: ShowSequenceMessageKind = 'sync';
      if (op.startsWith('--')) kind = 'reply';
      else if (op.endsWith(')')) kind = 'async';
      messages.push({
        from,
        to,
        label: label.trim(),
        kind,
      });
    }
  }

  return {
    type: 'sequence',
    title,
    actors: Array.from(actors.values()),
    messages,
    notes,
  };
}

/** Computes actor columns, lifeline spans, message arrow rows, and note boxes for a sequence diagram. */
export function layoutSequenceDiagram(block: ShowSequenceBlock): LaidOutSequenceDiagram {
  const actorMap = new Map<string, { id: string; label: string }>();
  for (const actor of block.actors ?? []) {
    actorMap.set(actor.id, { id: actor.id, label: actor.label?.trim() || actor.id });
  }
  for (const msg of block.messages ?? []) {
    if (!actorMap.has(msg.from)) actorMap.set(msg.from, { id: msg.from, label: msg.from });
    if (!actorMap.has(msg.to)) actorMap.set(msg.to, { id: msg.to, label: msg.to });
  }

  const actorList = Array.from(actorMap.values());
  if (actorList.length === 0) {
    return {
      title: block.title,
      width: 0,
      height: 0,
      lifelineTop: 0,
      lifelineBottom: 0,
      actors: [],
      messages: [],
      notes: [],
    };
  }

  const paddingX = 28;
  const actorHeight = 36;
  const actorY = 20;
  const colGap = 44;
  const rowStep = 46;
  const noteHeight = 34;

  let cursorX = paddingX;
  const actors: LaidOutSequenceActor[] = actorList.map((actor, index) => {
    const width = Math.max(112, Math.min(200, actor.label.length * 7.8 + 28));
    const x = cursorX;
    cursorX += width + colGap;
    return {
      id: actor.id,
      label: actor.label,
      index,
      x,
      y: actorY,
      width,
      height: actorHeight,
      centerX: Math.round(x + width / 2),
    };
  });

  const actorCenter = new Map(actors.map((a) => [a.id, a.centerX]));
  const notesByAfter = new Map<number, NonNullable<ShowSequenceBlock['notes']>>();
  for (const note of block.notes ?? []) {
    const key = note.afterIndex ?? -1;
    const list = notesByAfter.get(key) ?? [];
    list.push(note);
    notesByAfter.set(key, list);
  }

  let currentY = actorY + actorHeight + 34;
  const laidOutMessages: LaidOutSequenceMessage[] = [];
  const laidOutNotes: LaidOutSequenceNote[] = [];

  const placeNotesAt = (afterIndex: number) => {
    for (const note of notesByAfter.get(afterIndex) ?? []) {
      const cx = actorCenter.get(note.actor) ?? paddingX + 60;
      const width = Math.max(120, Math.min(240, note.text.length * 6.8 + 24));
      laidOutNotes.push({
        actor: note.actor,
        text: note.text,
        afterIndex,
        x: Math.round(cx - width / 2),
        y: currentY,
        width: Math.round(width),
        height: noteHeight,
      });
      currentY += noteHeight + 16;
    }
  };

  placeNotesAt(-1);

  (block.messages ?? []).forEach((msg, idx) => {
    const fromX = actorCenter.get(msg.from) ?? paddingX;
    const toX = actorCenter.get(msg.to) ?? paddingX;
    const isSelf = msg.from === msg.to;
    laidOutMessages.push({
      index: idx,
      from: msg.from,
      to: msg.to,
      label: msg.label,
      kind: msg.kind ?? 'sync',
      fromX,
      toX,
      y: currentY,
      isSelf,
    });
    currentY += isSelf ? rowStep + 14 : rowStep;
    placeNotesAt(idx);
  });

  const lifelineTop = actorY + actorHeight;
  const lifelineBottom = Math.max(lifelineTop + 40, currentY + 10);
  const totalWidth = Math.max(320, cursorX - colGap + paddingX);

  return {
    title: block.title,
    width: Math.round(totalWidth),
    height: Math.round(lifelineBottom + 24),
    lifelineTop,
    lifelineBottom,
    actors,
    messages: laidOutMessages,
    notes: laidOutNotes,
  };
}
