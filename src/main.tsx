import React, { useEffect, useState } from 'react';
import ReactDOM from 'react-dom/client';
import '@fontsource-variable/geist';
import { CantoProvider } from '@canto-ui/primitives';
import {
  IconPackProvider,
  type IconPackStyle,
} from '@canto-ui/icons';
import type { ColorMode } from '@canto-ui/tokens';
import { App } from './App';
import { MotionProvider } from './motion/standard/context';
import { preseedThemeCustomizationsOnBoot } from './lib/themeCustomizations';
import { preseedTemplateOnBoot } from './lib/templates/templateRuntime';
import { preseedLocaleOnBoot } from './lib/i18n';
import './styles/canto-bridge.css';
import './index.css';
import './styles/shell-layout-variants.css';

function readDocumentThemeMode(): ColorMode {
  if (typeof document === 'undefined') return 'dark';
  return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
}

function readDocumentIconPack(): IconPackStyle {
  if (typeof document === 'undefined') return 'line';
  const raw = document.documentElement.dataset.iconPack;
  if (raw === 'solid' || raw === 'solid-cutout') return 'solid';
  if (raw === 'bulk' || raw === 'duotone-mass') return 'bulk';
  return 'line';
}

/**
 * Mounts Canto UI configuration and icon pack context around the Kite app root,
 * synchronizing live dark/light theme and icon pack changes without altering Kite's layout tree.
 */
function KiteCantoRoot({ children }: { children: React.ReactNode }) {
  const [mode, setMode] = useState<ColorMode>(readDocumentThemeMode);
  const [iconPack, setIconPack] = useState<IconPackStyle>(readDocumentIconPack);

  useEffect(() => {
    if (typeof document === 'undefined') return;

    const syncFromDocument = () => {
      const nextMode = readDocumentThemeMode();
      const nextPack = readDocumentIconPack();
      setMode((prev) => (prev === nextMode ? prev : nextMode));
      setIconPack((prev) => (prev === nextPack ? prev : nextPack));
    };

    syncFromDocument();

    const observer =
      typeof MutationObserver !== 'undefined'
        ? new MutationObserver(syncFromDocument)
        : null;
    observer?.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-icon-pack'],
    });

    if (typeof window !== 'undefined') {
      window.addEventListener('kite:theme-changed', syncFromDocument);
    }
    return () => {
      observer?.disconnect();
      if (typeof window !== 'undefined') {
        window.removeEventListener('kite:theme-changed', syncFromDocument);
      }
    };
  }, []);

  return (
    <CantoProvider
      runtime="desktop"
      shape="soft"
      border="hairline"
      mode={mode}
      style={{ display: 'contents' }}
    >
      <IconPackProvider pack={iconPack}>{children}</IconPackProvider>
    </CantoProvider>
  );
}

// Preseed saved theme, palette, template, locale, and surface customizations before the first paint
preseedThemeCustomizationsOnBoot();
preseedTemplateOnBoot();
preseedLocaleOnBoot();
document.documentElement.setAttribute('data-renderer-state', 'ready');
document.body.classList.add('kite-app');

const root = document.getElementById('root')!;
const params = new URLSearchParams(window.location.search);
if (import.meta.env.DEV && params.has('animate')) {
  void import('./motion/animate/AnimateLab').then(({ renderAnimateLab }) =>
    renderAnimateLab(root)
  );
} else if (import.meta.env.DEV && params.has('motion')) {
  void import('./motion/MotionLab').then(({ renderMotionLab }) => renderMotionLab(root));
} else if (import.meta.env.DEV && params.has('ui-kit')) {
  void import('./components/ui/UiKitPreview').then(({ renderUiKitPreview }) =>
    renderUiKitPreview(root, (node) => (
      <KiteCantoRoot>
        <MotionProvider>{node}</MotionProvider>
      </KiteCantoRoot>
    ))
  );
} else {
  ReactDOM.createRoot(root).render(
    <KiteCantoRoot>
      <MotionProvider>
        <App />
      </MotionProvider>
    </KiteCantoRoot>
  );
}
