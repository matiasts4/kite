import React from 'react';
import {
  ArgosMemoryNote,
  ArgosPersonaConfig,
} from '../../../../lib/operator/operatorConfig';
import { invokeCommand } from '../../../../lib/ipc';
import { SegmentedIndicator } from '../../../ui/SegmentedIndicator';
import { useMessages } from '../../../../lib/i18n';
import { settingsVoiceArgosMessages } from '../../../../lib/i18n/messages/settingsVoiceArgos';

export interface ArgosMemorySectionProps {
  persona: ArgosPersonaConfig;
  onPersonaChange: <K extends keyof ArgosPersonaConfig>(
    key: K,
    value: ArgosPersonaConfig[K]
  ) => void;
  memoryNotes: ArgosMemoryNote[];
  newNoteText: string;
  onNewNoteTextChange: (val: string) => void;
  onAddMemoryNote: () => void;
  onDeleteMemoryNote: (id: string) => void;
}

export type ZedMemorySectionProps = ArgosMemorySectionProps;

export const ArgosMemorySection: React.FC<ArgosMemorySectionProps> = ({
  persona,
  onPersonaChange,
  memoryNotes,
  newNoteText,
  onNewNoteTextChange,
  onAddMemoryNote,
  onDeleteMemoryNote,
}) => {
  const { t } = useMessages(settingsVoiceArgosMessages);
  const afterCallModes = [
    { id: 'summary', label: t('argosMemoryAfterCallSummary') },
    { id: 'transcript', label: t('argosMemoryAfterCallTranscript') },
    { id: 'nothing', label: t('argosMemoryAfterCallNothing') },
  ] as const;

  return (
    <section className="settings-group">
      <h2 className="settings-group__title">{t('argosMemoryHeading')}</h2>
      <div className="ui-card">
        <div className="ui-card__row settings-row">
          <div className="settings-row__copy">
            <h3 className="settings-row__title">{t('argosMemoryRememberTitle')}</h3>
            <p>{t('argosMemoryRememberDesc')}</p>
          </div>
          <div className="settings-row__control" style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <button
              type="button"
              className="secondary-button"
              title={t('argosMemoryRevealTitle')}
              onClick={() => {
                void invokeCommand('zed_memory_reveal').catch((err) => {
                  console.error('[ArgosTab] zed_memory_reveal failed:', err);
                });
              }}
            >
              {t('argosMemoryRevealBtn')}
            </button>
            <button
              type="button"
              role="switch"
              aria-checked={persona.rememberBetweenCalls}
              aria-label={t('argosMemoryRememberAria')}
              className={`ui-switch${persona.rememberBetweenCalls ? ' is-on' : ''}`}
              onClick={() =>
                onPersonaChange('rememberBetweenCalls', !persona.rememberBetweenCalls)
              }
            >
              <span aria-hidden="true" className="ui-switch__knob" />
            </button>
          </div>
        </div>

        <div className="ui-card__row settings-row">
          <div className="settings-row__copy">
            <h3 className="settings-row__title">{t('argosMemoryAfterCallTitle')}</h3>
            <p>{t('argosMemoryAfterCallDesc')}</p>
          </div>
          <div className="settings-row__control">
            <fieldset aria-label={t('argosMemoryAfterCallTitle')} className="ui-segmented">
              {afterCallModes.map((mode) => {
                const isSelected = persona.afterCallMode === mode.id;
                return (
                  <button
                    key={mode.id}
                    type="button"
                    aria-pressed={isSelected}
                    className="ui-segmented__item"
                    onClick={() => onPersonaChange('afterCallMode', mode.id)}
                  >
                    {isSelected && <SegmentedIndicator group="settings-zed-memory" />}
                    <span>{mode.label}</span>
                  </button>
                );
              })}
            </fieldset>
          </div>
        </div>

        {/* Memory Notes List */}
        <div className="ui-card__row settings-row">
          <div className="settings-row__copy">
            <h3 className="settings-row__title">{t('argosMemoryTracesTitle')}</h3>
            <p>{t('argosMemoryTracesDesc')}</p>
          </div>
          <div className="settings-row__control">
            <button
              type="button"
              className="secondary-button"
              title={t('argosMemoryTracesBtnTitle')}
              onClick={() => {
                void invokeCommand('operator_trace_reveal').catch((err) => {
                  console.warn('[ArgosMemorySection] operator_trace_reveal failed:', err);
                });
              }}
            >
              {t('argosMemoryTracesBtn')}
            </button>
          </div>
        </div>

        <div
          className="ui-card__row"
          style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: '14px 18px' }}
        >
          <h3 className="settings-row__title" style={{ margin: 0 }}>
            {t('argosMemoryNotesTitle', { count: memoryNotes.length })}
          </h3>
          <div style={{ display: 'flex', gap: 8 }}>
            <input
              type="text"
              className="zed-settings__input"
              value={newNoteText}
              onChange={(e) => onNewNoteTextChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') onAddMemoryNote();
              }}
              placeholder={t('argosMemoryNotesPlaceholder')}
              aria-label={t('argosMemoryNotesAria')}
              style={{ flex: 1 }}
            />
            <button type="button" className="secondary-button" onClick={onAddMemoryNote}>
              {t('argosMemoryNotesSaveBtn')}
            </button>
          </div>

          {memoryNotes.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 4 }}>
              {memoryNotes.map((note) => (
                <div
                  key={note.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                    padding: '7px 10px',
                    borderRadius: 'var(--control-radius, 8px)',
                    background: 'var(--glass-field-bg, var(--block-fill))',
                    border: '1px solid var(--glass-inner-border, var(--block-stroke))',
                    fontSize: 12,
                  }}
                >
                  <span>{note.content}</span>
                  <button
                    type="button"
                    className="secondary-button"
                    onClick={() => onDeleteMemoryNote(note.id)}
                    style={{ padding: '2px 8px', fontSize: 11 }}
                  >
                    {t('delete')}
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </section>
  );
};

export const ZedMemorySection = ArgosMemorySection;
