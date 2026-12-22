import { translate } from '../../lib/i18n';
import { rightDockChromeMessages } from '../../lib/i18n/messages/rightDockChrome';
import { invokeCommand } from '../../lib/ipc';
import { loadOperatorConfig } from '../../lib/operator/operatorConfig';
import { ttsNarrator } from '../../lib/operator/ttsNarrator';
import { voiceSessionStore } from '../../lib/operator/voice/voiceSessionStore';
import { voiceTurnArbitrator } from '../../lib/operator/voice/turnArbitrator';
import { normalizeForVoiceSpeech } from '../../lib/operator/voice/speechProsody';

export interface AgentAnnouncePayload {
  source?: string;
  agentId?: string;
  agentName?: string;
  routineId?: string | null;
  status?: string;
  message?: string;
  summary?: string;
  threadId?: string | null;
  threadTitle?: string | null;
  workspaceId?: string | null;
  failed?: boolean;
  alreadyPersisted?: boolean;
}

const AGENT_ANNOUNCE_DEDUP_TTL_MS = 2500;

/**
 * Creates a deduplicating handler shared across DOM `window` and Tauri `listen` channels for
 * `kite:agent-announce` so identical announcements within the TTL window report and speak once.
 */
export function createAgentAnnounceHandler(): (payload: AgentAnnouncePayload | null | undefined) => void {
  const recentAnnounces = new Map<string, number>();

  return (payload) => {
    if (!payload || typeof payload !== 'object') return;
    const {
      source,
      agentId,
      agentName,
      routineId,
      status,
      message,
      summary,
      threadId,
      threadTitle,
      workspaceId,
      failed,
      alreadyPersisted,
    } = payload;
    const dedupKey = [
      source,
      agentId,
      routineId,
      threadId,
      status,
      failed ? '1' : '0',
      message,
      summary,
    ]
      .map((v) => String(v ?? '').trim())
      .join('\u0000');
    const now = Date.now();
    const prevTs = recentAnnounces.get(dedupKey);
    if (prevTs !== undefined && now - prevTs < AGENT_ANNOUNCE_DEDUP_TTL_MS) {
      return;
    }
    if (recentAnnounces.size > 64) {
      for (const [k, ts] of recentAnnounces) {
        if (now - ts >= AGENT_ANNOUNCE_DEDUP_TTL_MS) recentAnnounces.delete(k);
      }
    }
    recentAnnounces.set(dedupKey, now);

    const actor =
      (agentName || '').trim() ||
      (source === 'routine'
        ? translate(rightDockChromeMessages, 'actorRoutine')
        : source === 'autopilot'
          ? translate(rightDockChromeMessages, 'actorAutoPilot')
          : translate(rightDockChromeMessages, 'actorAgent'));
    const isError =
      Boolean(failed) || status === 'failed' || status === 'error' || status === 'stuck';
    const rawDetail = (summary || message || '').trim();
    const title =
      (message || '').trim() ||
      (isError
        ? translate(rightDockChromeMessages, 'actorNeedsAttention', { actor })
        : translate(rightDockChromeMessages, 'actorFinished', { actor }));

    if (alreadyPersisted) {
      window.dispatchEvent(new CustomEvent('kite:notifications-refresh'));
    } else if (typeof invokeCommand === 'function') {
      void Promise.resolve(
        invokeCommand('notifications_report_attention', {
          payload: {
            kind: isError ? 'error' : 'settled',
            source: agentId ? 'agentChat' : 'terminal',
            module: agentId ? 'agent' : 'code',
            profileId: agentId || undefined,
            actorName: actor,
            threadId: threadId || undefined,
            ...(threadTitle ? { threadTitle } : {}),
            ...(workspaceId ? { workspaceId } : {}),
            title,
            body: rawDetail || title,
            sessionId: threadId || agentId || 'agent',
          },
        })
      )
        .then(() => {
          window.dispatchEvent(new CustomEvent('kite:notifications-refresh'));
        })
        .catch((err) => {
          console.warn('[useAppGlobalEvents] notifications_report_attention failed:', err);
        });
    }

    const vs = voiceSessionStore.getSnapshot();
    const isVoiceActive = vs.phase === 'active' || vs.phase === 'starting';
    if (isVoiceActive && !vs.speakerMuted) {
      const spoken = normalizeForVoiceSpeech(rawDetail || title, { maxSentences: 2 });
      if (spoken) {
        const opCfg = loadOperatorConfig();
        voiceTurnArbitrator.requestProactiveSpeech(
          spoken,
          (text) => {
            void ttsNarrator
              .speak(text, {
                voiceName: opCfg.persona?.voice || 'Ara',
                rate: opCfg.ttsRate || 1.0,
                lang: opCfg.persona?.language === 'en' ? 'en-US' : 'es-ES',
              })
              .catch((err) => {
                console.warn('[useAppGlobalEvents] Failed to speak agent announcement:', err);
              });
          },
          Date.now(),
          { role: actor, summary: spoken, foldable: true }
        );
      }
    }
  };
}
