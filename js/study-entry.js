import {readingState,persistReading} from './reading-library.js';
import {esc,toast} from './ui.js';

import {validAccent,normalizeVoice} from './narration-accent.js';

export function narratorPreference(state,pos={}){
  const saved=state.readerPreferences;
  const accent=validAccent(saved?.accent)?saved.accent:validAccent(pos.narrationAccent)?pos.narrationAccent:'us';
  return {accent,voice:normalizeVoice(accent,validAccent(saved?.accent)?saved.voice:pos.narrationVoice)};
}
const methods={listen:['经典精读','先盲听，再揭晓原文、学习词句'],read:['直接阅读','打开全文，按需要查词或切到精听']};
export const entryPreference=()=>Object.hasOwn(methods,readingState().entryMethod)?readingState().entryMethod:'ask';
function savePreference(method){
  const state=readingState(),before=state.entryMethod;state.entryMethod=method;
  try{persistReading();return true;}catch{state.entryMethod=before;toast('未能保存打开方式');return false;}
}
export function entrySetting(){
  return '<label class="entry-setting">打开文章时 <select data-entry-setting>'+Object.entries({...methods,ask:['每次选择']}).map(([k,[name]])=>'<option value="'+k+'" '+(entryPreference()===k?'selected':'')+'>'+name+'</option>').join('')+'</select></label>';
}
export function bindEntrySetting(root){const sel=root.querySelector('[data-entry-setting]');if(sel)sel.onchange=()=>{if(!savePreference(sel.value))sel.value=entryPreference()};}
export function chooseEntry(app,title,open){
  app.innerHTML='<section class="view entry-choose"><p class="weekly-eyebrow">打开文章</p><h1>'+esc(title)+'</h1><div class="account-group">'+Object.entries(methods).map(([k,[name,desc]])=>'<button type="button" class="account-row" data-entry="'+k+'"><span><b>'+name+'</b><small>'+desc+'</small></span><span aria-hidden="true">›</span></button>').join('')+'</div><label><input type="checkbox" id="entry-remember" checked> 记住我的选择</label></section>';
  app.querySelectorAll('[data-entry]').forEach(b=>b.onclick=()=>{const m=b.dataset.entry;if(app.querySelector('#entry-remember').checked)savePreference(m);open(m);});
}
