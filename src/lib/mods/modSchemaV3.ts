import {
  MAX_MOD_PALETTE_COMMANDS,
  MOD_OVERLAY_ANCHORS,
  MOD_OVERLAY_KINDS,
  MOD_OVERLAY_MAX_HEIGHT_PX,
  MOD_OVERLAY_MAX_WIDTH_PX,
  MOD_OVERLAY_MIN_HEIGHT_PX,
  MOD_OVERLAY_MIN_WIDTH_PX,
  type ModIntent,
  type ModOverlaySpec,
  type ModPaletteCommand,
} from './modTypes';

const OVERLAY_SPEC_KEYS = new Set(['kind', 'widthPx', 'heightPx', 'anchor', 'closeOnBackdrop']);
const PALETTE_COMMAND_KEYS = new Set(['id', 'title', 'subtitle', 'keywords', 'intent']);
const MOD_ID_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;

export interface ModSchemaV3Helpers {
  isPlainObject: (value: unknown) => value is Record<string, unknown>;
  isEnumValue: <T extends string>(value: unknown, allowed: readonly T[]) => value is T;
  isSafeString: (value: unknown, minLen: number, maxLen: number) => value is string;
  checkObjectKeys: (
    obj: Record<string, unknown>,
    allowed: ReadonlySet<string>,
    path: string,
    errors: string[]
  ) => void;
  validateWidgetIntent: (raw: unknown, path: string, errors: string[]) => ModIntent | undefined;
}

export function validateModOverlaySpec(
  raw: unknown,
  errors: string[],
  helpers: ModSchemaV3Helpers
): ModOverlaySpec | undefined {
  if (raw == null) return undefined;
  if (!helpers.isPlainObject(raw)) {
    errors.push('overlay must be an object');
    return undefined;
  }
  helpers.checkObjectKeys(raw, OVERLAY_SPEC_KEYS, 'overlay', errors);
  if (!helpers.isEnumValue(raw.kind, MOD_OVERLAY_KINDS)) {
    errors.push(`overlay.kind must be one of: ${MOD_OVERLAY_KINDS.join(', ')}`);
  }
  let widthPx: number | undefined;
  if (raw.widthPx != null) {
    if (
      typeof raw.widthPx !== 'number' ||
      !Number.isFinite(raw.widthPx) ||
      raw.widthPx < MOD_OVERLAY_MIN_WIDTH_PX ||
      raw.widthPx > MOD_OVERLAY_MAX_WIDTH_PX
    ) {
      errors.push(
        `overlay.widthPx must be between ${MOD_OVERLAY_MIN_WIDTH_PX} and ${MOD_OVERLAY_MAX_WIDTH_PX}`
      );
    } else {
      widthPx = Math.round(raw.widthPx);
    }
  }
  let heightPx: number | undefined;
  if (raw.heightPx != null) {
    if (
      typeof raw.heightPx !== 'number' ||
      !Number.isFinite(raw.heightPx) ||
      raw.heightPx < MOD_OVERLAY_MIN_HEIGHT_PX ||
      raw.heightPx > MOD_OVERLAY_MAX_HEIGHT_PX
    ) {
      errors.push(
        `overlay.heightPx must be between ${MOD_OVERLAY_MIN_HEIGHT_PX} and ${MOD_OVERLAY_MAX_HEIGHT_PX}`
      );
    } else {
      heightPx = Math.round(raw.heightPx);
    }
  }
  if (raw.anchor != null && !helpers.isEnumValue(raw.anchor, MOD_OVERLAY_ANCHORS)) {
    errors.push(`overlay.anchor must be one of: ${MOD_OVERLAY_ANCHORS.join(', ')}`);
  }
  if (raw.closeOnBackdrop != null && typeof raw.closeOnBackdrop !== 'boolean') {
    errors.push('overlay.closeOnBackdrop must be a boolean');
  }
  if (!helpers.isEnumValue(raw.kind, MOD_OVERLAY_KINDS)) return undefined;
  return {
    kind: raw.kind,
    ...(widthPx !== undefined ? { widthPx } : {}),
    ...(heightPx !== undefined ? { heightPx } : {}),
    ...(helpers.isEnumValue(raw.anchor, MOD_OVERLAY_ANCHORS) ? { anchor: raw.anchor } : {}),
    ...(typeof raw.closeOnBackdrop === 'boolean' ? { closeOnBackdrop: raw.closeOnBackdrop } : {}),
  };
}

export function validateModPaletteCommands(
  raw: unknown,
  errors: string[],
  helpers: ModSchemaV3Helpers
): ModPaletteCommand[] | undefined {
  if (raw == null) return undefined;
  if (!Array.isArray(raw)) {
    errors.push('paletteCommands must be an array');
    return undefined;
  }
  if (raw.length > MAX_MOD_PALETTE_COMMANDS) {
    errors.push(`paletteCommands cannot exceed ${MAX_MOD_PALETTE_COMMANDS} items`);
  }
  const seenIds = new Set<string>();
  const commands: ModPaletteCommand[] = [];
  raw.forEach((item, idx) => {
    const path = `paletteCommands[${idx}]`;
    if (!helpers.isPlainObject(item)) {
      errors.push(`${path} must be an object`);
      return;
    }
    helpers.checkObjectKeys(item, PALETTE_COMMAND_KEYS, path, errors);
    if (typeof item.id !== 'string' || !MOD_ID_RE.test(item.id)) {
      errors.push(`${path}.id must match ^[a-z0-9][a-z0-9-]{0,62}$`);
    } else if (seenIds.has(item.id)) {
      errors.push(`${path}.id "${item.id}" is duplicated`);
    } else {
      seenIds.add(item.id);
    }
    if (!helpers.isSafeString(item.title, 1, 64)) {
      errors.push(`${path}.title must be a safe 1..64 char string`);
    }
    if (item.subtitle != null && !helpers.isSafeString(item.subtitle, 1, 120)) {
      errors.push(`${path}.subtitle must be a safe 1..120 char string`);
    }
    let keywords: string[] | undefined;
    if (item.keywords != null) {
      if (!Array.isArray(item.keywords) || item.keywords.length > 12) {
        errors.push(`${path}.keywords must be an array of at most 12 strings`);
      } else {
        keywords = [];
        item.keywords.forEach((kw, kwIdx) => {
          if (!helpers.isSafeString(kw, 1, 32)) {
            errors.push(`${path}.keywords[${kwIdx}] must be a safe 1..32 char string`);
          } else {
            keywords!.push(kw.trim());
          }
        });
      }
    }
    const intent = helpers.validateWidgetIntent(item.intent, `${path}.intent`, errors);
    if (typeof item.id === 'string' && helpers.isSafeString(item.title, 1, 64) && intent) {
      commands.push({
        id: item.id,
        title: item.title.trim(),
        ...(helpers.isSafeString(item.subtitle, 1, 120)
          ? { subtitle: item.subtitle.trim() }
          : {}),
        ...(keywords && keywords.length > 0 ? { keywords } : {}),
        intent,
      });
    }
  });
  return commands;
}
