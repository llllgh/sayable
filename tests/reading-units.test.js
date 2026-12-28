import {it,expect,vi} from 'vitest';
import {parseWeeklySource} from '../js/weekly-source.js';
import {unitPlan,applyUnits,reviewUnits,savedUnits,modelUnitResult} from '../js/reading-units.js';
const parse=raw=>parseWeeklySource(raw,{titles:[]});
const clause='On a clear morning the team compared the notes from every station before choosing a route that everyone could follow.';
it('keeps bilingual text, chapter changes and attachments on the correct side of every merge',()=>{
  const raw='# Field notes\n\n## Coast\n\nThe visitors included:\n\nStudents\n\nWriters\n\nOur findings follow:\n\nAnother observation.\n另一条观察。\n\n## Inland\n\nOnly two buses ran.';
  const src=parse(raw),plan=unitPlan(src,[{after:4}]);
  const output=parseWeeklySource(raw,{titles:[],units:savedUnits(plan)});
  expect(plan.ends).toEqual([4,5,6]);
  expect(output.reader).toEqual(src.reader);
  expect(output.paragraphs.map(x=>x.text).join(' ')).toBe(src.paragraphs.map(x=>x.text).join(' '));
  const p=output.paragraphs[0];
  for(const part of p.pieces)expect(p.text.slice(part.offset,part.offset+part.text.length)).toBe(part.text);
  expect(output.paragraphs[1].pieces).toBeUndefined();
  expect(unitPlan(src,[],{lineBreaks:true}).ends).toHaveLength(6);
});
it('never borrows sentences across the narration budget and keeps substantial prose breaks',()=>{
  const src=parse(Array.from({length:11},()=>clause).join('\n\n'));
  const gs=applyUnits(src.paragraphs,unitPlan(src));
  expect(gs.length).toBeGreaterThan(1);
  for(const g of gs){expect(g.text.split(/\s+/).length).toBeLessThanOrEqual(105);expect(g.text.length).toBeLessThanOrEqual(1000);}
  const news=parse([clause+' '+clause,clause+' '+clause].join('\n\n'));
  expect(unitPlan(news).ends).toEqual([1,2]);
});
it('never trusts model text or out-of-range cuts; no calls without a meaningful choice',async()=>{
  const src=parse(clause+'\n\n'+clause),plan=unitPlan(src);
  const reviewed=await reviewUnits(plan,async()=>({cuts:[1],text:'replacement'}));
  expect(reviewed.ends).toEqual([1,2]);
  const invalid=await reviewUnits(plan,async()=>({cuts:[100]}));
  expect(invalid.ends).toEqual([2]);expect(invalid.error).toBeTruthy();
  const req=vi.fn();await reviewUnits(unitPlan(parse('Two words.\n\nThree more words.')),req);
  expect(req).not.toHaveBeenCalled();
});
it('accepts only a choice from the corresponding local unit, even across a batch',()=>{
  const make=end=>({blocks:[{end},{end:end+1}],allowed:[end]});
  expect(modelUnitResult([make(27),make(32)],{choices:[0,1]})).toEqual({cuts:[32]});
  expect(modelUnitResult([make(27),make(32)],{choices:[1,2]})).toEqual({cuts:[27],skipped:1});
  for(const choices of [[2,2],[1],['1','0'],[27,32]])
    expect(()=>modelUnitResult([make(27),make(32)],{choices})).toThrow();
});
