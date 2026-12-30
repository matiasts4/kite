import React, { useEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useMessages } from '../../../lib/i18n';
import { agentBundleModalMessages } from '../../../lib/i18n/messages/agentBundleModal';
import { RECOMMENDED_SPECIALIST_TEMPLATES } from './agentPresets';
import type { CuratedAgentTemplate } from './types';

export interface AgentBundleModalProps {
  isOpen: boolean;
  agentId: string;
  agentName: string;
  onClose: () => void;
  onImported?: () => void;
}

const RECOMMENDED_IDS = new Set([
  'git-steward',
  'spec-keeper',
  'verifier',
  'ship-guard',
  'discovery-architect',
]);

export const AgentBundleModal: React.FC<AgentBundleModalProps> = ({
  isOpen,
  agentId,
  agentName,
  onClose,
  onImported,
}) => {
  const { t } = useMessages(agentBundleModalMessages);
  const [exportedJson, setExportedJson] = useState<string>('');
  const [importJson, setImportJson] = useState<string>('');
  const [templates, setTemplates] = useState<CuratedAgentTemplate[]>([]);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setError(null);
    setStatus(null);
    void invoke<{ templates?: CuratedAgentTemplate[] }>('list_curated_agent_templates')
      .then((res) => setTemplates(res?.templates ?? []))
      .catch((err) => {
        console.warn('[AgentBundleModal] Failed to load curated templates:', err);
      });
  }, [isOpen]);

  const recommendedTemplates = useMemo(() => {
    const fromBackend = templates.filter((t) => RECOMMENDED_IDS.has(t.id));
    if (fromBackend.length > 0) return fromBackend;
    return RECOMMENDED_SPECIALIST_TEMPLATES.map((p) => ({
      id: p.id,
      name: p.name,
      engine: p.engine,
      roleBadge: p.roleBadge,
      summary: p.summary,
      brief: p.brief,
      toolPolicies: {},
      knowledgePackGlobs: [],
    }));
  }, [templates]);

  const coreTemplates = useMemo(
    () => templates.filter((t) => !RECOMMENDED_IDS.has(t.id)),
    [templates]
  );

  if (!isOpen) return null;

  const handleExport = async () => {
    setBusy(true);
    setError(null);
    try {
      const bundle = await invoke<Record<string, unknown>>('export_agent_bundle', {
        request: { agentId },
      });
      setExportedJson(JSON.stringify(bundle, null, 2));
      setStatus(t('bundleExportSuccess'));
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : t('bundleExportError'));
    } finally {
      setBusy(false);
    }
  };

  const handleFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setError(null);
    try {
      const content = await file.text();
      setImportJson(content);
      setStatus(t('bundleFileLoaded', { name: file.name }));
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : t('bundleFileReadError'));
    }
  };

  const handleImport = async () => {
    if (!importJson.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const parsed = JSON.parse(importJson);
      const res = await invoke<{
        soulImported?: boolean;
        importedRoutineCount?: number;
      }>('import_agent_bundle', { request: { bundle: parsed } });
      const parts: string[] = [];
      if (res?.soulImported) {
        parts.push(t('bundleImportDetailSoul'));
      }
      if (typeof res?.importedRoutineCount === 'number' && res.importedRoutineCount > 0) {
        parts.push(t('bundleImportDetailRoutines', { count: res.importedRoutineCount }));
      }
      setStatus(
        parts.length > 0
          ? t('bundleImportSuccessDetail', { details: parts.join(', ') })
          : t('bundleImportSuccess'),
      );
      setImportJson('');
      onImported?.();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : t('bundleImportError'));
    } finally {
      setBusy(false);
    }
  };

  const handleInstallCuratedTemplate = async (templateId: string, templateName: string) => {
    setBusy(true);
    setError(null);
    try {
      const res = await invoke<{
        installed?: boolean;
        created?: boolean;
        readinessScore?: number;
      }>('install_curated_agent_template', {
        request: { templateId },
      });
      const scoreSuffix =
        typeof res?.readinessScore === 'number'
          ? t('bundleScoreSuffix', { score: res.readinessScore })
          : '';
      setStatus(
        res?.created === false
          ? t('bundleTemplateUpdated', { name: templateName, scoreSuffix })
          : t('bundleTemplateInstalled', { name: templateName, scoreSuffix })
      );
      onImported?.();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : t('bundleTemplateError'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="notif-modal-backdrop agent-modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="notif-modal-dialog ui-card agent-modal-dialog"
        role="dialog"
        aria-label={t('bundleDialogAria', { agentName })}
      >
        <div className="agent-playbooks__run-header">
          <div>
            <strong>{t('bundleTitle')}</strong>
            <p className="agent-knowledge__meta">
              {t('bundleSubtitle')}
            </p>
          </div>
          <button type="button" className="chrome-button" onClick={onClose}>
            {t('close')}
          </button>
        </div>

        {error ? (
          <p className="agent-feedback agent-feedback--error" role="alert">
            {error}
          </p>
        ) : null}
        {status ? (
          <p className="agent-feedback" role="status">
            {status}
          </p>
        ) : null}

        <div className="agent-modal-section">
          <div className="agent-modal-row">
            <button type="button" className="primary-button" disabled={busy} onClick={() => void handleExport()}>
              {t('bundleExportBtn', { agentName })}
            </button>
          </div>
          {exportedJson ? (
            <textarea
              aria-label={t('bundleExportedTextareaAria')}
              readOnly
              rows={6}
              className="ui-field agent-modal-textarea"
              value={exportedJson}
            />
          ) : null}
        </div>

        <div className="agent-modal-section">
          <span className="ui-eyebrow">{t('bundleImportTitle')}</span>
          <textarea
            aria-label={t('bundleImportTextareaAria')}
            rows={4}
            className="ui-field agent-modal-textarea"
            placeholder='{"schema":"kite-agent/v1","agent":{...}}'
            value={importJson}
            onChange={(e) => setImportJson(e.currentTarget.value)}
          />
          <div className="agent-modal-row">
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,.kite-agent.json,application/json"
              aria-label={t('bundleLoadFileAria')}
              style={{ display: 'none' }}
              onChange={(e) => void handleFileChange(e)}
            />
            <button
              type="button"
              className="chrome-button"
              disabled={busy}
              onClick={() => fileInputRef.current?.click()}
            >
              {t('bundleLoadFileBtn')}
            </button>
            <button
              type="button"
              className="secondary-button"
              disabled={busy || !importJson.trim()}
              onClick={() => void handleImport()}
            >
              {t('bundleImportBtn')}
            </button>
          </div>
        </div>

        <div className="agent-modal-section">
          <span className="ui-eyebrow">{t('bundleRecommendedHeading')}</span>
          {recommendedTemplates.map((tpl) => (
            <div key={tpl.id} className="agent-knowledge__item ui-card">
              <div className="agent-knowledge__item-info">
                <strong>{tpl.name}</strong>
                <span className="agent-knowledge__meta">
                  {tpl.engine} · {tpl.summary}
                </span>
              </div>
              <button
                type="button"
                className="primary-button"
                disabled={busy}
                onClick={() => void handleInstallCuratedTemplate(tpl.id, tpl.name)}
              >
                {t('bundleInstallTemplateBtn', { name: tpl.name })}
              </button>
            </div>
          ))}
        </div>

        {coreTemplates.length > 0 ? (
          <div className="agent-modal-section">
            <span className="ui-eyebrow">{t('bundleCoreHeading')}</span>
            {coreTemplates.map((tpl) => (
              <div key={tpl.id} className="agent-knowledge__item ui-card">
                <div className="agent-knowledge__item-info">
                  <strong>{tpl.name}</strong>
                  <span className="agent-knowledge__meta">
                    {tpl.engine} · {tpl.summary}
                  </span>
                </div>
                <button
                  type="button"
                  className="chrome-button"
                  disabled={busy}
                  onClick={() => void handleInstallCuratedTemplate(tpl.id, tpl.name)}
                >
                  {t('bundleCreateFromTemplateBtn')}
                </button>
              </div>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
};
