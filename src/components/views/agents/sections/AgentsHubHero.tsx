import React, { useMemo, useState } from 'react';
import { ArrowRight, MessageSquare, Palette, Settings } from 'lucide-react';
import { useMessages } from '../../../../lib/i18n';
import { agentBotStudioMessages } from '../../../../lib/i18n/messages/agentBotStudio';
import { agentShellHubMessages } from '../../../../lib/i18n/messages/agentShellHub';
import type { AgentTemplateCatalogItem } from '../../../../lib/ipc/agentTemplates';
import type { AgentProfile } from '../../../../types';
import { AgentAvatar } from '../../../AgentAvatar';
import { getEngineDisplayName } from '../engineMetadata';
import { isArgosPrimaryAgent, type RosterAgentProfile } from '../types';
import './agents-hub-hero.css';

export interface AgentsHubHeroProps {
  agents: AgentProfile[];
  templates: AgentTemplateCatalogItem[];
  onOpenAgentChat: (agentId: string) => void;
  onOpenAgentSettings: (agentId: string) => void;
  onOpenTemplates: () => void;
  onSelectTemplateSuggestion?: (template: AgentTemplateCatalogItem) => void;
}

export const AgentsHubHero: React.FC<AgentsHubHeroProps> = ({
  agents,
  templates,
  onOpenAgentChat,
  onOpenAgentSettings,
  onOpenTemplates,
  onSelectTemplateSuggestion,
}) => {
  const { t } = useMessages(agentBotStudioMessages);
  const { t: tHub } = useMessages(agentShellHubMessages);
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(null);

  const featuredAgent = useMemo(() => {
    if (agents.length === 0) return null;
    if (selectedAgentId) {
      const match = agents.find((a) => a.id === selectedAgentId);
      if (match) return match;
    }
    return agents.find((a) => isArgosPrimaryAgent(a as RosterAgentProfile)) ?? agents[0] ?? null;
  }, [agents, selectedAgentId]);

  const suggestedTemplates = useMemo(() => templates.slice(0, 3), [templates]);

  if (!featuredAgent) return null;

  const engineName = getEngineDisplayName(featuredAgent.engine);
  const summary = (featuredAgent.brief || featuredAgent.purpose || '').trim();

  return (
    <section
      className="agents-hub-hero"
      data-testid="agents-hub-hero"
    >
      <div className="agents-hub-hero__main">
        <div className="agents-hub-hero__stage">
          <AgentAvatar
            id={featuredAgent.id}
            name={featuredAgent.name}
            choice={featuredAgent.avatar}
            size={168}
            variant="hero"
            studioRenderMode="live"
            interactive
            allowOrbit
            label={featuredAgent.name}
          />
        </div>

        <div className="agents-hub-hero__copy">
          <div className="agents-hub-hero__meta">
            <span className="agents-hub-hero__eyebrow">{t('hubHeroEyebrow')}</span>
            <span className="agents-hub__engine-pill">{engineName}</span>
          </div>

          <h2 className="agents-hub-hero__title" data-testid="agents-hub-hero-name">
            {featuredAgent.name}
          </h2>

          <p className="agents-hub-hero__summary">
            {summary || tHub('hubCardNoDescription')}
          </p>

          <div className="agents-hub-hero__actions">
            <button
              type="button"
              className="primary-button action-button--row"
              data-testid="agents-hub-hero-chat"
              onClick={() => onOpenAgentChat(featuredAgent.id)}
            >
              <MessageSquare size={13} aria-hidden="true" />
              <span>{t('hubHeroChat')}</span>
            </button>
            <button
              type="button"
              className="secondary-button action-button--row"
              data-testid="agents-hub-hero-customize"
              onClick={() => {
                try {
                  window.sessionStorage.setItem('kite.autoExpandAvatarStudio', featuredAgent.id);
                } catch {
                  // Ignore restricted storage contexts
                }
                onOpenAgentSettings(featuredAgent.id);
              }}
            >
              <Palette size={13} aria-hidden="true" />
              <span>{t('hubHeroCustomize')}</span>
            </button>
            <button
              type="button"
              className="secondary-button action-button--row"
              data-testid="agents-hub-hero-configure"
              onClick={() => onOpenAgentSettings(featuredAgent.id)}
            >
              <Settings size={13} aria-hidden="true" />
              <span>{t('hubHeroConfigure')}</span>
            </button>
          </div>
        </div>
      </div>

      {agents.length > 1 && (
        <div
          className="agents-hub-hero__roster"
          role="group"
          aria-label={t('hubHeroRosterAria')}
          data-testid="agents-hub-hero-roster"
        >
          {agents.slice(0, 8).map((agent) => {
            const active = agent.id === featuredAgent.id;
            return (
              <button
                key={agent.id}
                type="button"
                aria-pressed={active}
                data-testid={`agents-hub-hero-select-${agent.id}`}
                className={`agents-hub-hero__pill${
                  active ? ' agents-hub-hero__pill--active' : ''
                }`}
                onClick={() => setSelectedAgentId(agent.id)}
              >
                <AgentAvatar
                  id={agent.id}
                  choice={agent.avatar}
                  size={20}
                  variant="avatar"
                  studioRenderMode="snapshot"
                />
                <span>{agent.name}</span>
              </button>
            );
          })}
        </div>
      )}

      {suggestedTemplates.length > 0 && (
        <div className="agents-hub-hero__suggestions" data-testid="agents-hub-hero-suggestions">
          <div className="agents-hub-hero__sugg-head">
            <span className="agents-hub-hero__sugg-title">
              {t('hubHeroSuggestionsTitle')}
            </span>
            <button
              type="button"
              className="agents-hub-hero__sugg-link"
              onClick={onOpenTemplates}
            >
              <span>{t('hubHeroViewAllTemplates')}</span>
              <ArrowRight size={12} aria-hidden="true" />
            </button>
          </div>

          <div className="agents-hub-hero__sugg-grid">
            {suggestedTemplates.map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                className="agents-hub-hero__sugg-card"
                data-testid={`agents-hub-hero-suggestion-${tpl.id}`}
                onClick={() => {
                  if (onSelectTemplateSuggestion) {
                    onSelectTemplateSuggestion(tpl);
                  } else {
                    onOpenTemplates();
                  }
                }}
              >
                <AgentAvatar
                  id={`tpl-${tpl.id}`}
                  size={30}
                  variant="avatar"
                  studioRenderMode="snapshot"
                />
                <span className="agents-hub-hero__sugg-copy">
                  <strong>{tpl.name}</strong>
                  <small>{tpl.summary || tpl.brief}</small>
                </span>
              </button>
            ))}
          </div>
        </div>
      )}
    </section>
  );
};
