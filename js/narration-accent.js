import {weeklyHash} from './weekly-source.js';

// Keep the old US cache key: existing verified recordings work without regeneration.
export const accents=Object.freeze({
  us:['美式英语','American'],
  gb:['英式英语','British'],
  au:['澳大利亚英语','Australian'],
  sg:['新加坡英语','Singaporean'],
  ja:['日式英语','Japanese'],
  ko:['韩式英语','Korean'],
  in:['印度英语','Indian'],
});

// Indian English varies heavily by speaker background, education and pace.
// Each narrator is a separate performance with its own cache and sentence cuts.
export const indiaVoices=Object.freeze({
  in:['通用男声','an Indian English narrator'],
  in2:['印度女声','a female Indian English narrator in her twenties with a clear, educated general Indian accent'],
  in3:['南印男声','a middle-aged male Indian English narrator with a distinct southern Indian English accent and a brisk pace'],
});

const narratorSubjects=Object.freeze({
  us:'an American English narrator',
  gb:'a British English narrator',
  au:'an Australian English narrator',
  sg:'a Singaporean English narrator using clear standard Singapore English pronunciation in a formal business style',
  ja:'a Japanese speaker reading English with a clear Japanese-accented pronunciation at a measured pace',
  ko:'a Korean speaker reading English with a clear Korean-accented pronunciation at a measured pace',
  in:indiaVoices.in[1],
});

export const validAccent=id=>Object.hasOwn(accents,id);
export const validIndiaVoice=id=>Object.hasOwn(indiaVoices,id);

export function normalizeVoice(accent,voice=''){
  if(accent!=='in')return '';
  return validIndiaVoice(voice)?voice:'in';
}

export function narrationKey(text,accent='us',voice=''){
  if(!validAccent(accent))throw Error('不支持的旁白口音');
  if(accent==='us')return text;
  const v=normalizeVoice(accent,voice);
  const suffix=v&&v!==accent?':'+v:'';
  return 'locue-narration-v1:'+accent+suffix+'\n'+text;
}

export const narrationId=(text,accent,voice)=>weeklyHash(narrationKey(text,accent,voice));

export function narrationPrompt(text,accent='us',voice=''){
  if(!validAccent(accent))throw Error('不支持的旁白口音');
  const subject=accent==='in'?indiaVoices[normalizeVoice(accent,voice)][1]:narratorSubjects[accent];
  return 'A single '+subject+' reads the passage verbatim in a clear audiobook style. Voice only, with no music, sound effects or added words. Read only this passage:\n\n'+text;
}

// Every non-US accent/voice combination that can own a cached recording.
export function narrationVariants(){
  return Object.keys(accents).filter(a=>a!=='us')
    .flatMap(a=> (a==='in'?Object.keys(indiaVoices):[a]).map(voice=>[a,voice]));
}

export function allNarrationIds(text){
  return Promise.all(narrationVariants().map(([accent,voice])=>narrationId(text,accent,voice)));
}

export function accentPicker(id,current,disabled=false){
  return '<label class="narration-accent">旁白口音 <select id="'+id+'" '+(disabled?'disabled':'')+'>'+Object.entries(accents).map(([k,[v]])=>'<option value="'+k+'" '+(k===current?'selected':'')+'>'+v+'</option>').join('')+'</select></label>';
}

export function voicePicker(id,current,disabled=false){
  return '<label class="narration-accent narration-voice">朗读者 <select id="'+id+'" '+(disabled?'disabled':'')+'>'+Object.entries(indiaVoices).map(([k,[v]])=>'<option value="'+k+'" '+(k===current?'selected':'')+'>'+v+'</option>').join('')+'</select></label>';
}
