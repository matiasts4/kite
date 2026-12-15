import React, { useEffect, useMemo, useState } from 'react';
import { Plus, Send, Sparkles, Trash2 } from 'lucide-react';
import { useMessages } from '../../../lib/i18n';
import { modsSecondaryAndArgosUiMessages } from '../../../lib/i18n/messages/modsSecondaryAndArgosUi';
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

const BUILTIN_MACRO_SPECS = [
  {
    id: 'builtin-diff-review',
    titleKey: 'promptDeckBuiltinDiffTitle',
    category: 'review',
    templateKey: 'promptDeckBuiltinDiffTemplate',
  },
  {
    id: 'builtin-fix-tests',
    titleKey: 'promptDeckBuiltinTestsTitle',
    category: 'tests',
    templateKey: 'promptDeckBuiltinTestsTemplate',
  },
  {
    id: 'builtin-odd-plan',
    titleKey: 'promptDeckBuiltinOddTitle',
    category: 'odd',
    templateKey: 'promptDeckBuiltinOddTemplate',
  },
  {
    id: 'builtin-refactor-audit',
    titleKey: 'promptDeckBuiltinArchTitle',
    category: 'architecture',
    templateKey: 'promptDeckBuiltinArchTemplate',
  },
] as const;

const CATEGORY_LABEL_KEYS = {
  all: 'promptDeckCatAll',
  review: 'promptDeckCatReview',
  tests: 'promptDeckCatTests',
  architecture: 'promptDeckCatArchitecture',
  odd: 'promptDeckCatOdd',
} as const satisfies Record<'all' | MacroCategory, string>;

export const PromptDeckMod: React.FC<ModRendererProps> = ({
  region,
  slot,
  config,
  workspaceId,
  onAction,
  onOpenInDock,
}) => {
  const { t } = useMessages(modsSecondaryAndArgosUiMessages);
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

  const builtInMacros: readonly PromptMacro[] = useMemo(
    () =>
      BUILTIN_MACRO_SPECS.map((spec) => ({
        id: spec.id,
        title: t(spec.titleKey),
        category: spec.category,
        template: t(spec.templateKey),
        builtIn: true,
      })),
    [t]
  );

  const allMacros = useMemo(
    () => [...customMacros, ...(showBuiltInPresets ? builtInMacros : [])],
    [customMacros, showBuiltInPresets, builtInMacros]
  );

  const visibleMacros = useMemo(
    () => (category === 'all' ? allMacros : allMacros.filter((m) => m.category === category)),
    [allMacros, category]
  );

  const expandTemplate = (raw: string): string => {
    const branch = git.branch || 'main';
    const wsName = git.workspaceName || session.workspaceName || t('promptDeckFallbackWorkspace');
    const topFile = git.modifiedFiles[0]?.path || t('promptDeckFallbackFile');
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
            <span>{t('promptDeckSidebarTitle', { count: allMacros.length })}</span>
          </span>
          {onOpenInDock && (
            <button className="imv3-link-btn" onClick={onOpenInDock} type="button">
              {t('edit')}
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
    <PanelShell className="hum-panel hum-panel--deck" data-testid="prompt-deck-dock">
      <PanelHeader
        actions={
          <button
            className="hum-btn hum-btn--accent"
            data-testid="prompt-deck-new-btn"
            onClick={() => setAdding((prev) => !prev)}
            type="button"
          >
            <Plus aria-hidden="true" size={12} />
            <span>{adding ? t('cancel') : t('promptDeckNewBtn')}</span>
          </button>
        }
        icon={<Sparkles size={15} />}
        subtitle={t('promptDeckSubtitle')}
        title={t('promptDeckTitle')}
      />

      {adding && (
        <form className="imv3-macro-form" onSubmit={handleSaveMacro}>
          <input
            aria-label={t('promptDeckMacroTitleAria')}
            className="imv3-input"
            onChange={(e) => setDraftTitle(e.target.value)}
            placeholder={t('promptDeckMacroTitlePlaceholder')}
            required
            type="text"
            value={draftTitle}
          />
          <textarea
            aria-label={t('promptDeckMacroTemplateAria')}
            className="imv3-textarea"
            onChange={(e) => setDraftTemplate(e.target.value)}
            placeholder={t('promptDeckMacroTemplatePlaceholder')}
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
                  {t(CATEGORY_LABEL_KEYS[cat])}
                </button>
              ))}
            </div>
            <button className="hum-btn hum-btn--approve" type="submit">
              {t('promptDeckSaveMacroBtn')}
            </button>
          </div>
        </form>
      )}

      <div className="hum-filter-row" role="group" aria-label={t('promptDeckFilterCategoryAria')}>
        {(['all', 'review', 'tests', 'architecture', 'odd'] as const).map((cat) => (
          <button
            key={cat}
            aria-pressed={category === cat}
            className={`hum-filter-chip${category === cat ? ' hum-filter-chip--active' : ''}`}
            onClick={() => setCategory(cat)}
            type="button"
          >
            {t(CATEGORY_LABEL_KEYS[cat])}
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
                  <span className="hum-badge hum-tone--accent">{t(CATEGORY_LABEL_KEYS[macro.category])}</span>
                </div>
                {!macro.builtIn && (
                  <button
                    aria-label={t('promptDeckDeleteMacroAria', { title: macro.title })}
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
                  <span>{t('promptDeckInsertBtn')}</span>
                </button>
              </div>
            </li>
          ))}
        </ul>
      </div>
    </PanelShell>
  );
};
