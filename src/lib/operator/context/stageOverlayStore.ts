// Kite Code — Argos Stage Overlay Store (Guide Mode & Anchored Confirmations)
// Reactive in-app visual annotation store driving <ArgosStageOverlay /> without OS permissions.

export type StageAnnotationStyle = 'highlight' | 'arrow' | 'label' | 'confirm';

export interface StageOverlayRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface StageOverlayAnnotation {
  id: string;
  style: StageAnnotationStyle;
  rect: StageOverlayRect;
  label?: string;
  targetTestId?: string | null;
  createdAt: number;
  expiresAt: number | null;
  confirmLabel?: string;
  cancelLabel?: string;
  onConfirm?: () => void | Promise<void>;
  onCancel?: () => void;
}

export interface StageOverlaySnapshot {
  annotations: StageOverlayAnnotation[];
  updatedAt: number;
}

const DEFAULT_TTL_MS = 5500;
const MAX_ACTIVE_ANNOTATIONS = 6;

let annotations: StageOverlayAnnotation[] = [];
let updatedAt = 0;
let cachedSnapshot: StageOverlaySnapshot = { annotations, updatedAt };
let seq = 0;
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const listeners = new Set<() => void>();

function emit(): void {
  updatedAt = Date.now();
  cachedSnapshot = {
    annotations,
    updatedAt,
  };
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // Ignore subscriber exceptions
    }
  }
}

function clearTimer(id: string): void {
  const timer = timers.get(id);
  if (timer) {
    clearTimeout(timer);
    timers.delete(id);
  }
}

export function getStageOverlaySnapshot(): StageOverlaySnapshot {
  return cachedSnapshot;
}

export function subscribeStageOverlay(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function showStageAnnotation(input: {
  style: StageAnnotationStyle;
  rect: StageOverlayRect;
  label?: string;
  targetTestId?: string | null;
  ttlMs?: number | null;
  replaceExisting?: boolean;
  confirmLabel?: string;
  cancelLabel?: string;
  onConfirm?: () => void | Promise<void>;
  onCancel?: () => void;
}): StageOverlayAnnotation {
  const now = Date.now();
  const id = `argos-ann-${++seq}`;
  const ttlMs =
    input.ttlMs === null
      ? null
      : Math.max(400, Math.min(30_000, input.ttlMs ?? DEFAULT_TTL_MS));
  const annotation: StageOverlayAnnotation = {
    id,
    style: input.style,
    rect: {
      x: Math.round(input.rect.x),
      y: Math.round(input.rect.y),
      width: Math.max(8, Math.round(input.rect.width)),
      height: Math.max(8, Math.round(input.rect.height)),
    },
    label: input.label?.trim() || undefined,
    targetTestId: input.targetTestId ?? null,
    createdAt: now,
    expiresAt: ttlMs === null ? null : now + ttlMs,
    confirmLabel: input.confirmLabel,
    cancelLabel: input.cancelLabel,
    onConfirm: input.onConfirm,
    onCancel: input.onCancel,
  };

  if (input.replaceExisting !== false) {
    for (const existing of annotations) {
      clearTimer(existing.id);
    }
    annotations = [annotation];
  } else {
    const next = [...annotations, annotation];
    while (next.length > MAX_ACTIVE_ANNOTATIONS) {
      const removed = next.shift();
      if (removed) clearTimer(removed.id);
    }
    annotations = next;
  }

  if (ttlMs !== null) {
    const timer = setTimeout(() => {
      dismissStageAnnotation(id);
    }, ttlMs);
    timers.set(id, timer);
  }

  emit();
  return annotation;
}

export function dismissStageAnnotation(id: string): boolean {
  const prevLen = annotations.length;
  clearTimer(id);
  annotations = annotations.filter((item) => item.id !== id);
  if (annotations.length !== prevLen) {
    emit();
    return true;
  }
  return false;
}

export function clearStageOverlays(): number {
  const count = annotations.length;
  if (count === 0) return 0;
  for (const item of annotations) {
    clearTimer(item.id);
  }
  annotations = [];
  emit();
  return count;
}

export async function confirmStageAnnotation(id: string): Promise<boolean> {
  const target = annotations.find((item) => item.id === id);
  if (!target) return false;
  const cb = target.onConfirm;
  dismissStageAnnotation(id);
  if (cb) {
    await cb();
  }
  return true;
}

export function cancelStageAnnotation(id: string): boolean {
  const target = annotations.find((item) => item.id === id);
  if (!target) return false;
  const cb = target.onCancel;
  dismissStageAnnotation(id);
  cb?.();
  return true;
}
