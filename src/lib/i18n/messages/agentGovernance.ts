import { defineMessages } from '../core';

export const agentGovernanceMessages = defineMessages({
  en: {
    // Shared relative time & actions
    timeJustNow: 'Just now',
    timeMinutesAgo: '{count}m ago',
    timeHoursAgo: '{count}h ago',
    timeDaysAgo: '{count}d ago',
    retry: 'Retry',
    dismiss: 'Dismiss',
    refresh: 'Refresh',
    loading: 'Loading...',

    // PendingWritesQueuePanel chrome
    pendingWritesAria: 'Pending write approvals',
    pendingWritesTitle: 'Pending Approvals',
    pendingWritesTitleFull: 'Pending Write Approvals',
    pendingCountOne: '1 pending',
    pendingCountMany: '{count} pending',
    pendingListAria: 'Pending write proposals',
    approveAll: 'Approve all',
    rejectAll: 'Reject all',
    refreshPendingAria: 'Refresh pending write approvals',
    approve: 'Approve',
    reject: 'Reject',
    working: 'Applying...',
    approveTargetAria: 'Approve {target}',
    rejectTargetAria: 'Reject {target}',
    emptyPendingQueue: 'No pending agent configuration, memory, or skill changes awaiting approval.',
    viewDiff: 'View changes',
    hideDiff: 'Hide changes',
    diffPreviewAria: 'Diff preview for {target}',
    showFullContent: 'Show full content',
    hideFullContent: 'Hide full content',
    errLoadQueue: 'Could not load pending writes queue.',
    errApproveOne: 'Could not approve pending change.',
    errRejectOne: 'Could not reject pending change.',
    errBatchApprove: 'Could not approve all pending changes.',
    errBatchReject: 'Could not reject all pending changes.',

    // Target kinds & known target labels
    kindMemory: 'Memory',
    kindUser: 'User profile',
    kindTopic: 'Memory topic',
    kindSkill: 'Skill',
    kindBrief: 'Brief',
    kindSoul: 'SOUL.md',
    kindRoutine: 'Routine',
    kindConfig: 'Config',
    kindLearning: 'Learning',
    kindOrphan: 'Orphaned data',
    kindToolPrune: 'Tool pruning',
    targetToolPolicies: 'Tool policies',
    targetKnowledgePacks: 'Knowledge packs',
    targetBrief: 'Agent brief',
    targetConfig: 'Agent settings',

    // Origins & actions
    originAgentDoctor: 'Diagnostics',
    originTemplateUpgrade: 'Template update',
    originAgent: 'Agent',
    originLearningCurator: 'Learning curator',
    originUser: 'User',
    originStarter: 'Starter',
    originTemplate: 'Template',
    actionPatch: 'Patch',
    actionReplace: 'Replace',
    actionAppend: 'Append',
    actionWrite: 'Write',
    actionCreate: 'Create',

    // Localized pending write summaries
    summaryAlignToolPolicies: 'Align tool policies ({families}) with brief restrictions',
    summaryRepointKnowledgePackOne: 'Re-point 1 knowledge pack to authorized workspace',
    summaryRepointKnowledgePacksMany: 'Re-point {count} knowledge packs to authorized workspace',
    summaryRepointCustomRoutine: 'Re-point routine "{name}" to authorized workspace',
    summaryUpgradeSkill: 'Update skill "{skillId}" to v{version}',
    summaryUpgradeSoul: 'Update SOUL.md from template "{templateId}" v{version}',
    summaryUpgradeBrief: 'Update agent brief from template "{templateId}" v{version}',
    summaryUpgradeRoutine: 'Update routine "{name}" from template "{templateId}" v{version}',
    summaryWriteMemoryTopic: 'Save memory topic "{slug}"',
    summaryAddMemoryNote: 'Add {target} note: {preview}',
    summaryPatchSkill: 'Update skill "{skillId}"',

    // Localized pending write reasons
    reasonBriefForbidsAllow: 'The agent brief restricts tools that are currently set to "allow".',
    reasonKnowledgePackRootMismatch:
      "The knowledge pack path does not match this agent's authorized workspaces.",
    reasonRoutineWorkspaceMismatch:
      "This routine's workspace does not match this agent's authorized places.",
    reasonTemplateUpdatedSkill:
      'Template "{templateId}" v{version} includes updates for bundled skill "{skillId}".',
    reasonTemplateUpdatedSoul:
      'Your customized SOUL.md was preserved; template "{templateId}" v{version} has updates.',
    reasonTemplateUpdatedBrief:
      'Your customized brief was preserved; template "{templateId}" v{version} has updates.',
    reasonTemplateUpdatedRoutine:
      'Template "{templateId}" v{version} updated routine "{routineId}".',
    reasonMemoryWriteApprovalEnabled:
      'Manual memory write approval is enabled for this agent.',
    reasonUserSkillOrLocked:
      'This skill is customized or locked and requires approval before applying changes.',

    // AgentReconcileBanner chrome
    reconcileAria: 'Agent contract and reconciliation',
    reconcileTitle: 'Agent Reconciliation',
    reconcileContractBadge: 'Contract v{version}',
    reconcileStatusAligned: 'Aligned',
    reconcileStatusReady: 'Ready',
    reconcileAttentionOne: '1 item needs attention',
    reconcileAttentionMany: '{count} items need attention',
    reconcileStagedOne: '1 staged for review',
    reconcileStagedMany: '{count} staged for review',
    reconcileChecksRemainingOne: '1 check remaining',
    reconcileChecksRemainingMany: '{count} checks remaining',
    reconcileChecksOne: '1 finding',
    reconcileChecksMany: '{count} findings',
    reconcileCleanOrphans: 'Clean orphaned data',
    reconcileCheckUpdates: 'Check updates',
    reconcileChecking: 'Checking...',
    reconcileRun: 'Reconcile agents',
    reconcileRunning: 'Reconciling...',
    reconcileDetails: 'Details',
    reconcileHideDetails: 'Hide details',
    reconcileDetailsAria: 'Reconciliation details',
    reconcileStatChecked: '{count} checked',
    reconcileStatAutoApplied: '{count} auto-applied',
    reconcileStatStaged: '{count} staged',
    reconcileStatPurged: '{count} purged',
    reconcileStatOrphansFoundOne: '1 orphan found',
    reconcileStatOrphansFoundMany: '{count} orphans found',
    reconcileStatOrphansCleanedOne: '1 orphan cleaned',
    reconcileStatOrphansCleanedMany: '{count} orphans cleaned',
    reconcileBackupLabel: 'Backup: {path}',
    reconcileDoctorSectionTitle: 'Diagnostics ({count})',
    reconcileDoctorEmpty: 'No diagnostic issues detected.',
    reconcileDoctorListAria: 'Agent diagnostics findings',
    reconcileActionsSectionTitle: 'Reconciliation actions ({count})',
    reconcileActionsEmpty: 'No pending or applied template actions.',
    reconcileActionsListAria: 'Reconciliation actions',
    reconcileAutoFixable: 'Auto-fixable',
    reconcileErrUnexpectedPayload: 'Unexpected reconciliation report payload.',
    reconcileErrCheck: 'Could not check agent reconciliation updates.',
    reconcileErrRun: 'Could not reconcile agents.',

    // Doctor severities & lanes
    severityError: 'Error',
    severityWarning: 'Warning',
    severityInfo: 'Info',
    laneAutoApplied: 'Auto-applied',
    laneStaged: 'Staged for review',

    // Doctor finding codes
    doctorCodeKnowledgePackRootMismatch: 'Knowledge pack path mismatch',
    doctorCodeBriefPolicyContradiction: 'Brief vs. tool policy conflict',
    doctorCodeLegacyOddLearningBloat: 'Legacy ODD learning entries',
    doctorCodeStaleSkillDescription: 'Skill metadata warning',
    doctorCodeStaleRoutineContract: 'Outdated routine schema',
    doctorCodeRoutineWorkspaceMismatch: 'Routine workspace mismatch',
    doctorCodeStaleWorkspaceLearningCache: 'Legacy workspace cache',
    doctorCodeOrphanedAgentDir: 'Orphaned agent directory',
    doctorCodeOrphanedRoutine: 'Orphaned routine',
    doctorCodeToolPruneTrackedCodex: 'Tracked tool-prune markers',
    doctorCodeToolPruneProtected: 'Protected tool pruned',
    doctorCodeToolPruneOrphaned: 'Orphaned tool-prune record',

    // Doctor finding messages
    doctorMsgLegacyOddBloat:
      '{count} legacy ODD learning entries remain in learned.json (replaced by pull-only Project Memory).',
    doctorMsgKnowledgePackMismatch:
      'Enabled knowledge pack roots point outside authorized places: {packs}.',
    doctorMsgBriefPolicyContradiction:
      'The agent brief restricts {families} while tool policies still allow them.',
    doctorMsgStaleSkillDescription:
      'Skill "{skillId}" exceeds the 80-character index limit or triggered skill guard warnings.',
    doctorMsgStaleRoutineContract: 'Routine "{name}" needs schema updates ({details}).',
    doctorMsgRoutineWorkspaceMismatch:
      'Routine "{name}" targets workspace "{current}" instead of authorized place "{target}".',
    doctorMsgStaleWorkspaceCache:
      'Legacy workspace learning cache directory "{dir}" is still present on disk.',
    doctorMsgOrphanedAgentDir:
      'Orphaned agent directory "{name}" does not match any active agent.',
    doctorMsgOrphanedRoutine:
      'Orphaned routine "{name}" ({routineId}) references missing agent "{agentId}".',
    doctorMsgToolPruneTrackedCodex:
      'Git-tracked `.codex/config.toml` in "{path}" contains `# kite-tool-prune:` tags; remove them manually or run `kite ctx toolprune restore`.',
    doctorMsgToolPruneProtected:
      'Protected tool "{tool}" was marked pruned in "{path}" (scope "{scope}", role "{role}").',
    doctorMsgToolPruneOrphaned:
      'Orphaned tool-prune record "{tool}" in "{path}" is missing from the host config on disk.',

    // Reconcile action summaries
    actionSummaryInferredTemplate: 'Inferred template provenance "{templateId}"',
    actionSummaryPurgedOdd: 'Purged {count} legacy ODD learning entries',
    actionSummaryStagedSkill: 'Staged skill "{skillId}" upgrade to v{version} for review',
    actionSummaryStagedSoul: 'Staged SOUL.md upgrade from "{templateId}" v{version} for review',
    actionSummaryStagedBrief: 'Staged brief upgrade from "{templateId}" v{version} for review',
    actionSummaryStagedRoutine: 'Staged routine "{name}" upgrade for review',
    actionSummaryStagedKnowledgePacks:
      'Staged knowledge pack path alignment for "{agentName}"',
    actionSummaryStagedToolPolicies:
      'Staged tool policy alignment for "{agentName}"',
    actionSummaryStagedRoutineWorkspace:
      'Staged workspace alignment for custom routine "{name}"',
    actionSummaryAutoUpgradedBrief: 'Auto-updated brief to "{templateId}" v{version}',
    actionSummaryInitSoul: 'Initialized SOUL.md from template "{templateId}" v{version}',
    actionSummaryPopulatedSoul: 'Populated empty SOUL.md from "{templateId}" v{version}',
    actionSummaryRemovedStaleCache: 'Removed legacy cache directory "{dir}"',
    actionSummaryRemovedOrphanDir: 'Removed orphaned agent directory "{name}"',
    actionSummaryRemovedOrphanRoutine: 'Removed orphaned routine "{name}"',
    actionSummaryRestoredProtectedTool: 'Restored protected tool "{tool}" from "{path}"',
    actionSummaryReconciledOrphanPrune: 'Reconciled orphaned tool-prune record "{tool}" for "{path}"',
  },
  es: {
    // Shared relative time & actions
    timeJustNow: 'Ahora mismo',
    timeMinutesAgo: 'Hace {count} min',
    timeHoursAgo: 'Hace {count} h',
    timeDaysAgo: 'Hace {count} d',
    retry: 'Reintentar',
    dismiss: 'Descartar',
    refresh: 'Actualizar',
    loading: 'Cargando...',

    // PendingWritesQueuePanel chrome
    pendingWritesAria: 'Cambios pendientes de aprobación',
    pendingWritesTitle: 'Cambios pendientes',
    pendingWritesTitleFull: 'Cambios pendientes de aprobación',
    pendingCountOne: '1 pendiente',
    pendingCountMany: '{count} pendientes',
    pendingListAria: 'Propuestas de cambio pendientes',
    approveAll: 'Aprobar todo',
    rejectAll: 'Rechazar todo',
    refreshPendingAria: 'Actualizar cambios pendientes',
    approve: 'Aprobar',
    reject: 'Rechazar',
    working: 'Aplicando...',
    approveTargetAria: 'Aprobar {target}',
    rejectTargetAria: 'Rechazar {target}',
    emptyPendingQueue:
      'No hay cambios de configuración, memoria o habilidades pendientes de aprobación.',
    viewDiff: 'Ver cambios',
    hideDiff: 'Ocultar cambios',
    diffPreviewAria: 'Vista previa de cambios para {target}',
    showFullContent: 'Ver contenido completo',
    hideFullContent: 'Ocultar contenido completo',
    errLoadQueue: 'No se pudo cargar la cola de cambios pendientes.',
    errApproveOne: 'No se pudo aprobar el cambio pendiente.',
    errRejectOne: 'No se pudo rechazar el cambio pendiente.',
    errBatchApprove: 'No se pudieron aprobar todos los cambios pendientes.',
    errBatchReject: 'No se pudieron rechazar todos los cambios pendientes.',

    // Target kinds & known target labels
    kindMemory: 'Memoria',
    kindUser: 'Perfil de usuario',
    kindTopic: 'Tema de memoria',
    kindSkill: 'Habilidad',
    kindBrief: 'Instrucciones',
    kindSoul: 'SOUL.md',
    kindRoutine: 'Rutina',
    kindConfig: 'Configuración',
    kindLearning: 'Aprendizaje',
    kindOrphan: 'Datos huérfanos',
    kindToolPrune: 'Poda de herramientas',
    targetToolPolicies: 'Políticas de herramientas',
    targetKnowledgePacks: 'Paquetes de conocimiento',
    targetBrief: 'Instrucciones del agente',
    targetConfig: 'Ajustes del agente',

    // Origins & actions
    originAgentDoctor: 'Diagnóstico',
    originTemplateUpgrade: 'Actualización de plantilla',
    originAgent: 'Agente',
    originLearningCurator: 'Curador de aprendizaje',
    originUser: 'Usuario',
    originStarter: 'Inicial',
    originTemplate: 'Plantilla',
    actionPatch: 'Ajuste',
    actionReplace: 'Reemplazo',
    actionAppend: 'Agregar',
    actionWrite: 'Escritura',
    actionCreate: 'Creación',

    // Localized pending write summaries
    summaryAlignToolPolicies:
      'Alinear políticas de herramientas ({families}) con las restricciones del agente',
    summaryRepointKnowledgePackOne:
      'Reapuntar 1 paquete de conocimiento al espacio de trabajo autorizado',
    summaryRepointKnowledgePacksMany:
      'Reapuntar {count} paquetes de conocimiento al espacio de trabajo autorizado',
    summaryRepointCustomRoutine:
      'Reapuntar la rutina «{name}» al espacio de trabajo autorizado',
    summaryUpgradeSkill: 'Actualizar la habilidad «{skillId}» a v{version}',
    summaryUpgradeSoul: 'Actualizar SOUL.md desde la plantilla «{templateId}» v{version}',
    summaryUpgradeBrief: 'Actualizar instrucciones desde la plantilla «{templateId}» v{version}',
    summaryUpgradeRoutine:
      'Actualizar la rutina «{name}» desde la plantilla «{templateId}» v{version}',
    summaryWriteMemoryTopic: 'Guardar tema de memoria «{slug}»',
    summaryAddMemoryNote: 'Agregar nota en {target}: {preview}',
    summaryPatchSkill: 'Actualizar la habilidad «{skillId}»',

    // Localized pending write reasons
    reasonBriefForbidsAllow:
      'Las instrucciones del agente restringen herramientas que actualmente tienen permiso «allow».',
    reasonKnowledgePackRootMismatch:
      'La ruta del paquete de conocimiento no coincide con los espacios de trabajo autorizados del agente.',
    reasonRoutineWorkspaceMismatch:
      'El espacio de trabajo de esta rutina no coincide con los lugares autorizados del agente.',
    reasonTemplateUpdatedSkill:
      'La plantilla «{templateId}» v{version} incluye mejoras para la habilidad «{skillId}».',
    reasonTemplateUpdatedSoul:
      'Se conservó tu SOUL.md personalizado; la plantilla «{templateId}» v{version} tiene actualizaciones.',
    reasonTemplateUpdatedBrief:
      'Se conservaron tus instrucciones personalizadas; la plantilla «{templateId}» v{version} tiene actualizaciones.',
    reasonTemplateUpdatedRoutine:
      'La plantilla «{templateId}» v{version} actualizó la rutina «{routineId}».',
    reasonMemoryWriteApprovalEnabled:
      'La aprobación manual de escritura en memoria está activada para este agente.',
    reasonUserSkillOrLocked:
      'Esta habilidad está personalizada o bloqueada y requiere tu aprobación antes de aplicarse.',

    // AgentReconcileBanner chrome
    reconcileAria: 'Contrato y reconciliación de agentes',
    reconcileTitle: 'Reconciliación de agentes',
    reconcileContractBadge: 'Contrato v{version}',
    reconcileStatusAligned: 'Al día',
    reconcileStatusReady: 'Listo',
    reconcileAttentionOne: '1 elemento requiere atención',
    reconcileAttentionMany: '{count} elementos requieren atención',
    reconcileStagedOne: '1 cambio en revisión',
    reconcileStagedMany: '{count} cambios en revisión',
    reconcileChecksRemainingOne: '1 hallazgo pendiente',
    reconcileChecksRemainingMany: '{count} hallazgos pendientes',
    reconcileChecksOne: '1 hallazgo',
    reconcileChecksMany: '{count} hallazgos',
    reconcileCleanOrphans: 'Limpiar datos huérfanos',
    reconcileCheckUpdates: 'Buscar actualizaciones',
    reconcileChecking: 'Verificando...',
    reconcileRun: 'Reconciliar agentes',
    reconcileRunning: 'Reconciliando...',
    reconcileDetails: 'Detalles',
    reconcileHideDetails: 'Ocultar detalles',
    reconcileDetailsAria: 'Detalles de reconciliación',
    reconcileStatChecked: '{count} revisados',
    reconcileStatAutoApplied: '{count} aplicados automáticamente',
    reconcileStatStaged: '{count} en revisión',
    reconcileStatPurged: '{count} depurados',
    reconcileStatOrphansFoundOne: '1 elemento huérfano detectado',
    reconcileStatOrphansFoundMany: '{count} elementos huérfanos detectados',
    reconcileStatOrphansCleanedOne: '1 elemento huérfano limpiado',
    reconcileStatOrphansCleanedMany: '{count} elementos huérfanos limpiados',
    reconcileBackupLabel: 'Respaldo: {path}',
    reconcileDoctorSectionTitle: 'Diagnóstico ({count})',
    reconcileDoctorEmpty: 'No se detectaron problemas de diagnóstico.',
    reconcileDoctorListAria: 'Hallazgos de diagnóstico de agentes',
    reconcileActionsSectionTitle: 'Acciones de reconciliación ({count})',
    reconcileActionsEmpty: 'No hay acciones de plantilla pendientes ni aplicadas.',
    reconcileActionsListAria: 'Acciones de reconciliación',
    reconcileAutoFixable: 'Autocorregible',
    reconcileErrUnexpectedPayload: 'Respuesta inesperada del reporte de reconciliación.',
    reconcileErrCheck: 'No se pudieron verificar las actualizaciones de reconciliación.',
    reconcileErrRun: 'No se pudieron reconciliar los agentes.',

    // Doctor severities & lanes
    severityError: 'Error',
    severityWarning: 'Aviso',
    severityInfo: 'Info',
    laneAutoApplied: 'Aplicado automáticamente',
    laneStaged: 'En revisión',

    // Doctor finding codes
    doctorCodeKnowledgePackRootMismatch: 'Ruta de paquete desalineada',
    doctorCodeBriefPolicyContradiction: 'Conflicto entre brief y políticas',
    doctorCodeLegacyOddLearningBloat: 'Aprendizajes ODD heredados',
    doctorCodeStaleSkillDescription: 'Aviso en metadatos de habilidad',
    doctorCodeStaleRoutineContract: 'Esquema de rutina desactualizado',
    doctorCodeRoutineWorkspaceMismatch: 'Espacio de trabajo de rutina desalineado',
    doctorCodeStaleWorkspaceLearningCache: 'Caché heredada del espacio de trabajo',
    doctorCodeOrphanedAgentDir: 'Carpeta de agente huérfana',
    doctorCodeOrphanedRoutine: 'Rutina huérfana',
    doctorCodeToolPruneTrackedCodex: 'Etiquetas de poda rastreadas en Git',
    doctorCodeToolPruneProtected: 'Herramienta protegida podada',
    doctorCodeToolPruneOrphaned: 'Registro de poda huérfano',

    // Doctor finding messages
    doctorMsgLegacyOddBloat:
      'Quedan {count} entradas ODD heredadas en learned.json (reemplazadas por Memoria de proyecto bajo demanda).',
    doctorMsgKnowledgePackMismatch:
      'Hay paquetes de conocimiento habilitados apuntando fuera de los lugares autorizados: {packs}.',
    doctorMsgBriefPolicyContradiction:
      'Las instrucciones del agente restringen {families}, pero las políticas de herramientas todavía los permiten.',
    doctorMsgStaleSkillDescription:
      'La habilidad «{skillId}» supera el límite de 80 caracteres del índice o activó alertas de validación.',
    doctorMsgStaleRoutineContract:
      'La rutina «{name}» requiere actualizar su esquema ({details}).',
    doctorMsgRoutineWorkspaceMismatch:
      'La rutina «{name}» apunta al espacio «{current}» en lugar del lugar autorizado «{target}».',
    doctorMsgStaleWorkspaceCache:
      'La carpeta de caché heredada «{dir}» todavía existe en disco.',
    doctorMsgOrphanedAgentDir:
      'La carpeta de agente huérfana «{name}» no corresponde a ningún agente activo.',
    doctorMsgOrphanedRoutine:
      'La rutina huérfana «{name}» ({routineId}) hace referencia a un agente inexistente («{agentId}»).',
    doctorMsgToolPruneTrackedCodex:
      'El archivo `.codex/config.toml` rastreado por Git en «{path}» contiene etiquetas `# kite-tool-prune:`; retíralas manualmente o ejecuta `kite ctx toolprune restore`.',
    doctorMsgToolPruneProtected:
      'La herramienta protegida «{tool}» fue marcada como podada en «{path}» (ámbito «{scope}», rol «{role}»).',
    doctorMsgToolPruneOrphaned:
      'El registro de poda huérfano «{tool}» en «{path}» ya no figura en la configuración local.',

    // Reconcile action summaries
    actionSummaryInferredTemplate: 'Plantilla de origen inferida: «{templateId}»',
    actionSummaryPurgedOdd: 'Se depuraron {count} entradas ODD heredadas',
    actionSummaryStagedSkill:
      'Se envió a revisión la actualización de la habilidad «{skillId}» a v{version}',
    actionSummaryStagedSoul:
      'Se envió a revisión la actualización de SOUL.md desde «{templateId}» v{version}',
    actionSummaryStagedBrief:
      'Se envió a revisión la actualización de instrucciones desde «{templateId}» v{version}',
    actionSummaryStagedRoutine:
      'Se envió a revisión la actualización de la rutina «{name}»',
    actionSummaryStagedKnowledgePacks:
      'Se envió a revisión la alineación de paquetes de conocimiento para «{agentName}»',
    actionSummaryStagedToolPolicies:
      'Se envió a revisión la alineación de políticas de herramientas para «{agentName}»',
    actionSummaryStagedRoutineWorkspace:
      'Se envió a revisión la alineación del espacio de trabajo para la rutina «{name}»',
    actionSummaryAutoUpgradedBrief:
      'Instrucciones actualizadas automáticamente a «{templateId}» v{version}',
    actionSummaryInitSoul: 'SOUL.md inicializado desde la plantilla «{templateId}» v{version}',
    actionSummaryPopulatedSoul: 'SOUL.md vacío completado desde «{templateId}» v{version}',
    actionSummaryRemovedStaleCache: 'Se eliminó la carpeta de caché heredada «{dir}»',
    actionSummaryRemovedOrphanDir: 'Se eliminó la carpeta de agente huérfana «{name}»',
    actionSummaryRemovedOrphanRoutine: 'Se eliminó la rutina huérfana «{name}»',
    actionSummaryRestoredProtectedTool:
      'Se restauró la herramienta protegida «{tool}» desde «{path}»',
    actionSummaryReconciledOrphanPrune:
      'Se reconcilió el registro de poda huérfano «{tool}» para «{path}»',
  },
});

export type AgentGovernanceMessageKey = keyof typeof agentGovernanceMessages.en;
