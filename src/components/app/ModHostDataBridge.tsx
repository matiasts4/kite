import React, { useEffect, useState } from 'react';
import { isTauriEnvironment } from '../../lib/ipc';
import { subscribeLiveChatRuns } from '../../lib/liveChatRunsStore';
import {
  useModHostDataPublisher,
  type UseModHostDataPublisherParams,
} from './useModHostDataPublisher';

export type ModHostDataBridgeProps = Omit<
  UseModHostDataPublisherParams,
  'statusRunningCount' | 'statusNeedsYouCount'
> & {
  railRunningCount: number;
  railNeedsYouCount: number;
};

/**
 * Headless leaf component that publishes ModHost slices and subscribes to
 * high-churn live chat run counts without re-rendering `App`.
 */
export const ModHostDataBridge: React.FC<ModHostDataBridgeProps> = React.memo(
  ({ railRunningCount, railNeedsYouCount, ...publisherParams }) => {
    const [liveRunCounts, setLiveRunCounts] = useState<{
      runningCount: number;
      needsYouCount: number;
    }>({ runningCount: 0, needsYouCount: 0 });

    useEffect(() => {
      if (!isTauriEnvironment()) return undefined;
      return subscribeLiveChatRuns((runs) => {
        const runningCount = runs.filter((r) => r.status !== 'idle' && !r.isCompacting).length;
        const needsYouCount = runs.filter((r) => Boolean(r.needsYou)).length;
        setLiveRunCounts((prev) =>
          prev.runningCount === runningCount && prev.needsYouCount === needsYouCount
            ? prev
            : { runningCount, needsYouCount }
        );
      });
    }, []);

    useModHostDataPublisher({
      ...publisherParams,
      statusRunningCount: Math.max(railRunningCount, liveRunCounts.runningCount),
      statusNeedsYouCount: Math.max(railNeedsYouCount, liveRunCounts.needsYouCount),
    });

    return null;
  }
);
ModHostDataBridge.displayName = 'ModHostDataBridge';
