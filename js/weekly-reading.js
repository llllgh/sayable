import {mountWork} from './work-practice.js';
import {state as appState} from './store.js';
import {listeningProfile,PRELISTEN_VERSION} from './weekly-prelisten.js';
import {nativePrelisten} from './weekly-native.js';
import {selectionTools,bindSelection} from './reading-selection.js';
import {sourceRenderer,downloadOriginals} from './reading-source.js';
import {withAudioWrite} from './reading-space.js';
import {confirmedMeaning,termKey,phraseLocation} from './work-english.js';
import {nativeFeedback} from './weekly-native.js';
import { $, esc, toast, openSheet, closeSheet } from './ui.js';
import { readingState, persistReading, readAnalysis, readAnalyses, storeAnalysis } from './reading-library.js';
import { bindQuestionVoice } from './question-dictation.js';
import { startQuestionDictation } from './speech.js';
import { parseWeeklySource, weeklyHash } from './weekly-source.js';
import { cleanWeeklyFocus, isWeeklyPhrase, recallAnswer, weeklyPhraseOffset } from './weekly-phrases.js';
import { nativeWeeklyReading, weeklyConfig } from './weekly-config.js';
import { serviceSetup } from './service-setup.js';
import { nativeWeeklyAudioMeta, inspectWeeklyAudio, nativeWeeklyAnalysis, nativeWeeklyFocus, nativeWeeklyLesson, nativeWeeklyNarration, nativeWeeklySpeak, nativeWeeklyExplanation } from './weekly-native.js';
import { mountExplanation, prose } from './weekly-explanation-panel.js';
import {studyClips,termOffset} from './weekly-analysis.js';
import {estimateWeeklyBatch} from './weekly-batch.js';
import {localClipURL} from './weekly-study.js';
import {TextToSpeech} from '@capacitor-community/text-to-speech';
import { offlinePanel } from './weekly-offline.js';
import './weekly-reading.css';

const api = '/__weekly/';
const glyph = name => '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="'+({
  voice:'M4 9h4l5-4v14l-5-4H4z M16 9q3 3 0 6 M19 6q5 6 0 12',
  copy:'M8 8h12v13H8z M16 5V3H4v14h2', close:'m6 6 12 12 M18 6 6 18',
  play:'m8 5 11 7-11 7z', pause:'M8 5v14 M16 5v14',prev:'m15 5-7 7 7 7',next:'m9 5 7 7-7 7',
}[name])+'"/></svg>';
const metadata = new Map();
export function forgetAudioMeta(ids) { for (const id of ids) metadata.delete(id); }
const narrationTasks = new Map();
const focusTasks = new Map();
const prelistenTasks=new Map();
const speechCache = new Map();
const explanationTasks = new Set();
let pendingLessons = 0;
export const studyIsBusy = () => pendingLessons > 0 || focusTasks.size > 0 || narrationTasks.size > 0 || explanationTasks.size > 0;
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
  let priceConfig;
  let refreshLesson = () => {};
  let refreshPassage = () => {};
  let reading = entryMethod==='read', practiceTop = 0;
  let speedOpen = false;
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
  let episode, key, selected, notice = '', continuous = false, playerState = 'idle';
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
  window.addEventListener('pagehide', save, { signal: lifetime.signal });
  dispose = () => { stopRetell();save(); selectionAbort?.abort(); lifetime.abort(); stopSpeech(); stopNarration(); $('#reader-options').hidden=true; };

  episode = parseWeeklySource(article.raw,article.layout);
  let original=await sourceRenderer(article,episode);
  if(!alive())return;
  app.addEventListener('click',e=>{
    const img=e.target.closest('[data-image]');
    if(img)openSheet('原图','<div class="original-zoom"><img src="'+esc(img.dataset.image)+'" alt="原文图片"></div>');
  },{signal:lifetime.signal});
  episode.title = article.title;
  key = article.id;
  const progress = () => state.progress[key] ??= { index: episode.initial || 0, sentence: 0, mode: 'paragraph', understood: {}, drafts: {}, fullIndex: 0 };
  const current = () => episode.paragraphs[progress().index];
  const posState=progress();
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
  let writingQuote='', returnDraft=false, stopRetell=()=>{};
  const remember=(id,q,meaning='',start)=>{const words=posState.studied[id]??=[];const old=words.find(v=>v.quote===q&&v.start===start);if(!old)words.push({quote:q,meaning,start});else if(meaning)old.meaning=meaning;};
  async function reviewArticle(){
    const token=version,ids=await Promise.all(episode.paragraphs.map(p=>weeklyHash(p.text)));
    if(!isCurrent(token))return;
    const previous=new Map();
    for(const k of [...Object.keys(state.lessons),...Object.keys(state.explanations)]){
      const m=/^v1:([^:]+):(.+)$/.exec(k);if(m){if(!previous.has(m[1]))previous.set(m[1],new Set());previous.get(m[1]).add(m[2]);}
    }
    const items=[];
    ids.forEach((id,i)=>{
      const seen=posState.studied[id]||[], words=[...seen,...[...(previous.get(id)||[])].filter(q=>!seen.some(w=>w.quote===q)).map(quote=>({quote}))];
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
        posState.index=item.i;posState.anchor={block:episode.paragraphs[item.i].blockIndex,offset:episode.paragraphs[item.i].blockOffset};posState.selectedAt=item.start;posState.sentence=0;selected=posState.selected=item.quote;
        sheetWanted=!!item.quote&&!item.example;sheetTab=item.detail?'detail':'meaning';writingQuote=item.example?item.quote:'';returnDraft=!sheetWanted;save();void render();
      });
    });
  }
  if (episode) selected = progress().selected;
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
    id ??= await weeklyHash(p.text);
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

  async function play(p, token, full = false) {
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
    const bounds = !full && cursor.mode === 'sentence' && meta.cuts?.length === p.sentences.length + 1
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
      } else if (cursor.loop===true) {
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
    const play = $('#weekly-play', app), full = $('#weekly-full', app);
    if (play) {
      const paused=playerState !== 'playing'&&!continuous;
      play.innerHTML=glyph(paused?'play':'pause');play.setAttribute('aria-label',continuous?'停止连播':playerState==='paused'?'继续播放':paused?'播放':'暂停');
      play.setAttribute('aria-pressed', String(!paused));
    }
    if(full){let jump=$('#weekly-missing-jump',app);if(jump)jump.remove();if(typeof notice==='string'&&notice.includes('段缺旁白')){jump=document.createElement('button');jump.id='weekly-missing-jump';jump.className='btn-text';jump.textContent='去第 '+(progress().fullIndex+1)+' 段';jump.onclick=()=>change(progress().fullIndex);full.after(jump)}}
    if (full) full.textContent = continuous ? '停止连播 · 第 '+(progress().fullIndex+1)+' 段' : '继续上次 · 第 '+(progress().fullIndex+1)+' 段';
    showStatus('status', notice, () => {
      notice = '配置已保存。请再次点「准备旁白」。';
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
    pos.selected = selected;
    notice = '';
    save();
    void render();
  }

  function prepareAudio(p, id,regenerate=false,verifyOnly=false) {
    let task = narrationTasks.get(id);
    if (!task) {
      task = (nativeWeeklyReading ? nativeWeeklyNarration({...p,regenerate,verifyOnly}) : request('narration', post(p))).then(meta => {
        metadata.set(id, meta);
        return meta;
      }).finally(() => narrationTasks.delete(id));
      narrationTasks.set(id, task);
    }
    return task;
  }

  function prepareFocus(p, id) {
    let task = focusTasks.get(id);
    if (!task) {
      task = (nativeWeeklyReading ? nativeWeeklyFocus(p) : request('focus', post(p))).then(focus => {
        if (!focus.point) throw new Error('未生成段落大意，可以重试');
        const previous = state.focus[id];
        state.focus[id] = {...previous,...focus};
        if (!save()) {
          if (previous) state.focus[id] = previous;
          else delete state.focus[id];
          throw new Error('本机空间不足，无法保存段落重点');
        }
      }).finally(() => focusTasks.delete(id));
      focusTasks.set(id, task);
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
  const offline=offlinePanel({app,episode,articleId:key,pos:progress(),focus:state.focus,blind:()=>listenMode&&!progress().reveal,save,inspect,generate:prepareAudio,
    analyse:async p=>analyseOnce(p,await weeklyHash(p.text),true),
    pricing:pricing,
    native:nativeWeeklyReading,alive,signal:lifetime.signal,back:()=>void render(),jump:(i,audio)=>{listenMode=audio;progress().reveal=true;progress().mode=audio?'sentence':'paragraph';change(i);window.scrollTo(0,0);}});
  async function pricing(){
    if(!nativeWeeklyReading)return request('pricing-models').catch(()=>({}));
    const {region,model,textModel}=await weeklyConfig();return {region,model,textModel,asr:'seed-streaming'};
  }
  const batchBusy=offline.busy;
  const analysisTasks=new Map();
  async function analyseOnce(p,id,repair=false){
    if(!analysisTasks.has(id)){
      pendingLessons++;
      analysisTasks.set(id,(async()=>{
        const existing=await readAnalysis(id);if(existing&&(!repair||!existing.incomplete))return existing;
        const result=await (nativeWeeklyReading?nativeWeeklyAnalysis(p,existing):request('analysis',post({...p,prior:existing})));
        await storeAnalysis(id,result);return result;
      })().finally(()=>{pendingLessons--;analysisTasks.delete(id);}));
    }
    return analysisTasks.get(id);
  }
  let lastReadFull=false;
  function modeHeader(){
    return `<header class="weekly-header"><h1>${esc(episode.title)}</h1></header>
      <nav class="study-nav" aria-label="文章模式">
        <div class="reader-modes" role="group" aria-label="学习模式"><button id="weekly-reading-mode" aria-pressed="${!listenMode}">阅读</button><button id="weekly-listening-mode" aria-pressed="${listenMode}">精听</button></div>
        ${listenMode?'':`<div class="reading-scope" role="group" aria-label="阅读方式"><button id="weekly-reader-back" aria-pressed="${!reading}">分段阅读</button><button id="weekly-read" aria-pressed="${reading}">阅读全文</button></div>`}
      </nav>`;
  }
  function bindModes(){
    const selectListen=listen=>{
      if(listenMode===listen)return;
      studyingAfterListen=false;if(listen)lastReadFull=reading;
      reading=!listen&&lastReadFull;listenMode=listen;
      writingQuote='';returnDraft=false;progress().reveal=false;showTranslation=false;sheetWanted=false;notice='';speedOpen=false;
      stopSpeech();stopNarration();playerState='idle';continuous=false;save();void render();window.scrollTo(0,0);
    };
    $('#weekly-reading-mode',app).onclick=()=>selectListen(false);
    $('#weekly-listening-mode',app).onclick=()=>selectListen(true);
    if(listenMode)return;
    $('#weekly-read',app).onclick=()=>{if(!reading)openReader()};
    $('#weekly-reader-back',app).onclick=async()=>{
      if(!reading)return;
      reading=false;lastReadFull=false;await render();
      if(alive()&&!reading)window.scrollTo(0,practiceTop);
    };
  }
  function openReader() {
    stopSpeech();
    stopNarration();
    playerState = 'idle';
    continuous = false;
    practiceTop = window.scrollY;
    reading = true;
    void render();
    window.scrollTo(0, 0);
  }

  async function renderReader(token) {
    const blocks = episode.reader?.blocks || episode.paragraphs.flatMap((p, i) => {
      const label = p.sectionNumber ? `${p.sectionNumber}. ${p.section}` : p.section;
      const paragraph = { kind: 'paragraph', text: p.text, translation: p.translation };
      return label && p.section !== episode.paragraphs[i - 1]?.section
        ? [{ kind: 'heading', text: label, chapter: true }, paragraph] : [paragraph];
    });
    const headings = blocks.flatMap((block, i) => block.kind === 'heading' ? [{ ...block, i }] : []);
    const chapters = headings.some(block => block.chapter) ? headings.filter(block => block.chapter) : headings;
    const titleTranslation = episode.reader?.titleTranslation;
    const ids=await Promise.all(episode.paragraphs.map(p=>weeklyHash(p.text)));
    const analyses=await readAnalyses(ids);if(!isCurrent(token))return;
    const parts=new Map();
    episode.paragraphs.forEach((p,i)=>{if(!parts.has(p.blockIndex))parts.set(p.blockIndex,[]);parts.get(p.blockIndex).push(i);});
    const passage = (text, translation) => [
      text ? `<p lang="en" class="weekly-reader-en">${esc(text)}</p>` : '',
      translation ? `<p lang="zh-CN" class="weekly-reader-zh" ${showTranslation?'':'hidden'}>${esc(translation)}</p>` : '',
    ].join('');
    app.innerHTML = `<article class="view weekly-reading weekly-reader">
      ${modeHeader()}
      <div class="weekly-reader-tools">
        <button type="button" class="btn-text" id="weekly-reader-zh" aria-expanded="${showTranslation}">译文</button>
        ${chapters.length ? `<label class="weekly-chapters">目录
          <select id="weekly-reader-chapter"><option value="">文章开头</option>${chapters.map(h =>
          `<option value="${h.i}">${esc(h.text || h.translation)}</option>`).join('')}</select>
        </label>` : ''}
      </div>
      ${selectionTools}<div class="weekly-reader-scroll" tabindex="0" role="region" aria-label="文章正文">
      ${titleTranslation ? `<p lang="zh-CN">${esc(titleTranslation)}</p>` : ''}
      <div class="weekly-reader-body">${original?.after(-1)||''}${blocks.map((block, i) => {
        if (block.kind === 'heading') {
          const tag = block.chapter ? 'h2' : 'h3';
          return `<${tag} class="weekly-reader-heading" id="weekly-reader-heading-${i}">
            ${block.text ? `<span lang="en">${esc(block.text)}</span>` : ''}
            ${block.translation ? `<span lang="zh-CN">${esc(block.translation)}</span>` : ''}
          </${tag}>`;
        }
        if (block.kind === 'formula') return `<p class="weekly-reader-formula">${esc(block.text)}</p>`;
        const indexes=parts.get(i)||[];
        if(indexes.length) return '<div class="weekly-reader-pair">'+indexes.map(j=>{
          const a=analyses[j],p=episode.paragraphs[j];
          const words=[...(a?.terms||[]),...(state.focus[ids[j]]?.phrases||p.focus?.phrases||[]),...(posState.studied[ids[j]]||[])];
          if(j===posState.index && selected && termOffset(p.text,selected)>=0){
            const at=termOffset(p.text,selected);for(let n=words.length-1;n>=0;n--){const k=termOffset(p.text,words[n].quote);if(k<at+selected.length&&k+words[n].quote.length>at)words.splice(n,1);}
            words.push({quote:selected});
          }
          return `<button class="btn-text" data-study-here="${j}">从这里精读 · 第 ${j+1} 段</button><p lang="en" class="weekly-reader-en" data-study-index="${j}">${highlighted(p.text,words,pins(ids[j]))}</p>`+
            (!block.translation ? a?passage('',a.translations.join('')):`<button data-full-translate="${j}" class="btn-text" ${showTranslation?'':'hidden'}>翻译本段</button>`:'');
        }).join('')+passage('',block.translation)+'</div>';
        return `<div class="weekly-reader-pair">${passage(block.text, block.translation)}</div>`;
      }).map((html,i)=>html+(original?.after(i)||'')).join('')}</div>
      </div>
    </article>`;
    const reader = $('.weekly-reader', app);
    function lookup(j,quote,start,tab='meaning'){
      posState.selectedAt=start;
      fullReaderReturn={top:$('.weekly-reader-scroll',reader).scrollTop};
      const pos=progress();fullReaderReturn.index=pos.index;pos.index=j;pos.sentence=0;pos.mode='paragraph';pos.reveal=true;reading=false;
      selected=pos.selected=quote;remember(ids[j],quote,'',start);save();
      sheetWanted=true;sheetTab=tab;void render();
    }
    const openWord=e=>{
      const mark=e.target.closest('[data-phrase]');if(!mark||getSelection()?.toString().trim())return;
      const j=Number(mark.closest('[data-study-index]').dataset.studyIndex);
      lookup(j,mark.textContent,+mark.dataset.start,isWeeklyPhrase(episode.paragraphs[j].text,mark.textContent)?'meaning':'detail');
    };
    bindSelection(reader,'[data-study-index]',{signal:selectionAbort.signal,pinned:x=>pinned(ids[+x.el.dataset.studyIndex],x.quote,x.start),action:(tab,x)=>{
      const j=x?+x.el.dataset.studyIndex:(+[...reader.querySelectorAll('[data-study-index]')].find(el=>el.getBoundingClientRect().bottom>scroller.getBoundingClientRect().top)?.dataset.studyIndex||0);
      if(tab==='pin'){
        if(togglePin(ids[j],x.quote,x.start)){
          const top=scroller.scrollTop;void render().then(()=>{const s=$('.weekly-reader-scroll',app);if(s)s.scrollTop=top;});
        }
      }else lookup(j,x?.quote||episode.paragraphs[j].text,x?.start??0,tab);
    }});
    $('#weekly-reader-zh',reader).onclick=e=>{showTranslation=!showTranslation;e.currentTarget.setAttribute('aria-expanded',String(showTranslation));reader.querySelectorAll('.weekly-reader-zh,[data-full-translate]').forEach(el=>el.hidden=!showTranslation);};
    reader.querySelectorAll('[data-full-translate]').forEach(b=>b.onclick=async()=>{
      const j=+b.dataset.fullTranslate;b.disabled=true;b.textContent='翻译中…';
      try{const result=await analyseOnce(episode.paragraphs[j],ids[j]);const el=document.createElement('p');el.lang='zh-CN';el.className='weekly-reader-zh';el.hidden=!showTranslation;el.textContent=result.translations.join('');b.replaceWith(el);}
      catch(err){b.disabled=false;b.textContent='重试翻译';toast(err.message||'翻译未完成');}
    });
    reader.addEventListener('click',openWord);reader.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' ')openWord(e);});
    const scroller = $('.weekly-reader-scroll', reader);
    reader.style.setProperty('--weekly-reader-top', `${$('#topbar')?.offsetHeight || 0}px`);
    reader.style.setProperty('--weekly-reader-bottom', `${$('#tabbar')?.offsetHeight || 0}px`);
    const anchor=posState.readerAnchor,entry=episode.paragraphs[posState.index];
    const resolve=(a)=>episode.paragraphs.findIndex(x=>x.blockIndex===a?.block&&x.blockOffset===a?.offset);
    const j=anchor?.from===posState.index?resolve(anchor):posState.index;
    reader.querySelector('[data-study-here="'+(j>=0?j:posState.index)+'"]')?.scrollIntoView({block:'start'});
    const picker=$('#weekly-reader-chapter',reader);
    const showChapter=block=>{if(picker)picker.value=String(chapters.findLast(h=>h.i<=block)?.i??'')};
    showChapter(episode.paragraphs[j]?.blockIndex??entry.blockIndex);
    scroller.onscroll=()=>{const top=scroller.getBoundingClientRect().top;const el=[...reader.querySelectorAll('[data-study-index]')].find(e=>e.getBoundingClientRect().bottom>top);if(el){const x=episode.paragraphs[+el.dataset.studyIndex];showChapter(x.blockIndex);posState.readerAnchor={from:posState.index,block:x.blockIndex,offset:x.blockOffset};save()}};
    reader.querySelectorAll('[data-study-here]').forEach(b=>b.onclick=()=>{reading=false;delete posState.readerAnchor;change(+b.dataset.studyHere);window.scrollTo(0,0)});
    bindModes();
    $('#weekly-reader-chapter', reader)?.addEventListener('change', e => {
      const index = e.currentTarget.value;
      const heading = index === '' ? null : $(`#weekly-reader-heading-${index}`, scroller);
      scroller.scrollTo({ top: heading ? heading.offsetTop - 16 : 0, behavior: 'instant' });
    });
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
    const [meta,analysis]=await Promise.all([loadMeta(p),readAnalysis(id)]);
    const clips=analysis?await studyClips(id,analysis):[];
    if (!isCurrent(token)) return;
    pos.sentence = Math.min(Math.max(0, pos.sentence), p.sentences.length - 1);
    let focus = cleanWeeklyFocus(state.focus[id] ?? p.focus, p.text);
    const mergedFocus=f=>[...(pos.studied[id]||[]),...f.phrases].map(x=>({...x,start:x.start??termOffset(p.text,x.quote),meaning:confirmedMeaning(state.explanations,termKey(id,p.text,x.quote,x.start),x.meaning||state.lessons[termKey(id,p.text,x.quote,x.start)]?.meaning||f.phrases.find(y=>y.quote===x.quote)?.meaning)})).filter((x,i,a)=>a.findIndex(y=>y.quote===x.quote&&y.start===x.start)===i);
    focus.phrases=mergedFocus(focus);
    const chapter=sections.find(s=>pos.index<s.end);
    const progressLabel=(chapter?.name?`本节第 ${pos.index-chapter.i+1} / ${chapter.end-chapter.i} 段 · `:'')
      +`全文第 ${pos.index+1} / ${episode.paragraphs.length} 段`;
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
      <div class="weekly-actions article-outline" aria-label="文章导航">
        ${p.section||sections.length>1?`<label class="weekly-chapters">章节 <select id="weekly-chapter">${sections.map(x => `<option value="${x.i}" ${x===chapter?'selected':''}>${esc(x.label)}（全文第 ${x.i+1}${x.end>x.i+1?'–'+x.end:''} 段）</option>`).join('')}</select></label>`:''}
        <button class="btn-text" id="weekly-batch-open">选段与生成</button>
        <label class="weekly-chapters">选择段落 <select id="weekly-paragraph">${episode.paragraphs.map((v,i)=>'<option value="'+i+'" '+(i===pos.index?'selected':'')+'>第 '+(i+1)+' 段'+(listenMode?'':' · '+esc(v.text.slice(0,48)))+'</option>').join('')}</select></label>
      </div>
      <div class="reader-progress"><span>${progressLabel}${pos.completedAt?' · 阅读完成':''}</span><button class="btn-text" id="weekly-review">本篇学过 ›</button></div>
      ${original?.missing?'<button class="btn-text" id="weekly-redownload">补下载原文媒体（'+original.missing+'）</button>':''}
      <section class="weekly-practice">
        <div class="reader-listen" ${listenMode?'':'hidden'}>
        <section class="prelisten" aria-label="听前生词"><div class="prelisten-head"><strong>听前生词</strong><button class="btn-text" id="weekly-preview-terms">准备生词</button></div><div id="weekly-preview-list"></div><small id="weekly-preview-status" role="status"></small></section>
        <div class="weekly-position"><span>${single?`第 ${pos.sentence+1} / ${p.sentences.length} 句`:'整段精听'}</span><span>${understood[understoodKey]?'✓ 已听懂':''}</span></div>
        <div class="weekly-actions reader-player">
          <button id="weekly-rewind" ${single?'':'hidden'} aria-label="上一句">${glyph('prev')}</button>
          <button type="button" id="weekly-play" class="btn btn-pri" ${meta ? '' : 'hidden'}>播放</button>
          <button type="button" id="weekly-prepare" class="btn btn-pri" ${meta ? 'hidden' : ''}>准备旁白</button>
          <button id="weekly-forward" ${single?'':'hidden'} aria-label="下一句">${glyph('next')}</button>
          <button type="button" id="weekly-mode" ${sentenceEnabled ? '' : 'disabled'}>${single?'整段':'单句'}</button>
          <button type="button" class="btn btn-ghost" id="weekly-speed" aria-controls="weekly-speed-panel" aria-expanded="${speedOpen}" aria-label="旁白倍速 ${rateLabel()}">${rateLabel()}</button>
        </div><small class="weekly-note" id="weekly-price" hidden></small><div class="reader-repeat-row">
          <div class="reader-repeat" role="group" aria-label="播放方式"><button type="button" id="weekly-once" aria-pressed="${pos.loop!==true}">播放一次</button><button type="button" id="weekly-loop" aria-pressed="${pos.loop===true}">循环${single?'本句':'本段'}</button></div>
          <button type="button" id="weekly-replay" class="btn-text" ${meta?'':'hidden'}>重听${single?'本句':'本段'}</button></div>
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
        </div>
        </div><p id="weekly-status" class="weekly-note" role="status"></p>
        <details id="weekly-transcript" ${!listenMode||pos.reveal ? 'open' : ''}>
          <summary ${listenMode?'':'hidden'}>${pos.reveal?'收起原文':'揭晓原文'}</summary>
          <p class="weekly-text" lang="en" id="weekly-passage">${highlighted(paragraph, focus.phrases)}</p>
          ${listenMode?'<button class="btn btn-ghost" id="weekly-study-words">学习本段词句 →</button>':''}
          ${original?.at(pos.index)||''}
          <p class="weekly-point" id="weekly-translation" lang="zh-CN" ${showTranslation?'':'hidden'}>${esc(translation||'')}</p>
          <div class="weekly-actions">
            ${listenMode?'':'<button class="btn-text" id="weekly-read-aloud">系统朗读</button>'}
            <button class="btn-text" id="weekly-translate" aria-expanded="${showTranslation}">译文</button>
            ${single&&supplied?`<details><summary>看整段译文</summary><p>${esc(supplied)}</p></details>`:''}
            <button type="button" class="btn-text" id="weekly-focus" ${state.focus[id]?'hidden':''}>提取重点</button>
          </div>
          ${selectionTools}
          <section class="reader-words" ${pins(id).length?'':'hidden'}><h2>我的重点</h2>${pins(id).map((x,i)=>`<button class="btn-text" data-personal="${i}">${esc(x.quote)}</button>`).join('')}</section>
          <p id="weekly-focus-status" role="status"></p>
          <section class="reader-words" ${focus.phrases.length?'':'hidden'}><h2>${single?'本句':'本段'}重点</h2><div id="weekly-words">${listWords()}</div></section>
          ${analysis?.terms.length?`<details><summary>更多词语</summary>${analysis.terms.filter(x=>!single||paragraph.includes(x.quote)).map(x=>`<button class="btn-text" data-more="${esc(x.quote)}">${esc(x.quote)}</button>`).join('')}</details>`:''}
        </details>
        <dialog id="weekly-lesson" class="weekly-lesson word-drawer" aria-label="词组学习"></dialog>
        <div class="weekly-pages">
          <button type="button" id="weekly-prev" class="btn-text" ${pos.index > 0 || single && pos.sentence > 0 ? '' : 'disabled'}>‹ 上一${single ? '句' : '段'}</button>
          <button type="button" id="weekly-understood" class="btn-text" ${listenMode?'':'hidden'}>${understood[understoodKey] ? '取消标记' : single?'听懂这句':'标记听懂本段'}</button>
          <button type="button" id="weekly-next" class="btn-text">${last?(pos.completedAt?'回看本篇词组':'完成本次学习'):studyingAfterListen?'盲听下一段 ›':'下一'+(single?'句':'段')+' ›'}</button>
        </div>
      </section>
      <details class="weekly-output" id="weekly-output" ${!listenMode&&(returnDraft||writingQuote)?'open':''}><summary>${writingQuote?'用词组造句':'用自己的话复述'}</summary>
        <label id="weekly-writing-label" for="weekly-sentence">${writingQuote?esc(writingQuote):'工作英语 · 观点复述'}</label>
        <button type="button" data-dictate class="btn btn-pri" aria-pressed="false">开始说</button><p data-voice-status role="status" class="weekly-note"></p>
        <textarea id="weekly-sentence" rows="3" maxlength="500" placeholder="转写后可修改，也可以直接打字">${esc(draft)}</textarea>
        <div class="weekly-actions"><button type="button" id="weekly-speak" class="btn-text" ${draft.trim() ? '' : 'disabled'}>听我的句子</button>
        ${writingQuote?'<button type="button" class="btn-text" id="weekly-retell">返回本段复述</button>':''}
        <button type="button" id="weekly-voice-stop" class="btn-text">停止</button></div>
        <div data-work></div><p id="weekly-voice-status" class="weekly-note" role="status"></p>
      </details>
      <footer class="weekly-footer" ${listenMode?'':'hidden'}>
        <button type="button" id="weekly-full" class="btn-text">连续播放</button><button class="btn-text" id="weekly-from">从本段开始</button><button class="btn-text" id="weekly-restart">整篇重播</button>
      </footer>
    </article>`;
    renderControls();
    if(listenMode&&!meta){
      void (priceConfig??=pricing().catch(()=>({}))).then(cfg=>{
        if(!isCurrent(token)||metadata.has(id))return;
        const e=estimateWeeklyBatch([{paragraph:p,audio:true}],cfg),el=$('#weekly-price',app);
        if(el&&e.total){el.textContent='本段语音估价 '+e.symbol+e.total.map(n=>n.toFixed(3)).join('–');el.hidden=false;}
      });
    }
    returnDraft=false;
    const on = (name, handler, event = 'click') => $(`#weekly-${name}`, app)?.addEventListener(event, handler);
    on('paragraph',e=>change(Number(e.target.value)),'change');
    if(listenMode){
      const learner=listeningProfile(appState.profile),cacheKey=[PRELISTEN_VERSION,id,learner.level||'-',learner.vocabularySize||'-'].join(':'),taskKey=key+':'+cacheKey;
      const list=$('#weekly-preview-list',app),btn=$('#weekly-preview-terms',app);
      const paint=terms=>{
        btn.hidden=true;
        list.innerHTML=terms.length?terms.map((v,i)=>'<div class="prelisten-term"><div><b lang="en">'+esc(v.quote)+'</b> <small lang="en">'+esc(v.ipa)+'</small><p>'+esc(v.meaning)+'</p></div><button class="btn-text" aria-label="'+esc('听 '+v.quote+' 的发音')+'" data-preview-sound="'+i+'">'+glyph('voice')+'</button></div>').join(''):'<small>本段没有需要提前提示的词，可以直接听。</small>';
        list.querySelectorAll('[data-preview-sound]').forEach(b=>b.onclick=()=>{const word=terms[+b.dataset.previewSound].quote;void studySpeak(word,clips.find(c=>c.text===word),'preview-status')});
      };
      const observe=async job=>{btn.disabled=true;btn.textContent='正在选词…';try{const terms=await job;if(isCurrent(token))paint(terms);}catch(e){if(isCurrent(token)){btn.disabled=false;btn.textContent='重试选词';showStatus('preview-status',e);}}};
      if(pos.prelisten?.[cacheKey])paint(pos.prelisten[cacheKey]);
      else if(prelistenTasks.has(taskKey))void observe(prelistenTasks.get(taskKey));
      else btn.onclick=()=>{
        if(navigator.onLine===false){showStatus('preview-status','本段尚未准备生词，联网后可准备。');return;}
        pendingLessons++;
        const job=(async()=>{const terms=await (nativeWeeklyReading?nativePrelisten(p.text,learner):request('prelisten',post({text:p.text,learner})));
          (pos.prelisten??={})[cacheKey]=terms;save();return terms;
        })().finally(()=>{prelistenTasks.delete(taskKey);pendingLessons--});
        prelistenTasks.set(taskKey,job);void observe(job);
      };
    }
    bindModes();
    on('redownload',async e=>{const b=e.currentTarget;b.disabled=true;
      try{const res=await withAudioWrite(()=>downloadOriginals(article,m=>b.textContent=m),{narration:false});
        original=await sourceRenderer(article,episode);if(alive())await render();if(res.errors.length)toast(res.errors[0]);}
      catch(err){toast(err.message);b.disabled=false;}});
    app.querySelectorAll('[data-more]').forEach(b=>b.onclick=()=>usePhrase(b.dataset.more,b));
    on('review',reviewArticle);
    on('replay',()=>{stopNarration();continuous=false;playerState='idle';void play(p,token);});
    on('retell',()=>{writingQuote='';returnDraft=true;void render();});
    on('read-aloud',()=>void studySpeak(paragraph,null,'status'));
    on('translate',async e=>{
      const b=e.currentTarget, target=$('#weekly-translation',app);
      if(!target.textContent){
        b.disabled=true;b.textContent='翻译中…';
        try{
          const result=await analyseOnce(p,id,true);
          if(!isCurrent(token))return;
          showTranslation=true;await render();return;
        }catch(err){showStatus('focus-status',err);return;}
        finally{b.disabled=false;b.textContent='译文';}
      }
      target.hidden=!target.hidden;showTranslation=!target.hidden;b.setAttribute('aria-expanded',String(showTranslation));
    });
    const base=single?p.sentences.slice(0,pos.sentence).reduce((a,s)=>a+s.length+1,0):0;
    bindSelection(app,'#weekly-passage',{signal:selectionAbort.signal,pinned:x=>pinned(id,x.quote,base+x.start),action:(tab,x)=>{
      if(tab==='pin'){if(togglePin(id,x.quote,base+x.start))void render();return;}
      usePhrase(x?.quote||paragraph,null,base+(x?.start||0),tab);
    }});
    app.querySelectorAll('[data-personal]').forEach(b=>b.onclick=()=>{
      const x=pins(id)[+b.dataset.personal];usePhrase(x.quote,b,x.start,isWeeklyPhrase(p.text,x.quote)?'meaning':'detail');
    });
    on('words',e=>{const b=e.target.closest('[data-word]');if(b)usePhrase(focus.phrases[+b.dataset.word].quote,b,focus.phrases[+b.dataset.word].start);});
    for(const [control, target] of [['rewind','prev'],['forward','next']]){
      $('#weekly-'+control,app).disabled=$('#weekly-'+target,app).disabled||(control==='forward'&&last);
      on(control,()=>$('#weekly-'+target,app).click());
    }
    on('batch-open', () => {
      version++;stopRetell();$('#reader-options').hidden=true;stopSpeech();stopNarration();playerState='idle';continuous=false;
      refreshLesson=()=>{};refreshPassage=()=>{};
      void offline.open();
    });
    on('chapter', e => change(Number(e.target.value)), 'change');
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
    on('study-words',()=>{stopNarration();stopSpeech();continuous=false;playerState='idle';listenMode=false;reading=false;lastReadFull=false;studyingAfterListen=true;notice='';void render();});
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
      button.textContent = rateLabel();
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
    on('prepare', async () => {
      if (batchBusy()) return;
      if(navigator.onLine===false){notice='本段没有离线旁白，联网后可准备。';renderControls();return;}
      notice = '正在准备旁白，可以先读原文。';
      const task = prepareAudio(p, id);
      renderControls();
      refreshPassage();
      let message;
      try { await task; message = '旁白已就绪'; }
      catch (error) { message = error?.message ? error : '旁白生成失败，请重试'; }
      if (!alive()) return;
      if (isCurrent(token)) {
        notice = message;
        if(metadata.has(id)&&listenMode){
          await render(); // Refresh the sentence controls with the newly verified cuts.
        }else renderControls();
      }
      refreshPassage();
    });
    on('focus', async e => {
      if (batchBusy()) return;
      if(navigator.onLine===false){showStatus('focus-status','本段未准备解析，联网后在「准备文章」勾选文章解析。');return;}
      e.currentTarget.disabled = true;
      showStatus('focus-status', '正在提取…');
      let message = '';
      try { await prepareFocus(p, id); }
      catch (error) { message = error?.message ? error : '提取重点失败，请重试。'; }
      if (!alive()) return;
      if (current().text === p.text) showStatus('focus-status', message);
      refreshPassage();
    });
    function offsetFor(q){return selected===q&&p.text.slice(pos.selectedAt,pos.selectedAt+q.length)===q?pos.selectedAt:termOffset(p.text,q)}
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
        <button ${tab==='practice'?'hidden':''} class="reader-icon" id="weekly-term-audio" aria-label="朗读词组">${glyph('voice')}</button>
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
      const loc=phraseLocation(p,offsetFor(quote)),same=loc&&p.sentences[loc.i].slice(loc.offset,loc.offset+quote.length)===quote;
      const sentence=same?p.sentences[loc.i]:p.text;
      if (sentence && tab==='detail') mountExplanation(detail,{id:lessonId, quote, sentence, context:{paragraph:same?p.sentences:[p.text],sentenceIndex:same?loc.i:0,offset:same?loc.offset:offsetFor(quote)},gloss:meaning,onRevision:()=>{if(pos.exercises[lessonId]){pos.exercises[lessonId].stale=true;save()}void render()},records:state.explanations, embedded:true,
        views:explanationViews, save, busy:explanationTasks,
        send:body=>nativeWeeklyReading ? nativeWeeklyExplanation(body) : request('explanation',post(body)),
        showError:error=>showStatus('detail-status',error)});
      else detail.hidden = true;
      showStatus('lesson-status', offlineMissing?'本机还没有这个词的解析。联网后可准备本段。':pending?.error || (pending?.pending ? '正在查询原文释义…' : ''));
      if(!lesson&&!pending?.pending){
        const retry=$('#weekly-lesson-retry',app);if(retry&&(offlineMissing||tab==='practice'))retry.hidden=true;if(tab==='practice'&&!reliable)showStatus('lesson-status','这个选区不能可靠挖空，可以自己造句。');
      }
      on('lesson-close', closeDrawer);
      on('lesson-retry', () => startLesson(quote));
      on('term-audio',()=>void studySpeak(quote,clips.find(x=>x.text===quote)));
      on('example', () => {
        $('#weekly-lesson-stop', app).hidden = false;
        if(card)void studySpeak(card.example,clips.find(x=>x.text===card.example));
        else void speak(lesson.example, 'lesson-voice');
      });
      on('lesson-stop', e => { stopSpeech(); updateVoiceStatus('', 'lesson-voice'); e.currentTarget.hidden = true; });

      on('recall-answer', e => {
        practice.answer = e.target.value;
        practice.result = '';
        $('#weekly-recall-result', app).textContent = '';
      }, 'input');
      const result = (message,outcome) => { practice.result = message; $('#weekly-recall-result', app).textContent = message;
        if(outcome){practice.outcome=outcome;posState.exercises[lessonId]=practice;save();} };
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
          for(const m of app.querySelectorAll('.weekly-reader [data-study-index="'+pos.index+'"] [data-phrase]'))if(m.textContent===selected)m.classList.add('chosen');
        });return;
      }
      if(returnFocus?.isConnected)returnFocus.focus({preventScroll:true});
    }
    function markSelection(){
      const el=$('#weekly-passage',app);
      const phrases=focus.phrases.slice();
      if(selected&&termOffset(paragraph,selected)>=0){
        const start=single?termOffset(paragraph,selected):offsetFor(selected);
        for(let i=phrases.length-1;i>=0;i--){const at=termOffset(paragraph,phrases[i].quote);if(at<start+selected.length&&at+phrases[i].quote.length>start)phrases.splice(i,1);}
        phrases.push({quote:selected,start});
      }
      el.innerHTML=highlighted(paragraph,phrases,pins(id).filter(x=>x.start>=base&&x.start+x.quote.length<=base+paragraph.length).map(x=>({...x,start:x.start-base})));
      el.querySelectorAll('[data-phrase]').forEach(mark=>mark.classList.toggle('chosen',mark.textContent===selected&&(single||+mark.dataset.start===offsetFor(selected))));
    }
    function usePhrase(value,origin,start,tab=isWeeklyPhrase(p.text,value)?'meaning':'detail') {
      pos.selectedAt=Number.isInteger(start)?start:termOffset(p.text,value);remember(id,value,focus.phrases.find(v=>v.quote===value)?.meaning,pos.selectedAt);
      selected = pos.selected = value;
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
    on('passage', openPhrase);
    on('passage', e => { if (e.key === 'Enter' || e.key === ' ') openPhrase(e); }, 'keydown');
    markSelection();if(sheetWanted){showLesson();if(sheetTab==='meaning'&&selected&&!analysis?.terms.some(x=>x.quote===selected)&&!focus.phrases.some(x=>x.quote===selected&&x.meaning)&&!state.lessons[lessonKey(selected)]&&!lessonRequests.has(lessonKey(selected)))startLesson(selected);}
    let focusSource = state.focus[id] ?? p.focus;
    refreshPassage = () => {
      if (!isCurrent(token)) return;
      const currentMeta = metadata.get(id);
      const prepare = $('#weekly-prepare', app);
      prepare.hidden = Boolean(currentMeta);
      prepare.disabled = batchBusy() || narrationTasks.has(id);
      prepare.textContent = narrationTasks.has(id) ? '生成中…' : '生成旁白 · 计费';
      $('#weekly-replay',app).hidden=!currentMeta;if(currentMeta)$('#weekly-price',app).hidden=true;
      prepare.setAttribute('aria-label',narrationTasks.has(id)?'生成旁白中':'生成本段旁白');
      $('#weekly-play', app).hidden = !currentMeta;
      $('#weekly-mode', app).disabled = p.fragment||currentMeta?.cuts?.length !== p.sentences.length + 1;
      $('#weekly-focus', app).disabled = batchBusy() || focusTasks.has(id);
      const source = state.focus[id] ?? p.focus;
      if (source === focusSource) return;
      focusSource = source;
      focus = cleanWeeklyFocus(source, p.text);focus.phrases=mergedFocus(focus).filter(x=>!single||paragraph.includes(x.quote));
      markSelection();
      $('#weekly-words',app).innerHTML=listWords();
      $('#weekly-words',app).parentElement.hidden=!focus.phrases.length;
      $('#weekly-focus',app).hidden=!!state.focus[id];
      $('#weekly-focus', app).textContent = focus.point ? '重新提取重点' : '提取重点';
    };
    const setDraft=value=>{
      if(exampleKey)pos.examples[exampleKey]=value;else pos.drafts[id]=value;
      $('#weekly-speak', app).disabled = !value.trim();
      save();
    };
    on('sentence', e => {setDraft(e.target.value);stopSpeech();updateVoiceStatus('');}, 'input');
    const output=$('#weekly-output',app);
    mountWork({output,paragraphs:episode.paragraphs,index:pos.index,pos,target:writingQuote,id,lessonKey:exampleKey,signal:selectionAbort.signal,save,setDraft,model:async()=>{if(!nativeWeeklyReading)return 'web';const c=await weeklyConfig();return [c.tutorProvider,c.textModel]},send:body=>nativeWeeklyReading?nativeFeedback(body):request('feedback',post(body))});
    stopRetell=bindQuestionVoice(output,{draft},startQuestionDictation,500,{lang:'en-US',label:'开始说',done:'转写已保存在本段，可继续修改',onStart:()=>{stopSpeech();stopNarration();continuous=false;playerState='idle';renderControls();},onDraft:setDraft,isHidden:()=>!output.open});
    on('speak', () => {stopRetell();void speak($('#weekly-sentence',app).value.trim());});
    on('voice-stop', () => { stopSpeech(); updateVoiceStatus(''); });
    refreshPassage();
  }
  await render();if(review&&alive())await reviewArticle();
}
