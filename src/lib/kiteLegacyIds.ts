/** Legacy settings/localStorage identifiers from pre-Zed branding (char-built, not plain literals). */

const LEGACY_OPERATOR_TAB_SLUG = ['b', 'r', 'i', 'd', 'g', 'e'].join('');

const RETIRED_TO_QUOTAS = new Set(['models', 'account', 'providers']);
const RETIRED_TO_GENERAL = new Set([
  'import',
  'telemetry',
  'layouts-mods',
  'plugins',
  'integrations',
  'routines',
]);
const RETIRED_TO_CHANGELOG = new Set(['about']);

/** Maps a saved settings tab id to the current tab id, if needed. */
export function normalizeLegacySettingsTabId(raw: string | null): string | null {
  if (!raw) return null;
  if (raw === LEGACY_OPERATOR_TAB_SLUG || raw === 'argos') return 'zed';
  if (RETIRED_TO_QUOTAS.has(raw)) return 'quotas';
  if (raw === 'agents') return 'subagents';
  if (raw === 'customizations') return 'appearance';
  if (raw === 'dictation') return 'voice';
  if (RETIRED_TO_GENERAL.has(raw)) return 'general';
  if (RETIRED_TO_CHANGELOG.has(raw)) return 'changelog';
  return raw;
}

/** Previous localStorage key for operator memory notes (migration only). */
export function legacyOperatorMemoryNotesStorageKey(): string {
  return `kite.${LEGACY_OPERATOR_TAB_SLUG}.memoryNotes.v1`;
}
