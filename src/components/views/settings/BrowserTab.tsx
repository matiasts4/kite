import React, { useCallback, useEffect, useState } from 'react';
import type { BrowserActuationPolicy, BrowserDomainRule } from '../../../types';
import {
  clearBrowserSessionData,
  getBrowserPolicy,
  isTauriEnvironment,
  updateBrowserPolicy,
  type BrowserPolicyUpdatePatch,
} from '../../../lib/ipc';
import {
  getOpenLinksInBuiltInBrowser,
  setOpenLinksInBuiltInBrowser,
  setTerminalWebLinksTarget,
} from '../../../lib/terminalLinkNav';
import { SegmentedIndicator } from '../../ui/SegmentedIndicator';
import './browser-settings.css';

const DEFAULT_POLICY: BrowserActuationPolicy = {
  rules: [],
  autoAllowDiscoveredLoopback: true,
  jsEvalPolicy: 'ask',
  jsEvalAllowedDomains: [],
  allowCrossOriginIframes: false,
  downloadRules: [],
  downloadDir: null,
};

const JS_EVAL_OPTIONS: Array<{ id: 'ask' | 'allow' | 'deny'; label: string }> = [
  { id: 'ask', label: 'Preguntar' },
  { id: 'allow', label: 'Permitir' },
  { id: 'deny', label: 'Denegar' },
];

function ruleDecisionKind(rule: BrowserDomainRule): 'allow' | 'deny' | 'ask' {
  if (rule.decision === 'allow') return 'allow';
  if (typeof rule.decision === 'object' && rule.decision !== null) {
    if ('deny' in rule.decision) return 'deny';
    if ('ask' in rule.decision) return 'ask';
  }
  return 'allow';
}

export const BrowserTab: React.FC = () => {
  const [policy, setPolicy] = useState<BrowserActuationPolicy>(DEFAULT_POLICY);
  const [loading, setLoading] = useState<boolean>(true);
  const [saving, setSaving] = useState<boolean>(false);
  const [clearingSession, setClearingSession] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [openLinksBuiltIn, setOpenLinksBuiltIn] = useState<boolean>(() =>
    getOpenLinksInBuiltInBrowser()
  );
  const [domainInput, setDomainInput] = useState<string>('');
  const [downloadDomainInput, setDownloadDomainInput] = useState<string>('');

  const loadPolicy = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      if (!isTauriEnvironment()) {
        setPolicy(DEFAULT_POLICY);
        return;
      }
      const res = await getBrowserPolicy();
      if (res?.policy) {
        setPolicy({ ...DEFAULT_POLICY, ...res.policy });
      }
    } catch (err) {
      console.warn('[BrowserTab] Failed to load browser policy:', err);
      setError('No se pudo cargar la política del navegador.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadPolicy();
  }, [loadPolicy]);

  const applyPatch = useCallback(async (patch: BrowserPolicyUpdatePatch, successMessage?: string) => {
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const res = await updateBrowserPolicy(patch);
      if (res?.policy) {
        setPolicy({ ...DEFAULT_POLICY, ...res.policy });
      }
      if (successMessage) setNotice(successMessage);
    } catch (err) {
      console.warn('[BrowserTab] Failed to update browser policy:', err);
      setError('No se pudo guardar la configuración del navegador.');
    } finally {
      setSaving(false);
    }
  }, []);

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
      kind === 'allow' ? `Dominio permitido: ${pattern}` : `Dominio bloqueado: ${pattern}`
    );
  };

  const handleAddDownloadRule = (kind: 'allow' | 'deny') => {
    const pattern = downloadDomainInput.trim();
    if (!pattern) return;
    setDownloadDomainInput('');
    void applyPatch(
      kind === 'allow' ? { addDownloadAllowRule: pattern } : { addDownloadDenyRule: pattern },
      kind === 'allow'
        ? `Descargas permitidas para ${pattern}`
        : `Descargas bloqueadas para ${pattern}`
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
          ? `Se limpiaron cookies, almacenamiento y caché en ${count} pestaña(s).`
          : 'Se limpiaron los datos de sesión del navegador integrado.'
      );
    } catch (err) {
      console.warn('[BrowserTab] Failed to clear browser session data:', err);
      setError('No se pudieron limpiar los datos de sesión del navegador.');
    } finally {
      setClearingSession(false);
    }
  };

  const domainRules = policy.rules ?? [];
  const downloadRules = policy.downloadRules ?? [];
  const evalDomains = policy.jsEvalAllowedDomains ?? [];

  return (
    <div className="browser-settings-tab" data-testid="settings-browser-tab">
      {error && (
        <div className="browser-settings__banner browser-settings__banner--error" role="alert">
          <span>{error}</span>
          <button type="button" className="ghost-button" onClick={() => setError(null)}>
            Descartar
          </button>
        </div>
      )}
      {notice && (
        <div className="browser-settings__banner" role="status" data-testid="browser-settings-notice">
          <span>{notice}</span>
          <button type="button" className="ghost-button" onClick={() => setNotice(null)}>
            Cerrar
          </button>
        </div>
      )}

      {/* 1. Navegación y comportamiento */}
      <section className="settings-group" aria-labelledby="settings-browser-behavior-title">
        <h2 id="settings-browser-behavior-title" className="settings-group__title">
          Comportamiento y enlaces
        </h2>
        <div className="ui-card">
          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">Abrir enlaces web en el navegador integrado</h3>
              <p>
                Abre enlaces http(s) del chat y terminal en el panel derecho de Kite en lugar de salir al navegador externo.
              </p>
            </div>
            <div className="settings-row__control">
              <button
                type="button"
                role="switch"
                aria-checked={openLinksBuiltIn}
                aria-label="Abrir enlaces web en el navegador integrado"
                className="ui-switch"
                data-testid="browser-setting-open-links-switch"
                onClick={handleToggleBuiltInLinks}
              />
            </div>
          </div>

          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">Permitir servidores locales detectados automáticamente</h3>
              <p>
                Autoriza de forma automática los puertos de desarrollo locales descubiertos (Vite, Next, localhost) para los agentes.
              </p>
            </div>
            <div className="settings-row__control">
              <button
                type="button"
                role="switch"
                aria-checked={policy.autoAllowDiscoveredLoopback}
                aria-label="Permitir servidores locales detectados automáticamente"
                className="ui-switch"
                disabled={loading || saving}
                onClick={() =>
                  void applyPatch({
                    autoAllowDiscoveredLoopback: !policy.autoAllowDiscoveredLoopback,
                  })
                }
              />
            </div>
          </div>

          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">Permitir iframes entre orígenes</h3>
              <p>Permite inspeccionar marcos embebidos de terceros durante automatizaciones del agente.</p>
            </div>
            <div className="settings-row__control">
              <button
                type="button"
                role="switch"
                aria-checked={policy.allowCrossOriginIframes}
                aria-label="Permitir iframes entre orígenes"
                className="ui-switch"
                disabled={loading || saving}
                onClick={() =>
                  void applyPatch({
                    allowCrossOriginIframes: !policy.allowCrossOriginIframes,
                  })
                }
              />
            </div>
          </div>
        </div>
      </section>

      {/* 2. Ejecución de JavaScript */}
      <section className="settings-group" aria-labelledby="settings-browser-jseval-title">
        <h2 id="settings-browser-jseval-title" className="settings-group__title">
          Ejecución de JavaScript por agentes
        </h2>
        <div className="ui-card">
          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">Política de JS eval</h3>
              <p>Controla si un agente puede ejecutar scripts arbitrarios dentro de una página.</p>
            </div>
            <div className="settings-row__control">
              <fieldset aria-label="Política de JS eval" className="ui-segmented">
                {JS_EVAL_OPTIONS.map((opt) => (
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
                <h3 className="settings-row__title">Dominios autorizados para JS eval</h3>
              </div>
              <div className="browser-settings__chips">
                {evalDomains.map((domain) => (
                  <span key={domain} className="browser-settings__chip">
                    <code>{domain}</code>
                    <button
                      type="button"
                      aria-label={`Quitar ${domain}`}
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

      {/* 3. Reglas de dominios */}
      <section className="settings-group" aria-labelledby="settings-browser-domains-title">
        <h2 id="settings-browser-domains-title" className="settings-group__title">
          Reglas de dominios (navegación y actuación)
        </h2>
        <div className="ui-card">
          <div className="ui-card__row settings-row settings-row--stacked">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">Agregar dominio o puerto local</h3>
              <p>
                Ejemplos: <code>localhost:3000</code>, <code>staging.miapp.com</code> o <code>*.miapp.com</code>.
              </p>
            </div>
            <div className="browser-settings__rule-form">
              <input
                type="text"
                className="ui-field browser-settings__input"
                data-testid="browser-domain-rule-input"
                placeholder="localhost:5173 o ejemplo.com"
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
                Permitir
              </button>
              <button
                type="button"
                className="secondary-button browser-settings__action-btn"
                data-testid="browser-domain-deny-btn"
                disabled={loading || saving || !domainInput.trim()}
                onClick={() => handleAddDomainRule('deny')}
              >
                Bloquear
              </button>
            </div>
          </div>

          {domainRules.length === 0 ? (
            <div className="ui-card__row settings-row">
              <p className="browser-settings__empty">
                No hay reglas personalizadas. Los sitios externos solicitarán aprobación antes de actuar.
              </p>
            </div>
          ) : (
            domainRules.map((rule) => {
              const kind = ruleDecisionKind(rule);
              return (
                <div key={rule.pattern} className="ui-card__row settings-row browser-settings__rule-row">
                  <div className="browser-settings__rule-meta">
                    <span className={`browser-settings__badge browser-settings__badge--${kind}`}>
                      {kind === 'deny' ? 'Bloqueado' : kind === 'ask' ? 'Preguntar' : 'Permitido'}
                    </span>
                    <code className="browser-settings__pattern">{rule.pattern}</code>
                  </div>
                  <button
                    type="button"
                    className="secondary-button browser-settings__rm-btn"
                    disabled={saving}
                    onClick={() => void applyPatch({ removeRule: rule.pattern })}
                  >
                    Eliminar
                  </button>
                </div>
              );
            })
          )}
        </div>
      </section>

      {/* 4. Guardrails de descargas */}
      <section className="settings-group" aria-labelledby="settings-browser-downloads-title">
        <h2 id="settings-browser-downloads-title" className="settings-group__title">
          Protección de descargas
        </h2>
        <div className="ui-card">
          <div className="ui-card__row settings-row settings-row--stacked">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">Reglas de descarga por dominio</h3>
              <p>
                Los ejecutables y archivos activos (.exe, .ps1, .bat, .msi, .svg) se bloquean automáticamente bajo control de agente; los orígenes <code>blob:</code> y <code>data:</code> siempre piden aprobación única.
              </p>
            </div>
            <div className="browser-settings__rule-form">
              <input
                type="text"
                className="ui-field browser-settings__input"
                data-testid="browser-download-rule-input"
                placeholder="cdn.ejemplo.com"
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
                Permitir
              </button>
              <button
                type="button"
                className="secondary-button browser-settings__action-btn"
                data-testid="browser-download-deny-btn"
                disabled={loading || saving || !downloadDomainInput.trim()}
                onClick={() => handleAddDownloadRule('deny')}
              >
                Bloquear
              </button>
            </div>
          </div>

          {downloadRules.length === 0 ? (
            <div className="ui-card__row settings-row">
              <p className="browser-settings__empty">
                Sin dominios de descarga configurados. Las descargas iniciadas por agentes requerirán confirmación.
              </p>
            </div>
          ) : (
            downloadRules.map((rule) => {
              const kind = ruleDecisionKind(rule);
              return (
                <div key={rule.pattern} className="ui-card__row settings-row browser-settings__rule-row">
                  <div className="browser-settings__rule-meta">
                    <span className={`browser-settings__badge browser-settings__badge--${kind}`}>
                      {kind === 'deny' ? 'Bloqueado' : 'Permitido'}
                    </span>
                    <code className="browser-settings__pattern">{rule.pattern}</code>
                  </div>
                  <button
                    type="button"
                    className="secondary-button browser-settings__rm-btn"
                    disabled={saving}
                    onClick={() => void applyPatch({ removeDownloadRule: rule.pattern })}
                  >
                    Eliminar
                  </button>
                </div>
              );
            })
          )}
        </div>
      </section>

      {/* 5. Datos de sesión */}
      <section className="settings-group" aria-labelledby="settings-browser-data-title">
        <h2 id="settings-browser-data-title" className="settings-group__title">
          Datos de navegación
        </h2>
        <div className="ui-card">
          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">Limpiar cookies, caché y almacenamiento local</h3>
              <p>Elimina sesiones guardadas del navegador integrado para reiniciar pruebas limpias.</p>
            </div>
            <div className="settings-row__control">
              <button
                type="button"
                className="secondary-button browser-settings__action-btn"
                data-testid="browser-clear-session-btn"
                disabled={clearingSession}
                onClick={() => void handleClearSessionData()}
              >
                {clearingSession ? 'Limpiando…' : 'Limpiar datos'}
              </button>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
};
