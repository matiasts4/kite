import type { ProviderSlashCommand } from '../../../types';
import { getAppLocale, translate, type AppLocale } from '../../../lib/i18n/core';
import { chatComposerToolsMessages } from '../../../lib/i18n/messages/chatComposerTools';
import { citationSpans } from './citationChip';
import { mentionSpans } from './mentionChip';
import {
  getAntigravitySwarmEnginePreference,
  goalSupported,
  resolveCompactionCapability,
  type AntigravitySwarmEngine,
} from './threadInteraction';

export type CommandTriggerChar = '/' | '$';
export type CommandTriggerPosition = 'start' | 'line' | 'inline';
export type CommandMenuItemKind = 'command' | 'provider-command' | 'skill';

export interface CommandQueryMatch {
  trigger: CommandTriggerChar;
  start: number;
  end: number;
  query: string;
  position: CommandTriggerPosition;
}

export interface CommandMenuItem {
  id: string;
  kind: CommandMenuItemKind;
  label: string;
  insertText: string;
  description: string;
  hint?: string;
  immediate?: boolean;
  lineAnywhere?: boolean;
  badge?: string;
}

export interface BuildCommandMenuOptions {
  trigger: CommandTriggerChar;
  query: string;
  position?: CommandTriggerPosition;
  provider?: string;
  skills?: readonly string[];
  providerCommands?: readonly ProviderSlashCommand[];
  antigravitySwarmEngine?: AntigravitySwarmEngine;
  locale?: AppLocale;
}

function insideEncodedChip(text: string, caret: number): boolean {
  for (const span of citationSpans(text)) {
    if (caret > span.start && caret < span.end) return true;
  }
  for (const span of mentionSpans(text)) {
    if (caret > span.start && caret < span.end) return true;
  }
  return false;
}

/**
 * Detects an active `/` command or `$` skill token immediately before `caret`.
 * Returns `null` as soon as whitespace follows the token or a second `/` appears.
 */
export function commandQueryAt(text: string, caret: number): CommandQueryMatch | null {
  const safe = Math.max(0, Math.min(caret, text.length));
  if (insideEncodedChip(text, safe)) return null;

  const upto = text.slice(0, safe);
  const lastNewline = upto.lastIndexOf('\n');
  const currentLineBeforeCaret = upto.slice(lastNewline + 1);

  const slashMatch = currentLineBeforeCaret.match(/^[ \t]*(\/([^/\s]*))$/);
  if (slashMatch) {
    const token = slashMatch[1];
    const query = slashMatch[2] ?? '';
    return {
      trigger: '/',
      start: safe - token.length,
      end: safe,
      query,
      position: lastNewline === -1 ? 'start' : 'line',
    };
  }

  const skillMatch = upto.match(/(?:^|\s)(\$([^\s$]*))$/);
  if (skillMatch) {
    const token = skillMatch[1];
    const query = skillMatch[2] ?? '';
    const tokenOffsetInLine = currentLineBeforeCaret.length - token.length;
    const linePrefix = tokenOffsetInLine >= 0 ? currentLineBeforeCaret.slice(0, tokenOffsetInLine) : '';
    const position: CommandTriggerPosition =
      lastNewline === -1 && /^[ \t]*$/.test(linePrefix)
        ? 'start'
        : tokenOffsetInLine >= 0 && /^[ \t]*$/.test(linePrefix)
          ? 'line'
          : 'inline';
    return {
      trigger: '$',
      start: safe - token.length,
      end: safe,
      query,
      position,
    };
  }

  return null;
}

function matchRank(nameWithoutPrefix: string, needle: string): number | null {
  const lower = nameWithoutPrefix.toLowerCase();
  if (!needle) return 0;
  if (lower === needle) return 0;
  if (lower.startsWith(needle)) return 1;
  if (lower.includes(needle)) return 2;
  return null;
}

function rankSort<T extends { item: CommandMenuItem; rank: number; index: number }>(rows: T[]): CommandMenuItem[] {
  return rows
    .sort((a, b) => (a.rank !== b.rank ? a.rank - b.rank : a.index - b.index))
    .map((row) => row.item);
}

function buildBuiltInCommands(
  provider: string,
  antigravitySwarmEngine: AntigravitySwarmEngine,
  locale: AppLocale,
): CommandMenuItem[] {
  const t = (key: keyof typeof chatComposerToolsMessages.en) =>
    translate(chatComposerToolsMessages, key, undefined, locale);
  const compaction = resolveCompactionCapability(provider);
  const canGoal = goalSupported(provider);
  const normalizedProvider = (provider ?? '').trim().toLowerCase();
  const swarmDescription =
    normalizedProvider === 'antigravity' && antigravitySwarmEngine === 'native'
      ? t('cmdSwarmNativeDesc')
      : t('cmdSwarmKiteDesc');

  const items: CommandMenuItem[] = [
    {
      id: 'builtin:/clear',
      kind: 'command',
      label: '/clear',
      insertText: '/clear',
      description: t('cmdClearDesc'),
      immediate: true,
    },
  ];

  if (normalizedProvider === 'codex' || normalizedProvider === 'antigravity') {
    items.push({
      id: 'builtin:/new',
      kind: 'command',
      label: '/new',
      insertText: '/new',
      description: t('cmdNewDesc'),
      immediate: true,
    });
  }

  if (compaction.supported) {
    items.push({
      id: 'builtin:/compact',
      kind: 'command',
      label: compaction.command ?? '/compact',
      insertText: compaction.command ?? '/compact',
      description:
        compaction.mode === 'deterministic'
          ? t('cmdCompactDeterministicDesc')
          : t('cmdCompactDesc'),
      immediate: true,
    });
  }

  items.push({
    id: 'builtin:/model',
    kind: 'command',
    label: '/model',
    insertText: '/model',
    description: t('cmdModelDesc'),
    hint: t('cmdModelHint'),
    immediate: false,
    lineAnywhere: true,
  });

  if (canGoal) {
    items.push({
      id: 'builtin:/goal',
      kind: 'command',
      label: '/goal',
      insertText: '/goal',
      description: t('cmdGoalDesc'),
      hint: t('cmdGoalHint'),
      immediate: false,
    });
  }

  items.push(
    {
      id: 'builtin:/side',
      kind: 'command',
      label: '/side',
      insertText: '/side',
      description: t('cmdSideDesc'),
      hint: t('cmdSideHint'),
      immediate: false,
    },
    {
      id: 'builtin:/btw',
      kind: 'command',
      label: '/btw',
      insertText: '/btw',
      description: t('cmdBtwDesc'),
      hint: t('cmdSideHint'),
      immediate: false,
    },
    {
      id: 'builtin:/learn',
      kind: 'command',
      label: '/learn',
      insertText: '/learn',
      description: t('cmdLearnDesc'),
      hint: t('cmdLearnHint'),
      immediate: false,
    },
    {
      id: 'builtin:/swarm',
      kind: 'command',
      label: '/swarm',
      insertText: '/swarm',
      description: swarmDescription,
      hint: t('cmdSwarmHint'),
      immediate: false,
    },
  );

  if (!provider || provider === 'antigravity') {
    items.push({
      id: 'builtin:/kite-swarm',
      kind: 'command',
      label: '/kite-swarm',
      insertText: '/kite-swarm',
      description: t('cmdSwarmKiteDesc'),
      hint: t('cmdSwarmHint'),
      immediate: false,
    });
  }

  return items;
}

export function normalizeProviderSlashName(rawName: string): string | null {
  const trimmed = rawName.trim();
  if (!trimmed) return null;
  return trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
}

/**
 * Builds filtered and ranked command/skill items for the composer autocomplete menu.
 */
export function buildCommandMenuItems({
  trigger,
  query,
  position = 'start',
  provider = '',
  skills = [],
  providerCommands = [],
  antigravitySwarmEngine,
  locale = getAppLocale(),
}: BuildCommandMenuOptions): CommandMenuItem[] {
  const t = (key: keyof typeof chatComposerToolsMessages.en) =>
    translate(chatComposerToolsMessages, key, undefined, locale);
  const needle = query.trim().toLowerCase();
  const seenSkills = new Set<string>();
  const skillEntries: Array<{ item: CommandMenuItem; rank: number; index: number }> = [];

  skills.forEach((rawSkill, index) => {
    const clean = rawSkill.trim().replace(/^\$+/, '');
    if (!clean) return;
    const key = clean.toLowerCase();
    if (seenSkills.has(key)) return;
    seenSkills.add(key);

    const rank = matchRank(clean, needle);
    if (rank === null) return;

    const label = `$${clean}`;
    skillEntries.push({
      rank,
      index,
      item: {
        id: `skill:${key}`,
        kind: 'skill',
        label,
        insertText: label,
        description: t('cmdSkillDesc'),
        lineAnywhere: true,
        badge: t('commandBadgeSkill'),
      },
    });
  });

  const rankedSkills = rankSort(skillEntries);
  if (trigger === '$') {
    return rankedSkills;
  }

  const resolvedSwarmEngine = antigravitySwarmEngine ?? getAntigravitySwarmEnginePreference();
  const builtIns = buildBuiltInCommands(provider, resolvedSwarmEngine, locale);
  const activeBuiltInNames = new Set(builtIns.map((cmd) => cmd.label.toLowerCase()));

  const builtInEntries: Array<{ item: CommandMenuItem; rank: number; index: number }> = [];
  builtIns.forEach((cmd, index) => {
    if (position === 'line' && !cmd.lineAnywhere) return;
    const rank = matchRank(cmd.label.slice(1), needle);
    if (rank === null) return;
    builtInEntries.push({ item: cmd, rank, index });
  });

  const providerEntries: Array<{ item: CommandMenuItem; rank: number; index: number }> = [];
  if (position === 'start') {
    const seenProvider = new Set<string>();
    providerCommands.forEach((cmd, index) => {
      const normalized = normalizeProviderSlashName(cmd.name);
      if (!normalized) return;
      const key = normalized.toLowerCase();
      if (activeBuiltInNames.has(key) || seenProvider.has(key)) return;
      if (
        (key === '/compact' || key === '/compress') &&
        !resolveCompactionCapability(provider, [cmd]).supported
      ) {
        return;
      }
      seenProvider.add(key);

      const rank = matchRank(normalized.slice(1), needle);
      if (rank === null) return;

      providerEntries.push({
        rank,
        index,
        item: {
          id: `provider:${key}`,
          kind: 'provider-command',
          label: normalized,
          insertText: normalized,
          description: cmd.description?.trim() || t('cmdProviderFallbackDesc'),
          hint: cmd.inputHint?.trim() || undefined,
          immediate: false,
          badge: t('commandBadgeProvider'),
        },
      });
    });
  }

  return [
    ...rankSort(builtInEntries),
    ...rankSort(providerEntries),
    ...rankedSkills,
  ];
}

/**
 * Replaces `[range.start, range.end]` in `text` with `insertText` and returns the updated text and caret.
 */
export function replaceCommandToken(
  text: string,
  range: { start: number; end: number },
  insertText: string,
): { nextText: string; nextCaret: number } {
  const safeStart = Math.max(0, Math.min(range.start, text.length));
  const safeEnd = Math.max(safeStart, Math.min(range.end, text.length));
  const nextText = text.slice(0, safeStart) + insertText + text.slice(safeEnd);
  return {
    nextText,
    nextCaret: safeStart + insertText.length,
  };
}
