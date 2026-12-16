import type { SettingsCoreMessageKey } from '../../../lib/i18n/messages/settingsCore';
import type { SettingsTabConfig, SettingsTabId } from './types';
import {
  SettingsIcon,
  PaletteIcon,
  LayoutTemplateIcon,
  KeyboardIcon,
  SquareTerminalIcon,
  GlobeIcon,
  BellIcon,
  GaugeIcon,
  MessageSquareIcon,
  UsersIcon,
  MicIcon,
  AudioWaveformIcon,
  PuzzleIcon,
  SmartphoneIcon,
  ScrollTextIcon,
} from './icons';

export interface SettingsTabDef {
  id: SettingsTabId;
  labelKey: SettingsCoreMessageKey;
  blurbKey: SettingsCoreMessageKey;
  icon: SettingsTabConfig['icon'];
  hasDividerBefore?: boolean;
}

export interface SettingsNavGroupDef {
  id: string;
  labelKey: SettingsCoreMessageKey;
  tabs: SettingsTabDef[];
}

export const SETTINGS_NAV_GROUPS: SettingsNavGroupDef[] = [
  {
    id: 'general-workspace',
    labelKey: 'navGroupGeneralWorkspace',
    tabs: [
      { id: 'general', labelKey: 'tabGeneralLabel', blurbKey: 'tabGeneralBlurb', icon: SettingsIcon },
      {
        id: 'appearance',
        labelKey: 'tabCustomizationsLabel',
        blurbKey: 'tabCustomizationsBlurb',
        icon: PaletteIcon,
      },
      {
        id: 'layouts-mods',
        labelKey: 'tabLayoutsModsLabel',
        blurbKey: 'tabLayoutsModsBlurb',
        icon: LayoutTemplateIcon,
      },
      {
        id: 'keybindings',
        labelKey: 'tabKeybindingsLabel',
        blurbKey: 'tabKeybindingsBlurb',
        icon: KeyboardIcon,
      },
    ],
  },
  {
    id: 'environment',
    labelKey: 'navGroupEnvironment',
    tabs: [
      { id: 'terminal', labelKey: 'tabTerminalLabel', blurbKey: 'tabTerminalBlurb', icon: SquareTerminalIcon },
      { id: 'browser', labelKey: 'tabBrowserLabel', blurbKey: 'tabBrowserBlurb', icon: GlobeIcon },
      {
        id: 'notifications',
        labelKey: 'tabNotificationsLabel',
        blurbKey: 'tabNotificationsBlurb',
        icon: BellIcon,
      },
    ],
  },
  {
    id: 'ai-providers-runtime',
    labelKey: 'navGroupAiProviders',
    tabs: [
      { id: 'quotas', labelKey: 'tabQuotasLabel', blurbKey: 'tabQuotasBlurb', icon: GaugeIcon },
      { id: 'chat', labelKey: 'tabChatLabel', blurbKey: 'tabChatBlurb', icon: MessageSquareIcon },
      { id: 'subagents', labelKey: 'tabSubagentsLabel', blurbKey: 'tabSubagentsBlurb', icon: UsersIcon },
    ],
  },
  {
    id: 'voice-assistant',
    labelKey: 'navGroupVoiceAssistant',
    tabs: [
      { id: 'voice', labelKey: 'tabVoiceLabel', blurbKey: 'tabVoiceBlurb', icon: MicIcon },
      { id: 'zed', labelKey: 'tabZedLabel', blurbKey: 'tabZedBlurb', icon: AudioWaveformIcon },
    ],
  },
  {
    id: 'extensions-remote',
    labelKey: 'navGroupExtensionsRemote',
    tabs: [
      { id: 'plugins', labelKey: 'tabPluginsLabel', blurbKey: 'tabPluginsBlurb', icon: PuzzleIcon },
      { id: 'remote', labelKey: 'tabRemoteLabel', blurbKey: 'tabRemoteBlurb', icon: SmartphoneIcon },
      {
        id: 'changelog',
        labelKey: 'tabChangelogLabel',
        blurbKey: 'tabChangelogBlurb',
        icon: ScrollTextIcon,
        hasDividerBefore: true,
      },
    ],
  },
];

export const SETTINGS_TAB_DEFS: SettingsTabDef[] = SETTINGS_NAV_GROUPS.flatMap((group) => group.tabs);
