import { $, esc, toast } from './ui.js';
import { addItem } from './store.js';
import { MAX_WEEKLY_SOURCE_CHARACTERS, parseWeeklySource, readWeeklySourceFile, validateWeeklySource, weeklyHash } from './weekly-source.js';
import { cleanWeeklyFocus, isWeeklyPhrase, recallAnswer, weeklyPhraseOffset } from './weekly-phrases.js';
import { nativeWeeklyReading, weeklyConfig } from './weekly-config.js';
import { serviceSetup } from './service-setup.js';
import { nativeWeeklyAudioMeta, nativeWeeklyFocus, nativeWeeklyLesson, nativeWeeklyNarration, nativeWeeklySpeak } from './weekly-native.js';
import { estimateWeeklyBatch, planWeeklyBatch, runWeeklyBatch } from './weekly-batch.js';
import './weekly-reading.css';

const api = '/__weekly/';
const storageKey = 'locue-weekly-pilot-v1';
const metadata = new Map();
const narrationTasks = new Map();
const focusTasks = new Map();
const speechCache = new Map();
let dispose;
let audioContext;
let lastPositions;

function load() {
  try { return JSON.parse(localStorage.getItem(storageKey)) || {}; }
  catch { return {}; }
}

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
  const matches = phrases.map((p, i) => ({ i, quote: p.quote, start: weeklyPhraseOffset(text, p.quote) }))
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

export async function viewWeeklyReading(app) {
  leaveWeeklyReading();
  app.innerHTML = '<div class="view"><p role="status">正在打开本周文章…</p></div>';
  const lifetime = new AbortController();
  const alive = () => !lifetime.signal.aborted && app.dataset.route === 'weekly';
  const state = lastPositions ??= load();
  const voiceNodes = new Set();
  const lessonRequests = new Map();
  const exercises = new Map();
  let refreshLesson = () => {};
  let refreshPassage = () => {};
  let batch;
  let reading = false, practiceTop = 0;
  let speedOpen = false;
  let rate = typeof state.rate === 'number' && state.rate >= 0.5 && state.rate <= 2 ? state.rate : 1;
  const rateLabel = () => `${rate.toFixed(2)}×`;
  const setNarrationRate = audio => {
    audio.preservesPitch = true;
    audio.defaultPlaybackRate = rate;
    audio.playbackRate = rate;
  };
  let mountedAudio, stopTimeTimer, speakAbort, version = 0;
  let episode, key = 'episode-01', selected, notice = '', continuous = false, playerState = 'idle';
  state.progress ??= {};
  state.focus ??= {};
  state.lessons ??= {};
  function save() {
    try { localStorage.setItem(storageKey, JSON.stringify(state)); return true; }
    catch { toast('本机空间不足，本次进度无法保存'); return false; }
  }
  const stopSpeech = () => {
    speakAbort?.abort();
    speakAbort = null;
    for (const source of voiceNodes) {
      try { source.stop(); } catch { /* Already ended. */ }
      source.disconnect();
    }
    voiceNodes.clear();
  };
  function stopNarration() {
    clearInterval(stopTimeTimer);
    mountedAudio?.pause();
    mountedAudio?.removeAttribute('src');
    mountedAudio?.load();
    mountedAudio = null;
  }
  window.addEventListener('pagehide', save, { signal: lifetime.signal });
  dispose = () => { save(); lifetime.abort(); stopSpeech(); stopNarration(); };

  if (nativeWeeklyReading) {
    let config;
    try { config = await weeklyConfig(); } catch {
      if (alive()) app.innerHTML = '<div class="view"><h1>每周精读</h1><p>无法读取本机配置，请重试。</p></div>';
      return;
    }
    if (!alive()) return;
    if (!config.arkApiKey || !config.speechApiKey) {
      const missing = [!config.arkApiKey ? '方舟 API Key' : '', !config.speechApiKey ? '语音 API Key' : ''].filter(Boolean).join('、');
      app.innerHTML = `<div class="view weekly-reading"><h1>每周精读</h1><p>请填写${missing}后开始精读。</p>
        <button type="button" class="btn btn-pri" id="weekly-configure">填写精读配置</button></div>`;
      $('#weekly-configure', app).onclick = () => serviceSetup(() => { if (alive()) void viewWeeklyReading(app); });
      return;
    }
  }
  try {
    if (state.custom && state.mode === 'custom') {
      episode = parseWeeklySource(state.custom);
      key = await weeklyHash(state.custom);
    } else if (!nativeWeeklyReading) {
      episode = await request('episode', { signal: lifetime.signal });
    }
  } catch (error) {
    if (error.status !== 404 || state.mode === 'custom') {
      if (alive()) app.innerHTML = `<div class="view"><h1 class="h-lg">每周精读</h1><p>${esc(error.message)}</p></div>`;
      return;
    }
  }
  if (!alive()) return;
  const progress = () => state.progress[key] ??= { index: episode.initial || 0, sentence: 0, mode: 'paragraph', understood: {}, drafts: {}, fullIndex: 0 };
  const current = () => episode.paragraphs[progress().index];
  if (episode) selected = progress().selected;
  const isCurrent = token => alive() && token === version;
  const localSections = () => episode.paragraphs.map((p, i) => p.section !== episode.paragraphs[i - 1]?.section
    ? { i, label: p.sectionNumber ? `${p.sectionNumber}. ${p.section}` : p.section || '正文' } : null).filter(Boolean);

  async function loadMeta(p, id) {
    id ??= await weeklyHash(p.text);
    if (!metadata.has(id)) {
      try {
        const value = nativeWeeklyReading ? await nativeWeeklyAudioMeta(id) : await request(`meta/${id}`);
        if (value) metadata.set(id, value);
      } catch { /* Not prepared yet. */ }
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
    button.textContent = { ark: '修改方舟 Key', speech: '检查语音配置', model: '检查旁白模型', 'tutor-model': '检查精读辅导模型' }[field];
    button.onclick = () => serviceSetup(() => {
      if (!alive()) return;
      if (onSaved) onSaved();
      else showStatus(target, '配置已保存，请重试。');
    }, { field, message: text, check: {
      narration: 'narration', focus: 'weekly-text', lesson: 'weekly-text',
      verify: 'asr', speak: 'weekly-tts',
    }[message.stage] });
  }

  function updateVoiceStatus(message, target = 'voice-status') {
    showStatus(target, message);
  }

  async function speak(text, status = 'voice-status') {
    if (!text.trim()) return;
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
      playerState = 'idle';
      renderControls();
      return;
    }
    stopNarration();
    playerState = 'waiting';
    renderControls();
    const meta = await loadMeta(p);
    if (!isCurrent(token) || playerState !== 'waiting') return;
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
    const audio = mountedAudio = new Audio(meta.audioUrl || `${api}audio/${meta.id}`);
    audio.preload = 'auto';
    setNarrationRate(audio);
    audio.currentTime = full ? Math.min(cursor.fullTime || 0, Math.max(0, meta.duration - 0.2)) : bounds[0];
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
      playerState = 'idle';
      continuous = false;
      notice = '旁白未能播放，请再试一次。';
      renderControls();
    }
  }

  function renderControls() {
    const play = $('#weekly-play', app), full = $('#weekly-full', app);
    if (play) {
      play.textContent = playerState === 'playing' && !continuous ? '暂停' : '播放';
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
    if (pos.index !== index) selected = undefined;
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
        state.focus[id] = focus;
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

  const batchBusy = () => ['scanning', 'preview', 'running', 'pausing'].includes(batch?.phase);
  function batchPanel() {
    const node = $('#weekly-batch', app);
    if (!node) return;
    const phase = batch?.phase;
    const ready = progress().batchReady;
    const open = $('#weekly-batch-open', node);
    open.hidden = batchBusy() || Boolean(ready);
    open.textContent = progress().batchStarted ? '继续准备整篇' : '准备整篇';
    const pause = $('#weekly-batch-pause', node);
    pause.hidden = phase !== 'running';
    const preview = $('#weekly-batch-preview', node);
    preview.hidden = phase !== 'preview';
    $('#weekly-read', node).hidden = phase === 'preview';
    const message = batch?.message || (ready ? '整篇已就绪' + (ready.unaligned ? ` · ${ready.unaligned} 段仅支持整段播放` : '') : '');
    showStatus('batch-status', batch?.error ? { message, field: batch.error.field, stage: batch.error.stage } : message, () => {
      if (!batch || batch.phase !== 'stopped') return;
      batch.message = '配置已保存。继续准备时会跳过已保存的内容。';
      batch.error = undefined;
      batchPanel();
    });
    if (phase !== 'preview' || preview.dataset.quote === String(batch.quoteId)) return;
    preview.dataset.quote = String(batch.quoteId);
    const quote = batch.estimate;
    const money = (range, digits = range[1] < 0.1 ? 3 : 2) => {
      if (range[1] < 0.001) return `低于 ${quote.symbol}0.001`;
      const [low, high] = range.map(value => value.toFixed(digits));
      if (Number(low) === 0) return `约 ${quote.symbol}${high} 以内`;
      return quote.symbol + (low === high ? low : `${low}–${high}`);
    };
    const details = [quote.focusCount && quote.focus, quote.audioCount && quote.audio, quote.audioCount && quote.asr];
    const digits = details.some(range => range && range[1] < 0.1) ? 3 : 2;
    const detailPrice = (count, range, idle, unknown) => !count ? idle : range ? money(range, digits) : unknown;
    const seconds = quote.minutes[1] < 1;
    const time = quote.minutes.map(value => seconds ? (value * 60).toFixed(0) : value.toFixed(1)).join('–');
    preview.querySelector('dl').innerHTML = `
      <div class="weekly-quote-total"><dt>预计总价</dt><dd>${quote.total ? money(quote.total) : '暂无法估算'}</dd></div>
      <div><dt>文本重点 <small>${quote.focusCount} 段</small></dt><dd>${detailPrice(quote.focusCount, quote.focus, '无需生成', '按接入点计费')}</dd></div>
      <div><dt>旁白 <small>${quote.audioCount} 段</small></dt><dd>${detailPrice(quote.audioCount, quote.audio, '无需生成', '按接入点计费')}</dd></div>
      <div><dt>转写核对</dt><dd>${detailPrice(quote.audioCount, quote.asr, '无需转写', '按语音服务计费')}</dd></div>`;
    preview.querySelector('.weekly-note').textContent = [
      quote.audioCount && `预计旁白约 ${time} ${seconds ? '秒' : '分钟'}`,
      quote.focusCount && !quote.focus && `预计文本输入约 ${quote.input.toLocaleString()} token，输出约 ${quote.output.map(value => value.toLocaleString()).join('–')} token`,
      '按需生成的词组练习和朗读另计',
      '费用按公开单价粗估，以账单为准',
    ].filter(Boolean).join('。') + '。';
  }

  let nextQuoteId = 0;
  async function previewBatch() {
    if (batchBusy()) return;
    const job = batch = { phase: 'scanning', message: '正在检查已准备的段落…', quoteId: ++nextQuoteId };
    const active = () => alive() && batch === job;
    batchPanel();
    refreshPassage();
    try {
      const [entries, config] = await Promise.all([
        planWeeklyBatch(episode.paragraphs, {
          hash: weeklyHash, active,
          hasFocus: (p, id) => Boolean((state.focus[id] ?? p.focus)?.point),
          hasAudio: id => loadMeta(null, id),
        }),
        nativeWeeklyReading ? weeklyConfig().then(value => ({ ...value, asr: 'seed-streaming' }))
          : request('pricing-models', { signal: lifetime.signal }).catch(() => ({})),
      ]);
      if (!active()) return;
      const ready = entries.reduce((sum, entry) => sum + (!entry.focus && !entry.audio ? entry.count : 0), 0);
      if (ready === episode.paragraphs.length) {
        progress().batchReady = { unaligned: entries.reduce((sum, entry) => sum + entry.unaligned, 0) };
        save();
        batch = undefined;
      } else {
        delete progress().batchReady;
        Object.assign(job, { phase: 'preview', entries, ready, estimate: estimateWeeklyBatch(entries, config),
          message: `共 ${episode.paragraphs.length} 段 · ${ready} 段已就绪，预估仅含待处理内容` });
      }
    } catch (error) {
      if (active()) Object.assign(job, { phase: 'stopped', message: error.message || '无法估算本篇费用，请重试。' });
    }
    if (alive()) { batchPanel(); refreshPassage(); }
  }

  async function startBatch() {
    if (batch?.phase !== 'preview') return;
    const job = batch, total = episode.paragraphs.length;
    const active = () => alive() && batch === job && job.phase === 'running';
    const showProgress = (done, _unaligned, mismatched = 0) => {
      if (!active()) return;
      job.message = `正在准备整篇 · ${job.ready + done} / ${total} 段已就绪` + (mismatched ? ` · ${mismatched} 段未通过核对` : '');
      batchPanel();
      refreshPassage();
    };
    progress().batchStarted = true;
    if (!save()) return;
    job.phase = 'running';
    showProgress(0);
    const result = await runWeeklyBatch(job.entries, {
      active, onProgress: showProgress,
      focus: (p, id) => (state.focus[id] ?? p.focus)?.point ? null : prepareFocus(p, id),
      audio: async (p, id) => {
        const cached = await loadMeta(p, id);
        return cached || (active() ? prepareAudio(p, id) : null);
      },
    });
    if (!alive() || job !== batch) return;
    if (result.failed) {
      job.error = result.error;
      job.message = `已暂停在第 ${result.paragraphNumber} 段。${result.error?.message || `${result.failed}失败，可以继续准备。`}`;
    } else if (job.phase === 'pausing') {
      job.message = '已暂停；继续时会跳过已保存的内容。';
    } else if (result.mismatched) {
      job.message = `${job.ready + result.done} / ${total} 段已就绪 · ${result.mismatched} 段旁白未通过核对，可继续补齐。`;
    } else {
      progress().batchReady = { unaligned: result.unaligned };
      save();
      job.message = '';
    }
    job.phase = 'stopped';
    batchPanel();
    refreshPassage();
  }

  function pauseBatch() {
    if (batch?.phase !== 'running') return;
    Object.assign(batch, { phase: 'pausing', message: '正在暂停，当前段处理完成后停止。' });
    batchPanel();
  }
  document.addEventListener('visibilitychange', () => { if (document.hidden) pauseBatch(); }, { signal: lifetime.signal });

  function showImport() {
    $('#weekly-import', app).hidden = false;
    $('#weekly-source', app).focus();
  }
  function importForm(collapsible) {
    return `<form id="weekly-import" ${collapsible ? 'hidden' : ''} class="weekly-import">
      <label for="weekly-source">文章原文</label>
      <div class="weekly-actions"><button type="button" class="btn" id="weekly-file-open">导入文件</button><span class="weekly-note">.txt / .md · UTF-8</span></div>
      <input id="weekly-file" type="file" accept=".txt,.md,text/plain,text/markdown" hidden>
      <textarea id="weekly-source" rows="7" placeholder="粘贴英文文章或双语原文" required>${esc(state.importDraft || '')}</textarea>
      <p class="weekly-note" id="weekly-source-count" aria-live="polite"></p>
      <div class="weekly-actions"><button class="btn btn-pri" type="submit">预览准备费用</button>${collapsible ? '<button type="button" class="btn-text" id="weekly-import-close">返回本篇</button>' : ''}</div>
      <p id="weekly-import-status" role="status"></p>
    </form>`;
  }
  function bindImport(token) {
    const source = $('#weekly-source', app);
    const status = $('#weekly-import-status', app);
    const form = $('#weekly-import', app);
    let draftTimer, fileVersion = 0;
    const updateCount = () => {
      $('#weekly-source-count', app).textContent = `${source.value.length.toLocaleString('zh-CN')} / 500,000 字符`;
      let error = '';
      try { validateWeeklySource(source.value); } catch (e) { error = e.message; }
      source.setCustomValidity(error);
      form.querySelector('[type="submit"]').disabled = Boolean(error);
      status.textContent = error;
      if (source.value.length <= MAX_WEEKLY_SOURCE_CHARACTERS) state.importDraft = source.value;
    };
    updateCount();
    $('#weekly-import-open', app)?.addEventListener('click', showImport);
    $('#weekly-import-close', app)?.addEventListener('click', () => { $('#weekly-import', app).hidden = true; });
    source.addEventListener('input', () => {
      fileVersion++;
      updateCount();
      clearTimeout(draftTimer);
      draftTimer = setTimeout(() => { if (isCurrent(token)) save(); }, 400);
    });
    $('#weekly-file-open', app).addEventListener('click', () => $('#weekly-file', app).click());
    $('#weekly-file', app).addEventListener('change', async e => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;
      const readVersion = ++fileVersion;
      status.textContent = '正在读取文件…';
      try {
        const raw = await readWeeklySourceFile(file);
        if (!isCurrent(token) || readVersion !== fileVersion) return;
        source.value = raw;
        updateCount();
        clearTimeout(draftTimer);
        status.textContent = save() ? `已导入 ${file.name}` : '本机空间不足，原文尚未保存';
      } catch (error) {
        if (isCurrent(token) && readVersion === fileVersion) status.textContent = error.message;
      }
    });
    form.addEventListener('submit', async e => {
      e.preventDefault();
      if (['running', 'pausing'].includes(batch?.phase)) return;
      clearTimeout(draftTimer);
      const raw = source.value;
      try { validateWeeklySource(raw); } catch (error) { status.textContent = error.message; return; }
      const next = parseWeeklySource(raw);
      if (!next.paragraphs.length) { $('#weekly-import-status', app).textContent = '没有找到英文正文'; return; }
      const nextKey = await weeklyHash(raw);
      if (!isCurrent(token) || source.value !== raw || ['running', 'pausing'].includes(batch?.phase)) return;
      const previous = { custom: state.custom, mode: state.mode, importDraft: state.importDraft };
      state.custom = raw; state.mode = 'custom'; state.importDraft = '';
      if (!save()) {
        Object.assign(state, previous);
        status.textContent = '本机空间不足，文章尚未保存，请释放空间后重试';
        return;
      }
      stopSpeech(); stopNarration(); continuous = false; playerState = 'idle';
      batch = undefined;
      notice = '';
      key = nextKey; episode = next;
      selected = progress().selected;
      save();
      await render();
      if (alive() && key === nextKey) {
        $('#weekly-batch', app)?.scrollIntoView({ block: 'nearest' });
        void previewBatch();
      }
    });
  }
  function openReader(skipPreparation = false) {
    if (skipPreparation) batch = undefined;
    stopSpeech();
    stopNarration();
    playerState = 'idle';
    continuous = false;
    practiceTop = window.scrollY;
    reading = true;
    void render();
    window.scrollTo(0, 0);
  }

  function renderReader() {
    const blocks = episode.reader?.blocks || episode.paragraphs.flatMap((p, i) => {
      const label = p.sectionNumber ? `${p.sectionNumber}. ${p.section}` : p.section;
      const paragraph = { kind: 'paragraph', text: p.text, translation: p.translation };
      return label && p.section !== episode.paragraphs[i - 1]?.section
        ? [{ kind: 'heading', text: label, chapter: true }, paragraph] : [paragraph];
    });
    const headings = blocks.flatMap((block, i) => block.kind === 'heading' ? [{ ...block, i }] : []);
    const chapters = headings.some(block => block.chapter) ? headings.filter(block => block.chapter) : headings;
    const titleTranslation = episode.reader?.titleTranslation;
    const passage = (text, translation) => [
      text ? `<p lang="en" class="weekly-reader-en">${esc(text)}</p>` : '',
      translation ? `<p lang="zh-CN" class="weekly-reader-zh">${esc(translation)}</p>` : '',
    ].join('');
    app.innerHTML = `<article class="view weekly-reading weekly-reader">
      <div class="weekly-reader-tools">
        <button type="button" class="btn btn-ghost" id="weekly-reader-back">返回精听</button>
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
        return `<div class="weekly-reader-pair">${passage(block.text, block.translation)}</div>`;
      }).join('')}</div>
      </div>
    </article>`;
    const reader = $('.weekly-reader', app);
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
    const token = ++version;
    if (!episode) {
      app.innerHTML = `<article class="view weekly-reading"><header class="weekly-header"><h1>每周精读</h1></header>${importForm(false)}</article>`;
      bindImport(token);
      return;
    }
    if (reading) { renderReader(); return; }
    const p = current(), pos = progress();
    if (!p) return;
    const id = await weeklyHash(p.text);
    const meta = await loadMeta(p);
    if (!isCurrent(token)) return;
    pos.sentence = Math.min(Math.max(0, pos.sentence), p.sentences.length - 1);
    let focus = cleanWeeklyFocus(state.focus[id] ?? p.focus, p.text);
    const chapterStart = episode.paragraphs.findIndex(x => x.section === p.section);
    const chapterCount = episode.paragraphs.filter(x => x.section === p.section).length;
    const draft = pos.drafts[id] ?? '';
    const sentenceEnabled = meta?.cuts?.length === p.sentences.length + 1;
    if (meta && !sentenceEnabled) pos.mode = 'paragraph';
    const paragraph = pos.mode === 'sentence' ? p.sentences[pos.sentence] : p.text;
    app.innerHTML = `<article class="view weekly-reading">
      <header class="weekly-header">
        <div><p class="weekly-eyebrow">每周精读${key === 'episode-01' ? ' · 第一期' : ''}</p><h1>${esc(episode.title)}</h1></div>
        <button type="button" class="btn-text" id="weekly-import-open">导入新文章</button>
      </header>
      ${importForm(true)}
      <section class="weekly-batch" id="weekly-batch" aria-label="整篇准备">
        <p class="weekly-note" id="weekly-batch-status" role="status"></p>
        <div id="weekly-batch-preview" hidden>
          <dl></dl><p class="weekly-note"></p>
          <div class="weekly-actions weekly-batch-actions">
            <button type="button" class="btn btn-pri" id="weekly-batch-start">开始准备整篇</button>
            <button type="button" class="btn btn-ghost" id="weekly-batch-later">先阅读</button>
          </div>
        </div>
        <div class="weekly-actions weekly-batch-links">
          <button type="button" class="btn-text" id="weekly-batch-open" hidden>准备整篇</button>
          <button type="button" class="btn-text" id="weekly-batch-pause" hidden>暂停准备</button>
          <button type="button" class="btn-text" id="weekly-read" hidden>阅读全文</button>
        </div>
      </section>
      <label class="weekly-chapters">目录 <select id="weekly-chapter">${localSections().map(x => `<option value="${x.i}" ${x.i === chapterStart ? 'selected' : ''}>${esc(x.label)}</option>`).join('')}</select></label>
      <section class="weekly-practice">
        <div class="weekly-position"><span>第 ${pos.index - chapterStart + 1} / ${chapterCount} 段${pos.mode === 'sentence' ? ` · 第 ${pos.sentence + 1} / ${p.sentences.length} 句` : ''}</span><span>${pos.understood[id] ? '✓ 已听懂' : '精听'}</span></div>
        <div class="weekly-actions">
          <button type="button" id="weekly-play" class="btn btn-pri" ${meta ? '' : 'hidden'}>播放</button>
          <button type="button" id="weekly-prepare" class="btn btn-pri" ${meta ? 'hidden' : ''}>准备旁白</button>
          <button type="button" class="btn btn-ghost" id="weekly-mode" ${sentenceEnabled ? '' : 'disabled'}>${pos.mode === 'sentence' ? '切到整段' : '切到单句'}</button>
          <label class="weekly-loop"><input type="checkbox" id="weekly-loop" ${pos.loop !== false ? 'checked' : ''}>循环</label>
          <button type="button" class="btn btn-ghost" id="weekly-speed" aria-controls="weekly-speed-panel" aria-expanded="${speedOpen}" aria-label="旁白倍速 ${rateLabel()}">${rateLabel()}</button>
        </div>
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
        <p id="weekly-status" class="weekly-note" role="status"></p>
        <details id="weekly-transcript" ${pos.reveal ? 'open' : ''}>
          <summary>看原文与重点</summary>
          <p class="weekly-text" lang="en" id="weekly-passage">${highlighted(paragraph, focus.phrases)}</p>
          <p class="weekly-point" id="weekly-point" ${focus.point ? '' : 'hidden'}><strong>段落大意：</strong><span>${esc(focus.point)}</span></p>
          <div class="weekly-actions">
            <button type="button" class="btn-text" id="weekly-focus">${focus.point ? '重新提取重点' : '提取重点'}</button>
            <button type="button" id="weekly-selection" class="btn-text">学习选中的词组</button>
          </div>
          <p id="weekly-focus-status" role="status"></p>
          <section id="weekly-lesson" class="weekly-lesson" aria-label="词组练习" hidden></section>
        </details>
        <div class="weekly-pages">
          <button type="button" id="weekly-prev" class="btn btn-ghost" ${pos.index > 0 || pos.mode === 'sentence' && pos.sentence > 0 ? '' : 'disabled'}>上一${pos.mode === 'sentence' ? '句' : '段'}</button>
          <button type="button" id="weekly-understood" class="btn-text">${pos.understood[id] ? '取消标记' : '标记听懂本段'}</button>
          <button type="button" id="weekly-next" class="btn btn-ghost" ${pos.index < episode.paragraphs.length - 1 || pos.mode === 'sentence' && pos.sentence < p.sentences.length - 1 ? '' : 'disabled'}>下一${pos.mode === 'sentence' ? '句' : '段'}</button>
        </div>
      </section>
      <section class="weekly-output">
        <label id="weekly-writing-label" for="weekly-sentence">用自己的话说</label>
        <p class="weekly-note" id="weekly-writing-prompt">${key === 'episode-01' && p.sectionNumber === 9 ? '不看原文说一遍：幸存的手稿为什么不能代表当时的全部知识？' : '合上原文口头复述，再写一句英文总结。'}</p>
        <textarea id="weekly-sentence" rows="3" maxlength="500" placeholder="写一句英文，听听自己是怎么表达的">${esc(draft)}</textarea>
        <div class="weekly-actions"><button type="button" id="weekly-speak" class="btn btn-pri" ${draft.trim() ? '' : 'disabled'}>听我的句子</button>
        <button type="button" id="weekly-voice-stop" class="btn-text">停止</button></div>
        <p id="weekly-voice-status" class="weekly-note" role="status"></p>
      </section>
      <footer class="weekly-footer">
        <button type="button" id="weekly-full" class="btn-text">连续播放</button>
        ${!nativeWeeklyReading && key !== 'episode-01' ? '<button class="btn-text" id="weekly-first">回到首期</button>' : ''}
      </footer>
    </article>`;
    renderControls();
    const on = (name, handler, event = 'click') => $(`#weekly-${name}`, app)?.addEventListener(event, handler);
    on('batch-open', () => void previewBatch());
    on('batch-start', () => void startBatch());
    on('batch-pause', pauseBatch);
    on('batch-later', () => openReader(true));
    on('read', () => openReader());
    on('chapter', e => change(Number(e.target.value)), 'change');
    on('prev', () => pos.mode === 'sentence' && pos.sentence > 0 ? change(pos.index, pos.sentence - 1) :
      change(pos.index - 1, pos.mode === 'sentence' ? (episode.paragraphs[pos.index - 1]?.sentences.length || 1) - 1 : 0));
    on('next', () => pos.mode === 'sentence' && pos.sentence + 1 < p.sentences.length ? change(pos.index, pos.sentence + 1) : change(pos.index + 1));
    on('mode', () => {
      pos.mode = pos.mode === 'sentence' ? 'paragraph' : 'sentence';
      change(pos.index, pos.sentence);
    });
    on('understood', () => { pos.understood[id] = !pos.understood[id]; save(); stopNarration(); playerState = 'idle'; continuous = false; void render(); });
    on('transcript', e => { pos.reveal = e.target.open; save(); }, 'toggle');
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
      notice = '正在准备旁白，可以先读原文。';
      const task = prepareAudio(p, id);
      renderControls();
      refreshPassage();
      let message;
      try { await task; message = '旁白已就绪'; }
      catch (error) { message = error?.message ? error : '旁白生成失败，请重试'; }
      if (!alive()) return;
      if (current().text === p.text) { notice = message; renderControls(); }
      refreshPassage();
    });
    on('focus', async e => {
      if (batchBusy()) return;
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
      lessonRequests.set(lessonId, { pending: true });
      const body = { quote, sentence };
      void (nativeWeeklyReading ? nativeWeeklyLesson(body) : request('lesson', post(body)))
        .then(lesson => {
          state.lessons[lessonId] = lesson;
          const keys = Object.keys(state.lessons);
          if (keys.length > 100) delete state.lessons[keys[0]];
          lessonRequests.delete(lessonId);
          save();
        }, error => lessonRequests.set(lessonId, { error: error?.message ? error : '生成词组练习失败，请重试。' }))
        .finally(() => { if (alive()) refreshLesson(); });
      refreshLesson();
    }
    function showLesson() {
      if (!isCurrent(token)) return;
      const panel = $('#weekly-lesson', app);
      if (!selected || !isWeeklyPhrase(p.text, selected)) { panel.hidden = true; return; }
      const quote = selected, lessonId = lessonKey(quote);
      const lesson = state.lessons[lessonId];
      const pending = lessonRequests.get(lessonId);
      const meaning = lesson?.meaning || focus.phrases.find(x => x.quote === quote)?.meaning;
      const practice = exercises.get(lessonId) ?? {};
      panel.hidden = false;
      panel.innerHTML = `
        <div class="weekly-lesson-header"><strong id="weekly-lesson-title" ${practice.open ? '' : 'lang="en"'}>${practice.open ? '词组填空' : esc(quote)}</strong><button type="button" class="btn-text" id="weekly-lesson-close">收起</button></div>
        <div id="weekly-lesson-notes" ${practice.open ? 'hidden' : ''}>
        ${meaning ? `<p>${esc(meaning)}</p>` : ''}
        ${lesson ? `
          <p><strong>用法：</strong>${esc(lesson.usage)}</p>
          <p class="weekly-example" lang="en">${esc(lesson.before)}<strong>${esc(lesson.example.slice(lesson.before.length, lesson.example.length - lesson.after.length))}</strong>${esc(lesson.after)}</p>
          <div class="weekly-actions"><button type="button" id="weekly-example" class="btn-text">听例句</button>
          <button type="button" id="weekly-lesson-stop" class="btn-text" hidden>停止朗读</button>
          <button type="button" id="weekly-recall-open" class="btn-text">做填空</button></div>
          <p id="weekly-lesson-voice" class="weekly-note" role="status"></p>
          </div>
          <form id="weekly-recall" class="weekly-recall" ${practice.open ? '' : 'hidden'}>
            <p class="weekly-note">${esc(lesson.cue)}</p>
            <label for="weekly-recall-answer" lang="en">${esc(lesson.practiceGap.before)}<strong>___</strong>${esc(lesson.practiceGap.after)}</label>
            <input type="text" id="weekly-recall-answer" maxlength="100" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="填入缺少的词组" value="${esc(practice.answer || '')}">
            <div class="weekly-actions"><button type="submit" class="btn btn-ghost">核对</button><button type="button" id="weekly-recall-reveal" class="btn-text">看答案</button><button type="button" id="weekly-recall-close" class="btn-text">返回用法</button></div>
            <p id="weekly-recall-result" role="status">${esc(practice.result || '')}</p>
          </form>` : `<p id="weekly-lesson-status" class="weekly-note" role="status"></p>${!pending?.pending ? `<button type="button" id="weekly-lesson-retry" class="btn-text">${pending?.error ? '重试' : '准备词组练习'}</button>` : ''}</div>`}
        <div class="weekly-actions" id="weekly-lesson-actions" ${practice.open ? 'hidden' : ''}><button type="button" class="btn btn-ghost" id="weekly-lesson-write">自己造句</button><button type="button" class="btn-text" id="weekly-lesson-save">存入表达库</button></div>`;
      showStatus('lesson-status', pending?.error || (pending?.pending ? '正在准备词组练习…' : ''));
      on('lesson-close', () => {
        if ($('#weekly-lesson-voice', app)?.textContent) stopSpeech();
        selected = pos.selected = undefined;
        panel.hidden = true;
        save();
      });
      on('lesson-retry', () => startLesson(quote));
      on('example', () => {
        $('#weekly-lesson-stop', app).hidden = false;
        void speak(lesson.example, 'lesson-voice');
      });
      on('lesson-stop', e => { stopSpeech(); updateVoiceStatus('', 'lesson-voice'); e.currentTarget.hidden = true; });
      const setRecall = open => {
        if ($('#weekly-lesson-voice', app)?.textContent) stopSpeech();
        practice.open = open;
        exercises.set(lessonId, practice);
        showLesson();
      };
      on('recall-open', () => setRecall(true));
      on('recall-close', () => setRecall(false));
      on('recall-answer', e => {
        practice.answer = e.target.value;
        practice.result = '';
        $('#weekly-recall-result', app).textContent = '';
      }, 'input');
      const result = message => { practice.result = message; $('#weekly-recall-result', app).textContent = message; };
      on('recall', e => {
        e.preventDefault();
        const answer = recallAnswer($('#weekly-recall-answer', app).value);
        result(!answer ? '请先填入词组。' : answer === recallAnswer(quote) ? '答对了。试试换个场景用它。' : '还差一点，可以参考中文提示再试。');
      }, 'submit');
      on('recall-reveal', () => result(`答案：${quote}`));
      on('lesson-write', () => {
        $('#weekly-writing-label', app).textContent = `用这个词组造句 · ${quote}`;
        $('#weekly-writing-prompt', app).textContent = lesson?.prompt || '想一个自己遇到过的场景，用这个词组写一句英文。';
        $('#weekly-sentence', app).focus();
      });
      on('lesson-save', () => {
        const anchorSentence = p.sentences.find(s => isWeeklyPhrase(s, quote)) || p.text;
        addItem({
          kind: 'term', termCategory: 'precision', lemma: quote, skeleton: quote,
          sense: meaning || '', zh: meaning || '', anchorSentence,
          seeds: [anchorSentence], source: 'weekly-reading', learningStarted: false,
        });
        toast('已存入表达库');
      });
    }
    refreshLesson = showLesson;
    function usePhrase(value) {
      selected = pos.selected = value;
      pos.reveal = true;
      save();
      if (!state.lessons[lessonKey(value)] && !lessonRequests.has(lessonKey(value))) startLesson(value);
      else showLesson();
      $('#weekly-lesson', app).scrollIntoView({ block: 'nearest' });
    }
    function openPhrase(e) {
      const marker = e.target.closest('[data-phrase]');
      if (marker) { e.preventDefault(); usePhrase(focus.phrases[Number(marker.dataset.phrase)].quote); }
    }
    on('passage', openPhrase);
    on('passage', e => { if (e.key === 'Enter' || e.key === ' ') openPhrase(e); }, 'keydown');
    on('selection', () => {
      const value = getSelection()?.toString().trim() || '';
      if (!isWeeklyPhrase(p.text, value)) { toast('请在原文中选中一个词或短语（最多 7 个词）'); return; }
      usePhrase(value);
    });
    if (selected && isWeeklyPhrase(p.text, selected)) showLesson();
    let focusSource = state.focus[id] ?? p.focus;
    refreshPassage = () => {
      if (!isCurrent(token)) return;
      const currentMeta = metadata.get(id);
      const prepare = $('#weekly-prepare', app);
      prepare.hidden = Boolean(currentMeta);
      prepare.disabled = batchBusy() || narrationTasks.has(id);
      prepare.textContent = narrationTasks.has(id) ? '正在准备' : '准备旁白';
      $('#weekly-play', app).hidden = !currentMeta;
      $('#weekly-mode', app).disabled = currentMeta?.cuts?.length !== p.sentences.length + 1;
      $('#weekly-focus', app).disabled = batchBusy() || focusTasks.has(id);
      $('#weekly-import-open', app).disabled = ['running', 'pausing'].includes(batch?.phase);
      const source = state.focus[id] ?? p.focus;
      if (source === focusSource) return;
      focusSource = source;
      focus = cleanWeeklyFocus(source, p.text);
      $('#weekly-passage', app).innerHTML = highlighted(paragraph, focus.phrases);
      const point = $('#weekly-point', app);
      point.hidden = !focus.point;
      $('span', point).textContent = focus.point;
      $('#weekly-focus', app).textContent = focus.point ? '重新提取重点' : '提取重点';
    };
    on('sentence', e => {
      const value = pos.drafts[id] = e.target.value;
      $('#weekly-speak', app).disabled = !value.trim();
      stopSpeech();
      updateVoiceStatus('');
      save();
    }, 'input');
    on('speak', () => void speak((pos.drafts[id] || '').trim()));
    on('voice-stop', () => { stopSpeech(); updateVoiceStatus(''); });
    bindImport(token);
    batchPanel();
    refreshPassage();
    on('first', async () => { state.mode = 'episode'; save(); await viewWeeklyReading(app); });
  }
  await render();
}
