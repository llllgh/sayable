import { $, esc, toast } from './ui.js';
import { addItem } from './store.js';
import { parseWeeklySource, weeklyHash } from './weekly-source.js';
import { nativeWeeklyReading, weeklyConfig, weeklySettings } from './weekly-config.js';
import { nativeWeeklyAudioMeta, nativeWeeklyFocus, nativeWeeklyNarration, nativeWeeklySpeak } from './weekly-native.js';
import './weekly-reading.css';

const api = '/__weekly/';
const storageKey = 'locue-weekly-pilot-v1';
const metadata = new Map();
const narrationTasks = new Map();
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
  const matches = phrases.map((p, i) => ({ i, quote: p.quote, start: text.indexOf(p.quote) }))
    .filter(hit => hit.start >= 0).sort((a, b) => a.start - b.start || b.quote.length - a.quote.length);
  let end = 0, html = '';
  for (const hit of matches) {
    if (hit.start < end) continue;
    html += esc(text.slice(end, hit.start)) + `<button class="weekly-mark" data-phrase="${hit.i}" type="button">${esc(hit.quote)}</button>`;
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
  const observedNarrations = new Set();
  let mountedAudio, stopTimeTimer, speakAbort, version = 0;
  let episode, key = 'episode-01', selected, notice = '', continuous = false, playerState = 'idle';
  state.progress ??= {};
  state.focus ??= {};
  function save() {
    try { localStorage.setItem(storageKey, JSON.stringify(state)); }
    catch { toast('本机空间不足，本次进度无法保存'); }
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
      $('#weekly-configure', app).onclick = () => weeklySettings(() => { if (alive()) void viewWeeklyReading(app); });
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

  async function loadMeta(p) {
    const id = await weeklyHash(p.text);
    if (!metadata.has(id)) {
      try {
        const value = nativeWeeklyReading ? await nativeWeeklyAudioMeta(id) : await request(`meta/${id}`);
        if (value) metadata.set(id, value);
      } catch { /* Not prepared yet. */ }
    }
    return metadata.get(id) || null;
  }

  function updateVoiceStatus(message) {
    const status = $('#weekly-voice-status', app);
    if (status) status.textContent = message;
  }

  async function speak(text) {
    if (!text.trim()) return;
    stopNarration();
    continuous = false;
    playerState = 'idle';
    $('#weekly-play', app)?.setAttribute('aria-pressed', 'false');
    if ($('#weekly-play', app)?.textContent === '暂停') $('#weekly-play', app).textContent = '播放';
    stopSpeech();
    const task = speakAbort = new AbortController();
    updateVoiceStatus('正在准备朗读…');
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
          if (active() && complete && !voiceNodes.size) updateVoiceStatus('朗读完成');
        };
        const when = Math.max(audioContext.currentTime + 0.035, scheduledUntil);
        node.start(when);
        scheduledUntil = when + wave.duration;
        updateVoiceStatus('正在朗读');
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
        if (!voiceNodes.size) updateVoiceStatus('朗读完成');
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
      if (!voiceNodes.size) updateVoiceStatus('朗读完成');
      if (speechCache.size >= 6) speechCache.delete(speechCache.keys().next().value);
      speechCache.set(text, chunks);
    } catch (error) {
      if (active()) { stopSpeech(); updateVoiceStatus(error.message || '朗读暂时不可用'); }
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
    const status = $('#weekly-status', app);
    if (status) status.textContent = notice;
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

  function observeNarration(p, task) {
    if (observedNarrations.has(task)) return;
    observedNarrations.add(task);
    const update = message => {
      observedNarrations.delete(task);
      if (!alive() || current()?.text !== p.text) return;
      notice = message;
      void render();
    };
    void task.then(() => update('旁白已就绪'), error => update(error.message || '旁白生成失败，请重试'));
  }

  function prepare(p, id) {
    let task = narrationTasks.get(id);
    if (!task) {
      task = (nativeWeeklyReading ? nativeWeeklyNarration(p) : request('narration', post(p))).then(meta => {
        metadata.set(id, meta);
        return meta;
      }).finally(() => narrationTasks.delete(id));
      narrationTasks.set(id, task);
    }
    observeNarration(p, task);
    notice = '正在准备旁白，可以先读原文。';
    renderControls();
  }

  function showImport() {
    $('#weekly-import', app).hidden = false;
    $('#weekly-source', app).focus();
  }
  function importForm(collapsible) {
    return `<form id="weekly-import" ${collapsible ? 'hidden' : ''} class="weekly-import">
      <label for="weekly-source">文章原文</label>
      <textarea id="weekly-source" rows="7" maxlength="120000" placeholder="粘贴英文文章或双语原文" required>${esc(state.importDraft || '')}</textarea>
      <div class="weekly-actions"><button class="btn btn-pri" type="submit">准备文章</button>${collapsible ? '<button type="button" class="btn-text" id="weekly-import-close">返回本篇</button>' : ''}</div>
      <p id="weekly-import-status" role="status"></p>
    </form>`;
  }
  function bindImport(token) {
    $('#weekly-import-open', app)?.addEventListener('click', showImport);
    $('#weekly-import-close', app)?.addEventListener('click', () => { $('#weekly-import', app).hidden = true; });
    $('#weekly-source', app).addEventListener('input', e => { state.importDraft = e.target.value; save(); });
    $('#weekly-import', app).addEventListener('submit', async e => {
      e.preventDefault();
      const raw = $('#weekly-source', app).value;
      const next = parseWeeklySource(raw);
      if (!next.paragraphs.length) { $('#weekly-import-status', app).textContent = '没有找到英文正文'; return; }
      const nextKey = await weeklyHash(raw);
      if (!isCurrent(token)) return;
      stopSpeech(); stopNarration(); continuous = false; playerState = 'idle';
      key = nextKey; episode = next; state.custom = raw; state.mode = 'custom'; state.importDraft = '';
      selected = progress().selected;
      save();
      await render();
      if (!alive()) return;
      $('#weekly-focus', app)?.click();
      $('#weekly-prepare', app)?.click();
    });
  }
  async function render() {
    const token = ++version;
    if (!episode) {
      app.innerHTML = `<article class="view weekly-reading"><header class="weekly-header"><h1>每周精读</h1></header>${importForm(false)}</article>`;
      bindImport(token);
      return;
    }
    const p = current(), pos = progress();
    if (!p) return;
    const id = await weeklyHash(p.text);
    const meta = await loadMeta(p);
    if (!isCurrent(token)) return;
    const task = narrationTasks.get(id);
    if (task) {
      notice = '正在准备旁白，可以先读原文。';
      observeNarration(p, task);
    }
    pos.sentence = Math.min(Math.max(0, pos.sentence), p.sentences.length - 1);
    const focus = state.focus[id] ?? p.focus ?? { phrases: [] };
    const chapterStart = episode.paragraphs.findIndex(x => x.section === p.section);
    const chapterCount = episode.paragraphs.filter(x => x.section === p.section).length;
    const phrase = focus.phrases.find(x => x.quote === selected);
    const draft = pos.drafts[id] ?? '';
    const sentenceEnabled = meta?.cuts?.length === p.sentences.length + 1;
    if (meta && !sentenceEnabled) pos.mode = 'paragraph';
    const paragraph = pos.mode === 'sentence' ? p.sentences[pos.sentence] : p.text;
    app.innerHTML = `<article class="view weekly-reading">
      <header class="weekly-header">
        <div><p class="weekly-eyebrow">每周精读${key === 'episode-01' ? ' · 第一期' : ''}</p><h1>${esc(episode.title)}</h1></div>
        <button type="button" class="btn-text" id="weekly-import-open">粘贴新文章</button>
      </header>
      ${importForm(true)}
      <label class="weekly-chapters">目录 <select id="weekly-chapter">${localSections().map(x => `<option value="${x.i}" ${x.i === chapterStart ? 'selected' : ''}>${esc(x.label)}</option>`).join('')}</select></label>
      <section class="weekly-practice">
        <div class="weekly-position"><span>第 ${pos.index - chapterStart + 1} / ${chapterCount} 段${pos.mode === 'sentence' ? ` · 第 ${pos.sentence + 1} / ${p.sentences.length} 句` : ''}</span><span>${pos.understood[id] ? '✓ 已听懂' : '精听'}</span></div>
        <div class="weekly-actions">
          ${meta ? `<button type="button" id="weekly-play" class="btn btn-pri">播放</button>` : `<button type="button" id="weekly-prepare" class="btn btn-pri" ${task ? 'disabled' : ''}>${task ? '正在准备' : '准备旁白'}</button>`}
          <button type="button" class="btn btn-ghost" id="weekly-mode" ${sentenceEnabled ? '' : 'disabled'}>${pos.mode === 'sentence' ? '切到整段' : '切到单句'}</button>
          <label class="weekly-loop"><input type="checkbox" id="weekly-loop" ${pos.loop !== false ? 'checked' : ''}>循环</label>
        </div>
        <p id="weekly-status" class="weekly-note" role="status">${esc(notice)}</p>
        <details id="weekly-transcript" ${pos.reveal ? 'open' : ''}>
          <summary>看原文与重点</summary>
          <p class="weekly-text" lang="en">${highlighted(paragraph, focus.phrases)}</p>
          ${focus.point ? `<p class="weekly-point">${esc(focus.point)}</p>` : `<button type="button" class="btn-text" id="weekly-focus">提取本段重点</button>`}
          <p id="weekly-focus-status" role="status"></p>
          ${phrase?.meaning ? `<p class="weekly-note">${esc(phrase.quote)}：${esc(phrase.meaning)}</p>` : ''}
          <button type="button" id="weekly-selection" class="btn-text">用选中的词句造句</button>
        </details>
        <div class="weekly-pages">
          <button type="button" id="weekly-prev" class="btn btn-ghost" ${pos.index > 0 || pos.mode === 'sentence' && pos.sentence > 0 ? '' : 'disabled'}>上一${pos.mode === 'sentence' ? '句' : '段'}</button>
          <button type="button" id="weekly-understood" class="btn-text">${pos.understood[id] ? '取消标记' : '标记听懂本段'}</button>
          <button type="button" id="weekly-next" class="btn btn-ghost" ${pos.index < episode.paragraphs.length - 1 || pos.mode === 'sentence' && pos.sentence < p.sentences.length - 1 ? '' : 'disabled'}>下一${pos.mode === 'sentence' ? '句' : '段'}</button>
        </div>
      </section>
      <section class="weekly-output">
        <label for="weekly-sentence">用自己的话说${selected ? ` · ${esc(selected)}` : ''}</label>
        <p class="weekly-note">${key === 'episode-01' && p.sectionNumber === 9 ? '不看原文说一遍：幸存的手稿为什么不能代表当时的全部知识？' : '合上原文口头复述，再试着写一句总结或用重点表达造句。'}</p>
        <textarea id="weekly-sentence" rows="3" maxlength="500" placeholder="写一句英文，听听自己是怎么表达的">${esc(draft)}</textarea>
        <div class="weekly-actions"><button type="button" id="weekly-speak" class="btn btn-pri" ${draft.trim() ? '' : 'disabled'}>听我的句子</button>
        <button type="button" id="weekly-voice-stop" class="btn-text">停止</button>${selected ? `<button type="button" id="weekly-save" class="btn-text">存入表达库</button>` : ''}</div>
        <p id="weekly-voice-status" class="weekly-note" role="status"></p>
      </section>
      <footer class="weekly-footer">
        <button type="button" id="weekly-full" class="btn-text">连续播放</button>
        ${!nativeWeeklyReading && key !== 'episode-01' ? '<button class="btn-text" id="weekly-first">回到首期</button>' : ''}
      </footer>
    </article>`;
    renderControls();
    const on = (name, handler, event = 'click') => $(`#weekly-${name}`, app)?.addEventListener(event, handler);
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
    on('play', () => { if (continuous) stopNarration(); continuous = false; void play(p, token); });
    on('full', () => {
      if (continuous) { stopNarration(); continuous = false; playerState = 'idle'; save(); renderControls(); return; }
      if (!pos.fullIndex && !pos.fullTime) pos.fullIndex = pos.index;
      continuous = true;
      void play(episode.paragraphs[pos.fullIndex] || p, token, true);
    });
    on('prepare', e => { e.currentTarget.disabled = true; void prepare(p, id); });
    on('focus', async e => {
      e.currentTarget.disabled = true;
      $('#weekly-focus-status', app).textContent = '正在提取…';
      try { state.focus[id] = await (nativeWeeklyReading ? nativeWeeklyFocus(p) : request('focus', post(p))); save(); if (isCurrent(token)) { stopNarration(); playerState = 'idle'; continuous = false; void render(); } }
      catch (error) { if (isCurrent(token)) { $('#weekly-focus-status', app).textContent = error.message; $('#weekly-focus', app).disabled = false; } }
    });
    function usePhrase(value) {
      selected = value;
      pos.selected = value;
      pos.reveal = true;
      save();
      stopNarration();
      playerState = 'idle';
      continuous = false;
      void render().then(() => $('#weekly-sentence', app)?.focus());
    }
    app.querySelectorAll('[data-phrase]').forEach(b => b.addEventListener('click', () => usePhrase(focus.phrases[Number(b.dataset.phrase)].quote)));
    on('selection', () => {
      const value = getSelection()?.toString().trim() || '';
      if (!value || value.length > 100 || !p.text.includes(value)) { toast('请先在原文中选中一个词或短语'); return; }
      usePhrase(value);
    });
    on('sentence', e => {
      const value = pos.drafts[id] = e.target.value;
      $('#weekly-speak', app).disabled = !value.trim();
      stopSpeech();
      updateVoiceStatus('');
      save();
    }, 'input');
    on('speak', () => void speak((pos.drafts[id] || '').trim()));
    on('voice-stop', () => { stopSpeech(); updateVoiceStatus(''); });
    on('save', () => {
      if (!selected) return;
      const anchorSentence = p.sentences.find(s => s.includes(selected)) || p.text;
      addItem({
        kind: 'term', termCategory: 'precision', lemma: selected, skeleton: selected,
        sense: phrase?.meaning || '', zh: phrase?.meaning || '', anchorSentence,
        seeds: [anchorSentence], source: 'weekly-reading', learningStarted: false,
      });
      toast('已存入表达库');
    });
    bindImport(token);
    on('first', async () => { state.mode = 'episode'; save(); await viewWeeklyReading(app); });
  }
  await render();
}
