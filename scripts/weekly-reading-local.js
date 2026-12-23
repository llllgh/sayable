import { createHash } from 'node:crypto';
import { createReadStream, mkdirSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { cleanWeeklyFocus, cleanWeeklyLesson, isWeeklyPhrase, weeklyFocusInstructions, weeklyLessonInstructions } from '../js/weekly-phrases.js';
import { briefInstructions, checkedBriefs } from '../js/weekly-offline-plan.js';
import {feedbackInput,checkedFeedback,feedbackInstructions,tutorPayload} from '../js/work-english.js';
import { analysisInstructions, requestAnalysis } from '../js/weekly-analysis.js';
import {prelistenInstructions,prelistenFormat,previewInput,checkedPreview,listeningProfile} from '../js/weekly-prelisten.js';
import { weeklyGeminiModel, geminiTutorRequest, geminiTutorAnswer } from '../js/weekly-gemini.js';
import { revisionInstructions,explanationInput, explanationInstructions, checkedExplanation } from '../js/weekly-explanation.js';

const base = '/__weekly/';
const ark = 'https://ark.ap-southeast.bytepluses.com/api/v3';
const voice = 'https://voice.ap-southeast-1.bytepluses.com/api/v3/text-to-speech/multi_male_ryan_v3_uranus_bigtts/streaming';
import {tokens as words} from '../js/weekly-source.js';
const sameWords = (a, b) => a.join('\0') === b.join('\0');
const hash = text => createHash('sha256').update(text).digest('hex');
const web = value => value && /^https:\/\/[^/@]+(?:\.bytepluses\.com|\.volces\.com|\.byteplus\.com|\.doubaocdn\.com)\//.test(value);

function fail(status, message) {
  return Object.assign(new Error(message), { status });
}

async function post(url, body, headers, timeout) {
  const response = await fetch(url, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(timeout),
    headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
  });
  if (!response.ok) throw fail(502, `语音或文本服务暂不可用（HTTP ${response.status}）`);
  return response;
}

function input(body, max) {
  const text = typeof body.text === 'string' ? body.text.trim() : '';
  if (!text || text.length > max) throw fail(400, '请检查本次输入的长度');
  return text;
}

async function jsonBody(req, maxBytes = 24_000) {
  if (req.headers['content-type'] !== 'application/json') throw fail(415, '请求格式不正确');
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) throw fail(413, '内容过长');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) ?? {}; }
  catch { throw fail(400, '请求格式不正确'); }
}

function* strings(value) {
  if (typeof value === 'string') yield value;
  else if (value && typeof value === 'object') {
    for (const entry of Object.values(value)) yield* strings(entry);
  }
}

function ffmpeg(bytes, output) {
  const result = spawnSync('ffmpeg', ['-nostdin', '-loglevel', 'error', '-i', 'pipe:0', ...output, 'pipe:1'], {
    input: bytes, maxBuffer: 20_000_000, timeout: 15_000,
  });
  if (result.status !== 0 || !result.stdout?.length) throw fail(502, '音频无法解码');
  return result.stdout;
}

const seconds = value => Number(String(value ?? '0').replace(/s$/, ''));

async function narration(text, sentences, env) {
  if (!env.ARK_API_KEY || !env.AUDIO_MODEL_ID || !env.GOOGLE_SPEECH_API_KEY) {
    throw fail(503, '缺少旁白生成或转写复核配置');
  }
  const response = await post(`${ark}/contents/generations`, {
    model: env.AUDIO_MODEL_ID,
    content: [{ type: 'text', text: 'A single American English narrator reads the passage verbatim at a steady audiobook pace. Voice only, with no music, sound effects or added words. Read only this passage:\n\n' + text }],
    output_format: 'wav', audio_config: { sample_rate: 44100 },
  }, { Authorization: `Bearer ${env.ARK_API_KEY}` }, 150_000);
  const payload = await response.json();
  let wav;
  for (const value of strings(payload.content)) {
    if (!web(value)) continue;
    const file = await fetch(value, { redirect: 'error', signal: AbortSignal.timeout(20_000) });
    if (!file.ok || Number(file.headers.get('content-length')) > 20_000_000) continue;
    const bytes = Buffer.from(await file.arrayBuffer());
    if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WAVE') { wav = bytes; break; }
  }
  if (!wav) throw fail(502, '服务未返回可播放的旁白');
  const pcm = ffmpeg(wav, ['-ac', '1', '-ar', '16000', '-f', 's16le']);
  const duration = pcm.length / 32000;
  if (duration > 59) throw fail(422, '旁白超过单段校验上限，请把这一段拆短');
  const checked = await post('https://speech.googleapis.com/v1/speech:recognize', {
    config: { languageCode: 'en-US', sampleRateHertz: 16000, encoding: 'LINEAR16', enableWordTimeOffsets: true },
    audio: { content: pcm.toString('base64') },
  }, { 'x-goog-api-key': env.GOOGLE_SPEECH_API_KEY }, 25_000);
  const results = (await checked.json()).results || [];
  const alternatives = results.flatMap(item => item.alternatives?.slice(0, 1) ?? []);
  if (!sameWords(words(text), words(alternatives.map(x => x.transcript).join(' ')))) {
    throw fail(422, '旁白和原文的自动复核未对上，可稍后重试本段');
  }
  const marks = alternatives.flatMap(x => x.words ?? []).flatMap(w =>
    words(w.word).map(token => ({ token, start: seconds(w.startTime), end: seconds(w.endTime) })));
  let cursor = 0;
  const timings = sameWords(words(text), marks.map(w => w.token)) ? sentences.map(sentence => {
    const count = words(sentence).length;
    const start = marks[cursor]?.start;
    const end = marks[cursor + count - 1]?.end;
    cursor += count;
    return [start, end];
  }) : [];
  const valid = timings.length === sentences.length && timings.every(([a, b], i) =>
    Number.isFinite(a) && Number.isFinite(b) && a >= 0 && b > a && b <= duration + 0.1
    && (i === 0 || a >= timings[i - 1][1]));
  const cuts = valid ? [
    0, ...timings.slice(1).map(([start], i) => (start + timings[i][1]) / 2), duration,
  ].slice(0, timings.length + 1) : [];
  return { duration, cuts, audio: ffmpeg(wav, ['-codec:a', 'libmp3lame', '-b:a', '128k', '-f', 'mp3']) };
}

async function tutor(instructions, input, env) {
  if (env.WEEKLY_TUTOR_PROVIDER !== 'ark') {
    if (!env.GEMINI_API_KEY) throw fail(503, '缺少本地 Gemini API Key');
    const req = geminiTutorRequest(env.GEMINI_MODEL_ID || weeklyGeminiModel, env.GEMINI_API_KEY, instructions, input);
    const response = await post(req.url, req.data, req.headers, req.readTimeout);
    const payload = await response.json();
    try { return JSON.parse(geminiTutorAnswer(payload)); }
    catch { throw fail(502, 'Gemini 未返回可用的精读内容'); }
  }
  if (!env.ARK_API_KEY || !env.ARK_MODEL_ID) throw fail(503, '缺少文章分析配置');
  const response = await post(`${ark}/responses`, {
    model: env.ARK_MODEL_ID, store: false, max_output_tokens: [analysisInstructions, explanationInstructions].includes(instructions) ? 2200 : 700, thinking: { type: 'disabled' },
    instructions, input,...(instructions===prelistenInstructions?{text:prelistenFormat}:{}),
  }, { Authorization: `Bearer ${env.ARK_API_KEY}` }, 20_000);
  const payload = await response.json();
  const answer = payload.output?.flatMap(x => x.content ?? []).filter(x => x.type === 'output_text').map(x => x.text).join('');
  try { return JSON.parse((answer || '').trim().replace(/^```(?:json)?\s*|\s*```$/g, '')); }
  catch { throw fail(502, '学习内容未生成，可以重试'); }
}

export function weeklyReadingLocal(root, env) {
  const storage = join(root, '.locue-weekly');
  const pending = new Map();
  const emit = (res, value, status = 200) => {
    if (res.destroyed) return;
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify(value));
  };
  const metadata = id => {
    try {
      const meta=JSON.parse(readFileSync(join(storage, `${id}.json`), 'utf8'));
      const size=statSync(join(storage,`${id}.mp3`)).size;
      return size && meta.id===id && meta.duration>0 && (!meta.bytes || meta.bytes===size) ? meta : null;
    }
    catch { return null; }
  };
  return {
    name: 'locue-weekly-local',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (!req.url?.startsWith(base)) return next();
        const local = /^(127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/.test(req.socket.remoteAddress ?? '');
        const host = /^(localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/.test(req.headers.host ?? '');
        const browser = !req.headers.origin || req.headers.origin === `http://${req.headers.host}`;
        if (!local || !host || !browser || ['cross-site', 'same-site'].includes(req.headers['sec-fetch-site'])) {
          return emit(res, { error: '仅支持本机访问' }, 403);
        }
        const path = req.url.slice(base.length);
        try {
          if (req.method === 'GET') {
            if (path === 'pricing-models') return emit(res, { region: 'global', model: env.AUDIO_MODEL_ID, textModel: env.WEEKLY_TUTOR_PROVIDER === 'ark' ? env.ARK_MODEL_ID : env.GEMINI_MODEL_ID || weeklyGeminiModel });
            if (path === 'episode') {
              try { return emit(res, JSON.parse(readFileSync(join(storage, 'episode.json'), 'utf8'))); }
              catch (error) {
                if (error.code === 'ENOENT') throw fail(404, '本地首期素材还没准备好');
                throw error;
              }
            }
            const match = /^(meta|audio)\/([a-f0-9]{64})$/.exec(path);
            if (!match) throw fail(404, '没有这段录音');
            const [, kind, id] = match;
            const meta = metadata(id);
            if (!meta) throw fail(404, '旁白尚未生成');
            if (kind === 'meta') return emit(res, meta);
            const file = join(storage, `${id}.mp3`);
            const size = statSync(file).size;
            const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
            if (range) {
              const start = Number(range[1]);
              const end = Math.min(range[2] ? Number(range[2]) : size - 1, size - 1);
              if (start > end) { res.writeHead(416, { 'content-range': `bytes */${size}` }); return res.end(); }
              res.writeHead(206, { 'content-type': 'audio/mpeg', 'accept-ranges': 'bytes',
                'content-range': `bytes ${start}-${end}/${size}`, 'content-length': end - start + 1 });
              return await pipeline(createReadStream(file, { start, end }), res);
            }
            res.writeHead(200, { 'content-type': 'audio/mpeg', 'accept-ranges': 'bytes', 'content-length': size });
            return await pipeline(createReadStream(file), res);
          }
          if (req.method !== 'POST') throw fail(405, '不支持的请求');
          const body = await jsonBody(req, path === 'explanation' ? 64_000 : undefined);
          if(path==='feedback'){const f=feedbackInput(body);return emit(res,checkedFeedback(await tutor(feedbackInstructions,tutorPayload(f),env),f.sentences));}
          if (path === 'explanation') {
            let input;
            try { input = explanationInput(body); }
            catch (error) { throw fail(400, error.message); }
            const answer = await tutor(input.mode==='revise'?revisionInstructions:explanationInstructions, JSON.stringify(input), env);
            try { return emit(res, checkedExplanation(answer,input)); }
            catch (error) { throw fail(502, error.message); }
          }
          if(path==='analysis'){
            const text=input(body,1200),s=body.sentences;
            if(!Array.isArray(s)||!s.length||!s.every(x=>typeof x==='string'&&x.trim())||s.join(' ')!==text)throw fail(400,'段落与原文不符');
            return emit(res,await requestAnalysis({text,sentences:s},(prompt,input)=>tutor(prompt,input,env),body.prior));
          }
          if(path==='prelisten'){
            const text=input(body,1200),learner=listeningProfile({englishLevel:{cefr:body.learner?.level},vocabularySize:body.learner?.vocabularySize});
            return emit(res,checkedPreview(await tutor(prelistenInstructions,previewInput(text,learner),env),text,learner));
          }
          if(path==='briefs') {
            if(!Array.isArray(body.texts) || !body.texts.length || body.texts.length>4 || body.texts.some(t=>typeof t!=='string' || !t.trim() || t.length>1200)) throw fail(400,'无效段落');
            return emit(res,checkedBriefs(await tutor(briefInstructions,JSON.stringify(body.texts.map((text,i)=>({i,text}))),env),body.texts.length));
          }
          if (path === 'focus') {
            const text = input(body, 1200);
            return emit(res, cleanWeeklyFocus(await tutor(weeklyFocusInstructions, text, env), text));
          }
          if (path === 'lesson') {
            const sentence = input({ text: body.sentence }, 1200);
            const quote = body.quote;
            if (!isWeeklyPhrase(sentence, quote)) throw fail(400, '请选择原句中的词或短语');
            const lesson = await tutor(weeklyLessonInstructions, JSON.stringify({ quote, sentence }), env);
            return emit(res, cleanWeeklyLesson(lesson, quote, sentence));
          }
          if (path === 'speak') {
            const text = input(body, 550);
            if (!env.TTS_VOICE_API_KEY) throw fail(503, '尚未配置即时朗读');
            const upstream = await post(voice, {
              text, model_id: 'dola-seed-tts-3.0', language_code: 'en',
              output_format: { format: 'pcm', sample_rate: 24000 },
            }, { 'X-Api-Key': env.TTS_VOICE_API_KEY }, 35_000);
            res.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' });
            res.flushHeaders();
            return await pipeline(Readable.fromWeb(upstream.body), res);
          }
          if (path !== 'narration') throw fail(404, '找不到此操作');
          const text = input(body, 1200), id = hash(text);
          if (words(text).length > 115) throw fail(400, '请把段落拆短');
          if (!Array.isArray(body.sentences) || !body.sentences.length || !body.sentences.every(x => typeof x === 'string' && x.trim())
            || body.sentences.join(' ') !== text) throw fail(400, '句子与原文不一致');
          const existing = metadata(id);
          if (existing) return emit(res, existing);
          if (!pending.has(id)) {
            if (pending.size >= 2) throw fail(429, '已有两段在准备，请稍后重试');
            pending.set(id, narration(text, body.sentences, env).then(({ audio, ...meta }) => {
              mkdirSync(storage, { recursive: true });
              writeFileSync(join(storage, `${id}.mp3`), audio);
              const result = { id, ...meta, bytes:audio.length };
              writeFileSync(join(storage, `${id}.json`), JSON.stringify(result));
              return result;
            }).finally(() => pending.delete(id)));
          }
          return emit(res, await pending.get(id));
        } catch (error) {
          if (!res.headersSent) emit(res, { error: error.status ? error.message :
            error.code === 'ENOENT' ? '本地素材还没准备好' : '暂时无法完成，请重试' }, error.status ?? 502);
          else if (!res.writableEnded) res.end();
        }
      });
    },
  };
}
