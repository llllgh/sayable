import {it,expect} from 'vitest';
import {checkedPreview as parsePreview,listeningProfile,previewInput} from '../js/weekly-prelisten.js';
const checkedPreview=(result,text,profile)=>parsePreview({...result,keep:result.terms.map(t=>t.quote)},text,profile);
it('honors an empty final selection and rejects a decision naming a non-candidate',()=>{
  const terms=[{quote:'bark',kind:'term',meaning:'树皮',ipa:'/bɑrk/'}];
  expect(parsePreview({terms,keep:[]},'The bark was brown.')).toEqual([]);
  expect(()=>parsePreview({terms,keep:['bank']},'The bark was brown.')).toThrow();
  expect(()=>parsePreview({terms},'The bark was brown.')).toThrow();
  expect(()=>parsePreview({terms:[...terms,{quote:'limb',meaning:'树枝',ipa:'/lɪm/'}],keep:['limb']},'The bark was brown.')).toThrow();
});
it('omits a self-explained label for an advanced learner without blacklisting the expression elsewhere',()=>{
  const candidate={quote:'dead water',ipa:'/dɛd ˈwɔːtə/',meaning:'死水现象'},list={terms:[candidate]},learner={level:'C1',vocabularySize:9000};
  expect(checkedPreview(list,'Sailors knew the phenomenon as dead water. The name suggests a body of water in which nothing moves.',learner)).toEqual([]);
  expect(checkedPreview(list,'The measurements were distorted by dead water.',learner)).toEqual([candidate]);
  const label={...candidate,quote:'soft freeze'};
  expect(checkedPreview({terms:[label]},'Engineers called this a change window, also known as soft freeze. The term refers to a restricted release period.',learner)).toEqual([]);
});
it('uses only the two optional difficulty estimates',()=>{
  expect(listeningProfile({name:'private',englishLevel:{cefr:'C1'},vocabularySize:8000})).toEqual({level:'C1',vocabularySize:8000});
  expect(listeningProfile({})).toEqual({level:null,vocabularySize:null});
});
it('surfaces inflected specialist forms to the selector without treating frequency as a CEFR label',()=>{
  const p={level:'C1',vocabularySize:9000},text='The stratified layers have different salinities.';
  expect(JSON.parse(previewInput(text,p)).lessCommon).toEqual(expect.arrayContaining(['stratified','salinities']));
  const term=(quote,first,meaning)=>({kind:'term',quote,first,last:first,meaning,ipa:'/x/'});
  expect(checkedPreview({terms:[term('stratified',2,'分层的'),term('salinities',6,'盐度')]},text,p).map(t=>t.quote)).toEqual(['stratified','salinities']);
});
it('keeps common-word idioms in their actual inflected form and never trusts bad offsets alone',()=>{
  const p={level:'C1'},text='They took the loss in stride.';
  const entry={kind:'idiom',quote:'took the loss in stride',first:1,last:5,ipa:'/x/',meaning:'从容应对损失',cue:'They'};
  expect(checkedPreview({terms:[entry]},text,p)[0].quote).toBe(entry.quote);
  expect(()=>checkedPreview({terms:[{...entry,quote:'take losses in stride'}]},text,p)).toThrow();
  const word={kind:'special_sense',quote:'wake',ipa:'/weɪk/',meaning:'船后尾流',cue:'spread behind us'};
  expect(checkedPreview({terms:[word]},'The wake spread behind us.',p)).toHaveLength(1);
});
it('never vetoes a specialist sense by form frequency and restores original case for display',()=>{
  const p={level:'C1'}, text='The PRIME used by this telescope is a lens of fixed focal length.';
  const card={kind:'term',quote:'prime',first:2,last:2,ipa:'/praɪm/',meaning:'定焦镜头'};
  expect(checkedPreview({terms:[card]},text,p)[0].quote).toBe('PRIME');
  expect(checkedPreview({terms:[{...card,kind:'special_sense',cue:'fixed focal length'}]},text,p)[0].quote).toBe('PRIME');
});
it('rejects an invented context cue instead of teaching an unsupported special sense',()=>{
  const card={kind:'special_sense',quote:'bridge',ipa:'/brɪdʒ/',meaning:'歌曲中的过渡段',cue:'the final chorus'};
  expect(()=>checkedPreview({terms:[card]},'We crossed the bridge on foot.',{level:'C1'})).toThrow();
});
it('keeps exact words and expressions without revealing whole sentences or overlapping terms',()=>{
  const text='Hold steady. We ran aground on a shoal.',mk=quote=>({quote,ipa:'/x/',meaning:'释义'});
  expect(checkedPreview({terms:['ground','Hold steady','ran aground','aground','shoal'].map(mk)},text).map(x=>x.quote)).toEqual(['ran aground','shoal']);
  expect(checkedPreview({terms:[]},text)).toEqual([]);
  expect(()=>checkedPreview({terms:[mk('absent')]},text)).toThrow();
});
