import { afterEach, describe, expect, it, vi } from 'vitest';

const { settings, getTextProviderApiKey, getSpeechApiKey } = vi.hoisted(() => ({
  settings: {},
  getTextProviderApiKey: vi.fn(),
  getSpeechApiKey: vi.fn(),
}));
vi.mock('../js/store.js', () => ({ state: { settings } }));
vi.mock('../src/platform/secure', () => ({ getTextProviderApiKey, getSpeechApiKey, setTextProviderApiKey: vi.fn() }));
import { weeklyConfig } from '../js/weekly-config.js';
import { alignWeeklyNarration, MAX_WEEKLY_SOURCE_CHARACTERS, parseWeeklySource, readWeeklySourceFile, validateWeeklySource } from '../js/weekly-source.js';

it('matches a spoken year without losing the next sentence boundary or accepting the wrong year',()=>{
  const sentences=['In 1893, they sailed.','Conditions were favourable.'],text=sentences.join(' ');
  const words=['In','eighteen','ninety','three','they','sailed','Conditions','were','favorable']
    .map((text,i)=>({text,start_time:i*500,end_time:i*500+400}));
  const verify=transcript=>alignWeeklyNarration({text,sentences,duration:4.5,result:{text:transcript,utterances:[{words}]}});
  expect(verify('In eighteen ninety-three, they sailed. Conditions were favorable.')).toEqual([0,2.95,4.5]);
  expect(verify(text)).toEqual([0,2.95,4.5]);
  for(const wrong of ['In eighteen ninety-four, they sailed. Conditions were favourable.','In 1893, they sailed. Conditions were not favorable.'])
    expect(()=>verify(wrong)).toThrow('未对上');
});
import { cleanWeeklyFocus, cleanWeeklyLesson, recallAnswer, weeklyPhraseOffset } from '../js/weekly-phrases.js';
import { estimateWeeklyBatch, planWeeklyBatch, runWeeklyBatch } from '../js/weekly-batch.js';

describe('weekly batch preparation', () => {
  const paragraph = text => ({ text, sentences: [text] });
  const first = paragraph('An orchard needs roughly a day of sun.');
  const second = paragraph('Water evaporates from the shallow pond.');
  const third = paragraph('Fresh water flows down the steep valley.');
  const priced = { region: 'global', model: 'dola-seed-audio-1-5-261128',
    textModel: 'deepseek-v4-flash-ga-260731', asr: 'seed-streaming' };
  const meta = { duration: 4, cuts: [0, 4] };

  it('quotes only missing assets, using the selected models and no duplicate paragraph calls', async () => {
    const plan = await planWeeklyBatch([first, second, third, second], {
      hash: async text => text, active: () => true,
      hasFocus: p => p === first || p === second,
      hasAudio: async id => id === first.text || id === third.text ? meta : null,
    });
    expect(plan.map(e => [e.focus, e.audio, e.count])).toEqual([[false, false, 1], [false, true, 2], [true, false, 1]]);
    const estimate = estimateWeeklyBatch(plan, priced);
    expect(estimate).toMatchObject({ focusCount: 1, audioCount: 1, output: [120, 700] });
    expect(estimate.audio[0]).toBeCloseTo(second.text.split(' ').length / 180 * 0.15, 6);
    expect(estimate.focus[1]).toBeCloseTo((estimate.input * 0.44 + 700 * 1.32) / 1e6, 10);
    expect(estimate.asr[0]).toBeCloseTo(estimate.audio[0] / 60, 8);
    expect(estimate.total[0]).toBeCloseTo(estimate.focus[0] + estimate.audio[0] + estimate.asr[0], 10);
    expect(estimate.total[1]).toBeCloseTo(estimate.focus[1] + estimate.audio[1] + estimate.asr[1], 10);
    const cn = estimateWeeklyBatch(plan, { ...priced, region: 'cn', model: 'doubao-seed-audio-1-5-261128' });
    expect(cn.audio).toEqual(cn.minutes);
    expect(cn.focus[1]).toBeCloseTo((cn.input * 1.5 + 700 * 4.5) / 1e6, 10);
    expect(cn.asr[1]).toBeCloseTo(cn.minutes[1] / 60, 8);
    expect(estimateWeeklyBatch(plan, { ...priced, model: 'ep-custom', textModel: 'ep-other', asr: 'other' }))
      .toMatchObject({ audio: null, asr: null, focus: null, total: null });
    expect(estimateWeeklyBatch(plan, { ...priced, model: 'ep-custom' }))
      .toMatchObject({ audio: null, total: null });
    const focusOnly = estimateWeeklyBatch(plan.filter(entry => !entry.audio), { ...priced, model: 'ep-custom', asr: 'other' });
    expect(focusOnly.total).toEqual(focusOnly.focus);
  });

  it('stops after a paid failure and resumes only the missing side of that paragraph', async () => {
    const focused = new Set(), verified = new Set();
    const plan = () => planWeeklyBatch([first, second, third], {
      hash: async text => text, active: () => true,
      hasFocus: p => focused.has(p.text), hasAudio: async id => verified.has(id) ? meta : null,
    });
    const focus = vi.fn(async (_, id) => focused.add(id));
    const audio = vi.fn(async (_, id) => {
      if (id === second.text && audio.mock.calls.length === 2) throw new Error('HTTP 401');
      verified.add(id);
      return meta;
    });
    const work = { focus, audio, active: () => true, onProgress: vi.fn() };
    expect(await runWeeklyBatch(await plan(), work)).toMatchObject({ done: 1, paragraphNumber: 2 });
    expect(focus.mock.calls.map(([p]) => p)).toEqual([first, second]);
    expect(await runWeeklyBatch(await plan(), work)).toEqual({ done: 2, unaligned: 0 });
    expect(focus.mock.calls.map(([p]) => p)).toEqual([first, second, third]);
    expect(audio.mock.calls.map(([p]) => p)).toEqual([first, second, second, third]);
  });

  it('keeps preparing the remaining paragraphs when a single narration does not match', async () => {
    const entries = await planWeeklyBatch([first, second], {
      hash: async text => text, active: () => true, hasFocus: () => true, hasAudio: async () => null,
    });
    const audio = vi.fn(async p => {
      if (p === first) throw Object.assign(new Error('Mismatch'), { code: 'WEEKLY_NARRATION_MISMATCH' });
      return meta;
    });
    expect(await runWeeklyBatch(entries, { active: () => true, audio, onProgress: vi.fn() }))
      .toEqual({ done: 1, unaligned: 0, mismatched: 1 });
    expect(audio.mock.calls.map(([p]) => p)).toEqual([first, second]);
  });
});

describe('weekly phrase practice', () => {
  const sentence = 'We cannot establish that this alternative history would actually have occurred.';
  it('hides legacy whole-sentence highlights and preserves reusable exact phrases', () => {
    const result = cleanWeeklyFocus({ point: '大意', phrases: [
      { quote: sentence.slice(0, -1), meaning: '整句话' },
      { quote: 'The risk remains', meaning: '短整句' },
      { quote: 'establish that', meaning: '证实' },
      { quote: 'history', meaning: '历史' },
      { quote: 'story', meaning: '故事' },
    ] }, sentence + ' The risk remains.');
    expect(result).toEqual({ point: '大意', phrases: [{ quote: 'establish that', meaning: '证实' }, { quote: 'history', meaning: '历史' }] });
    expect(weeklyPhraseOffset('The storyteller knew the story.', 'story')).toBe(25);
    expect(weeklyPhraseOffset('It works. Next step is review.', 'works. Next')).toBe(-1);
  });
  it('builds an answer-free gap in a new context and rejects unusable model output', () => {
    const quote = 'establish that';
    const data = { meaning: '证实', usage: '用于确认事实', example: 'The audit will establish that the controls are effective.',
      practice: 'The trial could establish that the method is safe.', cue: '试验或能证明该方法是安全的。', prompt: '用客户项目里的证据说明一件事。' };
    expect(cleanWeeklyLesson(data, quote, sentence).practiceGap).toEqual({ before: 'The trial could ', after: ' the method is safe.' });
    expect(cleanWeeklyLesson({ ...data, practice: data.example,prompt:'' }, quote, sentence).practiceGap.before).toBe('We cannot ');
    expect(() => cleanWeeklyLesson({ ...data, example: 'The audit established that this worked.' }, quote, sentence)).toThrow('未生成');
    expect(recallAnswer('  Establish THAT! ')).toBe(recallAnswer(quote));
  });
});

describe('weekly article import', () => {
  const file = (raw, name = 'article.md') => {
    const bytes = new TextEncoder().encode(raw);
    return { name, size: bytes.length, arrayBuffer: async () => bytes.buffer };
  };
  it('reads a bilingual UTF-8 file without changing its source', async () => {
    const raw = '\uFEFF# Original title\r\n\r\n### 1. First chapter\r\nWe keep the original words.\r\n我们保留原文。';
    expect(await readWeeklySourceFile(file(raw))).toBe(raw);
    expect(parseWeeklySource(raw)).toMatchObject({ title: 'Original title', paragraphs: [{ sectionNumber: 1, text: 'We keep the original words.' }] });
  });
  it('accepts the capacity boundary and rejects oversized sources without truncation', async () => {
    const raw = 'a'.repeat(MAX_WEEKLY_SOURCE_CHARACTERS);
    expect(await readWeeklySourceFile(file(raw, 'article.TXT'))).toBe(raw);
    expect(() => validateWeeklySource(raw + 'b')).toThrow('500,001');
    await expect(readWeeklySourceFile(file(raw + 'b'))).rejects.toThrow('超过');
  });
  it('rejects unsupported and invalidly encoded files', async () => {
    await expect(readWeeklySourceFile(file('text', 'article.pdf'))).rejects.toThrow('.txt');
    await expect(readWeeklySourceFile({ name: 'article.txt', size: 2, arrayBuffer: async () => new Uint8Array([0xff, 0xff]).buffer })).rejects.toThrow('UTF-8');
    await expect(readWeeklySourceFile({ name: 'article.txt', size: 2_000_000, arrayBuffer: () => { throw new Error('should not read'); } })).rejects.toThrow('文件过大');
  });
  it('keeps numbered chapters and excludes the surrounding learning notes', () => {
    const source = '# Title\n\n## Part I. Preview\nDo not read these notes.\n\n## Part II. The Article\n\n### 1. One\nFirst sentence. Next sentence.\n\n第一章翻译。\n\n### 2. Two\nFinal paragraph.\n\n## Part III. Exercises\nDo not read the exercises.';
    const article = parseWeeklySource(source);
    expect(article.paragraphs.map(p => p.sectionNumber)).toEqual([1, 2]);
    expect(article.paragraphs.map(p => p.text)).toEqual(['First sentence. Next sentence.', 'Final paragraph.']);
  });
  it('keeps full source paragraphs paired with their translations independently of narration splits', () => {
    const long = Array.from({ length: 30 }, () => 'Here is another thought.').join(' ');
    const source = `# Example

# 示例

## Part II. The Article

### 1. First chapter

### 第一章

${long}

这是一段完整的译文。
这里是同一段的下一行。

This paragraph has no translation.

### 2. Second chapter

这一段独立成篇。

## Part III. Notes
这句属于练习。
`;
    const { paragraphs, reader } = parseWeeklySource(source);
    expect(reader.titleTranslation).toBe('示例');
    expect(reader.blocks).toEqual([
      { kind: 'heading', chapter: true, text: '1. First chapter', translation: '第一章' },
      { kind: 'paragraph', text: long, translation: '这是一段完整的译文。 这里是同一段的下一行。' },
      { kind: 'paragraph', text: 'This paragraph has no translation.', translation: '' },
      { kind: 'heading', chapter: true, text: '2. Second chapter', translation: '' },
      { kind: 'paragraph', text: '', translation: '这一段独立成篇。' },
    ]);
    expect(paragraphs.length).toBeGreaterThan(2);
    expect(paragraphs.slice(0, -1).map(p => p.text).join(' ')).toBe(long);
  });
  it('splits long sentences within both native narration limits without losing words', () => {
    const text = `${Array.from({ length: 300 }, (_, i) => `word${i}`).join(' ')}.`;
    const { paragraphs } = parseWeeklySource(text);
    expect(paragraphs.length).toBeGreaterThan(1);
    expect(paragraphs.map(p => p.text).join(' ')).toBe(text);
    for (const p of paragraphs) {
      expect(p.text.length).toBeLessThanOrEqual(1000);
      expect(p.text.split(/\s+/).length).toBeLessThanOrEqual(105);
    }
    const token = 'x'.repeat(2500);
    const parts = parseWeeklySource(token).paragraphs;
    expect(parts.map(p => p.text).join('')).toBe(token);
    expect(parts.every(p => p.text.length <= 1000)).toBe(true);
  });
});

afterEach(() => {
  for (const key of Object.keys(settings)) delete settings[key];
  vi.resetAllMocks();
});

describe('weekly reading credentials', () => {
  it('retains the installed ModelArk and Speech credentials from their original slots', async () => {
    Object.assign(settings, { serviceRegion: 'global', providerMode: 'profile', textProviderId: 'byteplus-global', apiKey: 'stored-modelark' });
    getSpeechApiKey.mockResolvedValue('stored-speech');
    expect(await weeklyConfig()).toMatchObject({ arkApiKey: 'stored-modelark', speechApiKey: 'stored-speech' });
    expect(getSpeechApiKey).toHaveBeenCalledWith('global');
    expect(getTextProviderApiKey).toHaveBeenCalledWith('google-gemini');
    expect(await weeklyConfig()).toMatchObject({tutorProvider:'gemini',textModel:'gemini-4-neon'});
  });

  it('uses the saved regional ModelArk credential when Gemini is the active text provider', async () => {
    Object.assign(settings, { serviceRegion: 'global', providerMode: 'profile', textProviderId: 'google-gemini', apiKey: 'stored-gemini' });
    getTextProviderApiKey.mockResolvedValue('stored-modelark');
    getSpeechApiKey.mockResolvedValue('');
    expect(await weeklyConfig()).toMatchObject({ arkApiKey: 'stored-modelark', tutorApiKey:'stored-gemini', speechApiKey: '', usingArk: false });
    expect(getTextProviderApiKey).toHaveBeenCalledWith('byteplus-global');
  });

  it('never borrows a custom proxy credential for the public Ark endpoint', async () => {
    Object.assign(settings, { serviceRegion: 'cn', providerMode: 'custom', baseUrl: 'https://example.com/api/v3', apiKey: 'stored-proxy' });
    getTextProviderApiKey.mockResolvedValue('');
    getSpeechApiKey.mockResolvedValue('');
    expect(await weeklyConfig()).toMatchObject({ arkApiKey: '', speechApiKey: '', usingArk: false });
    expect(getTextProviderApiKey).toHaveBeenCalledWith('modelark-cn');
  });

  it('uses independent weekly endpoints for the selected region even when daily text uses Gemini', async () => {
    Object.assign(settings, {
      serviceRegion: 'global', providerMode: 'profile', textProviderId: 'google-gemini',
      weeklyTutorModels: { global: 'ep-weekly-global', cn: 'ep-weekly-cn' },
      weeklyTutorProvider:'ark',
      weeklyAudioModels: { global: 'ep-narration-global', cn: 'ep-narration-cn' },
    });
    getTextProviderApiKey.mockResolvedValue('stored-modelark');
    getSpeechApiKey.mockResolvedValue('');
    expect(await weeklyConfig()).toMatchObject({
      textModel: 'ep-weekly-global', model: 'ep-narration-global', arkApiKey: 'stored-modelark',
    });
    settings.serviceRegion = 'cn';
    expect(await weeklyConfig()).toMatchObject({ textModel: 'ep-weekly-cn', model: 'ep-narration-cn' });
  });

  it('keeps the previous custom Ark tutor when the new field is blank', async () => {
    Object.assign(settings, {
      serviceRegion: 'global', providerMode: 'custom', baseUrl: 'https://ark.ap-southeast.bytepluses.com/api/v3/',
      model: 'ep-existing-ark', apiKey: 'stored-modelark', weeklyTutorModels: { global: '' },
      weeklyTutorProvider:'ark',
    });
    getSpeechApiKey.mockResolvedValue('');
    expect(await weeklyConfig()).toMatchObject({
      textModel: 'ep-existing-ark', defaultTutor: 'ep-existing-ark', model: 'dola-seed-audio-1-5-261128',
    });
  });
});

describe('weekly narration alignment', () => {
  const text = 'Try again. It worked.';
  const sentences = ['Try again.', 'It worked.'];
  it('cuts the original track between checked sentences', () => {
    const words = ['Try', 'again', 'It', 'worked'].map((text, i) => ({
      text, start_time: i === 0 ? undefined : i * 800, end_time: i * 800 + 400,
    }));
    expect(alignWeeklyNarration({ text, sentences, duration: 3, result: { text, utterances: [{ words }] } })).toEqual([0, 1.4, 3]);
  });
  it('keeps an exact transcript with missing timings playable as a paragraph', () => {
    expect(alignWeeklyNarration({ text, sentences, duration: 3, result: { text } })).toEqual([]);
  });
  it('does not archive a different recording under the article text', () => {
    expect(() => alignWeeklyNarration({ text, sentences, duration: 3, result: { text: 'Try it.' } })).toThrow('未对上');
  });
});
