import React, { useEffect, useMemo, useRef, useState } from 'react';
import type {
  AgentTemplateCatalogItem,
  TemplateCategoryId,
} from '../../../lib/ipc/agentTemplates';
import { SelectMenu } from '../../ui/SelectMenu';
import { BrandLogo, TEAMMATE_ENGINE_IDS, getEngineDisplayName } from './engineMetadata';
import { AgentTemplatePartsPicker } from './AgentTemplatePartsPicker';
import { CATEGORY_LABELS, TEMPLATE_CATEGORIES } from './agentTemplatesCatalog';

export interface InstallTemplateSubmission {
  template: AgentTemplateCatalogItem;
  customName?: string;
  engine: string;
  enabledSkillIds: string[];
  enabledRoutineIds: string[];
}

export interface CustomizeTemplatePayload {
  template: AgentTemplateCatalogItem;
  customName?: string;
  engine: string;
}

export interface AgentTemplatesGalleryProps {
  templates: AgentTemplateCatalogItem[];
  installing?: boolean;
  error?: string | null;
  onInstallTemplate: (submission: InstallTemplateSubmission) => void;
  onCustomizeInEditor: (payload: CustomizeTemplatePayload) => void;
  onSelectBlankAgent: () => void;
}

export const AgentTemplatesGallery: React.FC<AgentTemplatesGalleryProps> = ({
  templates,
  installing = false,
  error = null,
  onInstallTemplate,
  onCustomizeInEditor,
  onSelectBlankAgent,
}) => {
  const [query, setQuery] = useState('');
  const [activeCategory, setActiveCategory] = useState<'all' | TemplateCategoryId>('all');
  const [selectedId, setSelectedId] = useState<string>(() => templates[0]?.id ?? '');
  const [customName, setCustomName] = useState('');
  const [engineOverride, setEngineOverride] = useState<string>(() => templates[0]?.engine ?? 'antigravity');
  const [enabledSkillIds, setEnabledSkillIds] = useState<string[]>([]);
  const [enabledRoutineIds, setEnabledRoutineIds] = useState<string[]>([]);
  const cardRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  const filteredTemplates = useMemo(() => {
    const q = query.trim().toLowerCase();
    return templates.filter((tpl) => {
      if (activeCategory !== 'all' && tpl.category !== activeCategory) {
        return false;
      }
      if (!q) return true;
      const hay = [
        tpl.name,
        tpl.roleBadge,
        tpl.summary,
        tpl.watches,
        tpl.does,
        tpl.reports,
        tpl.category,
        ...tpl.bundledSkills.map((s) => s.name),
      ]
        .join(' ')
        .toLowerCase();
      return q.split(/\s+/).every((token) => hay.includes(token));
    });
  }, [templates, activeCategory, query]);

  const selectedTemplate = useMemo(() => {
    return (
      filteredTemplates.find((t) => t.id === selectedId) ??
      filteredTemplates[0] ??
      null
    );
  }, [filteredTemplates, selectedId]);

  useEffect(() => {
    if (!selectedTemplate) return;
    setSelectedId(selectedTemplate.id);
    setEngineOverride(selectedTemplate.engine);
    setEnabledSkillIds(
      selectedTemplate.bundledSkills.filter((s) => s.defaultEnabled).map((s) => s.id)
    );
    setEnabledRoutineIds(
      selectedTemplate.suggestedRoutines.filter((r) => r.defaultEnabled).map((r) => r.id)
    );
  }, [selectedTemplate?.id]);

  const handleToggleSkill = (skillId: string) => {
    setEnabledSkillIds((prev) =>
      prev.includes(skillId) ? prev.filter((id) => id !== skillId) : [...prev, skillId]
    );
  };

  const handleToggleRoutine = (routineId: string) => {
    setEnabledRoutineIds((prev) =>
      prev.includes(routineId) ? prev.filter((id) => id !== routineId) : [...prev, routineId]
    );
  };

  const submitSelectedTemplate = (tpl: AgentTemplateCatalogItem) => {
    if (installing) return;
    onInstallTemplate({
      template: tpl,
      customName: customName.trim() || undefined,
      engine: engineOverride || tpl.engine,
      enabledSkillIds,
      enabledRoutineIds,
    });
  };

  const handleCardKeyDown = (
    e: React.KeyboardEvent<HTMLButtonElement>,
    index: number,
    tpl: AgentTemplateCatalogItem
  ) => {
    if (filteredTemplates.length === 0) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
      e.preventDefault();
      const next = filteredTemplates[(index + 1) % filteredTemplates.length];
      if (next) {
        setSelectedId(next.id);
        cardRefs.current[next.id]?.focus();
      }
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
      e.preventDefault();
      const prev =
        filteredTemplates[(index - 1 + filteredTemplates.length) % filteredTemplates.length];
      if (prev) {
        setSelectedId(prev.id);
        cardRefs.current[prev.id]?.focus();
      }
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (selectedTemplate?.id === tpl.id) {
        submitSelectedTemplate(tpl);
      } else {
        setSelectedId(tpl.id);
      }
    }
  };

  const engineRows = useMemo(
    () =>
      TEAMMATE_ENGINE_IDS.map((id) => ({
        id,
        title: getEngineDisplayName(id),
        engine: id,
      })),
    []
  );

  return (
    <div className="agent-templates-gallery" data-testid="agent-templates-gallery">
      <div className="agent-templates-gallery__controls">
        <div className="agent-templates-gallery__search-row">
          <input
            type="search"
            aria-label="Search agent templates"
            className="agent-templates-gallery__search"
            placeholder="Search specialists by role, skill, or workflow…"
            value={query}
            onChange={(e) => setQuery(e.currentTarget.value)}
          />
          <button
            type="button"
            className="agent-templates-gallery__blank-btn"
            disabled={installing}
            onClick={onSelectBlankAgent}
          >
            Blank Agent
          </button>
        </div>

        <div className="agent-templates-gallery__chips" role="group" aria-label="Template categories">
          {TEMPLATE_CATEGORIES.map((cat) => {
            const active = activeCategory === cat.id;
            return (
              <button
                key={cat.id}
                type="button"
                aria-pressed={active}
                className={`agent-templates-gallery__chip${active ? ' agent-templates-gallery__chip--active' : ''}`}
                onClick={() => setActiveCategory(cat.id)}
              >
                {cat.label}
              </button>
            );
          })}
        </div>
      </div>

      <div className="agent-templates-gallery__body">
        <div className="agent-templates-gallery__grid-scroll">
          {filteredTemplates.length === 0 ? (
            <div className="agent-template-detail__section">
              <p className="agent-template-detail__summary">
                No specialist templates match "{query.trim()}".
              </p>
              <button
                type="button"
                className="secondary-button action-button--row"
                onClick={() => {
                  setQuery('');
                  setActiveCategory('all');
                }}
              >
                Reset filters
              </button>
            </div>
          ) : (
            <div
              className="agent-templates-gallery__grid"
              role="listbox"
              aria-label="Agent template catalog"
            >
              {filteredTemplates.map((tpl, idx) => {
                const isSelected = selectedTemplate?.id === tpl.id;
                return (
                  <button
                    key={tpl.id}
                    ref={(el) => {
                      cardRefs.current[tpl.id] = el;
                    }}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    className={`agent-template-card${isSelected ? ' agent-template-card--selected' : ''}`}
                    onClick={() => setSelectedId(tpl.id)}
                    onKeyDown={(e) => handleCardKeyDown(e, idx, tpl)}
                  >
                    <div className="agent-template-card__top">
                      <BrandLogo engine={tpl.engine} size={14} />
                      <span className="agent-template-card__title">{tpl.name}</span>
                      <span className="agent-template-card__category">
                        {CATEGORY_LABELS[tpl.category] ?? tpl.category}
                      </span>
                    </div>
                    <span className="agent-template-card__role">{tpl.roleBadge}</span>
                    <span className="agent-template-card__summary">{tpl.summary}</span>
                    <div className="agent-template-card__counts">
                      <span className="agent-template-card__count-pill">
                        {tpl.bundledSkills.length} skills
                      </span>
                      {tpl.suggestedRoutines.length > 0 ? (
                        <span className="agent-template-card__count-pill">
                          {tpl.suggestedRoutines.length} routine
                          {tpl.suggestedRoutines.length > 1 ? 's' : ''}
                        </span>
                      ) : null}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <aside className="agent-template-detail" aria-label="Selected template details">
          {selectedTemplate ? (
            <>
              <div className="agent-template-detail__header">
                <div className="agent-template-detail__title-row">
                  <BrandLogo engine={engineOverride || selectedTemplate.engine} size={16} />
                  <h3 className="agent-template-detail__title">{selectedTemplate.name}</h3>
                  <span className="agent-template-detail__badge">{selectedTemplate.roleBadge}</span>
                  <span className="agent-template-detail__badge">
                    {CATEGORY_LABELS[selectedTemplate.category] ?? selectedTemplate.category}
                  </span>
                </div>
                <p className="agent-template-detail__summary">{selectedTemplate.summary}</p>
              </div>

              <div className="agent-template-detail__contract">
                <div className="agent-template-detail__contract-row">
                  <span className="agent-template-detail__contract-label">Watches</span>
                  <span className="agent-template-detail__contract-value">
                    {selectedTemplate.watches}
                  </span>
                </div>
                <div className="agent-template-detail__contract-row">
                  <span className="agent-template-detail__contract-label">Does</span>
                  <span className="agent-template-detail__contract-value">
                    {selectedTemplate.does}
                  </span>
                </div>
                <div className="agent-template-detail__contract-row">
                  <span className="agent-template-detail__contract-label">Reports</span>
                  <span className="agent-template-detail__contract-value">
                    {selectedTemplate.reports}
                  </span>
                </div>
              </div>

              <div className="agent-template-detail__section">
                <h4 className="agent-template-detail__section-title">Examples</h4>
                <ul className="agent-template-detail__examples">
                  {selectedTemplate.examplePrompts.map((ex, i) => (
                    <li key={i}>{ex}</li>
                  ))}
                </ul>
              </div>

              {selectedTemplate.needsSetup ? (
                <div className="agent-template-detail__setup" role="note">
                  <strong>Needs setup:</strong> {selectedTemplate.needsSetup}
                </div>
              ) : null}

              <div className="agent-template-detail__section">
                <h4 className="agent-template-detail__section-title">Comes with</h4>
                <AgentTemplatePartsPicker
                  template={selectedTemplate}
                  enabledSkillIds={enabledSkillIds}
                  enabledRoutineIds={enabledRoutineIds}
                  disabled={installing}
                  onToggleSkill={handleToggleSkill}
                  onToggleRoutine={handleToggleRoutine}
                />
              </div>

              <div className="agent-template-detail__customize">
                <input
                  type="text"
                  aria-label="Custom agent name (optional)"
                  className="agent-template-detail__input"
                  placeholder={`Custom name (${selectedTemplate.name})`}
                  value={customName}
                  disabled={installing}
                  onChange={(e) => setCustomName(e.currentTarget.value)}
                />
                <SelectMenu
                  variant="field"
                  label="Engine"
                  value={engineOverride}
                  triggerLabel={getEngineDisplayName(engineOverride)}
                  triggerEngine={engineOverride}
                  disabled={installing}
                  rows={engineRows}
                  onSelect={(id) => setEngineOverride(id)}
                />
              </div>

              {error ? (
                <p className="form-error" role="alert">
                  {error}
                </p>
              ) : null}

              <footer className="agent-template-detail__footer">
                <button
                  type="button"
                  className="secondary-button action-button--row"
                  disabled={installing}
                  onClick={() =>
                    onCustomizeInEditor({
                      template: selectedTemplate,
                      customName: customName.trim() || undefined,
                      engine: engineOverride || selectedTemplate.engine,
                    })
                  }
                >
                  Customize in Editor
                </button>
                <button
                  type="button"
                  className="primary-button action-button--row"
                  disabled={installing}
                  onClick={() => submitSelectedTemplate(selectedTemplate)}
                >
                  {installing ? 'Creating…' : 'Create from Template'}
                </button>
              </footer>
            </>
          ) : (
            <p className="agent-template-detail__summary">
              Select a template from the left or start with a Blank Agent.
            </p>
          )}
        </aside>
      </div>
    </div>
  );
};
