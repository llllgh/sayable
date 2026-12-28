import {describe,it,expect} from 'vitest';
import {accents,indiaVoices,narrationPrompt,narrationId,narrationKey,normalizeVoice,allNarrationIds,narrationVariants} from '../js/narration-accent.js';
import {weeklyHash} from '../js/weekly-source.js';
import {classifyMedia,planClear} from '../js/reading-space.js';

describe('regional article narration',()=>{
  it('retains verified US and default India recordings while keeping every performance separate',async()=>{
    const passage='The train leaves at half past four.';
    const legacy=await weeklyHash(passage);
    expect(await narrationId(passage)).toBe(legacy);
    expect(narrationKey(passage,'in')).toBe('locue-narration-v1:in\n'+passage);
    expect(narrationKey(passage,'in','in')).toBe('locue-narration-v1:in\n'+passage);
    expect(narrationKey(passage,'in','in2')).toBe('locue-narration-v1:in:in2\n'+passage);
    expect(narrationKey(passage,'sg')).toBe('locue-narration-v1:sg\n'+passage);
    expect(narrationKey(passage,'ja','ignored')).toBe('locue-narration-v1:ja\n'+passage);
    const variants=narrationVariants();
    expect(variants).toHaveLength(Object.keys(accents).length-1+Object.keys(indiaVoices).length-1);
    const ids=await allNarrationIds(passage);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBe(variants.length);
    for(const [accent,voice] of variants){
      const prompt=narrationPrompt(passage,accent,voice);
      expect(prompt).toContain(accents[accent][1]);
      expect(prompt.split('\n\n').at(-1)).toBe(passage);
    }
    for(const voice of Object.keys(indiaVoices)){
      expect(narrationPrompt(passage,'in',voice)).toContain('Indian');
    }
    expect(normalizeVoice('sg','in2')).toBe('');
    expect(normalizeVoice('in','unknown')).toBe('in');
    expect(()=>narrationId(passage,'fr')).toThrow();
    expect(()=>narrationPrompt(passage,'__proto__')).toThrow();
  });

  it('keeps every accent and India narrator owned by the article for cleanup',async()=>{
    const passage='The train leaves at half past four.';
    const ids=await allNarrationIds(passage);
    const legacy=await weeklyHash(passage);
    const books=['first','second'].map(id=>({id,hashes:[legacy],recordings:ids}));
    const files=classifyMedia(ids.flatMap(id=>['wav','json'].map(ext=>({type:'file',name:id+'.'+ext,size:512}))),books);
    expect(files).toHaveLength(2*ids.length);
    expect(planClear(files,'first')).toEqual([]);
    expect(planClear(files,['first','second'])).toHaveLength(files.length);
  });
});
