import { describe, it, expect } from 'vitest';

const fsSpecifier = ['node', 'fs'].join(':');
const pathSpecifier = ['node', 'path'].join(':');
const fs = (await import(/* @vite-ignore */ fsSpecifier)) as {
  readFileSync: (filePath: string, encoding: 'utf8') => string;
};
const path = (await import(/* @vite-ignore */ pathSpecifier)) as {
  resolve: (...segments: string[]) => string;
};

const visualLanguageCss = fs.readFileSync(
  path.resolve('src/visual-language.css'),
  'utf8'
);

const settingsCss = fs.readFileSync(
  path.resolve('src/components/views/settings.css'),
  'utf8'
);

describe('Visual Language & Settings CSS contracts', () => {
  it('adapts TitleBar .mode-toggle--stadium to theme-aware translucent glass while preserving protected geometry', () => {
    expect(visualLanguageCss).toContain('height: 32px !important;');
    expect(visualLanguageCss).toContain('border-radius: 9999px !important;');
    expect(visualLanguageCss).toContain('padding: 3px !important;');
    expect(visualLanguageCss).toContain('gap: 2px !important;');
    expect(visualLanguageCss).toContain('height: 26px !important;');
    expect(visualLanguageCss).toContain('padding: 0 16px !important;');
    expect(visualLanguageCss).toContain('min-width: 68px !important;');

    // No hardcoded opaque dark hexes for stadium track, backdrop, or item labels
    expect(visualLanguageCss).not.toContain('#090a0d');
    expect(visualLanguageCss).not.toContain('#26282d');
    expect(visualLanguageCss).not.toContain('#838891');

    // Explicit glass + light-mode overrides for .mode-toggle--stadium
    expect(visualLanguageCss).toMatch(/html\[data-surface-glass='true'\][^{]*\.mode-toggle--stadium/);
    expect(visualLanguageCss).toMatch(/html\[data-theme='light'\][^{]*\.mode-toggle--stadium/);

    // Refined theme-derived palette: no hardcoded neon purple (#a855f7) or cyan (#38bdf8) inside stadium switcher
    const stadiumBlock = visualLanguageCss.slice(
      visualLanguageCss.indexOf('/* TitleBar Stadium Pill Mode Switcher'),
      visualLanguageCss.indexOf('/* Global Stadium Buttons */')
    );
    expect(stadiumBlock).not.toContain('#a855f7');
    expect(stadiumBlock).not.toContain('#38bdf8');
    expect(stadiumBlock).toContain('var(--accent)');
  });

  it('derives primary button tokens and variants from tactile user-bubble surface tokens without legacy near-black hexes', () => {
    const primitivesCss = fs.readFileSync(path.resolve('src/components/ui/primitives.css'), 'utf8');
    const diffsCss = fs.readFileSync(path.resolve('src/components/views/diffs/diffs.css'), 'utf8');
    const topbarPopoversCss = fs.readFileSync(
      path.resolve('src/components/titlebar/topbar-popovers.css'),
      'utf8'
    );
    const notificationsCss = fs.readFileSync(
      path.resolve('src/components/views/notifications.css'),
      'utf8'
    );

    expect(visualLanguageCss).toContain('--vl-primary-bg: var(--chat-user-bubble-bg)');
    expect(visualLanguageCss).toContain('--vl-primary-ink: var(--text-primary)');
    expect(visualLanguageCss).toContain('--vl-primary-shadow: var(--chat-user-bubble-shadow)');
    expect(visualLanguageCss).not.toContain('#1a2029');
    expect(visualLanguageCss).not.toContain('#1f252e');
    expect(visualLanguageCss).not.toContain('#222a34');
    expect(visualLanguageCss).not.toContain('#11161d');
    expect(visualLanguageCss).not.toContain('#f0f6fc');
    expect(visualLanguageCss).not.toContain('#f7fafc');
    expect(visualLanguageCss).not.toMatch(/--vl-primary-[^:]+:\s*#0b0f14/);

    const primaryRule =
      visualLanguageCss.match(/body\.kite-app \.primary-button\s*\{[^}]*\}/)?.[0] ?? '';
    expect(primaryRule).toContain('var(--vl-primary-bg');

    const kiteBtnPrimary = primitivesCss.match(/\.kite-btn--primary\s*\{[^}]*\}/)?.[0] ?? '';
    expect(kiteBtnPrimary).toContain('var(--vl-primary-bg');
    expect(kiteBtnPrimary).not.toContain('rgb(26, 32, 41)');
    expect(kiteBtnPrimary).not.toContain('rgb(11, 15, 20)');

    const diffsCommitBtn = diffsCss.match(/\.diffs-commit-btn\s*\{[^}]*\}/)?.[0] ?? '';
    expect(diffsCommitBtn).toContain('var(--vl-primary-bg');
    expect(diffsCommitBtn).not.toContain('#1a2029');
    expect(diffsCommitBtn).not.toContain('#0b0f14');

    const tpBtnPrimary = topbarPopoversCss.match(/\.tp-btn--primary\s*\{[^}]*\}/)?.[0] ?? '';
    expect(tpBtnPrimary).toContain('var(--vl-primary-bg');

    const notifBtnPrimary =
      notificationsCss.match(/\.notification-confirm-card__btn--primary\s*\{[^}]*\}/)?.[0] ?? '';
    expect(notifBtnPrimary).toContain('var(--vl-primary-bg');
  });

  it('keeps New tab menu and non-blurred in-container menus on solid --menu-plate rather than translucent --glass-overlay-bg', () => {
    const indexCss = fs.readFileSync(path.resolve('src/index.css'), 'utf8');

    const addMenuRule = indexCss.match(/\.ui-menu\.side-panel-add-menu\s*\{[^}]*\}/)?.[0] ?? '';
    expect(addMenuRule).toContain('var(--menu-plate');
    expect(addMenuRule).not.toContain('var(--glass-overlay-bg');
    expect(addMenuRule).toContain('backdrop-filter: none;');

    const glassMenuRule =
      visualLanguageCss.match(
        /html\[data-surface-glass='true'\] body\.kite-app \.ui-menu\.side-panel-add-menu[\s\S]*?\{[^}]*\}/
      )?.[0] ?? '';
    expect(glassMenuRule).toContain('var(--menu-plate');
    expect(glassMenuRule).not.toContain('var(--glass-overlay-bg');
    expect(glassMenuRule).toContain('backdrop-filter: none !important;');
    expect(glassMenuRule).toContain('.chat-thread-header__menu');

    const headerCss = fs.readFileSync(
      path.resolve('src/components/views/chat/styles/chat-header-citations.css'),
      'utf8'
    );
    const headerMenuRule = headerCss.match(/\.chat-thread-header__menu\s*\{[^}]*\}/)?.[0] ?? '';
    expect(headerMenuRule).toContain('var(--menu-plate');
    expect(headerMenuRule).not.toContain('var(--glass-overlay-bg');
    expect(headerMenuRule).toContain('backdrop-filter: none;');

    // Enforce high-opacity floors for --glass-overlay-bg and --glass-modal-bg in both dark and light glass modes
    expect(visualLanguageCss).toMatch(/--glass-overlay-bg:\s*color-mix\([\s\S]*?clamp\(92%,/);
    expect(visualLanguageCss).toMatch(/--glass-modal-bg:\s*color-mix\([\s\S]*?clamp\(92%,/);
    expect(visualLanguageCss).toMatch(/html\[data-surface-glass='true'\]\[data-theme='light'\][^{]*\{[\s\S]*?--glass-overlay-bg:\s*color-mix\([\s\S]*?clamp\(94%,[\s\S]*?--glass-modal-bg:\s*color-mix\([\s\S]*?clamp\(94%,/);
    // Non-blurred in-container popovers, tooltips, and select menus also get opaque --menu-plate
    expect(glassMenuRule).toContain(':is(.ui-menu, .ui-popover, .ui-tooltip, .select-menu)');
  });

  it('separates glass border hierarchy, lifts elevated card fills, and calibrates modal cards', () => {
    expect(visualLanguageCss).not.toContain(
      'color-mix(in srgb, var(--accent, #5c8fff) 18%, var(--vl-stroke-strong))'
    );
    expect(visualLanguageCss).toContain('--glass-card-border:');
    expect(visualLanguageCss).toContain('--glass-card-border-hover:');
    expect(visualLanguageCss).toContain('--glass-inner-border:');
    expect(visualLanguageCss).toContain('--glass-field-bg:');
    expect(visualLanguageCss).toMatch(/html\[data-surface-glass='true'\]\[data-theme='light'\][^{]*\{[\s\S]*--glass-card-border:/);
    expect(visualLanguageCss).toMatch(/\.settings-modal-window[\s\S]*\.qt-modal-container[\s\S]*--glass-elevated-bg:/);
  });

  it('keeps Settings error text readable and segmented radii/heights aligned to semantic scale', () => {
    expect(settingsCss).not.toMatch(/color:\s*var\(--danger-fill/);
    expect(settingsCss).not.toContain('calc(var(--radius-chip, 6px) + 1px)');
    expect(settingsCss).toMatch(/\.ui-segmented__item\s*\{[^}]*height:\s*var\(--vl-control-sm,\s*26px\)/);
  });

  it('positions chat-thread-layout for AnimatePresence popLayout and removes legacy chunks.css tail/composer transitions', () => {
    const chatCoreCss = fs.readFileSync(
      path.resolve('src/components/views/chat/styles/chat-core.css'),
      'utf8'
    );
    const agentSurfaceCss = fs.readFileSync(
      path.resolve('src/components/views/agents/agent-surface.css'),
      'utf8'
    );
    const chunksCss = fs.readFileSync(path.resolve('src/chunks.css'), 'utf8');
    expect(chatCoreCss).toMatch(/\.chat-thread-layout\{[^}]*position:relative/);
    expect(chatCoreCss).not.toContain('.chat-thread-layout__tail{transition:flex-grow');
    expect(chunksCss).not.toContain('.chat-thread-layout__tail{transition:flex-grow');
    expect(chunksCss).not.toMatch(/\.chat-thread-layout__composer\{[^}]*transition:padding/);
    expect(chatCoreCss).toContain('.chat-thread-layout > .chat-thread-layout__composer--thread');
    expect(chatCoreCss).toMatch(/\.chat-thread-layout__tail[\s\S]*transition:\s*none;/);
    expect(chatCoreCss).toMatch(/\.chat-thread-layout__composer[\s\S]*transition:\s*none;/);
    expect(chatCoreCss).toMatch(/@keyframes\s+chat-activity-enter\b/);
    expect(agentSurfaceCss).toMatch(/\.chat-thread-layout__composer\s*\{[^}]*transition:\s*none;/);
    expect(agentSurfaceCss).toMatch(/\.chat-thread-layout__tail\s*\{[^}]*transition:\s*none;/);
    // Agent Chat draft composer keeps identical padding-top so inner composer never jumps +8px on frame 0
    expect(agentSurfaceCss).not.toMatch(
      /\.chat-thread-layout--draft\s+\.chat-thread-layout__composer\s*\{\s*padding:\s*0\s+var\(--space-6\)\s*;/
    );
  });

  it('keeps main thread and workspace panes flush with zero border-radius even when wrapped by LayoutShellComposer', () => {
    const layoutComposerCss = fs.readFileSync(
      path.resolve('src/components/layout-composer/layout-composer.css'),
      'utf8'
    );
    const shellVariantsCss = fs.readFileSync(
      path.resolve('src/styles/shell-layout-variants.css'),
      'utf8'
    );
    const indexCss = fs.readFileSync(path.resolve('src/index.css'), 'utf8');

    expect(visualLanguageCss).toContain('body.kite-app .workspace-shell .main-pane .pane,');
    expect(visualLanguageCss).toContain('body.kite-app .workspace-shell .main-pane .chat-surface,');
    expect(visualLanguageCss).not.toContain('.workspace-shell > .main-pane');
    expect(shellVariantsCss).not.toContain('.workspace-shell > .main-pane');
    expect(indexCss).not.toContain('.workspace-shell:has(> .app-browser-sidebar--fullscreen) > .main-pane');
    expect(layoutComposerCss).toMatch(/\.lsc-workspace-slot--framed\s*>\s*\.lsc-workspace-slot__body\s*\{[^}]*border-radius:\s*0;/);
  });

  it('enforces the unified modal geometry standard anchored to the Settings modal ceiling across Sheet, Modal, and standalone dialogs', () => {
    const primitivesCss = fs.readFileSync(path.resolve('src/components/ui/primitives.css'), 'utf8');
    const workspacesCss = fs.readFileSync(path.resolve('src/components/views/workspaces.css'), 'utf8');
    const quotasCss = fs.readFileSync(path.resolve('src/components/views/settings/quotas-tab.css'), 'utf8');
    const campaignsCss = fs.readFileSync(path.resolve('src/components/views/campaigns/campaigns.css'), 'utf8');
    const agentSurfaceCss = fs.readFileSync(path.resolve('src/components/views/agents/agent-surface.css'), 'utf8');
    const agentHubCss = fs.readFileSync(path.resolve('src/components/views/agents/agent-hub.css'), 'utf8');
    const notifCss = fs.readFileSync(path.resolve('src/components/views/notifications.css'), 'utf8');
    const gqpCss = fs.readFileSync(path.resolve('src/components/views/settings/gallery-quick-preview.css'), 'utf8');
    const shortcutCss = fs.readFileSync(path.resolve('src/components/modals/shortcutModal.css'), 'utf8');

    expect(visualLanguageCss).toContain('--modal-max-width: min(1140px, calc(100vw - 48px));');
    expect(visualLanguageCss).toContain('--modal-max-height: min(800px, calc(100vh - 56px), 88vh);');
    expect(visualLanguageCss).toContain('--modal-width-compact:');
    expect(visualLanguageCss).toContain('--modal-width-standard:');
    expect(visualLanguageCss).toContain('--modal-width-wide:');
    expect(visualLanguageCss).toContain('--modal-width-shell: var(--modal-max-width);');

    expect(settingsCss).toMatch(/\.settings-modal-window\.settings-view\s*\{[^}]*var\(--modal-width-shell/);
    expect(workspacesCss).toMatch(/\.ui-sheet\s*\{[^}]*var\(--modal-max-width[^}]*var\(--modal-max-height/s);
    expect(primitivesCss).toMatch(/\.kite-modal\s*\{[^}]*var\(--modal-max-width[^}]*var\(--modal-max-height/s);
    expect(quotasCss).toMatch(/\.qt-modal-container\s*\{[^}]*var\(--modal-width-standard[^}]*var\(--modal-max-height/s);
    expect(campaignsCss).toMatch(/\.campaigns-modal\s*\{[^}]*var\(--modal-width-standard[^}]*var\(--modal-max-height/s);
    expect(agentSurfaceCss).toMatch(/\.agent-modal-dialog\s*\{[^}]*var\(--modal-width-standard[^}]*var\(--modal-max-height/s);
    expect(agentHubCss).toMatch(/\.agent-proposal-modal\s*\{[^}]*var\(--modal-width-wide[^}]*var\(--modal-max-height/s);
    expect(notifCss).toMatch(/\.notif-modal-dialog\s*\{[^}]*var\(--modal-width-standard[^}]*var\(--modal-max-height/s);
    expect(gqpCss).toMatch(/\.gqp-dialog\s*\{[^}]*var\(--modal-width-shell[^}]*var\(--modal-max-height/s);
    expect(shortcutCss).toMatch(/\.shortcut-modal-card\s*\{[^}]*var\(--modal-width-compact[^}]*var\(--modal-max-height/s);
  });

  it('enforces Light Mode parity contracts across titlebar chrome, glass floors, color-scheme, backdrop veil, agents isolation, and settings theme previews', () => {
    const indexCss = fs.readFileSync(path.resolve('src/index.css'), 'utf8');
    const agentsCss = fs.readFileSync(path.resolve('src/components/views/agents.css'), 'utf8');
    const themeVisualsCss = fs.readFileSync(
      path.resolve('src/components/theme/theme-visuals.css'),
      'utf8'
    );

    // color-scheme: light explicitly set when data-theme='light'
    expect(indexCss).toMatch(/html\[data-theme='light'\]\s*\{[^}]*color-scheme:\s*light/);

    // TitleBar receives explicit --glass-titlebar-bg in both solid and frosted glass modes
    expect(visualLanguageCss).toContain('--glass-titlebar-bg:');
    expect(visualLanguageCss).toMatch(/body\.kite-app \.titlebar\s*\{[^}]*background:\s*var\(--glass-titlebar-bg\)/);
    expect(visualLanguageCss).toMatch(/html\[data-surface-glass='true'\] body\.kite-app \.titlebar\s*\{[^}]*background:\s*var\(--glass-titlebar-bg\)/);

    // Light-mode glass opacity floors and stadium/composer button light adaptations exist
    expect(visualLanguageCss).toMatch(/html\[data-surface-glass='true'\]\[data-theme='light'\][^{]*\{[\s\S]*--glass-titlebar-bg:[\s\S]*--glass-island-bg:[\s\S]*--glass-code-bg:[\s\S]*--glass-terminal-bg:/);
    expect(visualLanguageCss).toMatch(/html\[data-theme='light'\] body\.kite-app \.stadium-btn--primary\s*\{/);
    expect(visualLanguageCss).toMatch(/html\[data-theme='light'\] body\.kite-app \.chat-composer__send\s*\{/);
    expect(visualLanguageCss).toContain("[data-theme='light'][data-palette='kite-light']");
    expect(visualLanguageCss).toMatch(/\[data-palette='warm-atelier'\][\s\S]*--status-running:[\s\S]*--code-keyword:/);

    // Legacy semantic aliases reconciled so no undefined CSS vars silently collapse
    for (const token of ['--text-muted:', '--bg:', '--line:', '--status-error:', '--danger-text:', '--on-accent:']) {
      expect(visualLanguageCss).toContain(token);
    }

    // Daylight veil protects Light Mode legibility over dark wallpapers
    expect(themeVisualsCss).toMatch(/html\[data-theme='light'\]\s+\.stage-backdrop--stage\s+\.stage-backdrop__canvas::after/);

    // agents.css must NOT clobber :root with dark palette variables
    expect(agentsCss).not.toMatch(/:root\s*,\s*\[data-theme="dark"\]/);

    // Settings dark theme preview cards must use their own scoped --sidebar-fill / --pane rather than inherited --glass-elevated-bg
    const richPreviewRailMatch = settingsCss.match(
      /\.theme-preview--rich\[data-surface-glass='true'\]\s*>\s*\.theme-preview__rail\s*\{[^}]*\}/
    );
    const richPreviewPaneMatch = settingsCss.match(
      /\.theme-preview--rich\[data-surface-glass='true'\]\s*>\s*\.theme-preview__pane\s*\{[^}]*\}/
    );
    expect(richPreviewRailMatch?.[0]).toContain('var(--sidebar-fill');
    expect(richPreviewRailMatch?.[0]).not.toContain('var(--glass-elevated-bg');
    expect(richPreviewPaneMatch?.[0]).toContain('var(--pane');
    expect(richPreviewPaneMatch?.[0]).not.toContain('var(--glass-elevated-bg');
  });
});
