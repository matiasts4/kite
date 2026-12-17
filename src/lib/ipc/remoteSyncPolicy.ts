import { invokeFlatCommand } from './core';

export interface RemoteSyncPolicy {
  remoteControlEnabled: boolean;
  autoConnectRemoteNodes: boolean;
  backgroundContextSync: boolean;
  backgroundMemorySync: boolean;
  migratedFromExisting: boolean;
}

export type UpdateRemoteSyncPolicyArgs = Partial<
  Omit<RemoteSyncPolicy, 'migratedFromExisting'>
>;

export async function remoteSyncPolicyGet(): Promise<RemoteSyncPolicy> {
  return invokeFlatCommand<RemoteSyncPolicy>('remote_sync_policy_get');
}

export async function remoteSyncPolicySet(
  args: UpdateRemoteSyncPolicyArgs
): Promise<RemoteSyncPolicy> {
  return invokeFlatCommand<RemoteSyncPolicy>(
    'remote_sync_policy_set',
    args as Record<string, unknown>
  );
}
