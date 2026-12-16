import { weeklyFocusInstructions } from './weekly-phrases.js';

const textModel = 'deepseek-v4-flash-ga-260731';
const audioModels = { global: 'dola-seed-audio-1-5-261128', cn: 'doubao-seed-audio-1-5-261128' };

// Check the existing files first. Repeated paragraphs share the same assets.
export async function planWeeklyBatch(paragraphs, { hash, hasFocus, hasAudio, active }) {
  const remaining = new Map();
  for (const [index, paragraph] of paragraphs.entries()) {
    const previous = remaining.get(paragraph.text);
    if (previous) previous.count++;
    else remaining.set(paragraph.text, { paragraph, count: 1, index });
  }
  const entries = [...remaining.values()];
  let offset = 0;
  await Promise.all(Array.from({ length: Math.min(entries.length, 6) }, async () => {
    while (active() && offset < entries.length) {
      const entry = entries[offset++];
      const id = await hash(entry.paragraph.text);
      if (!active()) break;
      const meta = await hasAudio(id);
      Object.assign(entry, { id, focus: !hasFocus(entry.paragraph, id), audio: !meta,
        unaligned: meta && meta.cuts?.length !== entry.paragraph.sentences.length + 1 ? entry.count : 0 });
    }
  }));
  return entries;
}

export function estimateWeeklyBatch(entries, config = {}) {
  const focus = entries.filter(entry => entry.focus);
  const audio = entries.filter(entry => entry.audio);
  const words = audio.reduce((sum, { paragraph }) => sum + paragraph.text.trim().split(/\s+/).length, 0);
  const minutes = [words / 180, words / 140];
  const input = focus.reduce((sum, { paragraph }) =>
    sum + Math.ceil((weeklyFocusInstructions.length + paragraph.text.length) / 4) + 32, 0);
  // Range assumes 120 output tokens for a short response and the request's 700-token cap for the upper estimate.
  const output = [120 * focus.length, 700 * focus.length];
  const { region, model } = config;
  // Standard PAYG prices: BytePlus ModelArk / BytePlus Voice and Volcengine Ark / Doubao Voice.
  const rates = region === 'global' ? { input: 0.44, output: 1.32, audio: 0.15, asr: 0.15 }
    : region === 'cn' ? { input: 1.50, output: 4.50, audio: 1, asr: 1 } : null;
  const focusPrice = rates && config.textModel === textModel ? output.map(tokens => (input * rates.input + tokens * rates.output) / 1e6) : null;
  const audioPrice = rates && model === audioModels[region] ? minutes.map(value => value * rates.audio) : null;
  const asrPrice = rates && config.asr === 'seed-streaming' ? minutes.map(value => value * rates.asr / 60) : null;
  const prices = [...(focus.length ? [focusPrice] : []), ...(audio.length ? [audioPrice, asrPrice] : [])];
  return {
    minutes, input, output, focusCount: focus.length, audioCount: audio.length,
    symbol: region === 'cn' ? '¥' : 'US$',
    focus: focusPrice, audio: audioPrice, asr: asrPrice,
    total: prices.includes(null) ? null : prices.reduce(([low, high], [from, to]) => [low + from, high + to], [0, 0]),
  };
}

// Finish this paragraph before scheduling the next. Never retry a paid request implicitly.
export async function runWeeklyBatch(entries, { active, focus, audio, onProgress }) {
  let done = 0, unaligned = entries.reduce((sum, entry) => sum + entry.unaligned, 0);
  let mismatched = 0;
  for (const entry of entries) {
    const { paragraph, id, count } = entry;
    if (entry.focus || entry.audio) {
      if (!active()) return { done, unaligned };
      const results = await Promise.allSettled([
        entry.focus ? focus(paragraph, id) : null,
        entry.audio ? audio(paragraph, id) : null,
      ]);
      if (!active()) return { done, unaligned };
      const recoverable = results[0].status === 'fulfilled' && results[1].status === 'rejected'
        && (results[1].reason?.code === 'WEEKLY_NARRATION_MISMATCH' || results[1].reason?.status === 422);
      if (recoverable) { mismatched += count; onProgress(done, unaligned, mismatched); continue; }
      const failed = results.findIndex(result => result.status === 'rejected');
      if (failed !== -1) return { done, paragraphNumber: entry.index + 1, failed: failed === 0 ? '文本重点' : '旁白或转写',
        error: results[failed].reason, unaligned };
      if (entry.audio && results[1].value?.cuts?.length !== paragraph.sentences.length + 1) unaligned += count;
      done += count;
      onProgress(done, unaligned, mismatched);
    }
  }
  return { done, unaligned, ...(mismatched ? { mismatched } : {}) };
}
