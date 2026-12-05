import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  filterQuickSkills,
  useSkillsPanelData,
  type QuickSkillItem,
  type SkillCategory,
} from '../../../lib/panels/skillsPanelData';
import { Icon } from '../../ui/Icon';
import {
  PanelCard,
  PanelHeader,
  PanelShell,
  PanelToolbar,
} from '../../ui/PanelPrimitives';
import './skills-launcher-panel.css';

export interface SkillsLauncherPanelProps {
  workspaceId?: string | null;
  onInsertTrigger?: (triggerText: string, skill: QuickSkillItem) => void;
}

interface CategoryOption {
  id: SkillCategory;
  label: string;
}

const CATEGORY_OPTIONS: readonly CategoryOption[] = [
  { id: 'all', label: 'Todos' },
  { id: 'plugin', label: 'Plugin' },
  { id: 'workflow', label: 'Flujo' },
  { id: 'verification', label: 'Verificación' },
  { id: 'context', label: 'Contexto' },
];

const CATEGORY_LABELS: Record<Exclude<SkillCategory, 'all'>, string> = {
  plugin: 'Plugin',
  workflow: 'Flujo',
  verification: 'Verificación',
  context: 'Contexto',
};

const FEEDBACK_RESET_MS = 1800;

interface ActionFeedback {
  skillId: string;
  control: 'copy' | 'use';
  label: 'Copiado' | 'Insertado';
}

export const SkillsLauncherPanel: React.FC<SkillsLauncherPanelProps> = ({
  workspaceId,
  onInsertTrigger,
}) => {
  const { items, pluginSkillCount, loading, error, refresh } = useSkillsPanelData();
  const [query, setQuery] = useState('');
  const [activeCategory, setActiveCategory] = useState<SkillCategory>('all');
  const [feedback, setFeedback] = useState<ActionFeedback | null>(null);
  const [announcement, setAnnouncement] = useState('');

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const feedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (feedbackTimerRef.current !== null) {
        clearTimeout(feedbackTimerRef.current);
      }
    };
  }, []);

  const setTransientFeedback = useCallback(
    (
      skillId: string,
      control: 'copy' | 'use',
      label: 'Copiado' | 'Insertado',
      announcementText: string
    ) => {
      if (feedbackTimerRef.current !== null) {
        clearTimeout(feedbackTimerRef.current);
      }
      setFeedback({ skillId, control, label });
      setAnnouncement(announcementText);
      feedbackTimerRef.current = setTimeout(() => {
        setFeedback((current) => (current?.skillId === skillId ? null : current));
        feedbackTimerRef.current = null;
      }, FEEDBACK_RESET_MS);
    },
    []
  );

  const writeToClipboard = useCallback(async (text: string): Promise<boolean> => {
    const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
    if (!clipboard || typeof clipboard.writeText !== 'function') {
      return false;
    }
    try {
      await clipboard.writeText(text);
      return true;
    } catch (err) {
      console.warn('[SkillsLauncherPanel] Failed to copy trigger text to clipboard:', err);
      return false;
    }
  }, []);

  const handleCopySkill = useCallback(
    async (skill: QuickSkillItem) => {
      await writeToClipboard(skill.triggerText);
      setTransientFeedback(
        skill.id,
        'copy',
        'Copiado',
        `Disparador de ${skill.name} copiado al portapapeles`
      );
    },
    [setTransientFeedback, writeToClipboard]
  );

  const handleUseSkill = useCallback(
    async (skill: QuickSkillItem) => {
      if (onInsertTrigger) {
        onInsertTrigger(skill.triggerText, skill);
        setTransientFeedback(
          skill.id,
          'use',
          'Insertado',
          `Disparador de ${skill.name} insertado`
        );
        return;
      }

      await writeToClipboard(skill.triggerText);
      setTransientFeedback(
        skill.id,
        'use',
        'Copiado',
        `Disparador de ${skill.name} copiado al portapapeles`
      );
    },
    [onInsertTrigger, setTransientFeedback, writeToClipboard]
  );

  const handleClearFilters = useCallback(() => {
    setQuery('');
    setActiveCategory('all');
    searchInputRef.current?.focus();
  }, []);

  const handleSearchKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLInputElement>) => {
      if (event.key === 'Escape') {
        if (query.length > 0) {
          event.preventDefault();
          setQuery('');
        } else if (activeCategory !== 'all') {
          event.preventDefault();
          setActiveCategory('all');
        }
      }
    },
    [activeCategory, query]
  );

  const filteredItems = useMemo(
    () => filterQuickSkills(items, query, activeCategory),
    [items, query, activeCategory]
  );

  const categoryCounts = useMemo(() => {
    const counts: Record<SkillCategory, number> = {
      all: items.length,
      plugin: 0,
      workflow: 0,
      verification: 0,
      context: 0,
    };
    for (const item of items) {
      counts[item.category] += 1;
    }
    return counts;
  }, [items]);

  const hasActiveFilters = query.trim().length > 0 || activeCategory !== 'all';
  const builtInCount = items.length - pluginSkillCount;
  const headerSubtitle =
    pluginSkillCount > 0
      ? `${pluginSkillCount} ${pluginSkillCount === 1 ? 'plugin' : 'plugins'} · ${builtInCount} integradas`
      : 'Acciones rápidas del espacio de trabajo';

  const countPillText = hasActiveFilters
    ? `${filteredItems.length} de ${items.length}`
    : `${items.length} disponibles`;

  const activeCategoryLabel =
    CATEGORY_OPTIONS.find((opt) => opt.id === activeCategory)?.label ?? 'Todos';

  const emptyMessage = useMemo(() => {
    const trimmed = query.trim();
    if (trimmed && activeCategory !== 'all') {
      return `No hay skills que coincidan con "${trimmed}" en ${activeCategoryLabel}.`;
    }
    if (trimmed) {
      return `No hay skills que coincidan con "${trimmed}".`;
    }
    if (activeCategory === 'plugin') {
      return 'No se encontraron skills de plugins activos. Activa un plugin para ver sus skills aquí.';
    }
    return 'No hay skills que coincidan con el filtro activo.';
  }, [activeCategory, activeCategoryLabel, query]);

  return (
    <PanelShell
      surface="nested"
      className="skills-launcher"
      data-testid="skills-launcher-panel"
      data-workspace-id={workspaceId ?? undefined}
    >
      <PanelHeader
        className="skills-launcher__header"
        title="Skills y Acciones"
        subtitle={headerSubtitle}
        icon={
          <span className="skills-launcher__header-badge" aria-hidden="true">
            <Icon name="sparkles" size="sm" />
          </span>
        }
        actions={
          <>
            <span
              className="skills-launcher__count-pill"
              data-testid="skills-count-pill"
            >
              {countPillText}
            </span>
            <button
              type="button"
              className="skills-launcher__refresh-btn"
              onClick={() => void refresh()}
              disabled={loading}
              aria-label="Actualizar skills"
              title="Actualizar skills"
            >
              <Icon
                name="refresh"
                size="xs"
                className={loading ? 'skills-launcher__spin' : undefined}
              />
            </button>
          </>
        }
      />

      <div className="skills-launcher__controls">
        <div className="skills-launcher__search-field">
          <Icon
            name="search"
            size="xs"
            className="skills-launcher__search-icon"
          />
          <input
            ref={searchInputRef}
            type="search"
            className="skills-launcher__search-input"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={handleSearchKeyDown}
            placeholder="Filtrar skills, plugins o disparadores..."
            aria-label="Filtrar skills"
            spellCheck={false}
          />
          {query.length > 0 && (
            <button
              type="button"
              className="skills-launcher__search-clear"
              onClick={() => {
                setQuery('');
                searchInputRef.current?.focus();
              }}
              aria-label="Limpiar búsqueda"
              title="Limpiar búsqueda"
            >
              <Icon name="close" size="xs" />
            </button>
          )}
        </div>

        <PanelToolbar
          align="start"
          wrap={true}
          size="sm"
          className="skills-launcher__categories"
          aria-label="Categorías de skills"
        >
          {CATEGORY_OPTIONS.map((option) => {
            const isSelected = activeCategory === option.id;
            const count = categoryCounts[option.id];
            return (
              <button
                key={option.id}
                type="button"
                className={[
                  'skills-launcher__pill',
                  isSelected ? 'skills-launcher__pill--active' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
                aria-pressed={isSelected}
                onClick={() => setActiveCategory(option.id)}
              >
                <span>{option.label}</span>
                {count > 0 && (
                  <span className="skills-launcher__pill-count" aria-hidden="true">
                    {count}
                  </span>
                )}
              </button>
            );
          })}
        </PanelToolbar>
      </div>

      {error && (
        <div className="skills-launcher__error" role="alert">
          <div className="skills-launcher__error-body">
            <Icon
              name="alert"
              size="xs"
              className="skills-launcher__error-icon"
            />
            <div className="skills-launcher__error-text">
              <p className="skills-launcher__error-message">{error}</p>
              <p className="skills-launcher__error-hint">
                Mostrando acciones rápidas integradas.
              </p>
            </div>
          </div>
          <button
            type="button"
            className="skills-launcher__retry-btn"
            onClick={() => void refresh()}
          >
            Reintentar
          </button>
        </div>
      )}

      <div
        className="skills-launcher__list"
        role="list"
        aria-label="Skills disponibles y acciones rápidas"
      >
        {filteredItems.length === 0 ? (
          <PanelCard
            surface="nested"
            padding="md"
            className="skills-launcher__empty"
            data-testid="skills-empty-state"
          >
            <span className="skills-launcher__empty-icon" aria-hidden="true">
              <Icon name="search" size="md" />
            </span>
            <p className="skills-launcher__empty-title">Sin skills coincidentes</p>
            <p className="skills-launcher__empty-copy">{emptyMessage}</p>
            {hasActiveFilters && (
              <button
                type="button"
                className="skills-launcher__clear-btn"
                onClick={handleClearFilters}
              >
                Limpiar filtros
              </button>
            )}
          </PanelCard>
        ) : (
          filteredItems.map((skill) => {
            const isCopyConfirmed =
              feedback?.skillId === skill.id && feedback.control === 'copy';
            const isUseConfirmed =
              feedback?.skillId === skill.id && feedback.control === 'use';
            const isPlugin = skill.source === 'plugin';

            return (
              <PanelCard
                key={skill.id}
                role="listitem"
                surface="elevated"
                padding="sm"
                className="skills-launcher__card"
                data-skill-id={skill.id}
                data-skill-source={skill.source}
              >
                <div className="skills-launcher__card-top">
                  <div className="skills-launcher__card-heading">
                    <h3 className="skills-launcher__card-title">{skill.name}</h3>
                    <div className="skills-launcher__card-meta">
                      <span className="skills-launcher__source-label">
                        {skill.sourceLabel}
                      </span>
                      {!isPlugin && (
                        <>
                          <span
                            className="skills-launcher__meta-dot"
                            aria-hidden="true"
                          >
                            ·
                          </span>
                          <span className="skills-launcher__category-tag">
                            {CATEGORY_LABELS[skill.category]}
                          </span>
                        </>
                      )}
                    </div>
                  </div>
                  <span
                    className={[
                      'skills-launcher__badge',
                      isPlugin
                        ? 'skills-launcher__badge--plugin'
                        : 'skills-launcher__badge--builtin',
                    ].join(' ')}
                  >
                    {isPlugin && <Icon name="sidecar" size="xs" />}
                    {isPlugin ? 'Plugin' : 'Integrada'}
                  </span>
                </div>

                <p className="skills-launcher__card-description">
                  {skill.description}
                </p>

                <div
                  className="skills-launcher__trigger-preview"
                  title={skill.triggerText}
                >
                  <span
                    className="skills-launcher__trigger-glyph"
                    aria-hidden="true"
                  >
                    ›
                  </span>
                  <code className="skills-launcher__trigger-code">
                    {skill.triggerText}
                  </code>
                </div>

                <div className="skills-launcher__card-actions">
                  <button
                    type="button"
                    className={[
                      'skills-launcher__action-btn',
                      'skills-launcher__action-btn--copy',
                      isCopyConfirmed
                        ? 'skills-launcher__action-btn--confirmed'
                        : '',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                    onClick={() => void handleCopySkill(skill)}
                    aria-label={`Copiar disparador de ${skill.name}`}
                  >
                    <Icon name={isCopyConfirmed ? 'check' : 'copy'} size="xs" />
                    <span>{isCopyConfirmed ? feedback.label : 'Copiar'}</span>
                  </button>

                  <button
                    type="button"
                    className={[
                      'skills-launcher__action-btn',
                      'skills-launcher__action-btn--use',
                      isUseConfirmed
                        ? 'skills-launcher__action-btn--confirmed'
                        : '',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                    onClick={() => void handleUseSkill(skill)}
                    aria-label={`Usar ${skill.name}`}
                  >
                    <Icon
                      name={isUseConfirmed ? 'check' : 'sparkles'}
                      size="xs"
                    />
                    <span>{isUseConfirmed ? feedback.label : 'Usar'}</span>
                  </button>
                </div>
              </PanelCard>
            );
          })
        )}
      </div>

      <span className="skills-launcher__sr-only" role="status" aria-live="polite">
        {announcement}
      </span>
    </PanelShell>
  );
};

export default SkillsLauncherPanel;
