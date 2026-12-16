import { validateAndNormalizeModIntent } from './modIntentDispatcher';
import { validateModOverlaySpec, validateModPaletteCommands } from './modSchemaV3';
import {
  GALLERY_PREVIEW_VARIANTS,
  MAX_MOD_CONFIG_FIELDS,
  MAX_MOD_DATA_SOURCES,
  MAX_MOD_ITEM_LIST_ITEMS,
  MAX_MOD_MANIFEST_BYTES,
  MAX_MOD_TAGS,
  MAX_MOD_TONE_RULES,
  MAX_MOD_WIDGETS,
  MOD_CATEGORIES,
  MOD_CONFIG_FIELD_KINDS,
  MOD_DATA_KEYS,
  MOD_DATA_SLICE_KEYS,
  MOD_DATA_SOURCES,
  MOD_EXTENSION_SLOTS,
  MOD_ICON_NAMES,
  MOD_PARAM_INTENT_TYPES,
  MOD_RUNTIME_KINDS,
  MOD_SCOPES,
  MOD_SHOW_WHEN_OPS,
  MOD_SUPPORTED_SCHEMA_VERSIONS,
  MOD_WIDGET_ACTIONS,
  MOD_WIDGET_KINDS,
  MOD_WIDGET_TONES,
  TRUSTED_GALLERY_PREVIEW_HOSTS,
  isModDataSliceKey,
  isModExtensionSlot,
  isModRegion,
  mapDataSourceToSliceKeys,
  mapSliceKeyToLegacyDataSource,
  normalizeModRegion,
  type GalleryPreviewImagesMap,
  type GalleryPreviewVariant,
  type KiteModManifest,
  type ModCategory,
  type ModConfigEnumOption,
  type ModConfigField,
  type ModDataSliceKey,
  type ModDataSource,
  type ModExtensionSlot,
  type ModIconName,
  type ModIntent,
  type ModIntentTemplate,
  type ModRegion,
  type ModRuntimeKind,
  type ModSandboxRef,
  type ModSchemaVersion,
  type ModScope,
  type ModShowWhenRule,
  type ModToneRule,
  type ModValidationResult,
  type ModWidgetAction,
  type ModWidgetConfig,
} from './modTypes';

export * from './modTypes';

const TOP_LEVEL_KEYS = new Set([
  'schemaVersion', 'id', 'name', 'version', 'description', 'author', 'minKiteVersion',
  'category', 'runtimeKind', 'tags', 'iconName', 'allowedRegions', 'defaultRegion',
  'allowedSlots', 'defaultSlots', 'dataSources', 'dataSlices', 'widgets', 'sandboxRef',
  'configSchema', 'defaultScope', 'overlay', 'paletteCommands', 'previewImageUrl',
  'previewImages', 'previewImageSha256', 'hasBuiltInPanel',
]);
const PREVIEW_VARIANT_KEY_SET = new Set<string>(GALLERY_PREVIEW_VARIANTS);
const TRUSTED_PREVIEW_HOST_SET = new Set<string>(TRUSTED_GALLERY_PREVIEW_HOSTS);
const WIDGET_KEYS = new Set([
  'id', 'kind', 'label', 'dataKey', 'secondaryDataKey', 'tone', 'action', 'actionLabel',
  'compactInStatusBar', 'itemsSource', 'maxItems', 'itemAction', 'intent', 'showWhen',
  'toneRules', 'slots', 'seriesKey',
]);
const SANDBOX_REF_KEYS = new Set(['sidecarId', 'viewPath', 'mcpServerName', 'mcpToolName']);
const SHOW_WHEN_KEYS = new Set(['key', 'op', 'value']);
const TONE_RULE_KEYS = new Set(['when', 'tone']);
const INTENT_TEMPLATE_KEYS = new Set(['type', 'params', 'label']);
const CONFIG_FIELD_KEYS = new Set([
  'key', 'label', 'description', 'kind', 'defaultValue', 'options', 'min', 'max', 'step', 'maxLength', 'scope',
]);

const PROTOTYPE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const EXECUTABLE_KEY_RE = /^(?:script|code|js|html|css|stylesheet|eval|component|render|on[A-Z].*)$/;
const MOD_ID_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
const CONFIG_KEY_RE = /^[a-zA-Z][a-zA-Z0-9_-]{0,47}$/;
const DOTTED_KEY_RE = /^[a-zA-Z][a-zA-Z0-9._-]{0,63}$/;
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const RELATIVE_VIEW_PATH_RE = /^[a-zA-Z0-9._-]+(?:\/[a-zA-Z0-9._-]+)*$/;
const RASTER_IMAGE_EXT_RE = /\.(?:webp|png|jpe?g)$/i;
const SHA256_HEX_RE = /^[0-9a-fA-F]{64}$/;
const INJECTION_RE =
  /(?:url\s*\(|@import|expression\s*\(|javascript\s*:|vbscript\s*:|data\s*:\s*text\/html|data\s*:\s*image\/svg\+xml|[;{}<>]|[\x00-\x1f\x7f])/i;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function measureUtf8Bytes(text: string): number {
  return typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(text).byteLength : text.length * 3;
}

function checkObjectKeys(
  obj: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  path: string,
  errors: string[]
): void {
  for (const key of Object.getOwnPropertyNames(obj)) {
    if (PROTOTYPE_KEYS.has(key)) {
      errors.push(`${path}: forbidden prototype key "${key}"`);
      continue;
    }
    if (!allowed.has(key)) {
      errors.push(
        EXECUTABLE_KEY_RE.test(key)
          ? `${path}: forbidden executable/style key "${key}"`
          : `${path}: unknown key "${key}"`
      );
    }
  }
}

function isSafeString(value: unknown, minLen: number, maxLen: number): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  return trimmed.length >= minLen && trimmed.length <= maxLen && !INJECTION_RE.test(trimmed);
}

function isSafeRelativeViewPath(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 200 || INJECTION_RE.test(trimmed)) return false;
  if (
    trimmed.includes('..') || trimmed.includes('\\') || trimmed.startsWith('/') ||
    /%2e|%5c|%2f/i.test(trimmed)
  ) {
    return false;
  }
  return RELATIVE_VIEW_PATH_RE.test(trimmed);
}

function isSafePreviewRelativePath(value: unknown): value is string {
  if (!isSafeRelativeViewPath(value)) return false;
  const trimmed = value.trim();
  if (trimmed.includes(':') || /\s/.test(trimmed)) return false;
  const segments = trimmed.split('/');
  if (segments.some((seg) => !seg || seg.startsWith('.'))) return false;
  return RASTER_IMAGE_EXT_RE.test(trimmed);
}

function isTrustedPreviewHttpsUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 512 || INJECTION_RE.test(trimmed) || /\s/.test(trimmed)) {
    return false;
  }
  try {
    const parsed = new URL(trimmed);
    return (
      parsed.protocol === 'https:' &&
      parsed.username === '' &&
      parsed.password === '' &&
      TRUSTED_PREVIEW_HOST_SET.has(parsed.hostname.toLowerCase())
    );
  } catch {
    return false;
  }
}

function isValidSha256Hex(value: unknown): value is string {
  return typeof value === 'string' && SHA256_HEX_RE.test(value.trim());
}

function isEnumValue<T extends string>(value: unknown, allowed: readonly T[]): value is T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value);
}

function isSafeDottedKey(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    DOTTED_KEY_RE.test(value) &&
    !value.split('.').some((seg) => PROTOTYPE_KEYS.has(seg))
  );
}

function validateShowWhen(raw: unknown, path: string, errors: string[]): ModShowWhenRule | undefined {
  if (raw == null) return undefined;
  if (!isPlainObject(raw)) {
    errors.push(`${path} must be an object`);
    return undefined;
  }
  checkObjectKeys(raw, SHOW_WHEN_KEYS, path, errors);
  if (!isSafeDottedKey(raw.key)) errors.push(`${path}.key must be a safe dotted identifier`);
  if (!isEnumValue(raw.op, MOD_SHOW_WHEN_OPS)) {
    errors.push(`${path}.op must be one of: ${MOD_SHOW_WHEN_OPS.join(', ')}`);
  }

  let cleanValue: string | number | boolean | undefined;
  if (raw.value != null) {
    if (typeof raw.value === 'boolean' || (typeof raw.value === 'number' && Number.isFinite(raw.value))) {
      cleanValue = raw.value;
    } else if (typeof raw.value === 'string' && !INJECTION_RE.test(raw.value) && raw.value.length <= 120) {
      cleanValue = raw.value;
    } else {
      errors.push(`${path}.value must be a safe string, finite number, or boolean`);
    }
  } else if (isEnumValue(raw.op, MOD_SHOW_WHEN_OPS) && raw.op !== 'truthy' && raw.op !== 'nonEmpty') {
    errors.push(`${path}.value is required for op "${raw.op}"`);
  }

  if (isSafeDottedKey(raw.key) && isEnumValue(raw.op, MOD_SHOW_WHEN_OPS)) {
    return { key: raw.key, op: raw.op, ...(cleanValue !== undefined ? { value: cleanValue } : {}) };
  }
  return undefined;
}

function validateToneRules(raw: unknown, path: string, errors: string[]): ModToneRule[] | undefined {
  if (raw == null) return undefined;
  if (!Array.isArray(raw)) {
    errors.push(`${path} must be an array`);
    return undefined;
  }
  if (raw.length > MAX_MOD_TONE_RULES) errors.push(`${path} cannot exceed ${MAX_MOD_TONE_RULES} rules`);
  const rules: ModToneRule[] = [];
  raw.forEach((entry, idx) => {
    const itemPath = `${path}[${idx}]`;
    if (!isPlainObject(entry)) {
      errors.push(`${itemPath} must be an object`);
      return;
    }
    checkObjectKeys(entry, TONE_RULE_KEYS, itemPath, errors);
    const when = validateShowWhen(entry.when, `${itemPath}.when`, errors);
    if (!isEnumValue(entry.tone, MOD_WIDGET_TONES)) {
      errors.push(`${itemPath}.tone must be one of: ${MOD_WIDGET_TONES.join(', ')}`);
    } else if (when) {
      rules.push({ when, tone: entry.tone });
    }
  });
  return rules;
}

function validateIntentTemplate(raw: unknown, path: string, errors: string[]): ModIntentTemplate | undefined {
  if (raw == null) return undefined;
  if (!isPlainObject(raw)) {
    errors.push(`${path} must be an object`);
    return undefined;
  }
  checkObjectKeys(raw, INTENT_TEMPLATE_KEYS, path, errors);
  if (!isEnumValue(raw.type, MOD_PARAM_INTENT_TYPES)) {
    errors.push(`${path}.type must be one of: ${MOD_PARAM_INTENT_TYPES.join(', ')}`);
    return undefined;
  }
  let params: Record<string, string | number | boolean> | undefined;
  if (raw.params != null) {
    if (!isPlainObject(raw.params)) {
      errors.push(`${path}.params must be a plain object`);
    } else {
      params = {};
      for (const [k, v] of Object.entries(raw.params)) {
        if (PROTOTYPE_KEYS.has(k) || !CONFIG_KEY_RE.test(k)) {
          errors.push(`${path}.params.${k} is not a valid key`);
          continue;
        }
        if (
          typeof v === 'boolean' ||
          (typeof v === 'number' && Number.isFinite(v)) ||
          (typeof v === 'string' &&
            v.length <= 240 &&
            !/(?:javascript\s*:|vbscript\s*:|data\s*:\s*text\/html|[\x00-\x1f\x7f])/i.test(v))
        ) {
          params[k] = v;
        } else {
          errors.push(`${path}.params.${k} must be a safe primitive`);
        }
      }
    }
  }
  let label: string | undefined;
  if (raw.label != null) {
    if (!isSafeString(raw.label, 1, 40)) errors.push(`${path}.label must be a safe 1..40 char string`);
    else label = raw.label.trim();
  }
  return { type: raw.type, ...(params ? { params } : {}), ...(label ? { label } : {}) };
}

function validateWidgetIntent(raw: unknown, path: string, errors: string[]): ModIntent | undefined {
  if (raw == null) return undefined;
  const res = validateAndNormalizeModIntent(raw);
  if (!res.ok) {
    errors.push(`${path}: ${res.error}`);
    return undefined;
  }
  return typeof raw === 'string' ? (raw as ModWidgetAction) : res.intent;
}

export function validateModConfigValue(
  field: ModConfigField,
  value: unknown
): { ok: true; value: boolean | number | string } | { ok: false; error: string } {
  switch (field.kind) {
    case 'boolean':
      return typeof value === 'boolean'
        ? { ok: true, value }
        : { ok: false, error: `Config "${field.key}" expects a boolean` };
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        return { ok: false, error: `Config "${field.key}" expects a finite number` };
      }
      if (field.min !== undefined && value < field.min) {
        return { ok: false, error: `Config "${field.key}" must be >= ${field.min}` };
      }
      if (field.max !== undefined && value > field.max) {
        return { ok: false, error: `Config "${field.key}" must be <= ${field.max}` };
      }
      return { ok: true, value };
    case 'enum': {
      const allowed = field.options?.map((o) => o.value) ?? [];
      return typeof value === 'string' && allowed.includes(value)
        ? { ok: true, value }
        : { ok: false, error: `Config "${field.key}" must be one of: ${allowed.join(', ')}` };
    }
    case 'string': {
      const maxLen = field.maxLength ?? 200;
      return typeof value === 'string' && value.length <= maxLen && !INJECTION_RE.test(value)
        ? { ok: true, value }
        : { ok: false, error: `Config "${field.key}" must be a safe string <= ${maxLen} chars` };
    }
  }
}

function validateConfigSchema(raw: unknown, errors: string[]): ModConfigField[] | undefined {
  if (raw == null) return undefined;
  if (!Array.isArray(raw)) {
    errors.push('configSchema must be an array');
    return undefined;
  }
  if (raw.length > MAX_MOD_CONFIG_FIELDS) {
    errors.push(`configSchema cannot exceed ${MAX_MOD_CONFIG_FIELDS} fields`);
  }
  const seenKeys = new Set<string>();
  const fields: ModConfigField[] = [];
  raw.forEach((item, idx) => {
    const path = `configSchema[${idx}]`;
    if (!isPlainObject(item)) {
      errors.push(`${path} must be an object`);
      return;
    }
    checkObjectKeys(item, CONFIG_FIELD_KEYS, path, errors);
    if (typeof item.key !== 'string' || !CONFIG_KEY_RE.test(item.key) || PROTOTYPE_KEYS.has(item.key)) {
      errors.push(`${path}.key must be a valid identifier`);
    } else if (seenKeys.has(item.key)) {
      errors.push(`${path}.key "${item.key}" is duplicated`);
    } else {
      seenKeys.add(item.key);
    }
    if (!isSafeString(item.label, 1, 64)) errors.push(`${path}.label must be a safe 1..64 char string`);
    if (item.description != null && !isSafeString(item.description, 1, 200)) {
      errors.push(`${path}.description must be a safe 1..200 char string`);
    }
    if (!isEnumValue(item.kind, MOD_CONFIG_FIELD_KINDS)) {
      errors.push(`${path}.kind must be one of: ${MOD_CONFIG_FIELD_KINDS.join(', ')}`);
      return;
    }

    let options: ModConfigEnumOption[] | undefined;
    if (item.kind === 'enum') {
      if (!Array.isArray(item.options) || item.options.length === 0 || item.options.length > 24) {
        errors.push(`${path}.options must be a non-empty array of 1..24 items`);
      } else {
        const seenVals = new Set<string>();
        options = [];
        item.options.forEach((opt, optIdx) => {
          if (!isPlainObject(opt) || !isSafeString(opt.value, 1, 48) || !isSafeString(opt.label, 1, 64)) {
            errors.push(`${path}.options[${optIdx}] must have safe value and label`);
            return;
          }
          const val = opt.value.trim();
          if (seenVals.has(val)) {
            errors.push(`${path}.options[${optIdx}].value "${val}" is duplicated`);
            return;
          }
          seenVals.add(val);
          options!.push({ value: val, label: opt.label.trim() });
        });
      }
    }

    const min = typeof item.min === 'number' && Number.isFinite(item.min) ? item.min : undefined;
    const max = typeof item.max === 'number' && Number.isFinite(item.max) ? item.max : undefined;
    const step = typeof item.step === 'number' && Number.isFinite(item.step) && item.step > 0 ? item.step : undefined;
    if (min !== undefined && max !== undefined && min > max) errors.push(`${path}.min cannot exceed max`);
    const maxLength =
      typeof item.maxLength === 'number' && Number.isInteger(item.maxLength) && item.maxLength >= 1 && item.maxLength <= 512
        ? item.maxLength
        : undefined;
    if (item.scope != null && !isEnumValue(item.scope, MOD_SCOPES)) {
      errors.push(`${path}.scope must be one of: ${MOD_SCOPES.join(', ')}`);
    }

    const candidate: ModConfigField = {
      key: typeof item.key === 'string' ? item.key : '',
      label: typeof item.label === 'string' ? item.label.trim() : '',
      kind: item.kind,
      defaultValue: item.defaultValue as boolean | number | string,
      ...(isSafeString(item.description, 1, 200) ? { description: item.description.trim() } : {}),
      ...(options ? { options } : {}),
      ...(min !== undefined ? { min } : {}),
      ...(max !== undefined ? { max } : {}),
      ...(step !== undefined ? { step } : {}),
      ...(maxLength !== undefined ? { maxLength } : {}),
      ...(isEnumValue(item.scope, MOD_SCOPES) ? { scope: item.scope } : {}),
    };

    const defCheck = validateModConfigValue(candidate, item.defaultValue);
    if (!defCheck.ok) {
      errors.push(`${path}.defaultValue: ${defCheck.error}`);
      return;
    }
    if (candidate.key && candidate.label) fields.push({ ...candidate, defaultValue: defCheck.value });
  });
  return fields;
}

function validateWidgets(
  raw: unknown,
  runtimeKind: ModRuntimeKind | null,
  errors: string[]
): ModWidgetConfig[] {
  if (!Array.isArray(raw)) {
    errors.push('widgets must be an array');
    return [];
  }
  const minWidgets = runtimeKind === 'declarative' ? 1 : 0;
  if (raw.length < minWidgets || raw.length > MAX_MOD_WIDGETS) {
    errors.push(`widgets must contain between ${minWidgets} and ${MAX_MOD_WIDGETS} items for runtimeKind "${runtimeKind ?? 'unknown'}"`);
  }

  const seenIds = new Set<string>();
  const widgets: ModWidgetConfig[] = [];
  raw.forEach((item, index) => {
    const path = `widgets[${index}]`;
    if (!isPlainObject(item)) {
      errors.push(`${path} must be an object`);
      return;
    }
    checkObjectKeys(item, WIDGET_KEYS, path, errors);

    if (typeof item.id !== 'string' || !MOD_ID_RE.test(item.id) || item.id.includes('..')) {
      errors.push(`${path}.id must match ^[a-z0-9][a-z0-9-]{0,62}$`);
    } else if (seenIds.has(item.id)) {
      errors.push(`${path}.id "${item.id}" is duplicated within mod`);
    } else {
      seenIds.add(item.id);
    }

    if (!isEnumValue(item.kind, MOD_WIDGET_KINDS)) errors.push(`${path}.kind must be one of: ${MOD_WIDGET_KINDS.join(', ')}`);
    if (!isSafeString(item.label, 1, 80)) errors.push(`${path}.label must be a safe 1..80 char string`);
    if (item.dataKey != null && !isEnumValue(item.dataKey, MOD_DATA_KEYS)) {
      errors.push(`${path}.dataKey "${String(item.dataKey)}" is not in allowlist`);
    }
    if (item.secondaryDataKey != null && !isEnumValue(item.secondaryDataKey, MOD_DATA_KEYS)) {
      errors.push(`${path}.secondaryDataKey "${String(item.secondaryDataKey)}" is not in allowlist`);
    }
    if (item.tone != null && !isEnumValue(item.tone, MOD_WIDGET_TONES)) {
      errors.push(`${path}.tone must be one of: ${MOD_WIDGET_TONES.join(', ')}`);
    }
    if (item.action != null && !isEnumValue(item.action, MOD_WIDGET_ACTIONS)) {
      errors.push(`${path}.action "${String(item.action)}" is not in allowlist`);
    }
    if (item.actionLabel != null && !isSafeString(item.actionLabel, 1, 40)) {
      errors.push(`${path}.actionLabel must be a safe 1..40 char string`);
    }
    if (item.compactInStatusBar != null && typeof item.compactInStatusBar !== 'boolean') {
      errors.push(`${path}.compactInStatusBar must be a boolean`);
    }
    if (item.itemsSource != null && !isModDataSliceKey(item.itemsSource)) {
      errors.push(`${path}.itemsSource must be one of: ${MOD_DATA_SLICE_KEYS.join(', ')}`);
    }

    let clampedMaxItems: number | undefined;
    if (item.maxItems != null) {
      if (typeof item.maxItems !== 'number' || !Number.isFinite(item.maxItems) || item.maxItems < 1) {
        errors.push(`${path}.maxItems must be a positive number`);
      } else {
        clampedMaxItems = Math.min(MAX_MOD_ITEM_LIST_ITEMS, Math.floor(item.maxItems));
      }
    }

    const itemAction = validateIntentTemplate(item.itemAction, `${path}.itemAction`, errors);
    const intent = validateWidgetIntent(item.intent, `${path}.intent`, errors);
    const showWhen = validateShowWhen(item.showWhen, `${path}.showWhen`, errors);
    const toneRules = validateToneRules(item.toneRules, `${path}.toneRules`, errors);

    let slots: ModExtensionSlot[] | undefined;
    if (item.slots != null) {
      if (!Array.isArray(item.slots)) {
        errors.push(`${path}.slots must be an array`);
      } else {
        const seenSlots = new Set<ModExtensionSlot>();
        slots = [];
        item.slots.forEach((slot, sIdx) => {
          if (!isModExtensionSlot(slot)) errors.push(`${path}.slots[${sIdx}] is not a valid extension slot`);
          else if (!seenSlots.has(slot)) {
            seenSlots.add(slot);
            slots!.push(slot);
          }
        });
      }
    }
    if (item.seriesKey != null && !isSafeDottedKey(item.seriesKey)) {
      errors.push(`${path}.seriesKey must be a safe dotted identifier`);
    }

    if (typeof item.id === 'string' && isEnumValue(item.kind, MOD_WIDGET_KINDS) && isSafeString(item.label, 1, 80)) {
      widgets.push({
        id: item.id,
        kind: item.kind,
        label: item.label.trim(),
        ...(isEnumValue(item.dataKey, MOD_DATA_KEYS) ? { dataKey: item.dataKey } : {}),
        ...(isEnumValue(item.secondaryDataKey, MOD_DATA_KEYS) ? { secondaryDataKey: item.secondaryDataKey } : {}),
        ...(isEnumValue(item.tone, MOD_WIDGET_TONES) ? { tone: item.tone } : {}),
        ...(isEnumValue(item.action, MOD_WIDGET_ACTIONS) ? { action: item.action } : {}),
        ...(isSafeString(item.actionLabel, 1, 40) ? { actionLabel: item.actionLabel.trim() } : {}),
        ...(typeof item.compactInStatusBar === 'boolean' ? { compactInStatusBar: item.compactInStatusBar } : {}),
        ...(isModDataSliceKey(item.itemsSource) ? { itemsSource: item.itemsSource } : {}),
        ...(clampedMaxItems !== undefined ? { maxItems: clampedMaxItems } : {}),
        ...(itemAction ? { itemAction } : {}),
        ...(intent ? { intent } : {}),
        ...(showWhen ? { showWhen } : {}),
        ...(toneRules && toneRules.length > 0 ? { toneRules } : {}),
        ...(slots && slots.length > 0 ? { slots } : {}),
        ...(isSafeDottedKey(item.seriesKey) ? { seriesKey: item.seriesKey } : {}),
      });
    }
  });
  return widgets;
}

function validateSandboxRef(
  raw: unknown,
  runtimeKind: ModRuntimeKind | null,
  errors: string[]
): ModSandboxRef | undefined {
  if (runtimeKind === 'declarative') {
    if (raw != null) errors.push('sandboxRef is not allowed when runtimeKind is "declarative"');
    return undefined;
  }
  if (!isPlainObject(raw)) {
    errors.push(`sandboxRef is required when runtimeKind is "${runtimeKind ?? 'sandboxed'}"`);
    return undefined;
  }
  checkObjectKeys(raw, SANDBOX_REF_KEYS, 'sandboxRef', errors);
  const clean: ModSandboxRef = {};
  if (raw.sidecarId != null) {
    if (typeof raw.sidecarId !== 'string' || !MOD_ID_RE.test(raw.sidecarId)) {
      errors.push('sandboxRef.sidecarId must be a valid slug');
    } else clean.sidecarId = raw.sidecarId;
  }
  if (raw.viewPath != null) {
    if (!isSafeRelativeViewPath(raw.viewPath)) errors.push('sandboxRef.viewPath must be a safe relative path without traversal');
    else clean.viewPath = raw.viewPath.trim();
  }
  if (raw.mcpServerName != null) {
    if (!isSafeString(raw.mcpServerName, 1, 64)) errors.push('sandboxRef.mcpServerName must be a safe 1..64 char string');
    else clean.mcpServerName = raw.mcpServerName.trim();
  }
  if (raw.mcpToolName != null) {
    if (!isSafeString(raw.mcpToolName, 1, 64)) errors.push('sandboxRef.mcpToolName must be a safe 1..64 char string');
    else clean.mcpToolName = raw.mcpToolName.trim();
  }
  if (runtimeKind === 'sandboxed-sidecar' && !clean.sidecarId) {
    errors.push('sandboxRef.sidecarId is required for "sandboxed-sidecar" mods');
  }
  if (runtimeKind === 'sandboxed-mcp' && !clean.mcpServerName) {
    errors.push('sandboxRef.mcpServerName is required for "sandboxed-mcp" mods');
  }
  return clean;
}

export function getManifestAllowedSlots(manifest: KiteModManifest): ModExtensionSlot[] {
  return manifest.allowedSlots && manifest.allowedSlots.length > 0
    ? [...manifest.allowedSlots]
    : [...manifest.allowedRegions];
}

export function getManifestDefaultSlots(manifest: KiteModManifest): ModExtensionSlot[] {
  return manifest.defaultSlots && manifest.defaultSlots.length > 0
    ? [...manifest.defaultSlots]
    : [manifest.defaultRegion];
}

export function getManifestDataSlices(manifest: KiteModManifest): ModDataSliceKey[] {
  const result: ModDataSliceKey[] = [];
  const seen = new Set<ModDataSliceKey>();
  const add = (slice: ModDataSliceKey) => {
    if (!seen.has(slice)) {
      seen.add(slice);
      result.push(slice);
    }
  };
  if (manifest.dataSlices && manifest.dataSlices.length > 0) {
    for (const s of manifest.dataSlices) add(s);
  } else {
    for (const src of manifest.dataSources) for (const s of mapDataSourceToSliceKeys(src)) add(s);
  }
  for (const w of manifest.widgets) if (w.itemsSource) add(w.itemsSource);
  return result;
}

/**
 * Strictly validates a data-only KiteModManifest (v1 & v2).
 * Rejects executable code, arbitrary CSS/HTML injection, unknown keys,
 * invalid dataKey/intent bindings, and payloads exceeding 64 KiB.
 */
export function validateModManifest(input: unknown, rawByteLength?: number): ModValidationResult {
  const errors: string[] = [];

  if (
    rawByteLength !== undefined &&
    (typeof rawByteLength !== 'number' || !Number.isFinite(rawByteLength) || rawByteLength < 0 || rawByteLength > MAX_MOD_MANIFEST_BYTES)
  ) {
    return { ok: false, errors: [`Mod manifest size exceeds 64 KiB cap (${MAX_MOD_MANIFEST_BYTES} bytes)`] };
  }
  if (!isPlainObject(input)) return { ok: false, errors: ['Mod manifest must be a plain JSON object'] };

  try {
    const serialized = JSON.stringify(input);
    if (!serialized || measureUtf8Bytes(serialized) > MAX_MOD_MANIFEST_BYTES) {
      return { ok: false, errors: [`Serialized mod manifest exceeds 64 KiB cap (${MAX_MOD_MANIFEST_BYTES} bytes)`] };
    }
  } catch {
    return { ok: false, errors: ['Mod manifest is not JSON-serializable'] };
  }

  checkObjectKeys(input, TOP_LEVEL_KEYS, 'mod', errors);

  const schemaVersion: ModSchemaVersion | null =
    typeof input.schemaVersion === 'number' &&
    (MOD_SUPPORTED_SCHEMA_VERSIONS as readonly number[]).includes(input.schemaVersion)
      ? (input.schemaVersion as ModSchemaVersion)
      : null;
  if (!schemaVersion) errors.push(`schemaVersion must be one of: ${MOD_SUPPORTED_SCHEMA_VERSIONS.join(', ')}`);

  if (typeof input.id !== 'string' || !MOD_ID_RE.test(input.id) || input.id === 'default' || input.id.includes('..')) {
    errors.push('id must match ^[a-z0-9][a-z0-9-]{0,62}$ and cannot be "default"');
  }
  if (!isSafeString(input.name, 1, 64)) errors.push('name must be a safe 1..64 char string');
  if (typeof input.version !== 'string' || !SEMVER_RE.test(input.version) || input.version.length > 32) {
    errors.push('version must be a valid semver string');
  }
  if (!isSafeString(input.description, 1, 280)) errors.push('description must be a safe 1..280 char string');
  if (!isSafeString(input.author, 1, 64)) errors.push('author must be a safe 1..64 char string');
  if (typeof input.minKiteVersion !== 'string' || !SEMVER_RE.test(input.minKiteVersion) || input.minKiteVersion.length > 32) {
    errors.push('minKiteVersion must be a valid semver string');
  }
  if (!isEnumValue(input.category, MOD_CATEGORIES)) errors.push(`category must be one of: ${MOD_CATEGORIES.join(', ')}`);

  const runtimeKind: ModRuntimeKind | null = isEnumValue(input.runtimeKind, MOD_RUNTIME_KINDS) ? input.runtimeKind : null;
  if (!runtimeKind) errors.push(`runtimeKind must be one of: ${MOD_RUNTIME_KINDS.join(', ')}`);

  const tags: string[] = [];
  if (!Array.isArray(input.tags)) errors.push('tags must be an array');
  else if (input.tags.length > MAX_MOD_TAGS) errors.push(`tags cannot exceed ${MAX_MOD_TAGS} items`);
  else {
    input.tags.forEach((tag, idx) => {
      if (!isSafeString(tag, 1, 32)) errors.push(`tags[${idx}] must be a safe 1..32 char string`);
      else tags.push(tag.trim());
    });
  }
  if (!isEnumValue(input.iconName, MOD_ICON_NAMES)) errors.push(`iconName must be one of: ${MOD_ICON_NAMES.join(', ')}`);

  const rawAllowedSlots: ModExtensionSlot[] = [];
  const allowedRegions: ModRegion[] = [];
  if (!Array.isArray(input.allowedRegions) || input.allowedRegions.length === 0) {
    errors.push('allowedRegions must contain 1 or more unique valid regions/slots');
  } else if (input.allowedRegions.length > MOD_EXTENSION_SLOTS.length) {
    errors.push(`allowedRegions cannot exceed ${MOD_EXTENSION_SLOTS.length} items`);
  } else {
    const seenRaw = new Set<ModExtensionSlot>();
    const seenCoarse = new Set<ModRegion>();
    input.allowedRegions.forEach((region, idx) => {
      if (!isModExtensionSlot(region)) errors.push(`allowedRegions[${idx}] must be a valid region or extension slot`);
      else if (seenRaw.has(region)) errors.push(`allowedRegions[${idx}] "${region}" is duplicated`);
      else {
        seenRaw.add(region);
        rawAllowedSlots.push(region);
        const coarse = normalizeModRegion(region);
        if (!seenCoarse.has(coarse)) {
          seenCoarse.add(coarse);
          allowedRegions.push(coarse);
        }
      }
    });
  }

  let explicitAllowedSlots: ModExtensionSlot[] | undefined;
  if (input.allowedSlots != null) {
    if (!Array.isArray(input.allowedSlots) || input.allowedSlots.length === 0) {
      errors.push('allowedSlots must be a non-empty array of unique extension slots');
    } else {
      const seen = new Set<ModExtensionSlot>();
      explicitAllowedSlots = [];
      input.allowedSlots.forEach((slot, idx) => {
        if (!isModExtensionSlot(slot)) errors.push(`allowedSlots[${idx}] must be a valid extension slot`);
        else if (seen.has(slot)) errors.push(`allowedSlots[${idx}] "${slot}" is duplicated`);
        else {
          seen.add(slot);
          explicitAllowedSlots!.push(slot);
        }
      });
    }
  }

  const effectiveSlots = explicitAllowedSlots ?? rawAllowedSlots;
  const hasExtendedSlots =
    explicitAllowedSlots !== undefined ||
    rawAllowedSlots.some((s) => s !== 'right-dock' && s !== 'sidebar' && s !== 'status-bar');

  let defaultRegionCoarse: ModRegion = 'right-dock';
  let defaultSlotRaw: ModExtensionSlot | null = null;
  if (!isModExtensionSlot(input.defaultRegion)) {
    errors.push('defaultRegion must be a valid region or extension slot');
  } else if (
    !effectiveSlots.includes(input.defaultRegion) &&
    !(
      isModRegion(input.defaultRegion) &&
      allowedRegions.includes(input.defaultRegion) &&
      effectiveSlots.some((slot) => normalizeModRegion(slot) === input.defaultRegion)
    )
  ) {
    errors.push('defaultRegion must be included in allowedRegions');
  } else {
    defaultSlotRaw = input.defaultRegion;
    defaultRegionCoarse = normalizeModRegion(input.defaultRegion);
  }

  let defaultSlots: ModExtensionSlot[] | undefined;
  if (input.defaultSlots != null) {
    if (!Array.isArray(input.defaultSlots) || input.defaultSlots.length === 0) {
      errors.push('defaultSlots must be a non-empty array of extension slots');
    } else {
      const seen = new Set<ModExtensionSlot>();
      defaultSlots = [];
      input.defaultSlots.forEach((slot, idx) => {
        if (!isModExtensionSlot(slot) || !effectiveSlots.includes(slot)) {
          errors.push(`defaultSlots[${idx}] must be included in allowed slots`);
        } else if (!seen.has(slot)) {
          seen.add(slot);
          defaultSlots!.push(slot);
        }
      });
    }
  } else if (
    defaultSlotRaw &&
    defaultSlotRaw !== 'right-dock' &&
    defaultSlotRaw !== 'sidebar' &&
    defaultSlotRaw !== 'status-bar'
  ) {
    defaultSlots = [defaultSlotRaw];
  }

  const dataSources: ModDataSource[] = [];
  const dataSlices: ModDataSliceKey[] = [];
  let hasExplicitSliceSource = false;
  if (!Array.isArray(input.dataSources)) errors.push('dataSources must be an array');
  else if (input.dataSources.length > MAX_MOD_DATA_SOURCES) {
    errors.push(`dataSources cannot exceed ${MAX_MOD_DATA_SOURCES} items`);
  } else {
    const seenRawSources = new Set<string>();
    const seenLegacy = new Set<ModDataSource>();
    const seenSlices = new Set<ModDataSliceKey>();
    input.dataSources.forEach((source, idx) => {
      const isLegacy = isEnumValue(source, MOD_DATA_SOURCES);
      const isSlice = isModDataSliceKey(source);
      if (!isLegacy && !isSlice) errors.push(`dataSources[${idx}] "${String(source)}" is not a valid data source or slice`);
      else if (seenRawSources.has(source as string)) errors.push(`dataSources[${idx}] "${String(source)}" is duplicated`);
      else {
        seenRawSources.add(source as string);
        if (!isLegacy && isSlice) hasExplicitSliceSource = true;
        const legacy = mapSliceKeyToLegacyDataSource(source as ModDataSliceKey | ModDataSource);
        if (!seenLegacy.has(legacy)) {
          seenLegacy.add(legacy);
          dataSources.push(legacy);
        }
        for (const slice of mapDataSourceToSliceKeys(source as string)) {
          if (!seenSlices.has(slice)) {
            seenSlices.add(slice);
            dataSlices.push(slice);
          }
        }
      }
    });
  }

  if (input.dataSlices != null) {
    if (!Array.isArray(input.dataSlices)) errors.push('dataSlices must be an array');
    else {
      hasExplicitSliceSource = true;
      const seenSlices = new Set<ModDataSliceKey>(dataSlices);
      input.dataSlices.forEach((slice, idx) => {
        if (!isModDataSliceKey(slice)) errors.push(`dataSlices[${idx}] must be one of: ${MOD_DATA_SLICE_KEYS.join(', ')}`);
        else if (!seenSlices.has(slice)) {
          seenSlices.add(slice);
          dataSlices.push(slice);
        }
      });
    }
  }

  let defaultScope: ModScope | undefined;
  if (input.defaultScope != null) {
    if (!isEnumValue(input.defaultScope, MOD_SCOPES)) errors.push(`defaultScope must be one of: ${MOD_SCOPES.join(', ')}`);
    else defaultScope = input.defaultScope;
  }

  let previewImageUrl: string | undefined;
  if (input.previewImageUrl !== undefined) {
    if (!isTrustedPreviewHttpsUrl(input.previewImageUrl) && !isSafePreviewRelativePath(input.previewImageUrl)) {
      errors.push('previewImageUrl must be a trusted https:// URL or safe relative raster image path');
    } else {
      previewImageUrl = input.previewImageUrl.trim();
    }
  }

  let previewImages: GalleryPreviewImagesMap | undefined;
  if (input.previewImages !== undefined) {
    if (!isPlainObject(input.previewImages)) {
      errors.push('previewImages must be an object');
    } else {
      checkObjectKeys(input.previewImages, PREVIEW_VARIANT_KEY_SET, 'previewImages', errors);
      const cleanMap: GalleryPreviewImagesMap = {};
      for (const variant of GALLERY_PREVIEW_VARIANTS) {
        const entryVal = input.previewImages[variant];
        if (entryVal === undefined) continue;
        if (!isTrustedPreviewHttpsUrl(entryVal) && !isSafePreviewRelativePath(entryVal)) {
          errors.push(
            `previewImages.${variant} must be a trusted https:// URL or safe relative raster image path`
          );
        } else {
          cleanMap[variant as GalleryPreviewVariant] = entryVal.trim();
        }
      }
      previewImages = cleanMap;
    }
  }

  let previewImageSha256: string | undefined;
  if (input.previewImageSha256 !== undefined) {
    if (!isValidSha256Hex(input.previewImageSha256)) {
      errors.push('previewImageSha256 must be a 64-character hexadecimal SHA-256 digest');
    } else {
      previewImageSha256 = input.previewImageSha256.trim().toLowerCase();
    }
  }

  const widgets = validateWidgets(input.widgets, runtimeKind, errors);
  const sandboxRef = validateSandboxRef(input.sandboxRef, runtimeKind, errors);
  const configSchema = validateConfigSchema(input.configSchema, errors);
  const v3Helpers = { isPlainObject, isEnumValue, isSafeString, checkObjectKeys, validateWidgetIntent };
  const overlay = validateModOverlaySpec(input.overlay, errors, v3Helpers);
  const paletteCommands = validateModPaletteCommands(input.paletteCommands, errors, v3Helpers);

  if (errors.length > 0 || !runtimeKind || !schemaVersion) return { ok: false, errors };

  return {
    ok: true,
    manifest: {
      schemaVersion,
      id: input.id as string,
      name: (input.name as string).trim(),
      version: input.version as string,
      description: (input.description as string).trim(),
      author: (input.author as string).trim(),
      minKiteVersion: input.minKiteVersion as string,
      category: input.category as ModCategory,
      runtimeKind,
      tags,
      iconName: input.iconName as ModIconName,
      allowedRegions,
      defaultRegion: defaultRegionCoarse,
      ...(hasExtendedSlots ? { allowedSlots: effectiveSlots } : {}),
      ...(defaultSlots ? { defaultSlots } : {}),
      dataSources,
      ...(hasExplicitSliceSource ? { dataSlices } : {}),
      widgets,
      ...(sandboxRef ? { sandboxRef } : {}),
      ...(configSchema && configSchema.length > 0 ? { configSchema } : {}),
      ...(defaultScope ? { defaultScope } : {}),
      ...(overlay ? { overlay } : {}),
      ...(paletteCommands && paletteCommands.length > 0 ? { paletteCommands } : {}),
      ...(previewImageUrl ? { previewImageUrl } : {}),
      ...(previewImages !== undefined ? { previewImages } : {}),
      ...(previewImageSha256 ? { previewImageSha256 } : {}),
      ...(typeof input.hasBuiltInPanel === 'boolean' ? { hasBuiltInPanel: input.hasBuiltInPanel } : {}),
    },
  };
}
