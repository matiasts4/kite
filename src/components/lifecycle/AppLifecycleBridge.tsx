import React, { useCallback, useEffect, useState } from 'react';
import './app-lifecycle.css';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { isTauriEnvironment } from '../../lib/ipc/core';
import {
  appLifecycleConsumeLaunchIntent,
  appLifecycleCrashReportDismiss,
  appLifecycleCrashReportGet,
  appLifecycleGetSettings,
  appLifecycleHideToTray,
  appLifecyclePowerState,
  appLifecycleRequestQuit,
  type CrashRecoveryReport,
  type LaunchIntent,
  type PowerState,
  type QuitSummary,
} from '../../lib/ipc/appLifecycle';
import {
  markWindowResumed,
  setWindowVisibilityState,
} from '../../lib/lifecycle/windowVisibilityStore';
import {
  dismissUndoToast,
  popReopenEntry,
  useUndoCloseStore,
  type ReopenedEntryResult,
} from '../../lib/lifecycle/undoCloseStore';
import { CrashRecoveryBanner } from './CrashRecoveryBanner';
import { QuitGuardDialog } from './QuitGuardDialog';
import { UndoCloseToast } from './UndoCloseToast';

export interface AppLifecycleBridgeProps {
  onReopenEntry?: (result: ReopenedEntryResult) => void;
  onLaunchIntent?: (intent: LaunchIntent) => void;
}

interface WindowStateEventPayload {
  hidden?: boolean;
  minimized?: boolean;
  focused?: boolean;
  powerState?: PowerState;
}

export const AppLifecycleBridge: React.FC<AppLifecycleBridgeProps> = ({
  onReopenEntry,
  onLaunchIntent,
}) => {
  const [crashReport, setCrashReport] = useState<CrashRecoveryReport | null>(null);
  const [quitSummary, setQuitSummary] = useState<QuitSummary | null>(null);
  const [quitBusy, setQuitBusy] = useState(false);
  const { latestToast } = useUndoCloseStore();

  const handleReopen = useCallback(() => {
    const result = popReopenEntry();
    if (result) {
      onReopenEntry?.(result);
    }
  }, [onReopenEntry]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === 't') {
        const result = popReopenEntry();
        if (result) {
          event.preventDefault();
          onReopenEntry?.(result);
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onReopenEntry]);

  useEffect(() => {
    const syncVisible = () => {
      if (typeof document !== 'undefined' && !document.hidden) {
        setWindowVisibilityState({ hidden: false, minimized: false });
      }
    };
    window.addEventListener('focus', syncVisible);
    document.addEventListener('visibilitychange', syncVisible);
    return () => {
      window.removeEventListener('focus', syncVisible);
      document.removeEventListener('visibilitychange', syncVisible);
    };
  }, []);

  useEffect(() => {
    if (!isTauriEnvironment()) return;
    let cancelled = false;
    const unlisteners: UnlistenFn[] = [];

    void appLifecycleGetSettings()
      .then((s) => {
        if (!cancelled) {
          setWindowVisibilityState({ pauseOnBattery: s.pauseOnBattery, throttleWhenHidden: s.throttleWhenHidden });
        }
      })
      .catch((err) => { console.warn('[AppLifecycleBridge] settings load failed:', err); });

    void appLifecyclePowerState()
      .then((res) => {
        if (!cancelled) setWindowVisibilityState({ powerState: res.powerState });
      })
      .catch((err) => { console.warn('[AppLifecycleBridge] power state probe failed:', err); });

    void appLifecycleCrashReportGet()
      .then((report) => {
        if (!cancelled && report) setCrashReport(report);
      })
      .catch((err) => { console.warn('[AppLifecycleBridge] crash report probe failed:', err); });

    void appLifecycleConsumeLaunchIntent()
      .then((intent) => {
        if (!cancelled && intent) onLaunchIntent?.(intent);
      })
      .catch((err) => { console.warn('[AppLifecycleBridge] launch intent read failed:', err); });

    void Promise.all([
      listen<WindowStateEventPayload>('kite:window-state', (e) => {
        setWindowVisibilityState(e.payload ?? {});
      }),
      listen('kite:window-resumed', () => {
        markWindowResumed();
      }),
      listen<QuitSummary>('kite:quit-guard-requested', (e) => {
        if (e.payload) setQuitSummary(e.payload);
      }),
      listen<LaunchIntent>('kite:launch-intent', (e) => {
        if (e.payload) onLaunchIntent?.(e.payload);
      }),
    ])
      .then((bindings) => {
        if (cancelled) bindings.forEach((fn) => fn());
        else unlisteners.push(...bindings);
      })
      .catch((err) => { console.warn('[AppLifecycleBridge] event listener failed:', err); });

    return () => {
      cancelled = true;
      unlisteners.forEach((fn) => fn());
    };
  }, [onLaunchIntent]);

  const handleDismissCrash = async () => {
    setCrashReport(null);
    if (isTauriEnvironment()) {
      await appLifecycleCrashReportDismiss().catch((err) => {
        console.warn('[AppLifecycleBridge] crash report dismiss failed:', err);
      });
    }
  };

  const handleHideToTray = async () => {
    setQuitBusy(true);
    try {
      await appLifecycleHideToTray();
      setQuitSummary(null);
    } finally {
      setQuitBusy(false);
    }
  };

  const handleConfirmQuit = async () => {
    setQuitBusy(true);
    try {
      await appLifecycleRequestQuit({ force: true });
      setQuitSummary(null);
    } finally {
      setQuitBusy(false);
    }
  };

  return (
    <>
      <CrashRecoveryBanner report={crashReport} onDismiss={() => void handleDismissCrash()} />
      <QuitGuardDialog
        busy={quitBusy}
        onCancel={() => setQuitSummary(null)}
        onConfirmQuit={() => void handleConfirmQuit()}
        onHideToTray={() => void handleHideToTray()}
        open={quitSummary !== null}
        summary={quitSummary}
      />
      <UndoCloseToast
        entry={latestToast}
        onDismiss={dismissUndoToast}
        onReopen={handleReopen}
      />
    </>
  );
};
