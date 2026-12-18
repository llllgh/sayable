import { Capacitor, CapacitorHttp, registerPlugin } from '@capacitor/core';
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem';
import { weeklyConfig } from './weekly-config.js';
import { alignWeeklyNarration, weeklyHash } from './weekly-source.js';
import { cleanWeeklyFocus, cleanWeeklyLesson, weeklyFocusInstructions, weeklyLessonInstructions } from './weekly-phrases.js';
import { weeklyFailure } from './weekly-errors.js';

const voice = registerPlugin('WeeklyVoice');
const directory = Directory.Data;
export const weeklyNativeFolder = 'weekly-reading';
const path = (id, ext) => `${weeklyNativeFolder}/${id}.${ext}`;

async function config(stage) {
  const value = await weeklyConfig();
  if (stage !== 'speak' && !value.arkApiKey) throw weeklyFailure(stage, value, { reason: 'missing' });
  if (['narration', 'speak'].includes(stage) && !value.speechApiKey) {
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

export async function nativeWeeklyAudioMeta(id) {
  try {
    const [file, { uri }] = await Promise.all([
      Filesystem.readFile({ path: path(id, 'json'), directory, encoding: Encoding.UTF8 }),
      Filesystem.stat({ path: path(id, 'wav'), directory }),
    ]);
    return { ...JSON.parse(file.data), audioUrl: Capacitor.convertFileSrc(uri) };
  } catch { return null; }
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

async function generateNarration(settings, id, text) {
  const payload = await arkPost(settings, 'narration', 'contents/generations', {
    model: settings.model,
    content: [{ type: 'text', text: 'A single American English narrator reads the passage verbatim at a steady audiobook pace. Voice only, with no music, sound effects or added words. Read only this passage:\n\n' + text }],
    output_format: 'wav', audio_config: { sample_rate: 44100 },
  }, 150_000);
  const url = audioLink(payload);
  return voice.downloadNarration({ id, url }).catch(error => {
    const kind = error?.message?.includes('下载失败') ? 'audio-download' : 'audio-file';
    throw Object.assign(new Error('旁白下载或文件校验失败，请重试。'), { kind });
  });
}

async function readNarrationWave(audioUrl) {
  const response = await fetch(audioUrl);
  if (!response.ok) throw new Error('无法打开本机旁白文件');
  const wave = await new OfflineAudioContext(1, 1, 16_000).decodeAudioData(await response.arrayBuffer());
  if (wave.duration < 0.1 || wave.duration > 59) throw new Error('这一段超出旁白复核长度，请拆短');
  return wave;
}

export async function probeWeeklyNarration(settings) {
  const id = await weeklyHash(crypto.randomUUID());
  try {
    const { uri } = await generateNarration(settings, id, 'This is a short reading test.');
    await readNarrationWave(Capacitor.convertFileSrc(uri)).catch(() => {
      throw Object.assign(new Error('设备未能读取旁白音频'), { kind: 'audio-decode' });
    });
  } finally {
    await Filesystem.deleteFile({ path: path(id, 'wav'), directory }).catch(() => {});
  }
}

export async function nativeWeeklyNarration({ text, sentences }) {
  if (!text || text.length > 1200 || text.split(/\s+/).length > 115) throw new Error('请把段落拆短');
  const id = await weeklyHash(text);
  const cached = await nativeWeeklyAudioMeta(id);
  if (cached) return cached;
  const settings = await config('narration');
  const { uri } = await generateNarration(settings, id, text);
  const audioUrl = Capacitor.convertFileSrc(uri);
  try {
    const wave = await readNarrationWave(audioUrl);
    const samples = new Float32Array(wave.length);
    for (let channel = 0; channel < wave.numberOfChannels; channel++) {
      const data = wave.getChannelData(channel);
      for (let i = 0; i < data.length; i++) samples[i] += data[i] / wave.numberOfChannels;
    }
    const result = await voice.verifyNarration({ apiKey: settings.speechApiKey, region: settings.region, pcm: pcm16(samples) })
      .catch(error => { throw voiceFailure(error, 'verify', settings); });
    const cuts = alignWeeklyNarration({ text, sentences, duration: wave.duration, result });
    const meta = { id, duration: wave.duration, cuts };
    await Filesystem.writeFile({ path: path(id, 'json'), directory, encoding: Encoding.UTF8, data: JSON.stringify(meta), recursive: true })
      .catch(() => { throw new Error('旁白未能保存到本机。请检查剩余存储空间，再重试。'); });
    return { ...meta, audioUrl };
  } catch (error) {
    await Filesystem.deleteFile({ path: path(id, 'wav'), directory }).catch(() => {});
    throw error;
  }
}

async function tutor(stage, instructions, input, settings) {
  const payload = await arkPost(settings, stage, 'responses', {
    model: settings.textModel, store: false, max_output_tokens: 700, thinking: { type: 'disabled' },
    instructions, input,
  }, 25_000);
  if (payload?.status === 'incomplete') throw weeklyFailure(stage, settings, { reason: 'incomplete' });
  if (payload?.status !== 'completed' || !Array.isArray(payload.output)) {
    throw weeklyFailure(stage, settings, { reason: 'response' });
  }
  const answer = payload.output.flatMap(x => Array.isArray(x?.content) ? x.content : [])
    .filter(x => x?.type === 'output_text' && typeof x.text === 'string').map(x => x.text).join('');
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
  await weeklyFocus('The team had to make do with a small budget.', settings);
}

export async function nativeWeeklyFocus({ text }) {
  return weeklyFocus(text, await config('focus'));
}

export async function nativeWeeklyLesson({ quote, sentence }) {
  return cleanWeeklyLesson(await tutor('lesson', weeklyLessonInstructions, JSON.stringify({ quote, sentence }), await config('lesson')), quote, sentence);
}

export async function nativeWeeklySpeak(text, signal, onAudio, settings) {
  settings ??= await config('speak');
  const id = crypto.randomUUID();
  const listener = await voice.addListener('chunk', event => {
    if (!signal.aborted && event.id === id) onAudio(Uint8Array.from(atob(event.audio), char => char.charCodeAt(0)));
  });
  const stop = () => voice.stop({ id }).catch(() => {});
  try {
    if (signal.aborted) return;
    signal.addEventListener('abort', stop, { once: true });
    await voice.speak({ id, apiKey: settings.speechApiKey, region: settings.region, text })
      .catch(error => { throw voiceFailure(error, 'speak', settings); });
  } finally {
    signal.removeEventListener('abort', stop);
    await listener.remove();
  }
}
