import React, { useEffect, useMemo, useRef, useState } from 'react';
import type {
  AgentTemplateCatalogItem,
  TemplateCategoryId,
} from '../../../lib/ipc/agentTemplates';
import type { ProactivePosture } from '../../../types';
import { translate, useMessages, type AppLocale } from '../../../lib/i18n';
import { agentShellHubMessages } from '../../../lib/i18n/messages/agentShellHub';
import {
  workspaceLabel,
  workspacePathValue,
  workspaceSelectRows,
  type WorkspaceLike,
} from './agentWorkspace';
import { SelectMenu } from '../../ui/SelectMenu';
import { BrandLogo, TEAMMATE_ENGINE_IDS, getEngineDisplayName } from './engineMetadata';
import { AgentTemplatePartsPicker } from './AgentTemplatePartsPicker';
import { CATEGORY_LABELS, TEMPLATE_CATEGORIES } from './agentTemplatesCatalog';

const CATEGORY_MESSAGE_KEYS: Record<
  'all' | TemplateCategoryId,
  keyof typeof agentShellHubMessages.en
> = {
  all: 'categoryAll',
  proactive: 'categoryProactive',
  coding: 'categoryCoding',
  releases: 'categoryReleases',
  support: 'categorySupport',
  planning: 'categoryPlanning',
  ops: 'categoryOps',
  personal: 'categoryPersonal',
};

function formatPostureBadgeLabel(
  posture: ProactivePosture | null | undefined,
  locale: AppLocale,
): string | null {
  if (posture === 'autonomous') {
    return translate(agentShellHubMessages, 'postureAutonomousLabel', undefined, locale);
  }
  if (posture === 'proactive') {
    return translate(agentShellHubMessages, 'postureProactiveLabel', undefined, locale);
  }
  return null;
}

function defaultActivateRoutinesForTemplate(tpl?: AgentTemplateCatalogItem | null): boolean {
  if (!tpl || tpl.suggestedRoutines.length === 0) return false;
  const isProactive =
    tpl.proactivePosture === 'proactive' ||
    tpl.proactivePosture === 'autonomous' ||
    tpl.category === 'proactive';
  return isProactive && tpl.suggestedRoutines.some((r) => r.defaultEnabled);
}

export interface InstallTemplateSubmission {
  template: AgentTemplateCatalogItem;
  customName?: string;
  engine: string;
  workspacePath?: string | null;
  enabledSkillIds: string[];
  enabledRoutineIds: string[];
  activateRoutinesOnInstall?: boolean;
}

export interface CustomizeTemplatePayload {
  template: AgentTemplateCatalogItem;
  customName?: string;
  engine: string;
  workspacePath?: string | null;
}

export interface AgentTemplatesGalleryProps {
  templates: AgentTemplateCatalogItem[];
  workspaces?: WorkspaceLike[];
  workspaceId?: string | null;
  installing?: boolean;
  error?: string | null;
  onInstallTemplate: (submission: InstallTemplateSubmission) => void;
  onCustomizeInEditor: (payload: CustomizeTemplatePayload) => void;
  onSelectBlankAgent: () => void;
}

export const AgentTemplatesGallery: React.FC<AgentTemplatesGalleryProps> = ({
  templates,
  workspaces = [],
  workspaceId = null,
  installing = false,
  error = null,
  onInstallTemplate,
  onCustomizeInEditor,
  onSelectBlankAgent,
}) => {
  const { locale, t } = useMessages(agentShellHubMessages);
  const [query, setQuery] = useState('');
  const [activeCategory, setActiveCategory] = useState<'all' | TemplateCategoryId>('all');
  const [selectedId, setSelectedId] = useState<string>(() => templates[0]?.id ?? '');
  const [customName, setCustomName] = useState('');
  const [engineOverride, setEngineOverride] = useState<string>(() => templates[0]?.engine ?? 'antigravity');
  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState<string>(() => {
    if (workspaceId && workspaces.some((w) => w.id === workspaceId)) return workspaceId;
    return workspaces[0]?.id ?? '';
  });
  useEffect(() => {
    setSelectedWorkspaceId((prev) => {
      if (prev && (prev === '__home__' || workspaces.some((w) => w.id === prev))) return prev;
      if (workspaceId && workspaces.some((w) => w.id === workspaceId)) return workspaceId;
      return workspaces[0]?.id ?? '';
    });
  }, [workspaceId, workspaces]);
  const selectedWorkspacePath = useMemo(() => {
    if (workspaces.length === 0) return undefined;
    if (!selectedWorkspaceId || selectedWorkspaceId === '__home__') return null;
    return workspacePathValue(workspaces.find((w) => w.id === selectedWorkspaceId));
  }, [selectedWorkspaceId, workspaces]);
  const [enabledSkillIds, setEnabledSkillIds] = useState<string[]>([]);
  const [enabledRoutineIds, setEnabledRoutineIds] = useState<string[]>([]);
  const [activateRoutinesOnInstall, setActivateRoutinesOnInstall] = useState<boolean>(() =>
    defaultActivateRoutinesForTemplate(templates[0])
  );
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
    setActivateRoutinesOnInstall(defaultActivateRoutinesForTemplate(selectedTemplate));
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
      ...(selectedWorkspacePath !== undefined ? { workspacePath: selectedWorkspacePath } : {}),
      enabledSkillIds,
      enabledRoutineIds,
      activateRoutinesOnInstall: enabledRoutineIds.length > 0 ? activateRoutinesOnInstall : false,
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
            aria-label={t('gallerySearchAria')}
            className="agent-templates-gallery__search"
            placeholder={t('gallerySearchPlaceholder')}
            value={query}
            onChange={(e) => setQuery(e.currentTarget.value)}
          />
          <button
            type="button"
            className="agent-templates-gallery__blank-btn"
            disabled={installing}
            onClick={onSelectBlankAgent}
          >
            {t('galleryBlankAgent')}
          </button>
        </div>

        <div className="agent-templates-gallery__chips" role="group" aria-label={t('galleryCategoriesAria')}>
          {TEMPLATE_CATEGORIES.map((cat) => {
            const active = activeCategory === cat.id;
            const catKey = CATEGORY_MESSAGE_KEYS[cat.id];
            return (
              <button
                key={cat.id}
                type="button"
                aria-pressed={active}
                className={`agent-templates-gallery__chip${active ? ' agent-templates-gallery__chip--active' : ''}`}
                onClick={() => setActiveCategory(cat.id)}
              >
                {catKey ? t(catKey) : cat.label}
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
                {t('galleryNoMatch', { query: query.trim() })}
              </p>
              <button
                type="button"
                className="secondary-button action-button--row"
                onClick={() => {
                  setQuery('');
                  setActiveCategory('all');
                }}
              >
                {t('galleryResetFilters')}
              </button>
            </div>
          ) : (
            <div
              className="agent-templates-gallery__grid"
              role="listbox"
              aria-label={t('galleryCatalogAria')}
            >
              {filteredTemplates.map((tpl, idx) => {
                const isSelected = selectedTemplate?.id === tpl.id;
                const cardPostureLabel = formatPostureBadgeLabel(tpl.proactivePosture, locale);
                const catKey = CATEGORY_MESSAGE_KEYS[tpl.category];
                const categoryLabel = catKey ? t(catKey) : (CATEGORY_LABELS[tpl.category] ?? tpl.category);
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
                        {categoryLabel}
                      </span>
                    </div>
                    <span className="agent-template-card__role">{tpl.roleBadge}</span>
                    <span className="agent-template-card__summary">{tpl.summary}</span>
                    <div className="agent-template-card__counts">
                      {cardPostureLabel ? (
                        <span
                          className="agent-template-card__count-pill"
                          data-testid={`template-card-posture-${tpl.id}`}
                        >
                          {cardPostureLabel}
                        </span>
                      ) : null}
                      <span className="agent-template-card__count-pill">
                        {t('gallerySkillsCount', { count: tpl.bundledSkills.length })}
                      </span>
                      {tpl.suggestedRoutines.length > 0 ? (
                        <span className="agent-template-card__count-pill">
                          {tpl.suggestedRoutines.length === 1
                            ? t('galleryRoutineOne')
                            : t('galleryRoutineMany', { count: tpl.suggestedRoutines.length })}
                        </span>
                      ) : null}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <aside className="agent-template-detail" aria-label={t('galleryDetailAria')}>
          {selectedTemplate ? (
            <>
              <div className="agent-template-detail__header">
                <div className="agent-template-detail__title-row">
                  <BrandLogo engine={engineOverride || selectedTemplate.engine} size={16} />
                  <h3 className="agent-template-detail__title">{selectedTemplate.name}</h3>
                  <span className="agent-template-detail__badge">{selectedTemplate.roleBadge}</span>
                  {(() => {
                    const catKey = CATEGORY_MESSAGE_KEYS[selectedTemplate.category];
                    const detailCategoryLabel = catKey
                      ? t(catKey)
                      : (CATEGORY_LABELS[selectedTemplate.category] ?? selectedTemplate.category);
                    const detailPostureLabel = formatPostureBadgeLabel(
                      selectedTemplate.proactivePosture,
                      locale,
                    );
                    return (
                      <>
                        {detailCategoryLabel !== detailPostureLabel ? (
                          <span className="agent-template-detail__badge">
                            {detailCategoryLabel}
                          </span>
                        ) : null}
                        {detailPostureLabel ? (
                          <span
                            className="agent-template-detail__badge"
                            data-testid="template-detail-posture"
                          >
                            {detailPostureLabel}
                          </span>
                        ) : null}
                      </>
                    );
                  })()}
                </div>
                <p className="agent-template-detail__summary">{selectedTemplate.summary}</p>
              </div>

              <div className="agent-template-detail__contract">
                <div className="agent-template-detail__contract-row">
                  <span className="agent-template-detail__contract-label">{t('galleryContractWatches')}</span>
                  <span className="agent-template-detail__contract-value">
                    {selectedTemplate.watches}
                  </span>
                </div>
                <div className="agent-template-detail__contract-row">
                  <span className="agent-template-detail__contract-label">{t('galleryContractDoes')}</span>
                  <span className="agent-template-detail__contract-value">
                    {selectedTemplate.does}
                  </span>
                </div>
                <div className="agent-template-detail__contract-row">
                  <span className="agent-template-detail__contract-label">{t('galleryContractReports')}</span>
                  <span className="agent-template-detail__contract-value">
                    {selectedTemplate.reports}
                  </span>
                </div>
              </div>

              <div className="agent-template-detail__section">
                <h4 className="agent-template-detail__section-title">{t('galleryExamplesTitle')}</h4>
                <ul className="agent-template-detail__examples">
                  {selectedTemplate.examplePrompts.map((ex, i) => (
                    <li key={i}>{ex}</li>
                  ))}
                </ul>
              </div>

              {selectedTemplate.needsSetup ? (
                <div className="agent-template-detail__setup" role="note">
                  <strong>{t('galleryNeedsSetup')}</strong> {selectedTemplate.needsSetup}
                </div>
              ) : null}

              <div className="agent-template-detail__section">
                <h4 className="agent-template-detail__section-title">{t('galleryComesWith')}</h4>
                <AgentTemplatePartsPicker
                  template={selectedTemplate}
                  enabledSkillIds={enabledSkillIds}
                  enabledRoutineIds={enabledRoutineIds}
                  activateRoutinesOnInstall={activateRoutinesOnInstall}
                  disabled={installing}
                  onToggleSkill={handleToggleSkill}
                  onToggleRoutine={handleToggleRoutine}
                  onToggleActivateRoutines={setActivateRoutinesOnInstall}
                />
              </div>

              <div className="agent-template-detail__customize">
                <input
                  type="text"
                  aria-label={t('galleryCustomNameAria')}
                  className="agent-template-detail__input"
                  placeholder={t('galleryCustomNamePlaceholder', { name: selectedTemplate.name })}
                  value={customName}
                  disabled={installing}
                  onChange={(e) => setCustomName(e.currentTarget.value)}
                />
                <SelectMenu
                  variant="field"
                  label={t('galleryEngineLabel')}
                  value={engineOverride}
                  triggerLabel={getEngineDisplayName(engineOverride)}
                  triggerEngine={engineOverride}
                  disabled={installing}
                  rows={engineRows}
                  onSelect={(id) => setEngineOverride(id)}
                />
                {workspaces.length > 0 && (
                  <SelectMenu
                    variant="field"
                    label={t('galleryProjectLabel')}
                    value={selectedWorkspaceId || '__home__'}
                    triggerLabel={
                      selectedWorkspaceId === '__home__' || !selectedWorkspaceId
                        ? t('galleryProjectHomeOnly')
                        : workspaceLabel(workspaces.find((w) => w.id === selectedWorkspaceId)) ||
                          selectedWorkspaceId
                    }
                    disabled={installing}
                    rows={[
                      ...workspaceSelectRows(workspaces),
                      { id: '__home__', title: t('galleryProjectHomeOnly') },
                    ]}
                    onSelect={(id) => setSelectedWorkspaceId(id)}
                  />
                )}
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
                      ...(selectedWorkspacePath !== undefined ? { workspacePath: selectedWorkspacePath } : {}),
                    })
                  }
                >
                  {t('galleryCustomizeInEditor')}
                </button>
                <button
                  type="button"
                  className="primary-button action-button--row"
                  disabled={installing}
                  onClick={() => submitSelectedTemplate(selectedTemplate)}
                >
                  {installing ? t('createSubmitCreating') : t('galleryCreateFromTemplate')}
                </button>
              </footer>
            </>
          ) : (
            <p className="agent-template-detail__summary">{t('galleryEmptySelection')}</p>
          )}
        </aside>
      </div>
    </div>
  );
};
