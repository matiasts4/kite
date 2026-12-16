export const SURFACE_TREE_LIMITS = {
  maxDepth: 5,
  maxNodes: 24,
  maxProps: 16,
  minPx: 24,
  maxPx: 2400,
  minWeight: 0.1,
  maxWeight: 12.0,
  maxGapPx: 32,
  maxPaddingPx: 32,
} as const;

export const ALLOWLISTED_BUILTIN_SURFACES = [
  'workspace',
  'files',
  'diffs',
  'browser',
  'show',
  'agents',
  'tasks',
  'terminal',
  'quotas',
  'skills',
  'odd-tracker',
  'project-roadmap',
] as const;

export type AllowlistedBuiltinSurface = (typeof ALLOWLISTED_BUILTIN_SURFACES)[number];

export const SURFACE_TARGET_PREFIXES = [
  'band:',
  'mod:',
  'plugin-sidecar:',
  'plugin-mcp:',
] as const;

export const SURFACE_CHROME_KINDS = ['canvas', 'chrome', 'raised'] as const;
export type SurfaceChromeKind = (typeof SURFACE_CHROME_KINDS)[number];

export const SURFACE_TREE_NODE_KINDS = ['row', 'column', 'stack', 'surface'] as const;
export type SurfaceTreeNodeKind = (typeof SURFACE_TREE_NODE_KINDS)[number];

export interface SurfaceSizeSpec {
  px?: number;
  weight?: number;
}

export interface SurfacePaneHeaderSpec {
  visible?: boolean;
  showContextPct?: boolean;
  showSubagentCount?: boolean;
  revealOnHover?: boolean;
}

export type SurfacePropValue = string | number | boolean;

export interface LayoutSurfaceTreeRowNode {
  kind: 'row';
  id: string;
  children: LayoutSurfaceTreeNode[];
  size?: SurfaceSizeSpec;
  minPx?: number;
  maxPx?: number;
  gapPx?: number;
  paddingPx?: number;
  resizable?: boolean;
  hidden?: boolean;
  chrome?: SurfaceChromeKind;
}

export interface LayoutSurfaceTreeColumnNode {
  kind: 'column';
  id: string;
  children: LayoutSurfaceTreeNode[];
  size?: SurfaceSizeSpec;
  minPx?: number;
  maxPx?: number;
  gapPx?: number;
  paddingPx?: number;
  resizable?: boolean;
  hidden?: boolean;
  chrome?: SurfaceChromeKind;
}

export interface LayoutSurfaceTreeStackNode {
  kind: 'stack';
  id: string;
  activeId: string;
  stateKey?: string;
  children: LayoutSurfaceTreeNode[];
  size?: SurfaceSizeSpec;
  minPx?: number;
  maxPx?: number;
  hidden?: boolean;
}

export interface LayoutSurfaceTreeSurfaceNode {
  kind: 'surface';
  id: string;
  surface: string;
  title?: string;
  size?: SurfaceSizeSpec;
  minPx?: number;
  maxPx?: number;
  resizable?: boolean;
  hidden?: boolean;
  props?: Record<string, SurfacePropValue>;
  paneHeader?: SurfacePaneHeaderSpec;
}

export type LayoutSurfaceTreeNode =
  | LayoutSurfaceTreeRowNode
  | LayoutSurfaceTreeColumnNode
  | LayoutSurfaceTreeStackNode
  | LayoutSurfaceTreeSurfaceNode;

const NODE_ID_RE = /^[a-z0-9][a-z0-9-]{0,48}$/;
const STRICT_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
const STATE_KEY_RE = /^[a-z0-9][a-z0-9._:-]{1,95}$/;
const PROP_KEY_RE = /^[a-zA-Z0-9_-]{1,48}$/;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const BUILTIN_SURFACE_SET = new Set<string>(ALLOWLISTED_BUILTIN_SURFACES);

const ROW_COL_KEYS = new Set([
  'kind',
  'id',
  'children',
  'size',
  'minPx',
  'maxPx',
  'gapPx',
  'paddingPx',
  'resizable',
  'hidden',
  'chrome',
]);

const STACK_KEYS = new Set([
  'kind',
  'id',
  'activeId',
  'stateKey',
  'children',
  'size',
  'minPx',
  'maxPx',
  'hidden',
]);

const SURFACE_KEYS = new Set([
  'kind',
  'id',
  'surface',
  'title',
  'size',
  'minPx',
  'maxPx',
  'resizable',
  'hidden',
  'props',
  'paneHeader',
]);

const SIZE_KEYS = new Set(['px', 'weight']);
const PANE_HEADER_KEYS = new Set([
  'visible',
  'showContextPct',
  'showSubagentCount',
  'revealOnHover',
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function containsUnsafeInjection(raw: string): boolean {
  if (/[\0\r\n;{}]/.test(raw)) return true;
  const lower = raw.toLowerCase();
  return (
    lower.includes('url(') ||
    lower.includes('@import') ||
    lower.includes('expression(') ||
    lower.includes('javascript:') ||
    lower.includes('vbscript:') ||
    lower.includes('data:text/html') ||
    lower.includes('<script') ||
    lower.includes('</')
  );
}

function isSafeText(value: unknown, maxLen: number, allowEmpty: boolean): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!allowEmpty && trimmed.length === 0) return false;
  if (trimmed.length > maxLen) return false;
  return !containsUnsafeInjection(value);
}

function checkUnknownKeys(
  obj: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  label: string,
  errors: string[]
): void {
  for (const key of Object.keys(obj)) {
    if (FORBIDDEN_KEYS.has(key) || !allowed.has(key)) {
      errors.push(`${label} contains disallowed key "${key}"`);
    }
  }
}

export function isValidSurfaceTreeNodeId(id: unknown): id is string {
  return typeof id === 'string' && NODE_ID_RE.test(id);
}

export function isValidSurfaceStateKey(key: unknown): key is string {
  return typeof key === 'string' && !FORBIDDEN_KEYS.has(key) && STATE_KEY_RE.test(key);
}

export function isValidSurfaceTarget(surface: unknown): surface is string {
  if (typeof surface !== 'string') return false;
  if (BUILTIN_SURFACE_SET.has(surface)) return true;
  for (const prefix of SURFACE_TARGET_PREFIXES) {
    if (surface.startsWith(prefix)) {
      const slug = surface.slice(prefix.length);
      return STRICT_SLUG_RE.test(slug);
    }
  }
  return false;
}

function validateSizeAndBounds(
  raw: Record<string, unknown>,
  label: string,
  errors: string[]
): { size?: SurfaceSizeSpec; minPx?: number; maxPx?: number } {
  let size: SurfaceSizeSpec | undefined;
  if (raw.size !== undefined) {
    if (!isPlainObject(raw.size)) {
      errors.push(`${label}.size must be an object`);
    } else {
      checkUnknownKeys(raw.size, SIZE_KEYS, `${label}.size`, errors);
      const spec: SurfaceSizeSpec = {};
      if (raw.size.px !== undefined) {
        if (
          typeof raw.size.px !== 'number' ||
          !Number.isFinite(raw.size.px) ||
          raw.size.px < SURFACE_TREE_LIMITS.minPx ||
          raw.size.px > SURFACE_TREE_LIMITS.maxPx
        ) {
          errors.push(
            `${label}.size.px must be within [${SURFACE_TREE_LIMITS.minPx}, ${SURFACE_TREE_LIMITS.maxPx}]`
          );
        } else {
          spec.px = raw.size.px;
        }
      }
      if (raw.size.weight !== undefined) {
        if (
          typeof raw.size.weight !== 'number' ||
          !Number.isFinite(raw.size.weight) ||
          raw.size.weight < SURFACE_TREE_LIMITS.minWeight ||
          raw.size.weight > SURFACE_TREE_LIMITS.maxWeight
        ) {
          errors.push(
            `${label}.size.weight must be within [${SURFACE_TREE_LIMITS.minWeight}, ${SURFACE_TREE_LIMITS.maxWeight}]`
          );
        } else {
          spec.weight = raw.size.weight;
        }
      }
      if (raw.size.px === undefined && raw.size.weight === undefined) {
        errors.push(`${label}.size must specify "px" or "weight"`);
      }
      size = spec;
    }
  }

  let minPx: number | undefined;
  if (raw.minPx !== undefined) {
    if (
      typeof raw.minPx !== 'number' ||
      !Number.isFinite(raw.minPx) ||
      raw.minPx < SURFACE_TREE_LIMITS.minPx ||
      raw.minPx > SURFACE_TREE_LIMITS.maxPx
    ) {
      errors.push(
        `${label}.minPx must be within [${SURFACE_TREE_LIMITS.minPx}, ${SURFACE_TREE_LIMITS.maxPx}]`
      );
    } else {
      minPx = raw.minPx;
    }
  }

  let maxPx: number | undefined;
  if (raw.maxPx !== undefined) {
    if (
      typeof raw.maxPx !== 'number' ||
      !Number.isFinite(raw.maxPx) ||
      raw.maxPx < SURFACE_TREE_LIMITS.minPx ||
      raw.maxPx > SURFACE_TREE_LIMITS.maxPx
    ) {
      errors.push(
        `${label}.maxPx must be within [${SURFACE_TREE_LIMITS.minPx}, ${SURFACE_TREE_LIMITS.maxPx}]`
      );
    } else {
      maxPx = raw.maxPx;
    }
  }

  if (minPx !== undefined && maxPx !== undefined && minPx > maxPx) {
    errors.push(`${label}.minPx (${minPx}) cannot exceed maxPx (${maxPx})`);
  }

  return { size, minPx, maxPx };
}

function validateSurfaceProps(
  rawProps: unknown,
  label: string,
  errors: string[]
): Record<string, SurfacePropValue> | undefined {
  if (rawProps === undefined) return undefined;
  if (!isPlainObject(rawProps)) {
    errors.push(`${label}.props must be a plain object`);
    return undefined;
  }
  const entries = Object.entries(rawProps);
  if (entries.length > SURFACE_TREE_LIMITS.maxProps) {
    errors.push(`${label}.props cannot exceed ${SURFACE_TREE_LIMITS.maxProps} entries`);
    return undefined;
  }
  const clean: Record<string, SurfacePropValue> = {};
  for (const [k, v] of entries) {
    if (FORBIDDEN_KEYS.has(k) || !PROP_KEY_RE.test(k)) {
      errors.push(`${label}.props contains invalid or forbidden key "${k}"`);
      continue;
    }
    if (typeof v === 'boolean') {
      clean[k] = v;
    } else if (typeof v === 'number' && Number.isFinite(v)) {
      clean[k] = v;
    } else if (isSafeText(v, 280, true)) {
      clean[k] = v;
    } else {
      errors.push(
        `${label}.props.${k} must be a flat safe scalar (boolean, finite number, or safe string)`
      );
    }
  }
  return clean;
}

function validatePaneHeader(
  rawHeader: unknown,
  label: string,
  errors: string[]
): SurfacePaneHeaderSpec | undefined {
  if (rawHeader === undefined) return undefined;
  if (!isPlainObject(rawHeader)) {
    errors.push(`${label}.paneHeader must be an object`);
    return undefined;
  }
  checkUnknownKeys(rawHeader, PANE_HEADER_KEYS, `${label}.paneHeader`, errors);
  const spec: SurfacePaneHeaderSpec = {};
  for (const key of PANE_HEADER_KEYS) {
    const val = rawHeader[key];
    if (val !== undefined) {
      if (typeof val !== 'boolean') {
        errors.push(`${label}.paneHeader.${key} must be a boolean`);
      } else {
        spec[key as keyof SurfacePaneHeaderSpec] = val;
      }
    }
  }
  return spec;
}

interface WalkState {
  seenIds: Set<string>;
  nodeCount: number;
  workspaceCount: number;
  errors: string[];
}

function validateNodeRecursive(
  raw: unknown,
  label: string,
  depth: number,
  state: WalkState
): LayoutSurfaceTreeNode | null {
  if (depth > SURFACE_TREE_LIMITS.maxDepth) {
    state.errors.push(`${label} exceeds maximum depth of ${SURFACE_TREE_LIMITS.maxDepth}`);
    return null;
  }
  state.nodeCount += 1;
  if (state.nodeCount > SURFACE_TREE_LIMITS.maxNodes) {
    state.errors.push(`${label} exceeds maximum of ${SURFACE_TREE_LIMITS.maxNodes} nodes`);
    return null;
  }
  if (!isPlainObject(raw)) {
    state.errors.push(`${label} must be an object`);
    return null;
  }

  const kind = raw.kind;
  const id = raw.id;
  if (!isValidSurfaceTreeNodeId(id)) {
    state.errors.push(`${label}.id must match ^[a-z0-9][a-z0-9-]{0,48}$`);
  } else if (state.seenIds.has(id)) {
    state.errors.push(`Duplicate surface tree node id "${id}" at ${label}`);
  } else {
    state.seenIds.add(id);
  }

  if (kind === 'row' || kind === 'column') {
    checkUnknownKeys(raw, ROW_COL_KEYS, label, state.errors);
    const { size, minPx, maxPx } = validateSizeAndBounds(raw, label, state.errors);

    let gapPx: number | undefined;
    if (raw.gapPx !== undefined) {
      if (
        typeof raw.gapPx !== 'number' ||
        !Number.isFinite(raw.gapPx) ||
        raw.gapPx < 0 ||
        raw.gapPx > SURFACE_TREE_LIMITS.maxGapPx
      ) {
        state.errors.push(`${label}.gapPx must be within [0, ${SURFACE_TREE_LIMITS.maxGapPx}]`);
      } else {
        gapPx = raw.gapPx;
      }
    }

    let paddingPx: number | undefined;
    if (raw.paddingPx !== undefined) {
      if (
        typeof raw.paddingPx !== 'number' ||
        !Number.isFinite(raw.paddingPx) ||
        raw.paddingPx < 0 ||
        raw.paddingPx > SURFACE_TREE_LIMITS.maxPaddingPx
      ) {
        state.errors.push(
          `${label}.paddingPx must be within [0, ${SURFACE_TREE_LIMITS.maxPaddingPx}]`
        );
      } else {
        paddingPx = raw.paddingPx;
      }
    }

    if (raw.resizable !== undefined && typeof raw.resizable !== 'boolean') {
      state.errors.push(`${label}.resizable must be a boolean`);
    }
    if (raw.hidden !== undefined && typeof raw.hidden !== 'boolean') {
      state.errors.push(`${label}.hidden must be a boolean`);
    }
    let chrome: SurfaceChromeKind | undefined;
    if (raw.chrome !== undefined) {
      if (
        typeof raw.chrome !== 'string' ||
        !(SURFACE_CHROME_KINDS as readonly string[]).includes(raw.chrome)
      ) {
        state.errors.push(`${label}.chrome must be one of: ${SURFACE_CHROME_KINDS.join(', ')}`);
      } else {
        chrome = raw.chrome as SurfaceChromeKind;
      }
    }

    const children: LayoutSurfaceTreeNode[] = [];
    if (!Array.isArray(raw.children) || raw.children.length === 0) {
      state.errors.push(`${label}.children must be a non-empty array`);
    } else {
      raw.children.forEach((child, idx) => {
        const parsed = validateNodeRecursive(
          child,
          `${label}.children[${idx}]`,
          depth + 1,
          state
        );
        if (parsed) children.push(parsed);
      });
    }

    return {
      kind,
      id: typeof id === 'string' ? id : '',
      children,
      ...(size !== undefined ? { size } : {}),
      ...(minPx !== undefined ? { minPx } : {}),
      ...(maxPx !== undefined ? { maxPx } : {}),
      ...(gapPx !== undefined ? { gapPx } : {}),
      ...(paddingPx !== undefined ? { paddingPx } : {}),
      ...(typeof raw.resizable === 'boolean' ? { resizable: raw.resizable } : {}),
      ...(typeof raw.hidden === 'boolean' ? { hidden: raw.hidden } : {}),
      ...(chrome !== undefined ? { chrome } : {}),
    };
  }

  if (kind === 'stack') {
    checkUnknownKeys(raw, STACK_KEYS, label, state.errors);
    const { size, minPx, maxPx } = validateSizeAndBounds(raw, label, state.errors);

    if (typeof raw.activeId !== 'string' || !isValidSurfaceTreeNodeId(raw.activeId)) {
      state.errors.push(`${label}.activeId must be a valid node id`);
    }
    let stateKey: string | undefined;
    if (raw.stateKey !== undefined) {
      if (!isValidSurfaceStateKey(raw.stateKey)) {
        state.errors.push(`${label}.stateKey must match ^[a-z0-9][a-z0-9._:-]{1,95}$`);
      } else {
        stateKey = raw.stateKey;
      }
    }
    if (raw.hidden !== undefined && typeof raw.hidden !== 'boolean') {
      state.errors.push(`${label}.hidden must be a boolean`);
    }

    const children: LayoutSurfaceTreeNode[] = [];
    if (!Array.isArray(raw.children) || raw.children.length === 0) {
      state.errors.push(`${label}.children must be a non-empty array`);
    } else {
      raw.children.forEach((child, idx) => {
        const parsed = validateNodeRecursive(
          child,
          `${label}.children[${idx}]`,
          depth + 1,
          state
        );
        if (parsed) children.push(parsed);
      });
      if (typeof raw.activeId === 'string' && !children.some((c) => c.id === raw.activeId)) {
        state.errors.push(`${label}.activeId "${raw.activeId}" must match a direct child id`);
      }
    }

    return {
      kind: 'stack',
      id: typeof id === 'string' ? id : '',
      activeId: typeof raw.activeId === 'string' ? raw.activeId : '',
      ...(stateKey !== undefined ? { stateKey } : {}),
      children,
      ...(size !== undefined ? { size } : {}),
      ...(minPx !== undefined ? { minPx } : {}),
      ...(maxPx !== undefined ? { maxPx } : {}),
      ...(typeof raw.hidden === 'boolean' ? { hidden: raw.hidden } : {}),
    };
  }

  if (kind === 'surface') {
    checkUnknownKeys(raw, SURFACE_KEYS, label, state.errors);
    const { size, minPx, maxPx } = validateSizeAndBounds(raw, label, state.errors);

    if (!isValidSurfaceTarget(raw.surface)) {
      state.errors.push(`${label}.surface "${String(raw.surface)}" is not an allowlisted target`);
    } else if (raw.surface === 'workspace') {
      state.workspaceCount += 1;
    }

    let title: string | undefined;
    if (raw.title !== undefined) {
      if (!isSafeText(raw.title, 64, false)) {
        state.errors.push(`${label}.title must be a safe 1..64 char string`);
      } else {
        title = raw.title.trim();
      }
    }
    if (raw.resizable !== undefined && typeof raw.resizable !== 'boolean') {
      state.errors.push(`${label}.resizable must be a boolean`);
    }
    if (raw.hidden !== undefined && typeof raw.hidden !== 'boolean') {
      state.errors.push(`${label}.hidden must be a boolean`);
    }

    const props = validateSurfaceProps(raw.props, label, state.errors);
    const paneHeader = validatePaneHeader(raw.paneHeader, label, state.errors);

    return {
      kind: 'surface',
      id: typeof id === 'string' ? id : '',
      surface: typeof raw.surface === 'string' ? raw.surface : '',
      ...(title !== undefined ? { title } : {}),
      ...(size !== undefined ? { size } : {}),
      ...(minPx !== undefined ? { minPx } : {}),
      ...(maxPx !== undefined ? { maxPx } : {}),
      ...(typeof raw.resizable === 'boolean' ? { resizable: raw.resizable } : {}),
      ...(typeof raw.hidden === 'boolean' ? { hidden: raw.hidden } : {}),
      ...(props !== undefined ? { props } : {}),
      ...(paneHeader !== undefined ? { paneHeader } : {}),
    };
  }

  state.errors.push(`${label}.kind must be one of: ${SURFACE_TREE_NODE_KINDS.join(', ')}`);
  return null;
}

export type SurfaceTreeValidationResult =
  | { ok: true; tree: LayoutSurfaceTreeNode }
  | { ok: false; errors: string[] };

export function validateSurfaceTree(
  root: unknown,
  label = 'layout.surfaceTree'
): SurfaceTreeValidationResult {
  const state: WalkState = {
    seenIds: new Set<string>(),
    nodeCount: 0,
    workspaceCount: 0,
    errors: [],
  };
  const tree = validateNodeRecursive(root, label, 1, state);
  if (state.workspaceCount !== 1) {
    state.errors.push(
      `${label} must contain exactly one "workspace" surface (found ${state.workspaceCount})`
    );
  }
  if (state.errors.length > 0 || !tree) {
    return { ok: false, errors: state.errors };
  }
  return { ok: true, tree };
}

export function sanitizeSurfaceTree(raw: unknown): LayoutSurfaceTreeNode | undefined {
  if (raw === undefined) return undefined;
  const res = validateSurfaceTree(raw, 'layout.surfaceTree');
  return res.ok ? res.tree : undefined;
}

export function collectSurfaceTreeTargets(root: LayoutSurfaceTreeNode): string[] {
  const targets: string[] = [];
  const seen = new Set<string>();
  const visit = (node: LayoutSurfaceTreeNode) => {
    if (node.kind === 'surface') {
      if (!seen.has(node.surface)) {
        seen.add(node.surface);
        targets.push(node.surface);
      }
      return;
    }
    for (const child of node.children) {
      visit(child);
    }
  };
  visit(root);
  return targets;
}
