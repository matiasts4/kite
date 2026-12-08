import React from 'react';
import type { AgentTemplateCatalogItem } from '../../../lib/ipc/agentTemplates';
import { translate, useMessages, type AppLocale } from '../../../lib/i18n';
import { agentShellHubMessages } from '../../../lib/i18n/messages/agentShellHub';

export interface AgentTemplatePartsPickerProps {
  template: AgentTemplateCatalogItem;
  enabledSkillIds: string[];
  enabledRoutineIds: string[];
  activateRoutinesOnInstall?: boolean;
  disabled?: boolean;
  onToggleSkill: (skillId: string) => void;
  onToggleRoutine: (routineId: string) => void;
  onToggleActivateRoutines?: (next: boolean) => void;
}

function formatRoutineModeLabel(
  mode: string | null | undefined,
  locale: AppLocale,
): string | null {
  if (!mode) return null;
  switch (mode) {
    case 'look_around':
      return translate(agentShellHubMessages, 'partsModeLookAround', undefined, locale);
    case 'watch_pr':
      return translate(agentShellHubMessages, 'partsModeWatchPr', undefined, locale);
    case 'safe_background':
      return translate(agentShellHubMessages, 'partsModeSafeBackground', undefined, locale);
    case 'standard':
      return translate(agentShellHubMessages, 'partsModeStandard', undefined, locale);
    default:
      return mode;
  }
}

export const AgentTemplatePartsPicker: React.FC<AgentTemplatePartsPickerProps> = ({
  template,
  enabledSkillIds,
  enabledRoutineIds,
  activateRoutinesOnInstall = false,
  disabled = false,
  onToggleSkill,
  onToggleRoutine,
  onToggleActivateRoutines,
}) => {
  const { locale, t } = useMessages(agentShellHubMessages);
  const skillSet = new Set(enabledSkillIds);
  const routineSet = new Set(enabledRoutineIds);

  return (
    <div className="agent-template-parts" data-testid="agent-template-parts">
      {template.bundledSkills.length > 0 ? (
        <div className="agent-template-parts__group">
          <h4 className="agent-template-detail__section-title">
            {t('partsBundledSkillsHeading', {
              enabled: enabledSkillIds.length,
              total: template.bundledSkills.length,
            })}
          </h4>
          {template.bundledSkills.map((skill) => {
            const checked = skillSet.has(skill.id);
            return (
              <label key={skill.id} className="agent-template-parts__item">
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={disabled}
                  onChange={() => onToggleSkill(skill.id)}
                  aria-label={t('partsIncludeSkillAria', { name: skill.name })}
                />
                <span className="agent-template-parts__copy">
                  <span className="agent-template-parts__title-row">
                    <span className="agent-template-parts__name">{skill.name}</span>
                    <span className="agent-template-parts__tag">SKILL.md</span>
                    <span className="agent-template-parts__tag">{skill.contextMode}</span>
                  </span>
                  <span className="agent-template-parts__desc">{skill.description}</span>
                </span>
              </label>
            );
          })}
        </div>
      ) : null}

      {template.suggestedRoutines.length > 0 ? (
        <div className="agent-template-parts__group">
          <h4 className="agent-template-detail__section-title">
            {t('partsStarterRoutinesHeading', {
              enabled: enabledRoutineIds.length,
              total: template.suggestedRoutines.length,
            })}
          </h4>
          {onToggleActivateRoutines ? (
            <label className="agent-template-parts__item">
              <input
                type="checkbox"
                checked={activateRoutinesOnInstall}
                disabled={disabled || enabledRoutineIds.length === 0}
                onChange={(e) => onToggleActivateRoutines(e.currentTarget.checked)}
                aria-label={t('partsActivateOnInstallLabel')}
                data-testid="activate-routines-on-install-checkbox"
              />
              <span className="agent-template-parts__copy">
                <span className="agent-template-parts__title-row">
                  <span className="agent-template-parts__name">
                    {t('partsActivateOnInstallLabel')}
                  </span>
                </span>
                <span className="agent-template-parts__desc">
                  {activateRoutinesOnInstall
                    ? t('partsActivateOnInstallDescOn')
                    : t('partsActivateOnInstallDescOff')}
                </span>
              </span>
            </label>
          ) : null}
          <p className="agent-template-parts__note">
            {activateRoutinesOnInstall ? t('partsActivateNoteOn') : t('partsActivateNoteOff')}
          </p>
          {template.suggestedRoutines.map((routine) => {
            const checked = routineSet.has(routine.id);
            const modeLabel = formatRoutineModeLabel(routine.routineMode, locale);
            return (
              <label key={routine.id} className="agent-template-parts__item">
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={disabled}
                  onChange={() => onToggleRoutine(routine.id)}
                  aria-label={t('partsIncludeRoutineAria', { name: routine.name })}
                />
                <span className="agent-template-parts__copy">
                  <span className="agent-template-parts__title-row">
                    <span className="agent-template-parts__name">{routine.name}</span>
                    <span className="agent-template-parts__tag">{routine.triggerType}</span>
                    {modeLabel ? (
                      <span className="agent-template-parts__tag">{modeLabel}</span>
                    ) : null}
                    {routine.isolationMode === 'worktree' ? (
                      <span className="agent-template-parts__tag">worktree</span>
                    ) : null}
                    <span className="agent-template-parts__tag">
                      {activateRoutinesOnInstall && checked
                        ? t('partsActiveOnInstallBadge')
                        : t('partsOffByDefaultBadge')}
                    </span>
                  </span>
                  <span className="agent-template-parts__desc">{routine.prompt}</span>
                </span>
              </label>
            );
          })}
        </div>
      ) : null}

      {template.suggestedEvents.length > 0 ? (
        <div className="agent-template-parts__group">
          <h4 className="agent-template-detail__section-title">
            {t('partsSuggestedEventsHeading')}
          </h4>
          <div className="agent-template-parts__events">
            {template.suggestedEvents.map((ev) => (
              <span key={ev} className="agent-template-parts__tag">
                {ev}
              </span>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
};
