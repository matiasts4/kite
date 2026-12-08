import ReactDOM from 'react-dom/client';
import '@fontsource-variable/geist';
import { App } from './App';
import { MotionProvider } from './motion/standard/context';
import { preseedThemeCustomizationsOnBoot } from './lib/themeCustomizations';
import { preseedTemplateOnBoot } from './lib/templates/templateRuntime';
import { preseedLocaleOnBoot } from './lib/i18n';
import './index.css';
import './styles/shell-layout-variants.css';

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
    renderUiKitPreview(root)
  );
} else {
  ReactDOM.createRoot(root).render(
    <MotionProvider>
      <App />
    </MotionProvider>
  );
}
