import { usageDetails } from './usageDetails';
import { useMessages } from '../../../lib/i18n/react';
import { chatComposerToolsMessages } from '../../../lib/i18n/messages/chatComposerTools';

export function ThreadUsageCard({
  reported,
  inputTokens,
  outputTokens,
  contextWindowTokens,
  transcriptText,
}: {
  reported?: boolean;
  inputTokens?: number;
  outputTokens?: number;
  contextWindowTokens?: number;
  transcriptText?: string;
}) {
  const { t } = useMessages(chatComposerToolsMessages);
  const hasRecord = reported !== undefined
    || inputTokens !== undefined
    || outputTokens !== undefined
    || contextWindowTokens !== undefined;
  const details = usageDetails(
    hasRecord ? { reported, inputTokens, outputTokens, contextWindowTokens } : null,
    transcriptText,
  );
  if (!details) return null;
  return (
    <section className="thread-usage-card rounded-card" aria-label={t('threadUsageAria')}>
      <span>{t('usageInput', { count: details.inputTokens })}</span>
      <span>{t('usageOutput', { count: details.outputTokens })}</span>
      <span>{t('usageContext', { count: details.contextWindowTokens })}</span>
    </section>
  );
}
