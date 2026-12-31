import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { BrowserActuationPolicy, BrowserDomainRule } from '../../../types';
import {
  clearBrowserSessionData,
  getBrowserPolicy,
  isTauriEnvironment,
  updateBrowserPolicy,
  type BrowserPolicyUpdatePatch,
} from '../../../lib/ipc';
import {
  getHtmlOpenTarget,
  setHtmlOpenTarget,
  type HtmlOpenTarget,
} from '../../../lib/htmlPreviewPreference';
import {
  getOpenLinksInBuiltInBrowser,
  setOpenLinksInBuiltInBrowser,
  setTerminalWebLinksTarget,
} from '../../../lib/terminalLinkNav';
import { useMessages } from '../../../lib/i18n';
import { settingsRuntimeMessages } from '../../../lib/i18n/messages/settingsRuntime';
import { SegmentedIndicator } from '../../ui/SegmentedIndicator';
import { BrowserEngineCard } from './BrowserEngineCard';
import './browser-settings.css';

const DEFAULT_DISCARD_POLICY = {
  maxLiveUserTabs: 2,
  maxLiveAgentTabs: 2,
  agentDiscardIdleSecs: 15,
  userDiscardIdleSecs: 45,
  blockMediaInAgentTabs: true,
  blockTrackersInHumanTabs: true,
};

const DEFAULT_POLICY: BrowserActuationPolicy = {
  rules: [],
  autoAllowDiscoveredLoopback: true,
  jsEvalPolicy: 'ask',
  jsEvalAllowedDomains: [],
  allowCrossOriginIframes: false,
  downloadRules: [],
  downloadDir: null,
  discardPolicy: DEFAULT_DISCARD_POLICY,
};

function mergeBrowserPolicy(incoming?: Partial<BrowserActuationPolicy> | null): BrowserActuationPolicy {
  return {
    ...DEFAULT_POLICY,
    ...(incoming ?? {}),
    discardPolicy: {
      ...DEFAULT_DISCARD_POLICY,
      ...(incoming?.discardPolicy ?? {}),
    },
  };
}

let cachedBrowserPolicy: BrowserActuationPolicy | null = null;
let prewarmBrowserPolicyPromise: Promise<void> | null = null;

export function resetBrowserPolicyCacheForTest(): void {
  cachedBrowserPolicy = null;
  prewarmBrowserPolicyPromise = null;
}

export function prewarmBrowserPolicyCache(): void {
  if (!isTauriEnvironment() || cachedBrowserPolicy !== null || prewarmBrowserPolicyPromise) return;
  prewarmBrowserPolicyPromise = getBrowserPolicy()
    .then((res) => {
      if (res?.policy) {
        cachedBrowserPolicy = mergeBrowserPolicy(res.policy);
      }
    })
    .catch((err) => {
      console.warn('[BrowserTab] Failed to prewarm browser policy:', err);
    })
    .finally(() => {
      prewarmBrowserPolicyPromise = null;
    });
}

function ruleDecisionKind(rule: BrowserDomainRule): 'allow' | 'deny' | 'ask' {
  if (rule.decision === 'allow') return 'allow';
  if (typeof rule.decision === 'object' && rule.decision !== null) {
    if ('deny' in rule.decision) return 'deny';
    if ('ask' in rule.decision) return 'ask';
  }
  return 'allow';
}

export const BrowserTab: React.FC = () => {
  const { locale, t } = useMessages(settingsRuntimeMessages);
  const [policy, setPolicy] = useState<BrowserActuationPolicy>(
    () => cachedBrowserPolicy ?? DEFAULT_POLICY
  );
  const [loading, setLoading] = useState<boolean>(() => cachedBrowserPolicy === null);
  const [saving, setSaving] = useState<boolean>(false);
  const [clearingSession, setClearingSession] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [openLinksBuiltIn, setOpenLinksBuiltIn] = useState<boolean>(() =>
    getOpenLinksInBuiltInBrowser()
  );
  const [htmlOpenTarget, setHtmlOpenTargetState] = useState<HtmlOpenTarget>(() =>
    getHtmlOpenTarget()
  );
  const [domainInput, setDomainInput] = useState<string>('');
  const [downloadDomainInput, setDownloadDomainInput] = useState<string>('');
  const mutationEpochRef = useRef<number>(0);

  const jsEvalOptions = useMemo<Array<{ id: 'ask' | 'allow' | 'deny'; label: string }>>(
    () => [
      { id: 'ask', label: t('commonAsk') },
      { id: 'allow', label: t('browserJsEvalOptionAllow') },
      { id: 'deny', label: t('browserJsEvalOptionDeny') },
    ],
    [t]
  );

  const htmlOpenTargetOptions = useMemo<Array<{ id: HtmlOpenTarget; label: string }>>(
    () => [
      { id: 'preview', label: t('browserHtmlOpenTargetPreview') },
      { id: 'browser', label: t('browserHtmlOpenTargetBrowser') },
      { id: 'code', label: t('browserHtmlOpenTargetCode') },
    ],
    [t]
  );

  const loadPolicy = useCallback(async () => {
    if (cachedBrowserPolicy === null) {
      setLoading(true);
    }
    setError(null);
    const loadEpoch = mutationEpochRef.current;
    try {
      if (!isTauriEnvironment()) {
        setPolicy(DEFAULT_POLICY);
        return;
      }
      const res = await getBrowserPolicy();
      if (res?.policy) {
        const next = mergeBrowserPolicy(res.policy);
        if (mutationEpochRef.current === loadEpoch) {
          cachedBrowserPolicy = next;
          setPolicy(next);
        }
      }
    } catch (err) {
      console.warn('[BrowserTab] Failed to load browser policy:', err);
      setError(t('browserPolicyLoadError'));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void loadPolicy();
  }, [loadPolicy]);

  const applyPatch = useCallback(async (patch: BrowserPolicyUpdatePatch, successMessage?: string) => {
    setSaving(true);
    setError(null);
    setNotice(null);
    mutationEpochRef.current += 1;
    try {
      const res = await updateBrowserPolicy(patch);
      if (res?.policy) {
        const next = mergeBrowserPolicy(res.policy);
        cachedBrowserPolicy = next;
        setPolicy(next);
      }
      if (successMessage) setNotice(successMessage);
    } catch (err) {
      console.warn('[BrowserTab] Failed to update browser policy:', err);
      setError(t('browserPolicySaveError'));
    } finally {
      setSaving(false);
    }
  }, [t]);

  const handleToggleBuiltInLinks = () => {
    const next = !openLinksBuiltIn;
    setOpenLinksBuiltIn(next);
    setOpenLinksInBuiltInBrowser(next);
    setTerminalWebLinksTarget(next ? 'internal' : 'external');
  };

  const handleAddDomainRule = (kind: 'allow' | 'deny') => {
    const pattern = domainInput.trim();
    if (!pattern) return;
    setDomainInput('');
    void applyPatch(
      kind === 'allow' ? { addAllowRule: pattern } : { addDenyRule: pattern },
      kind === 'allow'
        ? t('browserDomainAllowedNotice', { pattern })
        : t('browserDomainBlockedNotice', { pattern })
    );
  };

  const handleAddDownloadRule = (kind: 'allow' | 'deny') => {
    const pattern = downloadDomainInput.trim();
    if (!pattern) return;
    setDownloadDomainInput('');
    void applyPatch(
      kind === 'allow' ? { addDownloadAllowRule: pattern } : { addDownloadDenyRule: pattern },
      kind === 'allow'
        ? t('browserDownloadAllowedNotice', { pattern })
        : t('browserDownloadBlockedNotice', { pattern })
    );
  };

  const handleClearSessionData = async () => {
    setClearingSession(true);
    setError(null);
    setNotice(null);
    try {
      const res = await clearBrowserSessionData();
      const count = res?.clearedSurfaces ?? 0;
      setNotice(
        count > 0
          ? t('browserSessionClearedCountNotice', { count })
          : t('browserSessionClearedNotice')
      );
    } catch (err) {
      console.warn('[BrowserTab] Failed to clear browser session data:', err);
      setError(t('browserSessionClearError'));
    } finally {
      setClearingSession(false);
    }
  };

  const domainRules = policy.rules ?? [];
  const downloadRules = policy.downloadRules ?? [];
  const evalDomains = policy.jsEvalAllowedDomains ?? [];
  const discardPolicy = policy.discardPolicy ?? DEFAULT_DISCARD_POLICY;
  const blockTrackersInHumanTabs = discardPolicy.blockTrackersInHumanTabs ?? true;
  const blockMediaInAgentTabs = discardPolicy.blockMediaInAgentTabs ?? true;

  return (
    <div className="browser-settings-tab" data-testid="settings-browser-tab">
      {error && (
        <div className="browser-settings__banner browser-settings__banner--error" role="alert">
          <span>{error}</span>
          <button type="button" className="ghost-button" onClick={() => setError(null)}>
            {t('commonDismiss')}
          </button>
        </div>
      )}
      {notice && (
        <div className="browser-settings__banner" role="status" data-testid="browser-settings-notice">
          <span>{notice}</span>
          <button type="button" className="ghost-button" onClick={() => setNotice(null)}>
            {t('commonClose')}
          </button>
        </div>
      )}

      {/* 0. Pluggable Browser Engine */}
      <BrowserEngineCard />

      {/* 1. Navigation & behavior */}
      <section className="settings-group" aria-labelledby="settings-browser-behavior-title">
        <h2 id="settings-browser-behavior-title" className="settings-group__title">
          {t('browserBehaviorTitle')}
        </h2>
        <div className="ui-card">
          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('browserOpenLinksTitle')}</h3>
              <p>{t('browserOpenLinksDesc')}</p>
            </div>
            <div className="settings-row__control">
              <button
                type="button"
                role="switch"
                aria-checked={openLinksBuiltIn}
                aria-label={t('browserOpenLinksTitle')}
                className="ui-switch"
                data-testid="browser-setting-open-links-switch"
                onClick={handleToggleBuiltInLinks}
              >
                <span aria-hidden="true" className="ui-switch__knob" />
              </button>
            </div>
          </div>

          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('browserHtmlOpenTargetTitle')}</h3>
              <p>{t('browserHtmlOpenTargetDesc')}</p>
            </div>
            <div className="settings-row__control">
              <fieldset aria-label={t('browserHtmlOpenTargetTitle')} className="ui-segmented">
                {htmlOpenTargetOptions.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={htmlOpenTarget === opt.id}
                    className="ui-segmented__item"
                    data-testid={`browser-html-target-${opt.id}`}
                    onClick={() => {
                      setHtmlOpenTargetState(opt.id);
                      setHtmlOpenTarget(opt.id);
                    }}
                  >
                    {htmlOpenTarget === opt.id && (
                      <SegmentedIndicator group="settings-browser-html-target" />
                    )}
                    <span>{opt.label}</span>
                  </button>
                ))}
              </fieldset>
            </div>
          </div>

          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('browserBlockTrackersTitle')}</h3>
              <p>{t('browserBlockTrackersDesc')}</p>
            </div>
            <div className="settings-row__control">
              <button
                type="button"
                role="switch"
                aria-checked={blockTrackersInHumanTabs}
                aria-label={t('browserBlockTrackersTitle')}
                className="ui-switch"
                data-testid="browser-setting-block-trackers-switch"
                disabled={loading || saving}
                onClick={() =>
                  void applyPatch({
                    discardPolicy: {
                      blockTrackersInHumanTabs: !blockTrackersInHumanTabs,
                    },
                  })
                }
              >
                <span aria-hidden="true" className="ui-switch__knob" />
              </button>
            </div>
          </div>

          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('browserAgentMediaBlockTitle')}</h3>
              <p>{t('browserAgentMediaBlockDesc')}</p>
            </div>
            <div className="settings-row__control">
              <button
                type="button"
                role="switch"
                aria-checked={blockMediaInAgentTabs}
                aria-label={t('browserAgentMediaBlockTitle')}
                className="ui-switch"
                data-testid="browser-setting-agent-media-switch"
                disabled={loading || saving}
                onClick={() =>
                  void applyPatch({
                    discardPolicy: {
                      blockMediaInAgentTabs: !blockMediaInAgentTabs,
                    },
                  })
                }
              >
                <span aria-hidden="true" className="ui-switch__knob" />
              </button>
            </div>
          </div>

          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('browserAutoLoopbackTitle')}</h3>
              <p>{t('browserAutoLoopbackDesc')}</p>
            </div>
            <div className="settings-row__control">
              <button
                type="button"
                role="switch"
                aria-checked={policy.autoAllowDiscoveredLoopback}
                aria-label={t('browserAutoLoopbackTitle')}
                className="ui-switch"
                disabled={loading || saving}
                onClick={() =>
                  void applyPatch({
                    autoAllowDiscoveredLoopback: !policy.autoAllowDiscoveredLoopback,
                  })
                }
              >
                <span aria-hidden="true" className="ui-switch__knob" />
              </button>
            </div>
          </div>

          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('browserCrossOriginTitle')}</h3>
              <p>{t('browserCrossOriginDesc')}</p>
            </div>
            <div className="settings-row__control">
              <button
                type="button"
                role="switch"
                aria-checked={policy.allowCrossOriginIframes}
                aria-label={t('browserCrossOriginTitle')}
                className="ui-switch"
                disabled={loading || saving}
                onClick={() =>
                  void applyPatch({
                    allowCrossOriginIframes: !policy.allowCrossOriginIframes,
                  })
                }
              >
                <span aria-hidden="true" className="ui-switch__knob" />
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* 2. Agent JavaScript execution */}
      <section className="settings-group" aria-labelledby="settings-browser-jseval-title">
        <h2 id="settings-browser-jseval-title" className="settings-group__title">
          {t('browserJsEvalTitle')}
        </h2>
        <div className="ui-card">
          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('browserJsEvalPolicyTitle')}</h3>
              <p>{t('browserJsEvalPolicyDesc')}</p>
            </div>
            <div className="settings-row__control">
              <fieldset aria-label={t('browserJsEvalPolicyTitle')} className="ui-segmented">
                {jsEvalOptions.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={policy.jsEvalPolicy === opt.id}
                    className="ui-segmented__item"
                    data-testid={`browser-jseval-${opt.id}`}
                    disabled={loading || saving}
                    onClick={() => void applyPatch({ jsEvalPolicy: opt.id })}
                  >
                    {policy.jsEvalPolicy === opt.id && (
                      <SegmentedIndicator group="settings-browser-jseval" />
                    )}
                    <span>{opt.label}</span>
                  </button>
                ))}
              </fieldset>
            </div>
          </div>

          {evalDomains.length > 0 && (
            <div className="ui-card__row settings-row settings-row--stacked">
              <div className="settings-row__copy">
                <h3 className="settings-row__title">{t('browserJsEvalAllowedDomainsTitle')}</h3>
              </div>
              <div className="browser-settings__chips">
                {evalDomains.map((domain) => (
                  <span key={domain} className="browser-settings__chip">
                    <code>{domain}</code>
                    <button
                      type="button"
                      aria-label={t('browserRemoveDomainAria', { domain })}
                      className="browser-settings__chip-rm"
                      disabled={saving}
                      onClick={() => void applyPatch({ removeJsEvalDomain: domain })}
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      </section>

      {/* 3. Domain rules */}
      <section className="settings-group" aria-labelledby="settings-browser-domains-title">
        <h2 id="settings-browser-domains-title" className="settings-group__title">
          {t('browserDomainsTitle')}
        </h2>
        <div className="ui-card">
          <div className="ui-card__row settings-row settings-row--stacked">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('browserAddDomainTitle')}</h3>
              <p>
                {t('browserAddDomainExamplesPrefix')} <code>localhost:3000</code>,{' '}
                <code>{locale === 'es' ? 'staging.miapp.com' : 'staging.myapp.com'}</code>{' '}
                {t('browserAddDomainExamplesOr')}{' '}
                <code>{locale === 'es' ? '*.miapp.com' : '*.myapp.com'}</code>.
              </p>
            </div>
            <div className="browser-settings__rule-form">
              <input
                type="text"
                className="ui-field browser-settings__input"
                data-testid="browser-domain-rule-input"
                placeholder={t('browserDomainInputPlaceholder')}
                value={domainInput}
                disabled={loading || saving}
                onChange={(e) => setDomainInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleAddDomainRule('allow');
                  }
                }}
              />
              <button
                type="button"
                className="primary-button browser-settings__action-btn"
                data-testid="browser-domain-allow-btn"
                disabled={loading || saving || !domainInput.trim()}
                onClick={() => handleAddDomainRule('allow')}
              >
                {t('commonAllow')}
              </button>
              <button
                type="button"
                className="secondary-button browser-settings__action-btn"
                data-testid="browser-domain-deny-btn"
                disabled={loading || saving || !domainInput.trim()}
                onClick={() => handleAddDomainRule('deny')}
              >
                {t('commonBlock')}
              </button>
            </div>
          </div>

          {domainRules.length === 0 ? (
            <div className="ui-card__row settings-row">
              <p className="browser-settings__empty">
                {t('browserDomainsEmpty')}
              </p>
            </div>
          ) : (
            domainRules.map((rule) => {
              const kind = ruleDecisionKind(rule);
              return (
                <div key={rule.pattern} className="ui-card__row settings-row browser-settings__rule-row">
                  <div className="browser-settings__rule-meta">
                    <span className={`browser-settings__badge browser-settings__badge--${kind}`}>
                      {kind === 'deny'
                        ? t('commonBlocked')
                        : kind === 'ask'
                        ? t('commonAsk')
                        : t('commonAllowed')}
                    </span>
                    <code className="browser-settings__pattern">{rule.pattern}</code>
                  </div>
                  <button
                    type="button"
                    className="secondary-button browser-settings__rm-btn"
                    disabled={saving}
                    onClick={() => void applyPatch({ removeRule: rule.pattern })}
                  >
                    {t('commonRemove')}
                  </button>
                </div>
              );
            })
          )}
        </div>
      </section>

      {/* 4. Download guardrails */}
      <section className="settings-group" aria-labelledby="settings-browser-downloads-title">
        <h2 id="settings-browser-downloads-title" className="settings-group__title">
          {t('browserDownloadsTitle')}
        </h2>
        <div className="ui-card">
          <div className="ui-card__row settings-row settings-row--stacked">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('browserDownloadRulesTitle')}</h3>
              <p>
                {t('browserDownloadRulesDescBefore')} <code>blob:</code>{' '}
                {t('browserDownloadRulesDescMiddle')} <code>data:</code>{' '}
                {t('browserDownloadRulesDescAfter')}
              </p>
            </div>
            <div className="browser-settings__rule-form">
              <input
                type="text"
                className="ui-field browser-settings__input"
                data-testid="browser-download-rule-input"
                placeholder={t('browserDownloadInputPlaceholder')}
                value={downloadDomainInput}
                disabled={loading || saving}
                onChange={(e) => setDownloadDomainInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleAddDownloadRule('allow');
                  }
                }}
              />
              <button
                type="button"
                className="primary-button browser-settings__action-btn"
                data-testid="browser-download-allow-btn"
                disabled={loading || saving || !downloadDomainInput.trim()}
                onClick={() => handleAddDownloadRule('allow')}
              >
                {t('commonAllow')}
              </button>
              <button
                type="button"
                className="secondary-button browser-settings__action-btn"
                data-testid="browser-download-deny-btn"
                disabled={loading || saving || !downloadDomainInput.trim()}
                onClick={() => handleAddDownloadRule('deny')}
              >
                {t('commonBlock')}
              </button>
            </div>
          </div>

          {downloadRules.length === 0 ? (
            <div className="ui-card__row settings-row">
              <p className="browser-settings__empty">
                {t('browserDownloadsEmpty')}
              </p>
            </div>
          ) : (
            downloadRules.map((rule) => {
              const kind = ruleDecisionKind(rule);
              return (
                <div key={rule.pattern} className="ui-card__row settings-row browser-settings__rule-row">
                  <div className="browser-settings__rule-meta">
                    <span className={`browser-settings__badge browser-settings__badge--${kind}`}>
                      {kind === 'deny' ? t('commonBlocked') : t('commonAllowed')}
                    </span>
                    <code className="browser-settings__pattern">{rule.pattern}</code>
                  </div>
                  <button
                    type="button"
                    className="secondary-button browser-settings__rm-btn"
                    disabled={saving}
                    onClick={() => void applyPatch({ removeDownloadRule: rule.pattern })}
                  >
                    {t('commonRemove')}
                  </button>
                </div>
              );
            })
          )}
        </div>
      </section>

      {/* 5. Session data */}
      <section className="settings-group" aria-labelledby="settings-browser-data-title">
        <h2 id="settings-browser-data-title" className="settings-group__title">
          {t('browserDataTitle')}
        </h2>
        <div className="ui-card">
          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('browserClearDataTitle')}</h3>
              <p>{t('browserClearDataDesc')}</p>
            </div>
            <div className="settings-row__control">
              <button
                type="button"
                className="secondary-button browser-settings__action-btn"
                data-testid="browser-clear-session-btn"
                disabled={clearingSession}
                onClick={() => void handleClearSessionData()}
              >
                {clearingSession ? t('browserClearingData') : t('browserClearDataButton')}
              </button>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
};
