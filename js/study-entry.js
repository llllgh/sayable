import {readingState,persistReading} from './reading-library.js';
import {esc,toast,openSheet,closeSheet} from './ui.js';
import {accentPicker,voicePicker,validAccent,validIndiaVoice,normalizeVoice} from './narration-accent.js';
import {page,group,navRow,heading,choiceRow} from './design-system.js';

export const methods={paragraph:['分段阅读','每次读一段，可翻译、查词和复述'],read:['阅读全文','连续阅读整篇文章'],listen:['逐段精听','先听旁白，再揭晓原文']};
export const entryPreference=()=>Object.hasOwn(methods,readingState().entryMethod)?readingState().entryMethod:'ask';
function savePreference(method){
  const state=readingState(),before=state.entryMethod;state.entryMethod=method;
  try{persistReading();return true;}catch{state.entryMethod=before;toast('未能保存打开方式');return false;}
}
export function narratorPreference(state,pos={}){
  const saved=state.readerPreferences;
  const accent=validAccent(saved?.accent)?saved.accent:validAccent(pos.narrationAccent)?pos.narrationAccent:'us';
  return {accent,voice:normalizeVoice(accent,validAccent(saved?.accent)?saved.voice:pos.narrationVoice)};
}
export function openReadingPreferences(pos={},onSaved=()=>{}){
  const state=readingState(),current=narratorPreference(state,pos);
  const options=Object.entries({...methods,ask:['每次选择']}).map(([k,[v]])=>`<option value="${k}" ${entryPreference()===k?'selected':''}>${v}</option>`).join('');
  openSheet('阅读偏好',`<form class="reader-prefs"><label>打开文章时<select name="method">${options}</select></label>${accentPicker('pref-accent',current.accent)}${voicePicker('pref-voice',current.voice||state.readerPreferences?.voice||'in')}<label>加入书架后自动准备<input type="checkbox" name="auto" ${state.readerPreferences?.autoPrepare===false?'':'checked'}></label><small>通过已配置的服务准备译文、词卡和一种口音的旁白，按用量计费。关闭后不再启动新任务。</small><button class="btn btn-pri">保存偏好</button></form>`,body=>{
    const form=body.querySelector('form'),accent=form.querySelector('#pref-accent'),voice=form.querySelector('#pref-voice');
    const sync=()=>{voice.closest('label').hidden=accent.value!=='in';};sync();accent.onchange=sync;
    form.onsubmit=e=>{e.preventDefault();const old=state.readerPreferences,method=state.entryMethod,previousNotice=state.preparationNotice;
      state.readerPreferences={accent:accent.value,voice:validIndiaVoice(voice.value)?voice.value:'in',autoPrepare:form.elements.auto.checked};
      state.entryMethod=form.querySelector('[name=method]').value;
      state.preparationNotice=true;
      try{persistReading();}catch{state.readerPreferences=old;state.entryMethod=method;state.preparationNotice=previousNotice;toast('阅读偏好未能保存');return;}
      window.dispatchEvent(new Event('preparation-preference'));closeSheet();onSaved();toast('阅读偏好已保存');
    };
  });
}
export function chooseEntry(app,title,open){
  app.innerHTML=page('<div><p class="weekly-eyebrow">打开文章</p>'+heading(title)+'</div>'+
    group(Object.entries(methods).map(([k,[name,hint]])=>navRow(name,{hint,data:`data-entry="${k}"`})).join(''))+
    choiceRow('记住我的选择','','<input type="checkbox" id="entry-remember" checked>'));
  app.querySelectorAll('[data-entry]').forEach(b=>b.onclick=()=>{const m=b.dataset.entry;if(app.querySelector('#entry-remember').checked)savePreference(m);open(m);});
}
