import React, { useEffect, useMemo, useState } from 'react';
import { Plus, Send, Sparkles, Trash2 } from 'lucide-react';
import { readModState, writeModState } from '../../../lib/ipc/modCatalog';
import { dispatchModIntent } from '../../../lib/mods/modIntentDispatcher';
import type { ModRendererProps } from '../../../lib/mods/modRendererRegistry';
import { useModHostSlice } from '../../../lib/mods/useModHostSlice';
import { PanelHeader, PanelShell } from '../../ui/PanelPrimitives';
import './high-utility-mods.css';
import './interactive-mods-v3.css';

type MacroCategory = 'review' | 'tests' | 'architecture' | 'odd';

interface PromptMacro {
  id: string;
  title: string;
  category: MacroCategory;
  template: string;
  builtIn?: boolean;
}

const BUILTIN_MACROS: readonly PromptMacro[] = [
  {
    id: 'builtin-diff-review',
    title: 'Auditar diff actual',
    category: 'review',
    template: 'Revisa los cambios en la rama `{{branch}}` del workspace {{workspace}} buscando regresiones, casos borde y riesgos de seguridad.',
    builtIn: true,
  },
  {
    id: 'builtin-fix-tests',
    title: 'Correr tests y corregir',
    category: 'tests',
    template: 'Ejecuta los tests relevantes de {{workspace}}, analiza cualquier fallo y aplica el fix con pruebas de regresión.',
    builtIn: true,
  },
  {
    id: 'builtin-odd-plan',
    title: 'Diseñar ODD limpio',
    category: 'odd',
    template: 'Releva los archivos impactados en {{workspace}} y redacta un plan ODD claro con specs verificables y riesgos antes de editar código.',
    builtIn: true,
  },
  {
    id: 'builtin-refactor-audit',
    title: 'Revisar arquitectura',
    category: 'architecture',
    template: 'Analiza el acoplamiento y tamaño de módulos modificados en `{{branch}}` y propone una descomposición limpia sin romper contratos.',
    builtIn: true,
  },
];

const CATEGORY_LABELS: Record<'all' | MacroCategory, string> = {
  all: 'Todos',
  review: 'Revisión',
  tests: 'Tests',
  architecture: 'Arquitectura',
  odd: 'ODD',
};

export const PromptDeckMod: React.FC<ModRendererProps> = ({
  region,
  slot,
  config,
  workspaceId,
  onAction,
  onOpenInDock,
}) => {
  const git = useModHostSlice('git');
  const session = useModHostSlice('session');
  const showBuiltInPresets = config?.showBuiltInPresets !== false;

  const [customMacros, setCustomMacros] = useState<PromptMacro[]>([]);
  const [category, setCategory] = useState<'all' | MacroCategory>('all');
  const [adding, setAdding] = useState(false);
  const [draftTitle, setDraftTitle] = useState('');
  const [draftCategory, setDraftCategory] = useState<MacroCategory>('review');
  const [draftTemplate, setDraftTemplate] = useState('');

  useEffect(() => {
    let cancelled = false;
    void readModState('prompt-deck', workspaceId ?? null)
      .then((dto) => {
        if (cancelled) return;
        const saved = dto?.values?.macros;
        if (Array.isArray(saved)) {
          const clean = saved.filter(
            (m): m is PromptMacro =>
              Boolean(m && typeof m === 'object' && typeof (m as PromptMacro).id === 'string' && typeof (m as PromptMacro).title === 'string')
          );
          setCustomMacros(clean);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [workspaceId]);

  const allMacros = useMemo(
    () => [...customMacros, ...(showBuiltInPresets ? BUILTIN_MACROS : [])],
    [customMacros, showBuiltInPresets]
  );

  const visibleMacros = useMemo(
    () => (category === 'all' ? allMacros : allMacros.filter((m) => m.category === category)),
    [allMacros, category]
  );

  const expandTemplate = (raw: string): string => {
    const branch = git.branch || 'main';
    const wsName = git.workspaceName || session.workspaceName || 'el proyecto';
    const topFile = git.modifiedFiles[0]?.path || 'los archivos activos';
    return raw
      .replace(/\{\{\s*branch\s*\}\}/gi, branch)
      .replace(/\{\{\s*workspace\s*\}\}/gi, wsName)
      .replace(/\{\{\s*file\s*\}\}/gi, topFile);
  };

  const intentOpts = {
    explicitUserGesture: true,
    sourceModId: 'prompt-deck',
    onLegacyAction: onAction,
  } as const;

  const handleInsertMacro = (macro: PromptMacro) => {
    dispatchModIntent(
      { type: 'prompt.insert', text: expandTemplate(macro.template) },
      intentOpts
    );
  };

  const handleSaveMacro = (e: React.FormEvent) => {
    e.preventDefault();
    const title = draftTitle.trim();
    const template = draftTemplate.trim();
    if (!title || !template) return;
    const next: PromptMacro[] = [
      { id: `custom-${Date.now()}`, title, category: draftCategory, template },
      ...customMacros,
    ];
    setCustomMacros(next);
    void writeModState('prompt-deck', { macros: next }, workspaceId ?? null).catch(() => {});
    setDraftTitle('');
    setDraftTemplate('');
    setAdding(false);
  };

  const handleDeleteMacro = (id: string) => {
    const next = customMacros.filter((m) => m.id !== id);
    setCustomMacros(next);
    void writeModState('prompt-deck', { macros: next }, workspaceId ?? null).catch(() => {});
  };

  if (slot === 'composer.toolbar') {
    return (
      <div className="imv3-composer-row" data-testid="prompt-deck-composer">
        {allMacros.slice(0, 3).map((macro) => (
          <button
            key={macro.id}
            className="imv3-composer-chip"
            onClick={() => handleInsertMacro(macro)}
            title={expandTemplate(macro.template)}
            type="button"
          >
            <Sparkles aria-hidden="true" size={10} />
            <span>{macro.title}</span>
          </button>
        ))}
      </div>
    );
  }

  if (region === 'sidebar' || slot === 'sidebar.mod-dock') {
    return (
      <div className="imv3-sidebar-card" data-testid="prompt-deck-sidebar">
        <div className="imv3-sidebar-head">
          <span className="imv3-sidebar-title">
            <Sparkles aria-hidden="true" size={12} />
            <span>Prompts ({allMacros.length})</span>
          </span>
          {onOpenInDock && (
            <button className="imv3-link-btn" onClick={onOpenInDock} type="button">
              Editar
            </button>
          )}
        </div>
        <div className="imv3-sidebar-list">
          {allMacros.slice(0, 2).map((macro) => (
            <button
              key={macro.id}
              className="imv3-sidebar-row imv3-sidebar-row--btn"
              onClick={() => handleInsertMacro(macro)}
              type="button"
            >
              <span className="imv3-row-label">{macro.title}</span>
              <Send aria-hidden="true" size={11} />
            </button>
          ))}
        </div>
      </div>
    );
  }

  return (
    <PanelShell className="hum-panel" data-testid="prompt-deck-dock">
      <PanelHeader
        actions={
          <button
            className="hum-btn hum-btn--accent"
            data-testid="prompt-deck-new-btn"
            onClick={() => setAdding((prev) => !prev)}
            type="button"
          >
            <Plus aria-hidden="true" size={12} />
            <span>{adding ? 'Cancelar' : 'Nuevo'}</span>
          </button>
        }
        icon={<Sparkles size={15} />}
        subtitle="Variables: {{branch}}, {{workspace}}, {{file}}"
        title="Biblioteca de Prompts"
      />

      {adding && (
        <form className="imv3-macro-form" onSubmit={handleSaveMacro}>
          <input
            aria-label="Título del macro"
            className="imv3-input"
            onChange={(e) => setDraftTitle(e.target.value)}
            placeholder="Ej: Auditoría de rendimiento"
            required
            type="text"
            value={draftTitle}
          />
          <textarea
            aria-label="Plantilla del prompt"
            className="imv3-textarea"
            onChange={(e) => setDraftTemplate(e.target.value)}
            placeholder="Escribe el prompt usando {{branch}} o {{workspace}}..."
            required
            rows={3}
            value={draftTemplate}
          />
          <div className="imv3-form-foot">
            <div className="hum-filter-row">
              {(['review', 'tests', 'architecture', 'odd'] as const).map((cat) => (
                <button
                  key={cat}
                  aria-pressed={draftCategory === cat}
                  className={`hum-filter-chip${draftCategory === cat ? ' hum-filter-chip--active' : ''}`}
                  onClick={() => setDraftCategory(cat)}
                  type="button"
                >
                  {CATEGORY_LABELS[cat]}
                </button>
              ))}
            </div>
            <button className="hum-btn hum-btn--approve" type="submit">
              Guardar macro
            </button>
          </div>
        </form>
      )}

      <div className="hum-filter-row" role="group" aria-label="Filtrar categoría de prompt">
        {(['all', 'review', 'tests', 'architecture', 'odd'] as const).map((cat) => (
          <button
            key={cat}
            aria-pressed={category === cat}
            className={`hum-filter-chip${category === cat ? ' hum-filter-chip--active' : ''}`}
            onClick={() => setCategory(cat)}
            type="button"
          >
            {CATEGORY_LABELS[cat]}
          </button>
        ))}
      </div>

      <div className="hum-body">
        <ul className="hum-list">
          {visibleMacros.map((macro) => (
            <li key={macro.id} className="hum-item" data-testid={`prompt-deck-item-${macro.id}`}>
              <div className="hum-item__top">
                <div className="hum-item__titles">
                  <span className="hum-item__title">{macro.title}</span>
                  <span className="hum-badge hum-tone--accent">{CATEGORY_LABELS[macro.category]}</span>
                </div>
                {!macro.builtIn && (
                  <button
                    aria-label={`Eliminar macro ${macro.title}`}
                    className="imv3-mini-icon-btn"
                    onClick={() => handleDeleteMacro(macro.id)}
                    type="button"
                  >
                    <Trash2 size={11} />
                  </button>
                )}
              </div>
              <p className="hum-item__summary">{expandTemplate(macro.template)}</p>
              <div className="hum-item__actions">
                <button
                  className="hum-btn hum-btn--accent"
                  onClick={() => handleInsertMacro(macro)}
                  type="button"
                >
                  <Send aria-hidden="true" size={11} />
                  <span>Insertar en compositor</span>
                </button>
              </div>
            </li>
          ))}
        </ul>
      </div>
    </PanelShell>
  );
};
