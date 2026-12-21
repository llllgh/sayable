import { describe, expect, it } from 'vitest';
import { checkedExplanation, explanationInput, wantsExplanationRevision } from '../js/weekly-explanation.js';

describe('weekly explanation', () => {
  it.each(['帮我把释义更新进去','请更新之前的释义，把冠词区别写进去','把这一点写进原来的讲解里','Please update the saved explanation'])(
    'treats an explicit rewrite as an update: %s', q => expect(wantsExplanationRevision(q)).toBe(true));
  it.each(['为什么这里不用 the？','上一段讲解可以更具体一点吗？','更新释义有什么用？','不要把这句话更新进释义','我不想更新释义'])(
    'leaves ordinary questions and negative requests as follow-ups: %s', q => expect(wantsExplanationRevision(q)).toBe(false));
  it('requires the literal phrase and original explanation for an overwrite', () => {
    const base = {mode:'revise',quote:'of antiquity',sentence:'We studied the achievements of antiquity.'};
    expect(() => explanationInput(base)).toThrow();
    expect(() => explanationInput({...base,current:'古代',quote:'the antiquity'})).toThrow();
    expect(explanationInput({...base,current:'古代'}).current).toBe('古代');
    expect(() => checkedExplanation({text:' '})).toThrow();
  });
});
