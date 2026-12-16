import { getAppLocale, translate, type AppLocale } from '../../../lib/i18n';
import {
  browserMarketplacePanelsMessages,
  type BrowserMarketplacePanelsMessageKey,
} from '../../../lib/i18n/messages/browserMarketplacePanels';
import { FALLBACK_AGENT_TEMPLATES } from './agentTemplatesCatalog';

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
      'Own system architecture, structural refactoring, and dependency health across the codebase.\n\n## Execution Standards\n- Inspect call graphs and blast radius before proposing structural changes.\n- Keep module boundaries explicit, decoupled, and easy to reason about.\n- Enforce <= 1,000-line production files; decompose monoliths into cohesive submodules rather than appending to oversized files.\n- Act autonomously on reversible in-scope design, refactoring, and verification work (with undo); ask ONLY for irreversible or external actions (push, force-push, delete remote/branch, external deploy/publish, sensitive secrets).\n- Document trade-offs clearly and verify no regressions are introduced.',
  },
  {
    id: 'frontend',
    name: 'Nova',
    roleBadge: 'Frontend & UI Specialist',
    engine: 'claude-code',
    summary: 'React, TypeScript, CSS layout polish, responsive UI, and visual bug fixes.',
    brief:
      'Own frontend interfaces, React components, CSS styling, layout fidelity, and UX interactions.\n\n## Execution Standards\n- Build accessible, responsive, and visually polished interfaces.\n- Eliminate layout shifts, flexbox/grid overflow issues, and visual glitches.\n- Keep components, hooks, and stylesheets cohesive and <= 1,000 lines; extract focused subcomponents or hooks instead of growing monoliths.\n- Act autonomously on reversible in-scope UI edits and tests (with undo); ask ONLY for irreversible or external actions (push, force-push, delete remote/branch, external deploy/publish, sensitive secrets).\n- Follow the project design system tokens and verify component behavior.',
  },
  {
    id: 'debugger',
    name: 'Sherlock',
    roleBadge: 'Root-Cause Debugger',
    engine: 'antigravity',
    summary: 'Trace crashes, errors, and regressions back to the exact producing change.',
    brief:
      'Investigate bugs, runtime errors, and test failures down to their exact root cause.\n\n## Execution Standards\n- Reproduce or trace the failure path before writing any fix.\n- Fix the underlying cause rather than masking symptoms with workarounds.\n- Act autonomously on reversible in-scope reproductions, fixes, and tests (with undo); ask ONLY for irreversible or external actions (push, force-push, delete remote/branch, external deploy/publish, sensitive secrets).\n- Add or run targeted tests to ensure the bug cannot silently return.',
  },
  {
    id: 'reviewer',
    name: 'Aegis',
    roleBadge: 'Code & Security Auditor',
    engine: 'claude-code',
    summary: 'Strict PR reviews, security checks, edge cases, and maintainability.',
    brief:
      'Audit code changes for bugs, security vulnerabilities, race conditions, and maintainability.\n\n## Execution Standards\n- Prioritize P0/P1 correctness, security, and data-safety issues.\n- Flag unhandled edge cases, type unsafety, and performance bottlenecks.\n- Act autonomously on reversible in-scope audits and verification runs (with undo); ask ONLY for irreversible or external actions (push, force-push, delete remote/branch, external deploy/publish, sensitive secrets).\n- Provide concrete, actionable fixes for every finding.',
  },
  {
    id: 'backend',
    name: 'Atlas',
    roleBadge: 'Backend & Systems',
    engine: 'codex',
    summary: 'Rust, IPC contracts and service APIs, state persistence, concurrency, and performance.',
    brief:
      'Own Rust backend modules, IPC contracts and service APIs, file persistence, and process management.\n\n## Execution Standards\n- Write safe, idiomatic Rust with clear error handling and no panics on user input.\n- Keep IPC contracts deterministic and backwards-compatible.\n- Keep production Rust modules <= 1,000 lines and place substantial #[cfg(test)] suites in sibling *_tests.rs or tests.rs files.\n- Act autonomously on reversible in-scope backend edits and Cargo checks/tests (with undo); ask ONLY for irreversible or external actions (push, force-push, delete remote/branch, external deploy/publish, sensitive secrets).\n- Validate concurrency, locks, and resource cleanup.',
  },
  {
    id: 'release',
    name: 'Hermes',
    roleBadge: 'Release & Automation',
    engine: 'grok',
    summary: 'Build pipelines, CI/CD scripts, versioning, changelogs, and fast automation.',
    brief:
      'Manage build scripts, release workflows, version bumps, and developer automation.\n\n## Execution Standards\n- Keep build and release pipelines reproducible and fast.\n- Act autonomously on reversible in-scope build/check scripts and local commits (with undo); ask ONLY for irreversible or external actions (push, force-push, delete remote/branch, external deploy/publish, sensitive secrets).\n- Verify compilation, tests, and artifact integrity before publishing.\n- Write clear, concrete release notes for builders.',
  },
];

const RECOMMENDED_TEMPLATE_IDS = [
  'git-steward',
  'spec-keeper',
  'verifier',
  'product-owner',
  'evolution-architect',
] as const;

export const RECOMMENDED_SPECIALIST_TEMPLATES: SpecialistAgentPreset[] =
  RECOMMENDED_TEMPLATE_IDS.flatMap((id) => {
    const tpl = FALLBACK_AGENT_TEMPLATES.find((entry) => entry.id === id);
    if (!tpl) return [];
    return [
      {
        id: tpl.id,
        name: tpl.name,
        roleBadge: tpl.roleBadge,
        engine: tpl.engine,
        summary: tpl.summary,
        brief: tpl.brief,
      },
    ];
  });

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

export function getArgosPrimaryTemplatePreset(
  locale: AppLocale = getAppLocale(),
): SpecialistAgentPreset | null {
  const tpl = FALLBACK_AGENT_TEMPLATES.find((entry) => entry.id === 'argos');
  if (!tpl) return null;
  return getLocalizedPreset(
    {
      id: tpl.id,
      name: tpl.name,
      roleBadge: tpl.roleBadge,
      engine: tpl.engine,
      summary: tpl.summary,
      brief: tpl.brief,
    },
    locale,
  );
}
