import { describe, expect, it } from 'vitest';
import { normalizeSpanishVoiceStt } from './voiceNormalizer';

describe('voiceNormalizer — Argos wake words & Spanish orchestration phonetics', () => {
  it('strips Argos wake-word prefixes and phonetic variants at utterance start', () => {
    expect(normalizeSpanishVoiceStt('Oye Argos, abre un hilo con Claude').normalized).toBe(
      'abre un hilo con Claude'
    );
    expect(normalizeSpanishVoiceStt('che argos cierra todas las terminales').normalized).toBe(
      'cierra todas las terminales'
    );
    expect(normalizeSpanishVoiceStt('Hola argus, cambia al proyecto kite').normalized).toBe(
      'cambia al proyecto kite'
    );
    expect(normalizeSpanishVoiceStt('Ok hargos: lanza un subagente').normalized).toBe(
      'lanza un subagente'
    );
    expect(normalizeSpanishVoiceStt('Hey argo, revisa los tests').normalized).toBe(
      'revisa los tests'
    );
  });

  it('normalizes Argos phonetic variants in assistant-addressing positions', () => {
    const res1 = normalizeSpanishVoiceStt('dile a argus que revise el repo');
    expect(res1.normalized).toBe('dile a Argos que revise el repo');
    expect(res1.corrections).toContain('phonetic_argos');

    const res2 = normalizeSpanishVoiceStt('pregúntale a argo si terminó');
    expect(res2.normalized).toBe('pregúntale a Argos si terminó');

    const res3 = normalizeSpanishVoiceStt('hola hargos');
    expect(res3.normalized).toBe('hola Argos');
  });

  it('repairs Spanish STT phonetic terms for swarm, worktree, claude code, and kite', () => {
    const res = normalizeSpanishVoiceStt(
      'Oye Argos, lanza un eswarm en un guorktri de kait con clod code'
    );
    expect(res.normalized).toBe('lanza un swarm en un worktree de kite con claude code');
    expect(res.corrections).toEqual(
      expect.arrayContaining([
        'wake_word',
        'phonetic_swarm',
        'phonetic_worktree',
        'phonetic_kite',
        'phonetic_claude_code',
      ])
    );

    expect(normalizeSpanishVoiceStt('abre suarm en work tree de cait con cloud code').normalized).toBe(
      'abre swarm en worktree de kite con claude code'
    );
  });

  it('preserves existing Zed and Seth wake-word and phonetic rules', () => {
    expect(normalizeSpanishVoiceStt('Oye Seth, abre un threat con Clot para armar el o de de').normalized).toBe(
      'abre un thread con claude para armar el ODD'
    );
    expect(normalizeSpanishVoiceStt('Hey Zed, Sierra a Orion').normalized).toBe('Cierra a Orion');
  });

  it('repairs Spanish STT phonetic terms for Director UI surfaces without mutating unrelated prose', () => {
    const res1 = normalizeSpanishVoiceStt('Oye Argos, oculta el raid doc y minimiza el saibar');
    expect(res1.normalized).toBe('oculta el right dock y minimiza el sidebar');
    expect(res1.corrections).toEqual(
      expect.arrayContaining(['wake_word', 'phonetic_right_dock', 'phonetic_sidebar'])
    );

    const res2 = normalizeSpanishVoiceStt('esplitea el hilo en local host 5173');
    expect(res2.normalized).toBe('splitea el hilo en localhost 5173');
    expect(res2.corrections).toEqual(
      expect.arrayContaining(['phonetic_split', 'phonetic_localhost'])
    );

    expect(normalizeSpanishVoiceStt('abre el panel de difs y los setings').normalized).toBe(
      'abre el panel de diffs y los settings'
    );
    expect(normalizeSpanishVoiceStt('ve al marquetplace y abre el right doc').normalized).toBe(
      've al marketplace y abre el right dock'
    );
    expect(normalizeSpanishVoiceStt('esplitear el thread actual en el side bar').normalized).toBe(
      'splitear el thread actual en el sidebar'
    );
    expect(normalizeSpanishVoiceStt('abre un esplit nuevo').normalized).toBe(
      'abre un split nuevo'
    );

    // Must NOT corrupt unrelated Spanish words containing "dif" (e.g. "diferente", "dificil")
    expect(normalizeSpanishVoiceStt('esto es muy diferente y difícil').normalized).toBe(
      'esto es muy diferente y difícil'
    );
  });
});
