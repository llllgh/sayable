import {articleById,readingState,persistReading,readAnalysis,storeAnalysis,readPreview,savePreview} from './reading-library.js';
import {parseWeeklySource,weeklyHash} from './weekly-source.js';
import {preparationWindows,wantedWindows} from './preparation-plan.js';
import {nativeWeeklyReading,weeklyConfig,weeklyReadingEnabled} from './weekly-config.js';
import {nativeWeeklyAnalysis,nativePrelisten,inspectWeeklyAudio} from './weekly-native.js';
import {listeningProfile,PRELISTEN_VERSION} from './weekly-prelisten.js';
import {state as appState} from './store.js';
import {narratorPreference} from './study-entry.js';
import {narrationId,narrationPrompt} from './narration-accent.js';
import {backgroundActive,backgroundStatus,startBackground,pauseBackground} from './narration-background.js';
import {mergeBackgroundUsage} from './reading-usage.js';
import {withAudioWrite} from './reading-space.js';

export const autoEnabled=()=>weeklyReadingEnabled && readingState().readerPreferences?.autoPrepare!==false;
const jobs=()=>readingState().preparations??={};
export const preparationFor=id=>jobs()[id];
const pending=new Map();
export const preparingText=()=>pending.size>0;
function once(key,run){
  if(!pending.has(key))pending.set(key,Promise.resolve().then(run).finally(()=>pending.delete(key)));
  return pending.get(key);
}
async function web(path,body){
  const r=await fetch('/__weekly/'+path,body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{});
  if(!r.ok)throw Object.assign(Error((await r.json()).error||'开发服务未能准备文章'),{status:r.status});
  return r.json();
}
export function analysisFor(p,id,repair=true){
  return once('text:'+id,async()=>{
    const prior=await readAnalysis(id);
    if(prior&&(!repair||!prior.incomplete))return prior;
    const result=nativeWeeklyReading?await nativeWeeklyAnalysis(p,prior):await web('analysis',{...p,prior});
    await storeAnalysis(id,result);return result;
  });
}
export const previewKey=(id,learner)=>[PRELISTEN_VERSION,id,learner.level||'-',learner.vocabularySize||'-'].join(':');
export async function cachedPreview(article,key){return readingState().progress?.[article]?.prelisten?.[key]??await readPreview(key);}
export function previewFor(article,p,id){
  const learner=listeningProfile(appState.profile),key=previewKey(id,learner);
  return once('preview:'+key,async()=>{
    const old=await cachedPreview(article,key);if(old)return old;
    const terms=nativeWeeklyReading?await nativePrelisten(p.text,learner):await web('prelisten',{text:p.text,learner});
    await savePreview(key,terms);return terms;
  });
}
function publish(id,index,kind){
  window.dispatchEvent(new CustomEvent('reading-prepared',{detail:{id,index,kind}}));
}
const cache=new Map();
export function enrollPreparation(article){
  if(!autoEnabled()||!readingState().preparationNotice||jobs()[article.id])return;
  const narrator=narratorPreference(readingState(),readingState().progress?.[article.id]);
  jobs()[article.id]={...narrator,ranges:[],text:{},audio:{},index:0};
  persistReading();wakePreparation();
}
export function onReadingPosition(id,index){
  const job=jobs()[id];if(!job||!autoEnabled()||job.index===index)return;
  job.index=index;persistReading();wakePreparation();
}
export function forgetPreparation(ids){
  for(const id of ids){
    const receipt=jobs()[id]?.receipt;
    if(receipt&&nativeWeeklyReading)void pauseBackground(receipt.id).catch(()=>{});
    delete jobs()[id];cache.delete(id);
  }
  persistReading();
}
async function material(id){
  const a=await articleById(id);
  if(!a||a.archived){forgetPreparation([id]);return;}
  const ps=parseWeeklySource(a.raw,a.layout).paragraphs;
  const value={ps,windows:preparationWindows(ps)};cache.set(id,value);return value;
}
function plan(job,windows){
  for(const k of wantedWindows(windows,job.index))if(!job.ranges.includes(k))job.ranges.push(k);
  // If a reader jumps ahead, the newly visible section gets priority over unstarted work.
  const ks=[...new Set([...wantedWindows(windows,job.index),...job.ranges])];
  const indices=ks.flatMap(k=>{const [a,b]=windows[k]||[0,0];return Array.from({length:b-a},(_,i)=>i+a);});
  return indices.includes(job.index)?[job.index,...indices.filter(i=>i!==job.index)]:indices;
}
const allowed=()=>autoEnabled()&&!document.hidden&&navigator.onLine!==false;
const active=(id,j)=>allowed()&&jobs()[id]===j;
function fail(job,lane,e){job[lane+'Error']=String(e?.message||'准备中断，可稍后重试').slice(0,240);}
export function retryPreparation(id){
  const j=jobs()[id];if(!j)return;
  for(const [i,status] of Object.entries(j.text))if(status==='partial')delete j.text[i];
  delete j.textError;delete j.audioError;persistReading();wakePreparation();
}
// There is one durable native audio batch at a time. Its cumulative receipts survive WebView restarts.
async function audioWork(id,j,ps,indices){
  if(!j.receipt&&(j.audioError||indices.every(i=>j.audio[i])))return;
  let state=nativeWeeklyReading?await backgroundStatus():{};
  mergeBackgroundUsage(state);
  if(j.receipt){
    const match=j.receipt.id===state.id;
    if(match&&backgroundActive(state)){
      if(j.receipt.done!==state.done){j.receipt.done=state.done;publish(id,null,'audio');}
      return 'wait';
    }
    if(match && state.phase==='done' && !state.failed){
      for(const i of j.receipt.indices)j.audio[i]=true;
    }else fail(j,'audio',Error(match?state.message:'旁白任务已中断，已保存的录音会保留。'));
    delete j.receipt;persistReading();publish(id,null,'audio');
  }
  if(j.audioError||!active(id,j))return;
  if(backgroundActive(state))return 'wait';
  const missing=indices.filter(i=>!j.audio[i]);if(!missing.length)return;
  if(nativeWeeklyReading){
    const rows=[],seen=new Set();
    for(const index of missing){
      const p=ps[index],key=await narrationId(p.text,j.accent,j.voice);
      const info=await inspectWeeklyAudio(key);
      if(info.status==='ready'){j.audio[index]=true;continue;}
      // The native checkpoint resumes a signed URL or refuses an ambiguous paid submission.
      // Never clear the checkpoint or regenerate a rejected recording automatically.
      if(info.status==='mismatch')throw Error('已有录音未通过核对，可在「准备文章」中处理。');
      if(!seen.has(key)){seen.add(key);rows.push({id:key,index,text:p.text,sentences:p.sentences,accent:j.accent,voice:j.voice,prompt:narrationPrompt(p.text,j.accent,j.voice)});}
    }
    if(!rows.length){persistReading();publish(id,null,'audio');return;}
    const s=await weeklyConfig();
    if(!s.arkApiKey||!s.speechApiKey)throw Error('请在「模型与语音配置」补齐方舟和语音 Key。');
    if(!active(id,j))return;
    state=await withAudioWrite(()=>startBackground({automatic:true,article:id,rows,region:s.region,model:s.model,arkKey:s.arkApiKey,speechKey:s.speechApiKey}));
    j.receipt={id:state.id,indices:missing,done:0};persistReading();
    if(!autoEnabled()||jobs()[id]!==j)await pauseBackground(state.id);
    return 'wait';
  }
  const i=missing[0],p=ps[i],key=await narrationId(p.text,j.accent,j.voice);
  try{await web('meta/'+key);}catch(e){
    if(e.status!==404)throw e;if(!active(id,j))return;
    if(j.webPending===key)throw Error('上次旁白生成结果未知，未重复计费。可在「准备文章」中检查。');
    j.webPending=key;persistReading();await web('narration',{...p,accent:j.accent,voice:j.voice});
  }
  delete j.webPending;
  j.audio[i]=true;persistReading();publish(id,i,'audio');return 'more';
}
async function textWork(id,j,ps,indices){
  if(j.textError)return;
  const i=indices.find(i=>!j.text[i]);if(i==null)return;
  const p=ps[i],key=await weeklyHash(p.text);
  if(!active(id,j))return;
  await withAudioWrite(async()=>{
    const analysis=await analysisFor(p,key);
    publish(id,i,'analysis');
    if(!active(id,j))return;
    await previewFor(id,p,key);
    j.text[i]=analysis.incomplete?'partial':true;persistReading();publish(id,i,'preview');
  },{narration:false});
  return 'more';
}
const lanes={audio:{work:audioWork},text:{work:textWork}};
export function wakePreparation(){
  if(!allowed())return;
  for(const [name,lane] of Object.entries(lanes)){
    if(lane.running){lane.rerun=true;continue;}
    clearTimeout(lane.timer);lane.timer=setTimeout(()=>pump(name,lane),0);
  }
}
async function pump(name,lane){
  if(lane.running||!allowed())return;
  lane.running=true;lane.rerun=false;let wait=false,more=false;
  try{
    for(const [id,j] of Object.entries(jobs()).sort((a,b)=>Number(!!b[1].receipt)-Number(!!a[1].receipt))){
      if(!active(id,j))break;
      if(j[name+'Error']&&!j.receipt)continue;
      try{
        const data=cache.get(id)||await material(id);if(!data||!active(id,j))continue;
        const result=await lane.work(id,j,data.ps,plan(j,data.windows));
        if(result==='wait'){wait=true;break;}
        if(result==='more')more=true;
      }catch(e){fail(j,name,e);persistReading();publish(id,null,name);}
    }
  }finally{lane.running=false;if(allowed()&&(wait||more||lane.rerun)){clearTimeout(lane.timer);lane.timer=setTimeout(()=>pump(name,lane),more||lane.rerun?30:1200);}}
}
export function initializePreparation(){
  window.addEventListener('online',wakePreparation);
  document.addEventListener('visibilitychange',wakePreparation);
  window.addEventListener('preparation-preference',async()=>{
    if(autoEnabled()){wakePreparation();return;}
    const state=await backgroundStatus();
    if(backgroundActive(state)&&Object.values(jobs()).some(j=>j.receipt?.id===state.id))await pauseBackground(state.id);
  });
  window.addEventListener('reading-services-saved',()=>{
    // Only a missing credential is known never to have submitted a billable request.
    for(const [id,j] of Object.entries(jobs())){
      for(const lane of ['text','audio']){
        const field=lane+'Error';
        if(/请填写|补齐方舟和语音 Key/.test(j[field]||'')){delete j[field];publish(id,null,lane);}
      }
    }
    persistReading();wakePreparation();
  });
  wakePreparation();
}
