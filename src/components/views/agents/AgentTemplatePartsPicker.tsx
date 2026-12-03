import React from 'react';
import type { AgentTemplateCatalogItem } from '../../../lib/ipc/agentTemplates';

export interface AgentTemplatePartsPickerProps {
  template: AgentTemplateCatalogItem;
  enabledSkillIds: string[];
  enabledRoutineIds: string[];
  disabled?: boolean;
  onToggleSkill: (skillId: string) => void;
  onToggleRoutine: (routineId: string) => void;
}

export const AgentTemplatePartsPicker: React.FC<AgentTemplatePartsPickerProps> = ({
  template,
  enabledSkillIds,
  enabledRoutineIds,
  disabled = false,
  onToggleSkill,
  onToggleRoutine,
}) => {
  const skillSet = new Set(enabledSkillIds);
  const routineSet = new Set(enabledRoutineIds);

  return (
    <div className="agent-template-parts" data-testid="agent-template-parts">
      {template.bundledSkills.length > 0 ? (
        <div className="agent-template-parts__group">
          <h4 className="agent-template-detail__section-title">
            Bundled Skills ({enabledSkillIds.length}/{template.bundledSkills.length})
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
                  aria-label={`Include skill ${skill.name}`}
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
            Starter Routines ({enabledRoutineIds.length}/{template.suggestedRoutines.length})
          </h4>
          <p className="agent-template-parts__note">
            Starter routines are created disabled (Off) by default — enable anytime in Routines.
          </p>
          {template.suggestedRoutines.map((routine) => {
            const checked = routineSet.has(routine.id);
            return (
              <label key={routine.id} className="agent-template-parts__item">
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={disabled}
                  onChange={() => onToggleRoutine(routine.id)}
                  aria-label={`Include starter routine ${routine.name}`}
                />
                <span className="agent-template-parts__copy">
                  <span className="agent-template-parts__title-row">
                    <span className="agent-template-parts__name">{routine.name}</span>
                    <span className="agent-template-parts__tag">{routine.triggerType}</span>
                    <span className="agent-template-parts__tag">Off by default</span>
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
          <h4 className="agent-template-detail__section-title">Suggested Events</h4>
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
