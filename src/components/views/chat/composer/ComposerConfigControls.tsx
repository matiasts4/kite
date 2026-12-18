import React from 'react';
import { ModelPickerPopover } from './ModelPickerPopover';
import { PermissionPickerPopover } from './PermissionPickerPopover';
import { ConnectionPickerPopover } from './ConnectionPickerPopover';
import { ComposerControlSeparator } from './ComposerControl';
import { ControlReason } from './ControlReason';
import {
  AUTOMATIC_MODEL_ID,
  type ChatMode,
  type ChatProvider,
  type OrchestratorSelection,
} from '../types';
import type { DriverDeclaration } from '../../../../lib/session/types';
import type { ConnectionCandidate } from '../connectionBinding';
import { isControlDeclared, isProviderDeclared, undeclaredReason } from '../../../../lib/session/declaration';
import { type CatalogEmptyKind } from '../catalogEmptyState';
import { useMessages } from '../../../../lib/i18n/react';
import {
  chatComposerToolsMessages,
  type ChatComposerToolsKey,
} from '../../../../lib/i18n/messages/chatComposerTools';
import type { MessageParams } from '../../../../lib/i18n/core';

export interface ComposerConfigControlsProps {
  threadProvider: ChatProvider;
  threadModel: string | null;
  threadEffort?: string | null;
  threadOrchestrator?: OrchestratorSelection | null;
  threadAgent?: string | null;
  threadPlan?: boolean;
  threadMode: ChatMode;
  threadConnectionId?: string | null;
  declaration: DriverDeclaration;
  running: boolean;
  catalogState?: CatalogEmptyKind | null;
  connectionCandidates: ConnectionCandidate[];
  ensureDynamicModels?: (provider: ChatProvider) => void;
  isRefreshingModels?: boolean;
  onRefreshModels?: (provider: ChatProvider) => void;
  onUpdateConfig: (patch: {
    provider?: ChatProvider;
    mode?: ChatMode;
    model?: string | null;
    effort?: string | null;
    orchestrator?: OrchestratorSelection | null;
    plan?: boolean;
    agent?: string | null;
    connectionId?: string | null;
  }) => void;
  onSelectConnection?: (connectionId: string) => void;
}

function localizeCatalogEmpty(
  kind: CatalogEmptyKind,
  t: (key: ChatComposerToolsKey, params?: MessageParams) => string,
  provider: string,
): string {
  if (kind === 'missing-binary') return t('catalogMissingBinaryMsg');
  if (kind === 'too-old') {
    const label = provider.trim() || t('catalogTooOldDefaultProvider');
    return t('catalogTooOldGeneric', { provider: label });
  }
  if (kind === 'signed-out') return t('catalogSignedOutMsg');
  if (kind === 'loading') return t('catalogLoadingMsg');
  return t('catalogEmptyMsg');
}

export const ComposerConfigControls: React.FC<ComposerConfigControlsProps> = ({
  threadProvider,
  threadModel,
  threadEffort,
  threadOrchestrator = null,
  threadMode,
  threadConnectionId,
  declaration,
  running: _running,
  catalogState = null,
  connectionCandidates,
  ensureDynamicModels,
  isRefreshingModels = false,
  onRefreshModels,
  onUpdateConfig,
  onSelectConnection,
}) => {
  const { t } = useMessages(chatComposerToolsMessages);
  const providerDeclared = isProviderDeclared(declaration, threadProvider);
  const providerReason = providerDeclared ? null : undeclaredReason(declaration, 'provider');

  const declaredModels = declaration.models ?? [];
  const liveModels = declaredModels.filter((model) => model.id !== AUTOMATIC_MODEL_ID);
  const modelReason =
    liveModels.length > 0
      ? null
      : catalogState
        ? localizeCatalogEmpty(catalogState, t, threadProvider)
        : undeclaredReason(declaration, 'model');

  const effortDeclared = isControlDeclared(declaration.effort);
  const effortReason = effortDeclared ? null : undeclaredReason(declaration, 'effort');

  const permissions = declaration.permission ?? [];
  const permissionDeclared = isControlDeclared(declaration.permission);
  const permissionReason = permissionDeclared ? null : undeclaredReason(declaration, 'permission');

  return (
    <div className="kite-composer-footer-left">
      {/* Unified Model, Provider & Thinking (including Orchestrator Planner/Executor) */}
      <ModelPickerPopover
        provider={threadProvider}
        model={threadModel}
        effort={threadEffort}
        effortDeclared={effortDeclared}
        effortReason={effortReason}
        orchestrator={threadOrchestrator}
        declaration={declaration}
        modelReason={modelReason}
        catalogState={catalogState}
        ensureDynamicModels={ensureDynamicModels}
        isRefreshingModels={isRefreshingModels}
        onRefreshModels={onRefreshModels}
        onSelectModel={(modelId, targetProv) => {
          if (targetProv && targetProv !== threadProvider) {
            onUpdateConfig({ provider: targetProv, model: modelId });
          } else {
            onUpdateConfig({ model: modelId });
          }
        }}
        onSelectProvider={(provider) => onUpdateConfig({ provider })}
        onChangeEffort={(effortId) => onUpdateConfig({ effort: effortId })}
        onChangeOrchestrator={(orchestrator) => onUpdateConfig({ orchestrator })}
      />
      {modelReason && <ControlReason reason={modelReason} />}
      {providerReason && <ControlReason reason={providerReason} />}

      <ComposerControlSeparator />

      {/* Runtime / Permission Mode Popover */}
      <PermissionPickerPopover
        threadMode={threadMode}
        permissions={permissions}
        permissionDeclared={permissionDeclared}
        permissionReason={permissionReason}
        onSelectPermission={(mode) =>
          onUpdateConfig({
            mode,
            plan: mode === 'readOnly',
            ...(mode === 'readOnly' ? {} : { agent: null }),
          })
        }
      />

      {/* Connection Selector (when multiple accounts verified the spawn endpoint) */}
      {connectionCandidates.length > 1 && onSelectConnection && (
        <>
          <ComposerControlSeparator />
          <ConnectionPickerPopover
            threadConnectionId={threadConnectionId ?? null}
            candidates={connectionCandidates}
            onSelectConnection={onSelectConnection}
          />
        </>
      )}
    </div>
  );
};
