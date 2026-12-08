import { defineMessages } from '../core';
import { settingsCustomizationEn } from './settingsCustomization.en';
import { settingsCustomizationEs } from './settingsCustomization.es';

export const settingsCustomizationMessages = defineMessages({
  en: settingsCustomizationEn,
  es: settingsCustomizationEs,
});

export type SettingsCustomizationMessageKey = keyof typeof settingsCustomizationMessages.en;
