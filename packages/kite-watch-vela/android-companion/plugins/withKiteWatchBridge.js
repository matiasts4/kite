/**
 * Expo Config Plugin registering permissions, CallRedirectionService, and
 * native Watch S4 bridge hints inside `../kite-mobile`.
 *
 * Usage in `app.json` / `app.config.js`:
 *   plugins: ['./plugins/withKiteWatchBridge']
 */

const REQUIRED_PERMISSIONS = [
  'android.permission.BLUETOOTH_CONNECT',
  'android.permission.RECORD_AUDIO',
  'android.permission.MODIFY_AUDIO_SETTINGS',
  'android.permission.MANAGE_OWN_CALLS',
];

function ensurePermissions(androidManifest) {
  const manifest = androidManifest.manifest;
  if (!Array.isArray(manifest['uses-permission'])) {
    manifest['uses-permission'] = [];
  }
  const existing = new Set(
    manifest['uses-permission']
      .map((entry) => entry?.$?.['android:name'])
      .filter(Boolean)
  );

  for (const permission of REQUIRED_PERMISSIONS) {
    if (!existing.has(permission)) {
      manifest['uses-permission'].push({
        $: { 'android:name': permission },
      });
    }
  }
}

function ensureCallRedirectionService(androidManifest) {
  const app = androidManifest.manifest.application?.[0];
  if (!app) return;
  if (!Array.isArray(app.service)) {
    app.service = [];
  }

  const serviceName = 'com.kite.mobile.watch.KiteWatchCallRedirectionService';
  const alreadyPresent = app.service.some(
    (svc) => svc?.$?.['android:name'] === serviceName
  );
  if (alreadyPresent) return;

  app.service.push({
    $: {
      'android:name': serviceName,
      'android:exported': 'true',
      'android:permission': 'android.permission.BIND_CALL_REDIRECTION_SERVICE',
    },
    'intent-filter': [
      {
        action: [
          {
            $: {
              'android:name': 'android.telecom.CallRedirectionService',
            },
          },
        ],
      },
    ],
  });
}

function withKiteWatchBridge(config) {
  // Dynamically require `@expo/config-plugins` only when invoked inside an Expo build.
  let withAndroidManifest;
  try {
    ({ withAndroidManifest } = require('@expo/config-plugins'));
  } catch {
    throw new Error(
      'withKiteWatchBridge requires @expo/config-plugins in the host Expo project.'
    );
  }

  return withAndroidManifest(config, (modConfig) => {
    ensurePermissions(modConfig.modResults);
    ensureCallRedirectionService(modConfig.modResults);
    return modConfig;
  });
}

module.exports = withKiteWatchBridge;
module.exports.REQUIRED_PERMISSIONS = REQUIRED_PERMISSIONS;
module.exports.ensurePermissions = ensurePermissions;
module.exports.ensureCallRedirectionService = ensureCallRedirectionService;
