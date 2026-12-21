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

function highlighted(text, phrases) {
  const matches = phrases.map((p, i) => ({ i, quote: p.quote, start: termOffset(text, p.quote) }))
    .filter(hit => hit.start >= 0).sort((a, b) => a.start - b.start || b.quote.length - a.quote.length);
  let end = 0, html = '';
  for (const hit of matches) {
    if (hit.start < end) continue;
    html += esc(text.slice(end, hit.start)) + `<span class="weekly-mark" data-phrase="${hit.i}" role="button" tabindex="0">${esc(hit.quote)}</span>`;
    end = hit.start + hit.quote.length;
  }
  return html + esc(text.slice(end));
}

export function leaveWeeklyReading() {
  dispose?.();
  dispose = null;
}

export async function viewWeeklyReading(app, article) {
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
  let reading = false, practiceTop = 0;
  let speedOpen = false;
  let listenMode=false, showTranslation=false, sheetWanted=false, sheetTab='meaning', returnFocus=null;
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

  episode = parseWeeklySource(article.raw);
  episode.title = article.title;
  key = article.id;
  const progress = () => state.progress[key] ??= { index: episode.initial || 0, sentence: 0, mode: 'paragraph', understood: {}, drafts: {}, fullIndex: 0 };
  const current = () => episode.paragraphs[progress().index];
  const posState=progress();
  posState.studied??={};posState.examples??={};posState.exercises??={};
  let writingQuote='', returnDraft=false, stopRetell=()=>{};
  const remember=(id,q,meaning='')=>{const words=posState.studied[id]??=[];const old=words.find(v=>v.quote===q);if(!old)words.push({quote:q,meaning});else if(meaning)old.meaning=meaning;};
  async function reviewArticle(){
    const token=version,ids=await Promise.all(episode.paragraphs.map(p=>weeklyHash(p.text)));
    if(!isCurrent(token))return;
    const previous=new Map();
    for(const k of [...Object.keys(state.lessons),...Object.keys(state.explanations)]){
      const m=/^v1:([^:]+):(.+)$/.exec(k);if(m){if(!previous.has(m[1]))previous.set(m[1],new Set());previous.get(m[1]).add(m[2]);}
    }
    const items=[];
    ids.forEach((id,i)=>{
      const seen=posState.studied[id]||[], words=new Set([...seen.map(x=>x.quote),...(previous.get(id)||[])]);
      for(const quote of words){
        const k='v1:'+id+':'+quote;
        const drill=posState.exercises[k];
        items.push({i,quote,title:quote,note:state.lessons[k]?.meaning||seen.find(v=>v.quote===quote)?.meaning||'',detail:!!state.explanations[k],result:drill?.outcome});
        if(posState.examples[k]?.trim())items.push({i,quote,title:'我的例句 · '+quote,note:posState.examples[k],example:true});
      }
      if(posState.drafts[id]?.trim())items.push({i,title:'我的复述',note:posState.drafts[id]});
    });
    openSheet('本篇学过',items.length?items.map((v,i)=>`<button class="account-row" data-review="${i}"><span><small>第 ${v.i+1} 段${v.detail?' · 已存详解':''}${v.result?' · '+esc(v.result):''}</small><b>${esc(v.title)}</b><small>${esc(v.note)}</small></span><span>›</span></button>`).join(''):'<p>查过的词组、自己的例句和复述会保存在这里。</p>',body=>{
      body.querySelectorAll('[data-review]').forEach(b=>b.onclick=()=>{
        const item=items[+b.dataset.review];closeSheet();fullReaderReturn=null;reading=false;listenMode=false;
        stopRetell();stopSpeech();stopNarration();playerState='idle';continuous=false;
        posState.index=item.i;posState.sentence=0;selected=posState.selected=item.quote;
        sheetWanted=!!item.quote&&!item.example;sheetTab=item.detail?'detail':'meaning';writingQuote=item.example?item.quote:'';returnDraft=!sheetWanted;save();void render();
      });
    });
  }
  if (episode) selected = progress().selected;
  const isCurrent = token => alive() && token === version;
  const localSections = () => episode.paragraphs.map((p, i) => p.section !== episode.paragraphs[i - 1]?.section
    ? { i, label: p.sectionNumber ? `${p.sectionNumber}. ${p.section}` : p.section || '正文' } : null).filter(Boolean);

  async function loadMeta(p, id) {
    id ??= await weeklyHash(p.text);
    if (nativeWeeklyReading || !metadata.has(id)) {
      try {
        const value = nativeWeeklyReading ? await nativeWeeklyAudioMeta(id) : await request(`meta/${id}`);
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
      notice = full ? '下一段还没有旁白，可先阅读或准备录音。' : '这一段还没有旁白。';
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
      } else if ($('#weekly-loop', app)?.checked) {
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
      const paused=playerState !== 'playing'||continuous;
      play.innerHTML=glyph(paused?'play':'pause');play.setAttribute('aria-label',playerState==='paused'?'继续播放':paused?'播放':'暂停');
      play.setAttribute('aria-pressed', String(playerState === 'playing' && !continuous));
    }
    if (full) full.textContent = continuous ? '停止连播' : '连续播放';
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
    if (pos.index !== index) { selected = undefined; showTranslation=false; writingQuote=''; }
    pos.index = index;
    pos.sentence = sentence;
    pos.selected = selected;
    notice = '';
    save();
    void render();
  }

  function prepareAudio(p, id) {
    let task = narrationTasks.get(id);
    if (!task) {
      task = (nativeWeeklyReading ? nativeWeeklyNarration(p) : request('narration', post(p))).then(meta => {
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
  const offline=offlinePanel({app,episode,pos:progress(),focus:state.focus,save,inspect,generate:prepareAudio,
    analyse:async p=>analyseOnce(p,await weeklyHash(p.text)),
    pricing:pricing,
    native:nativeWeeklyReading,alive,signal:lifetime.signal,back:()=>void render(),jump:i=>{progress().reveal=true;progress().mode='paragraph';change(i);window.scrollTo(0,0);}});
  async function pricing(){
    if(!nativeWeeklyReading)return request('pricing-models').catch(()=>({}));
    const {region,model,textModel}=await weeklyConfig();return {region,model,textModel,asr:'seed-streaming'};
  }
  const batchBusy=offline.busy;
  const analysisTasks=new Map();
  async function analyseOnce(p,id){
    if(!analysisTasks.has(id)){
      pendingLessons++;
      analysisTasks.set(id,(async()=>{
        const existing=await readAnalysis(id);if(existing)return existing;
        const result=await (nativeWeeklyReading?nativeWeeklyAnalysis(p):request('analysis',post(p)));
        await storeAnalysis(id,result);return result;
      })().finally(()=>{pendingLessons--;analysisTasks.delete(id);}));
    }
    return analysisTasks.get(id);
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
      <div class="weekly-reader-tools">
        <button type="button" class="btn-text" id="weekly-reader-back">返回本段</button>
        <button type="button" class="btn-text" id="weekly-reader-zh" aria-expanded="${showTranslation}">译文</button>
        <button type="button" class="btn-text" id="weekly-reader-lookup" hidden>查选词</button>
        ${chapters.length ? `<label class="weekly-chapters">目录
          <select id="weekly-reader-chapter"><option value="">文章开头</option>${chapters.map(h =>
          `<option value="${h.i}">${esc(h.text || h.translation)}</option>`).join('')}</select>
        </label>` : ''}
      </div>
      <div class="weekly-reader-scroll" tabindex="0" role="region" aria-label="文章正文">
      <header class="weekly-reader-title">
        <h1>${esc(episode.title)}</h1>
        ${titleTranslation ? `<p lang="zh-CN">${esc(titleTranslation)}</p>` : ''}
      </header>
      <div class="weekly-reader-body">${blocks.map((block, i) => {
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
          return `<p lang="en" class="weekly-reader-en" data-study-index="${j}">${highlighted(p.text,words)}</p>`+
            (!block.translation ? a?passage('',a.translations.join('')):`<button data-full-translate="${j}" class="btn-text" ${showTranslation?'':'hidden'}>翻译本段</button>`:'');
        }).join('')+passage('',block.translation)+'</div>';
        return `<div class="weekly-reader-pair">${passage(block.text, block.translation)}</div>`;
      }).join('')}</div>
      </div>
    </article>`;
    const reader = $('.weekly-reader', app);
    function lookup(j,quote){
      fullReaderReturn={top:$('.weekly-reader-scroll',reader).scrollTop};
      const pos=progress();pos.index=j;pos.sentence=0;pos.mode='paragraph';pos.reveal=true;reading=false;
      selected=pos.selected=quote;remember(ids[j],quote);save();
      sheetWanted=true;sheetTab='meaning';void render();
    }
    const openWord=e=>{
      const mark=e.target.closest('[data-phrase]');if(!mark||getSelection()?.toString().trim())return;
      lookup(Number(mark.closest('[data-study-index]').dataset.studyIndex),mark.textContent);
    };
    const find=$('#weekly-reader-lookup',reader);
    let selection;
    document.addEventListener('selectionchange',()=>{
      const s=getSelection(), node=s?.anchorNode?.parentElement?.closest('[data-study-index]'),quote=s?.toString().trim();
      selection=node&&reader.contains(node)&&node.contains(s.focusNode)&&isWeeklyPhrase(node.textContent,quote)?{j:+node.dataset.studyIndex,quote}:null;find.hidden=!selection;
    },{signal:selectionAbort.signal});
    find.onpointerdown=e=>e.preventDefault();find.onclick=()=>{if(selection)lookup(selection.j,selection.quote);};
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
    $('#weekly-reader-back', reader).onclick = async () => {
      reading = false;
      await render();
      if (alive() && !reading) window.scrollTo(0, practiceTop);
    };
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
    $('#reader-options').hidden=reading;
    if (reading) { await renderReader(token); return; }
    const p = current(), pos = progress();
    if (!p) return;
    const id = await weeklyHash(p.text);
    const [meta,analysis]=await Promise.all([loadMeta(p),readAnalysis(id)]);
    const clips=analysis?await studyClips(id,analysis):[];
    if (!isCurrent(token)) return;
    pos.sentence = Math.min(Math.max(0, pos.sentence), p.sentences.length - 1);
    let focus = cleanWeeklyFocus(state.focus[id] ?? p.focus, p.text);
    if(analysis)focus={point:analysis.brief.zh,phrases:analysis.terms};
    const chapterStart = episode.paragraphs.findIndex(x => x.section === p.section);
    const exampleKey=writingQuote?'v1:'+id+':'+writingQuote:'';
    const draft = (exampleKey?pos.examples[exampleKey]:pos.drafts[id]) ?? '';
    const sentenceEnabled = meta?.cuts?.length === p.sentences.length + 1;
    if (meta && !sentenceEnabled) pos.mode = 'paragraph';
    const single=listenMode && pos.mode==='sentence';
    const paragraph = single ? p.sentences[pos.sentence] : p.text;
    const translations=analysis?.translations || state.focus[id]?.translations;
    const translation=translations?(single?translations[pos.sentence]:translations.join('')):episode.reader?.blocks[p.blockIndex]?.translation;
    const last=pos.index===episode.paragraphs.length-1 && (!single||pos.sentence===p.sentences.length-1);
    const listWords=()=>focus.phrases.map((v,i)=>`<button type="button" data-word="${i}"><b lang="en">${esc(v.quote)}</b><span>${esc(v.meaning)}</span><i aria-hidden="true">›</i></button>`).join('');
    app.innerHTML = `<article class="view weekly-reading reader-workspace">
      <header class="weekly-header">
        <h1>${esc(episode.title)}</h1>
      </header>
      <div class="reader-menu" id="reader-menu" popover>
        <button class="btn-text" id="weekly-read">阅读全文</button>
        ${localSections().length>1?`<label class="weekly-chapters">目录 <select id="weekly-chapter">${localSections().map(x => `<option value="${x.i}" ${x.i === chapterStart ? 'selected' : ''}>${esc(x.label)}</option>`).join('')}</select></label>`:''}
        <button class="btn-text" id="weekly-batch-open">离线准备 · 选择段落</button>
      </div>
      <div class="reader-progress"><span>第 ${pos.index+1} / ${episode.paragraphs.length} 段${pos.completedAt?' · 已学完':''}</span><button class="btn-text" id="weekly-review">本篇学过 ›</button></div>
      <div class="reader-modes" aria-label="学习模式"><button id="weekly-reading-mode" aria-pressed="${!listenMode}">精读</button><button id="weekly-listening-mode" aria-pressed="${listenMode}">精听</button></div>
      <section class="weekly-practice">
        <div class="reader-listen" ${listenMode?'':'hidden'}>
        <div class="weekly-position"><span>${single?`第 ${pos.sentence+1} / ${p.sentences.length} 句`:'整段精听'}</span><span>${pos.understood[id]?'✓ 已听懂':''}</span></div>
        <div class="weekly-actions reader-player">
          <button id="weekly-rewind" ${single?'':'hidden'} aria-label="上一句">${glyph('prev')}</button>
          <button type="button" id="weekly-play" class="btn btn-pri" ${meta ? '' : 'hidden'}>播放</button>
          <button type="button" id="weekly-prepare" class="btn btn-pri" ${meta ? 'hidden' : ''}>准备旁白</button>
          <button id="weekly-forward" ${single?'':'hidden'} aria-label="下一句">${glyph('next')}</button>
          <button type="button" id="weekly-mode" ${sentenceEnabled ? '' : 'disabled'}>${single?'整段':'单句'}</button>
          <label class="weekly-loop" title="循环播放"><input type="checkbox" id="weekly-loop" aria-label="循环播放" ${pos.loop !== false ? 'checked' : ''}><span aria-hidden="true">↻</span></label>
          <button type="button" class="btn btn-ghost" id="weekly-speed" aria-controls="weekly-speed-panel" aria-expanded="${speedOpen}" aria-label="旁白倍速 ${rateLabel()}">${rateLabel()}</button>
        </div><small class="weekly-note" id="weekly-price" hidden></small><div class="weekly-actions"><button type="button" id="weekly-replay" class="btn-text" ${meta?'':'hidden'}>从头重听</button></div>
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
          <summary ${listenMode?'':'hidden'}>核对原文</summary>
          <p class="weekly-text" lang="en" id="weekly-passage">${highlighted(paragraph, focus.phrases)}</p>
          <p class="weekly-point" id="weekly-translation" lang="zh-CN" ${showTranslation?'':'hidden'}>${esc(translation||'')}</p>
          <div class="weekly-actions">
            <button class="btn-text" id="weekly-read-aloud" aria-label="朗读本段">朗读</button>
            <button class="btn-text" id="weekly-translate" aria-expanded="${showTranslation}">译文</button>
            <button type="button" class="btn-text" id="weekly-focus" ${analysis||focus.phrases.length?'hidden':''}>提取重点</button>
            <button type="button" id="weekly-selection" class="btn-text" hidden>查选词</button>
          </div>
          <p id="weekly-focus-status" role="status"></p>
          <section class="reader-words" ${focus.phrases.length?'':'hidden'}><h2>本段重点</h2><div id="weekly-words">${listWords()}</div></section>
        </details>
        <dialog id="weekly-lesson" class="weekly-lesson word-drawer" aria-label="词组学习"></dialog>
        <div class="weekly-pages">
          <button type="button" id="weekly-prev" class="btn-text" ${pos.index > 0 || single && pos.sentence > 0 ? '' : 'disabled'}>‹ 上一${single ? '句' : '段'}</button>
          <button type="button" id="weekly-understood" class="btn-text" ${listenMode?'':'hidden'}>${pos.understood[id] ? '取消标记' : '标记听懂本段'}</button>
          <button type="button" id="weekly-next" class="btn-text">${last?(pos.completedAt?'回看本篇词组':'完成本次学习'):'下一'+(single?'句':'段')+' ›'}</button>
        </div>
      </section>
      <details class="weekly-output" id="weekly-output" ${returnDraft||writingQuote?'open':''}><summary>${writingQuote?'用词组造句':'用自己的话复述'}</summary>
        <label id="weekly-writing-label" for="weekly-sentence">${writingQuote?esc(writingQuote):'用英语说说这段的意思'}</label>
        <button type="button" data-dictate class="btn btn-pri" aria-pressed="false">开始说</button><p data-voice-status role="status" class="weekly-note"></p>
        <textarea id="weekly-sentence" rows="3" maxlength="500" placeholder="转写后可修改，也可以直接打字">${esc(draft)}</textarea>
        <div class="weekly-actions"><button type="button" id="weekly-speak" class="btn-text" ${draft.trim() ? '' : 'disabled'}>听我的句子</button>
        ${writingQuote?'<button type="button" class="btn-text" id="weekly-retell">返回本段复述</button>':''}
        <button type="button" id="weekly-voice-stop" class="btn-text">停止</button></div>
        <p id="weekly-voice-status" class="weekly-note" role="status"></p>
      </details>
      <footer class="weekly-footer" ${listenMode?'':'hidden'}>
        <button type="button" id="weekly-full" class="btn-text">连续播放</button>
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
    on('review',reviewArticle);
    on('replay',()=>{stopNarration();continuous=false;playerState='idle';void play(p,token);});
    on('retell',()=>{writingQuote='';returnDraft=true;void render();});
    const switchMode=listen=>{
      if(listenMode===listen)return;
      listenMode=listen;pos.reveal=false;showTranslation=false;sheetWanted=false;notice='';speedOpen=false;
      stopSpeech();stopNarration();playerState='idle';continuous=false;save();void render();
    };
    on('reading-mode',()=>switchMode(false));on('listening-mode',()=>switchMode(true));
    on('read-aloud',()=>void studySpeak(paragraph,null,'status'));
    on('translate',async e=>{
      const b=e.currentTarget, target=$('#weekly-translation',app);
      if(!target.textContent){
        b.disabled=true;b.textContent='翻译中…';
        try{
          const result=await analyseOnce(p,id);
          if(!isCurrent(token))return;
          showTranslation=true;await render();return;
        }catch(err){showStatus('focus-status',err);return;}
        finally{b.disabled=false;b.textContent='译文';}
      }
      target.hidden=!target.hidden;showTranslation=!target.hidden;b.setAttribute('aria-expanded',String(showTranslation));
    });
    const selectionButton=$('#weekly-selection',app);
    function selectionState(){const s=getSelection();selectionButton.hidden=!(s?.rangeCount && $('#weekly-passage',app)?.contains(s.anchorNode) && isWeeklyPhrase(p.text,s.toString().trim()));}
    $('#weekly-passage',app).addEventListener('pointerup',()=>setTimeout(selectionState,30));
    $('#weekly-passage',app).addEventListener('keyup',selectionState);
    document.addEventListener('selectionchange',selectionState,{signal:selectionAbort.signal});
    selectionButton.onpointerdown=e=>e.preventDefault();
    on('words',e=>{const b=e.target.closest('[data-word]');if(b)usePhrase(focus.phrases[+b.dataset.word].quote,b);});
    for(const [control, target] of [['rewind','prev'],['forward','next']]){
      $('#weekly-'+control,app).disabled=$('#weekly-'+target,app).disabled||(control==='forward'&&last);
      on(control,()=>$('#weekly-'+target,app).click());
    }
    on('batch-open', () => {
      version++;stopRetell();$('#reader-options').hidden=true;stopSpeech();stopNarration();playerState='idle';continuous=false;
      refreshLesson=()=>{};refreshPassage=()=>{};
      void offline.open();
    });
    on('read', () => openReader());
    on('chapter', e => change(Number(e.target.value)), 'change');
    on('prev', () => single && pos.sentence > 0 ? change(pos.index, pos.sentence - 1) :
      change(pos.index - 1, single ? (episode.paragraphs[pos.index - 1]?.sentences.length || 1) - 1 : 0));
    on('next', () => {if(last){if(!pos.completedAt){pos.completedAt=Date.now();if(!save()){delete pos.completedAt;return;}toast('本次学习已完成');void render().then(reviewArticle);}else void reviewArticle();return;}
      if(single&&pos.sentence+1<p.sentences.length)change(pos.index,pos.sentence+1);else change(pos.index+1);});
    on('mode', () => {
      pos.mode = pos.mode === 'sentence' ? 'paragraph' : 'sentence';
      change(pos.index, pos.sentence);
    });
    on('understood', () => { pos.understood[id] = !pos.understood[id]; save(); stopNarration(); playerState = 'idle'; continuous = false; void render(); });
    on('transcript', e => { if(listenMode){pos.reveal = e.target.open; save();} }, 'toggle');
    on('loop', e => { pos.loop = e.target.checked; save(); }, 'change');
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
    on('play', () => { if (continuous) stopNarration(); continuous = false; void play(p, token); });
    on('full', () => {
      if (continuous) { stopNarration(); continuous = false; playerState = 'idle'; save(); renderControls(); return; }
      if (!pos.fullIndex && !pos.fullTime) pos.fullIndex = pos.index;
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
      if (isCurrent(token)) { notice = message; renderControls(); if(metadata.has(id)&&listenMode)void play(p,token); }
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
    function lessonKey(quote) { return `v1:${id}:${quote}`; }
    function startLesson(quote) {
      const lessonId = lessonKey(quote);
      const sentence = p.sentences.find(s => isWeeklyPhrase(s, quote));
      if (!sentence || lessonRequests.get(lessonId)?.pending) return;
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
      if (!selected || (termOffset(p.text,selected)<0 && !isWeeklyPhrase(p.text,selected))) { panel.close(); return; }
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
      const pending = lessonRequests.get(lessonId);
      const meaning = lesson?.meaning || focus.phrases.find(x => x.quote === quote)?.meaning;
      const practice = posState.exercises[lessonId] ?? {};
      const tab=sheetTab;
      panel.dataset.tab=tab;
      panel.innerHTML = `
        <header class="drawer-head"><button type="button" class="drawer-grip" aria-label="切换半屏或全屏"><i></i></button>
        <div class="weekly-lesson-header"><strong id="weekly-lesson-title" lang="en">${esc(quote)}</strong>
        <button class="reader-icon" id="weekly-term-audio" aria-label="朗读词组">${glyph('voice')}</button>
        <button class="reader-icon" id="weekly-copy" aria-label="复制词组">${glyph('copy')}</button>
        <button type="button" class="reader-icon" id="weekly-lesson-close" aria-label="关闭词组学习">${glyph('close')}</button></div>
        ${meaning?`<p class="drawer-gloss">${esc(meaning)}</p>`:''}
        <nav class="reader-modes drawer-tabs" aria-label="词组学习内容">${[['meaning','释义'],['detail','详细讲解'],['practice','练习']].map(([v,t])=>`<button data-tab="${v}" aria-pressed="${v===tab}">${t}</button>`).join('')}</nav></header>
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
            <p class="weekly-note">${esc(lesson.cue)}</p>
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
        sheetTab=b.dataset.tab;showLesson();
        if(sheetTab==='practice'&&!lesson&&!pending)startLesson(quote);
      });
      panel.oncancel=e=>{e.preventDefault();closeDrawer();};
      panel.onclick=e=>{if(e.target===panel && e.clientY<panel.getBoundingClientRect().top)closeDrawer();};
      on('copy',async()=>{try{await navigator.clipboard.writeText(quote);toast('已复制');}catch{toast('请长按词组复制');}});
      const offlineMissing=!lesson&&(navigator.onLine===false || pending?.error?.kind==='network' || pending?.error instanceof TypeError);
      const detail = $('.weekly-detail',panel);
      const sentence = p.sentences.find(s => termOffset(s,quote)>=0);
      if (sentence && tab==='detail') mountExplanation(detail,{id:lessonId, quote, sentence, records:state.explanations, embedded:true,
        views:explanationViews, save, busy:explanationTasks,
        send:body=>nativeWeeklyReading ? nativeWeeklyExplanation(body) : request('explanation',post(body)),
        showError:error=>showStatus('detail-status',error)});
      else detail.hidden = true;
      showStatus('lesson-status', offlineMissing?'本机还没有这个词的解析。联网后可准备本段。':pending?.error || (pending?.pending ? '正在准备词组练习…' : ''));
      if(!lesson&&!pending?.pending){
        const retry=$('#weekly-lesson-retry',app);if(retry&&offlineMissing)retry.hidden=true;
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
        result(!answer?'请先填入词组。':correct?'答对了。试试换个场景用它。':'还差一点，可以参考中文提示再试。',answer?(correct?'填空已答对':'填空待重练'):null);
      }, 'submit');
      on('recall-reveal', () => result(`答案：${quote}`,'填空已看答案'));
      on('lesson-write', () => {
        fullReaderReturn=null;closeDrawer();writingQuote=quote;returnDraft=true;void render().then(()=>$('#weekly-sentence',app)?.focus());
      });
    }
    refreshLesson = showLesson;
    function closeDrawer(){
      const panel=$('#weekly-lesson',app);sheetWanted=false;stopSpeech();panel.close();panel.replaceChildren();panel.classList.remove('expanded');
      if(fullReaderReturn){
        const {top}=fullReaderReturn;fullReaderReturn=null;reading=true;void render().then(()=>{
          const scroller=$('.weekly-reader-scroll',app);if(scroller)scroller.scrollTop=top;
          for(const m of app.querySelectorAll('.weekly-reader [data-study-index="'+pos.index+'"] [data-phrase]'))if(m.textContent===selected)m.classList.add('chosen');
        });return;
      }
      if(returnFocus?.isConnected)returnFocus.focus({preventScroll:true});
    }
    function markSelection(){
      const el=$('#weekly-passage',app);
      const phrases=focus.phrases.slice();
      if(selected&&!phrases.some(x=>x.quote===selected)&&termOffset(paragraph,selected)>=0){
        const start=termOffset(paragraph,selected);
        for(let i=phrases.length-1;i>=0;i--){const at=termOffset(paragraph,phrases[i].quote);if(at<start+selected.length&&at+phrases[i].quote.length>start)phrases.splice(i,1);}
        phrases.push({quote:selected});
      }
      el.innerHTML=highlighted(paragraph,phrases);
      el.querySelectorAll('[data-phrase]').forEach(mark=>mark.classList.toggle('chosen',mark.textContent===selected));
    }
    function usePhrase(value,origin) {
      remember(id,value,focus.phrases.find(v=>v.quote===value)?.meaning);
      selected = pos.selected = value;
      sheetWanted=true;sheetTab='meaning';markSelection();returnFocus=origin?.isConnected?origin:[...$('#weekly-passage',app).querySelectorAll('[data-phrase]')].find(n=>n.textContent===value);
      pos.reveal = true;
      save();
      showLesson();
      if(!focus.phrases.find(x=>x.quote===value)?.meaning&&!state.lessons[lessonKey(value)]&&!lessonRequests.has(lessonKey(value)))startLesson(value);
    }
    function openPhrase(e) {
      const marker = e.target.closest('[data-phrase]');
      if (marker&&!getSelection()?.toString().trim()) { e.preventDefault(); usePhrase(marker.textContent,marker); }
    }
    on('passage', openPhrase);
    on('passage', e => { if (e.key === 'Enter' || e.key === ' ') openPhrase(e); }, 'keydown');
    on('selection', () => {
      const value = getSelection()?.toString().trim() || '';
      if (!isWeeklyPhrase(p.text, value)) { toast('请在原文中选中一个词或短语（最多 7 个词）'); return; }
      usePhrase(value);
    });
    markSelection();if(sheetWanted){showLesson();if(sheetTab==='meaning'&&selected&&!focus.phrases.some(x=>x.quote===selected)&&!state.lessons[lessonKey(selected)]&&!lessonRequests.has(lessonKey(selected)))startLesson(selected);}
    let focusSource = state.focus[id] ?? p.focus;
    refreshPassage = () => {
      if (!isCurrent(token)) return;
      const currentMeta = metadata.get(id);
      const prepare = $('#weekly-prepare', app);
      prepare.hidden = Boolean(currentMeta);
      prepare.disabled = batchBusy() || narrationTasks.has(id);
      prepare.textContent = narrationTasks.has(id) ? '生成中…' : '生成并播放 · 计费';
      $('#weekly-replay',app).hidden=!currentMeta;if(currentMeta)$('#weekly-price',app).hidden=true;
      prepare.setAttribute('aria-label',narrationTasks.has(id)?'生成旁白中':'生成并播放本段旁白');
      $('#weekly-play', app).hidden = !currentMeta;
      $('#weekly-mode', app).disabled = currentMeta?.cuts?.length !== p.sentences.length + 1;
      $('#weekly-focus', app).disabled = batchBusy() || focusTasks.has(id);
      const source = state.focus[id] ?? p.focus;
      if (source === focusSource) return;
      focusSource = source;
      focus = cleanWeeklyFocus(source, p.text);
      markSelection();
      $('#weekly-words',app).innerHTML=listWords();
      $('#weekly-words',app).parentElement.hidden=!focus.phrases.length;
      $('#weekly-focus',app).hidden=!!focus.phrases.length;
      $('#weekly-focus', app).textContent = focus.point ? '重新提取重点' : '提取重点';
    };
    const setDraft=value=>{
      if(exampleKey)pos.examples[exampleKey]=value;else pos.drafts[id]=value;
      $('#weekly-speak', app).disabled = !value.trim();
      save();
    };
    on('sentence', e => {setDraft(e.target.value);stopSpeech();updateVoiceStatus('');}, 'input');
    const output=$('#weekly-output',app);
    stopRetell=bindQuestionVoice(output,{draft},startQuestionDictation,500,{lang:'en-US',label:'开始说',done:'转写已保存在本段，可继续修改',onStart:()=>{stopSpeech();stopNarration();continuous=false;playerState='idle';renderControls();},onDraft:setDraft,isHidden:()=>!output.open});
    on('speak', () => {stopRetell();void speak($('#weekly-sentence',app).value.trim());});
    on('voice-stop', () => { stopSpeech(); updateVoiceStatus(''); });
    refreshPassage();
  }
  await render();
}
