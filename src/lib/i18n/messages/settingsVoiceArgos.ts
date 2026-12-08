import { defineMessages } from '../core';
import { settingsVoiceArgosEn } from './settingsVoiceArgos.en';
import { settingsVoiceArgosEs } from './settingsVoiceArgos.es';

export const settingsVoiceArgosMessages = defineMessages({
  en: settingsVoiceArgosEn,
  es: settingsVoiceArgosEs,
});

export type SettingsVoiceArgosKey = keyof typeof settingsVoiceArgosMessages.en;

export const VOICE_PRESET_TONE_KEY_BY_ID: Record<string, SettingsVoiceArgosKey> = {
  ara: 'voiceToneAra',
  vega: 'voiceToneVega',
  orion: 'voiceToneOrion',
  lyra: 'voiceToneLyra',
  nova: 'voiceToneNova',
  cael: 'voiceToneCael',
  sora: 'voiceToneSora',
  taro: 'voiceToneTaro',
  luma: 'voiceToneLuma',
};

export const FIGURE_LABEL_KEY_BY_ID: Record<string, SettingsVoiceArgosKey> = {
  'argos-emblem': 'figureLabelEmblem',
  'optical-aperture': 'figureLabelAperture',
  'dot-matrix': 'figureLabelDotMatrix',
  'radial-scope': 'figureLabelRadialScope',
  'particle-swarm': 'figureLabelParticleSwarm',
  'acoustic-ribbons': 'figureLabelAcousticRibbons',
  'ink-flux': 'figureLabelInkFlux',
  'visor-monolith': 'figureLabelVisorMonolith',
};

export const FIGURE_BLURB_KEY_BY_ID: Record<string, SettingsVoiceArgosKey> = {
  'argos-emblem': 'figureBlurbEmblem',
  'optical-aperture': 'figureBlurbAperture',
  'dot-matrix': 'figureBlurbDotMatrix',
  'radial-scope': 'figureBlurbRadialScope',
  'particle-swarm': 'figureBlurbParticleSwarm',
  'acoustic-ribbons': 'figureBlurbAcousticRibbons',
  'ink-flux': 'figureBlurbInkFlux',
  'visor-monolith': 'figureBlurbVisorMonolith',
};

export const FIGURE_TIER_KEY_BY_ID: Record<string, SettingsVoiceArgosKey> = {
  'argos-emblem': 'figureTierEmblem',
  'optical-aperture': 'figureTierAperture',
  'dot-matrix': 'figureTierDotMatrix',
  'radial-scope': 'figureTierRadialScope',
  'particle-swarm': 'figureTierParticleSwarm',
  'acoustic-ribbons': 'figureTierAcousticRibbons',
  'ink-flux': 'figureTierInkFlux',
  'visor-monolith': 'figureTierVisorMonolith',
};

export const ELEVEN_TTS_MODEL_KEY_BY_ID: Record<string, SettingsVoiceArgosKey> = {
  eleven_flash_v2_5: 'elevenTtsFlash',
  eleven_v4_turbo: 'elevenTtsTurbo',
  eleven_v4: 'elevenTtsV4',
  eleven_multilingual_v2: 'elevenTtsMulti',
};

export const ELEVEN_REALTIME_MODEL_KEY_BY_ID: Record<string, SettingsVoiceArgosKey> = {
  eleven_realtime_v1_mini: 'elevenRtMini',
  eleven_realtime_v1_max: 'elevenRtMax',
};

export const ELEVEN_CURATED_VOICE_KEY_BY_ID: Record<string, SettingsVoiceArgosKey> = {
  '21m00Tcm4TlvDq8ikWAM': 'elevenVoiceRachel',
  pNInz6obpgDQGcFmaJgB: 'elevenVoiceAdam',
  ErXwobaYiN019PkySvjV: 'elevenVoiceAntoni',
  IKne3meq5aSn9XLyUdCD: 'elevenVoiceCharlie',
  JBFqnCBsd6RMkjVDRZzb: 'elevenVoiceGeorge',
  EXAVITQu4vr4xnSDxMaL: 'elevenVoiceSarah',
};
