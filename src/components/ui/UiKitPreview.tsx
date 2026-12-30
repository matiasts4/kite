import React, { useState } from 'react';
import ReactDOM from 'react-dom/client';
import { Moon, Sun } from 'lucide-react';
import { useMessages } from '../../lib/i18n';
import { modsSecondaryAndArgosUiMessages } from '../../lib/i18n/messages/modsSecondaryAndArgosUi';
import { Button } from './Button';
import { InputField, SearchField, TextareaField } from './Field';
import { Card, CardHeader, CardBody, CardFooter } from './Card';
import { Modal } from './Modal';
import { Tabs, type TabItem } from './Tabs';
import { Badge } from './Badge';
import { EmptyState } from './EmptyState';
import { SelectMenu } from './SelectMenu';
import { ThreadCraftLab } from './ThreadCraftLab';
import './primitives.css';

const PlusIcon: React.FC = () => (
  <svg
    width="13"
    height="13"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M12 5v14" />
    <path d="M5 12h14" />
  </svg>
);

const SparkIcon: React.FC = () => (
  <svg
    width="16"
    height="16"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M12 3l1.9 4.7L18.5 9.5l-4.6 1.8L12 16l-1.9-4.7L5.5 9.5l4.6-1.8z" />
  </svg>
);

export interface UiKitPreviewProps {
  defaultView?: 'primitives' | 'craft-lab';
}

export const UiKitPreview: React.FC<UiKitPreviewProps> = ({
  defaultView = 'primitives',
}) => {
  const { locale, setLocale, t } = useMessages(modsSecondaryAndArgosUiMessages);
  const [view, setView] = useState<'primitives' | 'craft-lab'>(defaultView);
  const [theme, setTheme] = useState<'dark' | 'light'>(() =>
    typeof document !== 'undefined' && document.documentElement.dataset.theme === 'light'
      ? 'light'
      : 'dark',
  );
  const [activeTab, setActiveTab] = useState('overview');
  const [modalOpen, setModalOpen] = useState(false);
  const [searchValue, setSearchValue] = useState('');
  const [selectedModel, setSelectedModel] = useState('claude-sonnet');
  const [selectedCard, setSelectedCard] = useState<'alpha' | 'beta'>('beta');

  const applyTheme = (next: 'dark' | 'light') => {
    setTheme(next);
    if (typeof document !== 'undefined') {
      document.documentElement.dataset.theme = next;
      window.dispatchEvent(new CustomEvent('kite:theme-changed'));
    }
  };

  const tabItems: TabItem[] = [
    {
      id: 'overview',
      label: t('uiKitTabOverview'),
      badge: <Badge tone="accent" shape="pill">3</Badge>,
      content: (
        <Card padding="sm">
          <CardBody>
            <span>{t('uiKitTabOverviewBody')}</span>
          </CardBody>
        </Card>
      ),
    },
    {
      id: 'controls',
      label: t('uiKitTabControls'),
      content: (
        <Card padding="sm">
          <CardBody>
            <span>{t('uiKitTabControlsBody')}</span>
          </CardBody>
        </Card>
      ),
    },
    {
      id: 'tokens',
      label: t('uiKitTabTokens'),
      content: (
        <Card padding="sm">
          <CardBody>
            <span>{t('uiKitTabTokensBody')}</span>
          </CardBody>
        </Card>
      ),
    },
  ];

  return (
    <main className="kite-uikit" data-testid="ui-kit-root">
      <div className="kite-uikit__inner">
        <div className="craft-lab__toolbar">
          <div className="craft-lab__toolbar-top">
            <div className="craft-lab__title-block">
              <h1 className="craft-lab__title">
                {view === 'craft-lab' ? 'Kite Thread Craft Lab — Before vs After' : t('uiKitTitle')}
              </h1>
              <p className="craft-lab__subtitle">
                {view === 'craft-lab'
                  ? 'All 11 upgraded live components mounted side-by-side against their previous versions.'
                  : t('uiKitSubtitle')}
              </p>
            </div>

            <div className="craft-lab__controls">
              <div className="craft-lab__seg" role="tablist" aria-label="Preview view">
                <button
                  type="button"
                  role="tab"
                  aria-selected={view === 'craft-lab'}
                  className={`craft-lab__seg-btn${view === 'craft-lab' ? ' craft-lab__seg-btn--active' : ''}`}
                  data-testid="ui-kit-view-craft-lab"
                  onClick={() => setView('craft-lab')}
                >
                  Craft Lab (11)
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={view === 'primitives'}
                  className={`craft-lab__seg-btn${view === 'primitives' ? ' craft-lab__seg-btn--active' : ''}`}
                  data-testid="ui-kit-view-primitives"
                  onClick={() => setView('primitives')}
                >
                  Base Primitives
                </button>
              </div>

              <div className="craft-lab__seg" role="group" aria-label="Theme">
                <button
                  type="button"
                  className={`craft-lab__seg-btn${theme === 'dark' ? ' craft-lab__seg-btn--active' : ''}`}
                  onClick={() => applyTheme('dark')}
                >
                  <Moon size={12} aria-hidden="true" />
                  <span>Dark</span>
                </button>
                <button
                  type="button"
                  className={`craft-lab__seg-btn${theme === 'light' ? ' craft-lab__seg-btn--active' : ''}`}
                  onClick={() => applyTheme('light')}
                >
                  <Sun size={12} aria-hidden="true" />
                  <span>Light</span>
                </button>
              </div>

              <div className="craft-lab__seg" role="group" aria-label="Locale">
                <button
                  type="button"
                  className={`craft-lab__seg-btn${locale === 'en' ? ' craft-lab__seg-btn--active' : ''}`}
                  onClick={() => setLocale('en')}
                >
                  EN
                </button>
                <button
                  type="button"
                  className={`craft-lab__seg-btn${locale === 'es' ? ' craft-lab__seg-btn--active' : ''}`}
                  onClick={() => setLocale('es')}
                >
                  ES
                </button>
              </div>

              {view === 'primitives' ? (
                <Button
                  variant="primary"
                  data-testid="ui-kit-open-modal"
                  onClick={() => setModalOpen(true)}
                >
                  {t('uiKitOpenModalBtn')}
                </Button>
              ) : null}
            </div>
          </div>
        </div>

        {view === 'craft-lab' ? (
          <ThreadCraftLab />
        ) : (
          <>
            <section className="kite-uikit__grid" aria-label={t('uiKitSectionButtonsAria')}>
              <Card>
                <CardHeader>
                  <strong>{t('uiKitButtonsCardTitle')}</strong>
                  <Badge tone="neutral">{t('uiKitButtonsVariantsBadge')}</Badge>
                </CardHeader>
                <CardBody>
                  <div className="kite-uikit__row" data-testid="ui-kit-button-row">
                    <Button variant="primary">{t('uiKitBtnPrimary')}</Button>
                    <Button variant="secondary">{t('uiKitBtnSecondary')}</Button>
                    <Button variant="ghost">{t('uiKitBtnGhost')}</Button>
                    <Button variant="danger">{t('uiKitBtnDanger')}</Button>
                  </div>
                  <div className="kite-uikit__row">
                    <Button size="sm">{t('uiKitBtnSmall')}</Button>
                    <Button size="md">{t('uiKitBtnMedium')}</Button>
                    <Button size="lg">{t('uiKitBtnLarge')}</Button>
                    <Button iconOnly aria-label={t('uiKitBtnAddItemAria')} leftIcon={<PlusIcon />} />
                  </div>
                  <div className="kite-uikit__row">
                    <Button variant="primary" disabled>
                      {t('uiKitBtnDisabled')}
                    </Button>
                    <Button variant="secondary" loading>
                      {t('uiKitBtnLoading')}
                    </Button>
                  </div>
                </CardBody>
              </Card>

              <Card>
                <CardHeader>
                  <strong>{t('uiKitBadgesSelectTitle')}</strong>
                  <Badge tone="accent" shape="pill">
                    {t('uiKitBadgeLive')}
                  </Badge>
                </CardHeader>
                <CardBody>
                  <div className="kite-uikit__row">
                    <Badge tone="neutral">{t('uiKitBadgeNeutral')}</Badge>
                    <Badge tone="accent" dot>
                      {t('uiKitBadgeAccent')}
                    </Badge>
                    <Badge tone="success" shape="pill" dot>
                      {t('uiKitBadgeSuccess')}
                    </Badge>
                    <Badge tone="warning" shape="pill">
                      {t('uiKitBadgeWarning')}
                    </Badge>
                    <Badge tone="danger">{t('uiKitBadgeDanger')}</Badge>
                  </div>
                  <SelectMenu
                    label={t('uiKitSelectDefaultModel')}
                    value={selectedModel}
                    triggerLabel={
                      [
                        { id: 'claude-sonnet', title: 'Claude Sonnet' },
                        { id: 'gpt-5', title: 'GPT-5' },
                        { id: 'gemini-pro', title: 'Gemini Pro' },
                      ].find((r) => r.id === selectedModel)?.title ?? 'Claude Sonnet'
                    }
                    onSelect={setSelectedModel}
                    rows={[
                      { id: 'claude-sonnet', title: 'Claude Sonnet', detail: t('uiKitModelDetailBalanced') },
                      { id: 'gpt-5', title: 'GPT-5', detail: t('uiKitModelDetailDeep') },
                      { id: 'gemini-pro', title: 'Gemini Pro', detail: t('uiKitModelDetailLong') },
                    ]}
                  />
                </CardBody>
              </Card>
            </section>

            <section className="kite-uikit__grid" aria-label={t('uiKitSectionFieldsAria')}>
              <Card>
                <CardHeader>
                  <strong>{t('uiKitFieldsDefaultTitle')}</strong>
                </CardHeader>
                <CardBody>
                  <InputField
                    label={t('uiKitFieldWorkspaceLabel')}
                    placeholder="kite-desktop"
                    hint={t('uiKitFieldWorkspaceHint')}
                    required
                  />
                  <SearchField
                    label={t('uiKitFieldQuickSearchLabel')}
                    placeholder={t('uiKitFieldQuickSearchPlaceholder')}
                    shortcut="⌘K"
                    value={searchValue}
                    onChange={(e) => setSearchValue(e.target.value)}
                    onClear={() => setSearchValue('')}
                  />
                </CardBody>
              </Card>

              <Card>
                <CardHeader>
                  <strong>{t('uiKitFieldsValidationTitle')}</strong>
                </CardHeader>
                <CardBody>
                  <InputField
                    label={t('uiKitFieldApiLabel')}
                    defaultValue="http://invalid"
                    error={t('uiKitFieldApiError')}
                  />
                  <TextareaField
                    label={t('uiKitFieldInstructionsLabel')}
                    placeholder={t('uiKitFieldInstructionsPlaceholder')}
                    error={t('uiKitFieldInstructionsError')}
                  />
                </CardBody>
              </Card>
            </section>

            <section className="kite-uikit__stack" aria-label={t('uiKitSectionTabsCardsAria')}>
              <Tabs
                data-testid="ui-kit-tabs"
                ariaLabel={t('uiKitTabsAria')}
                items={tabItems}
                value={activeTab}
                onChange={setActiveTab}
              />

              <div className="kite-uikit__grid">
                <Card
                  interactive
                  selected={selectedCard === 'alpha'}
                  onClick={() => setSelectedCard('alpha')}
                >
                  <CardHeader>
                    <strong>{t('uiKitCardInteractiveTitle')}</strong>
                    <Badge tone="neutral">{t('uiKitCardInteractiveBadge')}</Badge>
                  </CardHeader>
                  <CardBody>
                    <span>{t('uiKitCardInteractiveBody')}</span>
                  </CardBody>
                  <CardFooter>
                    <Button size="sm" variant="ghost">
                      {t('uiKitCardInspectBtn')}
                    </Button>
                  </CardFooter>
                </Card>

                <Card
                  interactive
                  selected={selectedCard === 'beta'}
                  onClick={() => setSelectedCard('beta')}
                >
                  <CardHeader>
                    <strong>{t('uiKitCardSelectedTitle')}</strong>
                    <Badge tone="accent" dot>
                      {t('uiKitCardSelectedBadge')}
                    </Badge>
                  </CardHeader>
                  <CardBody>
                    <span>{t('uiKitCardSelectedBody')}</span>
                  </CardBody>
                  <CardFooter>
                    <Button size="sm" variant="primary">
                      {t('uiKitCardConfirmBtn')}
                    </Button>
                  </CardFooter>
                </Card>
              </div>
            </section>

            <section className="kite-uikit__grid" aria-label={t('uiKitSectionEmptyStatesAria')}>
              <EmptyState
                icon={<SparkIcon />}
                title={t('uiKitEmptyNoRunsTitle')}
                description={t('uiKitEmptyNoRunsDesc')}
                action={
                  <Button variant="primary" size="sm">
                    {t('uiKitEmptyNewRunBtn')}
                  </Button>
                }
              />
              <EmptyState
                tone="error"
                icon={<SparkIcon />}
                title={t('uiKitEmptyConnTitle')}
                description={t('uiKitEmptyConnDesc')}
                action={
                  <Button variant="danger" size="sm">
                    {t('retry')}
                  </Button>
                }
              />
            </section>
          </>
        )}
      </div>

      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={t('uiKitModalTitle')}
        description={t('uiKitModalDesc')}
        footer={
          <>
            <Button variant="ghost" onClick={() => setModalOpen(false)}>
              {t('cancel')}
            </Button>
            <Button variant="primary" onClick={() => setModalOpen(false)}>
              {t('uiKitModalSaveBtn')}
            </Button>
          </>
        }
      >
        <InputField label={t('uiKitModalGateProfileLabel')} defaultValue="standard" />
        <TextareaField
          label={t('uiKitModalNotesLabel')}
          placeholder={t('uiKitModalNotesPlaceholder')}
        />
      </Modal>
    </main>
  );
};

export function renderUiKitPreview(
  root: HTMLElement,
  wrapRoot?: (node: React.ReactNode) => React.ReactNode,
): void {
  if (typeof document !== 'undefined') {
    document.body.classList.add('kite-app');
    document.documentElement.setAttribute('data-boot-released', '1');
    document.getElementById('boot')?.remove();
  }
  const tree = <UiKitPreview defaultView="craft-lab" />;
  ReactDOM.createRoot(root).render(wrapRoot ? wrapRoot(tree) : tree);
}
