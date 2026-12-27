import type { ChatComposerToolsKey } from '../../../../lib/i18n/messages/chatComposerTools';
import type { groupTranscriptRows } from '../ChatItemRow';

export const INITIAL_VISIBLE_TRANSCRIPT_ROWS = 36;
export const INITIAL_VISIBLE_UNDERLYING_ITEMS = 140;
export const MIN_VISIBLE_USER_TURNS = 2;

export function sliceTranscriptRowsByWindow(
  transcriptRows: ReturnType<typeof groupTranscriptRows>,
  visibleLimit: number
): ReturnType<typeof groupTranscriptRows> {
  const totalRows = transcriptRows.length;
  if (totalRows === 0 || visibleLimit > totalRows) {
    return transcriptRows;
  }
  const scaledItemBudget = Math.max(
    INITIAL_VISIBLE_UNDERLYING_ITEMS,
    Math.round((visibleLimit / INITIAL_VISIBLE_TRANSCRIPT_ROWS) * INITIAL_VISIBLE_UNDERLYING_ITEMS)
  );
  const hardItemCeiling =
    scaledItemBudget <= INITIAL_VISIBLE_UNDERLYING_ITEMS
      ? 220
      : Math.round((scaledItemBudget / INITIAL_VISIBLE_UNDERLYING_ITEMS) * 220);
  let rowCount = 0;
  let itemCount = 0;
  let userTurnsSeen = 0;
  let startIdx = totalRows;
  for (let i = totalRows - 1; i >= 0; i -= 1) {
    const row = transcriptRows[i]!;
    const weight = row.kind === 'work' || row.kind === 'subagentGroup' ? row.items.length : 1;
    if (rowCount >= visibleLimit) break;
    if (
      rowCount > 0 &&
      itemCount + weight > scaledItemBudget &&
      (userTurnsSeen >= MIN_VISIBLE_USER_TURNS || itemCount + weight > hardItemCeiling)
    ) {
      break;
    }
    rowCount += 1;
    itemCount += weight;
    if (row.kind === 'item' && row.item.kind === 'user' && !row.item.internalDispatch) {
      userTurnsSeen += 1;
    }
    startIdx = i;
  }
  return startIdx <= 0 ? transcriptRows : transcriptRows.slice(startIdx);
}

export const VOICE_STAGE_QUICK_PROMPTS = [
  { id: 'agents', key: 'voiceQuickPromptAgents' },
  { id: 'terminals', key: 'voiceQuickPromptTerminals' },
  { id: 'summary', key: 'voiceQuickPromptSummary' },
] as const;

export type VoiceQuickPromptId = (typeof VOICE_STAGE_QUICK_PROMPTS)[number]['id'];

export const VOICE_EYEBROW_KEYS: Record<
  'listening' | 'transcribing' | 'thinking' | 'speaking' | 'muted',
  ChatComposerToolsKey
> = {
  muted: 'voiceEyebrowMuted',
  speaking: 'voiceEyebrowSpeaking',
  thinking: 'voiceEyebrowThinking',
  transcribing: 'voiceEyebrowTranscribing',
  listening: 'voiceEyebrowLive',
};

export function renderVoiceQuickPromptIcon(id: VoiceQuickPromptId) {
  const props = {
    width: 12,
    height: 12,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 2,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true,
  };
  if (id === 'agents') {
    return (
      <svg {...props}>
        <path d="M12 8V4H8" />
        <rect width="16" height="12" x="4" y="8" rx="2" />
        <path d="M2 14h2" />
        <path d="M20 14h2" />
        <path d="M15 13v2" />
        <path d="M9 13v2" />
      </svg>
    );
  }
  if (id === 'terminals') {
    return (
      <svg {...props}>
        <polyline points="4 17 10 11 4 5" />
        <line x1="12" y1="19" x2="20" y2="19" />
      </svg>
    );
  }
  return (
    <svg {...props}>
      <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" />
      <path d="M14 2v4a2 2 0 0 0 2 2h4" />
      <path d="M10 9H8" />
      <path d="M16 13H8" />
      <path d="M16 17H8" />
    </svg>
  );
}
