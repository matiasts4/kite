import React, { useEffect, useMemo, useState } from 'react';
import { invokeCommand } from '../../../lib/ipc/core';
import { installAgentTemplateWithParts } from '../../../lib/ipc/agentTemplates';
import type { AgentProfile } from '../../../types';
import { SelectMenu } from '../../ui/SelectMenu';
import { useMessages } from '../../../lib/i18n';
import { agentControlPanelMessages } from '../../../lib/i18n/messages/agentControlPanel';
import { BrandLogo, TEAMMATE_ENGINE_IDS, getEngineDisplayName } from './engineMetadata';
import './agent-templates.css';

export interface AgentOfferPayload {
  templateId?: string;
  name: string;
  engine?: string;
  roleBadge?: string;
  summary?: string;
  brief?: string;
  watches?: string;
  does?: string;
  reports?: string;
  enabledSkillIds?: string[];
  enabledRoutineIds?: string[];
}

export interface ParsedAgentOfferBlock {
  raw: string;
  start: number;
  end: number;
  offer: AgentOfferPayload;
}

function normalizeOfferPayload(parsed: unknown): AgentOfferPayload | null {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null;
  }
  const obj = parsed as Record<string, unknown>;
  const templateId =
    typeof obj.templateId === 'string' && obj.templateId.trim().length > 0
      ? obj.templateId.trim()
      : undefined;
  const rawName = typeof obj.name === 'string' ? obj.name.trim() : '';
  const name = rawName || templateId || '';
  if (!name) {
    return null;
  }
  const toStringList = (val: unknown): string[] | undefined => {
    if (!Array.isArray(val)) return undefined;
    const cleaned = val
      .filter((item): item is string => typeof item === 'string')
      .map((s) => s.trim())
      .filter(Boolean);
    return cleaned.length > 0 ? cleaned : undefined;
  };
  return {
    templateId,
    name,
    engine: typeof obj.engine === 'string' ? obj.engine.trim() : undefined,
    roleBadge: typeof obj.roleBadge === 'string' ? obj.roleBadge.trim() : undefined,
    summary: typeof obj.summary === 'string' ? obj.summary.trim() : undefined,
    brief: typeof obj.brief === 'string' ? obj.brief.trim() : undefined,
    watches: typeof obj.watches === 'string' ? obj.watches.trim() : undefined,
    does: typeof obj.does === 'string' ? obj.does.trim() : undefined,
    reports: typeof obj.reports === 'string' ? obj.reports.trim() : undefined,
    enabledSkillIds: toStringList(obj.enabledSkillIds),
    enabledRoutineIds: toStringList(obj.enabledRoutineIds),
  };
}

export function parseAgentOfferBlocks(markdown: string): ParsedAgentOfferBlock[] {
  if (!markdown) return [];
  const results: ParsedAgentOfferBlock[] = [];
  const patterns = [
    /:::agent-offer\s*(\{[\s\S]*?\})\s*:::/g,
    /```kite-agent-offer\s*\r?\n([\s\S]*?)\r?\n```/g,
  ];

  for (const re of patterns) {
    let match: RegExpExecArray | null;
    while ((match = re.exec(markdown)) !== null) {
      const jsonText = (match[1] ?? '').trim();
      if (!jsonText) continue;
      try {
        const parsed = JSON.parse(jsonText);
        const offer = normalizeOfferPayload(parsed);
        if (offer) {
          results.push({
            raw: match[0],
            start: match.index,
            end: match.index + match[0].length,
            offer,
          });
        }
      } catch (err) {
        console.warn('[AgentOfferCard] Ignoring invalid agent-offer JSON block:', err);
      }
    }
  }

  results.sort((a, b) => a.start - b.start);
  return results;
}

export function stripAgentOfferBlocks(markdown: string): string {
  const blocks = parseAgentOfferBlocks(markdown);
  if (blocks.length === 0) return markdown;
  let out = '';
  let cursor = 0;
  for (const b of blocks) {
    if (b.start >= cursor) {
      out += markdown.slice(cursor, b.start);
      cursor = b.end;
    }
  }
  out += markdown.slice(cursor);
  return out.trim();
}

export interface AgentOfferCardProps {
  offer: AgentOfferPayload;
  workspacePath?: string | null;
  onCreated?: (agent: AgentProfile) => void;
  onCustomize?: (offer: AgentOfferPayload) => void;
  onDismiss?: () => void;
}

export const AgentOfferCard: React.FC<AgentOfferCardProps> = ({
  offer,
  workspacePath = null,
  onCreated,
  onCustomize,
  onDismiss,
}) => {
  const { t } = useMessages(agentControlPanelMessages);
  const [customizing, setCustomizing] = useState(false);
  const [name, setName] = useState(offer.name);
  const [engine, setEngine] = useState(offer.engine || 'antigravity');
  const [creating, setCreating] = useState(false);
  const [createdAgent, setCreatedAgent] = useState<AgentProfile | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const engineRows = useMemo(
    () =>
      TEAMMATE_ENGINE_IDS.map((id) => ({
        id,
        title: getEngineDisplayName(id),
        engine: id,
      })),
    [],
  );

  useEffect(() => {
    setName(offer.name);
    setEngine(offer.engine || 'antigravity');
    setCustomizing(false);
    setCreatedAgent(null);
    setDismissed(false);
    setError(null);
  }, [offer.templateId, offer.name, offer.engine]);

  if (dismissed) {
    return null;
  }

  const handleConfirmCreate = async () => {
    if (creating || createdAgent) return;
    const finalName = name.trim() || offer.name;
    const finalEngine = engine.trim() || offer.engine || 'antigravity';
    setCreating(true);
    setError(null);
    try {
      if (offer.templateId) {
        const res = await installAgentTemplateWithParts({
          templateId: offer.templateId,
          customName: finalName,
          engine: finalEngine,
          workspacePath,
          enabledSkillIds: offer.enabledSkillIds,
          enabledRoutineIds: offer.enabledRoutineIds,
          confirmedByBuilder: true,
        });
        if (res.agent) {
          setCreatedAgent(res.agent);
          onCreated?.(res.agent);
        }
      } else {
        const created = await invokeCommand<AgentProfile>('create_agent', {
          supportedSchemaVersion: 1,
          name: finalName,
          engine: finalEngine,
          purpose: offer.brief || offer.summary || '',
          confirmedByBuilder: true,
        });
        setCreatedAgent(created);
        onCreated?.(created);
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : t('offerCreateError');
      console.warn('[AgentOfferCard] Failed to create agent from offer:', err);
      setError(message);
    } finally {
      setCreating(false);
    }
  };

  const handleDismiss = () => {
    setDismissed(true);
    onDismiss?.();
  };

  return (
    <section
      className="agent-offer-card"
      aria-label={t('offerAriaLabel', { name: name || offer.name })}
      data-testid="agent-offer-card"
    >
      <div className="agent-offer-card__header">
        <BrandLogo engine={engine} size={15} />
        <h4 className="agent-offer-card__title">{name || offer.name}</h4>
        {offer.roleBadge ? (
          <span className="agent-offer-card__badge">{offer.roleBadge}</span>
        ) : null}
        <span className="agent-offer-card__badge">{getEngineDisplayName(engine)}</span>
        {offer.templateId ? (
          <span className="agent-offer-card__badge">
            {t('offerTemplateBadge', { templateId: offer.templateId })}
          </span>
        ) : null}
      </div>

      {offer.summary ? <p className="agent-offer-card__summary">{offer.summary}</p> : null}

      {offer.watches || offer.does || offer.reports ? (
        <div className="agent-template-detail__contract">
          {offer.watches ? (
            <div className="agent-template-detail__contract-row">
              <span className="agent-template-detail__contract-label">{t('offerWatches')}</span>
              <span className="agent-template-detail__contract-value">{offer.watches}</span>
            </div>
          ) : null}
          {offer.does ? (
            <div className="agent-template-detail__contract-row">
              <span className="agent-template-detail__contract-label">{t('offerDoes')}</span>
              <span className="agent-template-detail__contract-value">{offer.does}</span>
            </div>
          ) : null}
          {offer.reports ? (
            <div className="agent-template-detail__contract-row">
              <span className="agent-template-detail__contract-label">{t('offerReports')}</span>
              <span className="agent-template-detail__contract-value">{offer.reports}</span>
            </div>
          ) : null}
        </div>
      ) : null}

      {customizing && !createdAgent ? (
        <div className="agent-offer-card__fields">
          <input
            type="text"
            aria-label={t('offerNameAriaLabel')}
            className="agent-template-detail__input"
            value={name}
            disabled={creating}
            onChange={(e) => setName(e.currentTarget.value)}
          />
          <SelectMenu
            variant="field"
            label={t('offerEngineAriaLabel')}
            value={engine}
            triggerLabel={getEngineDisplayName(engine)}
            triggerEngine={engine}
            disabled={creating}
            rows={engineRows}
            onSelect={(id) => setEngine(id)}
          />
        </div>
      ) : null}

      {createdAgent ? (
        <p className="agent-offer-card__status" role="status">
          {t('offerCreatedStatus', { name: createdAgent.name })}
        </p>
      ) : null}

      {error ? (
        <p className="agent-offer-card__error" role="alert">
          {error}
        </p>
      ) : null}

      {!createdAgent ? (
        <div className="agent-offer-card__actions">
          <button
            type="button"
            className="secondary-button action-button--row"
            disabled={creating}
            onClick={handleDismiss}
          >
            {t('offerDismiss')}
          </button>
          <button
            type="button"
            className="secondary-button action-button--row"
            disabled={creating}
            onClick={() => {
              if (onCustomize) {
                onCustomize({ ...offer, name, engine });
                return;
              }
              setCustomizing((prev) => !prev);
            }}
          >
            {t('offerCustomize')}
          </button>
          <button
            type="button"
            className="primary-button action-button--row"
            disabled={creating}
            onClick={() => void handleConfirmCreate()}
          >
            {creating ? t('offerCreating') : t('offerCreateAgent')}
          </button>
        </div>
      ) : null}
    </section>
  );
};
