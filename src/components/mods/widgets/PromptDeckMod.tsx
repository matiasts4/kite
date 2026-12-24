import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Check, Copy, Pencil, Plus, Send, Sparkles, Trash2 } from 'lucide-react';
import { useMessages } from '../../../lib/i18n';
import { modsSecondaryAndArgosUiMessages } from '../../../lib/i18n/messages/modsSecondaryAndArgosUi';
import { readModState } from '../../../lib/ipc/modCatalog';
import { dispatchModIntent } from '../../../lib/mods/modIntentDispatcher';
import type { ModRendererProps } from '../../../lib/mods/modRendererRegistry';
import { useModHostSlice } from '../../../lib/mods/useModHostSlice';
import {
  PROMPTS_UPDATED_EVENT,
  loadCanonicalPrompts,
  mergeLegacyPromptDeckMacros,
  persistCanonicalPrompts,
  type CanonicalPromptItem,
  type LegacyPromptDeckMacro,
} from '../../../lib/prompts/promptStore';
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

function mapCanonicalCategoryToMacroCategory(raw?: string): MacroCategory {
  const normalized = (raw ?? '').trim().toLowerCase();
  if (normalized === 'review') return 'review';
  if (normalized === 'tests' || normalized === 'code') return 'tests';
  if (normalized === 'architecture' || normalized === 'refactor' || normalized === 'docs') {
    return 'architecture';
  }
  if (normalized === 'odd' || normalized === 'agent') return 'odd';
  return 'review';
}

function mapMacroCategoryToCanonical(cat: MacroCategory): string {
  switch (cat) {
    case 'review':
      return 'Review';
    case 'tests':
      return 'Code';
    case 'architecture':
      return 'Refactor';
    case 'odd':
      return 'Agent';
  }
}

function canonicalToPromptMacro(item: CanonicalPromptItem): PromptMacro {
  return {
    id: item.id,
    title: item.title,
    category: mapCanonicalCategoryToMacroCategory(item.category),
    template: item.content,
  };
}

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

  const [canonicalPrompts, setCanonicalPrompts] = useState<CanonicalPromptItem[]>([]);
  const [category, setCategory] = useState<'all' | MacroCategory>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [adding, setAdding] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState('');
  const [draftCategory, setDraftCategory] = useState<MacroCategory>('review');
  const [draftTemplate, setDraftTemplate] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    const hydrate = async () => {
      const current = await loadCanonicalPrompts({ seedStartersIfEmpty: false });
      if (cancelled) return;

      // One-time transparent migration of any legacy Prompt Deck isolated macros into canonical Prompts store.
      const legacyDto = await readModState('prompt-deck', workspaceId ?? null).catch((err) => {
        console.warn('[PromptDeckMod] Failed reading legacy prompt-deck state:', err);
        return null;
      });
      if (cancelled) return;
      const legacySaved = legacyDto?.values?.macros;
      if (Array.isArray(legacySaved) && legacySaved.length > 0) {
        const cleanLegacy = legacySaved.filter(
          (m): m is LegacyPromptDeckMacro =>
            Boolean(
              m &&
                typeof m === 'object' &&
                typeof (m as LegacyPromptDeckMacro).id === 'string' &&
                typeof (m as LegacyPromptDeckMacro).title === 'string' &&
                typeof (m as LegacyPromptDeckMacro).template === 'string'
            )
        );
        const { items } = mergeLegacyPromptDeckMacros(current, cleanLegacy);
        setCanonicalPrompts(items);
        return;
      }

      setCanonicalPrompts(current);
    };

    void hydrate();

    const onUpdated = (event: Event) => {
      const detail = (event as CustomEvent<{ items?: CanonicalPromptItem[] }>).detail;
      if (Array.isArray(detail?.items)) {
        setCanonicalPrompts(detail.items);
      } else {
        void loadCanonicalPrompts({ seedStartersIfEmpty: false }).then((items) => {
          if (!cancelled) setCanonicalPrompts(items);
        });
      }
    };

    if (typeof window !== 'undefined') {
      window.addEventListener(PROMPTS_UPDATED_EVENT, onUpdated);
    }

    return () => {
      cancelled = true;
      if (typeof window !== 'undefined') {
        window.removeEventListener(PROMPTS_UPDATED_EVENT, onUpdated);
      }
    };
  }, [workspaceId]);

  useEffect(() => {
    if (!copiedId) return undefined;
    const timer = window.setTimeout(() => setCopiedId(null), 1800);
    return () => window.clearTimeout(timer);
  }, [copiedId]);

  const customMacros: PromptMacro[] = useMemo(
    () => canonicalPrompts.map(canonicalToPromptMacro),
    [canonicalPrompts]
  );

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

  const expandTemplate = useCallback(
    (raw: string): string => {
      const branch = git.branch || 'main';
      const wsName = git.workspaceName || session.workspaceName || t('promptDeckFallbackWorkspace');
      const topFile = git.modifiedFiles[0]?.path || t('promptDeckFallbackFile');
      return raw
        .replace(/\{\{\s*branch\s*\}\}/gi, branch)
        .replace(/\{\{\s*workspace\s*\}\}/gi, wsName)
        .replace(/\{\{\s*file\s*\}\}/gi, topFile);
    },
    [git.branch, git.workspaceName, git.modifiedFiles, session.workspaceName, t]
  );

  const visibleMacros = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return allMacros.filter((m) => {
      if (category !== 'all' && m.category !== category) return false;
      if (!q) return true;
      const hay = `${m.title} ${m.template} ${expandTemplate(m.template)} ${m.category}`.toLowerCase();
      return hay.includes(q);
    });
  }, [allMacros, category, searchQuery, expandTemplate]);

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

  const handleCopyMacro = async (macro: PromptMacro) => {
    try {
      await navigator.clipboard.writeText(expandTemplate(macro.template));
      setCopiedId(macro.id);
    } catch (err) {
      console.warn('[PromptDeckMod] Failed copying prompt to clipboard:', err);
    }
  };

  const resetDraft = () => {
    setEditingId(null);
    setDraftTitle('');
    setDraftTemplate('');
    setDraftCategory('review');
    setAdding(false);
  };

  const handleStartEdit = (macro: PromptMacro) => {
    setEditingId(macro.id);
    setDraftTitle(macro.title);
    setDraftCategory(macro.category);
    setDraftTemplate(macro.template);
    setAdding(true);
  };

  const handleSaveMacro = (e: React.FormEvent) => {
    e.preventDefault();
    const title = draftTitle.trim();
    const template = draftTemplate.trim();
    if (!title || !template) return;

    let next: CanonicalPromptItem[];
    if (editingId) {
      next = canonicalPrompts.map((item) =>
        item.id === editingId
          ? {
              ...item,
              title,
              content: template,
              category: mapMacroCategoryToCanonical(draftCategory),
            }
          : item
      );
    } else {
      const nextItem: CanonicalPromptItem = {
        id: `custom-${Date.now()}`,
        title,
        content: template,
        category: mapMacroCategoryToCanonical(draftCategory),
        createdAtUnixMs: Date.now(),
      };
      next = [nextItem, ...canonicalPrompts];
    }

    setCanonicalPrompts(next);
    persistCanonicalPrompts(next);
    resetDraft();
  };

  const handleDeleteMacro = (id: string) => {
    const next = canonicalPrompts.filter((m) => m.id !== id);
    setCanonicalPrompts(next);
    persistCanonicalPrompts(next);
    if (editingId === id) {
      resetDraft();
    }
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
            onClick={() => {
              if (adding) {
                resetDraft();
              } else {
                setEditingId(null);
                setAdding(true);
              }
            }}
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
              {editingId ? t('promptDeckUpdateMacroBtn') : t('promptDeckSaveMacroBtn')}
            </button>
          </div>
        </form>
      )}

      <input
        aria-label={t('promptDeckSearchAria')}
        className="imv3-input"
        data-testid="prompt-deck-search"
        onChange={(e) => setSearchQuery(e.target.value)}
        placeholder={t('promptDeckSearchPlaceholder')}
        type="search"
        value={searchQuery}
      />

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
        {visibleMacros.length === 0 ? (
          <p className="hum-empty" data-testid="prompt-deck-empty">
            {t('promptDeckEmptySearch')}
          </p>
        ) : (
          <ul className="hum-list">
            {visibleMacros.map((macro) => (
              <li key={macro.id} className="hum-item" data-testid={`prompt-deck-item-${macro.id}`}>
                <div className="hum-item__top">
                  <div className="hum-item__titles">
                    <span className="hum-item__title">{macro.title}</span>
                    <span className="hum-badge hum-tone--accent">{t(CATEGORY_LABEL_KEYS[macro.category])}</span>
                  </div>
                  {!macro.builtIn && (
                    <div className="hum-item__actions">
                      <button
                        aria-label={t('promptDeckEditMacroAria', { title: macro.title })}
                        className="imv3-mini-icon-btn"
                        onClick={() => handleStartEdit(macro)}
                        type="button"
                      >
                        <Pencil size={11} />
                      </button>
                      <button
                        aria-label={t('promptDeckDeleteMacroAria', { title: macro.title })}
                        className="imv3-mini-icon-btn"
                        onClick={() => handleDeleteMacro(macro.id)}
                        type="button"
                      >
                        <Trash2 size={11} />
                      </button>
                    </div>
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
                  <button
                    className="hum-btn"
                    onClick={() => void handleCopyMacro(macro)}
                    type="button"
                  >
                    {copiedId === macro.id ? (
                      <Check aria-hidden="true" size={11} />
                    ) : (
                      <Copy aria-hidden="true" size={11} />
                    )}
                    <span>{copiedId === macro.id ? t('promptDeckCopiedBtn') : t('promptDeckCopyBtn')}</span>
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </PanelShell>
  );
};
