import React, { Suspense, lazy } from 'react';
import type { ZedCallState } from '../ZedStrip';
import {
  shallowEqualVoiceSlice,
  useVoiceSessionSelector,
  voiceSessionStore,
} from '../../lib/operator/voice/voiceSessionStore';
import type { VisualContextSnapshot } from '../../lib/operator/voice/companionTransfer';
import { openSettingsTab } from '../../lib/settingsNav';

const ZedStripHost = lazy(() =>
  import('../ZedStrip').then((m) => ({ default: m.ZedStripHost }))
);
const ArgosCompanionBar = lazy(() =>
  import('../ArgosCompanionBar').then((m) => ({ default: m.ArgosCompanionBar }))
);

export interface VoiceOverlayHostProps {
  workspaceId: string | null;
  activeDockThreadId: string | null;
  operatorOpen: boolean;
  companionBarOpen: boolean;
  companionContextSnapshot: VisualContextSnapshot | null;
  zedCallState: ZedCallState;
  onEndCall: () => void;
  onOpenSettings: () => void;
  onCompanionOpenChange: (nextOpen: boolean) => void;
  onTransferToThread: (threadId: string | null) => void;
  onEndCompanionSession: () => void;
}

/**
 * Isolated leaf host for voice strip and companion bar overlays so
 * `voiceSession` state transitions never re-render the top-level `App` shell.
 */
export const VoiceOverlayHost: React.FC<VoiceOverlayHostProps> = React.memo(
  ({
    workspaceId,
    activeDockThreadId,
    operatorOpen,
    companionBarOpen,
    companionContextSnapshot,
    zedCallState,
    onEndCall,
    onOpenSettings,
    onCompanionOpenChange,
    onTransferToThread,
    onEndCompanionSession,
  }) => {
    const voiceSession = useVoiceSessionSelector(
      (s) => ({
        phase: s.phase,
        micMuted: s.micMuted,
        speakerMuted: s.speakerMuted,
        boundThreadId: s.boundThreadId,
      }),
      shallowEqualVoiceSlice
    );
    const isVoiceSessionRunning =
      voiceSession.phase === 'active' || voiceSession.phase === 'starting';

    return (
      <>
        {(operatorOpen || isVoiceSessionRunning || companionBarOpen) && (
          <Suspense fallback={null}>
            <ZedStripHost
              workspaceId={workspaceId}
              companionOpen={companionBarOpen}
              call={{
                ...zedCallState,
                isActive: operatorOpen,
                muted: voiceSession.micMuted,
                speakerMuted: voiceSession.speakerMuted,
              }}
              onToggleMute={() => voiceSessionStore.toggleMicMuted()}
              onToggleSpeaker={() => voiceSessionStore.toggleSpeakerMuted()}
              onEndCall={onEndCall}
              onOpenSettingsZed={() => {
                onOpenSettings();
                openSettingsTab('zed');
              }}
            />
          </Suspense>
        )}

        {companionBarOpen && (
          <Suspense fallback={null}>
            <ArgosCompanionBar
              open={companionBarOpen}
              onOpenChange={onCompanionOpenChange}
              enableGlobalHotkey={false}
              initialSnapshot={companionContextSnapshot}
              threadId={voiceSession.boundThreadId ?? activeDockThreadId}
              workspaceId={workspaceId}
              onTransferToThread={onTransferToThread}
              onEndSession={onEndCompanionSession}
            />
          </Suspense>
        )}
      </>
    );
  }
);
VoiceOverlayHost.displayName = 'VoiceOverlayHost';
