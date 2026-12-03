import React, { useMemo } from 'react';
import type { DiscoveredSubagentProvider, SubagentSettings } from '../../../lib/ipc/chat';
import { SelectMenu, type SelectMenuRow } from '../../ui/SelectMenu';
import { getEngineDisplayName } from '../agents/engineMetadata';

export const BROWSER_DELEGATION_INHERIT_SENTINEL = '__inherit_default__';

export interface BrowserDelegationRowProps {
  settings: SubagentSettings;
  providers: DiscoveredSubagentProvider[];
  disabled: boolean;
  onSelect: (id: string) => void;
}

export const BrowserDelegationRow: React.FC<BrowserDelegationRowProps> = ({
  settings,
  providers,
  disabled,
  onSelect,
}) => {
  const rows: SelectMenuRow[] = useMemo(() => {
    const defaultCopy = settings.defaultDelegation
      ? `Usa ${getEngineDisplayName(settings.defaultDelegation.provider)} · ${settings.defaultDelegation.model} (o primer modelo liviano habilitado)`
      : 'Usa el primer modelo liviano habilitado en tu stack curado';
    const items: SelectMenuRow[] = [
      {
        id: BROWSER_DELEGATION_INHERIT_SENTINEL,
        title: 'Heredar subagente por defecto',
        detail: defaultCopy,
      },
    ];
    for (const entry of settings.stack.filter((s) => s.enabled)) {
      items.push({
        id: `${entry.provider}::${entry.model}`,
        title: `${getEngineDisplayName(entry.provider)} · ${entry.model}`,
        detail: entry.effort ? `Esfuerzo: ${entry.effort} (Stack curado)` : 'Entrada del stack curado',
        badge: 'Stack',
        engine: entry.provider,
      });
    }
    if (settings.stack.length === 0) {
      const seen = new Set(items.map((r) => r.id.toLowerCase()));
      for (const p of providers) {
        for (const sample of p.sampleModels) {
          const key = `${p.provider}::${sample}`;
          if (seen.has(key.toLowerCase())) continue;
          seen.add(key.toLowerCase());
          items.push({
            id: key,
            title: `${getEngineDisplayName(p.provider)} · ${sample}`,
            detail: 'Modelo conectado disponible',
            engine: p.provider,
          });
        }
      }
    }
    return items;
  }, [settings.defaultDelegation, settings.stack, providers]);

  const activeValue = settings.browserDelegation
    ? `${settings.browserDelegation.provider}::${settings.browserDelegation.model}`
    : BROWSER_DELEGATION_INHERIT_SENTINEL;

  const activeLabel = settings.browserDelegation
    ? `${getEngineDisplayName(settings.browserDelegation.provider)} · ${settings.browserDelegation.model}`
    : settings.defaultDelegation
      ? `Heredar (${settings.defaultDelegation.model})`
      : 'Heredar subagente por defecto';

  return (
    <div className="ui-card__row settings-row">
      <div className="settings-row__copy">
        <h3 className="settings-row__title">Modelo para browser (--role browser)</h3>
        <p>
          Delegación rápida y liviana al testear UI en el navegador sin gastar tokens de modelos pesados.
        </p>
      </div>
      <div className="settings-row__control settings-row__control--menu">
        <SelectMenu
          label="Modelo para browser (--role browser)"
          variant="field"
          className="settings-select"
          searchable
          value={activeValue}
          triggerLabel={activeLabel}
          triggerEngine={settings.browserDelegation?.provider ?? settings.defaultDelegation?.provider}
          rows={rows}
          disabled={disabled}
          onSelect={onSelect}
        />
      </div>
    </div>
  );
};
