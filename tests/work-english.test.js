import {expect,it} from 'vitest';
import {parseWeeklySource,alignWeeklyNarration} from '../js/weekly-source.js';
import {checkedAnalysis} from '../js/weekly-analysis.js';
import {checkedFeedback,scopeFor,reviewAfter} from '../js/work-english.js';
import {feedbackInput,missingContinuation,termKey,phraseLocation,confirmedMeaning} from '../js/work-english.js';
import {requestAnalysis} from '../js/weekly-analysis.js';
import {saveEntry,checkedExplanation,explanationInput} from '../js/weekly-explanation.js';
import {checkedRecording} from '../js/weekly-offline-plan.js';
import {titleCandidates} from '../js/weekly-source.js';
const raw='# Test\n\n## Barriers\n\nThere are two barriers to adoption:\n\nAwareness. Teams do not know what the system can do.\n\nDeployment. Integrating it takes time.\n\n## Approval\n\nThe system we tested (was it in May?) still needs approval. Are we ready? We need approval.';
const ps=parseWeeklySource(raw).paragraphs;
it('keeps semantic sentences and selected evidence within the section',()=>{
 expect(ps.at(-1).sentences).toHaveLength(3);
 expect(scopeFor(ps,0,3).join(' ')).toContain('Integrating');
 expect(scopeFor(ps,2,3)).toEqual(ps[2].sentences);
});
it('keeps valid indexed translations even if a card or sibling sentence is bad',()=>{
 const a=checkedAnalysis({terms:[{}],translations:[{id:1,zh:'团队不了解能力。'}]},ps[1]);
 expect(a.translations).toEqual(['','团队不了解能力。']);expect(a.terms).toEqual([]);
});
it('requires verbatim evidence and known judgements',()=>{
 const x={meaning:'accurate',targetUse:'not_requested',clear:true,evidence:[{sentence:0,quote:'barriers'}],mainIssue:'保留了条件',retryCue:'请解释',shorter:'',grammarIssue:null};
 expect(checkedFeedback(x,ps[0].sentences).meaning).toBe('accurate');
 expect(()=>checkedFeedback({...x,evidence:[{sentence:0,quote:'guarantees'}]},ps[0].sentences)).toThrow();
});
it('advances only once per local day and distinguishes supported success',()=>{
 const day=new Date(2027,0,2,23);const card=reviewAfter({},'independent',day);
 expect(card.due).toBe('2027-01-05');expect(reviewAfter(card,'independent',day)).toEqual(card);
 expect(reviewAfter(card,'assisted',new Date(2027,0,5)).due).toBe('2027-01-06');
});
it('never loses units, signs or comparisons during audio verification',()=>{
 const check=s=>alignWeeklyNarration({text:'At least 15%.',sentences:['At least 15%.'],duration:2,result:{text:s}});
 for(const s of ['At least 15 percent','At least fifteen percent'])expect(check(s)).toEqual([]);
 for(const s of ['At least 15','At least 50%','At least 1.5%','At least -15%'])expect(()=>check(s)).toThrow();
});
it('retains the old entry on failed durable write and ignores a late revision',()=>{
 const initial={text:'原解释',history:[]},key='v1:p:start small',records={[key]:initial};
 const input={mode:'revise',sentence:'We agreed to start small.'};
 const next={revision:checkedExplanation({text:'并未承诺扩大。',meaning:'从小规模开始，未承诺扩大',evidence:'start small'},input)};
 expect(()=>saveEntry(records,key,initial,next,()=>false)).toThrow();expect(records[key]).toBe(initial);
 expect(saveEntry(records,key,initial,next,()=>true)).toBe(true);
 expect(saveEntry(records,key,initial,{},()=>true)).toBe(false);
 expect(confirmedMeaning(JSON.parse(JSON.stringify(records)),key)).toBe(next.revision.meaning);
 expect(()=>checkedExplanation({...next.revision,evidence:'will expand'},input)).toThrow();
});
it('retains ambiguous old records without binding the wrong instance',()=>{
 const text='We may start small. They also start small.',quote='start small',second=text.lastIndexOf(quote);
 const p=parseWeeklySource(text).paragraphs[0];expect(termKey('p',text,quote)).toBe('v1:p:start small');
 expect(termKey('p',text,quote,second)).not.toBe(termKey('p',text,quote,text.indexOf(quote)));
 const loc=phraseLocation(p,second);expect(loc.i).toBe(1);
 const input=explanationInput({mode:'explain',quote,sentence:p.sentences[1],paragraph:p.sentences,sentenceIndex:1,offset:loc.offset});
 expect(input.sentenceIndex).toBe(1);expect(()=>explanationInput({...input,offset:0})).toThrow();
});
it('requests only missing translation IDs and never overwrites saved translations',async()=>{
 const p=ps[1],prior={brief:{en:'Awareness.',zh:'认知'},terms:[],translations:['认知。',''],incomplete:true};
 const result=await requestAnalysis(p,async(_,payload)=>{expect(JSON.parse(payload).translate).toEqual([1]);return {translations:[{id:0,zh:'错误覆盖'},{id:1,zh:'团队尚不了解。'}],terms:[{}]}},prior);
 expect(result.translations).toEqual(['认知。','团队尚不了解。']);expect(result.incomplete).toBe(true);
});
it('separates a plain title and repeated isolated headings from prose by default',()=>{
  const source='\uFEFF\r\nOcean Notes\r\n\r\nA calm surface\r\n\r\nIt looks calm. Look again.\r\n\r\nBeneath the surface\r\n\r\nWater moves.';
  const p=parseWeeklySource(source);
  expect(p.title).toBe('Ocean Notes');expect(p.paragraphs.map(x=>x.section)).toEqual(['A calm surface','Beneath the surface']);
  expect(p.paragraphs[0].sentences).toEqual(['It looks calm.','Look again.']);
  const plain=parseWeeklySource('We stopped.\n\nThe boat\nwas moving.');
  expect(plain.title).toBe('本周文章');expect(plain.paragraphs.map(x=>x.text)).toEqual(['We stopped.','The boat was moving.']);
  expect(parseWeeklySource(source,{titleLine:-1,titles:[]}).paragraphs).toHaveLength(5);
});
it('makes a single-line-break outline opt-in and keeps a colon-only prompt local',()=>{
 const plain='Adoption\nThere are two barriers:\nAwareness. People need time.\nDeployment. Integration takes work.';
 expect(titleCandidates(plain)[0].i).toBe(0);
 const p=parseWeeklySource(plain,{titles:[0],lineBreaks:true}).paragraphs;
 expect(p).toHaveLength(3);expect(p[2].section).toBe('Adoption');
 expect(parseWeeklySource(plain).reader.blocks.filter(b=>b.kind==='heading')).toHaveLength(0);
 expect(missingContinuation(feedbackInput({task:'client',sentences:p[0].sentences,question:'Which barriers?',answer:'Cost.'}))).toBe(true);
});
it('isolates a rejected audio file without marking it playable or missing',()=>{
 expect(checkedRecording('p',{valid:true,size:100,uri:'local'},{id:'p',rejected:true,bytes:100})).toEqual({status:'mismatch',size:100,uri:'local'});
});
it('schedules independent, assisted and skipped reviews separately across local dates',()=>{
 const d=n=>new Date(2027,0,n,12);let card=reviewAfter({},'independent',d(2));
 card=reviewAfter(card,'independent',d(5));expect(card.due).toBe('2027-01-12');
 expect(reviewAfter(card,'independent',d(4))).toBe(card);
 expect(reviewAfter(card,'skip',d(12))).toMatchObject({level:2,due:'2027-01-13'});
 expect(reviewAfter(card,'independent',d(12))).toMatchObject({level:3,due:null,method:'self'});
});
