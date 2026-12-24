export interface LegacyModUpgradeInfo {
  id: string;
  legacyName: string;
  replacementId: string | null;
  replacementName: string;
  reason: string;
}

export const LEGACY_MOD_REPLACEMENTS: Readonly<Record<string, LegacyModUpgradeInfo>> = {
  'git-timeline': {
    id: 'git-timeline',
    legacyName: 'Git Timeline',
    replacementId: 'git-workbench',
    replacementName: 'Git Graph & PR Workbench',
    reason: 'Upgraded to multi-lane SVG Git Graph, guarded actions, and GitHub PR inspector.',
  },
  'agent-radar': {
    id: 'agent-radar',
    legacyName: 'Agent Radar',
    replacementId: 'plan-blueprint-map',
    replacementName: 'Live Plan & Blueprint Map',
    reason: 'Upgraded to pan/zoom ODD DAG canvas with live agent arcs and Mermaid blueprint editing.',
  },
  'approvals-triage': {
    id: 'approvals-triage',
    legacyName: 'Approvals Triage',
    replacementId: 'decisions-inbox',
    replacementName: 'Decisions & Findings Inbox',
    reason: 'Upgraded to 3-tab Asks/Finds/PRs supervision console with 1-9 keys and snooze.',
  },
  'context-radar': {
    id: 'context-radar',
    legacyName: 'Context Radar',
    replacementId: 'usage-insights',
    replacementName: 'Usage Insights & Cache Radar',
    reason: 'Upgraded with 53-week token heatmap, 26-week model chart, and prompt-cache countdown.',
  },
  scratchpad: {
    id: 'scratchpad',
    legacyName: 'Scratchpad',
    replacementId: 'interactive-docs',
    replacementName: 'Interactive Docs & Guided Code Tour',
    reason: 'Replaced by formatted Markdown/Mermaid inline-editable docs and guided diff tours.',
  },
  'scripts-runner': {
    id: 'scripts-runner',
    legacyName: 'Scripts Runner',
    replacementId: 'services-hub',
    replacementName: 'Services & Process Hub',
    reason: 'Merged with Local Ports Watcher into live process runner with streaming logs and ports.',
  },
  'local-ports-watcher': {
    id: 'local-ports-watcher',
    legacyName: 'Local Ports Watcher',
    replacementId: 'services-hub',
    replacementName: 'Services & Process Hub',
    reason: 'Merged with Scripts Runner into unified Services & Process Hub.',
  },
  'prompt-deck': {
    id: 'prompt-deck',
    legacyName: 'Prompt Deck',
    replacementId: 'skills',
    replacementName: 'Pinned Skills & Composer Macros',
    reason: 'Folded directly into native composer triggers and Skills launcher.',
  },
  'focus-timer': {
    id: 'focus-timer',
    legacyName: 'Focus Timer',
    replacementId: null,
    replacementName: 'Retired',
    reason: 'Retired low-utility filler mod to keep gallery focused on developer instruments.',
  },
  'kitespace-slots': {
    id: 'kitespace-slots',
    legacyName: 'KiteSpace Slots',
    replacementId: 'kitespace-spaces',
    replacementName: 'Spaces',
    reason: 'Consolidated into the actionable Spaces control center with 1-click isolated Chat/Terminal, Diff, Land, and Discard.',
  },
  'peer-radar-mini': {
    id: 'peer-radar-mini',
    legacyName: 'Peer Radar Mini',
    replacementId: 'kitespace-spaces',
    replacementName: 'Spaces',
    reason: 'Consolidated into Spaces with a contextual peer-conflict banner shown only when >= 2 spaces overlap.',
  },
  'kitespace-bridge': {
    id: 'kitespace-bridge',
    legacyName: 'Space × Context Pulse',
    replacementId: 'kitespace-spaces',
    replacementName: 'Spaces',
    reason: 'Replaced passive bridge counters with actionable Space management in the unified Spaces mod.',
  },
};

export function getLegacyModUpgradeInfo(id: string): LegacyModUpgradeInfo | null {
  return LEGACY_MOD_REPLACEMENTS[id] ?? null;
}

export function isLegacyModId(id: string): boolean {
  return Object.prototype.hasOwnProperty.call(LEGACY_MOD_REPLACEMENTS, id);
}

export function resolveCanonicalModId(id: string): string {
  const info = LEGACY_MOD_REPLACEMENTS[id];
  return info?.replacementId ?? id;
}
