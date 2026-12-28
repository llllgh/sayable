import {mountWork} from './work-practice.js';
import {state as appState} from './store.js';
import {listeningProfile} from './weekly-prelisten.js';
import {analysisFor,autoEnabled,cachedPreview,onReadingPosition,preparationFor,preparingText,previewKey,retryPreparation,previewFor} from './reading-preparation.js';
import {selectionTools,bindSelection,bindMarkActivation} from './reading-selection.js';
import {sourceRenderer,startOriginalDownload,downloadingOriginals} from './reading-source.js';
import {confirmedMeaning,termKey,phraseLocation} from './work-english.js';
import {nativeFeedback} from './weekly-native.js';
import { $, esc, toast, openSheet, closeSheet } from './ui.js';
import { readingState, persistReading, readAnalysis, readAnalyses } from './reading-library.js';
import { bindQuestionVoice } from './question-dictation.js';
import { startQuestionDictation } from './speech.js';
import { parseWeeklySource, weeklyHash } from './weekly-source.js';
import {narrationId} from './narration-accent.js';
import {methods,narratorPreference,openReadingPreferences} from './study-entry.js';
import { cleanWeeklyFocus, isWeeklyPhrase, recallAnswer, weeklyPhraseOffset } from './weekly-phrases.js';
import { nativeWeeklyReading, weeklyConfig } from './weekly-config.js';
import { serviceSetup } from './service-setup.js';
import { nativeWeeklyAudioMeta, inspectWeeklyAudio, nativeWeeklyLesson, nativeWeeklyNarration, nativeWeeklySpeak, nativeWeeklyExplanation } from './weekly-native.js';
import { mountExplanation, prose } from './weekly-explanation-panel.js';
import {studyClips,termOffset} from './weekly-analysis.js';
import {localClipURL} from './weekly-study.js';
import {TextToSpeech} from '@capacitor-community/text-to-speech';
import { offlinePanel } from './weekly-offline.js';
import {routeNavigation} from './design-system.js';

const api = '/__weekly/';
const glyph = name => '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="'+({
  voice:'M4 9h4l5-4v14l-5-4H4z M16 9q3 3 0 6 M19 6q5 6 0 12',
  copy:'M8 8h12v13H8z M16 5V3H4v14h2', close:'m6 6 12 12 M18 6 6 18',
  play:'m8 5 11 7-11 7z', pause:'M8 5v14 M16 5v14',prev:'m15 5-7 7 7 7',next:'m9 5 7 7-7 7',
}[name])+'"/></svg>';
const metadata = new Map();
export function forgetAudioMeta(ids) { for (const id of ids) metadata.delete(id); }
const narrationTasks = new Map();
const speechCache = new Map();
const explanationTasks = new Set();
let pendingLessons = 0;
export const studyIsBusy = () => pendingLessons > 0 || preparingText() || narrationTasks.size > 0 || explanationTasks.size > 0;
export const forgetSpeech = () => speechCache.clear();
let dispose;
let audioContext;
async function request(route, options) {
  const response = await fetch(api + route, options);
  const value = await response.json();
  if (!response.ok) throw Object.assign(new Error(value.error || '暂时无法完成'), { status: response.status });
  return value;
}

const post = value => ({
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value),
});

function highlighted(text, phrases, personal=[]) {
  const matches = phrases.map((p, i) => ({ i, quote: p.quote, start: Number.isInteger(p.start)&&text.slice(p.start,p.start+p.quote.length)===p.quote?p.start:termOffset(text,p.quote) }))
    .filter(hit => hit.start >= 0).sort((a, b) => a.start - b.start || b.quote.length - a.quote.length);
  let end = 0, html = '';
  const pins=personal.filter(x=>text.slice(x.start,x.start+x.quote.length)===x.quote);
  const intersects=(a,b)=>a.start<b.start+b.quote.length&&b.start<a.start+a.quote.length;
  for (const hit of [...matches.filter(x=>!pins.some(y=>intersects(x,y))),...pins.map(x=>({...x,personal:true}))].sort((a,b)=>a.start-b.start||b.quote.length-a.quote.length)) {
    if (hit.start < end) continue;
    html += esc(text.slice(end, hit.start)) + `<span class="weekly-mark${hit.personal?' personal-mark':''}" data-start="${hit.start}" data-phrase role="button" tabindex="0">${esc(hit.quote)}</span>`;
    end = hit.start + hit.quote.length;
  }
  return html + esc(text.slice(end));
}

export function leaveWeeklyReading() {
  dispose?.();
  dispose = null;
}

export async function viewWeeklyReading(app, article, review=false,anchor=[],entryMethod='target') {
  leaveWeeklyReading();
  app.innerHTML = '<div class="view"><p role="status">正在打开本周文章…</p></div>';
  const lifetime = new AbortController();
  const alive = () => !lifetime.signal.aborted && app.dataset.route === 'weekly';
  const state = readingState();
  const voiceNodes = new Set();
  const lessonRequests = new Map();
  const explanationViews = new Map();
  let refreshLesson = () => {};
  let reading = entryMethod==='read';
  let speedOpen = false,playOptionsOpen=false;
  let listenMode=entryMethod==='listen', studyingAfterListen=false,showTranslation=false, sheetWanted=false, sheetTab='meaning', returnFocus=null;
  let fullReaderReturn=null, selectionAbort;
  let rate = typeof state.rate === 'number' && state.rate >= 0.5 && state.rate <= 2 ? state.rate : 1;
  const rateLabel = () => `${rate.toFixed(2)}×`;
  const setNarrationRate = audio => {
    audio.preservesPitch = true;
    audio.defaultPlaybackRate = rate;
    audio.playbackRate = rate;
  };
  let mountedAudio, playAbort, blobUrl, stopTimeTimer, speakAbort, clipAudio, localSpeaking=false, version = 0;
  let episode, key, selected, selectedAt, notice = '', continuous = false, playerState = 'idle';
  state.progress ??= {};
  state.focus ??= {};
  state.lessons ??= {};
  state.explanations ??= {};
  function save() {
    try { persistReading(); return true; }
    catch { toast('本机空间不足，本次进度无法保存'); return false; }
  }
  const stopSpeech = () => {
    if(clipAudio){clipAudio.pause();clipAudio=null;}
    if(localSpeaking){localSpeaking=false;if(nativeWeeklyReading)void TextToSpeech.stop().catch(()=>{});else window.speechSynthesis?.cancel();}
    speakAbort?.abort();
    speakAbort = null;
    for (const source of voiceNodes) {
      try { source.stop(); } catch { /* Already ended. */ }
      source.disconnect();
    }
    voiceNodes.clear();
  };
  function stopNarration() {
    playAbort?.abort();
    clearInterval(stopTimeTimer);
    mountedAudio?.pause();
    mountedAudio?.removeAttribute('src');
    mountedAudio?.load();
    mountedAudio = null;
    if(blobUrl) URL.revokeObjectURL(blobUrl);
    blobUrl=null;
  }
  let stopRetell=()=>{};
  window.addEventListener('pagehide', save, { signal: lifetime.signal });
  function resetChrome(){$('#reader-options').hidden=true;$('#reader-options').onclick=null;$('.reading-nav-title').textContent='精读';}
  dispose = () => { stopRetell();save(); selectionAbort?.abort(); lifetime.abort(); stopSpeech(); stopNarration(); resetChrome(); };

  episode = parseWeeklySource(article.raw,article.layout);
  let original=await sourceRenderer(article,episode,lifetime.signal);
  if(!alive())return;
  app.addEventListener('click',e=>{
    const img=e.target.closest('[data-image]');
    if(img)openSheet('原图','<div class="original-zoom"><img src="'+esc(img.dataset.image)+'" alt="原文图片"></div>');
  },{signal:lifetime.signal});
  episode.title = article.title;
  key = article.id;
  window.addEventListener('reading-media',async({detail})=>{
    if(detail!==key)return;
    const updated=await sourceRenderer(article,episode,lifetime.signal);if(!alive())return;original?.release();original=updated;
    app.querySelectorAll('[data-media-block]').forEach(el=>{el.innerHTML=updated.after(+el.dataset.mediaBlock);});
    const part=$('[data-media-index]',app);if(part)part.innerHTML=updated.at(+part.dataset.mediaIndex);
    const retry=$('#weekly-redownload',app);if(retry){retry.hidden=!updated.missing;retry.textContent=`补下载原文媒体（${updated.missing}）`;}
  },{signal:lifetime.signal});
  const progress = () => state.progress[key] ??= { index: episode.initial || 0, sentence: 0, mode: 'paragraph', understood: {}, drafts: {}, fullIndex: 0 };
  const current = () => episode.paragraphs[progress().index];
  const posState=progress();
  let narrator=narratorPreference(state,posState);
  const accent=()=>narrator.accent,voice=()=>narrator.voice;
  function syncNarrator(){
    narrator=narratorPreference(state,posState);
    if((posState.narrationAccent||'us')!==accent() || (accent()==='in'&&(posState.narrationVoice||'in')!==voice()))posState.fullTime=0;
    // Retain the last-used recording identity for resuming audio after an upgrade.
    posState.narrationAccent=accent();posState.narrationVoice=voice();save();
  }
  syncNarrator();
  if(listenMode)posState.reveal=false;
  const pins=id=>posState.personalMarks?.[id]||[];
  const pinned=(id,q,start)=>pins(id).some(x=>x.start===start&&x.quote===q);
  function togglePin(id,quote,start){
    const marks=posState.personalMarks??={}, old=marks[id]||[], remove=pinned(id,quote,start);
    marks[id]=remove?old.filter(x=>x.start!==start||x.quote!==quote):[...old,{quote,start}];
    if(!save()){marks[id]=old;return false;}
    toast(remove?'已取消重点':'已加入我的重点');return true;
  }
  posState.studied??={};posState.examples??={};posState.exercises??={};
  posState.drafts??={};posState.understood??={};posState.fullIndex??=0;posState.sentence??=0;
  if(posState.anchor){const j=episode.paragraphs.findIndex(p=>p.blockIndex===posState.anchor.block&&p.blockOffset===posState.anchor.offset);if(j>=0)posState.index=j;}
  if(anchor[0]==='at')history.replaceState(null,'','#read/'+article.id);
  if(anchor[0]==='at'&&episode.paragraphs[Number(anchor[1])]){const i=Number(anchor[1]),p=episode.paragraphs[i];posState.index=i;posState.sentence=0;posState.anchor={block:p.blockIndex,offset:p.blockOffset};(posState.workScopes??={})[await weeklyHash(p.text)]=Math.min(3,Math.max(1,Number(anchor[2])||1));save()}
  let writingQuote='', returnDraft=false;
  const remember=(id,q,meaning='',start)=>{const words=posState.studied[id]??=[];const old=words.find(v=>v.quote===q&&v.start===start);if(!old)words.push({quote:q,meaning,start});else if(meaning)old.meaning=meaning;};
  // Older versions wrote an empty "studied" row when the drawer opened.
  // Ignore those visits without deleting real notes, marks or saved work.
  const learned=(id,text)=>(posState.studied[id]||[]).filter(x=>{
    const k=termKey(id,text,x.quote,x.start);
    return x.meaning||state.lessons[k]||state.explanations[k]||posState.examples[k]?.trim()||posState.exercises[k];
  });
  async function reviewArticle(){
    const token=version,ids=await Promise.all(episode.paragraphs.map(p=>weeklyHash(p.text)));
    if(!isCurrent(token))return;
    const previous=new Map();
    for(const k of [...Object.keys(state.lessons),...Object.keys(state.explanations)]){
      const m=/^v1:([^:]+):(.+)$/.exec(k);if(m){if(!previous.has(m[1]))previous.set(m[1],new Set());previous.get(m[1]).add(m[2]);}
    }
    const items=[];
    ids.forEach((id,i)=>{
      const seen=learned(id,episode.paragraphs[i].text), words=[...seen,...[...(previous.get(id)||[])].filter(q=>!seen.some(w=>w.quote===q)).map(quote=>({quote}))];
      for(const {quote,start} of words){
        const k=termKey(id,episode.paragraphs[i].text,quote,start);
        const drill=posState.exercises[k];
        items.push({i,quote,start,title:quote,note:confirmedMeaning(state.explanations,k,state.lessons[k]?.meaning||seen.find(v=>v.quote===quote)?.meaning||''),detail:!!state.explanations[k],result:drill?.stale?'释义已变更 · 可再练':drill?.outcome});
        if(posState.examples[k]?.trim())items.push({i,quote,title:'我的例句 · '+quote,note:posState.examples[k],example:true});
      }
      for(const rec of Object.values(posState.work||{}))if(rec.index===i&&rec.checked)items.push({i,title:'工作表达 · 第 '+(i+1)+(rec.range>1?'–'+(i+rec.range):'')+' 段',note:rec.checked,range:rec.range});
      if(posState.drafts[id]?.trim()&&!items.some(x=>x.i===i&&x.note===posState.drafts[id]))items.push({i,title:'我的复述',note:posState.drafts[id]});
    });
    openSheet('本篇学过',items.length?items.map((v,i)=>`<button class="account-row" data-review="${i}"><span><small>第 ${v.i+1} 段${v.detail?' · 已存详解':''}${v.result?' · '+esc(v.result):''}</small><b>${esc(v.title)}</b><small>${esc(v.note)}</small></span><span>›</span></button>`).join(''):'<p>还没有学习记录。可用两句话向客户解释本段，也可以直接返回。</p><button class="btn-text" data-first-retell>试一次复述</button>',body=>{
      body.querySelector('[data-first-retell]')?.addEventListener('click',()=>{closeSheet();returnDraft=true;void render()});
      body.querySelectorAll('[data-review]').forEach(b=>b.onclick=()=>{
        const item=items[+b.dataset.review];closeSheet();fullReaderReturn=null;reading=false;listenMode=false;
        stopRetell();stopSpeech();stopNarration();playerState='idle';continuous=false;
        if(item.range)(posState.workScopes??={})[ids[item.i]]=item.range;
        posState.index=item.i;posState.anchor={block:episode.paragraphs[item.i].blockIndex,offset:episode.paragraphs[item.i].blockOffset};selectedAt=item.start;posState.sentence=0;selected=item.quote;
        sheetWanted=!!item.quote&&!item.example;sheetTab=item.detail?'detail':'meaning';writingQuote=item.example?item.quote:'';returnDraft=!sheetWanted;save();void render();
      });
    });
  }
  const isCurrent = token => alive() && token === version;
  const sections=[];
  let ordinal=0;
  for(const [i,p] of episode.paragraphs.entries()){
    const last=sections.at(-1);
    if(!last || last.name!==p.section || last.sourceNumber!==p.sectionNumber){
      sections.push({i,end:i+1,name:p.section,sourceNumber:p.sectionNumber,
        label:p.section?`第 ${p.sectionNumber||ordinal+1} 节 · ${p.section}`:'正文'});
      if(p.section)ordinal=p.sectionNumber||ordinal+1;
    }else last.end=i+1;
  }

  async function loadMeta(p, id) {
    id ??= await narrationId(p.text,accent(),voice());
    if (nativeWeeklyReading || !metadata.has(id)) {
      try {
        const value = nativeWeeklyReading ? await nativeWeeklyAudioMeta(id) : await request(`meta/${id}`);
        if(value&&p.changedCuts&&value.cutVersion!==2)value.cuts=[];
        if (value) metadata.set(id, value); else metadata.delete(id);
      } catch { metadata.delete(id); }
    }
    return metadata.get(id) || null;
  }

  function showStatus(target, message, onSaved) {
    const status = $(`#weekly-${target}`, app);
    if (!status) return;
    const text = typeof message === 'string' ? message : message?.message || '';
    if (status.textContent !== text) status.textContent = text;
    const field = nativeWeeklyReading ? message?.field : null;
    let button = status.nextElementSibling;
    if (!button?.classList.contains('weekly-error-action')) button = null;
    if (!field) { button?.remove(); return; }
    if (!button) {
      button = document.createElement('button');
      button.type = 'button';
      button.className = 'btn btn-ghost weekly-error-action';
      status.after(button);
    }
    button.textContent = { gemini: '修改 Gemini Key', ark: '修改方舟 Key', speech: '检查语音配置', model: '检查旁白模型', 'tutor-model': '检查精读辅导模型','tutor-provider':'选择精读导师' }[field];
    button.onclick = () => serviceSetup(() => {
      if (!alive()) return;
      if (onSaved) onSaved();
      else showStatus(target, '配置已保存，请重试。');
    }, { field, message: text, check: {
      narration: 'narration', focus: 'weekly-text', lesson: 'weekly-text', analysis:'weekly-text', explanation:'weekly-text',
      verify: 'asr', speak: 'weekly-tts',
    }[message.stage] });
  }

  function updateVoiceStatus(message, target = 'voice-status') {
    showStatus(target, message);
  }

  async function studySpeak(text,clip,status='lesson-voice'){
    stopNarration();continuous=false;playerState='idle';renderControls();stopSpeech();
    const task=speakAbort=new AbortController(),valid=()=>alive()&&!task.signal.aborted;
    const say=msg=>{if(valid())updateVoiceStatus(msg,status);};
    try{
      if(clip && nativeWeeklyReading){
        const url=await localClipURL(clip.name);if(!valid())return;
        const a=clipAudio=new Audio(url);a.onended=()=>say('朗读完成');a.onerror=()=>say('录音不可读，请重新准备本段解析。');
        await a.play();say('正在播放本机录音');return;
      }
    }catch{if(!valid())return;}
    try{
      if(nativeWeeklyReading){
        const {voices}=await TextToSpeech.getSupportedVoices();
        const i=voices.findIndex(v=>v.localService && /^en\b/i.test(v.lang));if(!valid())return;
        if(i<0)throw Error();
        localSpeaking=true;say('系统离线朗读');await TextToSpeech.speak({text,lang:voices[i].lang,voice:i});
        if(valid()){localSpeaking=false;say('朗读完成');}
      }else{
        const voice=window.speechSynthesis?.getVoices().find(v=>v.localService&&/^en\b/i.test(v.lang));if(!voice)throw Error();
        const u=new SpeechSynthesisUtterance(text);u.voice=voice;u.lang=voice.lang;localSpeaking=true;
        u.onend=()=>say('朗读完成');u.onerror=()=>say('本机英语语音不可用，可先查看音标。');speechSynthesis.speak(u);say('系统离线朗读');
      }
    }catch{say('本机英语语音不可用。可先查看音标，安装离线英语语音后再准备。');}
  }
  async function speak(text, status = 'voice-status') {
    if (!text.trim()) return;
    if(navigator.onLine===false)return studySpeak(text,null,status);
    const say = message => updateVoiceStatus(message, status);
    stopNarration();
    continuous = false;
    playerState = 'idle';
    $('#weekly-play', app)?.setAttribute('aria-pressed', 'false');
    if ($('#weekly-play', app)?.textContent === '暂停') $('#weekly-play', app).textContent = '播放';
    stopSpeech();
    const task = speakAbort = new AbortController();
    say('正在准备朗读…');
    const active = () => alive() && speakAbort === task && !task.signal.aborted;
    try {
      audioContext ??= new AudioContext();
      await audioContext.resume();
      if (!active()) return;
      let scheduledUntil = 0, complete = false;
      const chunks = [];
      function schedule(bytes) {
        if (!active() || bytes.byteLength < 2) return;
        const count = Math.floor(bytes.byteLength / 2);
        const wave = audioContext.createBuffer(1, count, 24_000);
        const samples = wave.getChannelData(0);
        const pcm = new DataView(bytes.buffer, bytes.byteOffset, count * 2);
        for (let i = 0; i < count; i++) samples[i] = pcm.getInt16(i * 2, true) / 32768;
        const node = audioContext.createBufferSource();
        node.buffer = wave;
        node.connect(audioContext.destination);
        voiceNodes.add(node);
        node.onended = () => {
          voiceNodes.delete(node);
          node.disconnect();
          if (active() && complete && !voiceNodes.size) say('朗读完成');
        };
        const when = Math.max(audioContext.currentTime + 0.035, scheduledUntil);
        node.start(when);
        scheduledUntil = when + wave.duration;
        say('正在朗读');
      }
      if (speechCache.has(text)) {
        complete = true;
        speechCache.get(text).forEach(schedule);
        return;
      }
      if (nativeWeeklyReading) {
        await nativeWeeklySpeak(text, task.signal, bytes => { chunks.push(bytes); schedule(bytes); });
        if (!active()) return;
        if (!chunks.length) throw new Error('朗读没有返回音频，可以重试');
        complete = true;
        if (!voiceNodes.size) say('朗读完成');
        if (speechCache.size >= 6) speechCache.delete(speechCache.keys().next().value);
        speechCache.set(text, chunks);
        return;
      }
      const response = await fetch(api + 'speak', { ...post({ text }), signal: task.signal });
      if (!response.ok) throw new Error((await response.json()).error || '朗读暂时不可用');
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = '', final = false;
      try {
        while (active()) {
          const { done, value } = await reader.read();
          if (done) break;
          const lines = (buffer + value).split('\n');
          buffer = lines.pop();
          for (const line of lines) {
            if (!line.trim()) continue;
            const event = JSON.parse(line);
            if (event.event === 'error') throw new Error('朗读失败，可以再试一次');
            if (event.event === 'final') final = true;
            if (event.event !== 'audio') continue;
            const bytes = Uint8Array.from(atob(event.audio), ch => ch.charCodeAt(0));
            chunks.push(bytes);
            schedule(bytes);
          }
        }
      } finally { reader.releaseLock(); }
      if (!active()) return;
      if (!chunks.length || !final) throw new Error('朗读没有完整返回，可以重试');
      complete = true;
      if (!voiceNodes.size) say('朗读完成');
      if (speechCache.size >= 6) speechCache.delete(speechCache.keys().next().value);
      speechCache.set(text, chunks);
    } catch (error) {
      if (active()) { stopSpeech(); say(error?.message ? error : '朗读暂时不可用'); }
    }
  }

  async function play(p, token, full = false, readPassage=false) {
    stopSpeech();
    if (!full && mountedAudio && !mountedAudio.paused) {
      mountedAudio.pause();
      playerState = 'paused';
      renderControls();
      return;
    }
    if(!full && playerState==='paused' && mountedAudio){
      const audio=mountedAudio;
      try{await audio.play();if(audio===mountedAudio)playerState='playing';}
      catch{if(audio===mountedAudio)notice='继续播放失败，请再试一次。';}
      renderControls();return;
    }
    stopNarration();
    const attempt = playAbort = new AbortController();
    playerState = 'waiting';
    renderControls();
    const meta = await loadMeta(p);
    if (attempt.signal.aborted || !isCurrent(token) || playerState !== 'waiting') return;
    if (!meta) {
      playerState = 'idle';
      continuous = false;
      notice = full ? '第 '+(progress().fullIndex+1)+' 段缺旁白，可从离线准备补齐。' : '这一段还没有旁白。';
      renderControls();
      return;
    }
    const cursor = progress();
    const bounds = !full && !readPassage && cursor.mode === 'sentence' && meta.cuts?.length === p.sentences.length + 1
      ? [meta.cuts[cursor.sentence], meta.cuts[cursor.sentence + 1]] : [0, meta.duration];
    const audio = mountedAudio = new Audio();
    audio.preload = 'auto';
    setNarrationRate(audio);
    const start = full ? Math.min(cursor.fullTime || 0, Math.max(0, meta.duration - 0.2)) : bounds[0];
    const finish = () => {
      if (mountedAudio !== audio || !isCurrent(token)) return;
      if (full) {
        cursor.fullIndex = Math.min(cursor.fullIndex + 1, episode.paragraphs.length - 1);
        cursor.fullTime = 0;
        save();
        if (p !== episode.paragraphs.at(-1) && continuous) { void play(episode.paragraphs[cursor.fullIndex], token, true); return; }
      } else if (!readPassage && cursor.loop===true) {
        audio.currentTime = bounds[0];
        audio.play().catch(() => {});
        return;
      }
      continuous = false;
      stopNarration();
      playerState = 'idle';
      renderControls();
    };
    audio.onended = finish;
    try {
      let url=meta.audioUrl || `${api}audio/${meta.id}`;
      if(nativeWeeklyReading){
        // Seek in a complete local Blob. The Android asset handler advertises Range
        // responses but does not seek its underlying input stream to the requested byte.
        const response=await fetch(url,{signal:attempt.signal});
        if(!response.ok)throw Error('无法打开本机录音');
        const data=await response.blob();
        if(attempt.signal.aborted)return;
        if(!data.size || meta.bytes && data.size!==meta.bytes)throw Error('本机录音文件不完整');
        url=blobUrl=URL.createObjectURL(data.slice(0,data.size,'audio/wav'));
      }
      await new Promise((resolve,reject)=>{
        audio.onloadedmetadata=resolve;audio.onerror=reject;
        attempt.signal.addEventListener('abort',()=>reject(Error('已停止')),{once:true});
        audio.src=url;audio.load();
      });
      if(attempt.signal.aborted)return;
      audio.currentTime=start;
      await audio.play();
      if (mountedAudio !== audio || !isCurrent(token)) return;
      playerState = 'playing';
      renderControls();
      let savedAt = audio.currentTime;
      stopTimeTimer = setInterval(() => {
        if (audio.paused) return;
        if (full) {
          cursor.fullTime = audio.currentTime;
          if (audio.currentTime - savedAt >= 2) { savedAt = audio.currentTime; save(); }
        }
        if (audio.currentTime >= bounds[1]) finish();
      }, 33);
    } catch {
      if (mountedAudio !== audio || !isCurrent(token)) return;
      stopNarration();
      playerState = 'idle';
      continuous = false;
      notice = '旁白未能播放，请再试一次。';
      renderControls();
    }
  }

  function renderControls() {
    const read=$('#weekly-read-aloud',app);
    if(read?.dataset.ready==='true')read.textContent=playerState==='playing'?'暂停旁白':playerState==='paused'?'继续播放旁白':'播放本段旁白';
    const play = $('#weekly-play', app), full = $('#weekly-full', app);
    if (play) {
      const paused=playerState !== 'playing'&&!continuous;
      play.innerHTML=glyph(paused?'play':'pause');play.setAttribute('aria-label',continuous?'停止连播':playerState==='paused'?'继续播放':paused?'播放':'暂停');
      play.setAttribute('aria-pressed', String(!paused));
    }
    if(full){let jump=$('#weekly-missing-jump',app);if(jump)jump.remove();if(typeof notice==='string'&&notice.includes('段缺旁白')){jump=document.createElement('button');jump.id='weekly-missing-jump';jump.className='btn-text';jump.textContent='去第 '+(progress().fullIndex+1)+' 段';jump.onclick=()=>change(progress().fullIndex);full.after(jump)}}
    if (full) full.textContent = continuous ? '停止连播 · 第 '+(progress().fullIndex+1)+' 段' : '继续上次 · 第 '+(progress().fullIndex+1)+' 段';
    showStatus('status', notice, () => {
      notice = '配置已保存。';
      renderControls();
    });
  }

  function change(index, sentence = 0) {
    if (!episode.paragraphs[index]) return;
    stopSpeech();
    stopNarration();
    continuous = false;
    playerState = 'idle';
    const pos = progress();
    pos.reveal=false;showTranslation=false;sheetWanted=false;
    if (pos.index !== index) { selected = undefined; showTranslation=false; writingQuote='';
      if(studyingAfterListen){listenMode=true;studyingAfterListen=false;}
    }
    pos.index = index;
    pos.sentence = sentence;
    pos.anchor={block:episode.paragraphs[index].blockIndex,offset:episode.paragraphs[index].blockOffset};
    notice = '';
    save();
    void render().then(()=>{if(alive())window.scrollTo(0,0);});
  }

  function prepareAudio(p, id,regenerate=false,verifyOnly=false) {
    let task = narrationTasks.get(id);
    if (!task) {
      const input={...p,accent:accent(),voice:voice(),regenerate,verifyOnly};
      task = (nativeWeeklyReading ? nativeWeeklyNarration(input) : request('narration', post(input))).then(meta => {
        metadata.set(id, meta);
        return meta;
      }).finally(() => narrationTasks.delete(id));
      narrationTasks.set(id, task);
    }
    return task;
  }


  const inspect = async id => {
    let file;
    if (nativeWeeklyReading) file=await inspectWeeklyAudio(id);
    else {
      try { file={status:'ready',meta:await request('meta/'+id)}; }
      catch(e){if(e.status!==404)throw e;file={status:'missing'};}
    }
    if(file.meta) metadata.set(id,file.meta);else metadata.delete(id);
    return file;
  };
  const offline=offlinePanel({app,episode,articleId:key,pos:progress(),focus:state.focus,accent,voice,blind:()=>listenMode&&!progress().reveal,save,inspect,generate:prepareAudio,
    analyse:async p=>{const id=await weeklyHash(p.text),a=await analyseOnce(p,id,true);await previewFor(key,p,id);return a;},
    pricing:pricing,
    native:nativeWeeklyReading,alive,signal:lifetime.signal,back:()=>void render(),jump:(i,audio)=>{reading=false;listenMode=audio;progress().reveal=true;progress().mode=audio?'sentence':'paragraph';change(i);window.scrollTo(0,0);}});
  async function pricing(){
    if(!nativeWeeklyReading)return request('pricing-models').catch(()=>({}));
    const {region,model,textModel}=await weeklyConfig();return {region,model,textModel,asr:'seed-streaming'};
  }
  const analyseOnce=analysisFor;
  const autoJob=()=>autoEnabled()?preparationFor(key):null;
  const audioWait=()=>{const j=autoJob();return !j||j.accent!==accent()||j.voice!==voice()?'本段暂无旁白，可在「更多 → 准备文章」准备。':j.audioError?'旁白已暂停：'+j.audioError:navigator.onLine===false?'联网后准备旁白。':'旁白正在准备，原文可先读。';};
  function visibleIndex(){
    const scroller=$('.weekly-reader-scroll',app);
    if(reading && scroller){const el=[...scroller.querySelectorAll('[data-study-index]')].find(p=>p.getBoundingClientRect().bottom>scroller.getBoundingClientRect().top);if(el)return +el.dataset.studyIndex;}
    return posState.index;
  }
  function switchMode(mode){
    const index=visibleIndex();reading=mode==='read';listenMode=mode==='listen';studyingAfterListen=false;
    fullReaderReturn=null;writingQuote='';returnDraft=false;speedOpen=false;
    delete posState.readerAnchor;change(index);window.scrollTo(0,0);
  }
  function prepareArticle(){
    version++;stopRetell();resetChrome();stopSpeech();stopNarration();playerState='idle';continuous=false;
    refreshLesson=()=>{};void offline.open();
  }
  function locationLabel(i){return `${i+1} / ${episode.paragraphs.length} 段`;}
  const sendExplanation=body=>nativeWeeklyReading?nativeWeeklyExplanation(body):request('explanation',post(body));
  function explainHeading({el,quote,start}){
    const sentence=el.textContent;
    // A heading isn't one of the practice paragraphs. Keep its own quote, offsets
    // and history without creating a fake paragraph or moving the reading cursor.
    const id=JSON.stringify(['heading',key,el.dataset.selectionHeading,sentence,start,quote]);
    openSheet('讲解与追问',`<p class="weekly-reader-en" lang="en">${esc(quote)}</p><div class="weekly-detail"></div>`,body=>{
      const panel=body.querySelector('.weekly-detail');
      mountExplanation(panel,{id,quote,sentence,context:{paragraph:[sentence],sentenceIndex:0,offset:start},
        records:posState.headingExplanations??={},views:explanationViews,save,busy:explanationTasks,embedded:true,send:sendExplanation,
        showError:e=>{panel.querySelector('#weekly-detail-status').textContent=e?.message||String(e);}});
    });
  }
  function bindReadingSelection(root,selector,options){
    bindSelection(root,`${selector},[data-selection-heading]`,{...options,signal:selectionAbort.signal,action:(tab,x)=>{
      if(x.el.hasAttribute('data-selection-heading'))explainHeading(x);else options.action(tab,x);
    }});
  }
  function modeHeader(){
    return `<header class="reader-heading"><h1 data-selection-heading="title">${esc(episode.title)}</h1><div class="reader-locator"><span id="reader-location">${locationLabel(posState.index)}</span><span id="reader-section">${esc(current().section)}</span><button class="reader-control" id="reader-contents" aria-haspopup="dialog">目录</button></div></header>`;
  }
  function bindModes(extra=[]){
    routeNavigation('read/');
    const mode=reading?'read':listenMode?'listen':'paragraph', slot=$('.reading-nav-title');
    slot.innerHTML='<select aria-label="当前阅读模式" class="reader-mode-select">'+Object.entries(methods).map(([v,[name]])=>`<option value="${v}" ${mode===v?'selected':''}>${name}</option>`).join('')+'</select>';
    $('select',slot).onchange=e=>switchMode(e.target.value);
    const more=$('#reader-options');more.hidden=false;
    more.onclick=()=>{
      const j=autoJob();
      const interrupted=j&&(j.textError||j.audioError||Object.values(j.text).includes('partial'));
      const actions=[...extra,...(interrupted?[['继续自动准备',()=>{retryPreparation(key);void render();}]]:[]),['准备文章',prepareArticle],['本篇学过',reviewArticle],['阅读偏好',()=>openReadingPreferences(posState,()=>{
        if(!alive())return;
        stopSpeech();stopNarration();continuous=false;playerState='idle';notice='';syncNarrator();void render();
      })]];
      openSheet('文章工具',(interrupted?`<p class="weekly-note">${esc([j.textError,j.audioError].filter(Boolean).join('；')||'部分词卡或译文需要补齐。')}</p>`:'')+actions.map(([name],i)=>`<button class="account-row" data-act="${i}"><b>${esc(name)}</b><span>›</span></button>`).join(''),body=>{
        body.querySelectorAll('[data-act]').forEach(b=>b.onclick=()=>{closeSheet();actions[+b.dataset.act][1]();});
      });
    };
    $('#reader-contents',app).onclick=()=>{
      const current=visibleIndex();
      openSheet('目录',sections.map(s=>`<details class="reader-toc" ${current>=s.i&&current<s.end?'open':''}><summary>${esc(s.label)}</summary>${episode.paragraphs.slice(s.i,s.end).map((p,n)=>`<button data-jump="${s.i+n}" ${s.i+n===current?'aria-current="location"':''}><b>第 ${s.i+n+1} 段</b>${listenMode?'':'<span>'+esc(p.text.slice(0,60))+'</span>'}</button>`).join('')}</details>`).join(''),body=>{
        body.querySelector('[aria-current]')?.scrollIntoView({block:'nearest'});
        body.querySelectorAll('[data-jump]').forEach(b=>b.onclick=()=>{closeSheet();const i=Number(b.dataset.jump);
          if(reading)app.querySelector(`[data-study-index="${i}"]`)?.scrollIntoView({block:'start'});
          else {change(i);window.scrollTo(0,0);}
        });
      });
    };
  }

  async function renderReader(token) {
    const blocks = episode.reader?.blocks || episode.paragraphs.flatMap((p, i) => {
      const label = p.sectionNumber ? `${p.sectionNumber}. ${p.section}` : p.section;
      const paragraph = { kind: 'paragraph', text: p.text, translation: p.translation };
      return label && p.section !== episode.paragraphs[i - 1]?.section
        ? [{ kind: 'heading', text: label, chapter: true }, paragraph] : [paragraph];
    });
    const titleTranslation = episode.reader?.titleTranslation;
    const ids=await Promise.all(episode.paragraphs.map(p=>weeklyHash(p.text)));
    const analyses=await readAnalyses(ids);if(!isCurrent(token))return;
    const parts=new Map();
    const slices=episode.paragraphs.map(p=>p.pieces||[{blockIndex:p.blockIndex,text:p.text,offset:0,sentence:0,count:p.sentences.length}]);
    slices.forEach((pieces,j)=>pieces.forEach((part,k)=>{
      if(!parts.has(part.blockIndex))parts.set(part.blockIndex,[]);
      parts.get(part.blockIndex).push([j,k]);
    }));
    const paint=(j,k,a)=>{
      const p=episode.paragraphs[j],piece=slices[j][k];
      const words=[...(a?.terms||[]),...(state.focus[ids[j]]?.phrases||p.focus?.phrases||[]),...learned(ids[j],p.text)];
      const local=items=>items.map(x=>({...x,start:(x.start??termOffset(p.text,x.quote))-piece.offset}))
        .filter(x=>x.start>=0&&piece.text.slice(x.start,x.start+x.quote.length)===x.quote);
      return highlighted(piece.text,local(words),local(pins(ids[j])));
    };
    const translated=(a,j,k)=>{const s=slices[j][k];return a.translations.slice(s.sentence,s.sentence+s.count).join('');};
    const passage = (text, translation) => [
      text ? `<p lang="en" class="weekly-reader-en">${esc(text)}</p>` : '',
      translation ? `<p lang="zh-CN" class="weekly-reader-zh" ${showTranslation?'':'hidden'}>${esc(translation)}</p>` : '',
    ].join('');
    app.innerHTML = `<article class="view weekly-reading weekly-reader">
      ${modeHeader()}
      ${selectionTools}<div class="weekly-reader-scroll" tabindex="0" role="region" aria-label="文章正文">
      ${titleTranslation ? `<p lang="zh-CN">${esc(titleTranslation)}</p>` : ''}
      <div class="weekly-reader-body"><div data-media-block="-1">${original?.after(-1)||''}</div>${blocks.map((block, i) => {
        if (block.kind === 'heading') {
          const tag = block.chapter ? 'h2' : 'h3';
          return `<${tag} class="weekly-reader-heading" id="weekly-reader-heading-${i}">
            ${block.text ? `<span lang="en" data-selection-heading="${i}">${esc(block.text)}</span>` : ''}
            ${block.translation ? `<span lang="zh-CN">${esc(block.translation)}</span>` : ''}
          </${tag}>`;
        }
        if (block.kind === 'formula') return `<p class="weekly-reader-formula">${esc(block.text)}</p>`;
        const indexes=parts.get(i)||[];
        if(indexes.length) return '<div class="weekly-reader-pair">'+indexes.map(([j,k])=>{
          const a=analyses[j],part=slices[j][k];
          return `<p lang="en" class="weekly-reader-en" data-study-index="${j}" data-piece="${k}" data-offset="${part.offset}">${paint(j,k,a)}</p>`+
            (!block.translation ? a?passage('',translated(a,j,k)):`<p class="weekly-reader-zh" data-await-translation="${j}" data-piece="${k}" ${showTranslation?'':'hidden'}></p>`+
            (!autoJob()&&k===slices[j].length-1?`<button data-full-translate="${j}" class="btn-text" ${showTranslation?'':'hidden'}>翻译本段</button>`:''):'');
        }).join('')+passage('',block.translation)+'</div>';
        return `<div class="weekly-reader-pair">${passage(block.text, block.translation)}</div>`;
      }).map((html,i)=>html+(original?`<div data-media-block="${i}">${original.after(i)}</div>`:'')).join('')}</div>
      </div>
    </article>`;
    const reader = $('.weekly-reader', app);
    function updateTranslation(j,a){
      reader.querySelectorAll(`[data-await-translation="${j}"]`).forEach(el=>el.textContent=translated(a,j,+el.dataset.piece));
      reader.querySelector(`[data-full-translate="${j}"]`)?.remove();
    }
    window.addEventListener('reading-prepared',async({detail:d})=>{
      if(d.id!==key||d.kind!=='analysis'||d.index==null)return;
      const a=await readAnalysis(ids[d.index]);if(!isCurrent(token)||!a)return;
      updateTranslation(d.index,a);
      if(!getSelection()?.toString())reader.querySelectorAll(`[data-study-index="${d.index}"]`).forEach(el=>{el.innerHTML=paint(d.index,+el.dataset.piece,a);});
    },{signal:selectionAbort.signal});
    function lookup(j,quote,start,tab='meaning'){
      selectedAt=start;
      fullReaderReturn={top:$('.weekly-reader-scroll',reader).scrollTop};
      const pos=progress();fullReaderReturn.index=pos.index;pos.index=j;pos.sentence=0;pos.mode='paragraph';pos.reveal=true;reading=false;
      selected=quote;
      if(tab==='meaning')remember(ids[j],quote,'',start);
      save();
      sheetWanted=true;sheetTab=tab;void render();
    }
    const openWord=e=>{
      const mark=e.target.closest('[data-phrase]');if(!mark||getSelection()?.toString().trim())return;
      const j=Number(mark.closest('[data-study-index]').dataset.studyIndex);
      lookup(j,mark.textContent,+mark.dataset.start+(+mark.closest('[data-study-index]').dataset.offset),isWeeklyPhrase(episode.paragraphs[j].text,mark.textContent)?'meaning':'detail');
    };
    bindReadingSelection(reader,'[data-study-index]',{pinned:x=>pinned(ids[+x.el.dataset.studyIndex],x.quote,x.start+(+x.el.dataset.offset)),action:(tab,x)=>{
      const j=x?+x.el.dataset.studyIndex:(+[...reader.querySelectorAll('[data-study-index]')].find(el=>el.getBoundingClientRect().bottom>scroller.getBoundingClientRect().top)?.dataset.studyIndex||0);
      const start=x?x.start+(+x.el.dataset.offset):0;
      if(tab==='pin'){
        if(togglePin(ids[j],x.quote,start)){
          const top=scroller.scrollTop;void render().then(()=>{const s=$('.weekly-reader-scroll',app);if(s)s.scrollTop=top;});
        }
      }else lookup(j,x?.quote||episode.paragraphs[j].text,start,tab);
    }});
    const toggleTranslation=()=>{showTranslation=!showTranslation;reader.querySelectorAll('.weekly-reader-zh,[data-full-translate]').forEach(el=>el.hidden=!showTranslation);bindReaderChrome();};
    reader.querySelectorAll('[data-full-translate]').forEach(b=>b.onclick=async()=>{
      const j=+b.dataset.fullTranslate;b.disabled=true;b.textContent='翻译中…';
      try{const result=await analyseOnce(episode.paragraphs[j],ids[j]);updateTranslation(j,result);}
      catch(err){b.disabled=false;b.textContent='重试翻译';toast(err.message||'翻译未完成');}
    });
    bindMarkActivation(reader,openWord,selectionAbort.signal);
    const scroller = $('.weekly-reader-scroll', reader);
    reader.style.setProperty('--weekly-reader-top', `${$('#topbar')?.offsetHeight || 0}px`);
    reader.style.setProperty('--weekly-reader-bottom', `${$('#tabbar')?.offsetHeight || 0}px`);
    const anchor=posState.readerAnchor;
    const resolve=(a)=>episode.paragraphs.findIndex(x=>x.blockIndex===a?.block&&x.blockOffset===a?.offset);
    const j=anchor?.from===posState.index?resolve(anchor):posState.index;
    reader.querySelector('[data-study-index="'+(j>=0?j:posState.index)+'"]')?.scrollIntoView({block:'start'});
    const loc=$('#reader-location',reader);
    loc.textContent=locationLabel(j>=0?j:posState.index);
    const sectionLabel=$('#reader-section',reader);sectionLabel.textContent=episode.paragraphs[j>=0?j:posState.index].section;
    scroller.onscroll=()=>{const i=visibleIndex(),x=episode.paragraphs[i];if(x){onReadingPosition(key,i);loc.textContent=locationLabel(i);sectionLabel.textContent=x.section;posState.readerAnchor={from:posState.index,block:x.blockIndex,offset:x.blockOffset};save();}};
    function bindReaderChrome(){bindModes([[showTranslation?'隐藏译文':'显示译文',toggleTranslation],['讲解当前段',()=>{const i=visibleIndex();lookup(i,episode.paragraphs[i].text,0,'detail');}]]);}
    bindReaderChrome();
  }

  async function render() {
    stopRetell();
    selectionAbort?.abort();selectionAbort=new AbortController();
    const token = ++version;
    $('#reader-options').hidden=true;
    if (reading) { await renderReader(token); return; }
    const p = current(), pos = progress();
    if (!p) return;
    const id = await weeklyHash(p.text);
    onReadingPosition(key,pos.index);
    const audioId=await narrationId(p.text,accent(),voice());
    let [meta,analysis]=await Promise.all([loadMeta(p,audioId),readAnalysis(id)]);
    let clips=analysis?await studyClips(id,analysis):[];
    const wordAudio=(text,status)=>navigator.onLine===false
      ?studySpeak(text,clips.find(c=>c.text===text),status):speak(text,status);
    if (!isCurrent(token)) return;
    pos.sentence = Math.min(Math.max(0, pos.sentence), p.sentences.length - 1);
    let focus = cleanWeeklyFocus(state.focus[id] ?? p.focus, p.text);
    const mergedFocus=f=>[...(analysis?.terms||[]),...learned(id,p.text),...f.phrases].map(x=>({...x,start:x.start??termOffset(p.text,x.quote),meaning:confirmedMeaning(state.explanations,termKey(id,p.text,x.quote,x.start),x.meaning||state.lessons[termKey(id,p.text,x.quote,x.start)]?.meaning||f.phrases.find(y=>y.quote===x.quote)?.meaning)})).filter((x,i,a)=>a.findIndex(y=>y.quote===x.quote&&y.start===x.start)===i);
    focus.phrases=mergedFocus(focus);
    const exampleKey=writingQuote?lessonKey(writingQuote):'';
    const draft = (exampleKey?pos.examples[exampleKey]:pos.drafts[id]) ?? '';
    const sentenceEnabled = !p.fragment&&meta?.cuts?.length === p.sentences.length + 1;
    if (!sentenceEnabled) pos.mode = 'paragraph';
    const single=listenMode && pos.mode==='sentence';
    const understood=single?(pos.sentenceUnderstood??={}):pos.understood, understoodKey=single?id+':'+pos.sentence:id;
    if(single)focus.phrases=focus.phrases.filter(x=>termOffset(p.sentences[pos.sentence],x.quote)>=0);
    const paragraph = single ? p.sentences[pos.sentence] : p.text;
    const translations=analysis?.translations || state.focus[id]?.translations;
    const supplied=episode.reader?.blocks[p.blockIndex]?.translation;
    const translation=single?translations?.[pos.sentence]:(supplied||translations?.join(' '));
    const last=pos.index===episode.paragraphs.length-1 && (!single||pos.sentence===p.sentences.length-1);
    const listWords=()=>focus.phrases.map((v,i)=>`<button type="button" data-word="${i}"><b lang="en">${esc(v.quote)}</b><span>${esc(v.meaning)}</span><i aria-hidden="true">›</i></button>`).join('');
    app.innerHTML = `<article class="view weekly-reading reader-workspace">
      ${modeHeader()}
      ${original?.missing?'<button class="btn-text" id="weekly-redownload" '+(downloadingOriginals(key)?'hidden':'')+'>补下载原文媒体（'+original.missing+'）</button>':''}
      <section class="weekly-practice">
        <div class="reader-listen" ${listenMode?'':'hidden'}>
        <section class="prelisten" aria-label="听前生词" hidden><div class="prelisten-head"><strong>听前生词</strong></div><div id="weekly-preview-list"></div><small id="weekly-preview-status" role="status"></small></section>
        <div class="weekly-position"><span>${single?`第 ${pos.sentence+1} / ${p.sentences.length} 句`:'整段精听'}</span><span>${understood[understoodKey]?'✓ 已听懂':''}</span></div>
        <div class="weekly-actions reader-player">
          <button type="button" id="weekly-play" class="btn btn-pri" ${meta ? '' : 'hidden'}>播放</button>
          <small id="weekly-audio-wait" role="status" ${meta?'hidden':''}>${esc(audioWait())}</small>
          <button type="button" id="weekly-mode" ${sentenceEnabled ? '' : 'disabled'}>${single?'整段':'单句'}</button>
        </div>
        <details class="play-settings" id="weekly-play-options" ${playOptionsOpen?'open':''}><summary>播放选项</summary><div class="reader-repeat-row">
          <div class="reader-repeat" role="group" aria-label="播放方式"><button type="button" id="weekly-once" aria-pressed="${pos.loop!==true}">播放一次</button><button type="button" id="weekly-loop" aria-pressed="${pos.loop===true}">循环${single?'本句':'本段'}</button></div>
          <button type="button" id="weekly-replay" class="btn-text" ${meta?'':'hidden'}>重听${single?'本句':'本段'}</button></div>
        <button type="button" class="reader-control" id="weekly-speed" aria-controls="weekly-speed-panel" aria-expanded="${speedOpen}" aria-label="旁白倍速 ${rateLabel()}">倍速 ${rateLabel()}</button>
        <div class="weekly-speed-panel" id="weekly-speed-panel" ${speedOpen ? '' : 'hidden'}>
          <div class="weekly-speed-heading">
            <label for="weekly-speed-slider">旁白倍速</label>
            <output id="weekly-speed-value" for="weekly-speed-slider" aria-hidden="true">${rateLabel()}</output>
          </div>
          <div class="weekly-speed-scale">
            <input type="range" id="weekly-speed-slider" min="0.5" max="2" step="0.05" value="${rate}" aria-valuetext="${rateLabel()}">
            <div class="weekly-speed-ticks" aria-hidden="true">
              <span>0.5×</span><span>0.75×</span><span class="weekly-speed-normal">1×</span><span>1.25×</span><span>1.5×</span><span>1.75×</span><span>2×</span>
            </div>
          </div>
        </div></details>
        </div><p id="weekly-status" class="weekly-note" role="status"></p>
        <details id="weekly-transcript" ${!listenMode||pos.reveal ? 'open' : ''}>
          <summary ${listenMode?'':'hidden'}>${pos.reveal?'收起原文':'揭晓原文'}</summary>
          <p class="weekly-text" lang="en" id="weekly-passage">${highlighted(paragraph, focus.phrases)}</p>
          ${listenMode?'<button class="btn btn-ghost" id="weekly-study-words">学习本段词句 →</button>':''}
          <div data-media-index="${pos.index}">${original?.at(pos.index)||''}</div>
          <p class="weekly-reader-zh" id="weekly-translation" lang="zh-CN" ${showTranslation?'':'hidden'}>${esc(translation||'')}</p>
          ${listenMode?'<button class="reader-control" popovertarget="paragraph-menu">本段工具</button>':''}
          ${single&&supplied?`<details><summary>看整段译文</summary><p lang="zh-CN" class="weekly-reader-zh">${esc(supplied)}</p></details>`:''}
          ${selectionTools}
          <section class="reader-words" ${pins(id).length?'':'hidden'}><h2>我的重点</h2>${pins(id).map((x,i)=>`<button class="btn-text" data-personal="${i}">${esc(x.quote)}</button>`).join('')}</section>
          <p id="weekly-focus-status" role="status"></p>
          <section class="reader-words" ${focus.phrases.length?'':'hidden'}><h2>${single?'本句':'本段'}重点</h2><div id="weekly-words">${listWords()}</div></section>
        </details>
        <dialog id="weekly-lesson" class="weekly-lesson word-drawer" aria-label="词组学习"></dialog>
        <div popover id="paragraph-menu" class="passage-menu" aria-label="本段工具">
          ${listenMode?'':'<button id="weekly-read-aloud" data-ready="'+Boolean(meta)+'">听本段</button>'}
          <button id="weekly-translate" aria-expanded="${showTranslation}">${showTranslation?'隐藏译文':'查看译文'}</button>
          <button id="weekly-explain">讲解本段</button>
          <button id="weekly-write">复述练习</button>
          <small>长按原文可查词或标重点</small>
        </div>
        <div class="weekly-pages reader-dock">
          <button type="button" id="weekly-prev" class="reader-control" ${pos.index > 0 || single && pos.sentence > 0 ? '' : 'disabled'}>‹ 上一${single ? '句' : '段'}</button>
          ${listenMode?'':'<button class="reader-control" popovertarget="paragraph-menu">本段工具</button>'}
          <button type="button" id="weekly-understood" class="btn-text" ${listenMode?'':'hidden'}>${understood[understoodKey] ? '取消标记' : single?'听懂这句':'标记听懂本段'}</button>
          <button type="button" id="weekly-next" class="btn btn-pri">${last?(pos.completedAt?'回看本篇词组':'完成本次学习'):studyingAfterListen?'盲听下一段 ›':'下一'+(single?'句':'段')+' ›'}</button>
        </div>
      </section>
      <details class="weekly-output" id="weekly-output" ${!listenMode&&(returnDraft||writingQuote)?'open':'hidden'}><summary>${writingQuote?'用词组造句':'用自己的话复述'}</summary>
        <label id="weekly-writing-label" for="weekly-sentence">${writingQuote?esc(writingQuote):'工作英语 · 观点复述'}</label>
        <button type="button" data-dictate class="btn btn-pri" aria-pressed="false">开始说</button><p data-voice-status role="status" class="weekly-note"></p>
        <textarea id="weekly-sentence" rows="3" maxlength="500" placeholder="转写后可修改，也可以直接打字">${esc(draft)}</textarea>
        <div class="weekly-actions"><button type="button" id="weekly-speak" class="btn-text" ${draft.trim() ? '' : 'disabled'}>听我的句子</button>
        ${writingQuote?'<button type="button" class="btn-text" id="weekly-retell">返回本段复述</button>':''}
        <button type="button" id="weekly-voice-stop" class="btn-text">停止</button></div>
        <div data-work></div><p id="weekly-voice-status" class="weekly-note" role="status"></p>
      </details>
      <details class="book-playback" ${listenMode?'':'hidden'}><summary>整篇连播</summary><div class="weekly-footer">
        <button type="button" id="weekly-full" class="btn-text">连续播放</button><button class="btn-text" id="weekly-from">从本段开始</button><button class="btn-text" id="weekly-restart">整篇重播</button>
      </div></details>
    </article>`;
    renderControls();
    returnDraft=false;
    const on = (name, handler, event = 'click') => $(`#weekly-${name}`, app)?.addEventListener(event, handler);
    const updatePreview=async()=>{
      if(!listenMode)return;
      const terms=await cachedPreview(key,previewKey(id,listeningProfile(appState.profile)));
      if(!isCurrent(token)||!terms?.length)return;
      const list=$('#weekly-preview-list',app);list.closest('section').hidden=false;
      list.innerHTML=terms.map((v,i)=>'<div class="prelisten-term"><div><b lang="en">'+esc(v.quote)+'</b> <small lang="en">'+esc(v.ipa)+'</small><p>'+esc(v.meaning)+'</p></div><button class="btn-text" aria-label="'+esc('听 '+v.quote+' 的发音')+'" data-preview-sound="'+i+'">'+glyph('voice')+'</button></div>').join('');
      list.querySelectorAll('[data-preview-sound]').forEach(b=>b.onclick=()=>void wordAudio(terms[+b.dataset.previewSound].quote,'preview-status'));
    };
    void updatePreview();
    bindModes();
    on('redownload',async e=>{const b=e.currentTarget;b.disabled=true;
      try{const res=await startOriginalDownload(article,m=>b.textContent=m);if(res.errors.length)toast(res.errors[0]);}
      catch(err){toast(err.message);b.disabled=false;}});
    $('#paragraph-menu',app).addEventListener('click',e=>{if(e.target.closest('button'))e.currentTarget.hidePopover();},true);
    on('write',()=>{const panel=$('#weekly-output',app);panel.hidden=false;panel.open=true;panel.scrollIntoView({block:'start'});$('#weekly-sentence',app)?.focus({preventScroll:true});});
    on('explain',()=>usePhrase(paragraph,null,base,'detail'));
    on('replay',()=>{stopNarration();continuous=false;playerState='idle';void play(p,token);});
    on('retell',()=>{writingQuote='';returnDraft=true;void render();});
    on('read-aloud',()=>{if(meta)void play(p,token,false,true);else switchMode('listen');});
    on('translate',async e=>{
      const b=e.currentTarget, target=$('#weekly-translation',app);
      if(!target.textContent){
        b.disabled=true;b.textContent='翻译中…';
        try{
          const result=await analyseOnce(p,id,true);
          if(!isCurrent(token))return;
          showTranslation=true;await render();return;
        }catch(err){showStatus('focus-status',err);return;}
        finally{b.disabled=false;b.textContent=showTranslation?'隐藏译文':'查看译文';}
      }
      target.hidden=!target.hidden;showTranslation=!target.hidden;b.setAttribute('aria-expanded',String(showTranslation));b.textContent=showTranslation?'隐藏译文':'查看译文';
    });
    const base=single?p.sentences.slice(0,pos.sentence).reduce((a,s)=>a+s.length+1,0):0;
    bindReadingSelection(app,'#weekly-passage',{pinned:x=>pinned(id,x.quote,base+x.start),action:(tab,x)=>{
      if(tab==='pin'){if(togglePin(id,x.quote,base+x.start))void render();return;}
      usePhrase(x?.quote||paragraph,null,base+(x?.start||0),tab);
    }});
    app.querySelectorAll('[data-personal]').forEach(b=>b.onclick=()=>{
      const x=pins(id)[+b.dataset.personal];usePhrase(x.quote,b,x.start,isWeeklyPhrase(p.text,x.quote)?'meaning':'detail');
    });
    on('words',e=>{const b=e.target.closest('[data-word]');if(b)usePhrase(focus.phrases[+b.dataset.word].quote,b,focus.phrases[+b.dataset.word].start);});
    on('play-options',e=>{if(isCurrent(token))playOptionsOpen=e.target.open;},'toggle');
    on('prev', () => single && pos.sentence > 0 ? change(pos.index, pos.sentence - 1) :
      change(pos.index - 1, single ? (episode.paragraphs[pos.index - 1]?.sentences.length || 1) - 1 : 0));
    on('next', () => {if(last){if(!pos.completedAt){pos.completedAt=Date.now();if(!save()){delete pos.completedAt;return;}toast('阅读完成');void render().then(reviewArticle);}else void reviewArticle();return;}
      if(single&&pos.sentence+1<p.sentences.length)change(pos.index,pos.sentence+1);else change(pos.index+1);});
    on('mode', () => {
      pos.mode = pos.mode === 'sentence' ? 'paragraph' : 'sentence';
      change(pos.index, pos.sentence);
    });
    on('understood', () => { understood[understoodKey] = !understood[understoodKey]; save(); stopNarration(); playerState = 'idle'; continuous = false; void render(); });
    on('transcript', e => { if(listenMode&&isCurrent(token)){pos.reveal = e.target.open;e.target.querySelector('summary').textContent=pos.reveal?'收起原文':'揭晓原文';save();} }, 'toggle');
    on('study-words',()=>{stopNarration();stopSpeech();continuous=false;playerState='idle';listenMode=false;reading=false;studyingAfterListen=true;notice='';void render();});
    for(const [id,loop] of [['once',false],['loop',true]])on(id,()=>{
      pos.loop=loop;save();
      $('#weekly-once',app).setAttribute('aria-pressed',String(!loop));
      $('#weekly-loop',app).setAttribute('aria-pressed',String(loop));
    });
    on('speed', e => {
      speedOpen = !speedOpen;
      $('#weekly-speed-panel', app).hidden = !speedOpen;
      e.currentTarget.setAttribute('aria-expanded', String(speedOpen));
    });
    on('speed-slider', e => {
      rate = Number(e.target.value);
      state.rate = rate;
      e.target.setAttribute('aria-valuetext', rateLabel());
      $('#weekly-speed-value', app).value = rateLabel();
      const button = $('#weekly-speed', app);
      button.textContent = '倍速 '+rateLabel();
      button.setAttribute('aria-label', `旁白倍速 ${rateLabel()}`);
      if (mountedAudio) setNarrationRate(mountedAudio);
    }, 'input');
    on('speed-slider', save, 'change');
    on('play', () => {
      if(continuous){if(mountedAudio)pos.fullTime=mountedAudio.currentTime;stopNarration();continuous=false;playerState='idle';save();renderControls();return}
      void play(p, token);
    });
    for(const [n,i] of [['from',pos.index],['restart',0]])on(n,()=>{pos.fullIndex=i;pos.fullTime=0;continuous=true;save();void play(episode.paragraphs[i],token,true)});
    on('full', () => {
      if (continuous) { stopNarration(); continuous = false; playerState = 'idle'; save(); renderControls(); return; }
      pos.fullIndex??=pos.index;
      continuous = true;
      void play(episode.paragraphs[pos.fullIndex] || p, token, true);
    });
    function offsetFor(q){return selected===q&&Number.isInteger(selectedAt)&&p.text.slice(selectedAt,selectedAt+q.length)===q?selectedAt:termOffset(p.text,q)}
    function selectedSentence(q){const i=offsetFor(q);let start=0;for(const s of p.sentences){if(i>=start&&i<start+s.length)return s;start+=s.length+1}return p.sentences.find(s=>s.includes(q))}
    function lessonKey(quote) { return termKey(id,p.text,quote,offsetFor(quote)); }
    function startLesson(quote) {
      const lessonId = lessonKey(quote);
      const sentence = selectedSentence(quote);
      if (!sentence || !isWeeklyPhrase(p.text,quote) || lessonRequests.get(lessonId)?.pending) return;
      if(navigator.onLine===false){showLesson();return;}
      lessonRequests.set(lessonId, { pending: true });
      pendingLessons++;
      const body = { quote, sentence };
      void (nativeWeeklyReading ? nativeWeeklyLesson(body) : request('lesson', post(body)))
        .then(lesson => {
          state.lessons[lessonId] = lesson;
          lessonRequests.delete(lessonId);
          save();
        }, error => lessonRequests.set(lessonId, { error: error?.message ? error : '生成词组练习失败，请重试。' }))
        .finally(() => { pendingLessons--; if (alive()) refreshLesson(); });
      refreshLesson();
    }
    function showLesson() {
      if (!isCurrent(token)||!sheetWanted) return;
      const panel = $('#weekly-lesson', app);
      if (!selected || !p.text.includes(selected)) { panel.close(); return; }
      const quote = selected, lessonId = lessonKey(quote);
      const prior=state.lessons[lessonId];
      const card=analysis?.terms.find(v=>v.quote===quote);
      let lesson=prior;
      if(card){
        const j=p.sentences.findIndex(s=>termOffset(s,quote)>=0),source=p.sentences[j]||p.text;
        const ei=termOffset(card.example,quote,true),si=termOffset(source,quote);
        lesson={meaning:card.meaning,example:card.example,before:card.example.slice(0,ei),after:card.example.slice(ei+quote.length),
          practiceGap:prior?.practiceGap || {before:source.slice(0,si),after:source.slice(si+quote.length)},
          cue:prior?.cue || analysis.translations[j],prompt:prior?.prompt,usage:prior?.usage,chunks:prior?.chunks};
      }
      const sourceSentence=selectedSentence(quote);const at=sourceSentence?.indexOf(quote)??-1;
      const reliable=at>=0&&sourceSentence.indexOf(quote,at+quote.length)<0;
      if(sheetTab==='practice'&&!reliable)lesson=null;
      if(sheetTab==='practice'&&reliable)lesson={example:'',before:'',after:'',...lesson,practiceGap:{before:sourceSentence.slice(0,at),after:sourceSentence.slice(at+quote.length)}};
      const pending = lessonRequests.get(lessonId);
      const meaning = confirmedMeaning(state.explanations,lessonId,lesson?.meaning || focus.phrases.find(x => x.quote === quote)?.meaning);
      const pattern=focus.phrases.find(x=>x.quote===quote)?.pattern;
      const practice = {hinted:!!explanationViews.get('hint:'+lessonId)};
      const tab=sheetTab;
      panel.dataset.tab=tab;
      panel.innerHTML = `
        <header class="drawer-head"><button type="button" class="drawer-grip" aria-label="切换半屏或全屏"><i></i></button>
        <div class="weekly-lesson-header"><strong id="weekly-lesson-title" lang="en">${tab==='practice'?'请还原原文中的词组':esc(quote)}</strong>
        <button ${tab==='practice'||!isWeeklyPhrase(p.text,quote)||p.sentences.includes(quote)?'hidden':''} class="reader-icon" id="weekly-term-audio" aria-label="朗读词组">${glyph('voice')}</button>
        <button ${tab==='practice'?'hidden':''} class="reader-icon" id="weekly-copy" aria-label="复制词组">${glyph('copy')}</button>
        <button type="button" class="reader-icon" id="weekly-lesson-close" aria-label="关闭词组学习">${glyph('close')}</button></div>
        ${meaning&&tab!=='practice'?`<p class="drawer-gloss">${esc(meaning)}</p>`:''}
        ${tab==='meaning'&&pattern?`<p class="weekly-note">可迁移用法：${esc(pattern)}</p>`:''}
        <nav class="reader-modes drawer-tabs" aria-label="词组学习内容">${[['meaning','释义'],['detail','讲解与追问'],['practice','练习']].filter(([v])=>v==='detail'||isWeeklyPhrase(p.text,quote)).map(([v,t])=>`<button data-tab="${v}" aria-pressed="${v===tab}">${t}</button>`).join('')}</nav></header>
        <div class="drawer-scroll"><div id="weekly-lesson-notes" ${tab!=='meaning' ? 'hidden' : ''}>
        ${card?`<p lang="en" class="weekly-note">${esc(card.ipa)}</p>`:''}
        ${lesson ? `
          ${lesson.chunks?.length?`<section class="detail-block"><h4>理解结构</h4><ul class="detail-parts">${lesson.chunks.map(v=>`<li><b lang="en">${esc(v.part)}</b><span>${esc(v.gloss)}</span></li>`).join('')}</ul></section>`:''}
          ${lesson.usage?`<section class="detail-block weekly-detail-text"><h4>值得记住</h4>${prose(lesson.usage)}</section>`:''}
          <section class="detail-block weekly-detail-text"><h4>例句</h4>
          <p class="weekly-example" lang="en">${esc(lesson.before)}<strong>${esc(lesson.example.slice(lesson.before.length, lesson.example.length - lesson.after.length))}</strong>${esc(lesson.after)}</p>
          ${card?`<p lang="zh-CN">${esc(card.exampleZh)}</p>`:''}
          </section>
          <div class="weekly-actions"><button type="button" id="weekly-example" class="btn-text">听例句</button>
          <button type="button" id="weekly-lesson-stop" class="btn-text" hidden>停止朗读</button>
          </div>
          <p id="weekly-lesson-voice" class="weekly-note" role="status"></p>
          </div>
          <form id="weekly-recall" class="weekly-recall" ${tab==='practice' ? '' : 'hidden'}>
            <p class="weekly-note">原句回忆</p>
            <label for="weekly-recall-answer" lang="en">${esc(lesson.practiceGap.before)}<strong>___</strong>${esc(lesson.practiceGap.after)}</label>
            <input type="text" id="weekly-recall-answer" maxlength="100" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="填入缺少的词组" value="${esc(practice.answer || '')}">
            <div class="weekly-actions"><button type="submit" class="btn btn-ghost">核对</button><button type="button" id="weekly-recall-reveal" class="btn-text">看答案</button></div>
            <p id="weekly-recall-result" role="status">${esc(practice.result || '')}</p>
          </form>` : `</div><div ${tab==='detail'?'hidden':''}><p id="weekly-lesson-status" class="weekly-note" role="status"></p>${!pending?.pending ? `<button type="button" id="weekly-lesson-retry" class="btn-text">${pending?.error ? '重试' : tab==='practice'?'生成填空练习':'查看用法和例句'}</button>` : ''}</div>`}
        <section class="weekly-detail" aria-label="详细讲解" ${tab==='detail' ? '' : 'hidden'}></section>
        <div class="weekly-actions" id="weekly-lesson-actions" ${tab==='practice' ? '' : 'hidden'}><button type="button" class="btn-text" id="weekly-lesson-write">自己造句 →</button></div></div>`;
      panel.classList.toggle('compact',tab==='meaning'&&!lesson);
      if(!panel.open)panel.showModal();
      const grip=panel.querySelector('.drawer-grip');
      let startY=0,startHeight=0,dragged=false;
      const snap=full=>{panel.classList.toggle('expanded',full);};
      grip.onpointerdown=e=>{startY=e.clientY;startHeight=panel.offsetHeight;dragged=false;grip.setPointerCapture(e.pointerId);};
      grip.onpointermove=e=>{if(grip.hasPointerCapture(e.pointerId))panel.style.height=Math.max(88,startHeight+startY-e.clientY)+'px';};
      grip.onpointercancel=()=>panel.style.removeProperty('height');
      grip.onpointerup=e=>{panel.style.removeProperty('height');const dy=e.clientY-startY;if(Math.abs(dy)<30)return;dragged=true;
        if(dy<0)snap(true);else if(panel.classList.contains('expanded')&&dy<180)snap(false);else closeDrawer();};
      grip.onclick=()=>{if(!dragged)snap(!panel.classList.contains('expanded'));};
      panel.querySelectorAll('.drawer-tabs button').forEach(b=>b.onclick=()=>{
        if(sheetTab===b.dataset.tab)return;
        if(sheetTab==='practice')explanationViews.set('hint:'+lessonId,true);sheetTab=b.dataset.tab;showLesson();
        if(sheetTab==='meaning'&&!meaning&&!lesson&&!pending)startLesson(quote);
      });
      panel.oncancel=e=>{e.preventDefault();closeDrawer();};
      panel.onclick=e=>{if(e.target===panel && e.clientY<panel.getBoundingClientRect().top)closeDrawer();};
      on('copy',async()=>{try{await navigator.clipboard.writeText(quote);toast('已复制');}catch{toast('请长按词组复制');}});
      const offlineMissing=!lesson&&(navigator.onLine===false || pending?.error?.kind==='network' || pending?.error instanceof TypeError);
      const detail = $('.weekly-detail',panel);
      const locStart=offsetFor(quote),loc=phraseLocation(p,locStart),same=loc&&p.sentences[loc.i].slice(loc.offset,loc.offset+quote.length)===quote;
      const sentence=same?p.sentences[loc.i]:p.text;
      if (sentence && tab==='detail') mountExplanation(detail,{id:lessonId, quote, sentence, context:{paragraph:same?p.sentences:[p.text],sentenceIndex:same?loc.i:0,offset:same?loc.offset:offsetFor(quote)},gloss:meaning,onRevision:()=>{if(pos.exercises[lessonId]){pos.exercises[lessonId].stale=true;save()}void render()},records:state.explanations, embedded:true,
        views:explanationViews, save:()=>{remember(id,quote,meaning,locStart);return save();}, busy:explanationTasks,
        send:sendExplanation,
        showError:error=>showStatus('detail-status',error)});
      else detail.hidden = true;
      showStatus('lesson-status', offlineMissing?'本机还没有这个词的解析。联网后可准备本段。':pending?.error || (pending?.pending ? '正在查询原文释义…' : ''));
      if(!lesson&&!pending?.pending){
        const retry=$('#weekly-lesson-retry',app);if(retry&&(offlineMissing||tab==='practice'))retry.hidden=true;if(tab==='practice'&&!reliable)showStatus('lesson-status','这个选区不能可靠挖空，可以自己造句。');
      }
      on('lesson-close', closeDrawer);
      on('lesson-retry', () => startLesson(quote));
      on('term-audio',()=>void wordAudio(quote,'lesson-voice'));
      on('example', () => {
        $('#weekly-lesson-stop', app).hidden = false;
        void wordAudio(lesson.example,'lesson-voice');
      });
      on('lesson-stop', e => { stopSpeech(); updateVoiceStatus('', 'lesson-voice'); e.currentTarget.hidden = true; });

      on('recall-answer', e => {
        practice.answer = e.target.value;
        practice.result = '';
        $('#weekly-recall-result', app).textContent = '';
      }, 'input');
      const result = (message,outcome) => { practice.result = message; $('#weekly-recall-result', app).textContent = message;
        if(outcome){practice.outcome=outcome;posState.exercises[lessonId]=practice;remember(id,quote,meaning,locStart);save();} };
      on('recall', e => {
        e.preventDefault();
        const answer = recallAnswer($('#weekly-recall-answer', app).value);
        const correct=answer===recallAnswer(quote);
        result(!answer?'请先填入词组。':correct?'答对了。试试换个场景用它。':'与原词组不同，尚未判断英语是否正确。',answer?(correct?(practice.hinted?'提示后还原':'本轮独立还原'):'未还原原词'):null);
      }, 'submit');
      on('recall-reveal', () => {practice.hinted=true;result(`答案：${quote}`,'填空已看答案')});
      on('lesson-write', () => {
        fullReaderReturn=null;closeDrawer();writingQuote=quote;returnDraft=true;void render().then(()=>$('#weekly-sentence',app)?.focus());
      });
    }
    refreshLesson = showLesson;
    function closeDrawer(){
      const panel=$('#weekly-lesson',app);sheetWanted=false;if(selected)explanationViews.delete('hint:'+lessonKey(selected));stopSpeech();panel.close();panel.replaceChildren();panel.classList.remove('expanded');
      if(fullReaderReturn){
        const {top,index}=fullReaderReturn;pos.index=index;save();fullReaderReturn=null;reading=true;void render().then(()=>{
          const scroller=$('.weekly-reader-scroll',app);if(scroller)scroller.scrollTop=top;
        });return;
      }
      markSelection();
      const target=returnFocus?.isConnected?returnFocus:[...$('#weekly-passage',app).querySelectorAll('[data-phrase]')].find(el=>el.textContent===selected&&+el.dataset.start+base===selectedAt);
      target?.focus({preventScroll:true});
    }
    function markSelection(){
      const el=$('#weekly-passage',app);
      const phrases=focus.phrases.slice();
      if(sheetWanted&&selected&&termOffset(paragraph,selected)>=0){
        const start=single?termOffset(paragraph,selected):offsetFor(selected);
        for(let i=phrases.length-1;i>=0;i--){const at=termOffset(paragraph,phrases[i].quote);if(at<start+selected.length&&at+phrases[i].quote.length>start)phrases.splice(i,1);}
        phrases.push({quote:selected,start});
      }
      el.innerHTML=highlighted(paragraph,phrases,pins(id).filter(x=>x.start>=base&&x.start+x.quote.length<=base+paragraph.length).map(x=>({...x,start:x.start-base})));
      el.querySelectorAll('[data-phrase]').forEach(mark=>mark.classList.toggle('chosen',sheetWanted&&mark.textContent===selected&&(single||+mark.dataset.start===offsetFor(selected))));
    }
    function usePhrase(value,origin,start,tab=isWeeklyPhrase(p.text,value)?'meaning':'detail') {
      selectedAt=Number.isInteger(start)?start:termOffset(p.text,value);
      if(tab==='meaning')remember(id,value,focus.phrases.find(v=>v.quote===value)?.meaning,selectedAt);
      selected=value;
      sheetWanted=true;sheetTab=tab;markSelection();returnFocus=origin?.isConnected?origin:[...$('#weekly-passage',app).querySelectorAll('[data-phrase]')].find(n=>n.textContent===value);
      pos.reveal = true;
      save();
      showLesson();
      if(tab==='meaning'&&!analysis?.terms.some(x=>x.quote===value)&&!focus.phrases.find(x=>x.quote===value)?.meaning&&!state.lessons[lessonKey(value)]&&!lessonRequests.has(lessonKey(value)))startLesson(value);
    }
    function openPhrase(e) {
      const marker = e.target.closest('[data-phrase]');
      if (marker&&!getSelection()?.toString().trim()) { e.preventDefault(); usePhrase(marker.textContent,marker,+marker.dataset.start+(single?p.sentences.slice(0,pos.sentence).reduce((a,s)=>a+s.length+1,0):0)); }
    }
    bindMarkActivation($('#weekly-passage',app),openPhrase,selectionAbort.signal);
    markSelection();if(sheetWanted){showLesson();if(sheetTab==='meaning'&&selected&&!analysis?.terms.some(x=>x.quote===selected)&&!focus.phrases.some(x=>x.quote===selected&&x.meaning)&&!state.lessons[lessonKey(selected)]&&!lessonRequests.has(lessonKey(selected)))startLesson(selected);}
    window.addEventListener('reading-prepared',async({detail:d})=>{
      if(d.id!==key||(d.index!=null&&d.index!==pos.index)||!isCurrent(token))return;
      if(d.kind==='audio'){
        const result=await loadMeta(p,audioId);if(!isCurrent(token))return;
        meta=result;const waiting=$('#weekly-audio-wait',app);
        waiting.hidden=!!meta;waiting.textContent=meta?'':audioWait();
        $('#weekly-play',app).hidden=!meta;$('#weekly-replay',app).hidden=!meta;
        $('#weekly-mode',app).disabled=p.fragment||meta?.cuts?.length!==p.sentences.length+1;
        const read=$('#weekly-read-aloud',app);if(read)read.dataset.ready=String(!!meta);renderControls();
      }else if(d.kind==='preview'){await updatePreview();}
      else if(d.kind==='analysis'){
        const value=await readAnalysis(id);if(!isCurrent(token)||!value)return;
        analysis=value;clips=await studyClips(id,value);if(!isCurrent(token))return;
        const tr=$('#weekly-translation',app);
        tr.textContent=single?value.translations[pos.sentence]||'':supplied||value.translations.join(' ');
        focus.phrases=mergedFocus(focus).filter(x=>!single||paragraph.includes(x.quote));
        if(!getSelection()?.toString())markSelection();
        $('#weekly-words',app).innerHTML=listWords();$('#weekly-words',app).parentElement.hidden=!focus.phrases.length;
      }
    },{signal:selectionAbort.signal});
    const setDraft=value=>{
      if(exampleKey){pos.examples[exampleKey]=value;if(value.trim())remember(id,writingQuote,'',offsetFor(writingQuote));}else pos.drafts[id]=value;
      $('#weekly-speak', app).disabled = !value.trim();
      save();
    };
    on('sentence', e => {setDraft(e.target.value);stopSpeech();updateVoiceStatus('');}, 'input');
    const output=$('#weekly-output',app);
    output.ontoggle=()=>{if(!output.open)output.hidden=true;};
    mountWork({output,paragraphs:episode.paragraphs,index:pos.index,pos,target:writingQuote,id,lessonKey:exampleKey,signal:selectionAbort.signal,save,setDraft,model:async()=>{if(!nativeWeeklyReading)return 'web';const c=await weeklyConfig();return [c.tutorProvider,c.textModel]},send:body=>nativeWeeklyReading?nativeFeedback(body):request('feedback',post(body))});
    stopRetell=bindQuestionVoice(output,{draft},startQuestionDictation,500,{lang:'en-US',label:'开始说',done:'转写已保存在本段，可继续修改',onStart:()=>{stopSpeech();stopNarration();continuous=false;playerState='idle';renderControls();},onDraft:setDraft,isHidden:()=>!output.open});
    on('speak', () => {stopRetell();const text=$('#weekly-sentence',app).value.trim();if(writingQuote)void wordAudio(text,'voice-status');else void studySpeak(text,null,'voice-status');});
    on('voice-stop', () => { stopSpeech(); updateVoiceStatus(''); });
  }
  await render();if(review&&alive())await reviewArticle();
}
