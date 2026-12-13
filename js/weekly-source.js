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
