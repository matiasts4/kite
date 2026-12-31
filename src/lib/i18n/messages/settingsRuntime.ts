import { defineMessages } from '../core';
import { settingsRuntimeEn } from './settingsRuntime.en';
import { settingsRuntimeEs } from './settingsRuntime.es';

export const settingsRuntimeMessages = defineMessages({
  en: {
    ...settingsRuntimeEn,
    subagentsPolicyAllowDesc:
      'Omitting a model uses your configured default/stack; explicitly requesting another model runs directly, falling back to your configured defaults if unavailable.',
    subagentsPolicyAskDesc:
      'Omitting a model uses your configured default/stack; explicitly requesting another model requires --override-stack and falls back to your configured defaults if unavailable.',
    subagentsStackLoadingTitle: 'Loading curated stack…',
    subagentsStackLoadingDesc:
      'Fetching your configured subagent models and connected providers.',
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
    remoteNodesOnDemandOnlyBadge: 'On-demand only',
    remoteNodesAllowAutomationsLabel: 'Allow background routines & campaigns',
    remoteNodesAllowAutomationsDesc:
      'Off by default to avoid unattended token usage. Interactive chats, thread porting, and on-demand subagents still work.',
    remoteNodesAllowAutomationsAria: 'Allow background routines and campaigns on {name}',
    remoteNodesAllowAutomationsServerLocked:
      'Server-locked: this node daemon has --no-automations enabled.',
    mobileEmulatorEnvGroupTitle: 'Android environment',
    mobileEmulatorRuntimeTitle: 'SDK & streaming runtime',
    mobileEmulatorCheckingSdk: 'Checking Android SDK, ADB, and emulator binaries…',
    mobileEmulatorAdbDetected: 'ADB detected',
    mobileEmulatorHeadlessReady: 'Headless AVD ready',
    mobileEmulatorUsbOnly: 'USB devices only',
    mobileEmulatorScrcpyCached: 'scrcpy cached',
    mobileEmulatorScrcpyAuto: 'scrcpy downloads on first connect',
    mobileEmulatorSdkNotFound:
      'Android SDK not found. Set ANDROID_HOME or install Android Studio platform-tools.',
    mobileEmulatorRefresh: 'Refresh',
    mobileEmulatorSdkPathTitle: 'Detected SDK path',
    mobileEmulatorLaunchGroupTitle: 'Launch & presentation',
    mobileEmulatorOpeningTitle: 'Opening behavior',
    mobileEmulatorOpeningLastUsedLabel: 'Last used',
    mobileEmulatorOpeningLastUsedDesc:
      'Automatically reconnects to your last Android device or AVD when opening the Mobile panel.',
    mobileEmulatorOpeningAskLabel: 'Ask',
    mobileEmulatorOpeningAskDesc:
      'Prompts you to pick an Android device or AVD each time you open the Mobile panel.',
    mobileEmulatorOpeningSpecificLabel: 'Specific',
    mobileEmulatorOpeningSpecificDesc:
      'Always boots and attaches your chosen default Android device or AVD.',
    mobileEmulatorDefaultDeviceTitle: 'Default device / AVD',
    mobileEmulatorDefaultDeviceDesc:
      'Automatically boot and attach this device when the Mobile panel opens.',
    mobileEmulatorDefaultDevicePlaceholder: 'Select a device…',
    mobileEmulatorNoDevices: 'No devices found',
    mobileEmulatorFrameTitle: 'Device frame style',
    mobileEmulatorFrameBezelLabel: 'Bezel',
    mobileEmulatorFrameBezelDesc:
      'Displays a realistic phone frame with hardware chrome around the live Android screen.',
    mobileEmulatorFrameFramelessLabel: 'Frameless',
    mobileEmulatorFrameFramelessDesc:
      'Maximizes visible screen area inside narrow split panes by hiding the outer bezel.',
    mobileEmulatorPerfGroupTitle: 'Streaming performance & lifecycle',
    mobileEmulatorProfileTitle: 'Video stream profile',
    mobileEmulatorPresetLiteLabel: 'Lite',
    mobileEmulatorPresetLiteDesc:
      '960px · 30 fps · Lowest CPU and GPU load on laptops while keeping touch instant.',
    mobileEmulatorPresetBalancedLabel: 'Balanced',
    mobileEmulatorPresetBalancedDesc:
      '1280px · 60 fps · Recommended balance of sharpness, fluidity, and efficiency.',
    mobileEmulatorPresetCrispLabel: 'Crisp',
    mobileEmulatorPresetCrispDesc:
      '1600px · 60 fps · Highest visual detail for typography and pixel-level UI review.',
    mobileEmulatorClipboardTitle: 'Bidirectional clipboard sync',
    mobileEmulatorClipboardDesc:
      'Automatically sync clipboard copies between Android and your desktop.',
    mobileEmulatorShutdownTitle: 'Shut down Kite-booted AVDs on quit',
    mobileEmulatorShutdownDesc:
      'Automatically power off emulators launched by Kite Code when exiting, leaving externally started emulators untouched.',
    mobileEmulatorMultiTitle: 'Allow multiple simultaneous emulators',
    mobileEmulatorMultiDesc:
      'Disabled by default to protect host RAM from launching duplicate headless AVDs.',
    remoteExternalAccessTitle: 'External access (kitecode.dev)',
    remoteRelayTitle: 'Kite Relay tunnel',
    remoteRelayStatusActive: 'Relay active',
    remoteRelayStatusConnecting: 'Connecting',
    remoteRelayStatusDisconnected: 'No Hub connected',
    remoteRelayStatusError: 'Relay error',
    remoteRelayPublicUrlTitle: 'Public relay URL',
    remoteRelayHubLabel: 'Hub: {hub}',
    remoteRelayStreamsOne: '1 active stream',
    remoteRelayStreamsMany: '{count} active streams',
    remoteRelayDisconnectedHint:
      'Connect a Kite Hub remote node (for example https://tunnel.kitecode.dev) to enable high-bandwidth remote access without Tailscale.',
    remoteRelayConnectingHint:
      'Establishing an outbound encrypted tunnel to your Kite Hub…',
    remoteRelayErrorFallback: 'Could not establish the Kite Relay tunnel.',
    remotePublicUrlLabel: 'Fixed public URL (optional)',
    remotePublicUrlDesc:
      'Optional: set a custom HTTPS domain or reverse proxy URL for pairing links.',
    remotePublicUrlPlaceholder: 'https://tunnel.kitecode.dev',
    remoteTsAdvancedTitle: 'Advanced: Tailscale (optional private VPN)',
    remoteTsAdvancedExpandHint: 'Expand to configure Serve, Funnel, or Tailscale status checks.',
    browserEngineGroupTitle: 'Kite Browser',
    browserEngineMasterTitle: 'Enable Kite Browser',
    browserEngineModeTitle: 'How pages open',
    browserEngineModeDescBuiltin:
      "Fast built-in browser sharing Kite's engine with zero duplicate processes. Inactive tabs sleep automatically to save memory.",
    browserEngineModeDescExternal:
      'Use Chrome, Brave, or Edge installed on your computer with zero extra browser RAM inside Kite.',
    browserEngineModeDescOff:
      'Browser turned off. No tabs or extra browser memory in use.',
    browserEngineOptionBuiltin: 'Built-in',
    browserEngineOptionExternal: 'Your browser',
    browserEngineOptionOff: 'Off',
    browserEngineStatusOffTitle: 'Browser off · 0 RAM',
    browserEngineStatusOffDetail: 'No browser tabs or background pages are running.',
    browserEngineStatusBuiltinIdleTitle: 'Ready · 0 extra RAM',
    browserEngineStatusBuiltinActiveTitle: 'Active',
    browserEngineStatusBuiltinDetailIdle:
      'Opens on demand and frees memory when tabs close.',
    browserEngineStatusBuiltinDetailActiveOne: '1 active tab',
    browserEngineStatusBuiltinDetailActiveMany: '{count} active tabs',
    browserEngineStatusBuiltinDetailDiscarded: ' · {count} sleeping',
    browserBlockTrackersTitle: 'Block ads and trackers',
    browserBlockTrackersDesc:
      'Blocks ad and telemetry requests by default to speed up pages and cut memory use without breaking video or local apps.',
    browserAgentMediaBlockTitle: 'Save resources on hidden agent tabs',
    browserAgentMediaBlockDesc:
      'Skips heavy images, video, and fonts while an agent works in the background; restores full media the moment you view the tab.',
    browserEngineStatusExternalConnectedTitle: 'Connected to {browser}',
    browserEngineStatusExternalConnectedDetail:
      'Agents open tabs directly in {browser} with zero extra RAM inside Kite.',
    browserEngineStatusExternalReadyTitle: '{browser} ready to connect',
    browserEngineStatusExternalReadyDetail:
      'Click Connect and Kite will open it ready to use in one click.',
    browserEnginePickTitle: 'Choose browser',
    browserEnginePickDesc:
      'Pick an installed browser and click Connect. Kite connects automatically or opens a clean window ready for agents.',
    browserEngineNoDetected:
      'No Chrome, Brave, or Edge installation was found. You can still use the Built-in browser.',
    browserEngineConnectBtn: 'Connect',
    browserEngineConnectingBtn: 'Connecting…',
    browserEngineDisconnectBtn: 'Disconnect',
    browserEngineAdvancedSummary: 'Advanced options',
    browserEngineAdvancedProfileLabel: 'Profile (optional)',
    browserEngineAdvancedProfilePlaceholder: 'Default',
    browserEngineAdvancedPortLabel: 'Port (auto)',
    browserEngineAdvancedPortPlaceholder: 'Auto',
    browserEngineAdvancedSaveBtn: 'Save',
    browserEngineExistingSessionTip:
      'Want to reuse your already-open {browser} window with existing logins? Turn on remote debugging at {url} and click Connect.',
    browserEngineCopyUrlBtn: 'Copy link',
    browserEngineCopiedUrlBtn: 'Copied',
    browserEngineInvalidPortError: 'Enter a valid port number between 1 and 65535.',
    browserEngineSwitchedBuiltin: 'Switched to Built-in browser.',
    browserEngineSwitchedExternal: 'Switched to Your browser. Click Connect whenever you want.',
    browserEngineSwitchedOffZero: 'Browser turned off. Zero browser memory in use.',
    browserEngineSwitchedOffClosed: 'Browser turned off. Closed {count} tab(s) to free memory.',
    browserEngineConnectedNotice: 'Connected to {browser}.',
    browserEngineDisconnectedNotice: 'Disconnected and closed Kite tabs.',
    browserEngineSavedNotice: 'Browser settings saved.',
    browserDisabledTitle: 'Browser is turned off (0 RAM)',
    browserDisabledDesc:
      'No browser tabs or background processes are using memory. Turn it back on whenever you want to browse or let agents inspect pages.',
    browserDisabledEnableBtn: 'Turn on Built-in browser',
  },
  es: {
    ...settingsRuntimeEs,
    subagentsPolicyAllowDesc:
      'Si omites un modelo se usa tu predeterminado/stack configurado; solicitar otro modelo explícitamente se ejecuta directo y vuelve a tus predeterminados si no está disponible.',
    subagentsPolicyAskDesc:
      'Si omites un modelo se usa tu predeterminado/stack configurado; solicitar otro modelo explícitamente requiere --override-stack y vuelve a tus predeterminados si no está disponible.',
    subagentsStackLoadingTitle: 'Cargando stack curado…',
    subagentsStackLoadingDesc:
      'Obteniendo tus modelos de subagentes configurados y proveedores conectados.',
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
    remoteNodesOnDemandOnlyBadge: 'Solo bajo demanda',
    remoteNodesAllowAutomationsLabel: 'Permitir rutinas y campañas en segundo plano',
    remoteNodesAllowAutomationsDesc:
      'Desactivado por defecto para evitar consumo automático de cuota. Los chats, el porteo de threads y los subagentes bajo demanda siguen funcionando.',
    remoteNodesAllowAutomationsAria: 'Permitir rutinas y campañas en segundo plano en {name}',
    remoteNodesAllowAutomationsServerLocked:
      'Bloqueado por el servidor: el daemon de este nodo tiene --no-automations habilitado.',
    mobileEmulatorEnvGroupTitle: 'Entorno Android',
    mobileEmulatorRuntimeTitle: 'SDK y motor de streaming',
    mobileEmulatorCheckingSdk: 'Comprobando Android SDK, ADB y binarios del emulador…',
    mobileEmulatorAdbDetected: 'ADB detectado',
    mobileEmulatorHeadlessReady: 'AVD headless listo',
    mobileEmulatorUsbOnly: 'Solo dispositivos USB',
    mobileEmulatorScrcpyCached: 'scrcpy en caché',
    mobileEmulatorScrcpyAuto: 'scrcpy se descarga en la primera conexión',
    mobileEmulatorSdkNotFound:
      'No se encontró Android SDK. Configura ANDROID_HOME o instala Android Studio platform-tools.',
    mobileEmulatorRefresh: 'Actualizar',
    mobileEmulatorSdkPathTitle: 'Ruta del SDK detectada',
    mobileEmulatorLaunchGroupTitle: 'Inicio y presentación',
    mobileEmulatorOpeningTitle: 'Comportamiento al abrir',
    mobileEmulatorOpeningLastUsedLabel: 'Último usado',
    mobileEmulatorOpeningLastUsedDesc:
      'Reconecta automáticamente con tu último dispositivo Android o AVD al abrir el panel móvil.',
    mobileEmulatorOpeningAskLabel: 'Preguntar',
    mobileEmulatorOpeningAskDesc:
      'Te permite elegir qué dispositivo Android o AVD conectar cada vez que abres el panel móvil.',
    mobileEmulatorOpeningSpecificLabel: 'Específico',
    mobileEmulatorOpeningSpecificDesc:
      'Inicia y conecta siempre el dispositivo Android o AVD predeterminado que elijas.',
    mobileEmulatorDefaultDeviceTitle: 'Dispositivo / AVD predeterminado',
    mobileEmulatorDefaultDeviceDesc:
      'Inicia y conecta automáticamente este dispositivo cuando se abre el panel móvil.',
    mobileEmulatorDefaultDevicePlaceholder: 'Seleccionar dispositivo…',
    mobileEmulatorNoDevices: 'No se encontraron dispositivos',
    mobileEmulatorFrameTitle: 'Estilo del marco',
    mobileEmulatorFrameBezelLabel: 'Con marco',
    mobileEmulatorFrameBezelDesc:
      'Muestra un marco de dispositivo con bisel alrededor de la pantalla Android en vivo.',
    mobileEmulatorFrameFramelessLabel: 'Sin marco',
    mobileEmulatorFrameFramelessDesc:
      'Maximiza el área visible de pantalla en paneles divididos estrechos ocultando el bisel exterior.',
    mobileEmulatorPerfGroupTitle: 'Rendimiento de streaming y ciclo de vida',
    mobileEmulatorProfileTitle: 'Perfil de transmisión de video',
    mobileEmulatorPresetLiteLabel: 'Ligero',
    mobileEmulatorPresetLiteDesc:
      '960px · 30 fps · Menor uso de CPU y GPU en portátiles manteniendo respuesta táctil instantánea.',
    mobileEmulatorPresetBalancedLabel: 'Balanceado',
    mobileEmulatorPresetBalancedDesc:
      '1280px · 60 fps · Equilibrio recomendado entre nitidez, fluidez y eficiencia.',
    mobileEmulatorPresetCrispLabel: 'Nítido',
    mobileEmulatorPresetCrispDesc:
      '1600px · 60 fps · Máximo detalle visual para revisar tipografía e interfaz al píxel.',
    mobileEmulatorClipboardTitle: 'Sincronización bidireccional del portapapeles',
    mobileEmulatorClipboardDesc:
      'Sincroniza automáticamente lo que copias entre Android y tu escritorio.',
    mobileEmulatorShutdownTitle: 'Apagar AVDs iniciados por Kite al salir',
    mobileEmulatorShutdownDesc:
      'Apaga automáticamente los emuladores iniciados por Kite Code al cerrar la app, sin tocar emuladores externos.',
    mobileEmulatorMultiTitle: 'Permitir múltiples emuladores simultáneos',
    mobileEmulatorMultiDesc:
      'Desactivado por defecto para proteger la RAM del equipo y evitar AVDs duplicados.',
    remoteExternalAccessTitle: 'Acceso externo (kitecode.dev)',
    remoteRelayTitle: 'Túnel Kite Relay',
    remoteRelayStatusActive: 'Relay activo',
    remoteRelayStatusConnecting: 'Conectando',
    remoteRelayStatusDisconnected: 'Sin Hub conectado',
    remoteRelayStatusError: 'Error de relay',
    remoteRelayPublicUrlTitle: 'URL pública de relay',
    remoteRelayHubLabel: 'Hub: {hub}',
    remoteRelayStreamsOne: '1 flujo activo',
    remoteRelayStreamsMany: '{count} flujos activos',
    remoteRelayDisconnectedHint:
      'Conecta un nodo remoto Kite Hub (por ejemplo https://tunnel.kitecode.dev) para habilitar acceso remoto de alto ancho de banda sin Tailscale.',
    remoteRelayConnectingHint:
      'Estableciendo un túnel cifrado saliente hacia tu Kite Hub…',
    remoteRelayErrorFallback: 'No se pudo establecer el túnel de Kite Relay.',
    remotePublicUrlLabel: 'URL pública fija (opcional)',
    remotePublicUrlDesc:
      'Opcional: define un dominio HTTPS propio o proxy inverso para los enlaces de emparejamiento.',
    remotePublicUrlPlaceholder: 'https://tunnel.kitecode.dev',
    remoteTsAdvancedTitle: 'Avanzado: Tailscale (VPN privada opcional)',
    remoteTsAdvancedExpandHint: 'Despliega para configurar Serve, Funnel o verificar Tailscale.',
    browserEngineGroupTitle: 'Navegador de Kite',
    browserEngineMasterTitle: 'Activar navegador de Kite',
    browserEngineModeTitle: 'Cómo abrir páginas',
    browserEngineModeDescBuiltin:
      'Navegador integrado rápido que comparte el motor de Kite sin duplicar procesos. Las pestañas inactivas se suspenden automáticamente.',
    browserEngineModeDescExternal:
      'Usa Chrome, Brave o Edge instalado en tu equipo sin sumar memoria de otro navegador dentro de Kite.',
    browserEngineModeDescOff:
      'Navegador apagado. No hay pestañas ni memoria extra en uso.',
    browserEngineOptionBuiltin: 'Integrado',
    browserEngineOptionExternal: 'Tu navegador',
    browserEngineOptionOff: 'Apagado',
    browserEngineStatusOffTitle: 'Navegador apagado · 0 RAM',
    browserEngineStatusOffDetail: 'No hay pestañas ni páginas en segundo plano activas.',
    browserEngineStatusBuiltinIdleTitle: 'Listo · 0 RAM extra',
    browserEngineStatusBuiltinActiveTitle: 'Activo',
    browserEngineStatusBuiltinDetailIdle:
      'Se abre bajo demanda y libera memoria al cerrar pestañas.',
    browserEngineStatusBuiltinDetailActiveOne: '1 pestaña activa',
    browserEngineStatusBuiltinDetailActiveMany: '{count} pestañas activas',
    browserEngineStatusBuiltinDetailDiscarded: ' · {count} en reposo',
    browserBlockTrackersTitle: 'Bloquear anuncios y rastreadores',
    browserBlockTrackersDesc:
      'Bloquea publicidad y telemetría por defecto para acelerar páginas y reducir RAM sin afectar videos ni apps locales.',
    browserAgentMediaBlockTitle: 'Ahorrar recursos en pestañas ocultas de agentes',
    browserAgentMediaBlockDesc:
      'Omite imágenes pesadas, video y fuentes mientras un agente trabaja en segundo plano; restaura todo al abrir la pestaña.',
    browserEngineStatusExternalConnectedTitle: 'Conectado a {browser}',
    browserEngineStatusExternalConnectedDetail:
      'Los agentes abrirán sus pestañas en {browser} sin usar memoria extra dentro de Kite.',
    browserEngineStatusExternalReadyTitle: '{browser} listo para conectar',
    browserEngineStatusExternalReadyDetail:
      'Pulsa Conectar y Kite lo abrirá listo para usar en un clic.',
    browserEnginePickTitle: 'Elegir navegador',
    browserEnginePickDesc:
      'Selecciona tu navegador instalado y pulsa Conectar. Kite se conecta automáticamente o lo abre listo para los agentes.',
    browserEngineNoDetected:
      'No se detectó Chrome, Brave ni Edge en este equipo. Puedes seguir usando el navegador Integrado.',
    browserEngineConnectBtn: 'Conectar',
    browserEngineConnectingBtn: 'Conectando…',
    browserEngineDisconnectBtn: 'Desconectar',
    browserEngineAdvancedSummary: 'Opciones avanzadas',
    browserEngineAdvancedProfileLabel: 'Perfil (opcional)',
    browserEngineAdvancedProfilePlaceholder: 'Default',
    browserEngineAdvancedPortLabel: 'Puerto (automático)',
    browserEngineAdvancedPortPlaceholder: 'Auto',
    browserEngineAdvancedSaveBtn: 'Guardar',
    browserEngineExistingSessionTip:
      '¿Quieres usar tu ventana ya abierta de {browser} con tus sesiones iniciadas? Activa la depuración remota en {url} y pulsa Conectar.',
    browserEngineCopyUrlBtn: 'Copiar enlace',
    browserEngineCopiedUrlBtn: 'Copiado',
    browserEngineInvalidPortError: 'Ingresa un número de puerto válido entre 1 y 65535.',
    browserEngineSwitchedBuiltin: 'Cambiado al navegador Integrado.',
    browserEngineSwitchedExternal: 'Cambiado a Tu navegador. Pulsa Conectar cuando quieras usarlo.',
    browserEngineSwitchedOffZero: 'Navegador apagado. 0 RAM en uso.',
    browserEngineSwitchedOffClosed: 'Navegador apagado. Se cerraron {count} pestaña(s) para liberar memoria.',
    browserEngineConnectedNotice: 'Conectado a {browser}.',
    browserEngineDisconnectedNotice: 'Desconectado y pestañas de Kite cerradas.',
    browserEngineSavedNotice: 'Configuración del navegador guardada.',
    browserDisabledTitle: 'Navegador apagado (0 RAM)',
    browserDisabledDesc:
      'No hay pestañas ni procesos en segundo plano consumiendo memoria. Actívalo cuando quieras navegar o dejar que los agentes inspeccionen páginas.',
    browserDisabledEnableBtn: 'Activar navegador integrado',
  },
});
