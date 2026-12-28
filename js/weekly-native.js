import {feedbackInput,checkedFeedback,feedbackInstructions,tutorPayload} from './work-english.js';
import { Capacitor, CapacitorHttp, registerPlugin } from '@capacitor/core';
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem';
import { weeklyConfig } from './weekly-config.js';
import { withAudioWrite } from './reading-space.js';
import { pendingNarration } from './narration-background.js';
import { trackReadingCall } from './reading-usage.js';
import { alignWeeklyNarration, weeklyHash } from './weekly-source.js';
import {narrationId,narrationPrompt} from './narration-accent.js';
import { checkedRecording, briefInstructions, checkedBriefs } from './weekly-offline-plan.js';
import { requestAnalysis } from './weekly-analysis.js';
import { cleanWeeklyFocus, cleanWeeklyLesson, weeklyFocusInstructions, weeklyLessonInstructions } from './weekly-phrases.js';
import { weeklyFailure } from './weekly-errors.js';
import { geminiTutorAnswer, geminiTutorRequest } from './weekly-gemini.js';
import {prelistenInstructions,prelistenFormat,previewInput,checkedPreview} from './weekly-prelisten.js';
import {unitInstructions,modelUnitInput,modelUnitResult} from './reading-units.js';
import { revisionInstructions,explanationInstructions, explanationInput, checkedExplanation } from './weekly-explanation.js';

const nativeVoice = registerPlugin('WeeklyVoice');
const directory = Directory.Data;
export const weeklyNativeFolder = 'weekly-reading';
const path = (id, ext) => `${weeklyNativeFolder}/${id}.${ext}`;

async function config(stage,tutorOverride) {
  const value = await weeklyConfig(tutorOverride);
  const textStage = ['focus','lesson','analysis','explanation','segmentation'].includes(stage);
  if ((stage === 'narration' && !value.arkApiKey) ||
      (textStage && !(value.tutorProvider === 'gemini' ? value.tutorApiKey : value.arkApiKey))) {
    throw weeklyFailure(stage, value, { reason: 'missing' });
  }
  if (['narration','verify','speak'].includes(stage) && !value.speechApiKey) {
    throw weeklyFailure(stage === 'narration' ? 'verify' : 'speak', value, { reason: 'missing' });
  }
  return value;
}

async function arkPost(settings, stage, route, data, readTimeout) {
  const result = await CapacitorHttp.post({
    url: `${settings.provider.baseUrl}/${route}`, data,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${settings.arkApiKey}` },
    responseType: 'json', disableRedirects: true, connectTimeout: 10_000, readTimeout,
  }).catch(() => { throw weeklyFailure(stage, settings, { reason: 'network' }); });
  if (result.status < 200 || result.status >= 300) throw weeklyFailure(stage, settings, { status: result.status });
  return result.data;
}

function voiceFailure(error, stage, settings) {
  const status = /^HTTP_(\d{3})$/.exec(error?.code)?.[1];
  return status ? weeklyFailure(stage, settings, { status: Number(status) }) : error;
}

export async function inspectWeeklyAudio(id) {
  const file=await nativeVoice.inspectNarration({id});
  let meta;
  if(file.valid) {
    try { meta=JSON.parse((await Filesystem.readFile({path:path(id,'json'),directory,encoding:Encoding.UTF8})).data); }
    catch(e) { if(!(e instanceof SyntaxError) && e.code!=='OS-PLUG-FILE-0008' && !/not exist|not found|no such/i.test(e.message)) throw e; }
  }
  const result=checkedRecording(id,file,meta);
  if(result.status==='missing'&&await pendingNarration(id))result.status='pending';
  if(result.meta) result.meta.audioUrl=Capacitor.convertFileSrc(file.uri);
  return result;
}
export async function nativeWeeklyAudioMeta(id) {
  return (await inspectWeeklyAudio(id)).meta || null;
}

function* strings(value) {
  if (typeof value === 'string') yield value;
  else if (value && typeof value === 'object') for (const entry of Object.values(value)) yield* strings(entry);
}

function audioLink(payload) {
  for (const item of strings(payload?.content)) {
    try {
      const url = new URL(item);
      if (url.protocol === 'https:' && /\.(bytepluses\.com|volces\.com|byteplus\.com|doubaocdn\.com)$/.test(url.hostname)) {
        return url.href;
      }
    } catch { /* Non-URL content. */ }
  }
  throw Object.assign(new Error('方舟未返回可下载的旁白'), { kind: 'audio-link' });
}

function pcm16(samples) {
  const bytes = new Uint8Array(samples.length * 2);
  const pcm = new DataView(bytes.buffer);
  for (let i = 0; i < samples.length; i++) {
    const value = Math.max(-1, Math.min(1, samples[i]));
    pcm.setInt16(i * 2, Math.round(value * (value < 0 ? 32768 : 32767)), true);
  }
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
}

async function generateNarration(settings, id, text, accent='us', voice='') {
  const payload = await arkPost(settings, 'narration', 'contents/generations', {
    model: settings.model,
    content: [{ type: 'text', text: narrationPrompt(text,accent,voice) }],
    output_format: 'wav', audio_config: { sample_rate: 44100 },
  }, 150_000);
  const url = audioLink(payload);
  // Timings left by a WAV-only cleanup belong to the previous performance.
  // Invalidate them only once a replacement is available, before its download.
  const timingPath = {path:path(id,'json'), directory};
  if (await Filesystem.stat(timingPath).catch(() => null)) await Filesystem.deleteFile(timingPath);
  return nativeVoice.downloadNarration({ id, url }).catch(error => {
    const kind = error?.message?.includes('下载失败') ? 'audio-download' : 'audio-file';
    const reason=String(error?.message||'');
    throw Object.assign(new Error(/^旁白下载失败：(HTTP \d{3}|[A-Za-z]+Exception)$/.test(reason)?reason:'旁白下载或文件校验失败，请重试。'), { kind });
  });
}

async function readNarrationWave(audioUrl) {
  const response = await fetch(audioUrl);
  if (!response.ok) throw new Error('无法打开本机旁白文件');
  const wave = await new OfflineAudioContext(1, 1, 16_000).decodeAudioData(await response.arrayBuffer());
  if (wave.duration < 0.1 || wave.duration > 59) throw new Error('这一段超出旁白复核长度，请拆短');
  return wave;
}

export const probeWeeklyNarration = settings => withAudioWrite(() => probeNarration(settings));
async function probeNarration(settings) {
  const id = await weeklyHash(crypto.randomUUID());
  try {
    await trackReadingCall('narration','test',async()=>{
      const { uri } = await generateNarration(settings, id, 'This is a short reading test.');
      await readNarrationWave(Capacitor.convertFileSrc(uri)).catch(() => {
        throw Object.assign(new Error('设备未能读取旁白音频'), { kind: 'audio-decode' });
      });
    });
  } finally {
    await Filesystem.deleteFile({ path: path(id, 'wav'), directory }).catch(() => {});
  }
}

export const nativeWeeklyNarration = input => withAudioWrite(() => saveNarration(input));
async function saveNarration({ text, sentences,accent='us',voice='',regenerate=false,verifyOnly=false }) {
  if (!text || text.length > 1200 || text.split(/\s+/).length > 115) throw new Error('请把段落拆短');
  const id = await narrationId(text,accent,voice);
  const cached = await inspectWeeklyAudio(id);
  if (cached.meta) return cached.meta;
  const reuse=!regenerate&&['verify','mismatch'].includes(cached.status);
  if(cached.status==='pending')throw Error('上次生成尚未完成。请到「更多 → 准备文章」继续，避免重复计费。');
  if(verifyOnly&&!reuse)throw Error('本机录音已不可用；未提交新的生成请求。');
  const settings = await config(reuse?'verify':'narration');
  if (!reuse) await trackReadingCall('narration','learning',()=>generateNarration(settings,id,text,accent,voice));
  const file = reuse ? cached : await nativeVoice.inspectNarration({id});
  if (!file.uri) throw Error('旁白下载不完整，不能离线播放。');
  const {uri}=file;
  const audioUrl = Capacitor.convertFileSrc(uri);
  try {
    const wave = await readNarrationWave(audioUrl);
    const samples = new Float32Array(wave.length);
    for (let channel = 0; channel < wave.numberOfChannels; channel++) {
      const data = wave.getChannelData(channel);
      for (let i = 0; i < data.length; i++) samples[i] += data[i] / wave.numberOfChannels;
    }
    const pcm = pcm16(samples);
    const cuts=await trackReadingCall('verify','learning',async()=>{
      const result=await nativeVoice.verifyNarration({apiKey:settings.speechApiKey,region:settings.region,pcm}).catch(error=>{throw voiceFailure(error,'verify',settings);});
      return alignWeeklyNarration({text,sentences,duration:wave.duration,result});
    });
    const meta = { id, duration: wave.duration, cuts, bytes:file.size,cutVersion:2 };
    await Filesystem.writeFile({ path: path(id, 'json'), directory, encoding: Encoding.UTF8, data: JSON.stringify(meta), recursive: true })
      .catch(() => { throw new Error('旁白未能保存到本机。请检查剩余存储空间，再重试。'); });
    return { ...meta, audioUrl };
  } catch (error) {
    // A verifier/network/storage failure must not invalidate an already paid download.
    if(error.code==='WEEKLY_NARRATION_MISMATCH' || error.name==='EncodingError' || error.message?.includes('超出旁白复核长度'))
      await Filesystem.writeFile({path:path(id,'json'),directory,encoding:Encoding.UTF8,data:JSON.stringify({id,rejected:true,bytes:file.size})});
    throw error;
  }
}

async function tutor(stage, instructions, input, settings) {
  let answer;
  if (settings.tutorProvider === 'gemini') {

    const result = await CapacitorHttp.post(geminiTutorRequest(settings.textModel, settings.tutorApiKey, instructions, input))
      .catch(() => { throw weeklyFailure(stage, settings, { reason: 'network' }); });
    if (result.status < 200 || result.status >= 300) {
      const err = result.data?.error;
      const regionBlocked = result.status === 400 && err?.status === 'FAILED_PRECONDITION' &&
        /location.*not supported/i.test(err.message || '');
      throw weeklyFailure(stage, settings, {status:result.status, reason:regionBlocked ? 'unsupported_region' : undefined});
    }
    try { answer = geminiTutorAnswer(result.data); }
    catch (e) { throw weeklyFailure(stage, settings, { reason:e.message }); }
  } else {
  const payload = await arkPost(settings, stage, 'responses', {
    model: settings.textModel, store: false, max_output_tokens: ['analysis','explanation'].includes(stage) ? 2200 : 700, thinking: { type: 'disabled' },
    instructions, input,...(instructions===prelistenInstructions?{text:prelistenFormat}:{}),
  }, 25_000);
  if (payload?.status === 'incomplete') throw weeklyFailure(stage, settings, { reason: 'incomplete' });
  if (payload?.status !== 'completed' || !Array.isArray(payload.output)) {
    throw weeklyFailure(stage, settings, { reason: 'response' });
  }
  answer = payload.output.flatMap(x => Array.isArray(x?.content) ? x.content : [])
    .filter(x => x?.type === 'output_text' && typeof x.text === 'string').map(x => x.text).join('');
  }
  let result;
  try { result = JSON.parse(answer.trim().replace(/^```(?:json)?\s*|\s*```$/g, '')); }
  catch { throw weeklyFailure(stage, settings, { reason: 'response' }); }
  if (!result || typeof result !== 'object' || Array.isArray(result)) {
    throw weeklyFailure(stage, settings, { reason: 'response' });
  }
  return result;
}

async function weeklyFocus(text, settings) {
  const answer = await tutor('focus', weeklyFocusInstructions, text, settings);
  const focus = cleanWeeklyFocus(answer, text);
  if (!focus.point || !Array.isArray(answer.phrases)) throw weeklyFailure('focus', settings, { reason: 'response' });
  return focus;
}

export async function probeWeeklyText(settings) {
  await trackReadingCall('focus','test',()=>weeklyFocus('The team had to make do with a small budget.', settings));
}

export async function nativeWeeklyFocus({ text }) {
  const s=await config('focus');return trackReadingCall('focus','learning',()=>weeklyFocus(text,s));
}

export async function nativeWeeklyBriefs(texts) {
  const settings=await config('focus');
  return trackReadingCall('focus','learning',async()=>checkedBriefs(await tutor('focus',briefInstructions,JSON.stringify(texts.map((text,i)=>({i,text}))),settings),texts.length));
}
export async function nativeUnitReview(batch,provider){
  try{
    const settings=await config('segmentation',provider);
    return await trackReadingCall('segmentation','learning',async()=>modelUnitResult(batch,
      await tutor('segmentation',unitInstructions,modelUnitInput(batch),settings)));
  }catch(e){
    const s=await weeklyConfig();
    e.offerArk=!provider&&s.tutorProvider==='gemini'&&Boolean(s.arkApiKey);throw e;
  }
}
export async function nativeFeedback(body){
  const input=feedbackInput(body),settings=await config('explanation');
  return trackReadingCall('feedback','learning',async()=>checkedFeedback(await tutor('explanation',feedbackInstructions,tutorPayload(input),settings),input.sentences));
}
export async function nativeWeeklyAnalysis(p,prior) {
  const settings=await config('analysis');
  return trackReadingCall('analysis','learning',async()=>requestAnalysis(p,(prompt,input)=>tutor('analysis',prompt,input,settings),prior));
}
export async function nativePrelisten(text,learner){
  const settings=await config('focus');
  return trackReadingCall('focus','learning',async()=>checkedPreview(await tutor('focus',prelistenInstructions,previewInput(text,learner),settings),text,learner));
}

export async function nativeWeeklyLesson({ quote, sentence }) {
  const settings=await config('lesson');
  return trackReadingCall('lesson','learning',async()=>cleanWeeklyLesson(await tutor('lesson', weeklyLessonInstructions, JSON.stringify({ quote, sentence }), settings), quote, sentence));
}

export async function nativeWeeklyExplanation(body) {
  const input = explanationInput(body);
  const settings=await config('explanation');
  return trackReadingCall('explanation','learning',async()=>checkedExplanation(await tutor('explanation',input.mode==='revise'?revisionInstructions:explanationInstructions, JSON.stringify(input), settings),input));
}

export async function nativeWeeklySpeak(text, signal, onAudio, settings) {
  const purpose=settings?'test':'learning';
  settings ??= await config('speak');
  const id = crypto.randomUUID();
  const listener = await nativeVoice.addListener('chunk', event => {
    if (!signal.aborted && event.id === id) onAudio(Uint8Array.from(atob(event.audio), char => char.charCodeAt(0)));
  });
  const stop = () => nativeVoice.stop({ id }).catch(() => {});
  try {
    if (signal.aborted) return;
    signal.addEventListener('abort', stop, { once: true });
    await trackReadingCall('speak',purpose,()=>nativeVoice.speak({id,apiKey:settings.speechApiKey,region:settings.region,text})
      .catch(error=>{throw voiceFailure(error,'speak',settings);}));
  } finally {
    signal.removeEventListener('abort', stop);
    await listener.remove();
  }
}
