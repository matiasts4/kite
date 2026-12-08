import { defineMessages } from '../core';
import { browserMarketplacePanelsEn } from './browserMarketplacePanels.en';
import { browserMarketplacePanelsEs } from './browserMarketplacePanels.es';

export const browserMarketplacePanelsMessages = defineMessages({
  en: browserMarketplacePanelsEn,
  es: browserMarketplacePanelsEs,
});

export type BrowserMarketplacePanelsMessageKey =
  keyof typeof browserMarketplacePanelsMessages.en;
