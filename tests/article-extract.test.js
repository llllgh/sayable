// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import {
  normalizeSourceURL,
  isPrivateHost,
  extractArticleDocument,
  walkArticle,
  heuristicRoot,
} from '../js/article-extract.js';
import { parseWeeklySource } from '../js/weekly-source.js';

const hash = async text => 'h' + text.length.toString(16).padStart(63, '0');

const bodyParagraphs = [
  'The company has reached its twenty sixth year, and the team is focusing on the developer experience more than ever before. Every tool should help people ship better software with less friction.',
  'Across the organization, engineers are spending time on the quality of the editor, the runtime, and the collaboration layer. These investments compound over many releases and shape how teams work every day.',
  'We are also simplifying the upgrade path so that old projects move forward without rewriting configuration by hand. Migration tooling will explain what changed and offer a safe preview before applying edits.',
  'Feedback from customers drives the roadmap. The most requested features are not always the loudest ones, and the team reads support tickets, community forums, and internal usage data together.',
  'The next release will include faster indexing, better refactoring previews, and a redesigned settings panel. Early testers report that cold starts feel noticeably shorter on large repositories.',
  'Security remains a top priority. Dependency scanning and trusted package recommendations will be enabled by default, while advanced controls stay available for regulated teams.',
];

function pageHTML({ withH1 = true, title = 'JetBrains at 26: Our Priorities', siteName = 'JetBrains Blog', ogImage = true, ogTitle = true, lazyImage = true } = {}) {
  return `<!doctype html><html><head>
<title>${title} - ${siteName}</title>
${ogTitle ? `<meta property="og:title" content="${title}">` : ''}
${ogImage ? '<meta property="og:image" content="https://blog.jetbrains.com/wp-content/uploads/2026/12/hero.png">' : ''}
</head><body>
<header class="site-header"><nav class="main-nav"><a href="/">Home</a><a href="/blog">Blog</a></nav></header>
<section class="article-section">
  <div class="container">
    <div class="article-header">
      ${withH1 ? '<h1>' + title + '</h1>' : ''}
      <div class="author-post"><span class="author__name">Jane Doe</span></div>
    </div>
    <div class="content js-toc-content">
      <p><a href="/blog">JetBrains News</a></p>
      ${bodyParagraphs.slice(0, 2).map(p => `<p>${p}</p>`).join('')}
      <h2>Priorities for the year</h2>
      ${bodyParagraphs.slice(2, 4).map(p => `<p>${p}</p>`).join('')}
      ${lazyImage ? `<img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" data-src="https://blog.jetbrains.com/wp-content/uploads/2026/12/diagram-768.png" srcset="https://blog.jetbrains.com/wp-content/uploads/2026/12/diagram-768.png 768w, https://blog.jetbrains.com/wp-content/uploads/2026/12/diagram-1280.png 1280w" alt="Architecture diagram">` : ''}
      <h3>Developer tooling</h3>
      ${bodyParagraphs.slice(4).map(p => `<p>${p}</p>`).join('')}
    </div>
    <div class="js-toc"><a href="#priorities">Priorities</a></div>
    <div class="container comments-container"><div class="content"><div id="remark42">Please share your thoughts in the comments section below.</div></div></div>
  </div>
</section>
<div class="section light-gray-bg"><div class="section__head"><h2>Discover more</h2></div>
  <div class="row"><a class="card" href="https://blog.jetbrains.com/blog/2026/10/other/">
    <h4>Air Governance</h4><p>Card summary text about agent governance and access control.</p>
  </a></div>
</div>
<footer class="footer"><p>Footer links and legal text.</p></footer>
</body></html>`;
}

async function extractLines(html, url) {
  const { root, title, doc } = extractArticleDocument(html, url);
  const result = await walkArticle(root, doc, { url, title, hash });
  const raw = ['# ' + title, ...result.lines].join('\n\n');
  const parsed = parseWeeklySource(raw, { titles: [] });
  return { ...result, title, raw, paragraphs: parsed.paragraphs.length };
}

describe('normalizeSourceURL', () => {
  it('accepts arbitrary https article URLs and keeps query strings', () => {
    expect(normalizeSourceURL('https://blog.jetbrains.com/blog/2026/12/01/jetbrains-at-26-our-priorities/'))
      .toBe('https://blog.jetbrains.com/blog/2026/12/01/jetbrains-at-26-our-priorities');
    expect(normalizeSourceURL('https://example.com/post?id=42'))
      .toBe('https://example.com/post?id=42');
  });

  it('rejects non-https, roots, ports, credentials and private hosts', () => {
    expect(normalizeSourceURL('http://example.com/post')).toBe('');
    expect(normalizeSourceURL('https://example.com/')).toBe('');
    expect(normalizeSourceURL('https://example.com:8443/post')).toBe('');
    expect(normalizeSourceURL('https://user:pass@example.com/post')).toBe('');
    expect(normalizeSourceURL('https://localhost/post')).toBe('');
    expect(normalizeSourceURL('https://127.0.0.1/post')).toBe('');
    expect(normalizeSourceURL('https://10.2.3.4/post')).toBe('');
    expect(normalizeSourceURL('https://192.168.1.10/post')).toBe('');
    expect(normalizeSourceURL('https://169.254.169.254/latest/meta-data')).toBe('');
    expect(normalizeSourceURL('https://[::1]/post')).toBe('');
    expect(normalizeSourceURL('not a url')).toBe('');
  });

  it('classifies private addresses directly', () => {
    expect(isPrivateHost('172.16.0.1')).toBe(true);
    expect(isPrivateHost('172.32.0.1')).toBe(false);
    expect(isPrivateHost('8.8.8.8')).toBe(false);
    expect(isPrivateHost('fe80::1')).toBe(true);
  });
});

describe('generic article extraction', () => {
  const url = 'https://blog.jetbrains.com/blog/2026/12/01/jetbrains-at-26-our-priorities/';

  it('extracts a blog without <article> and strips chrome, comments and related cards', async () => {
    const out = await extractLines(pageHTML(), url);
    const text = out.lines.join('\n');
    expect(out.title).toBe('JetBrains at 26: Our Priorities');
    expect(out.paragraphs).toBeGreaterThan(3);
    expect(text).toContain('Priorities for the year');
    expect(text).toContain('Developer tooling');
    expect(text).not.toMatch(/Discover more/);
    expect(text).not.toMatch(/Air Governance/);
    expect(text).not.toMatch(/JetBrains News/);
    expect(text).not.toMatch(/comments section below/);
    expect(text).not.toMatch(/Footer links/);
    const urls = out.assets.map(a => a.url);
    expect(urls).toContain('https://blog.jetbrains.com/wp-content/uploads/2026/12/diagram-1280.png');
    expect(urls.some(u => u.includes('avatar'))).toBe(false);
    expect(out.extras.some(e => e.kind === 'asset')).toBe(true);
  });

  it('falls back to og:image hero when the body has no usable image', async () => {
    const out = await extractLines(pageHTML({ lazyImage: false }), url);
    expect(out.assets.map(a => a.url)).toContain('https://blog.jetbrains.com/wp-content/uploads/2026/12/hero.png');
  });

  it('strips a trailing site name from the document title when no h1 exists', async () => {
    const html = pageHTML({ withH1: false, ogTitle: false, title: 'Conway Proof', siteName: 'overreacted' });
    const out = await extractLines(html, 'https://overreacted.io/how-i-vibed-a-proof/');
    expect(out.title).toBe('Conway Proof');
  });

  it('uses the actual post title when the page also has a site masthead',async()=>{
    const html=pageHTML().replace('<body>','<body><h1>The Developer Blog</h1>');
    expect((await extractLines(html,url)).title).toBe('JetBrains at 26: Our Priorities');
    expect((await extractLines(html.replace('<h1>JetBrains at 26: Our Priorities</h1>',''),url)).title).toBe('JetBrains at 26: Our Priorities');
  });

  it('uses the entry-content container via the heuristic when structured tags are absent', () => {
    const html = `<html><body><div class="site"><div class="entry-content">${
      bodyParagraphs.map(p => `<p>${p}</p>`).join('')
    }${bodyParagraphs.slice(0, 2).map(p => `<p>${p}</p>`).join('')}</div></div></body></html>`;
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const root = heuristicRoot(doc);
    expect(root.className).toContain('entry-content');
  });

  it('re-bases root-relative media against the article URL when the document baseURI is the app origin', async () => {
    const { Window } = await import('happy-dom');
    const win = new Window({ url: 'https://localhost/' });
    const g = globalThis;
    const savedParser = g.DOMParser;
    const savedDocument = g.document;
    g.DOMParser = win.DOMParser;
    g.document = win.document;
    try {
      const html = `<!doctype html><html><head><title>Relative Media Post</title></head><body>
        <article><h1>Relative Media Post</h1>
        ${bodyParagraphs.map(p => `<p>${p}</p>`).join('')}
        <img src="/wp-content/uploads/2026/12/diagram.png" alt="diagram">
        </article></body></html>`;
      const out = await extractLines(html, 'https://example.com/blog/relative-media/');
      expect(out.assets.map(a => a.url)).toContain('https://example.com/wp-content/uploads/2026/12/diagram.png');
      expect(out.assets.some(a => a.url.includes('localhost'))).toBe(false);
    } finally {
      g.DOMParser = savedParser;
      g.document = savedDocument;
    }
  });

  it('rejects pages without enough body text', () => {
    expect(() => extractArticleDocument(
      '<html><body><article><p>Too short.</p></article></body></html>',
      'https://example.com/post',
    )).toThrow(/正文/);
  });
});
