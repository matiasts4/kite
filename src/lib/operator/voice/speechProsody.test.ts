import { describe, expect, it } from 'vitest';
import { StreamingJsonReplyExtractor } from './speechProsody';

describe('StreamingJsonReplyExtractor (S1)', () => {
  it('streams "preamble" incrementally and flushes on closing quote before "actions" arrives', () => {
    const extractor = new StreamingJsonReplyExtractor(['answer', 'preamble']);

    expect(extractor.pushDelta('{"pream')).toEqual([]);
    expect(extractor.getActiveField()).toBeNull();

    expect(extractor.pushDelta('ble": "Dale, ya ')).toEqual([]);
    expect(extractor.getActiveField()).toBe('preamble');

    // Closing quote without trailing period must flush immediately before actions stream
    const flushed = extractor.pushDelta('reviso el repo"');
    expect(flushed).toEqual(['Dale, ya reviso el repo']);
    expect(extractor.getActiveField()).toBe('preamble');

    // Subsequent actions payload must not re-emit or alter activeField
    expect(
      extractor.pushDelta(', "actions": [{"type": "peek_changes"}]}')
    ).toEqual([]);
    expect(extractor.finish()).toEqual([]);
  });

  it('streams multi-sentence "preamble" on sentence boundaries and flushes remainder on close', () => {
    const extractor = new StreamingJsonReplyExtractor(['answer', 'preamble']);

    expect(extractor.pushDelta('{"preamble": "Perfecto, ya lanzo el subagente. ')).toEqual([
      'Perfecto, ya lanzo el subagente.',
    ]);
    expect(extractor.getActiveField()).toBe('preamble');

    expect(extractor.pushDelta('Te aviso apenas termine."')).toEqual([
      'Te aviso apenas termine.',
    ]);
    expect(extractor.finish()).toEqual([]);
  });

  it('preserves default ["answer", "reply"] extraction behavior', () => {
    const answerExtractor = new StreamingJsonReplyExtractor();
    expect(answerExtractor.pushDelta('{"answer": "Hola, todo listo. ')).toEqual([
      'Hola, todo listo.',
    ]);
    expect(answerExtractor.getActiveField()).toBe('answer');
    expect(answerExtractor.pushDelta('¿Qué hacemos?"')).toEqual(['¿Qué hacemos?']);

    const replyExtractor = new StreamingJsonReplyExtractor();
    expect(replyExtractor.pushDelta('{"reply": "Acción completada."}')).toEqual([
      'Acción completada.',
    ]);
    expect(replyExtractor.getActiveField()).toBe('reply');
  });
});
