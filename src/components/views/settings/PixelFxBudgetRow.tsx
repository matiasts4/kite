import React from 'react';
import { useMessages } from '../../../lib/i18n';
import {
  settingsCustomizationMessages,
  type SettingsCustomizationMessageKey,
} from '../../../lib/i18n/messages/settingsCustomization';
import {
  PIXELFX_BUDGET_OPTIONS,
  usePixelFxBudget,
  type PixelFxBudget,
} from '../../../lib/pixelfx/pixelFxPrefs';

const PIXELFX_BUDGET_LABEL_KEYS: Record<PixelFxBudget, SettingsCustomizationMessageKey> = {
  balanced: 'pixelFxBudgetBalanced',
  eco: 'pixelFxBudgetEco',
  off: 'pixelFxBudgetOff',
};

export const PixelFxBudgetRow: React.FC = () => {
  const { t } = useMessages(settingsCustomizationMessages);
  const [pixelFxBudget, setPixelFxBudget] = usePixelFxBudget();

  return (
    <div className="ui-card__row settings-row">
      <div className="settings-row__copy">
        <h3 className="settings-row__title">{t('pixelFxBudgetTitle')}</h3>
        <p>{t('pixelFxBudgetDesc')}</p>
      </div>
      <div
        aria-label={t('pixelFxBudgetAria')}
        className="customizations-lab__states"
        data-testid="customizations-pixelfx-budget-toggle"
        role="group"
      >
        {PIXELFX_BUDGET_OPTIONS.map((budgetId) => (
          <button
            key={budgetId}
            aria-pressed={pixelFxBudget === budgetId}
            className="customizations-lab__state-pill"
            data-testid={`customizations-pixelfx-budget-${budgetId}`}
            onClick={() => setPixelFxBudget(budgetId)}
            type="button"
          >
            {t(PIXELFX_BUDGET_LABEL_KEYS[budgetId])}
          </button>
        ))}
      </div>
    </div>
  );
};
