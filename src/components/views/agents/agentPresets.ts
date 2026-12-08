import { getAppLocale, translate, type AppLocale } from '../../../lib/i18n';
import {
  browserMarketplacePanelsMessages,
  type BrowserMarketplacePanelsMessageKey,
} from '../../../lib/i18n/messages/browserMarketplacePanels';

export interface SpecialistAgentPreset {
  id: string;
  name: string;
  roleBadge: string;
  engine: string;
  summary: string;
  brief: string;
}

export const SPECIALIST_AGENT_PRESETS: SpecialistAgentPreset[] = [
  {
    id: 'architect',
    name: 'Orion',
    roleBadge: 'Software Architect',
    engine: 'antigravity',
    summary: 'System design, CodeGraph dependency analysis, and clean module boundaries.',
    brief:
      'Own system architecture, structural refactoring, and dependency health across the codebase.\n\n## Execution Standards\n- Inspect call graphs and blast radius before proposing structural changes.\n- Keep module boundaries explicit, decoupled, and easy to reason about.\n- Document trade-offs clearly and verify no regressions are introduced.',
  },
  {
    id: 'frontend',
    name: 'Nova',
    roleBadge: 'Frontend & UI Specialist',
    engine: 'claude-code',
    summary: 'React, TypeScript, CSS layout polish, responsive UI, and visual bug fixes.',
    brief:
      'Own frontend interfaces, React components, CSS styling, layout fidelity, and UX interactions.\n\n## Execution Standards\n- Build accessible, responsive, and visually polished interfaces.\n- Eliminate layout shifts, flexbox/grid overflow issues, and visual glitches.\n- Follow the project design system tokens and verify component behavior.',
  },
  {
    id: 'debugger',
    name: 'Sherlock',
    roleBadge: 'Root-Cause Debugger',
    engine: 'antigravity',
    summary: 'Trace crashes, errors, and regressions back to the exact producing change.',
    brief:
      'Investigate bugs, runtime errors, and test failures down to their exact root cause.\n\n## Execution Standards\n- Reproduce or trace the failure path before writing any fix.\n- Fix the underlying cause rather than masking symptoms with workarounds.\n- Add or run targeted tests to ensure the bug cannot silently return.',
  },
  {
    id: 'reviewer',
    name: 'Aegis',
    roleBadge: 'Code & Security Auditor',
    engine: 'claude-code',
    summary: 'Strict PR reviews, security checks, edge cases, and maintainability.',
    brief:
      'Audit code changes for bugs, security vulnerabilities, race conditions, and maintainability.\n\n## Execution Standards\n- Prioritize P0/P1 correctness, security, and data-safety issues.\n- Flag unhandled edge cases, type unsafety, and performance bottlenecks.\n- Provide concrete, actionable fixes for every finding.',
  },
  {
    id: 'backend',
    name: 'Atlas',
    roleBadge: 'Backend & Systems',
    engine: 'codex',
    summary: 'Rust, Tauri IPC commands, state persistence, concurrency, and performance.',
    brief:
      'Own Rust backend modules, Tauri IPC commands, file persistence, and process management.\n\n## Execution Standards\n- Write safe, idiomatic Rust with clear error handling and no panics on user input.\n- Keep IPC contracts deterministic and backwards-compatible.\n- Validate concurrency, locks, and resource cleanup.',
  },
  {
    id: 'release',
    name: 'Hermes',
    roleBadge: 'Release & Automation',
    engine: 'grok',
    summary: 'Build pipelines, CI/CD scripts, versioning, changelogs, and fast automation.',
    brief:
      'Manage build scripts, release workflows, version bumps, and developer automation.\n\n## Execution Standards\n- Keep build and release pipelines reproducible and fast.\n- Verify compilation, tests, and artifact integrity before publishing.\n- Write clear, concrete release notes for builders.',
  },
];

export const RECOMMENDED_SPECIALIST_TEMPLATES: SpecialistAgentPreset[] = [
  {
    id: 'ship-guard',
    name: 'Ship Guard',
    roleBadge: 'Release & Clean-Room Gate',
    engine: 'antigravity',
    summary:
      'Slices dirty trees into Conventional Commits, runs active repo checks, and blocks leaks before push.',
    brief:
      "Prepare safe, reviewable Conventional Commit slices, run the active repository's real verification checks, and enforce repository hygiene before any commit or push.",
  },
  {
    id: 'discovery-architect',
    name: 'Discovery Architect',
    roleBadge: 'Discovery & Planning',
    engine: 'antigravity',
    summary:
      'Researches features and architecture, drafts clean-room specs, and launches orchestrator threads.',
    brief:
      'Investigate product capabilities, codebase architecture, and docs; produce clean-room specifications aligned with the active workspace; and launch orchestrator threads when requested.',
  },
];

const PRESET_MESSAGE_KEYS: Record<
  string,
  { roleKey: BrowserMarketplacePanelsMessageKey; summaryKey: BrowserMarketplacePanelsMessageKey }
> = {
  architect: { roleKey: 'presetArchitectRole', summaryKey: 'presetArchitectSummary' },
  frontend: { roleKey: 'presetFrontendRole', summaryKey: 'presetFrontendSummary' },
  debugger: { roleKey: 'presetDebuggerRole', summaryKey: 'presetDebuggerSummary' },
  reviewer: { roleKey: 'presetReviewerRole', summaryKey: 'presetReviewerSummary' },
  backend: { roleKey: 'presetBackendRole', summaryKey: 'presetBackendSummary' },
  release: { roleKey: 'presetReleaseRole', summaryKey: 'presetReleaseSummary' },
  'ship-guard': { roleKey: 'presetShipGuardRole', summaryKey: 'presetShipGuardSummary' },
  'discovery-architect': {
    roleKey: 'presetDiscoveryArchitectRole',
    summaryKey: 'presetDiscoveryArchitectSummary',
  },
};

export function getLocalizedPresetRoleBadge(
  preset: SpecialistAgentPreset,
  locale: AppLocale = getAppLocale(),
): string {
  const keys = PRESET_MESSAGE_KEYS[preset.id];
  return keys
    ? translate(browserMarketplacePanelsMessages, keys.roleKey, undefined, locale)
    : preset.roleBadge;
}

export function getLocalizedPresetSummary(
  preset: SpecialistAgentPreset,
  locale: AppLocale = getAppLocale(),
): string {
  const keys = PRESET_MESSAGE_KEYS[preset.id];
  return keys
    ? translate(browserMarketplacePanelsMessages, keys.summaryKey, undefined, locale)
    : preset.summary;
}

export function getLocalizedPreset(
  preset: SpecialistAgentPreset,
  locale: AppLocale = getAppLocale(),
): SpecialistAgentPreset {
  return {
    ...preset,
    roleBadge: getLocalizedPresetRoleBadge(preset, locale),
    summary: getLocalizedPresetSummary(preset, locale),
  };
}

export function getSpecialistAgentPresets(
  locale: AppLocale = getAppLocale(),
): SpecialistAgentPreset[] {
  return SPECIALIST_AGENT_PRESETS.map((preset) => getLocalizedPreset(preset, locale));
}

export function getRecommendedSpecialistTemplates(
  locale: AppLocale = getAppLocale(),
): SpecialistAgentPreset[] {
  return RECOMMENDED_SPECIALIST_TEMPLATES.map((preset) => getLocalizedPreset(preset, locale));
}
