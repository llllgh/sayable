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
import {unitInstructions,modelUnitInput,modelUnitResult} from '../js/reading-units.js';
import { weeklyGeminiModel, geminiTutorRequest, geminiTutorAnswer } from '../js/weekly-gemini.js';
import { revisionInstructions,explanationInput, explanationInstructions, checkedExplanation } from '../js/weekly-explanation.js';

const base = '/__weekly/';
import {tokens as words,alignWeeklyNarration} from '../js/weekly-source.js';
import {verifyRegionalPcm} from './weekly-dev-asr.js';
import {validAccent,normalizeVoice,narrationKey,narrationPrompt} from '../js/narration-accent.js';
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
  if (result.status !== 0 || !result.stdout?.length) throw fail(502, output.includes('mp3')?'旁白无法转为 MP3':'旁白 WAV 无法解码');
  return result.stdout;
}

const seconds = value => Number(String(value ?? '0').replace(/s$/, ''));

async function downloadWave(url) {
  // Only retry the existing download. Never repeat the billable generation POST.
  const limit = 20_000_000;
  for(let attempt=0;attempt<2;attempt++){
    try{
      const res=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(90_000)});
      if(!res.ok)throw fail(502,'旁白下载失败（HTTP '+res.status+'）');
      if(Number(res.headers.get('content-length'))>limit)throw fail(502,'旁白下载文件过大');
      const chunks=[];let size=0;
      for await(const chunk of res.body){
        if((size+=chunk.length)>limit)throw fail(502,'旁白下载文件过大');
        chunks.push(chunk);
      }
      return Buffer.concat(chunks,size);
    }catch(error){
      if(error.status)throw error;
      if(attempt)throw fail(502,'旁白已生成，但录音下载中断。');
    }
  }
}

async function narration(text, sentences, env, accent, voice='') {
  if(env.region==='cn' && (!env.ARK_API_KEY||!env.AUDIO_MODEL_ID||!env.SPEECH_API_KEY))
    throw fail(503,'请在 .env 的 Volcengine 栏填写方舟 Key、旁白模型和语音 Key。');
  if (!env.ARK_API_KEY || !env.AUDIO_MODEL_ID || (env.region!=='cn' && !env.GOOGLE_SPEECH_API_KEY)) {
    throw fail(503, '缺少旁白生成或转写复核配置');
  }
  const response = await post(`${env.ark}/contents/generations`, {
    model: env.AUDIO_MODEL_ID,
    content: [{ type: 'text', text: narrationPrompt(text,accent,voice) }],
    output_format: 'wav', audio_config: { sample_rate: 44100 },
  }, { Authorization: `Bearer ${env.ARK_API_KEY}` }, 150_000).catch(e=>{
    throw fail(502,e.status?'旁白生成：'+e.message:'旁白生成请求未收到完整响应，请先检查网络。');
  });
  const payload = await response.json().catch(()=>{throw fail(502,'旁白生成服务返回的数据不完整');});
  let wav;
  for (const value of strings(payload.content)) {
    if (!web(value)) continue;
    const bytes = await downloadWave(value);
    if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WAVE') { wav = bytes; break; }
  }
  if (!wav) throw fail(502, '服务未返回可播放的旁白');
  const pcm = ffmpeg(wav, ['-ac', '1', '-ar', '16000', '-f', 's16le']);
  const duration = pcm.length / 32000;
  if (duration > 59) throw fail(422, '旁白超过单段校验上限，请把这一段拆短');
  if(env.region==='cn'){
    const result=await verifyRegionalPcm(env.cnAsrUrl,env.SPEECH_API_KEY,pcm);
    let cuts;try{cuts=alignWeeklyNarration({text,sentences,duration,result});}
    catch{throw fail(422,'旁白和原文的自动复核未对上');}
    return {duration,cuts,audio:ffmpeg(wav,['-codec:a','libmp3lame','-b:a','128k','-f','mp3'])};
  }
  const checked = await post('https://speech.googleapis.com/v1/speech:recognize', {
    config: { languageCode: {us:'en-US',gb:'en-GB',au:'en-AU',sg:'en-SG',ja:'en-US',ko:'en-US',in:'en-IN'}[accent], sampleRateHertz: 16000, encoding: 'LINEAR16', enableWordTimeOffsets: true },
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
  if (!env.ARK_API_KEY || !env.ARK_MODEL_ID) throw fail(503,'请在 .env 当前地区栏填写方舟 Key 和文本模型。');
  const response = await post(`${env.ark}/responses`, {
    model: env.ARK_MODEL_ID, store: false, max_output_tokens: [analysisInstructions, explanationInstructions].includes(instructions) ? 2200 : 700, thinking: { type: 'disabled' },
    instructions, input,...(instructions===prelistenInstructions?{text:prelistenFormat}:{}),
  }, { Authorization: `Bearer ${env.ARK_API_KEY}` }, 20_000);
  const payload = await response.json();
  const answer = payload.output?.flatMap(x => x.content ?? []).filter(x => x.type === 'output_text').map(x => x.text).join('');
  try { return JSON.parse((answer || '').trim().replace(/^```(?:json)?\s*|\s*```$/g, '')); }
  catch { throw fail(502, '学习内容未生成，可以重试'); }
}

export function weeklyReadingLocal(root, readProfile) {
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
      function profile(){
        try{return readProfile(root);}catch{throw fail(503,'无法读取本机配置：请检查 .env 的 LOCUE_REGION（byteplus 或 volcengine）。旧配置请运行 npm run config:migrate。');}
      }
      try{server.config.logger.info('[Locue] .env → '+profile().account);}
      catch(e){server.config.logger.warn('[Locue] '+e.message);}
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
          // Read a single consistent profile per operation, even if the editor saves mid-request.
          const env=profile();
          if (req.method === 'GET') {
            if (path === 'pricing-models') return emit(res, { region: env.region, model: env.AUDIO_MODEL_ID, textModel: env.WEEKLY_TUTOR_PROVIDER === 'ark' ? env.ARK_MODEL_ID : env.GEMINI_MODEL_ID || weeklyGeminiModel });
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
          const body = await jsonBody(req, ['explanation','segmentation'].includes(path) ? 64_000 : undefined);
          if(path==='segmentation'){
            const batch=body.units;
            if(!Array.isArray(batch)||!batch.length||batch.length>8||batch.some(g=>typeof g?.heading!=='string'||g.heading.length>100||
              !Array.isArray(g.blocks)||!g.blocks.length||g.blocks.length>105||g.blocks.some(b=>!Number.isSafeInteger(b?.end)||typeof b.text!=='string'||!b.text.trim())||
              g.blocks.map(b=>b.text).join(' ').length>1000||!Array.isArray(g.allowed)||!g.allowed.length||g.allowed.length>g.blocks.length||
              !g.allowed.every(n=>g.blocks.some(b=>b.end===n))))throw fail(400,'无效的分段候选');
            const clean=batch.map(({heading,allowed,blocks})=>({heading,allowed,blocks:blocks.map(({end,text})=>({end,text}))}));
            const useArk=body.provider==='ark',profile=useArk?{...env,WEEKLY_TUTOR_PROVIDER:'ark'}:env;
            try{return emit(res,modelUnitResult(clean,await tutor(unitInstructions,modelUnitInput(clean),profile)));}
            catch(e){const gem=profile.WEEKLY_TUTOR_PROVIDER!=='ark';return emit(res,{
              error:(gem?'Gemini':'方舟')+' 分段复核未完成：'+e.message.replace('语音或文本服务暂不可用','文本服务暂不可用'),offerArk:gem&&Boolean(env.ARK_API_KEY&&env.ARK_MODEL_ID)
            },502);}
          }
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
            if (!env.TTS_VOICE_API_KEY) throw fail(503,'请在 .env 当前地区栏填写语音服务的 Key。');
            const upstream = await post(env.ttsUrl, {
              text, model_id: env.ttsModel, language_code: 'en',
              output_format: { format: 'pcm', sample_rate: 24000 },
            }, { 'X-Api-Key': env.TTS_VOICE_API_KEY }, 35_000);
            res.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' });
            res.flushHeaders();
            return await pipeline(Readable.fromWeb(upstream.body), res);
          }
          if (path !== 'narration') throw fail(404, '找不到此操作');
          const accent=body.accent??'us';
          if(!validAccent(accent))throw fail(400,'不支持的旁白口音');
          const voice=normalizeVoice(accent,body.voice??'');
          const text = input(body, 1200), id = hash(narrationKey(text,accent,voice));
          if (words(text).length > 115) throw fail(400, '请把段落拆短');
          if (!Array.isArray(body.sentences) || !body.sentences.length || !body.sentences.every(x => typeof x === 'string' && x.trim())
            || body.sentences.join(' ') !== text) throw fail(400, '句子与原文不一致');
          const existing = metadata(id);
          if (existing) return emit(res, existing);
          if (!pending.has(id)) {
            if (pending.size >= 2) throw fail(429, '已有两段在准备，请稍后重试');
            pending.set(id, narration(text, body.sentences, env, accent, voice).then(({ audio, ...meta }) => {
              const result = { id, ...meta, bytes:audio.length,cutVersion:2 };
              try{
                mkdirSync(storage, { recursive: true });
                writeFileSync(join(storage, `${id}.mp3`), audio);
                writeFileSync(join(storage, `${id}.json`), JSON.stringify(result));
              }catch{throw fail(500,'已核对旁白，但无法写入本地缓存。请检查剩余空间。');}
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
