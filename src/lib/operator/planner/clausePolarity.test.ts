import { describe, expect, it } from 'vitest';
import { analyzeClausePolarity } from './clausePolarity';
import { planTurnHeuristic } from './heuristic';

describe('clausePolarity — UI control negations and mixed polarity (S3)', () => {
  it('blocks full UI negations across dock, sidebar, views, and splits', () => {
    const negations = [
      'no cierres el dock',
      'no ocultes la barra lateral',
      'no minimices el panel izquierdo',
      'no cambies de vista',
      'no splitees el hilo',
      'no muestres el navegador',
      'no escondas el sidebar',
      'no vuelvas a código',
      'no quites el panel derecho',
    ];

    for (const phrase of negations) {
      const polarity = analyzeClausePolarity(phrase);
      expect(polarity.isEntireUtteranceNegated, phrase).toBe(true);
      expect(polarity.affirmativeText, phrase).toBe('');
    }
  });

  it('extracts only the affirmative UI clause in mixed-polarity commands', () => {
    const p1 = analyzeClausePolarity('no cierres el dock, oculta la barra izquierda');
    expect(p1.isEntireUtteranceNegated).toBe(false);
    expect(p1.hasMixedPolarity).toBe(true);
    expect(p1.affirmativeText).toBe('oculta la barra izquierda');
    expect(p1.allowsClose).toBe(false);

    const p2 = analyzeClausePolarity('no cambies de vista, abre diffs');
    expect(p2.isEntireUtteranceNegated).toBe(false);
    expect(p2.hasMixedPolarity).toBe(true);
    expect(p2.affirmativeText).toBe('abre diffs');

    const p3 = analyzeClausePolarity('no ocultes el navegador pero minimiza la barra lateral');
    expect(p3.isEntireUtteranceNegated).toBe(false);
    expect(p3.hasMixedPolarity).toBe(true);
    expect(p3.affirmativeText).toBe('minimiza la barra lateral');
  });

  it('returns a neutral non-terminal negation reply for UI negations in heuristic planner', () => {
    const plan = planTurnHeuristic('no cierres el dock');
    expect(plan.actions).toEqual([]);
    expect(plan.reply).toBe('Entendido, no haré ningún cambio.');
  });

  it('preserves existing terminal negation and mixed-polarity behavior', () => {
    const fullTerm = analyzeClausePolarity('no cierres las terminales');
    expect(fullTerm.isEntireUtteranceNegated).toBe(true);
    expect(fullTerm.allowsClose).toBe(false);

    const mixedTerm = analyzeClausePolarity('no cierres las terminales, abre un hilo con Claude');
    expect(mixedTerm.hasMixedPolarity).toBe(true);
    expect(mixedTerm.affirmativeText).toBe('abre un hilo con Claude');
    expect(mixedTerm.allowsClose).toBe(false);

    const termPlan = planTurnHeuristic('no cierres las terminales');
    expect(termPlan.actions).toEqual([]);
    expect(termPlan.reply).toContain('terminal');
  });
});
