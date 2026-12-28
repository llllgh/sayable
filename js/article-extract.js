import { Readability } from '@mozilla/readability';
import { parseWeeklySource } from './weekly-source.js';

// Generic article extraction: no site-specific rules.
// Primary path is Mozilla Readability; a text-density heuristic covers pages
// where Readability refuses or under-extracts. Everything downstream of this
// module only sees a sanitized root element and a flat block list.

export const MIN_ARTICLE_WORDS = 120;
export const MAX_ARTICLE_ASSETS = 200;
const MAX_URL_LENGTH = 2048;

const BLOCK_SKIP_TAGS = new Set([
  'nav', 'script', 'style', 'svg', 'button', 'h1', 'figcaption',
  'noscript', 'aside', 'footer', 'template', 'form',
]);
const BLOCK_TAGS = /^(p|li|blockquote|h[2-6])$/;
const SITE_NOISE_TOKENS = new Set([
  'nav', 'navigation', 'menu', 'breadcrumb', 'breadcrumbs', 'comments', 'comment',
  'disqus', 'related', 'recommended', 'recommendations', 'recommend', 'share',
  'sharing', 'social', 'newsletter', 'subscribe', 'cookie', 'pagination', 'toc',
  'sidebar', 'widget', 'author', 'tags', 'tag', 'categories', 'category',
  'footer', 'header', 'promo', 'banner', 'advert', 'ads', 'affiliate',
]);
const NOISE_HEADING = /^(?:discover more|more (?:to )?(?:read|articles?|posts?|stories?|from)|related (?:posts?|articles?|reading|stories|content|books?)|recommended (?:reading|posts?|articles?)|you (?:may|might) (?:also )?(?:like|enjoy|read|find useful)|keep reading|read next|comments?|leave a comment|join the discussion|share (?:this|article|post)|subscribe|newsletter|in this article|table of contents|contents|author|about the author|tags?|categories|more from)$/i;
const PLACEHOLDER_URL = /(?:^data:|blank|placeholder|spacer|loading|lazy|1x1|pixel|track(?:ing)?|dummy)/i;
const ASSET_EXT = /^(png|jpe?g|webp|gif|avif|wav|mp3|m4a|ogg|mp4|webm)$/;
const KIND_FALLBACK = { image: 'png', audio: 'wav', video: 'mp4' };

export function normalizeSourceURL(value) {
  let u;
  try { u = new URL(String(value).trim()); } catch { return ''; }
  if (u.protocol !== 'https:' || u.port || u.username || u.password) return '';
  // A hash router identifies a whole document, unlike an in-page anchor.
  const route = /^#!?\//.test(u.hash) ? u.hash : '';
  if (u.pathname === '/' && !route && !u.search) return '';
  if (value.length > MAX_URL_LENGTH) return '';
  if (isPrivateHost(u.hostname)) return '';
  return u.origin + (u.pathname.replace(/\/+$/, '') || '/') + u.search + route;
}

export function isPrivateHost(hostname) {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (h.includes(':')) {
    // IPv6 literal: loopback, link-local and unique-local ranges.
    return h === '::1' || /^(fe80|fc|fd)/.test(h);
  }
  const parts = h.split('.');
  if (parts.length !== 4 || parts.some(p => !/^\d{1,3}$/.test(p))) return false;
  const [a, b] = parts.map(Number);
  if (parts.some(p => Number(p) > 255)) return false;
  return a === 0 || a === 10 || a === 127 || a >= 224
    || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168);
}

function squash(s) { return String(s || '').replace(/\s+/g, ' ').trim(); }
function wordsOf(el) { return (el.textContent || '').match(/[A-Za-z0-9’'’-]+/g)?.length || 0; }

function safeResolve(raw, base) {
  try {
    let u = new URL(raw, base);
    // Readability rewrites relative URLs against doc.baseURI. Inside the
    // Android WebView a parsed document's baseURI is the app origin
    // (https://localhost), so those absoluted values must be re-based against
    // the real article URL.
    if (isPrivateHost(u.hostname)) {
      const b = new URL(base);
      if (!isPrivateHost(b.hostname)) u = new URL(u.pathname + u.search + u.hash, b);
    }
    return u.protocol === 'https:' ? u : null;
  } catch { return null; }
}

function pickSrcset(str) {
  let best = '', bestWidth = -1;
  for (const part of str.split(',')) {
    const [url, ...desc] = part.trim().split(/\s+/);
    if (!url) continue;
    const text = desc.join(' ');
    let width = 0;
    const wm = /(\d+)w/.exec(text), xm = /([\d.]+)x/.exec(text);
    if (wm) width = Number(wm[1]);
    else if (xm) width = Math.round(Number(xm[1]) * 1000);
    if (width >= bestWidth) { bestWidth = width; best = url; }
  }
  return best;
}

function resolveMedia(el, base) {
  if (!el) return null;
  const direct = ['src', 'data-src', 'data-lazy-src', 'data-original', 'data-lazy', 'data-url', 'data-cover'];
  let best = null, bestScore = -1;
  for (const attr of direct) {
    const raw = el.getAttribute?.(attr);
    if (!raw) continue;
    const u = safeResolve(raw, base);
    if (!u) continue;
    const score = (PLACEHOLDER_URL.test(raw) ? 0 : 2) + (attr === 'src' ? 1 : 0);
    if (score > bestScore) { bestScore = score; best = u; }
  }
  for (const attr of ['srcset', 'data-srcset', 'data-lazy-srcset']) {
    const raw = el.getAttribute?.(attr);
    if (!raw) continue;
    const u = safeResolve(pickSrcset(raw), base);
    if (!u) continue;
    const score = PLACEHOLDER_URL.test(raw) ? 0 : 3;
    if (score > bestScore) { bestScore = score; best = u; }
  }
  return best;
}

function isDecorativeImage(el, u) {
  const haystack = `${el.getAttribute('class') || ''} ${el.getAttribute('id') || ''}`;
  const w = Number.parseInt(el.getAttribute('width') || '', 10);
  const h = Number.parseInt(el.getAttribute('height') || '', 10);
  const small = (!Number.isNaN(w) && w <= 96 && (!Number.isNaN(h) ? h <= 96 : true))
    || (!Number.isNaN(h) && h <= 96 && (!Number.isNaN(w) ? w <= 96 : true));
  if (small && /avatar|logo|icon|spacer|pixel|track|blank|placeholder|emoji|badge|button|star|share/i.test(haystack)) return true;
  return /(?:^|[/_-])(?:avatar|avatars|logo|icon|icons|spacer|pixel|track(?:ing)?|blank|placeholder|loading|dummy)(?:[/_.?_-]|$)/i.test(u.pathname);
}

function elementTokens(el) {
  const cls = el.getAttribute?.('class') || '';
  const id = el.getAttribute?.('id') || '';
  return `${cls} ${id}`.split(/[^A-Za-z0-9]+/).filter(Boolean).map(t => t.toLowerCase());
}

function isNoiseElement(el, rootParagraphs) {
  const tokens = elementTokens(el);
  if (!tokens.length) return false;
  const hit = tokens.some(t => SITE_NOISE_TOKENS.has(t)
    || /^(?:related|recommend|comment|share|social|breadcrumb|pagination|newsletter|subscribe|cookie|sidebar|widget|author|promo|footer|header|advert|ads?)/.test(t));
  if (!hit) return false;
  // Never remove the main body even if its wrapper carries a noisy token
  // (e.g. <div class="content js-toc-content">).
  const ownParagraphs = el.querySelectorAll('p').length;
  if (ownParagraphs >= rootParagraphs * 0.5) return false;
  return true;
}

function pruneNoise(root) {
  const rootParagraphs = root.querySelectorAll('p').length || 1;
  for (const el of [...root.querySelectorAll('*')]) {
    if (el === root) continue;
    if (isNoiseElement(el, rootParagraphs)) el.remove();
  }
  // Readability sometimes keeps a tail "Discover more / Related posts" block
  // as a heading followed by cards. Remove the whole trailing section once the
  // article itself is already long enough.
  const rootWords = wordsOf(root);
  for (const el of [...root.querySelectorAll('h2,h3,h4,h5')]) {
    const heading = squash(el.textContent);
    if (!NOISE_HEADING.test(heading)) continue;
    if (wordsBeforeHeading(root, el) <= 120) continue;
    let container = el;
    let parent = el.parentElement;
    // Climb only through small wrappers; never swallow the body container.
    while (parent && parent !== root) {
      const identity = `${parent.className || ''} ${parent.id || ''}`;
      if (/(article|post|entry|content)/i.test(identity)) break;
      if (wordsOf(parent) > rootWords * 0.5) break;
      if (parent.children.length > 2) break;
      container = parent;
      parent = parent.parentElement;
    }
    let node = container;
    while (node) {
      const next = node.nextElementSibling;
      node.remove();
      node = next;
    }
    return;
  }
}

function wordsBeforeHeading(root, heading) {
  try {
    const range = root.ownerDocument.createRange();
    range.setStart(root, 0);
    range.setEnd(heading, 0);
    return range.toString().match(/[A-Za-z0-9’'’-]+/g)?.length || 0;
  } catch {
    return 0;
  }
}

export function heuristicRoot(doc) {
  const selectors = [
    'article', 'main', '[role="main"]', '[itemtype*="Article"]',
    '[class*="article" i]', '[id*="article" i]',
    '[class*="post-content" i]', '[class*="entry-content" i]',
    '[class*="article-content" i]', '[class*="content" i]',
  ];
  const seen = new Set();
  const candidates = [];
  for (const selector of selectors) {
    for (const el of doc.querySelectorAll(selector)) {
      if (seen.has(el)) continue;
      seen.add(el);
      if (el.closest('nav,header,footer,aside,[role="navigation"],[role="banner"],[role="contentinfo"]')) continue;
      const words = wordsOf(el);
      const paragraphs = el.querySelectorAll('p').length;
      if (words < 200 || paragraphs < 3) continue;
      candidates.push({ el, score: words + paragraphs * 40 });
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  return candidates[0]?.el || doc.body;
}

function stripSiteSuffix(title, host) {
  let text = squash(title);
  if (!text) return '';
  const label = host.split('.').at(-2)?.toLowerCase();
  const parts = text.split(/\s+[|\-–—·]\s+/);
  if (parts.length > 1) {
    const tail = parts.at(-1).toLowerCase();
    if ((label && tail.includes(label)) || /^(blog|news|research|docs|developer|developers|engineering)$/.test(tail)) {
      parts.pop();
      text = parts.join(' - ');
    }
  }
  return squash(text);
}

function articleTitle(doc,host,readabilityTitle){
  const metadata=stripSiteSuffix(doc.querySelector('meta[property="og:title"]')?.content,host);
  const tab=squash(doc.title);
  const headings=[...doc.querySelectorAll('h1')].filter(h=>!h.closest('nav,aside,footer'))
    .map(h=>squash(h.textContent).replace(/\s*¶$/,'')).filter(Boolean);
  // A blog masthead can be the first (or only) H1. Prefer the heading that agrees with the publisher.
  return headings.find(h=>metadata===h||tab===h||[metadata,tab].some(t=>t.startsWith(h+' - ')||t.startsWith(h+' | ')))
    || metadata || (headings.length===1 && !doc.querySelector('header h1') ? headings[0] : '')
    || stripSiteSuffix(readabilityTitle,host) || stripSiteSuffix(tab,host) || headings.at(-1);
}

function recoverLead(doc,root){
  // Some layouts put the introduction outside the scored body. Align at a real
  // paragraph in a semantic article/main, then restore missing preceding prose in order.
  const blocks='p,li,h2,h3';
  const kept=new Set([...root.querySelectorAll(blocks)].map(n=>squash(n.textContent)));
  const anchor=[...root.querySelectorAll('p')].map(n=>squash(n.textContent)).find(t=>t.length>=45);
  if(!anchor)return;
  for(const scope of doc.querySelectorAll('article,main,[role=main]')){
    const before=[];
    for(const node of scope.querySelectorAll(blocks)){
      if(node.closest('nav,aside,footer,form,[hidden],[aria-hidden=true],[role=navigation]')||node.querySelector(blocks))continue;
      const text=squash(node.textContent);
      if(text===anchor){
        if(before.length && before.some(n=>n.localName==='p') && before.length<=65){
          root.prepend(...before.map(n=>n.cloneNode(true)));
        }
        return;
      }
      if(text && !kept.has(text) && !elementTokens(node).includes('author') && squash(node.querySelector('a')?.textContent)!==text)before.push(node);
    }
  }
}

function parseFragment(html) {
  const holder = document.createElement('template');
  holder.innerHTML = html;
  return holder.content;
}

// Make Readability absolutize relative links against the article URL rather
// than the WebView origin (https://localhost). Pages that declare their own
// <base> are left untouched.
function ensureDocumentBase(doc, pageURL) {
  if (doc.querySelector('base[href]')) return;
  let href = '';
  try {
    const u = new URL(pageURL);
    if (u.protocol === 'https:' && !isPrivateHost(u.hostname)) href = u.href;
  } catch { return; }
  if (!href) return;
  const base = doc.createElement('base');
  base.setAttribute('href', href);
  (doc.head || doc.documentElement).prepend(base);
}

export function extractArticleDocument(html, pageURL, {manual=false}={}) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  ensureDocumentBase(doc, pageURL);
  const host = (() => { try { return new URL(pageURL).hostname; } catch { return ''; } })();
  // Keep the original document for metadata, missing introductions and fallback extraction.
  let readabilityRoot = null;
  let readabilityTitle = '';
  try {
    const article = new Readability(doc.cloneNode(true)).parse();
    if (article?.content) {
      readabilityRoot = parseFragment(article.content);
      readabilityTitle = article.title || '';
    }
  } catch { /* fall through to heuristic */ }

  const readabilityWords = readabilityRoot ? wordsOf(readabilityRoot) : 0;
  const heuristic = readabilityWords >= MIN_ARTICLE_WORDS ? null : heuristicRoot(doc);
  const heuristicWords = heuristic ? wordsOf(heuristic) : 0;

  let root;
  if (readabilityWords >= MIN_ARTICLE_WORDS) root = readabilityRoot;
  else if (heuristicWords > readabilityWords + 50) root = heuristic;
  else if (readabilityRoot) root = readabilityRoot;
  else root = heuristic;

  // An explicit reader selection is also useful for a short note. The automatic
  // path keeps the stronger threshold so that menus do not become articles.
  if (!root || wordsOf(root) < (manual ? 25 : MIN_ARTICLE_WORDS)) {
    throw new Error('未能在该页面找到正文，可能需要登录或由 JavaScript 渲染；可直接粘贴文章文本。');
  }
  pruneNoise(root);
  if(root===readabilityRoot)recoverLead(doc,root);
  const title = articleTitle(doc,host,readabilityTitle);
  if (!title) throw new Error('未能识别文章标题；可直接粘贴文章文本。');
  return { root, title, doc };
}

// Walk the chosen root into the same line/asset/extras contract the legacy
// parser produced. Every block is counted through parseWeeklySource by the
// caller so structural checks stay identical.
export async function walkArticle(root, doc, { url, title, hash }) {
  const lines = [];
  const assets = [];
  const extras = [];
  const seen = new Map();
  let blocks = 0;
  let wordsSeen = 0;
  let imageCount = 0;

  const add = (kind, value) => extras.push({ after: blocks - 1, kind, value });

  async function assetFor(el, tag) {
    const src = resolveMedia(el, url) || (tag !== 'img' ? resolveMedia(el.querySelector('source'), url) : null);
    if (!src) return;
    if (tag === 'img' && isDecorativeImage(el, src)) return;
    let i = seen.get(src.href);
    if (i == null) {
      i = assets.length;
      seen.set(src.href, i);
      const ext = (src.searchParams.get('fm') || src.pathname.split('.').pop() || '').toLowerCase();
      const kind = tag === 'img' ? 'image' : tag;
      const fmt = ASSET_EXT.test(ext) ? ext : KIND_FALLBACK[kind] || 'png';
      assets.push({ url: src.href, name: await hash(src.href) + '.' + fmt, kind });
    }
    imageCount++;
    const caption = squash(el.closest('figure')?.querySelector('figcaption')?.textContent || el.getAttribute('alt') || '');
    add('asset', { i, caption });
  }

  async function walk(node) {
    if (node.nodeType !== 1) return;
    const tag = node.localName;
    if (BLOCK_SKIP_TAGS.has(tag)) return;

    if (['img', 'video', 'audio'].includes(tag)) {
      await assetFor(node, tag);
      return;
    }
    if (tag === 'iframe') {
      const u = safeResolve(node.getAttribute('src'), url);
      if (u) add('link', u.href);
      return;
    }
    if (tag === 'pre') { add('code', node.textContent); return; }
    if (tag === 'table') {
      add('table', [...node.querySelectorAll('tr')].map(row => [...row.cells].map(c => squash(c.textContent))));
      return;
    }
    if (BLOCK_TAGS.test(tag) && !node.querySelector('img,video,audio,iframe,table,p,li,pre')) {
      const text = squash(node.textContent);
      if (!text || text === title) return;
      wordsSeen += wordsOf(node);
      if (/^h/.test(tag)) {
        if (NOISE_HEADING.test(text) && wordsSeen > 120) return;
        lines.push(tag === 'h2' ? '## ' + text : '### ' + text);
      } else {
        if (!/[a-zA-Z]/.test(text)) return;
        // Skip an isolated breadcrumb / site-name link at the very top,
        // including a chain such as <a>Category</a><a>News</a>.
        if (blocks < 2 && text.length <= 40 && node.children.length > 0
          && [...node.children].every(c => c.localName === 'a')) return;
        lines.push(text);
      }
      // Count exactly the text blocks the legacy reader will construct.
      const part = parseWeeklySource('# ' + title + '\n\n' + lines.at(-1), { titles: [] });
      if (part.reader.blocks.length) blocks += part.reader.blocks.length;
      return;
    }
    for (const child of node.children) await walk(child);
  }

  // Readability hands back a DocumentFragment, whose nodeType is 11; walk its
  // element children directly so the first real block is not skipped.
  if (root.nodeType === 11) {
    for (const child of root.children) await walk(child);
  } else {
    await walk(root);
  }

  // Some sites only expose a hero image in og:image and leave the body without
  // any <img> (or all body images are avatars/logos).
  if (imageCount === 0) {
    const meta = doc.querySelector('meta[property="og:image"],meta[name="twitter:image"]');
    const hero = meta?.getAttribute('content');
    const u = hero ? safeResolve(hero, url) : null;
    if (u && !seen.has(u.href)) {
      const ext = (u.pathname.split('.').pop() || '').toLowerCase();
      const fmt = ASSET_EXT.test(ext) ? ext : 'png';
      const i = assets.length;
      seen.set(u.href, i);
      assets.push({ url: u.href, name: await hash(u.href) + '.' + fmt, kind: 'image' });
      add('asset', { i, caption: '' });
    }
  }

  if (assets.length > MAX_ARTICLE_ASSETS) throw new Error('原文媒体数量超过上限');
  return { lines, assets, extras };
}
