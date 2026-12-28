import {applyUnits,unitWordLimit,unitCharLimit} from './reading-units.js';
const chinese = /[\u3400-\u9fff]/;
const sectionHeading = /^(\d+)\.\s+(.+)$/;
const sentenceSegmenter = new Intl.Segmenter('en', { granularity: 'sentence' });
export const MAX_WEEKLY_SOURCE_CHARACTERS = 500_000;
const MAX_NARRATION_WORDS = unitWordLimit;
const MAX_NARRATION_CHARACTERS = unitCharLimit;

export function validateWeeklySource(raw) {
  if (raw.length > MAX_WEEKLY_SOURCE_CHARACTERS) {
    throw new Error(`原文共 ${raw.length.toLocaleString('zh-CN')} 字符，超过 500,000 字符上限，请拆成多篇导入`);
  }
}

export async function readWeeklySourceFile(file) {
  if (!/\.(txt|md)$/i.test(file.name)) throw new Error('请选择 .txt 或 .md 文件');
  if (file.size > MAX_WEEKLY_SOURCE_CHARACTERS * 3 + 3) throw new Error('文件过大，请拆成多篇后导入（每篇最多 500,000 字符）');
  let raw;
  try { raw = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer()); }
  catch { throw new Error('无法读取文件，请确认文件使用 UTF-8 编码'); }
  validateWeeklySource(raw);
  return raw;
}

function splitLongSentence(text) {
  const pieces = [];
  let part = '';
  for (const word of text.split(/\s+/)) {
    const next = part ? `${part} ${word}` : word;
    if (next.length > MAX_NARRATION_CHARACTERS || next.split(/\s+/).length > MAX_NARRATION_WORDS) {
      if (part) pieces.push(part);
      part = '';
    }
    // Even an unusually long token must fit the narration request.
    let remainder = word;
    while (remainder.length > MAX_NARRATION_CHARACTERS) {
      pieces.push(remainder.slice(0, MAX_NARRATION_CHARACTERS));
      remainder = remainder.slice(MAX_NARRATION_CHARACTERS);
    }
    part = part ? `${part} ${remainder}` : remainder;
  }
  if (part) pieces.push(part);
  return pieces;
}

function semanticSegments(text){
  const result=[];let pending='';
  for(const {segment} of sentenceSegmenter.segment(text)){
    pending+=segment;
    const inside=(pending.match(/\(/g)||[]).length>(pending.match(/\)/g)||[]).length;
    const continuation=/[?!]["”)]\s*$/.test(pending)&&/^[a-z]/.test(text.slice(result.reduce((n,x)=>n+x.segment.length,0)+pending.length));
    if(!inside&&!continuation){result.push({segment:pending});pending='';}
  }
  if(pending)result.push({segment:pending});return result;
}
function clean(line) {
  return line.replaceAll('&#x20;', ' ').replaceAll('&#39;', "'").replaceAll('&amp;', '&')
    .replace(/(\*\*|__)(.*?)\1/g, '$2').replace(/\[([^\]]+)\]\(https?:\/\/[^)]*\)/g, '$1').trim();
}

export function titleCandidates(raw){if(/^#{1,6}\s/m.test(raw))return [];return raw.split(/\r?\n/).flatMap((line,i)=>{const s=line.trim();return s.length>0&&s.length<=75&&/[a-z]/i.test(s)&&!/[.!?;:]$/.test(s)&&s.split(/\s+/).length<=10?[{i,text:s}]:[]}).slice(0,32)}
// Infer only from isolated short lines, never from lines inside wrapped prose.
export function plainOutline(raw) {
  const source=raw.trim(),lines=source.split(/\r?\n/);
  const isolated=titleCandidates(source).filter(({i,text})=>
    (!i||!lines[i-1].trim()) && lines[i+1]!==undefined && !lines[i+1].trim()
    && !/[.!?]["'”’)]?$/.test(text) && !/^https?:|^[-*>]/i.test(text));
  const titleLine=isolated[0]?.i===0 && lines.some(s=>/[.!?]["'”’)]?\s*$/.test(s))?0:-1;
  const titles=isolated.filter(x=>x.i>0).map(x=>x.i);
  return {titleLine,titles:titles.length>=2?titles:[]};
}
export function parseWeeklySource(raw,options={}) {
  const lines = raw.replace(/^\uFEFF/, '').replace(/\r/g, '').trim().split('\n');
  const layout=options.titles===undefined?plainOutline(raw):options,chosen=new Set(layout.titles);
  for(let i=0;i<lines.length;i++) {
    if(i===layout.titleLine)lines[i]='# '+lines[i];
    else if(chosen.has(i))lines[i]='## '+lines[i];
  }
  const titleIndex = lines.findIndex(line => /^#\s+(?!#)/.test(line));
  const title = clean(lines[titleIndex]?.replace(/^#\s+/, '') || '本周文章');
  const nextLine = titleIndex >= 0 ? lines.slice(titleIndex + 1).find(line => line.trim()) : '';
  const titleTranslation = nextLine && /^#\s+(?!#)/.test(nextLine) && chinese.test(nextLine)
    ? clean(nextLine.replace(/^#\s+/, '')) : '';
  const start = lines.findIndex(line => /^(?:#+\s*)?\**Part II\.\s+The Article\b/i.test(line));
  const end = lines.findIndex((line, i) => i > start && /^(?:#+\s*)?\**Part III\./i.test(line));
  const article = start >= 0 ? lines.slice(start + 1, end >= 0 ? end : undefined) : lines;
  let section = '', sectionNumber = 0;
  const paragraphs = [];
  const blocks = [];
  let batch = [];
  let english = [], translation = [];
  function flush() {
    if (english.length) {
      blocks.push({ kind: 'paragraph', text: english.join(' '), translation: '' });
      english = [];
    }
    if (translation.length) {
      const last = blocks.at(-1);
      const text = translation.join(' ');
      if (last?.kind === 'paragraph' && last.text && !last.translation) last.translation = text;
      else blocks.push({ kind: 'paragraph', text: '', translation: text });
      translation = [];
    }
    const text = batch.join(' ').replace(/\s+/g, ' ').trim();
    batch = [];
    if (!text) return;
    let sentences = [],fragment=false;
    function add() {
      if (!sentences.length) return;
      const text=sentences.join(' '),semantic=semanticSegments(text).map(s=>s.segment.trim());
      paragraphs.push({section,sectionNumber,blockIndex:blocks.length-1,text,sentences:semantic,fragment,changedCuts:semantic.length!==sentences.length});
      sentences = [];fragment=false;
    }
    for (const item of sentenceSegmenter.segment(text)) {
      const next = item.segment.trim();
      if (!next) continue;
      const slices=splitLongSentence(next);
      for (const piece of slices) {
        const combined = [...sentences, piece].join(' ');
        if (combined.split(/\s+/).length > MAX_NARRATION_WORDS || combined.length > MAX_NARRATION_CHARACTERS) add();
        fragment||=slices.length>1;sentences.push(piece);
      }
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
      if (label !== title && label !== titleTranslation && /[a-zA-Z\u3400-\u9fff]/.test(label)) {
        const previous = blocks.at(-1);
        if (chinese.test(label) && previous?.kind === 'heading' && previous.text && !previous.translation) previous.translation = label;
        else blocks.push({ kind: 'heading', text: chinese.test(label) ? '' : label, translation: chinese.test(label) ? label : '',
          chapter: Boolean(numbered) || /^#{1,2}\s/.test(content) });
      }
      if (numbered && !chinese.test(numbered[2])) {
        sectionNumber = Number(numbered[1]);
        section = numbered[2];
      } else if (!sectionNumber && /[a-zA-Z]/.test(label) && !chinese.test(label) && label !== title) {
        section = label;
      }
      continue;
    }
    const formula = /^\\+\[\s*(.*?)\s*\\+\]$/.exec(content);
    if (/^(?:!?\[.*\]\(https?:\/\/|https?:\/\/|\\+\[)/.test(content)
      || /^(?:\S+\.(?:edu|com|org|fr)|IEEE Xplore)(?:\+\d+)?$/i.test(content)) {
      flush();
      if (formula) blocks.push({ kind: 'formula', text: formula[1] });
      continue;
    }
    if (chinese.test(content)) {
      if (english.length || batch.length) flush();
      translation.push(clean(content));
      continue;
    }
    if (!/[a-zA-Z]/.test(content)) { flush(); continue; }
    if (translation.length) flush();
    const readable = clean(content);
    const spoken = readable.replace(/\s*\/[ˈˌɑ-ʯ][^/]+\/(?=[\s.,;:]|$)/g, '')
      .replace(/\\+\(z\\+\)/g, 'z').replace(/\\+\(R\\+\)/g, 'R')
      .replace(/\\+\(\\pi R\^2\\+\)/g, 'pi R squared').replace(/\\+\(\\pi z\^2\\+\)/g, 'pi z squared');
    if(options.lineBreaks&&english.length)flush();
    if (readable) english.push(readable);
    batch.push(spoken);
  }
  let previous=-1,offset=0;for(const p of paragraphs){if(p.blockIndex!==previous)offset=0;p.blockOffset=offset;previous=p.blockIndex;offset+=p.text.length+1;}
  return { title, paragraphs:applyUnits(paragraphs,options.units), reader: { titleTranslation, blocks } };
}

export async function weeklyHash(text) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(bytes)].map(v => v.toString(16).padStart(2, '0')).join('');
}

const small='zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ');
export const tokens=text=>(String(text||'').toLowerCase().replace(/%/g,' percent ').replace(/−/g,'-').replace(/\bminus\b|\bnegative\b/g,'-').match(/\d+(?:\.\d+)?|[a-z]+(?:['’][a-z]+)?|[<>=$€£+%±≤≥-]/g)||[]).map(w=>small.includes(w)?String(small.indexOf(w)):w.replaceAll('’',"'"));

const tens=['twenty','thirty','forty','fifty','sixty','seventy','eighty','ninety'];

// Keep original word boundaries for sentence playback even when an ASR year
// is spelled out across several timestamped words.
function compareNarration(expected, actual) {
  const ends=[];
  let i=0;
  for(const token of expected){
    // en-US transcription spells this word differently from British prose.
    const spelling=token==='favourable'?'favorable':token==='favorable'?'favourable':null;
    if(token===actual[i]||spelling===actual[i]){ends.push(++i);continue;}
    const year=/^(1[0-9]|20)(\d{2})$/.exec(token);
    if(!year||actual[i]!==String(+year[1]))return null;
    const tail=+year[2], dec=tens.indexOf(actual[i+1]);
    if(tail>=10&&actual[i+1]===String(tail))i+=2;
    else if(tail%10>0&&dec>=0&&dec+2===Math.floor(tail/10)){
      const digit=actual[i+2]==='-'?i+3:i+2;
      if(actual[digit]!==String(tail%10))return null;
      i=digit+1;
    }else if(tail>0&&tail<10&&actual[i+1]==='oh'&&actual[i+2]===String(tail))i+=3;
    else if(tail===0&&actual[i+1]==='hundred')i+=2;
    else if(tail>=20&&dec>=0&&(dec+2)*10===tail)i+=2;
    else return null;
    ends.push(i);
  }
  return i===actual.length?ends:null;
}

export function alignWeeklyNarration({ text, sentences, duration, result }) {
  const expected = tokens(text);
  if (!expected.length || !compareNarration(expected,tokens(result?.text))) {
    throw Object.assign(new Error('旁白转写和原文未对上。录音已保留，可先重新核对。'), { code: 'WEEKLY_NARRATION_MISMATCH' });
  }
  const marks = (result.utterances || []).flatMap(utterance => utterance.words || [])
    .flatMap(word => tokens(word.text || word.word).map(token => ({
      token, start: Number(word.start_time) / 1000, end: Number(word.end_time) / 1000,
    })));
  const ends=compareNarration(expected,marks.map(mark=>mark.token));
  if(!ends)return [];
  let offset = 0;
  const timings = sentences.map((sentence, index) => {
    const count = tokens(sentence).length;
    const first = marks[offset ? ends[offset-1] : 0];
    offset += count;
    // The service omits start_time when the first word begins at zero.
    return [index === 0 ? 0 : first?.start, marks[ends[offset-1]-1]?.end];
  });
  if (!timings.every(([start, end], i) => Number.isFinite(start) && Number.isFinite(end)
    && start >= 0 && end > start && end <= duration + 0.1 && (!i || start >= timings[i - 1][1]))) return [];
  return [0, ...timings.slice(1).map(([start], i) => (start + timings[i][1]) / 2), duration];
}
