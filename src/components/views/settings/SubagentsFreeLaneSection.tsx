import React from 'react';
import type { FreeLaneBudgetSnapshot } from '../../../lib/ipc/mandates';

interface SubagentsFreeLaneSectionProps {
  freeLaneBudget: FreeLaneBudgetSnapshot | null;
  freeTokensInput: string;
  freeMinutesInput: string;
  freeUsdInput: string;
  savingFreeBudget: boolean;
  freeBudgetStatus: string | null;
  onTokensChange: (value: string) => void;
  onMinutesChange: (value: string) => void;
  onUsdChange: (value: string) => void;
  onSave: () => Promise<void>;
}

export const SubagentsFreeLaneSection: React.FC<SubagentsFreeLaneSectionProps> = ({
  freeLaneBudget,
  freeTokensInput,
  freeMinutesInput,
  freeUsdInput,
  savingFreeBudget,
  freeBudgetStatus,
  onTokensChange,
  onMinutesChange,
  onUsdChange,
  onSave,
}) => (
  <section className="settings-group" aria-labelledby="settings-subagents-free-budget-title">
    <h2 id="settings-subagents-free-budget-title" className="settings-group__title">
      Free-Lane Daily Budget
    </h2>
    <div className="ui-card">
      <div className="ui-card__row settings-row">
        <div className="settings-row__copy">
          <h3 className="settings-row__title">Automatic housekeeping cap</h3>
          <p>
            Small, reversible housekeeping runs without authorization within this daily cap.
            Larger or costlier work is proposed as a mandate.
          </p>
          {freeLaneBudget && (
            <p className="settings-note" data-testid="free-lane-budget-summary">
              Today ({freeLaneBudget.today.dateUtc}):{' '}
              {freeLaneBudget.today.spentTokens.toLocaleString('en-US')} /{' '}
              {freeLaneBudget.config.dailyTokens.toLocaleString('en-US')} tok ·{' '}
              {freeLaneBudget.today.spentMinutes} / {freeLaneBudget.config.dailyMinutes} min · $
              {freeLaneBudget.today.spentUsd.toFixed(2)} / $
              {freeLaneBudget.config.dailyUsd.toFixed(2)}
            </p>
          )}
          {freeBudgetStatus && <p className="settings-note">{freeBudgetStatus}</p>}
        </div>
      </div>

      <div className="ui-card__row settings-row">
        <div className="subagent-settings__role-form">
          <div className="subagent-settings__role-row">
            <div className="subagent-settings__field-group">
              <label className="subagent-settings__label" htmlFor="free-lane-daily-tokens">
                Daily tokens
              </label>
              <input
                id="free-lane-daily-tokens"
                type="number"
                min={0}
                step={1000}
                className="ui-field subagent-settings__input"
                value={freeTokensInput}
                disabled={savingFreeBudget}
                onChange={(e) => onTokensChange(e.target.value)}
              />
            </div>

            <div className="subagent-settings__field-group">
              <label className="subagent-settings__label" htmlFor="free-lane-daily-minutes">
                Daily minutes
              </label>
              <input
                id="free-lane-daily-minutes"
                type="number"
                min={0}
                step={5}
                className="ui-field subagent-settings__input"
                value={freeMinutesInput}
                disabled={savingFreeBudget}
                onChange={(e) => onMinutesChange(e.target.value)}
              />
            </div>

            <div className="subagent-settings__field-group">
              <label className="subagent-settings__label" htmlFor="free-lane-daily-usd">
                Daily USD ($)
              </label>
              <input
                id="free-lane-daily-usd"
                type="number"
                min={0}
                step={0.25}
                className="ui-field subagent-settings__input"
                value={freeUsdInput}
                disabled={savingFreeBudget}
                onChange={(e) => onUsdChange(e.target.value)}
              />
            </div>
          </div>

          <div className="subagent-settings__role-actions">
            <button
              type="button"
              className="primary-button"
              disabled={savingFreeBudget}
              onClick={() => void onSave()}
            >
              Save Free-Lane Budget
            </button>
          </div>
        </div>
      </div>
    </div>
  </section>
);
