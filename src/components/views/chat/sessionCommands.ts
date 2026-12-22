import { getAppLocale, translate, type AppLocale } from '../../../lib/i18n';
import { chatViewCoreMessages } from '../../../lib/i18n/messages/chatViewCore';
import { resolveCompactionCapability } from './threadInteraction';

export const COMPACT_UNSUPPORTED_NOTICE = 'This provider cannot compact.';

export type SessionCommand =
  | {
      kind: 'compact';
      command: '/compact' | '/compress';
      mode: 'native' | 'deterministic';
      supportsInstructions: boolean;
      instructions?: string;
    }
  | { kind: 'refuse-compact'; notice: string }
  | { kind: 'arm-clear'; dropEarlierMessages: false }
  | { kind: 'learn'; focus: string; prompt: string }
  | { kind: 'message' };

export function buildLearnSkillPrompt(focus: string): string {
  const cleanFocus = focus.trim();
  const focusClause = cleanFocus ? ` Focus specifically on: ${cleanFocus}.` : '';
  return [
    'Review our conversation workflow, repeated steps, pitfalls discovered, and constraints established so far.',
    'Check existing skills with `kite_skill(action="list")` and `kite_skill(action="view")` before authoring.',
    'If a relevant agent-owned skill exists, refine it with `kite_skill(action="patch")`; otherwise extract a crisp, reusable skill with `kite_skill(action="create")` (concise <=80-char description for progressive disclosure, clear trigger, verified steps).',
    'Capture durable user preferences or architecture facts in `kite_memory` only when appropriate.',
  ]
    .join(' ')
    .concat(focusClause);
}

const CLEAR_NEW_ALIAS_PROVIDERS = new Set(['codex', 'antigravity']);

/** Whole trimmed `/compact`, `/compress`, `/clear` (`/new` on codex/antigravity), or `/learn [focus]`. Anything else stays a normal message. */
export function resolveSessionCommand(
  text: string,
  provider: string,
  locale: AppLocale = getAppLocale(),
  availableCommands?: ReadonlyArray<{ name?: string | null }> | null
): SessionCommand {
  const trimmed = text.trim();
  const providerKey = (provider ?? '').trim().toLowerCase();
  const compactMatch = /^\/(compact|compress)(?:\s+([\s\S]+))?$/.exec(trimmed);
  if (compactMatch) {
    const rawInstructions = compactMatch[2]?.trim() || undefined;
    const capability = resolveCompactionCapability(provider, availableCommands);
    if (capability.supported && capability.command) {
      if (rawInstructions && !capability.supportsInstructions) {
        return { kind: 'message' };
      }
      return {
        kind: 'compact',
        command: capability.command,
        mode: capability.mode,
        supportsInstructions: capability.supportsInstructions,
        ...(rawInstructions ? { instructions: rawInstructions } : {}),
      };
    }
    return {
      kind: 'refuse-compact',
      notice: translate(chatViewCoreMessages, 'compactUnsupportedNotice', undefined, locale),
    };
  }
  if (
    trimmed === '/clear' ||
    (trimmed === '/new' && CLEAR_NEW_ALIAS_PROVIDERS.has(providerKey))
  ) {
    return { kind: 'arm-clear', dropEarlierMessages: false };
  }
  if (trimmed === '/learn' || trimmed.startsWith('/learn ')) {
    const focus = trimmed.slice('/learn'.length).trim();
    return {
      kind: 'learn',
      focus,
      prompt: buildLearnSkillPrompt(focus),
    };
  }
  return { kind: 'message' };
}

/** The next real send consumes the armed flag. It does not remove earlier messages. */
export function consumeFreshContext(armed: boolean): { freshContext: boolean; armed: boolean } {
  if (!armed) return { freshContext: false, armed: false };
  return { freshContext: true, armed: false };
}
