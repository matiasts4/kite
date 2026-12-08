import React, { useState, useEffect } from 'react';
import { invokeCommand } from '../../../lib/ipc';
import { playCompletionChime } from '../../../lib/notifications/audioCues';
import { getAppLocale, translate, useMessages, type AppLocale } from '../../../lib/i18n';
import { settingsCoreMessages } from '../../../lib/i18n/messages/settingsCore';

export interface NotificationCenterSnapshot {
  authorization: string;
  preferences: {
    osNotificationsEnabled: boolean;
    finishSoundEnabled: boolean;
    inputRequestsEnabled: boolean;
  };
}

export function notificationOsLabel(locale: AppLocale = getAppLocale()): string {
  const platform = typeof navigator === 'undefined' ? '' : navigator.platform;
  if (/win/i.test(platform)) return translate(settingsCoreMessages, 'notifWindowsLabel', undefined, locale);
  if (/mac/i.test(platform)) return translate(settingsCoreMessages, 'notifMacosLabel', undefined, locale);
  if (/linux/i.test(platform)) return translate(settingsCoreMessages, 'notifLinuxLabel', undefined, locale);
  return translate(settingsCoreMessages, 'notifSystemLabel', undefined, locale);
}

export function notificationAuthorizationDetail(
  authorization: string,
  osEnabled: boolean,
  locale: AppLocale = getAppLocale()
): string {
  if (authorization === 'notDetermined') {
    return translate(settingsCoreMessages, 'notifDetailNotDetermined', undefined, locale);
  }
  if (authorization === 'denied') {
    return translate(settingsCoreMessages, 'notifDetailDenied', undefined, locale);
  }
  return osEnabled
    ? translate(settingsCoreMessages, 'notifDetailEnabled', undefined, locale)
    : translate(settingsCoreMessages, 'notifDetailMuted', undefined, locale);
}

export const NotificationsTab: React.FC = () => {
  const { locale, t } = useMessages(settingsCoreMessages);
  const [notifInputRequests, setNotifInputRequests] = useState<boolean>(true);
  const [notifSound, setNotifSound] = useState<boolean>(true);
  const [notifOs, setNotifOs] = useState<boolean>(false);
  const [notifAuthorization, setNotifAuthorization] = useState<string>('notDetermined');

  const applyNotificationSnapshot = (snap: NotificationCenterSnapshot) => {
    const preferences = snap.preferences;
    if (!preferences) return;
    setNotifOs(preferences.osNotificationsEnabled);
    setNotifSound(preferences.finishSoundEnabled);
    setNotifInputRequests(preferences.inputRequestsEnabled);
    if (snap.authorization) setNotifAuthorization(snap.authorization);
  };

  useEffect(() => {
    let isMounted = true;
    void invokeCommand<NotificationCenterSnapshot>('notifications_snapshot')
      .then((snap) => {
        if (snap && isMounted) applyNotificationSnapshot(snap);
      })
      .catch((err) => {
        console.warn('[NotificationsTab] Failed to load snapshot:', err);
      });
    return () => {
      isMounted = false;
    };
  }, []);

  const saveNotificationPreferences = async (next: {
    osNotificationsEnabled: boolean;
    finishSoundEnabled: boolean;
    inputRequestsEnabled: boolean;
  }) => {
    try {
      const snap = await invokeCommand<NotificationCenterSnapshot>(
        'notifications_set_preferences',
        {
          schemaVersion: 2,
          ...next,
        }
      );
      if (snap) applyNotificationSnapshot(snap);
      window.dispatchEvent(new CustomEvent('kite:notifications-refresh'));
    } catch (err) {
      console.warn('[NotificationsTab] Failed to save notification settings:', err);
    }
  };

  const handlePlayNotificationSample = async () => {
    playCompletionChime(true, true);
    try {
      await invokeCommand('notifications_play_sample');
    } catch (err) {
      console.warn('[NotificationsTab] Failed to play the notification sample:', err);
    }
    if (notifOs && notifAuthorization === 'authorized') {
      try {
        await invokeCommand('notifications_send_os', {
          title: 'Kite Code',
          body: t('notifSampleOsBody'),
          tag: 'kite-test-sample',
          silent: true,
          forceTest: true,
        });
      } catch (err) {
        console.warn('[NotificationsTab] Failed to send Windows sample notification:', err);
      }
    }
  };

  const handleRequestNotificationAuthorization = async () => {
    try {
      const snap = await invokeCommand<NotificationCenterSnapshot>(
        'notifications_request_authorization'
      );
      if (snap) applyNotificationSnapshot(snap);
      window.dispatchEvent(new CustomEvent('kite:notifications-refresh'));
    } catch (err) {
      console.warn('[NotificationsTab] Failed to request notification permission:', err);
    }
  };

  const handleOpenNotificationSettings = async () => {
    try {
      await invokeCommand('notifications_open_system_settings');
      const snap = await invokeCommand<NotificationCenterSnapshot>(
        'notifications_refresh_authorization'
      );
      if (snap) applyNotificationSnapshot(snap);
      window.dispatchEvent(new CustomEvent('kite:notifications-refresh'));
    } catch (err) {
      console.warn('[NotificationsTab] Failed to open notification settings:', err);
    }
  };

  const osLabel = notificationOsLabel(locale);

  return (
    <section className="settings-group">
      <h2 className="settings-group__title">{t('notifSectionTitle')}</h2>
      <div className="ui-card">
        <div className="ui-card__row settings-row">
          <div className="settings-row__copy">
            <h3 className="settings-row__title">{t('notifInputRequestsTitle')}</h3>
            <p>{t('notifInputRequestsDescription')}</p>
          </div>
          <div className="settings-row__control">
            <button
              aria-checked={notifInputRequests}
              aria-label={t('notifInputRequestsTitle')}
              className="ui-switch"
              onClick={() =>
                saveNotificationPreferences({
                  osNotificationsEnabled: notifOs,
                  finishSoundEnabled: notifSound,
                  inputRequestsEnabled: !notifInputRequests,
                })
              }
              role="switch"
              type="button"
            >
              <span aria-hidden="true" className="ui-switch__knob" />
            </button>
          </div>
        </div>

        <div className="ui-card__row settings-row">
          <div className="settings-row__copy">
            <h3 className="settings-row__title">{t('notifSoundTitle')}</h3>
            <p>{t('notifSoundDescription')}</p>
          </div>
          <div className="settings-row__control">
            <button
              aria-label={t('notifPlaySampleAria')}
              className="settings-control ui-button"
              onClick={handlePlayNotificationSample}
              type="button"
            >
              {t('notifTestButton')}
            </button>
            <button
              aria-checked={notifSound}
              aria-label={t('notifSoundTitle')}
              className="ui-switch"
              onClick={() =>
                saveNotificationPreferences({
                  osNotificationsEnabled: notifOs,
                  finishSoundEnabled: !notifSound,
                  inputRequestsEnabled: notifInputRequests,
                })
              }
              role="switch"
              type="button"
            >
              <span aria-hidden="true" className="ui-switch__knob" />
            </button>
          </div>
        </div>

        <div className="ui-card__row settings-row">
          <div className="settings-row__copy">
            <h3 className="settings-row__title">{osLabel}</h3>
            <p>{notificationAuthorizationDetail(notifAuthorization, notifOs, locale)}</p>
          </div>
          <div className="settings-row__control">
            {notifAuthorization === 'notDetermined' ? (
              <button
                className="settings-control ui-button"
                onClick={handleRequestNotificationAuthorization}
                type="button"
              >
                {t('notifEnableButton')}
              </button>
            ) : notifAuthorization === 'denied' ? (
              <button
                className="settings-control ui-button"
                onClick={handleOpenNotificationSettings}
                type="button"
              >
                {t('notifOpenSettingsButton')}
              </button>
            ) : (
              <button
                aria-checked={notifOs}
                aria-label={osLabel}
                className="ui-switch"
                onClick={() =>
                  saveNotificationPreferences({
                    osNotificationsEnabled: !notifOs,
                    finishSoundEnabled: notifSound,
                    inputRequestsEnabled: notifInputRequests,
                  })
                }
                role="switch"
                type="button"
              >
                <span aria-hidden="true" className="ui-switch__knob" />
              </button>
            )}
          </div>
        </div>
      </div>
    </section>
  );
};
