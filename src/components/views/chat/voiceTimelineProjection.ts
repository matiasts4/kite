// Kite Code — Clean Talker/Thinker voice timeline projection.
// Keeps routine spoken Q&A and quick UI commands out of the main thread timeline while
// preserving call boundaries, fallback post-call summary cards, and genuine Thinker milestones.

import type { ChatItem, SubagentRun } from '../../../types';
import type { VoiceTurnRecord } from '../../../lib/operator/voice/voiceSessionStore';
import { classifyVoiceTurnTimelineVisibility } from '../../../lib/operator/voice/talkerThinkerProtocol';
import {
  buildVoiceSessionBoundaryItem,
  buildVoiceSessionSummaryItem,
  mergeTimeline,
  projectUnmatchedVoiceSubagentRuns,
  voiceTurnsToChatItems,
} from './voiceTranscript';

export interface ProjectCleanVoiceTimelineParams {
  threadId: string;
  voiceTurns: VoiceTurnRecord[];
  transcriptItems: ChatItem[];
  isVoiceActiveHere: boolean;
  voiceSessionEndedAt?: number;
  hasPostCallReceipt: boolean;
  subagentRuns?: SubagentRun[] | null;
  rawThreadItems?: ChatItem[];
}

/**
 * Returns only genuine Thinker milestone turns (delegated dispatches, steers,
 * cancellations, subagent launches, proposals, and proactive reports) so casual
 * Talker dialogue stays out of the main thread timeline.
 */
export function filterVoiceTurnsForMainTimeline(turns: VoiceTurnRecord[]): VoiceTurnRecord[] {
  if (!Array.isArray(turns) || turns.length === 0) return [];
  return turns.filter((turn) => classifyVoiceTurnTimelineVisibility(turn) === 'thinker_milestone');
}

/**
 * Projects a thread's voice turns into the main chat timeline without polluting it
 * with casual teleprompter-only chatter.
 */
export function projectCleanVoiceTimelineItems({
  threadId,
  voiceTurns,
  transcriptItems,
  isVoiceActiveHere,
  voiceSessionEndedAt,
  hasPostCallReceipt,
  subagentRuns,
  rawThreadItems,
}: ProjectCleanVoiceTimelineParams): ChatItem[] {
  const milestoneTurns = filterVoiceTurnsForMainTimeline(voiceTurns);
  const projected = voiceTurnsToChatItems(milestoneTurns);

  if (voiceTurns.length > 0) {
    const firstAt = voiceTurns.reduce(
      (min, turn) => (turn.createdAt > 0 ? Math.min(min, turn.createdAt) : min),
      Number.POSITIVE_INFINITY,
    );
    const startTs = Number.isFinite(firstAt) ? Math.max(1, firstAt - 1) : 1;
    projected.unshift(buildVoiceSessionBoundaryItem(threadId, 'started', startTs));

    if (!isVoiceActiveHere) {
      const lastTurn = voiceTurns[voiceTurns.length - 1];
      const endTs = voiceSessionEndedAt ?? lastTurn?.completedAt ?? lastTurn?.createdAt ?? Date.now();
      const durationMs = Number.isFinite(firstAt) && endTs > firstAt ? endTs - firstAt : undefined;
      projected.push(buildVoiceSessionBoundaryItem(threadId, 'ended', endTs + 1, durationMs));

      if (!hasPostCallReceipt) {
        const summaryItem = buildVoiceSessionSummaryItem(voiceTurns, voiceSessionEndedAt);
        if (summaryItem) {
          projected.push(summaryItem);
        }
      }
    }
  }

  const merged = mergeTimeline(transcriptItems, projected);
  return isVoiceActiveHere || voiceTurns.length > 0
    ? projectUnmatchedVoiceSubagentRuns(merged, subagentRuns, rawThreadItems)
    : merged;
}
