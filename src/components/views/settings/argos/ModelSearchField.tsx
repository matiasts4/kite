import { SelectMenu } from '../../../ui/SelectMenu';
import { OpenCodeModelOption } from '../../../../lib/operator/operatorConfig';
import { getAppLocale, translate, useMessages, type AppLocale } from '../../../../lib/i18n';
import { settingsVoiceArgosMessages } from '../../../../lib/i18n/messages/settingsVoiceArgos';

export function formatCatalogStamp(iso: string | null, locale: AppLocale = getAppLocale()): string {
  if (!iso) return translate(settingsVoiceArgosMessages, 'modelStampBundled', undefined, locale);
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return translate(settingsVoiceArgosMessages, 'modelStampInvalid', undefined, locale);
  }
  const stamp = date.toLocaleString(locale === 'es' ? 'es' : 'en', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
  return translate(settingsVoiceArgosMessages, 'modelStampSaved', { stamp }, locale);
}

export function ModelSearchField({
  label,
  models,
  value,
  savedAt,
  onSelect,
}: {
  label: string;
  models: OpenCodeModelOption[];
  value: string;
  savedAt: string | null;
  onSelect: (modelId: string) => void;
}) {
  const { locale, t } = useMessages(settingsVoiceArgosMessages);
  const selected = models.find((model) => model.id === value);
  return (
    <div className="zed-model-picker">
      <div className="zed-model-picker__head">
        <span className="zed-settings__label">{label}</span>
        <span className="zed-model-picker__stamp">{formatCatalogStamp(savedAt, locale)}</span>
      </div>
      <SelectMenu
        searchable
        variant="field"
        label={label}
        searchPlaceholder={t('modelSearchPlaceholder')}
        searchLabel={t('modelSearchLabel')}
        emptyLabel={t('modelSearchEmpty')}
        value={value || null}
        rows={models.map((model) => ({
          id: model.id,
          title: model.label,
          detail: model.id,
          badge: model.badge,
        }))}
        onSelect={onSelect}
        triggerLabel={selected?.label || value || t('modelChooseFallback')}
        triggerBadge={selected?.badge}
        className="zed-model-picker__trigger"
        panelTitle={label}
        panelDetail={t('modelCountDetail', { count: models.length })}
      />
    </div>
  );
}
