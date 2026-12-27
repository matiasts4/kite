import React, { useEffect, useMemo, useState } from 'react';
import {
  OperatorConfig,
  OperatorProviderId,
  OpenCodeModelOption,
} from '../../../../lib/operator/operatorConfig';
import {
  isVerifiedChatEndpoint,
  listZedChatConnections,
} from '../../../../lib/operator/operatorProviders';
import {
  getArgosInferenceProviders,
  useProviderRegistry,
} from '../../../../lib/providers/providerRegistry';
import type { ConnectionSummary } from '../../../../lib/ipc';
import { ModelSearchField } from './ModelSearchField';
import { BrandLogo } from '../../../ui/BrandLogo';
import { SettingsMasterDetail, SettingsMasterDetailList } from '../SettingsMasterDetail';
import { useMessages } from '../../../../lib/i18n';
import { settingsVoiceArgosMessages } from '../../../../lib/i18n/messages/settingsVoiceArgos';

export interface ArgosProvidersSectionProps {
  config: OperatorConfig;
  onFieldChange: <K extends keyof OperatorConfig>(key: K, value: OperatorConfig[K]) => void;
  onPersistConfig: (next: OperatorConfig) => void;
  showApiKeys: Record<string, boolean>;
  onToggleApiKey: (provider: string) => void;
  testingProvider: OperatorProviderId | null;
  onRunProbe: (providerId: OperatorProviderId) => void;
  openCodeGoCredential: { available: boolean; source: string | null } | null;
  effectiveOpenCodeModels: OpenCodeModelOption[];
  syncingModels: boolean;
  openCodeSavedAt: string | null;
  onSyncModels: () => void;
  effectiveVercelModels: OpenCodeModelOption[];
  syncingVercelModels: boolean;
  vercelSavedAt: string | null;
  onSyncVercelModels: () => void;
  effectiveCloudflareModels: OpenCodeModelOption[];
  syncingCloudflareModels: boolean;
  cloudflareSavedAt: string | null;
  onSyncCloudflareModels: () => void;
  effectiveAntigravityModels: OpenCodeModelOption[];
  syncingAntigravityModels: boolean;
  antigravitySavedAt: string | null;
  onSyncAntigravityModels: () => void;
}

export type ZedProvidersSectionProps = ArgosProvidersSectionProps;

export const ArgosProvidersSection: React.FC<ArgosProvidersSectionProps> = ({
  config,
  onFieldChange,
  onPersistConfig,
  showApiKeys,
  onToggleApiKey,
  testingProvider,
  onRunProbe,
  openCodeGoCredential,
  effectiveOpenCodeModels,
  syncingModels,
  openCodeSavedAt,
  onSyncModels,
  effectiveVercelModels,
  syncingVercelModels,
  vercelSavedAt,
  onSyncVercelModels,
  effectiveCloudflareModels,
  syncingCloudflareModels,
  cloudflareSavedAt,
  onSyncCloudflareModels,
  effectiveAntigravityModels,
  syncingAntigravityModels,
  antigravitySavedAt,
  onSyncAntigravityModels,
}) => {
  const { t } = useMessages(settingsVoiceArgosMessages);
  const { descriptors } = useProviderRegistry();
  const argosProviders = useMemo(
    () =>
      getArgosInferenceProviders().map((desc) => ({
        id: desc.id as OperatorProviderId,
        name: desc.id === 'opencode' ? 'OpenCode Go' : desc.displayName,
      })),
    [descriptors],
  );
  const [verifiedChatConnections, setVerifiedChatConnections] = useState<ConnectionSummary[]>([]);

  useEffect(() => {
    let cancelled = false;
    void listZedChatConnections().then((connections) => {
      if (!cancelled) setVerifiedChatConnections(connections);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const renderProviderBody = (providerId: OperatorProviderId) => {
    switch (providerId) {
      case 'opencode':
        return (
          <>
            <p className="zed-provider__note">
              {t('providersOpenCodeNoteBefore')}
              <code>opencode auth login opencode-go</code>
              {t('providersOpenCodeNoteAfter')}
            </p>

            <div className="zed-provider__toolbar">
              <button
                type="button"
                className="secondary-button"
                disabled={syncingModels}
                onClick={onSyncModels}
              >
                {syncingModels ? t('refreshing') : t('refreshList')}
              </button>
              <button
                type="button"
                className="secondary-button"
                disabled={testingProvider !== null}
                onClick={() => void onRunProbe('opencode')}
              >
                {testingProvider === 'opencode' ? t('testing') : t('providersTestOpenCode')}
              </button>
            </div>

            <div className="zed-provider__grid">
              <div>
                <div className="settings-row settings-row--stacked">
                  <div className="settings-row__copy">
                    <h3 className="settings-row__title">{t('providersOpenCodeKeyLabel')}</h3>
                  </div>
                  <div className="settings-row__control">
                    <div className="settings-credential">
                      <input
                        type={showApiKeys.opencode ? 'text' : 'password'}
                        className="ui-field"
                        value={config.opencodeApiKey}
                        onChange={(e) => onFieldChange('opencodeApiKey', e.target.value)}
                        placeholder="oc_sk_..."
                        autoComplete="off"
                        spellCheck={false}
                        aria-label={t('providersOpenCodeKeyLabel')}
                      />
                      <button
                        type="button"
                        className="settings-control ui-button"
                        onClick={() => onToggleApiKey('opencode')}
                        title={showApiKeys.opencode ? t('hideApiKey') : t('showApiKey')}
                      >
                        {showApiKeys.opencode ? t('hide') : t('show')}
                      </button>
                    </div>
                  </div>
                </div>
                {config.opencodeApiKey ? (
                  <span style={{ fontSize: '11px', color: 'var(--status-running, #4ade80)', display: 'inline-flex', alignItems: 'center', gap: '4px', marginTop: '4px' }}>
                    {t('vaultSaved')}
                  </span>
                ) : openCodeGoCredential?.available ? (
                  <span style={{ fontSize: '11px', color: 'var(--status-running, #4ade80)', display: 'block', marginTop: '4px' }}>
                    {t('providersOpenCodeCliFound', { source: openCodeGoCredential.source ?? '' })}
                  </span>
                ) : (
                  <span style={{ fontSize: '11px', color: 'var(--text-secondary)', marginTop: '4px', display: 'block' }}>
                    {t('providersOpenCodeCliHintPrefix')}
                    <code>opencode auth login opencode-go</code>
                    {t('providersOpenCodeCliHintMid')}
                    <code>oc_sk_...</code>
                    {t('providersOpenCodeCliHintEnd')}
                    <code>OPENCODE_API_KEY</code>.
                  </span>
                )}
              </div>

              <div>
                <label className="zed-settings__label" style={{ display: 'block', marginBottom: 5 }}>
                  {t('providersOpenCodeBaseUrlLabel')}
                </label>
                <input
                  type="text"
                  className="zed-settings__input"
                  value={config.opencodeBaseUrl}
                  onChange={(e) => onFieldChange('opencodeBaseUrl', e.target.value)}
                  placeholder="https://opencode.ai/inference/go/openai/v1"
                  style={{ width: '100%' }}
                />
                <span style={{ fontSize: '11px', color: 'var(--text-secondary)', marginTop: '4px', display: 'block' }}>
                  {t('providersOpenCodeBaseUrlHintPrefix')}
                  <code>/inference/go/openai/v1</code>
                  {t('providersOpenCodeBaseUrlHintMid')}
                  <code> /inference/v1</code>
                  {t('providersOpenCodeBaseUrlHintEnd')}
                </span>
              </div>
            </div>

            <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', fontSize: 11, color: 'var(--text-secondary)' }}>
              <span>
                {t('providersOpenCodeSessionLabel')}{' '}
                <code>{config.opencodeSessionId || t('providersOpenCodeSessionAuto')}</code>
              </span>
              <span>
                {t('providersOpenCodeHeaderLabel')} <code>x-opencode-session</code>
              </span>
            </div>

            <ModelSearchField
              label={t('providersModelOpenCodeLabel')}
              models={effectiveOpenCodeModels}
              value={config.opencodeModel}
              savedAt={openCodeSavedAt}
              onSelect={(modelId) => {
                onPersistConfig({
                  ...config,
                  activeProvider: 'opencode',
                  opencodeModel: modelId,
                });
              }}
            />
            <div>
              <label className="zed-settings__label" htmlFor="opencode-model-id" style={{ display: 'block', marginBottom: 5 }}>
                {t('providersExactIdLabel')}
              </label>
              <input
                id="opencode-model-id"
                type="text"
                className="zed-settings__input"
                value={config.opencodeModel}
                onChange={(e) => onFieldChange('opencodeModel', e.target.value)}
                placeholder="deepseek-v4.1-flash"
                title={t('providersExactIdTitle')}
                style={{ width: '100%' }}
              />
            </div>
          </>
        );

      case 'vercel':
        return (
          <>
            <p className="zed-provider__note">{t('providersVercelNote')}</p>

            <div className="zed-provider__toolbar">
              <button
                type="button"
                className="secondary-button"
                disabled={syncingVercelModels}
                onClick={onSyncVercelModels}
                title={t('providersVercelSyncTitle')}
              >
                {syncingVercelModels ? t('refreshing') : t('refreshList')}
              </button>
              <button
                type="button"
                className="secondary-button"
                disabled={testingProvider !== null}
                onClick={() => void onRunProbe('vercel')}
              >
                {testingProvider === 'vercel' ? t('testing') : t('providersTestVercel')}
              </button>
            </div>

            <div className="zed-provider__grid">
              <div>
                <div className="settings-row settings-row--stacked">
                  <div className="settings-row__copy">
                    <h3 className="settings-row__title">{t('providersVercelKeyLabel')}</h3>
                  </div>
                  <div className="settings-row__control">
                    <div className="settings-credential">
                      <input
                        type={showApiKeys.vercel ? 'text' : 'password'}
                        className="ui-field"
                        value={config.vercelApiKey}
                        onChange={(e) => onFieldChange('vercelApiKey', e.target.value)}
                        placeholder="vck_..."
                        autoComplete="off"
                        spellCheck={false}
                        aria-label={t('providersVercelKeyLabel')}
                      />
                      <button
                        type="button"
                        className="settings-control ui-button"
                        onClick={() => onToggleApiKey('vercel')}
                        title={showApiKeys.vercel ? t('hideApiKey') : t('showApiKey')}
                      >
                        {showApiKeys.vercel ? t('hide') : t('show')}
                      </button>
                    </div>
                  </div>
                </div>
                {config.vercelApiKey ? (
                  <span style={{ fontSize: '11px', color: 'var(--status-running, #4ade80)', display: 'inline-flex', alignItems: 'center', gap: '4px', marginTop: '4px' }}>
                    {t('vaultProtected')}
                  </span>
                ) : (
                  <span style={{ fontSize: '11px', color: 'var(--text-secondary)', marginTop: '4px', display: 'block' }}>
                    {t('providersVercelKeyHint')}
                  </span>
                )}
              </div>

              <div>
                <label className="zed-settings__label" style={{ display: 'block', marginBottom: 5 }}>
                  {t('providersVercelBaseUrlLabel')}
                </label>
                <input
                  type="text"
                  className="zed-settings__input"
                  value={config.vercelBaseUrl}
                  onChange={(e) => onFieldChange('vercelBaseUrl', e.target.value)}
                  placeholder="https://ai-gateway.vercel.sh/v1"
                  style={{ width: '100%' }}
                />
              </div>
            </div>

            <ModelSearchField
              label={t('providersModelVercelLabel')}
              models={effectiveVercelModels}
              value={config.vercelModel}
              savedAt={vercelSavedAt}
              onSelect={(modelId) => {
                onPersistConfig({
                  ...config,
                  activeProvider: 'vercel',
                  vercelModel: modelId,
                });
              }}
            />
            <div>
              <label className="zed-settings__label" htmlFor="vercel-model-id" style={{ display: 'block', marginBottom: 5 }}>
                {t('providersExactIdLabel')}
              </label>
              <input
                id="vercel-model-id"
                type="text"
                className="zed-settings__input"
                value={config.vercelModel}
                onChange={(e) => onFieldChange('vercelModel', e.target.value)}
                placeholder="deepseek/deepseek-chat"
                title={t('providersExactIdTitle')}
                style={{ width: '100%' }}
              />
            </div>
          </>
        );

      case 'cloudflare':
        return (
          <>
            <p className="zed-provider__note">{t('providersCloudflareNote')}</p>

            <div className="zed-provider__toolbar">
              <button
                type="button"
                className="secondary-button"
                disabled={syncingCloudflareModels}
                onClick={onSyncCloudflareModels}
                title={t('providersCloudflareSyncTitle')}
              >
                {syncingCloudflareModels ? t('refreshing') : t('refreshList')}
              </button>
              <button
                type="button"
                className="secondary-button"
                disabled={testingProvider !== null}
                onClick={() => void onRunProbe('cloudflare')}
              >
                {testingProvider === 'cloudflare' ? t('testing') : t('providersTestCloudflare')}
              </button>
            </div>

            <div className="zed-provider__grid">
              <div>
                <label className="zed-settings__label" style={{ display: 'block', marginBottom: 5 }}>
                  {t('providersCloudflareAccountLabel')}
                </label>
                <input
                  type="text"
                  className="zed-settings__input"
                  value={config.cloudflareAccountId}
                  onChange={(e) => onFieldChange('cloudflareAccountId', e.target.value)}
                  placeholder={t('providersCloudflareAccountPlaceholder')}
                  style={{ width: '100%' }}
                />
                {config.cloudflareAccountId ? (
                  <span style={{ fontSize: '11px', color: 'var(--status-running, #4ade80)', display: 'inline-flex', alignItems: 'center', gap: '4px', marginTop: '4px' }}>
                    {t('vaultSaved')}
                  </span>
                ) : null}
              </div>

              <div>
                <div className="settings-row settings-row--stacked">
                  <div className="settings-row__copy">
                    <h3 className="settings-row__title">{t('providersCloudflareTokenLabel')}</h3>
                  </div>
                  <div className="settings-row__control">
                    <div className="settings-credential">
                      <input
                        type={showApiKeys.cloudflare ? 'text' : 'password'}
                        className="ui-field"
                        value={config.cloudflareApiToken}
                        onChange={(e) => onFieldChange('cloudflareApiToken', e.target.value)}
                        placeholder={t('providersCloudflareTokenPlaceholder')}
                        autoComplete="off"
                        spellCheck={false}
                        aria-label={t('providersCloudflareTokenLabel')}
                      />
                      <button
                        type="button"
                        className="settings-control ui-button"
                        onClick={() => onToggleApiKey('cloudflare')}
                        title={showApiKeys.cloudflare ? t('hideApiToken') : t('showApiToken')}
                      >
                        {showApiKeys.cloudflare ? t('hide') : t('show')}
                      </button>
                    </div>
                  </div>
                </div>
                {config.cloudflareApiToken ? (
                  <span style={{ fontSize: '11px', color: 'var(--status-running, #4ade80)', display: 'inline-flex', alignItems: 'center', gap: '4px', marginTop: '4px' }}>
                    {t('vaultProtected')}
                  </span>
                ) : (
                  <span style={{ fontSize: '11px', color: 'var(--text-secondary)', marginTop: '4px', display: 'block' }}>
                    {t('providersCloudflareTokenHint')}
                  </span>
                )}
              </div>
            </div>

            <div className="zed-provider__grid">
              <div>
                <label className="zed-settings__label" style={{ display: 'block', marginBottom: 5 }}>
                  {t('providersCloudflareSlugLabel')}
                </label>
                <input
                  type="text"
                  className="zed-settings__input"
                  value={config.cloudflareGatewaySlug}
                  onChange={(e) => onFieldChange('cloudflareGatewaySlug', e.target.value)}
                  placeholder={t('providersCloudflareSlugPlaceholder')}
                  title={t('providersCloudflareSlugTitle')}
                  style={{ width: '100%' }}
                />
              </div>

              <div>
                <label className="zed-settings__label" style={{ display: 'block', marginBottom: 5 }}>
                  {t('providersCloudflareBaseUrlLabel')}
                </label>
                <input
                  type="text"
                  className="zed-settings__input"
                  value={config.cloudflareBaseUrl}
                  onChange={(e) => onFieldChange('cloudflareBaseUrl', e.target.value)}
                  placeholder="https://api.cloudflare.com/client/v4/accounts"
                  style={{ width: '100%' }}
                />
              </div>
            </div>

            <ModelSearchField
              label={t('providersModelCloudflareLabel')}
              models={effectiveCloudflareModels}
              value={config.cloudflareModel}
              savedAt={cloudflareSavedAt}
              onSelect={(modelId) => {
                onPersistConfig({
                  ...config,
                  activeProvider: 'cloudflare',
                  cloudflareModel: modelId,
                });
              }}
            />
            <div>
              <label className="zed-settings__label" htmlFor="cloudflare-model-id" style={{ display: 'block', marginBottom: 5 }}>
                {t('providersExactIdLabel')}
              </label>
              <input
                id="cloudflare-model-id"
                type="text"
                className="zed-settings__input"
                value={config.cloudflareModel}
                onChange={(e) => onFieldChange('cloudflareModel', e.target.value)}
                placeholder="@cf/meta/llama-3.1-8b-instruct-fp8"
                title={t('providersExactIdTitle')}
                style={{ width: '100%' }}
              />
            </div>
          </>
        );

      case 'antigravity':
        return (
          <>
            <p className="zed-provider__note">
              {t('providersAntigravityNoteBefore')}
              <code>agy</code>
              {t('providersAntigravityNoteAfter')}
            </p>

            <div className="zed-provider__toolbar">
              <button
                type="button"
                className="secondary-button"
                disabled={syncingAntigravityModels}
                onClick={onSyncAntigravityModels}
              >
                {syncingAntigravityModels ? t('refreshing') : t('refreshList')}
              </button>
              <button
                type="button"
                className="secondary-button"
                disabled={testingProvider !== null}
                onClick={() => void onRunProbe('antigravity')}
              >
                {testingProvider === 'antigravity' ? t('testing') : t('providersTestAntigravity')}
              </button>
            </div>

            <ModelSearchField
              label={t('providersModelAntigravityLabel')}
              models={effectiveAntigravityModels}
              value={config.antigravityModel}
              savedAt={antigravitySavedAt}
              onSelect={(modelId) => {
                onPersistConfig({
                  ...config,
                  activeProvider: 'antigravity',
                  antigravityModel: modelId,
                });
              }}
            />
            <div>
              <label
                className="zed-settings__label"
                htmlFor="antigravity-model-id"
                style={{ display: 'block', marginBottom: 5 }}
              >
                {t('providersExactIdLabel')}
              </label>
              <input
                id="antigravity-model-id"
                type="text"
                className="zed-settings__input"
                value={config.antigravityModel}
                onChange={(e) => onFieldChange('antigravityModel', e.target.value)}
                placeholder="gemini-4-hydrogen-low"
                title={t('providersAntigravityExactTitle')}
                style={{ width: '100%' }}
              />
            </div>
          </>
        );

      case 'grok':
        return (
          <>
            <p className="zed-provider__note">
              {t('providersGrokNoteBefore')}
              <strong>api.x.ai</strong>
              {t('providersGrokNoteMid1')}
              <a href="https://console.x.ai" target="_blank" rel="noreferrer">
                console.x.ai
              </a>
              {t('providersGrokNoteMid2')}
              <code>xai-…</code>
              {t('providersGrokNoteAfter')}
            </p>

            <div className="zed-provider__grid">
              <div>
                <div className="settings-row settings-row--stacked">
                  <div className="settings-row__copy">
                    <h3 className="settings-row__title">{t('providersGrokKeyLabel')}</h3>
                  </div>
                  <div className="settings-row__control">
                    <div className="settings-credential">
                      <input
                        type={showApiKeys.grok ? 'text' : 'password'}
                        className="ui-field"
                        value={config.grokApiKey}
                        onChange={(e) => onFieldChange('grokApiKey', e.target.value)}
                        placeholder={t('providersGrokKeyPlaceholder')}
                        autoComplete="off"
                        spellCheck={false}
                        aria-label={t('providersGrokKeyLabel')}
                      />
                      <button
                        type="button"
                        className="settings-control ui-button"
                        onClick={() => onToggleApiKey('grok')}
                        title={showApiKeys.grok ? t('hideApiKey') : t('showApiKey')}
                      >
                        {showApiKeys.grok ? t('hide') : t('show')}
                      </button>
                    </div>
                  </div>
                </div>
                {config.grokApiKey ? (
                  <span style={{ fontSize: '11px', color: 'var(--status-running, #4ade80)', display: 'inline-flex', alignItems: 'center', gap: '4px', marginTop: '4px' }}>
                    {t('vaultProtected')}
                  </span>
                ) : (
                  <span style={{ fontSize: '11px', color: 'var(--text-secondary)', marginTop: '4px', display: 'block' }}>
                    {t('providersGrokKeyHint')}
                  </span>
                )}
              </div>

              <div>
                <label className="zed-settings__label" style={{ display: 'block', marginBottom: 5 }}>
                  {t('providersGrokModelLabel')}
                </label>
                <div style={{ display: 'flex', gap: 8 }}>
                  <input
                    type="text"
                    className="zed-settings__input"
                    value={config.grokModel}
                    onChange={(e) => onFieldChange('grokModel', e.target.value)}
                    placeholder="grok-4.7"
                    title={t('providersGrokModelTitle')}
                    style={{ flex: 1 }}
                  />
                  <button
                    type="button"
                    className="secondary-button"
                    disabled={testingProvider !== null}
                    onClick={() => void onRunProbe('grok')}
                  >
                    {testingProvider === 'grok' ? t('testing') : t('test')}
                  </button>
                </div>
              </div>
            </div>

            <div className="ui-card">
              <div className="ui-card__row settings-row">
                <div className="settings-row__copy">
                  <h3 className="settings-row__title">{t('providersGrokCliCheckbox')}</h3>
                </div>
                <div className="settings-row__control">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={config.grokUseCliSubscription}
                    aria-label={t('providersGrokCliCheckbox')}
                    data-testid="argos-grok-cli-switch"
                    className="ui-switch"
                    disabled={Boolean(config.grokApiKey?.trim())}
                    onClick={() =>
                      onFieldChange('grokUseCliSubscription', !config.grokUseCliSubscription)
                    }
                  >
                    <span aria-hidden="true" className="ui-switch__knob" />
                  </button>
                </div>
              </div>
            </div>
          </>
        );

      case 'local':
      default:
        return <p className="zed-provider__note">{t('providersLocalNote')}</p>;
    }
  };

  return (
    <SettingsMasterDetail
      label={t('providersNavLabel')}
      detailKey={config.activeProvider}
      sidebar={
        <SettingsMasterDetailList
          label={t('providersNavLabel')}
          selectedId={config.activeProvider}
          onSelect={(id) => onFieldChange('activeProvider', id as OperatorProviderId)}
          items={argosProviders.map((provider) => ({
            id: provider.id,
            label: provider.name,
            icon: <BrandLogo engine={provider.id} size={18} />,
            meta:
              config.activeProvider === provider.id ? (
                <span className="qt-chip" data-tone="ok">
                  {t('active')}
                </span>
              ) : null,
          }))}
        />
      }
      detail={
        <>
          <div className="qt-providers-detail__header">
            <div className="qt-providers-detail__title-col">
              <h2 className="settings-group__title">{t('providersHeaderTitle')}</h2>
              <p className="qt-lead" style={{ margin: 0 }}>
                {t('providersHeaderLead')}
              </p>
            </div>
          </div>
          <div className="zed-provider__panel">{renderProviderBody(config.activeProvider)}</div>
          {verifiedChatConnections.length > 0 ? (
            <div className="ui-card" style={{ marginTop: 4 }}>
              <div className="ui-card__row settings-row">
                <div className="settings-row__copy">
                  <h3 className="settings-row__title">{t('providersVerifiedTitle')}</h3>
                  <p>{t('providersVerifiedDesc')}</p>
                </div>
              </div>
              {verifiedChatConnections.map((connection) => {
                const verifiedCount = connection.endpoints.filter(
                  (endpoint) => endpoint.ok && isVerifiedChatEndpoint(endpoint.endpointId)
                ).length;
                return (
                  <div key={connection.connectionId} className="ui-card__row settings-row">
                    <div className="settings-row__copy">
                      <h3 className="settings-row__title">{connection.displayName}</h3>
                      <p>
                        {connection.driverKind} · {connection.authMethod}
                      </p>
                    </div>
                    <div className="settings-row__control">
                      <span className="settings-badge">{t('providersVerifiedBadge')}</span>
                      <span
                        style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginLeft: 8 }}
                      >
                        {verifiedCount === 1
                          ? t('providersEndpointSingle', { count: verifiedCount })
                          : t('providersEndpointPlural', { count: verifiedCount })}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : null}
        </>
      }
    />
  );
};

export const ZedProvidersSection = ArgosProvidersSection;
