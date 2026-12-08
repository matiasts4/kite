import React from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ZedOrb, type ArgosOrbState } from '../../../ZedOrb';
import {
  ArgosPersonaConfig,
  OperatorConfig,
  OperatorProviderId,
} from '../../../../lib/operator/operatorConfig';
import { tweens } from '../../../../motion/standard/tokens';
import { useMessages } from '../../../../lib/i18n';
import { settingsVoiceArgosMessages } from '../../../../lib/i18n/messages/settingsVoiceArgos';

export interface ArgosHeroCardProps {
  persona: ArgosPersonaConfig;
  config: OperatorConfig;
  savedToast: boolean;
  testingProvider: OperatorProviderId | null;
  previewState?: ArgosOrbState;
  onRunProbe: (providerId: OperatorProviderId) => void;
}

export type ZedHeroCardProps = ArgosHeroCardProps;

export const ArgosHeroCard: React.FC<ArgosHeroCardProps> = ({
  persona,
  config,
  savedToast,
  testingProvider,
  previewState = 'connected',
  onRunProbe,
}) => {
  const { t } = useMessages(settingsVoiceArgosMessages);
  const effectiveState: ArgosOrbState = testingProvider ? 'thinking' : previewState;
  const effectiveLevel = testingProvider
    ? 0.55
    : effectiveState === 'speaking'
    ? 0.58
    : effectiveState === 'listening'
    ? 0.34
    : effectiveState === 'thinking'
    ? 0.28
    : 0.14;
  return (
    <section className="settings-group">
      <div
        className="ui-card"
        style={{
          padding: '18px 20px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 18,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 18 }}>
          <div style={{ flexShrink: 0 }}>
            <ZedOrb
              figure={persona.figure}
              size={72}
              state={effectiveState}
              level={effectiveLevel}
              interactive={true}
              title={t('argosHeroOrbTitle')}
              ariaLabel={t('argosHeroOrbAria')}
            />
          </div>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <h2 style={{ margin: 0, fontSize: 16, fontWeight: 600 }}>
                {t('argosHeroHeading', { name: persona.name || 'Argos' })}
              </h2>
              <span className="settings-badge">
                {config.activeProvider === 'opencode'
                  ? `OpenCode · ${config.opencodeModel || 'deepseek-4.1-flash'}`
                  : config.activeProvider === 'vercel'
                  ? `Vercel AI · ${config.vercelModel || 'deepseek/deepseek-chat'}`
                  : config.activeProvider === 'cloudflare'
                  ? `Cloudflare · ${config.cloudflareModel || '@cf/meta/llama-3.1-8b-instruct-fp8'}`
                  : config.activeProvider === 'antigravity'
                  ? `Antigravity · ${config.antigravityModel || 'gemini-4-hydrogen-low'}`
                  : config.activeProvider === 'grok'
                  ? `Grok · ${config.grokModel || 'grok-4.7'}`
                  : config.activeProvider === 'local'
                  ? t('argosHeroLocalBadge')
                  : String(config.activeProvider).toUpperCase()}
              </span>
              <AnimatePresence>
                {savedToast && (
                  <motion.span
                    className="settings-badge"
                    data-tone="running"
                    initial={{ opacity: 0, y: -3, scale: 0.96 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, y: -2, scale: 0.96 }}
                    transition={tweens.swap}
                  >
                    {t('saved')}
                  </motion.span>
                )}
              </AnimatePresence>
            </div>
            <p
              style={{
                margin: '5px 0 0',
                fontSize: 12.5,
                color: 'var(--text-secondary)',
                lineHeight: 1.45,
              }}
            >
              {t('argosHeroDesc')}
            </p>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
          <button
            type="button"
            className="secondary-button"
            disabled={testingProvider !== null}
            onClick={() => void onRunProbe(config.activeProvider)}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
          >
            {testingProvider ? (
              <svg
                className="animate-spin"
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.5"
                aria-hidden="true"
              >
                <path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" />
              </svg>
            ) : (
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <polyline points="22 12 18 12 15 21 9 3 6 12 2 12" />
              </svg>
            )}
            {testingProvider ? t('argosHeroProbing') : t('argosHeroTestLatency')}
          </button>
        </div>
      </div>
    </section>
  );
};

export const ZedHeroCard = ArgosHeroCard;
