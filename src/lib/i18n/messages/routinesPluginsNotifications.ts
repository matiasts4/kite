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
  },
});
