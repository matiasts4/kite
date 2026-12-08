import { useCallback, useEffect, useRef, useState } from 'react';
import {
  DEFAULT_KITE_TEMPLATE,
  validateTemplateManifest,
  type KiteTemplateManifest,
} from '../../lib/templates/templateSchema';
import {
  LAYOUT_PREFERENCES_CHANGED_EVENT,
  LAYOUT_SCOPE_BINDINGS_STORAGE_KEY,
  TEMPLATE_CHANGED_EVENT,
  applyTemplateToDocument,
  clearStoredActiveTemplate,
  commitPreviewTemplate,
  ensureTemplateBootPreseeded,
  getActiveTemplateState,
  getLayoutScopeBindings,
  previewTemplate,
  readStoredActiveTemplateId,
  resolveScopedLayoutId,
  revertPreviewTemplate,
  setScopedLayoutBinding,
  writeStoredActiveTemplate,
  type LayoutPreferencesChangedDetail,
  type TemplateChangedEventDetail,
} from '../../lib/templates/templateRuntime';
import { translate } from '../../lib/i18n';
import { rightDockChromeMessages } from '../../lib/i18n/messages/rightDockChrome';

export interface UseAppTemplateOptions {
  /**
   * Optional async loader for installed manifests stored on disk / Tauri backend.
   * When omitted, only DEFAULT_KITE_TEMPLATE or directly passed manifests can be hydrated.
   */
  loadInstalledManifest?: (id: string) => Promise<unknown | null>;
  /**
   * Optional persistence hook for backend app_state storage (e.g. Tauri IPC).
   */
  persistActiveTemplateId?: (id: string) => Promise<void> | void;
  /**
   * Optional work mode for scoped layout resolution (`workspace > mode > global`).
   */
  mode?: 'code' | 'chat' | null;
  /**
   * Optional active workspace ID for scoped layout resolution (`workspace > mode > global`).
   */
  workspaceId?: string | null;
}

export interface ApplyTemplateOutcome {
  ok: boolean;
  fellBack: boolean;
  errors?: string[];
}

export interface UseAppTemplateReturn {
  activeTemplate: KiteTemplateManifest;
  activeTemplateId: string;
  resolvedScopedTemplateId: string;
  isPreviewing: boolean;
  previewTemplateManifest: KiteTemplateManifest | null;
  applyTemplate: (
    manifestOrId: KiteTemplateManifest | string,
    assetObjectUrls?: Record<string, string>
  ) => Promise<ApplyTemplateOutcome>;
  startPreview: (
    manifest: KiteTemplateManifest,
    assetObjectUrls?: Record<string, string>
  ) => { ok: boolean; errors?: string[] };
  commitPreview: () => Promise<KiteTemplateManifest>;
  revertPreview: () => KiteTemplateManifest;
  resetToDefault: () => Promise<void>;
  fallbackNotice: string | null;
  clearFallbackNotice: () => void;
}

function hasStoredScopeBindings(): boolean {
  try {
    return Boolean(localStorage.getItem(LAYOUT_SCOPE_BINDINGS_STORAGE_KEY));
  } catch {
    return false;
  }
}

function resolveDesiredLayoutId(
  mode?: 'code' | 'chat' | null,
  workspaceId?: string | null
): string {
  const bindings = getLayoutScopeBindings();
  const cleanWs = typeof workspaceId === 'string' ? workspaceId.trim() : '';
  const hasWsOverride = Boolean(cleanWs && bindings.byWorkspace?.[cleanWs]);
  const hasModeOverride = Boolean(
    (mode === 'code' || mode === 'chat') && bindings.byMode?.[mode]
  );
  if (hasWsOverride || hasModeOverride || hasStoredScopeBindings()) {
    return resolveScopedLayoutId({ mode, workspaceId });
  }
  return readStoredActiveTemplateId();
}

/**
 * React controller for Kite's single-active-template lifecycle, live preview/rollback,
 * scoped layout resolution (`workspace > mode > global`), and automatic safe fallback.
 */
export function useAppTemplate(options: UseAppTemplateOptions = {}): UseAppTemplateReturn {
  const { loadInstalledManifest, persistActiveTemplateId, mode = null, workspaceId = null } = options;

  const initialBootRef = useRef<ReturnType<typeof ensureTemplateBootPreseeded> | null>(null);
  if (!initialBootRef.current) {
    initialBootRef.current = ensureTemplateBootPreseeded();
  }

  const [activeTemplate, setActiveTemplate] = useState<KiteTemplateManifest>(
    () => initialBootRef.current?.manifest ?? DEFAULT_KITE_TEMPLATE
  );
  const [isPreviewing, setIsPreviewing] = useState<boolean>(
    () => getActiveTemplateState().isPreviewing
  );
  const [previewTemplateManifest, setPreviewTemplateManifest] =
    useState<KiteTemplateManifest | null>(() => getActiveTemplateState().previewTemplateManifest);
  const [fallbackNotice, setFallbackNotice] = useState<string | null>(
    () =>
      initialBootRef.current?.fellBack
        ? initialBootRef.current.fallbackReason ??
          translate(rightDockChromeMessages, 'templateRestoredDefault')
        : null
  );
  const [scopeRevision, setScopeRevision] = useState(0);
  const manifestCacheRef = useRef<Map<string, KiteTemplateManifest>>(new Map());
  if (initialBootRef.current?.manifest && initialBootRef.current.manifest.id !== 'default') {
    manifestCacheRef.current.set(initialBootRef.current.manifest.id, initialBootRef.current.manifest);
  }

  const resolvedScopedTemplateId = resolveDesiredLayoutId(mode, workspaceId);
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const workspaceIdRef = useRef(workspaceId);
  workspaceIdRef.current = workspaceId;

  const loadInstalledManifestRef = useRef(loadInstalledManifest);
  loadInstalledManifestRef.current = loadInstalledManifest;

  const persistActiveTemplateIdRef = useRef(persistActiveTemplateId);
  persistActiveTemplateIdRef.current = persistActiveTemplateId;

  const persistBackend = useCallback(async (id: string) => {
    if (!persistActiveTemplateIdRef.current) return;
    try {
      await persistActiveTemplateIdRef.current(id);
    } catch (error) {
      console.warn('[useAppTemplate] Failed to persist activeTemplateId to backend:', error);
    }
  }, []);

  const broadcastTemplateChange = useCallback(
    (manifest: KiteTemplateManifest, previewing: boolean) => {
      if (typeof window === 'undefined') return;
      window.dispatchEvent(
        new CustomEvent<TemplateChangedEventDetail>(TEMPLATE_CHANGED_EVENT, {
          detail: {
            templateId: manifest.id,
            manifest,
            isPreview: previewing,
          },
        })
      );
    },
    []
  );

  // Sync across multiple hook instances via window event bus and live scope changes.
  useEffect(() => {
    const handleTemplateChanged = (event: Event) => {
      const detail = (event as CustomEvent<TemplateChangedEventDetail>).detail;
      if (!detail?.manifest) return;
      if (detail.manifest.id !== 'default') {
        manifestCacheRef.current.set(detail.manifest.id, detail.manifest);
      }
      const runtime = getActiveTemplateState();
      setActiveTemplate(runtime.activeTemplate);
      setIsPreviewing(runtime.isPreviewing);
      setPreviewTemplateManifest(runtime.previewTemplateManifest);
    };

    const handlePreferencesChanged = (event: Event) => {
      const detail = (event as CustomEvent<LayoutPreferencesChangedDetail>).detail;
      if (detail?.kind === 'scope') {
        setScopeRevision((n) => n + 1);
      }
    };

    window.addEventListener(TEMPLATE_CHANGED_EVENT, handleTemplateChanged);
    window.addEventListener(LAYOUT_PREFERENCES_CHANGED_EVENT, handlePreferencesChanged);
    return () => {
      window.removeEventListener(TEMPLATE_CHANGED_EVENT, handleTemplateChanged);
      window.removeEventListener(LAYOUT_PREFERENCES_CHANGED_EVENT, handlePreferencesChanged);
    };
  }, []);

  // Resolve and activate scoped layout (`workspace > mode > global`) when scope or bindings change.
  useEffect(() => {
    const runtime = getActiveTemplateState();
    if (runtime.isPreviewing) return;
    if (resolvedScopedTemplateId === runtime.activeTemplate.id) return;

    if (resolvedScopedTemplateId === 'default') {
      applyTemplateToDocument(DEFAULT_KITE_TEMPLATE);
      setActiveTemplate(DEFAULT_KITE_TEMPLATE);
      broadcastTemplateChange(DEFAULT_KITE_TEMPLATE, false);
      return;
    }

    const cached = manifestCacheRef.current.get(resolvedScopedTemplateId);
    if (cached) {
      applyTemplateToDocument(cached);
      setActiveTemplate(cached);
      broadcastTemplateChange(cached, false);
      return;
    }

    const loader = loadInstalledManifestRef.current;
    if (!loader) return;

    let cancelled = false;
    void (async () => {
      try {
        const loaded = await loader(resolvedScopedTemplateId);
        if (cancelled || getActiveTemplateState().isPreviewing) return;
        const validation = loaded ? validateTemplateManifest(loaded) : null;
        if (!validation || !validation.ok) {
          applyTemplateToDocument(DEFAULT_KITE_TEMPLATE);
          setActiveTemplate(DEFAULT_KITE_TEMPLATE);
          setFallbackNotice(
            translate(rightDockChromeMessages, 'templateScopedCouldNotLoad', {
              id: resolvedScopedTemplateId,
            })
          );
          broadcastTemplateChange(DEFAULT_KITE_TEMPLATE, false);
          return;
        }
        manifestCacheRef.current.set(validation.manifest.id, validation.manifest);
        applyTemplateToDocument(validation.manifest);
        setActiveTemplate(validation.manifest);
        broadcastTemplateChange(validation.manifest, false);
      } catch (error) {
        if (cancelled || getActiveTemplateState().isPreviewing) return;
        console.warn('[useAppTemplate] Failed to load scoped layout:', error);
        applyTemplateToDocument(DEFAULT_KITE_TEMPLATE);
        setActiveTemplate(DEFAULT_KITE_TEMPLATE);
        setFallbackNotice(
          translate(rightDockChromeMessages, 'templateScopedFailedLoad', {
            id: resolvedScopedTemplateId,
          })
        );
        broadcastTemplateChange(DEFAULT_KITE_TEMPLATE, false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [resolvedScopedTemplateId, scopeRevision, broadcastTemplateChange]);

  // Verify non-default boot template against installed manifest loader when available.
  useEffect(() => {
    const savedId = readStoredActiveTemplateId();
    const loader = loadInstalledManifestRef.current;
    if (!loader || savedId === 'default') return;

    let cancelled = false;
    void (async () => {
      try {
        const loaded = await loader(savedId);
        if (cancelled) return;
        const validation = loaded ? validateTemplateManifest(loaded) : null;
        if (!validation || !validation.ok) {
          clearStoredActiveTemplate();
          applyTemplateToDocument(DEFAULT_KITE_TEMPLATE);
          setActiveTemplate(DEFAULT_KITE_TEMPLATE);
          setFallbackNotice(
            translate(rightDockChromeMessages, 'templateSavedCouldNotLoad', { id: savedId })
          );
          await persistBackend(DEFAULT_KITE_TEMPLATE.id);
          broadcastTemplateChange(DEFAULT_KITE_TEMPLATE, false);
          return;
        }
        applyTemplateToDocument(validation.manifest);
        writeStoredActiveTemplate(validation.manifest);
        setActiveTemplate(validation.manifest);
        broadcastTemplateChange(validation.manifest, false);
      } catch (error) {
        if (cancelled) return;
        console.warn('[useAppTemplate] Failed to hydrate installed template:', error);
        clearStoredActiveTemplate();
        applyTemplateToDocument(DEFAULT_KITE_TEMPLATE);
        setActiveTemplate(DEFAULT_KITE_TEMPLATE);
        setFallbackNotice(
          translate(rightDockChromeMessages, 'templateSavedFailedLoad', { id: savedId })
        );
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [broadcastTemplateChange, persistBackend]);

  const syncGlobalScopeIfUnscoped = useCallback((templateId: string) => {
    if (!hasStoredScopeBindings()) return;
    const bindings = getLayoutScopeBindings();
    const cleanWs = typeof workspaceIdRef.current === 'string' ? workspaceIdRef.current.trim() : '';
    const hasWsOverride = Boolean(cleanWs && bindings.byWorkspace?.[cleanWs]);
    const currentMode = modeRef.current;
    const hasModeOverride = Boolean(
      (currentMode === 'code' || currentMode === 'chat') && bindings.byMode?.[currentMode]
    );
    if (!hasWsOverride && !hasModeOverride && bindings.globalId !== templateId) {
      setScopedLayoutBinding('global', templateId);
    }
  }, []);

  const applyTemplate = useCallback(
    async (
      manifestOrId: KiteTemplateManifest | string,
      assetObjectUrls?: Record<string, string>
    ): Promise<ApplyTemplateOutcome> => {
      // Cancel any uncommitted preview cleanly before switching templates.
      if (getActiveTemplateState().isPreviewing) {
        revertPreviewTemplate();
      }

      if (typeof manifestOrId === 'string') {
        const targetId = manifestOrId.trim();
        if (!targetId || targetId === 'default') {
          applyTemplateToDocument(DEFAULT_KITE_TEMPLATE);
          writeStoredActiveTemplate(DEFAULT_KITE_TEMPLATE);
          syncGlobalScopeIfUnscoped(DEFAULT_KITE_TEMPLATE.id);
          setActiveTemplate(DEFAULT_KITE_TEMPLATE);
          setIsPreviewing(false);
          setPreviewTemplateManifest(null);
          await persistBackend(DEFAULT_KITE_TEMPLATE.id);
          broadcastTemplateChange(DEFAULT_KITE_TEMPLATE, false);
          return { ok: true, fellBack: false };
        }

        const loader = loadInstalledManifestRef.current;
        if (!loader) {
          applyTemplateToDocument(DEFAULT_KITE_TEMPLATE);
          clearStoredActiveTemplate();
          setActiveTemplate(DEFAULT_KITE_TEMPLATE);
          setFallbackNotice(
            translate(rightDockChromeMessages, 'templateNotInstalled', { id: targetId })
          );
          await persistBackend(DEFAULT_KITE_TEMPLATE.id);
          broadcastTemplateChange(DEFAULT_KITE_TEMPLATE, false);
          return {
            ok: false,
            fellBack: true,
            errors: [
              translate(rightDockChromeMessages, 'templateNoLoaderError', { id: targetId }),
            ],
          };
        }

        try {
          const loaded = await loader(targetId);
          const validation = loaded ? validateTemplateManifest(loaded) : null;
          if (!validation || !validation.ok) {
            const errors =
              validation?.ok === false
                ? validation.errors
                : [translate(rightDockChromeMessages, 'templateNotFoundError')];
            applyTemplateToDocument(DEFAULT_KITE_TEMPLATE);
            clearStoredActiveTemplate();
            setActiveTemplate(DEFAULT_KITE_TEMPLATE);
            setFallbackNotice(
              translate(rightDockChromeMessages, 'templateMissingOrInvalid', { id: targetId })
            );
            await persistBackend(DEFAULT_KITE_TEMPLATE.id);
            broadcastTemplateChange(DEFAULT_KITE_TEMPLATE, false);
            return { ok: false, fellBack: true, errors };
          }

          manifestCacheRef.current.set(validation.manifest.id, validation.manifest);
          applyTemplateToDocument(validation.manifest, assetObjectUrls);
          writeStoredActiveTemplate(validation.manifest);
          syncGlobalScopeIfUnscoped(validation.manifest.id);
          setActiveTemplate(validation.manifest);
          setIsPreviewing(false);
          setPreviewTemplateManifest(null);
          await persistBackend(validation.manifest.id);
          broadcastTemplateChange(validation.manifest, false);
          return { ok: true, fellBack: false };
        } catch (error) {
          console.warn('[useAppTemplate] Error loading template:', error);
          applyTemplateToDocument(DEFAULT_KITE_TEMPLATE);
          clearStoredActiveTemplate();
          setActiveTemplate(DEFAULT_KITE_TEMPLATE);
          setFallbackNotice(
            translate(rightDockChromeMessages, 'templateFailedToLoad', { id: targetId })
          );
          await persistBackend(DEFAULT_KITE_TEMPLATE.id);
          broadcastTemplateChange(DEFAULT_KITE_TEMPLATE, false);
          return {
            ok: false,
            fellBack: true,
            errors: [
              error instanceof Error
                ? error.message
                : translate(rightDockChromeMessages, 'templateGenericLoadError'),
            ],
          };
        }
      }

      const applied = applyTemplateToDocument(manifestOrId, assetObjectUrls);
      if (applied.fellBack) {
        clearStoredActiveTemplate();
        setActiveTemplate(DEFAULT_KITE_TEMPLATE);
        setIsPreviewing(false);
        setPreviewTemplateManifest(null);
        setFallbackNotice(translate(rightDockChromeMessages, 'templateValidationFailed'));
        await persistBackend(DEFAULT_KITE_TEMPLATE.id);
        broadcastTemplateChange(DEFAULT_KITE_TEMPLATE, false);
        return { ok: false, fellBack: true, errors: applied.errors };
      }

      manifestCacheRef.current.set(applied.manifest.id, applied.manifest);
      writeStoredActiveTemplate(applied.manifest);
      syncGlobalScopeIfUnscoped(applied.manifest.id);
      setActiveTemplate(applied.manifest);
      setIsPreviewing(false);
      setPreviewTemplateManifest(null);
      await persistBackend(applied.manifest.id);
      broadcastTemplateChange(applied.manifest, false);
      return { ok: true, fellBack: false };
    },
    [broadcastTemplateChange, persistBackend, syncGlobalScopeIfUnscoped]
  );

  const startPreview = useCallback(
    (manifest: KiteTemplateManifest, assetObjectUrls?: Record<string, string>) => {
      const result = previewTemplate(manifest, assetObjectUrls);
      if (!result.ok) {
        return { ok: false, errors: result.errors };
      }
      const runtime = getActiveTemplateState();
      setActiveTemplate(runtime.activeTemplate);
      setIsPreviewing(runtime.isPreviewing);
      setPreviewTemplateManifest(runtime.previewTemplateManifest);
      return { ok: true };
    },
    []
  );

  const commitPreview = useCallback(async (): Promise<KiteTemplateManifest> => {
    const committed = commitPreviewTemplate();
    setActiveTemplate(committed);
    setIsPreviewing(false);
    setPreviewTemplateManifest(null);
    await persistBackend(committed.id);
    return committed;
  }, [persistBackend]);

  const revertPreview = useCallback((): KiteTemplateManifest => {
    const restored = revertPreviewTemplate();
    setActiveTemplate(restored);
    setIsPreviewing(false);
    setPreviewTemplateManifest(null);
    return restored;
  }, []);

  const resetToDefault = useCallback(async () => {
    await applyTemplate(DEFAULT_KITE_TEMPLATE);
  }, [applyTemplate]);

  const clearFallbackNotice = useCallback(() => {
    setFallbackNotice(null);
  }, []);

  return {
    activeTemplate,
    activeTemplateId: activeTemplate.id,
    resolvedScopedTemplateId,
    isPreviewing,
    previewTemplateManifest,
    applyTemplate,
    startPreview,
    commitPreview,
    revertPreview,
    resetToDefault,
    fallbackNotice,
    clearFallbackNotice,
  };
}
