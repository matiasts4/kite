import { dispatchPanelCommand } from '../panels/panelCommands';
import {
  MOD_PARAM_INTENT_TYPES,
  MOD_WIDGET_ACTIONS,
  type ModIntent,
  type ModIntentTemplate,
  type ModParameterizedIntent,
  type ModWidgetAction,
} from './modTypes';

export const MOD_INTENT_EVENT = 'kite:mod-intent';
export const MOD_INSERT_PROMPT_EVENT = 'kite:insert-prompt';
export const MOD_OPEN_TAB_EVENT = 'kite:open-mod-tab';
export const MOD_OPEN_FILE_EVENT = 'kite:open-file';
export const MOD_FOCUS_THREAD_EVENT = 'kite:focus-thread';
export const MOD_FOCUS_AGENT_EVENT = 'kite:focus-agent';
export const MOD_OPEN_BROWSER_URL_EVENT = 'kite:open-browser-url';
export const MOD_RESOLVE_APPROVAL_EVENT = 'kite:resolve-approval';
export const MOD_OPEN_STAGE_EVENT = 'kite:open-stage';
export const MOD_OPEN_SETTINGS_EVENT = 'kite:open-settings';
export const MOD_RUN_COMMAND_EVENT = 'kite:mod-command-run';

export interface DispatchModIntentOptions {
  /** Must be explicitly `true` for high-trust intents such as `approval.resolve`. */
  explicitUserGesture?: boolean;
  /** Optional originating mod ID for audit/telemetry tagging. */
  sourceModId?: string;
  /** Optional legacy action callback when bridging v1 string actions. */
  onLegacyAction?: (action: ModWidgetAction) => void;
}

export interface ModIntentEventDetail {
  intent: ModParameterizedIntent;
  sourceModId?: string;
  explicitUserGesture: boolean;
}

export type DispatchModIntentRejectionReason =
  | 'invalid-intent'
  | 'disallowed-intent'
  | 'requires-user-gesture'
  | 'unsafe-payload';

export type DispatchModIntentResult =
  | { ok: true; intent: ModParameterizedIntent; eventName: string }
  | { ok: false; reason: DispatchModIntentRejectionReason; error: string };

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
const COMMAND_ID_RE = /^[a-z0-9][a-z0-9.:_-]{0,63}$/;
const SAFE_ID_RE = /^[a-zA-Z0-9._:@/-]{1,128}$/;
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;
const PROTOTYPE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const PLACEHOLDER_RE = /\{\{([a-zA-Z0-9._-]+)\}\}/g;

type NormalizedFailure = {
  ok: false;
  reason: DispatchModIntentRejectionReason;
  error: string;
};

type NormalizedResult = { ok: true; intent: ModParameterizedIntent } | NormalizedFailure;

const fail = (reason: DispatchModIntentRejectionReason, error: string): NormalizedFailure => ({
  ok: false,
  reason,
  error,
});

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function safeId(value: unknown): string | undefined {
  return typeof value === 'string' && SAFE_ID_RE.test(value.trim()) ? value.trim() : undefined;
}

function dockRegion(value: unknown): 'right-dock' | 'bottom-drawer' | undefined {
  return value === 'right-dock' || value === 'bottom-drawer' ? value : undefined;
}

function isSafeRelativeFilePath(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 400 || CONTROL_CHAR_RE.test(trimmed)) return false;
  return !(
    trimmed.includes('..') ||
    trimmed.includes('\\') ||
    trimmed.startsWith('/') ||
    /%2e/i.test(trimmed) ||
    /%5c/i.test(trimmed) ||
    /^(?:javascript|vbscript|data|file):/i.test(trimmed)
  );
}

function isSafeHttpUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 1024 || CONTROL_CHAR_RE.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function parseLegacyActionString(action: string): NormalizedResult {
  if (!(MOD_WIDGET_ACTIONS as readonly string[]).includes(action)) {
    return fail('disallowed-intent', `Action "${action}" is not in the allowlisted mod intent table`);
  }
  if (action.startsWith('panel.open:')) {
    return { ok: true, intent: { type: 'panel.open', panelId: action.slice('panel.open:'.length) } };
  }
  if (action.startsWith('stage.open:')) {
    const stageId = action.slice('stage.open:'.length) as 'command-center' | 'plans-board' | 'default';
    return { ok: true, intent: { type: 'stage.open', stageId } };
  }
  if (action.startsWith('settings.open:')) {
    const rawTab = action.slice('settings.open:'.length);
    const tab = rawTab === 'customizations' ? 'layouts-mods' : rawTab;
    return { ok: true, intent: { type: 'settings.open', tab } };
  }
  return fail('disallowed-intent', `Unsupported legacy mod action "${action}"`);
}

/**
 * Validates and normalizes either a v1 ModWidgetAction string or v2 ModParameterizedIntent
 * against Kite's strict Option 1 sandbox allowlist.
 */
export function validateAndNormalizeModIntent(input: ModIntent | unknown): NormalizedResult {
  if (typeof input === 'string') return parseLegacyActionString(input);
  if (!isPlainObject(input) || typeof input.type !== 'string') {
    return fail('invalid-intent', 'Mod intent must be an allowlisted action string or typed intent object');
  }
  for (const key of Object.getOwnPropertyNames(input)) {
    if (PROTOTYPE_KEYS.has(key)) {
      return fail('unsafe-payload', `Forbidden prototype key "${key}" in mod intent`);
    }
  }
  if (!(MOD_PARAM_INTENT_TYPES as readonly string[]).includes(input.type)) {
    return fail('disallowed-intent', `Intent type "${input.type}" is not allowlisted`);
  }

  switch (input.type) {
    case 'panel.open': {
      if (typeof input.panelId !== 'string' || !SLUG_RE.test(input.panelId)) {
        return fail('unsafe-payload', 'panel.open requires a valid panelId');
      }
      const region = dockRegion(input.region);
      return { ok: true, intent: { type: 'panel.open', panelId: input.panelId, ...(region ? { region } : {}) } };
    }
    case 'stage.open':
      if (input.stageId !== 'command-center' && input.stageId !== 'plans-board' && input.stageId !== 'default') {
        return fail('unsafe-payload', 'stage.open received an invalid stageId');
      }
      return { ok: true, intent: { type: 'stage.open', stageId: input.stageId } };
    case 'settings.open':
      if (typeof input.tab !== 'string' || !SLUG_RE.test(input.tab)) {
        return fail('unsafe-payload', 'settings.open requires a valid tab slug');
      }
      return {
        ok: true,
        intent: {
          type: 'settings.open',
          tab: input.tab === 'customizations' ? 'layouts-mods' : input.tab,
        },
      };
    case 'prompt.insert': {
      if (typeof input.text !== 'string' || !input.text.trim() || input.text.length > 4000 || /\x00/.test(input.text)) {
        return fail('unsafe-payload', 'prompt.insert requires non-empty text (<= 4000 chars, no null bytes)');
      }
      const threadId = safeId(input.threadId);
      return {
        ok: true,
        intent: {
          type: 'prompt.insert',
          text: input.text,
          ...(typeof input.submit === 'boolean' ? { submit: input.submit } : {}),
          ...(threadId ? { threadId } : {}),
        },
      };
    }
    case 'file.open': {
      if (!isSafeRelativeFilePath(input.path)) {
        return fail('unsafe-payload', 'file.open requires a safe relative path without traversal');
      }
      const region = dockRegion(input.region);
      const line = typeof input.line === 'number' && Number.isInteger(input.line) && input.line >= 1 ? input.line : undefined;
      return {
        ok: true,
        intent: {
          type: 'file.open',
          path: input.path.trim(),
          ...(line !== undefined ? { line } : {}),
          ...(region ? { region } : {}),
        },
      };
    }
    case 'thread.focus': {
      const threadId = safeId(input.threadId);
      if (!threadId) return fail('unsafe-payload', 'thread.focus requires a valid threadId');
      return { ok: true, intent: { type: 'thread.focus', threadId } };
    }
    case 'agent.focus': {
      const agentId = safeId(input.agentId);
      if (!agentId) return fail('unsafe-payload', 'agent.focus requires a valid agentId');
      const threadId = safeId(input.threadId);
      return { ok: true, intent: { type: 'agent.focus', agentId, ...(threadId ? { threadId } : {}) } };
    }
    case 'approval.resolve': {
      const approvalId = safeId(input.approvalId);
      if (!approvalId || (input.decision !== 'approve' && input.decision !== 'deny')) {
        return fail('unsafe-payload', 'approval.resolve requires a valid approvalId and decision ("approve" | "deny")');
      }
      const threadId = safeId(input.threadId);
      return {
        ok: true,
        intent: {
          type: 'approval.resolve',
          approvalId,
          decision: input.decision,
          ...(threadId ? { threadId } : {}),
        },
      };
    }
    case 'mod.openDock': {
      if (typeof input.modId !== 'string' || !SLUG_RE.test(input.modId)) {
        return fail('unsafe-payload', 'mod.openDock requires a valid modId');
      }
      const region = dockRegion(input.region);
      return { ok: true, intent: { type: 'mod.openDock', modId: input.modId, ...(region ? { region } : {}) } };
    }
    case 'url.openBrowser':
      if (!isSafeHttpUrl(input.url)) {
        return fail('unsafe-payload', 'url.openBrowser only allows http:// or https:// URLs');
      }
      return { ok: true, intent: { type: 'url.openBrowser', url: input.url.trim() } };
    case 'command.run': {
      if (typeof input.commandId !== 'string' || !COMMAND_ID_RE.test(input.commandId)) {
        return fail('unsafe-payload', 'command.run requires an allowlisted commandId without shell characters');
      }
      let safeArgs: Record<string, string | number | boolean> | undefined;
      if (input.args !== undefined) {
        if (!isPlainObject(input.args)) return fail('unsafe-payload', 'command.run args must be a plain object');
        safeArgs = {};
        for (const [k, v] of Object.entries(input.args)) {
          if (PROTOTYPE_KEYS.has(k)) continue;
          if (
            typeof v === 'boolean' ||
            (typeof v === 'number' && Number.isFinite(v)) ||
            (typeof v === 'string' && v.length <= 256 && !CONTROL_CHAR_RE.test(v))
          ) {
            safeArgs[k] = v;
          } else {
            return fail('unsafe-payload', `command.run arg "${k}" must be a safe primitive`);
          }
        }
      }
      return { ok: true, intent: { type: 'command.run', commandId: input.commandId, ...(safeArgs ? { args: safeArgs } : {}) } };
    }
    default:
      return fail('disallowed-intent', 'Disallowed mod intent');
  }
}

function emitWindowEvent(eventName: string, detail: unknown): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(eventName, { detail }));
}

/**
 * Validates and dispatches a safe host intent from a mod widget or interactive mod.
 * Strictly enforces `explicitUserGesture === true` for `approval.resolve`.
 */
export function dispatchModIntent(
  intentInput: ModIntent,
  opts?: DispatchModIntentOptions
): DispatchModIntentResult {
  const normalized = validateAndNormalizeModIntent(intentInput);
  if (!normalized.ok) return normalized;

  const { intent } = normalized;
  const explicitUserGesture = opts?.explicitUserGesture === true;
  const sourceModId = opts?.sourceModId;

  if (intent.type === 'approval.resolve' && !explicitUserGesture) {
    return fail(
      'requires-user-gesture',
      'approval.resolve requires explicitUserGesture === true (programmatic auto-approval blocked)'
    );
  }

  if (typeof intentInput === 'string' && opts?.onLegacyAction) {
    opts.onLegacyAction(intentInput);
  }

  const source = sourceModId ? `mod:${sourceModId}` : 'mod-intent';
  let eventName = MOD_INTENT_EVENT;

  switch (intent.type) {
    case 'panel.open': {
      const region = intent.region ?? 'right-dock';
      dispatchPanelCommand({ type: 'dock.toggle', visible: true, region, source });
      dispatchPanelCommand({ type: 'panel.open', panelId: intent.panelId, region, source });
      break;
    }
    case 'stage.open':
      eventName = MOD_OPEN_STAGE_EVENT;
      emitWindowEvent(eventName, { stageId: intent.stageId, sourceModId });
      break;
    case 'settings.open':
      eventName = MOD_OPEN_SETTINGS_EVENT;
      emitWindowEvent(eventName, { tab: intent.tab, sourceModId });
      break;
    case 'prompt.insert':
      eventName = MOD_INSERT_PROMPT_EVENT;
      emitWindowEvent(eventName, {
        text: intent.text,
        submit: Boolean(intent.submit),
        threadId: intent.threadId,
        sourceModId,
      });
      break;
    case 'file.open':
      eventName = MOD_OPEN_FILE_EVENT;
      emitWindowEvent(eventName, {
        path: intent.path,
        line: intent.line,
        region: intent.region,
        sourceModId,
      });
      break;
    case 'thread.focus':
      eventName = MOD_FOCUS_THREAD_EVENT;
      emitWindowEvent(eventName, { threadId: intent.threadId, sourceModId });
      break;
    case 'agent.focus':
      eventName = MOD_FOCUS_AGENT_EVENT;
      emitWindowEvent(eventName, { agentId: intent.agentId, threadId: intent.threadId, sourceModId });
      break;
    case 'approval.resolve':
      eventName = MOD_RESOLVE_APPROVAL_EVENT;
      emitWindowEvent(eventName, {
        approvalId: intent.approvalId,
        decision: intent.decision,
        threadId: intent.threadId,
        sourceModId,
      });
      break;
    case 'mod.openDock': {
      const region = intent.region ?? 'right-dock';
      dispatchPanelCommand({ type: 'dock.toggle', visible: true, region, source });
      eventName = MOD_OPEN_TAB_EVENT;
      emitWindowEvent(eventName, { modId: intent.modId, region, sourceModId });
      break;
    }
    case 'url.openBrowser':
      eventName = MOD_OPEN_BROWSER_URL_EVENT;
      emitWindowEvent(eventName, { url: intent.url, sourceModId });
      break;
    case 'command.run':
      eventName = MOD_RUN_COMMAND_EVENT;
      emitWindowEvent(eventName, { commandId: intent.commandId, args: intent.args, sourceModId });
      break;
  }

  emitWindowEvent(MOD_INTENT_EVENT, {
    intent,
    sourceModId,
    explicitUserGesture,
  } satisfies ModIntentEventDetail);

  return { ok: true, intent, eventName };
}

function readItemField(item: Record<string, unknown>, path: string): unknown {
  const segments = path.split('.');
  if (segments.some((s) => !s || PROTOTYPE_KEYS.has(s))) return undefined;
  let cursor: unknown = item;
  for (const seg of segments) {
    if (cursor === null || cursor === undefined || typeof cursor !== 'object') return undefined;
    if (!Object.prototype.hasOwnProperty.call(cursor, seg)) return undefined;
    cursor = (cursor as Record<string, unknown>)[seg];
  }
  return cursor;
}

/**
 * Safely interpolates a declarative `ModIntentTemplate` against a clicked list item
 * and validates the resulting `ModParameterizedIntent`. Returns `null` if invalid or unsafe.
 */
export function resolveModIntentTemplate(
  template: ModIntentTemplate,
  item: Record<string, unknown>
): ModParameterizedIntent | null {
  const candidate: Record<string, unknown> = { type: template.type };
  if (template.params) {
    for (const [k, rawVal] of Object.entries(template.params)) {
      if (PROTOTYPE_KEYS.has(k)) return null;
      if (typeof rawVal === 'string') {
        let missing = false;
        const interpolated = rawVal.replace(PLACEHOLDER_RE, (_m, fieldPath: string) => {
          const val = readItemField(item, fieldPath);
          if (val === undefined || val === null) {
            missing = true;
            return '';
          }
          return String(val);
        });
        if (missing) return null;
        candidate[k] = interpolated;
      } else {
        candidate[k] = rawVal;
      }
    }
  }
  const validated = validateAndNormalizeModIntent(candidate);
  return validated.ok ? validated.intent : null;
}

export function subscribeModIntents(handler: (detail: ModIntentEventDetail) => void): () => void {
  if (typeof window === 'undefined') return () => undefined;
  const listener = (event: Event) => {
    const custom = event as CustomEvent<ModIntentEventDetail | undefined>;
    if (custom.detail) handler(custom.detail);
  };
  window.addEventListener(MOD_INTENT_EVENT, listener);
  return () => window.removeEventListener(MOD_INTENT_EVENT, listener);
}
