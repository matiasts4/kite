import React from 'react';
import { Toaster } from '../../lib/toast';
import { useVoiceSessionSelector } from '../../lib/operator/voice/voiceSessionStore';
import { computeToastBottomOffset } from '../mods/WorkspaceStatusBar';

export interface AppToasterProps {
  theme: 'light' | 'dark';
  isStatusBarMounted: boolean;
}

/**
 * Isolated leaf wrapper for the global toast container so voice session
 * start/stop transitions only re-render the toast offset, never `App`.
 */
export const AppToaster: React.FC<AppToasterProps> = React.memo(
  ({ theme, isStatusBarMounted }) => {
    const isVoiceSessionRunning = useVoiceSessionSelector(
      (s) => s.phase === 'active' || s.phase === 'starting'
    );

    return (
      <Toaster
        position="bottom-right"
        theme={theme}
        offset={{
          bottom: computeToastBottomOffset({ isVoiceSessionRunning, isStatusBarMounted }),
          right: 24,
        }}
      />
    );
  }
);
AppToaster.displayName = 'AppToaster';
