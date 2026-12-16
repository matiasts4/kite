import { defineMessages } from '../core';

export const harnessSettingsMessages = defineMessages({
  en: {
    sectionTitle: 'Kite Harness & External Hosts',
    sectionDesc:
      'Synchronize Kite Unified Memory MCP, budget-safe always-on rules, and fail-open lifecycle hooks across local coding-agent hosts with atomic backups.',
    refreshButton: 'Refresh',
    refreshingButton: 'Refreshing…',
    dismissButton: 'Dismiss',
    closeButton: 'Close',
    cancelButton: 'Cancel',

    // Doctor summary
    doctorHealthyBadge: 'Healthy',
    doctorWarnBadge: 'Needs Attention',
    doctorFailBadge: 'Issues Found',
    doctorSummaryTitle: 'Harness Diagnostics',
    doctorDetectedHostsCount: '{count} of 8 hosts detected',
    doctorChecksToggleShow: 'Show checks ({count})',
    doctorChecksToggleHide: 'Hide checks',
    doctorLoading: 'Checking host configurations…',
    doctorLoadError: 'Could not load harness status.',
    doctorNoChecks: 'No diagnostic checks available yet.',

    // Host matrix
    hostMatrixTitle: 'Connected Host Matrix',
    hostMatrixDesc:
      'Detected coding-agent hosts, active Kite Unified Memory MCP wiring, and per-host always-on rule token budgets (24 KB warning cap).',
    statusConnected: 'Connected',
    statusNeedsSync: 'Needs Sync',
    statusSplitBrain: 'Split-Brain',
    statusNotDetected: 'Not Detected',
    mcpWiredLabel: 'kite-memory MCP',
    mcpMissingLabel: 'MCP pending',
    ruleBudgetLabel: 'Always-on rules',
    ruleBudgetSummary: '{kb} KB / {capKb} KB (~{tokens} tok)',
    ruleBudgetHealthy: 'Within budget',
    ruleBudgetWarning: 'Near cap',
    ruleBudgetOver: 'Over budget',
    ruleBudgetNoData: 'Not configured',

    // Profile & actions
    profileTitle: 'Environment Profile',
    profileDesc:
      'Align Kite context economy and host harness defaults for your current workflow.',
    profileEconomic: 'Economic',
    profileBalanced: 'Balanced',
    profileDeepAudit: 'Deep Audit',
    profileUpdatedNotice: 'Environment profile updated to {profile}.',
    profileUpdateError: 'Could not update environment profile.',

    guardrailsTitle: 'Permission Guardrails',
    guardrailsDesc:
      'Include sensitive-path deny rules (.env files, SSH keys, and private keys) when syncing host configs.',

    actionsTitle: 'Declarative Sync & Snapshots',
    actionsDesc:
      'Preview exact file diffs before applying changes. Every write creates an atomic rollback snapshot.',
    previewPlanButton: 'Preview Plan',
    hidePlanButton: 'Hide Plan',
    previewingPlanButton: 'Planning…',
    syncAllButton: 'Sync All Hosts',
    syncingAllButton: 'Syncing…',
    backupsButton: 'Backups & Rollback',
    backupsCountButton: 'Backups & Rollback ({count})',

    // Plan diff preview
    planPreviewTitle: 'Planned Changes Preview',
    planPreviewSummary:
      '{create} create · {update} update · {disable} disable · {skip} unchanged',
    planPreviewNoChanges: 'All detected hosts already match the desired harness configuration.',
    planPreviewDiffShow: 'Diff',
    planPreviewDiffHide: 'Hide diff',
    planActionCreate: 'Create',
    planActionUpdate: 'Update',
    planActionDisable: 'Disable',
    planActionSkip: 'Skip',
    planError: 'Could not build harness preview plan.',

    // Sync feedback
    syncSuccessNotice:
      'Synced {applied} file(s) across hosts. Atomic backup created: {backupId}',
    syncNoChangesNotice: 'All detected hosts are already up to date. No files were modified.',
    syncError: 'Failed to sync host harness configurations.',

    // External Memory Cutover
    cutoverTitle: 'External Memory Cutover',
    cutoverDesc:
      'Import observations, sessions, and relations from an External SQLite Memory DB into Kite Unified Memory and disable duplicate Legacy External Memory MCP entries.',
    cutoverBackupNote:
      'An atomic backup is taken automatically before any host config is modified, so cutover is fully reversible.',
    cutoverPreviewButton: 'Preview Cutover Plan',
    cutoverPreviewingButton: 'Inspecting…',
    cutoverExecuteButton: 'Migrate & Unify (Reversible)',
    cutoverExecutingButton: 'Migrating…',
    cutoverDbFoundTitle: 'External SQLite Memory DB Detected',
    cutoverDbMissingTitle: 'No External SQLite Memory DB Found',
    cutoverDbMissingDesc:
      'No legacy external memory database was found at the default path. You can still review host MCP entries below.',
    cutoverStatProjects: 'Projects',
    cutoverStatObservations: 'Observations',
    cutoverStatSessions: 'Sessions',
    cutoverStatRelations: 'Relations',
    cutoverPlannedHostActions: '{count} host config change(s) queued to disable legacy entries and wire Kite Unified Memory.',
    cutoverSuccessNotice:
      'Migrated {observations} observation(s) across {projects} project(s) into Kite Unified Memory. Backup: {backupId}',
    cutoverPreflightError: 'Could not inspect External SQLite Memory DB.',
    cutoverExecuteError: 'Could not complete external memory cutover.',

    // Backup & Rollback Drawer
    drawerTitle: 'Harness Backups & Rollback',
    drawerDesc:
      'Restore exact prior host configuration files from any atomic snapshot taken before sync or cutover.',
    drawerEmptyTitle: 'No backups recorded yet',
    drawerEmptyDesc:
      'Snapshots appear here automatically whenever you run Sync All Hosts or External Memory Cutover.',
    drawerFilesCount: '{count} file(s)',
    drawerToggleFilesShow: 'Inspect files',
    drawerToggleFilesHide: 'Hide files',
    drawerRollbackButton: 'Rollback',
    drawerRollbackConfirmPrompt: 'Restore exact files from this snapshot?',
    drawerRollbackConfirmButton: 'Confirm Rollback',
    drawerRollingBackButton: 'Restoring…',
    drawerRollbackSuccessNotice:
      'Rolled back snapshot {backupId}: {restored} restored, {removed} removed.',
    drawerRollbackError: 'Could not roll back snapshot.',
  },
  es: {
    sectionTitle: 'Kite Harness y Hosts Externos',
    sectionDesc:
      'Sincroniza Kite Unified Memory MCP, reglas always-on dentro de presupuesto y hooks de ciclo de vida fail-open en hosts locales con backups atómicos.',
    refreshButton: 'Actualizar',
    refreshingButton: 'Actualizando…',
    dismissButton: 'Descartar',
    closeButton: 'Cerrar',
    cancelButton: 'Cancelar',

    // Doctor summary
    doctorHealthyBadge: 'Saludable',
    doctorWarnBadge: 'Requiere atención',
    doctorFailBadge: 'Con problemas',
    doctorSummaryTitle: 'Diagnóstico de Harness',
    doctorDetectedHostsCount: '{count} de 8 hosts detectados',
    doctorChecksToggleShow: 'Ver chequeos ({count})',
    doctorChecksToggleHide: 'Ocultar chequeos',
    doctorLoading: 'Verificando configuraciones de hosts…',
    doctorLoadError: 'No se pudo cargar el estado del harness.',
    doctorNoChecks: 'Todavía no hay chequeos diagnósticos disponibles.',

    // Host matrix
    hostMatrixTitle: 'Matriz de Hosts Conectados',
    hostMatrixDesc:
      'Hosts de agentes detectados, estado del MCP Kite Unified Memory y presupuesto de tokens de reglas always-on por host (tope de advertencia de 24 KB).',
    statusConnected: 'Conectado',
    statusNeedsSync: 'Requiere sync',
    statusSplitBrain: 'Split-Brain',
    statusNotDetected: 'No detectado',
    mcpWiredLabel: 'kite-memory MCP',
    mcpMissingLabel: 'MCP pendiente',
    ruleBudgetLabel: 'Reglas always-on',
    ruleBudgetSummary: '{kb} KB / {capKb} KB (~{tokens} tok)',
    ruleBudgetHealthy: 'En presupuesto',
    ruleBudgetWarning: 'Cerca del tope',
    ruleBudgetOver: 'Excedido',
    ruleBudgetNoData: 'Sin configurar',

    // Profile & actions
    profileTitle: 'Perfil de Entorno',
    profileDesc:
      'Alinea la economía de contexto de Kite y los valores por defecto del harness según tu flujo de trabajo.',
    profileEconomic: 'Económico',
    profileBalanced: 'Balanceado',
    profileDeepAudit: 'Auditoría Profunda',
    profileUpdatedNotice: 'Perfil de entorno actualizado a {profile}.',
    profileUpdateError: 'No se pudo actualizar el perfil de entorno.',

    guardrailsTitle: 'Guardrails de Permisos',
    guardrailsDesc:
      'Incluye reglas de bloqueo de rutas sensibles (archivos .env, claves SSH y claves privadas) al sincronizar configuraciones.',

    actionsTitle: 'Sincronización Declarativa y Snapshots',
    actionsDesc:
      'Previsualiza los diffs exactos antes de aplicar cambios. Cada escritura crea un snapshot atómico para rollback.',
    previewPlanButton: 'Previsualizar Plan',
    hidePlanButton: 'Ocultar Plan',
    previewingPlanButton: 'Calculando…',
    syncAllButton: 'Sincronizar Todos los Hosts',
    syncingAllButton: 'Sincronizando…',
    backupsButton: 'Backups y Rollback',
    backupsCountButton: 'Backups y Rollback ({count})',

    // Plan diff preview
    planPreviewTitle: 'Vista Previa de Cambios Planificados',
    planPreviewSummary:
      '{create} crear · {update} actualizar · {disable} desactivar · {skip} sin cambios',
    planPreviewNoChanges:
      'Todos los hosts detectados ya coinciden con la configuración deseada del harness.',
    planPreviewDiffShow: 'Diff',
    planPreviewDiffHide: 'Ocultar diff',
    planActionCreate: 'Crear',
    planActionUpdate: 'Actualizar',
    planActionDisable: 'Desactivar',
    planActionSkip: 'Omitir',
    planError: 'No se pudo generar la vista previa del plan.',

    // Sync feedback
    syncSuccessNotice:
      'Se sincronizaron {applied} archivo(s) en los hosts. Backup atómico creado: {backupId}',
    syncNoChangesNotice:
      'Todos los hosts detectados ya están actualizados. No se modificó ningún archivo.',
    syncError: 'No se pudieron sincronizar las configuraciones del harness.',

    // External Memory Cutover
    cutoverTitle: 'Migración de Memoria Externa',
    cutoverDesc:
      'Importa observaciones, sesiones y relaciones desde una Base de datos SQLite externa hacia Kite Unified Memory y desactiva entradas duplicadas de MCP de memoria externo heredado.',
    cutoverBackupNote:
      'Se toma un backup atómico automáticamente antes de modificar cualquier configuración de host, por lo que la migración es totalmente reversible.',
    cutoverPreviewButton: 'Previsualizar Plan de Migración',
    cutoverPreviewingButton: 'Inspeccionando…',
    cutoverExecuteButton: 'Migrar y Unificar (Reversible)',
    cutoverExecutingButton: 'Migrando…',
    cutoverDbFoundTitle: 'Base de datos SQLite externa detectada',
    cutoverDbMissingTitle: 'No se encontró Base de datos SQLite externa',
    cutoverDbMissingDesc:
      'No se detectó una base de memoria externa en la ruta por defecto. Aún puedes revisar las entradas MCP heredadas debajo.',
    cutoverStatProjects: 'Proyectos',
    cutoverStatObservations: 'Observaciones',
    cutoverStatSessions: 'Sesiones',
    cutoverStatRelations: 'Relaciones',
    cutoverPlannedHostActions:
      '{count} cambio(s) de configuración de hosts listos para desactivar entradas heredadas y conectar Kite Unified Memory.',
    cutoverSuccessNotice:
      'Se migraron {observations} observación(es) de {projects} proyecto(s) hacia Kite Unified Memory. Backup: {backupId}',
    cutoverPreflightError: 'No se pudo inspeccionar la Base de datos SQLite externa.',
    cutoverExecuteError: 'No se pudo completar la migración de memoria externa.',

    // Backup & Rollback Drawer
    drawerTitle: 'Backups y Rollback del Harness',
    drawerDesc:
      'Restaura los archivos exactos previos de configuración de hosts desde cualquier snapshot atómico creado antes de sincronizar o migrar.',
    drawerEmptyTitle: 'Todavía no hay backups registrados',
    drawerEmptyDesc:
      'Los snapshots aparecen aquí automáticamente cada vez que ejecutas Sincronizar Todos los Hosts o Migración de Memoria Externa.',
    drawerFilesCount: '{count} archivo(s)',
    drawerToggleFilesShow: 'Ver archivos',
    drawerToggleFilesHide: 'Ocultar archivos',
    drawerRollbackButton: 'Restaurar',
    drawerRollbackConfirmPrompt: '¿Restaurar los archivos exactos de este snapshot?',
    drawerRollbackConfirmButton: 'Confirmar Rollback',
    drawerRollingBackButton: 'Restaurando…',
    drawerRollbackSuccessNotice:
      'Snapshot {backupId} restaurado: {restored} restaurados, {removed} eliminados.',
    drawerRollbackError: 'No se pudo restaurar el snapshot.',
  },
});
