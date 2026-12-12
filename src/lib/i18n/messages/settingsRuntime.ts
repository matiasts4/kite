import { defineMessages } from '../core';
import { settingsRuntimeEn } from './settingsRuntime.en';
import { settingsRuntimeEs } from './settingsRuntime.es';

export const settingsRuntimeMessages = defineMessages({
  en: {
    ...settingsRuntimeEn,
    subagentsWorkspaceAutoCommitGroupTitle: 'Per-workspace routine local commit & merge',
    subagentsWorkspaceAutoCommitDesc:
      'Off by default. Opting in lets full-access routines commit and merge locally ONLY on non-protected feature branches. Protected branches (main/master), force-push, clean-room sanitizer, and git push remain strictly guarded.',
    subagentsWorkspaceAutoCommitEmpty:
      'No workspaces registered yet. Open or add a workspace to configure per-workspace routine git opt-ins.',
    subagentsWorkspaceAutoCommitEnabled: 'Enabled · feature branches only',
    subagentsWorkspaceAutoCommitDisabled: 'Off · asks before local commit/merge',
    subagentsWorkspaceAutoCommitToggleAria: 'Allow routine local commit and merge in {name}',
    subagentsWorkspaceAutoCommitSaveError: 'Could not update workspace routine commit policy.',
    subagentsWorkspaceUnavailableBadge: 'Unavailable',
    subagentsGateDiagnosticsTitle: 'Approval gate diagnostics',
    subagentsGateDiagnosticsSummary: '{asks} asks · {clamps} provider clamps',
    subagentsGateDiagnosticsAskChip: '{layer}: {count} ask',
    subagentsGateDiagnosticsClampChip: '{provider} clamped: {count}',
  },
  es: {
    ...settingsRuntimeEs,
    subagentsWorkspaceAutoCommitGroupTitle: 'Commit y merge local automático por espacio de trabajo',
    subagentsWorkspaceAutoCommitDesc:
      'Desactivado por defecto. Al activarlo, las rutinas con acceso completo pueden hacer commit y merge local SOLO en ramas de funcionalidad no protegidas. Las ramas protegidas (main/master), force-push, el sanitizador y git push siguen bloqueados en código.',
    subagentsWorkspaceAutoCommitEmpty:
      'Aún no hay espacios de trabajo registrados. Abre o agrega uno para configurar permisos locales de rutinas por espacio.',
    subagentsWorkspaceAutoCommitEnabled: 'Habilitado · solo ramas de funcionalidad',
    subagentsWorkspaceAutoCommitDisabled: 'Desactivado · pregunta antes de commit/merge local',
    subagentsWorkspaceAutoCommitToggleAria: 'Permitir commit y merge local de rutinas en {name}',
    subagentsWorkspaceAutoCommitSaveError:
      'No se pudo actualizar la política de commits automáticos del espacio de trabajo.',
    subagentsWorkspaceUnavailableBadge: 'No disponible',
    subagentsGateDiagnosticsTitle: 'Diagnóstico de puertas de aprobación',
    subagentsGateDiagnosticsSummary: '{asks} solicitudes · {clamps} límites de proveedor',
    subagentsGateDiagnosticsAskChip: '{layer}: {count} solicitud(es)',
    subagentsGateDiagnosticsClampChip: '{provider} limitado: {count}',
  },
});
