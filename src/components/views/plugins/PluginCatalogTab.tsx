import React, { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { translate, useMessages, type AppLocale } from '../../../lib/i18n';
import { routinesPluginsNotificationsMessages } from '../../../lib/i18n/messages/routinesPluginsNotifications';
import {
  pluginCatalogFetch,
  pluginCatalogInstall,
  pluginCatalogSaveSources,
  type PluginCatalogEntry,
  type PluginCatalogFetchError,
  type PluginCatalogSource,
  type PluginRecordDto,
} from '../../../lib/ipc/pluginRuntime';
import { SelectMenu, type SelectMenuRow } from '../../ui/SelectMenu';
import {
  ClearIcon,
  ExternalLinkIcon,
  PuzzleIcon,
  RefreshIcon,
  SearchIcon,
} from './pluginIcons';
import './plugin-catalog.css';

export type CatalogStatusFilter = 'all' | 'available' | 'installed' | 'updates';

export interface PluginCatalogTabProps {
  workspaceId?: string | null;
  onInstalled?: (plugin: PluginRecordDto) => void;
}

const STATUS_LABEL_KEYS: Record<
  CatalogStatusFilter,
  keyof typeof routinesPluginsNotificationsMessages.en
> = {
  all: 'catalogStatusAll',
  available: 'catalogStatusAvailable',
  installed: 'catalogStatusInstalled',
  updates: 'catalogStatusUpdates',
};

const CATEGORY_ORDER = ['developer', 'productivity', 'creative', 'design', 'finance', 'marketing'];

const CATEGORY_LABEL_KEYS: Record<string, keyof typeof routinesPluginsNotificationsMessages.en> = {
  developer: 'catalogCatDeveloper',
  productivity: 'catalogCatProductivity',
  creative: 'catalogCatCreative',
  design: 'catalogCatDesign',
  finance: 'catalogCatFinance',
  marketing: 'catalogCatMarketing',
};

function normalizeCatalogCategory(raw?: string | null): string {
  return (raw ?? '').trim().toLowerCase();
}

function formatCategoryLabel(
  categoryKey: string,
  t: (key: keyof typeof routinesPluginsNotificationsMessages.en) => string,
): string {
  if (categoryKey === 'all') return t('catalogCatAll');
  const mapped = CATEGORY_LABEL_KEYS[categoryKey];
  if (mapped) return t(mapped);
  return categoryKey.charAt(0).toUpperCase() + categoryKey.slice(1);
}

function formatCatalogError(err: unknown, locale?: AppLocale): string {
  if (err instanceof Error && err.message.trim()) return err.message;
  if (typeof err === 'string' && err.trim()) return err;
  return translate(routinesPluginsNotificationsMessages, 'catalogErrorFallback', undefined, locale);
}

function inferFeedName(rawUrl: string, locale?: AppLocale): string {
  const cleaned = rawUrl.trim().replace(/[\\/]+$/, '');
  const parts = cleaned.split(/[\\/]/).filter(Boolean);
  return (
    parts[parts.length - 1] ||
    translate(routinesPluginsNotificationsMessages, 'catalogInferFeedFallback', undefined, locale)
  );
}

function createUniqueSourceId(nameOrUrl: string, existing: readonly PluginCatalogSource[]): string {
  const base =
    nameOrUrl
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'feed';
  const taken = new Set(existing.map((s) => s.id.toLowerCase()));
  if (!taken.has(base)) return base;
  let suffix = 2;
  while (taken.has(`${base}-${suffix}`)) {
    suffix += 1;
  }
  return `${base}-${suffix}`;
}

function isSafeHttpHref(raw?: string | null): raw is string {
  if (!raw) return false;
  const trimmed = raw.trim().toLowerCase();
  return trimmed.startsWith('https://') || trimmed.startsWith('http://');
}

export function filterCatalogEntries(
  entries: readonly PluginCatalogEntry[],
  searchQuery: string,
  statusFilter: CatalogStatusFilter,
  categoryFilter: string = 'all'
): PluginCatalogEntry[] {
  let list = entries;
  if (statusFilter === 'available') {
    list = list.filter((entry) => !entry.installed);
  } else if (statusFilter === 'installed') {
    list = list.filter((entry) => entry.installed);
  } else if (statusFilter === 'updates') {
    list = list.filter((entry) => entry.installed && entry.updateAvailable);
  }

  const normalizedCategory = normalizeCatalogCategory(categoryFilter);
  if (normalizedCategory && normalizedCategory !== 'all') {
    list = list.filter((entry) => normalizeCatalogCategory(entry.category) === normalizedCategory);
  }

  const query = searchQuery.trim().toLowerCase();
  if (!query) return [...list];

  const tokens = query.split(/\s+/).filter(Boolean);
  return list.filter((entry) => {
    const haystack = [
      entry.displayName,
      entry.name,
      entry.id,
      entry.description,
      entry.author ?? '',
      entry.category ?? '',
      entry.sourceName,
      ...entry.keywords,
    ]
      .join(' ')
      .toLowerCase();
    return tokens.every((token) => haystack.includes(token));
  });
}

export const PluginCatalogTab: React.FC<PluginCatalogTabProps> = ({
  workspaceId,
  onInstalled,
}) => {
  const { locale, t } = useMessages(routinesPluginsNotificationsMessages);
  const [sources, setSources] = useState<PluginCatalogSource[]>([]);
  const [entries, setEntries] = useState<PluginCatalogEntry[]>([]);
  const [feedErrors, setFeedErrors] = useState<PluginCatalogFetchError[]>([]);
  const [requestError, setRequestError] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [savingSources, setSavingSources] = useState<boolean>(false);
  const [installingKey, setInstallingKey] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<CatalogStatusFilter>('all');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [sourcesExpanded, setSourcesExpanded] = useState(false);
  const [newFeedName, setNewFeedName] = useState('');
  const [newFeedUrl, setNewFeedUrl] = useState('');

  const mountedRef = useRef(true);
  const didInitSourcesRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadCatalog = useCallback(async () => {
    setLoading(true);
    try {
      const result = await pluginCatalogFetch(workspaceId ?? undefined);
      if (!mountedRef.current) return;
      const nextSources = Array.isArray(result.sources) ? result.sources : [];
      const nextEntries = Array.isArray(result.entries) ? result.entries : [];
      const nextErrors = Array.isArray(result.errors) ? result.errors : [];
      setSources(nextSources);
      setEntries(nextEntries);
      setFeedErrors(nextErrors);
      setRequestError(null);
      if (!didInitSourcesRef.current) {
        didInitSourcesRef.current = true;
        setSourcesExpanded(nextEntries.length === 0 || nextErrors.length > 0);
      }
    } catch (err) {
      const msg = formatCatalogError(err, locale);
      console.warn('[PluginCatalogTab] pluginCatalogFetch failed:', err);
      if (!mountedRef.current) return;
      setRequestError(msg);
      if (!didInitSourcesRef.current) {
        didInitSourcesRef.current = true;
        setSourcesExpanded(true);
      }
    } finally {
      if (mountedRef.current) {
        setLoading(false);
      }
    }
  }, [locale, workspaceId]);

  useEffect(() => {
    void loadCatalog();
  }, [loadCatalog]);

  const persistSources = useCallback(
    async (nextSources: PluginCatalogSource[]) => {
      setSavingSources(true);
      setRequestError(null);
      try {
        const saved = await pluginCatalogSaveSources(nextSources);
        if (!mountedRef.current) return;
        setSources(Array.isArray(saved) ? saved : nextSources);
        await loadCatalog();
      } catch (err) {
        const msg = formatCatalogError(err, locale);
        console.warn('[PluginCatalogTab] pluginCatalogSaveSources failed:', err);
        if (mountedRef.current) {
          setRequestError(msg);
        }
      } finally {
        if (mountedRef.current) {
          setSavingSources(false);
        }
      }
    },
    [loadCatalog, locale]
  );

  const handleAddSource = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (savingSources) return;
    const trimmedUrl = newFeedUrl.trim();
    if (!trimmedUrl) {
      setRequestError(t('catalogErrorMissingUrl'));
      return;
    }
    const resolvedName = newFeedName.trim() || inferFeedName(trimmedUrl, locale);
    const nextSource: PluginCatalogSource = {
      id: createUniqueSourceId(resolvedName, sources),
      name: resolvedName,
      url: trimmedUrl,
      enabled: true,
    };
    setNewFeedName('');
    setNewFeedUrl('');
    await persistSources([...sources, nextSource]);
  };

  const handleToggleSource = async (sourceId: string) => {
    if (savingSources) return;
    const nextSources = sources.map((src) =>
      src.id === sourceId ? { ...src, enabled: !src.enabled } : src
    );
    await persistSources(nextSources);
  };

  const handleRemoveSource = async (sourceId: string) => {
    if (savingSources) return;
    const nextSources = sources.filter((src) => src.id !== sourceId);
    await persistSources(nextSources);
  };

  const handleInstallEntry = async (entry: PluginCatalogEntry) => {
    const key = `${entry.sourceId}:${entry.id}`;
    if (installingKey) return;
    setInstallingKey(key);
    setRequestError(null);
    try {
      const installedRecord = await pluginCatalogInstall({
        sourceId: entry.sourceId,
        entryId: entry.id,
        workspaceId: workspaceId ?? undefined,
      });
      if (!mountedRef.current) return;
      setEntries((prev) =>
        prev.map((item) =>
          item.sourceId === entry.sourceId && item.id === entry.id
            ? {
                ...item,
                installed: true,
                installedVersion: installedRecord.version ?? item.version ?? null,
                updateAvailable: false,
              }
            : item
        )
      );
      onInstalled?.(installedRecord);
      await loadCatalog();
    } catch (err) {
      const msg = formatCatalogError(err, locale);
      console.warn('[PluginCatalogTab] pluginCatalogInstall failed:', err);
      if (mountedRef.current) {
        setRequestError(msg);
      }
    } finally {
      if (mountedRef.current) {
        setInstallingKey(null);
      }
    }
  };

  const availableCount = useMemo(
    () => entries.filter((entry) => !entry.installed).length,
    [entries]
  );
  const installedCount = useMemo(
    () => entries.filter((entry) => entry.installed).length,
    [entries]
  );
  const updatesCount = useMemo(
    () => entries.filter((entry) => entry.installed && entry.updateAvailable).length,
    [entries]
  );

  const filterRows: SelectMenuRow[] = useMemo(
    () => [
      { id: 'all', title: t('catalogStatusAll'), badge: String(entries.length) },
      { id: 'available', title: t('catalogStatusAvailable'), badge: String(availableCount) },
      { id: 'installed', title: t('catalogStatusInstalled'), badge: String(installedCount) },
      { id: 'updates', title: t('catalogStatusUpdates'), badge: String(updatesCount) },
    ],
    [entries.length, availableCount, installedCount, updatesCount, t]
  );

  const availableCategories = useMemo(() => {
    const found = new Set<string>();
    for (const entry of entries) {
      const cat = normalizeCatalogCategory(entry.category);
      if (cat) found.add(cat);
    }
    return Array.from(found).sort((a, b) => {
      const ai = CATEGORY_ORDER.indexOf(a);
      const bi = CATEGORY_ORDER.indexOf(b);
      if (ai !== -1 && bi !== -1) return ai - bi;
      if (ai !== -1) return -1;
      if (bi !== -1) return 1;
      return a.localeCompare(b);
    });
  }, [entries]);

  const deferredSearch = useDeferredValue(searchQuery);
  const filteredEntries = useMemo(
    () => filterCatalogEntries(entries, deferredSearch, statusFilter, categoryFilter),
    [entries, deferredSearch, statusFilter, categoryFilter]
  );

  const hasAlerts = Boolean(requestError) || feedErrors.length > 0;

  return (
    <div className="plugin-catalog">
      <div className="plugin-catalog__toolbar">
        <label className="plugin-search plugin-catalog__search">
          <SearchIcon size={13} />
          <input
            type="search"
            aria-label={t('catalogSearchAria')}
            placeholder={t('catalogSearchPlaceholder')}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && searchQuery) {
                e.preventDefault();
                setSearchQuery('');
              }
            }}
          />
          {searchQuery ? (
            <button
              type="button"
              aria-label={t('catalogClearSearchAria')}
              onClick={() => setSearchQuery('')}
            >
              <ClearIcon size={12} />
            </button>
          ) : null}
        </label>

        <div className="plugin-catalog__toolbar-actions">
          <SelectMenu
            variant="toolbar"
            label={t('catalogFilterSelectLabel')}
            value={statusFilter}
            triggerLabel={t(STATUS_LABEL_KEYS[statusFilter])}
            minWidth={180}
            className="plugin-catalog__filter-select"
            rows={filterRows}
            onSelect={(id) => setStatusFilter(id as CatalogStatusFilter)}
          />

          <button
            type="button"
            className="secondary-button plugin-catalog__refresh-btn"
            disabled={loading}
            onClick={() => void loadCatalog()}
          >
            <RefreshIcon size={12} />
            <span>{t('commonRefresh')}</span>
          </button>
        </div>
      </div>

      {availableCategories.length > 0 ? (
        <div className="plugin-category-strip" role="group" aria-label={t('catalogFilterSelectLabel')}>
          {(['all', ...availableCategories] as const).map((cat) => {
            const active = categoryFilter === cat;
            return (
              <button
                key={cat}
                type="button"
                aria-pressed={active}
                onClick={() => setCategoryFilter(cat)}
                className={`plugin-category-pill${active ? ' plugin-category-pill--active' : ''}`}
              >
                {formatCategoryLabel(cat, t)}
              </button>
            );
          })}
        </div>
      ) : null}

      <section className="plugin-catalog__sources" aria-label={t('catalogSourcesAria')}>
        <div className="plugin-catalog__sources-header">
          <div className="plugin-catalog__sources-title-group">
            <h3 className="plugin-catalog__sources-title">{t('catalogSourcesTitle')}</h3>
            <span className="plugin-catalog__sources-count">{sources.length}</span>
          </div>
          <button
            type="button"
            className="plugin-catalog__toggle-sources-btn"
            aria-expanded={sourcesExpanded}
            onClick={() => setSourcesExpanded((prev) => !prev)}
          >
            {sourcesExpanded ? t('catalogHideFeeds') : t('catalogManageFeeds')}
          </button>
        </div>

        {sourcesExpanded ? (
          <>
            <form className="plugin-catalog__source-form" onSubmit={(e) => void handleAddSource(e)}>
              <input
                type="text"
                className="plugin-catalog__input plugin-catalog__input--name"
                aria-label={t('catalogFeedNameAria')}
                placeholder={t('catalogFeedNamePlaceholder')}
                disabled={savingSources}
                value={newFeedName}
                onChange={(e) => setNewFeedName(e.currentTarget.value)}
              />
              <input
                type="text"
                className="plugin-catalog__input plugin-catalog__input--url"
                aria-label={t('catalogFeedUrlAria')}
                placeholder={t('catalogFeedUrlPlaceholder')}
                disabled={savingSources}
                value={newFeedUrl}
                onChange={(e) => {
                  setNewFeedUrl(e.currentTarget.value);
                  if (requestError) setRequestError(null);
                }}
              />
              <button
                type="submit"
                className="primary-button plugin-catalog__add-btn"
                disabled={savingSources}
              >
                {savingSources ? t('commonSaving') : t('catalogAddFeedBtn')}
              </button>
            </form>

            {sources.length === 0 ? (
              <p className="plugin-catalog__empty-hint">
                {t('catalogNoFeedsHint')}
              </p>
            ) : (
              <div className="plugin-catalog__source-list">
                {sources.map((src) => {
                  const label = src.name || src.url;
                  return (
                    <div key={src.id} className="plugin-catalog__source-row">
                      <div className="plugin-catalog__source-meta">
                        <button
                          type="button"
                          role="switch"
                          aria-checked={src.enabled}
                          aria-label={t('catalogToggleFeedAria', { label })}
                          className="ui-switch"
                          disabled={savingSources}
                          onClick={() => void handleToggleSource(src.id)}
                        >
                          <span className="ui-switch__knob" />
                        </button>
                        <div className="plugin-catalog__source-copy">
                          <span className="plugin-catalog__source-name">{label}</span>
                          <span className="plugin-catalog__source-url">{src.url}</span>
                        </div>
                      </div>
                      <button
                        type="button"
                        className="plugin-catalog__remove-btn"
                        aria-label={t('catalogRemoveFeedAria', { label })}
                        disabled={savingSources}
                        onClick={() => void handleRemoveSource(src.id)}
                      >
                        {t('commonRemove')}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        ) : null}
      </section>

      {hasAlerts ? (
        <div role="alert" className="plugin-catalog__error-banner">
          {requestError ? <span>{requestError}</span> : null}
          {feedErrors.length > 0 ? (
            <ul className="plugin-catalog__error-list">
              {feedErrors.map((err) => (
                <li key={`${err.sourceId}:${err.message}`}>
                  <strong>{err.sourceName || err.sourceId}:</strong> {err.message}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      {loading && entries.length === 0 ? (
        <div className="plugin-empty-card">
          <span aria-hidden="true" className="plugin-empty-card__icon">
            <PuzzleIcon size={18} />
          </span>
          <h3 className="plugin-empty-card__title">{t('catalogLoadingTitle')}</h3>
          <p className="plugin-empty-card__copy">
            {t('catalogLoadingDesc')}
          </p>
        </div>
      ) : sources.length === 0 ? (
        <div className="plugin-empty-card">
          <span aria-hidden="true" className="plugin-empty-card__icon">
            <PuzzleIcon size={18} />
          </span>
          <h3 className="plugin-empty-card__title">{t('catalogEmptySourcesTitle')}</h3>
          <p className="plugin-empty-card__copy">
            {t('catalogEmptySourcesDesc')}
          </p>
        </div>
      ) : filteredEntries.length === 0 ? (
        <p className="plugin-grid__empty">
          {entries.length === 0
            ? t('catalogEmptyFromFeeds')
            : t('catalogEmptyFilter')}
        </p>
      ) : (
        <div className="plugin-catalog__grid">
          {filteredEntries.map((entry) => {
            const entryKey = `${entry.sourceId}:${entry.id}`;
            const isInstalling = installingKey === entryKey;
            const title = entry.displayName || entry.name;
            const externalHref = isSafeHttpHref(entry.homepage)
              ? entry.homepage
              : isSafeHttpHref(entry.repository)
                ? entry.repository
                : null;

            const buttonLabel = isInstalling
              ? entry.updateAvailable
                ? t('catalogBtnUpdating')
                : t('catalogBtnInstalling')
              : entry.installed
                ? entry.updateAvailable
                  ? t('catalogBtnUpdate')
                  : t('catalogBtnInstalled')
                : t('catalogBtnInstall');

            const isActionDisabled =
              Boolean(installingKey) || (entry.installed && !entry.updateAvailable);

            return (
              <article
                key={entryKey}
                className="plugin-catalog__card"
                aria-label={t('catalogCardAria', { title })}
              >
                <div className="plugin-catalog__card-top">
                  <span aria-hidden="true" className="plugin-catalog__tile">
                    <PuzzleIcon size={18} />
                  </span>

                  <div className="plugin-catalog__identity">
                    <div className="plugin-catalog__title-row">
                      <strong className="plugin-catalog__title">{title}</strong>
                      {entry.version ? (
                        <span className="plugin-catalog__version">{entry.version}</span>
                      ) : null}
                    </div>
                    <div className="plugin-catalog__meta-row">
                      <span className="plugin-catalog__source-pill">{entry.sourceName}</span>
                      <span className="plugin-catalog__kind-pill">{entry.installKind}</span>
                      {entry.configSchema && entry.configSchema.length > 0 ? (
                        <span className="plugin-catalog__schema-pill">
                          {t('catalogConfigSchemaBadge', { count: entry.configSchema.length })}
                        </span>
                      ) : null}
                      {entry.author ? (
                        <span className="plugin-catalog__author">{entry.author}</span>
                      ) : null}
                    </div>
                  </div>

                  {entry.installed ? (
                    <span
                      className={`plugin-catalog__status-pill${
                        entry.updateAvailable
                          ? ' plugin-catalog__status-pill--update'
                          : ' plugin-catalog__status-pill--installed'
                      }`}
                    >
                      {entry.updateAvailable
                        ? t('catalogBadgeUpdateAvailable')
                        : t('catalogBtnInstalled')}
                    </span>
                  ) : null}
                </div>

                <p className="plugin-catalog__description">
                  {entry.description || t('catalogDefaultDesc')}
                </p>

                {entry.keywords.length > 0 ? (
                  <div className="plugin-catalog__keywords">
                    {entry.keywords.slice(0, 4).map((kw) => (
                      <span key={kw} className="plugin-catalog__tag">
                        {kw}
                      </span>
                    ))}
                  </div>
                ) : null}

                <div className="plugin-catalog__card-footer">
                  <div className="plugin-catalog__footer-meta">
                    {entry.installed && entry.installedVersion ? (
                      <span className="plugin-catalog__installed-ver">
                        {t('catalogLocalVersion', {
                          version: entry.installedVersion.replace(/^v/i, ''),
                        })}
                      </span>
                    ) : null}
                    {externalHref ? (
                      <a
                        className="plugin-catalog__link"
                        href={externalHref}
                        target="_blank"
                        rel="noreferrer noopener"
                      >
                        <ExternalLinkIcon size={12} />
                        <span>{t('catalogRepoLink')}</span>
                      </a>
                    ) : null}
                  </div>

                  <button
                    type="button"
                    className={`${
                      entry.installed && !entry.updateAvailable
                        ? 'secondary-button'
                        : 'primary-button'
                    } plugin-catalog__action-btn`}
                    disabled={isActionDisabled}
                    aria-busy={isInstalling}
                    onClick={() => void handleInstallEntry(entry)}
                  >
                    {buttonLabel}
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
};

export default PluginCatalogTab;
