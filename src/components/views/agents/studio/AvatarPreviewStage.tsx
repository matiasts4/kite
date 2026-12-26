import React, { useEffect, useRef, useState } from 'react';
import { Copy, Dices, Download, RotateCcw, Sparkles } from 'lucide-react';
import { useMessages } from '../../../../lib/i18n';
import {
  agentBotStudioMessages,
  type AgentBotStudioMessageKey,
} from '../../../../lib/i18n/messages/agentBotStudio';
import {
  AgentAvatar,
  exportAvatarChoiceJson,
  parseAvatarChoiceJson,
  type AvatarChoice,
  type AvatarMood,
  type AvatarState,
  type StudioBotAction,
} from '../../../AgentAvatar';

const STAGE_ACTIONS: readonly StudioBotAction[] = [
  'hop',
  'wave',
  'spin',
  'celebrate',
  'pulse',
];

const PREVIEW_STATES: ReadonlyArray<{
  id: AvatarState;
  labelKey: AgentBotStudioMessageKey;
}> = [
  { id: 'idle', labelKey: 'stageStateIdle' },
  { id: 'running', labelKey: 'stageStateWorking' },
  { id: 'needsYou', labelKey: 'stageStateAlert' },
  { id: 'error', labelKey: 'stageStateError' },
];

export interface AvatarPreviewStageProps {
  mode: 'character' | 'companion';
  effectiveId: string;
  previewChoice: AvatarChoice;
  powerName?: string | null;
  saving?: boolean;
  canReset: boolean;
  onRandomize: () => void;
  onImportChoice: (choice: AvatarChoice) => void;
  onReset: () => void;
  pokeSeq?: number;
}

/**
 * Shared right-hand open frameless interactive preview stage for Pixel Characters & 2D Shapes,
 * matching BotStudioStage's exact 2-column geometry, action pad, and JSON tools.
 */
export const AvatarPreviewStage: React.FC<AvatarPreviewStageProps> = ({
  mode,
  effectiveId,
  previewChoice,
  powerName = null,
  saving = false,
  canReset,
  onRandomize,
  onImportChoice,
  onReset,
  pokeSeq: externalPokeSeq = 0,
}) => {
  const { t } = useMessages(agentBotStudioMessages);
  const [previewState, setPreviewState] = useState<AvatarState>('idle');
  const [previewMood, setPreviewMood] = useState<AvatarMood>('idle');
  const [localPokeSeq, setLocalPokeSeq] = useState(0);
  const [actionRequest, setActionRequest] = useState<{
    action: StudioBotAction;
    seq: number;
  } | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [importDraft, setImportDraft] = useState('');
  const [importError, setImportError] = useState<string | null>(null);
  const [copiedJson, setCopiedJson] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const triggerStageAction = (action: StudioBotAction) => {
    setActionRequest((prev) => ({ action, seq: (prev?.seq ?? 0) + 1 }));
  };

  const handleCastOrPoke = () => {
    setPreviewMood('greeting');
    setLocalPokeSeq((seq) => seq + 1);
  };

  const handleCopyJson = async () => {
    const json = exportAvatarChoiceJson(previewChoice);
    try {
      await navigator.clipboard?.writeText(json);
    } catch {
      // Clipboard API may be unavailable in headless tests
    }
    setCopiedJson(true);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      setCopiedJson(false);
      copyTimerRef.current = null;
    }, 1800);
  };

  const handleApplyImport = () => {
    const parsed = parseAvatarChoiceJson(importDraft, effectiveId, mode);
    if (!parsed.ok) {
      setImportError(
        mode === 'character' ? t('pixelImportError') : t('shapesImportError')
      );
      return;
    }
    setImportError(null);
    setImportOpen(false);
    setImportDraft('');
    onImportChoice(parsed.choice);
    setLocalPokeSeq((seq) => seq + 1);
  };

  const avatarSize = mode === 'character' ? 196 : 216;
  const combinedTriggerKey = externalPokeSeq + localPokeSeq;

  return (
    <div
      className="bot-studio__stage"
      data-testid="avatar-studio-stage"
      data-studio-stage-mode={mode}
    >
      <div className="bot-studio__viewport">
        <div
          className="bot-studio__camera-bar"
          role="group"
          aria-label={t('stageStateAria')}
          data-testid="avatar-studio-state-bar"
        >
          {PREVIEW_STATES.map((st) => (
            <button
              key={st.id}
              type="button"
              aria-pressed={previewState === st.id}
              data-testid={`avatar-studio-state-${st.id}`}
              className={`bot-studio__mini-pill${
                previewState === st.id ? ' bot-studio__mini-pill--active' : ''
              }`}
              onClick={() => {
                setPreviewState(st.id);
                setPreviewMood('idle');
              }}
            >
              {t(st.labelKey)}
            </button>
          ))}
        </div>

        <div className="bot-studio__avatar-figure">
          <AgentAvatar
            id={effectiveId}
            choice={previewChoice}
            size={avatarSize}
            variant="hero"
            interactive
            state={previewState}
            mood={previewMood}
            actionRequest={actionRequest}
            triggerKey={combinedTriggerKey}
          />
        </div>

        <span className="bot-studio__stage-hint">
          {mode === 'character' ? t('pixelStageHint') : t('shapesStageHint')}
        </span>
      </div>

      <div
        className="bot-studio__action-pad"
        role="group"
        aria-label={t('actionPadAria')}
        data-testid="avatar-studio-action-pad"
      >
        {powerName && (
          <button
            type="button"
            data-testid="agent-avatar-cast-power-btn"
            className="bot-studio__mini-pill bot-studio__mini-pill--accent"
            disabled={saving}
            onClick={handleCastOrPoke}
          >
            <Sparkles size={11} aria-hidden="true" />
            <span>{powerName}</span>
          </button>
        )}
        {STAGE_ACTIONS.map((act) => (
          <button
            key={act}
            type="button"
            data-testid={`avatar-studio-action-${act}`}
            className="bot-studio__mini-pill"
            disabled={saving}
            onClick={() => triggerStageAction(act)}
          >
            {t(`action_${act}` as AgentBotStudioMessageKey)}
          </button>
        ))}
      </div>

      <div className="bot-studio__stage-row">
        <div className="bot-studio__stage-actions">
          <button
            type="button"
            className="secondary-button action-button--row"
            data-testid="avatar-studio-randomize"
            disabled={saving}
            onClick={() => {
              onRandomize();
              setLocalPokeSeq((seq) => seq + 1);
            }}
          >
            <Dices size={13} aria-hidden="true" />
            <span>{t('randomizeBtn')}</span>
          </button>

          <button
            type="button"
            className="secondary-button action-button--row"
            data-testid="avatar-studio-import-toggle"
            disabled={saving}
            onClick={() => {
              setImportError(null);
              setImportOpen((prev) => !prev);
            }}
          >
            <Download size={13} aria-hidden="true" />
            <span>
              {mode === 'character' ? t('pixelImportBtn') : t('shapesImportBtn')}
            </span>
          </button>

          <button
            type="button"
            className="secondary-button action-button--row"
            data-testid="avatar-studio-export"
            disabled={saving}
            onClick={() => void handleCopyJson()}
          >
            <Copy size={13} aria-hidden="true" />
            <span>{t('exportJsonBtn')}</span>
          </button>

          <button
            type="button"
            className="secondary-button action-button--row"
            data-testid="avatar-studio-reset"
            aria-label="Reset"
            disabled={saving || !canReset}
            onClick={onReset}
          >
            <RotateCcw size={13} aria-hidden="true" />
          </button>
        </div>
      </div>

      {copiedJson && (
        <span className="bot-studio__copied" role="status">
          {mode === 'character' ? t('pixelCopiedNotice') : t('shapesCopiedNotice')}
        </span>
      )}

      {importOpen && (
        <div className="bot-studio__import-box" data-testid="avatar-studio-import-drawer">
          <textarea
            className="ui-field bot-studio__import-area"
            aria-label={mode === 'character' ? t('pixelImportBtn') : t('shapesImportBtn')}
            placeholder={
              mode === 'character'
                ? t('pixelImportPlaceholder')
                : t('shapesImportPlaceholder')
            }
            value={importDraft}
            onChange={(e) => {
              setImportDraft(e.currentTarget.value);
              setImportError(null);
            }}
          />
          {importError && (
            <span className="bot-studio__import-err" role="alert">
              {importError}
            </span>
          )}
          <div className="bot-studio__stage-actions">
            <button
              type="button"
              className="primary-button action-button--row"
              data-testid="avatar-studio-import-apply"
              onClick={handleApplyImport}
            >
              {t('importApplyBtn')}
            </button>
            <button
              type="button"
              className="secondary-button action-button--row"
              onClick={() => {
                setImportOpen(false);
                setImportError(null);
              }}
            >
              {t('importCancelBtn')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
