import React, { useState, useEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import { invokeCommand } from '../../lib/ipc';
import { BrandLogo } from '../ui/BrandLogo';
import { surfaceMotion } from '../../motion/standard/surfaces';
import { springs, tweens } from '../../motion/standard/tokens';
import { useMessages, type AppLocale } from '../../lib/i18n';
import { rightDockChromeMessages } from '../../lib/i18n/messages/rightDockChrome';

export interface AgentPaneResumeModalProps {
  isOpen: boolean;
  workspaceId: string;
  paneId: string;
  engine: string;
  title?: string;
  onClose: () => void;
  onResumeSelected: (key: string) => void;
  onStartFresh: () => void;
}

interface StoredConversation {
  key: string;
  startedAtUnixMs?: number;
  archivedAtUnixMs: number;
}

function formatDate(ms: number | undefined, locale: AppLocale, unknownLabel: string): string {
  if (!ms) return unknownLabel;
  const d = new Date(ms);
  return d.toLocaleString(locale === 'es' ? 'es' : 'en', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export const AgentPaneResumeModal: React.FC<AgentPaneResumeModalProps> = ({
  isOpen,
  workspaceId,
  paneId,
  engine,
  title,
  onClose,
  onResumeSelected,
  onStartFresh,
}) => {
  const { locale, t } = useMessages(rightDockChromeMessages);
  const [conversations, setConversations] = useState<StoredConversation[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setLoading(true);
    let mounted = true;
    void invokeCommand<{ conversations?: StoredConversation[] }>('agent_pane_history', {
      workspaceId,
      paneId,
      engine,
    })
      .then((res) => {
        if (mounted) {
          setConversations(res?.conversations || []);
          setLoading(false);
        }
      })
      .catch(() => {
        if (mounted) setLoading(false);
      });
    return () => {
      mounted = false;
    };
  }, [isOpen, workspaceId, paneId, engine]);

  const handleResume = useCallback(
    async (key: string) => {
      setBusyKey(key);
      try {
        await invokeCommand('agent_pane_resume_choice', {
          workspaceId,
          paneId,
          engine,
          choice: { kind: 'previous', key },
        });
        onResumeSelected(key);
        onClose();
      } catch (err) {
        console.error('Failed to resume previous conversation:', err);
      } finally {
        setBusyKey(null);
      }
    },
    [workspaceId, paneId, engine, onResumeSelected, onClose]
  );

  const handleFresh = useCallback(async () => {
    setBusyKey('fresh');
    try {
      await invokeCommand('agent_pane_resume_choice', {
        workspaceId,
        paneId,
        engine,
        choice: { kind: 'fresh' },
      });
      onStartFresh();
      onClose();
    } catch (err) {
      console.error('Failed to start fresh conversation:', err);
    } finally {
      setBusyKey(null);
    }
  }, [workspaceId, paneId, engine, onStartFresh, onClose]);

  const modal = (
    <motion.div
      key="agent-pane-resume"
      role="presentation"
      onClick={onClose}
      {...surfaceMotion('scrim')}
      transition={tweens.overlay}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 100000,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: 'var(--glass-modal-scrim, var(--glass-backdrop-scrim, rgba(0, 0, 0, 0.65)))',
      }}
    >
      <motion.div
        className="modal agent-resume-sheet"
        role="dialog"
        aria-modal="true"
        aria-label={t('resumePreviousConversation')}
        onClick={(e) => e.stopPropagation()}
        {...surfaceMotion('dialog')}
        transition={springs.dialog}
        style={{
          width: 'var(--modal-width-compact, min(540px, calc(100vw - 48px)))',
          maxWidth: 'var(--modal-max-width, min(1140px, calc(100vw - 48px)))',
          maxHeight: 'var(--modal-max-height, min(800px, calc(100vh - 56px), 88vh))',
          display: 'flex',
          flexDirection: 'column',
          background: 'var(--glass-modal-bg, var(--glass-overlay-bg, var(--menu-plate, #1e1e1e)))',
          WebkitBackdropFilter: 'var(--glass-overlay-blur)',
          backdropFilter: 'var(--glass-overlay-blur)',
          color: 'var(--text-primary, #fafafa)',
          borderRadius: 'var(--dialog-radius, 14px)',
          border: '1px solid var(--glass-border, rgba(255, 255, 255, 0.12))',
          boxShadow: 'var(--glass-shadow, 0 20px 48px rgba(0, 0, 0, 0.5))',
          padding: '24px',
          overflowY: 'auto',
        }}
      >
        <div style={{ marginBottom: '16px' }}>
          <h2
            style={{
              fontSize: '18px',
              fontWeight: 600,
              margin: '0 0 8px 0',
              lineHeight: 1.3,
            }}
          >
            {t('resumePreviousConversation')}
          </h2>
          <p
            style={{
              fontSize: '13px',
              color: 'var(--text-secondary, #aaa)',
              margin: 0,
              lineHeight: 1.5,
            }}
          >
            {t('resumePreviousConversationDesc')}
          </p>
        </div>

        {loading ? (
          <div style={{ padding: '24px 0', textAlign: 'center', color: 'var(--text-secondary)', fontSize: '13px' }}>
            {t('loadingConversations')}
          </div>
        ) : conversations.length === 0 ? (
          <div
            style={{
              padding: '28px 16px',
              textAlign: 'center',
              color: 'var(--text-secondary, #888)',
              fontSize: '13px',
              backgroundColor: 'var(--glass-elevated-bg, rgba(255, 255, 255, 0.03))',
              borderRadius: 'var(--control-radius, 8px)',
              border: '1px dashed var(--glass-border, rgba(255, 255, 255, 0.1))',
              marginBottom: '16px',
            }}
          >
            {t('noPreviousConversations')}
          </div>
        ) : (
          <ul
            className="agent-resume-list"
            style={{
              listStyle: 'none',
              margin: '0 0 16px 0',
              padding: 0,
              display: 'flex',
              flexDirection: 'column',
              gap: '8px',
              maxHeight: '260px',
              overflowY: 'auto',
            }}
          >
            {conversations.map((conv) => (
              <li
                key={conv.key}
                className="agent-resume-list__row"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '10px 12px',
                  borderRadius: 'var(--control-radius, 8px)',
                  backgroundColor: 'var(--glass-elevated-bg, rgba(255, 255, 255, 0.05))',
                  border: '1px solid var(--glass-border, rgba(255, 255, 255, 0.08))',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '12px', minWidth: 0 }}>
                  <BrandLogo engine={engine} size={18} />
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '2px', minWidth: 0 }}>
                    <span
                      style={{
                        fontSize: '13px',
                        fontWeight: 500,
                        color: 'var(--text-primary, #fff)',
                      }}
                    >
                      {title || engine}
                    </span>
                    <span
                      style={{
                        fontSize: '11.5px',
                        color: 'var(--text-secondary, #888)',
                      }}
                    >
                      {t('startedAtSetAsideAt', {
                        started: formatDate(conv.startedAtUnixMs, locale, t('unknownDate')),
                        archived: formatDate(conv.archivedAtUnixMs, locale, t('unknownDate')),
                      })}
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  className="secondary-button"
                  disabled={busyKey !== null}
                  onClick={() => handleResume(conv.key)}
                  style={{
                    height: 'var(--vl-control-md, 32px)',
                    padding: '0 14px',
                    fontSize: '12px',
                    borderRadius: 'var(--control-radius, 8px)',
                    cursor: busyKey !== null ? 'not-allowed' : 'pointer',
                  }}
                >
                  {busyKey === conv.key ? t('resuming') : t('resume')}
                </button>
              </li>
            ))}
          </ul>
        )}

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginTop: '8px',
            borderTop: '1px solid var(--glass-border, rgba(255, 255, 255, 0.08))',
            paddingTop: '16px',
          }}
        >
          <button
            type="button"
            className="secondary-button"
            disabled={busyKey !== null}
            onClick={handleFresh}
            style={{
              height: 'var(--vl-control-md, 32px)',
              padding: '0 14px',
              fontSize: '13px',
              borderRadius: 'var(--control-radius, 8px)',
              cursor: busyKey !== null ? 'not-allowed' : 'pointer',
            }}
          >
            {t('startFresh')}
          </button>
          <button
            type="button"
            className="secondary-button"
            onClick={onClose}
            style={{
              height: 'var(--vl-control-md, 32px)',
              padding: '0 16px',
              fontSize: '13px',
              borderRadius: 'var(--control-radius, 8px)',
              cursor: 'pointer',
            }}
          >
            {t('cancel')}
          </button>
        </div>
      </motion.div>
    </motion.div>
  );

  return typeof document !== 'undefined'
    ? createPortal(<AnimatePresence>{isOpen ? modal : null}</AnimatePresence>, document.body)
    : null;
};
