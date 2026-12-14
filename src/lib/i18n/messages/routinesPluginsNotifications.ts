import { defineMessages } from '../core';
import { routinesPluginsNotificationsEn } from './routinesPluginsNotifications.en';
import { routinesPluginsNotificationsEs } from './routinesPluginsNotifications.es';

export const routinesPluginsNotificationsMessages = defineMessages({
  en: {
    ...routinesPluginsNotificationsEn,
    installedDrawerConfigTitle: 'Configuration',
    installedDrawerConfigLoading: 'Loading configuration…',
    installedDrawerConfigRequired: 'Required',
    installedDrawerConfigSet: 'Configured',
    installedDrawerConfigMissing: 'Missing',
    installedDrawerConfigKeepSecretPlaceholder: 'Leave blank to keep current value',
    installedDrawerConfigClear: 'Clear',
    installedDrawerConfigSave: 'Save configuration',
    installedDrawerConfigSaving: 'Saving…',
    installedDrawerConfigSaved: 'Configuration saved.',
    installedDrawerMcpNeedsConfig: 'Needs configuration',
    installedDrawerMcpTestBtn: 'Test connection',
    installedDrawerMcpTestingBtn: 'Testing…',
    installedDrawerMcpTestConnected: 'Connected · {tools} tools ({ms} ms)',
    installedDrawerMcpTestFailed: 'Connection failed ({ms} ms): {error}',
    editorExecutionHostOnDemandHint:
      'Remote nodes are in on-demand mode — routines run locally unless enabled in Settings → Remote Control.',
    editorExecutionHostIneligibleBanner:
      'Target node has automations disabled — switch to Local to run this routine.',
    editorExecutionHostSwitchToLocalBtn: 'Switch to Local',
    routineNodeAutomationsBlockedBadge: 'Paused · On-demand only',
    routineNodeAutomationsBlockedStatus: 'Paused · Automations disabled on target node',
  },
  es: {
    ...routinesPluginsNotificationsEs,
    installedDrawerConfigTitle: 'Configuración',
    installedDrawerConfigLoading: 'Cargando configuración…',
    installedDrawerConfigRequired: 'Requerida',
    installedDrawerConfigSet: 'Configurada',
    installedDrawerConfigMissing: 'Sin configurar',
    installedDrawerConfigKeepSecretPlaceholder: 'Dejá vacío para mantener la actual',
    installedDrawerConfigClear: 'Limpiar',
    installedDrawerConfigSave: 'Guardar configuración',
    installedDrawerConfigSaving: 'Guardando…',
    installedDrawerConfigSaved: 'Configuración guardada.',
    installedDrawerMcpNeedsConfig: 'Requiere configuración',
    installedDrawerMcpTestBtn: 'Probar conexión',
    installedDrawerMcpTestingBtn: 'Probando…',
    installedDrawerMcpTestConnected: 'Conectado · {tools} tools ({ms} ms)',
    installedDrawerMcpTestFailed: 'Error de conexión ({ms} ms): {error}',
    editorExecutionHostOnDemandHint:
      'Los nodos remotos están en modo bajo demanda — las rutinas corren localmente salvo que las habilites en Ajustes → Control Remoto.',
    editorExecutionHostIneligibleBanner:
      'El nodo de destino tiene las automatizaciones deshabilitadas — cambiá a Local para ejecutar esta rutina.',
    editorExecutionHostSwitchToLocalBtn: 'Cambiar a Local',
    routineNodeAutomationsBlockedBadge: 'Pausada · Solo bajo demanda',
    routineNodeAutomationsBlockedStatus: 'Pausada · Automatizaciones deshabilitadas en el nodo de destino',
  },
});
