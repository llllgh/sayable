const chinese = /[\u3400-\u9fff]/;
const sectionHeading = /^(\d+)\.\s+(.+)$/;
const sentenceSegmenter = new Intl.Segmenter('en', { granularity: 'sentence' });

function clean(line) {
  return line.replaceAll('&#x20;', ' ').replaceAll('&#39;', "'").replaceAll('&amp;', '&')
    .replace(/(\*\*|__)(.*?)\1/g, '$2').replace(/\[([^\]]+)\]\(https?:\/\/[^)]*\)/g, '$1').trim();
}

export function parseWeeklySource(raw) {
  const lines = raw.replace(/\r/g, '').trim().split('\n');
  const title = clean(lines.find(line => /^#\s+(?!#)/.test(line))?.replace(/^#\s+/, '') || '本周文章');
  const start = lines.findIndex(line => /^(?:#+\s*)?\**Part II\.\s+The Article\b/i.test(line));
  const end = lines.findIndex((line, i) => i > start && /^(?:#+\s*)?\**Part III\./i.test(line));
  const article = start >= 0 ? lines.slice(start + 1, end >= 0 ? end : undefined) : lines;
  let section = '', sectionNumber = 0;
  const paragraphs = [];
  let batch = [];
  function flush() {
    const text = batch.join(' ').replace(/\s+/g, ' ').trim();
    batch = [];
    if (!text) return;
    let sentences = [];
    function add() {
      if (!sentences.length) return;
      paragraphs.push({ section, sectionNumber, text: sentences.join(' '), sentences });
      sentences = [];
    }
    for (const item of sentenceSegmenter.segment(text)) {
      const next = item.segment.trim();
      if (!next) continue;
      if ([...sentences, next].join(' ').split(/\s+/).length > 105) add();
      sentences.push(next);
    }
    add();
  }
  for (const line of [...article, '']) {
    const content = line.trim();
    if (!content) { flush(); continue; }
    if (/^#{1,6}\s/.test(content)) {
      flush();
      const label = clean(content.replace(/^#+\s*/, ''));
      const numbered = sectionHeading.exec(label);
      if (numbered && !chinese.test(numbered[2])) {
        sectionNumber = Number(numbered[1]);
        section = numbered[2];
      } else if (!sectionNumber && /[a-zA-Z]/.test(label) && !chinese.test(label) && label !== title) {
        section = label;
      }
      continue;
    }
    if (/^(?:!?\[.*\]\(https?:\/\/|https?:\/\/|\\+\[)/.test(content) || !/[a-zA-Z]/.test(content)
      || /^(?:\S+\.(?:edu|com|org|fr)|IEEE Xplore)(?:\+\d+)?$/i.test(content) || chinese.test(content)) {
      flush();
      continue;
    }
    const spoken = clean(content).replace(/\s*\/[ˈˌɑ-ʯ][^/]+\/(?=[\s.,;:]|$)/g, '')
      .replace(/\\+\(z\\+\)/g, 'z').replace(/\\+\(R\\+\)/g, 'R')
      .replace(/\\+\(\\pi R\^2\\+\)/g, 'pi R squared').replace(/\\+\(\\pi z\^2\\+\)/g, 'pi z squared');
    batch.push(spoken);
  }
  return { title, paragraphs };
}

export async function weeklyHash(text) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(bytes)].map(v => v.toString(16).padStart(2, '0')).join('');
}

const tokens = text => (String(text || '').toLowerCase().match(/[a-z0-9]+(?:['’][a-z]+)?/g) || [])
  .map(word => word.replaceAll('’', "'"));

export function alignWeeklyNarration({ text, sentences, duration, result }) {
  const expected = tokens(text).join(' ');
  if (!expected || expected !== tokens(result?.text).join(' ')) {
    throw new Error('旁白转写和原文未对上，请重新生成本段');
  }
  const marks = (result.utterances || []).flatMap(utterance => utterance.words || [])
    .flatMap(word => tokens(word.text || word.word).map(token => ({
      token, start: Number(word.start_time) / 1000, end: Number(word.end_time) / 1000,
    })));
  if (marks.map(mark => mark.token).join(' ') !== expected) return [];
  let offset = 0;
  const timings = sentences.map((sentence, index) => {
    const count = tokens(sentence).length;
    const first = marks[offset];
    offset += count;
    // The service omits start_time when the first word begins at zero.
    return [index === 0 ? 0 : first?.start, marks[offset - 1]?.end];
  });
  if (!timings.every(([start, end], i) => Number.isFinite(start) && Number.isFinite(end)
    && start >= 0 && end > start && end <= duration + 0.1 && (!i || start >= timings[i - 1][1]))) return [];
  return [0, ...timings.slice(1).map(([start], i) => (start + timings[i][1]) / 2), duration];
}
