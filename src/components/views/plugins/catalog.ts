// Dynamic plugin catalog entries are loaded from `plugin_runtime::catalog`
// (template-packs/dist/plugins-catalog.json and user-configured feeds).
// Zero hardcoded third-party plugin stubs are shipped in the frontend.
import type { OfficialPlugin } from './types';

export const OFFICIAL_PLUGINS: readonly OfficialPlugin[] = [];
