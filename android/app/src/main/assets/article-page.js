// Evaluated only in the remote, unprivileged article WebView. Return data, never executable page code.
(capture) => {
  if (!document.body || !/^https:/.test(location.href)) return {};
  const visible = el => !!el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden';
  if ([...document.querySelectorAll('dialog[open],[role=dialog][aria-modal=true]')].some(visible)) return {dialog:true};
  const root = [...document.querySelectorAll('article,main,[role=main]')].find(el => visible(el) && el.querySelector('p')) || document.body;
  const text = root.innerText.trim();
  if (!capture) return {ready:document.readyState!=='loading' && text.length >= 420 && !!root.querySelector('p,li,blockquote'), stamp:[location.href,text.length,text.slice(-120)].join('|')};
  if (!text) return {};

  const doc = document.implementation.createHTMLDocument(document.title);
  const base = doc.createElement('base');
  base.href = document.baseURI;
  doc.head.append(base);
  for (const el of document.head.querySelectorAll('meta[property^="og:"],meta[name^="twitter:"]')) doc.head.append(el.cloneNode(false));
  // Copy only reading content. Hidden DOM, account fields, scripts and event handlers stay on the site.
  const skip = /^(SCRIPT|STYLE|LINK|META|BASE|IFRAME|OBJECT|EMBED|NOSCRIPT|TEMPLATE|FORM|INPUT|SELECT|BUTTON|TEXTAREA|SVG|CANVAS|NAV|FOOTER)$/i;
  const attrs = ['class','id','role','alt','src','srcset','data-src','data-lazy-src','data-original','data-srcset','width','height'];
  let size = 0, nodes = 0;
  function copy(node, parent) {
    if (++nodes > 50000 || size > 2000000) throw Error('size');
    if (node.nodeType === 3) { size += node.length; parent.append(doc.createTextNode(node.data)); return; }
    if (node.nodeType !== 1 || skip.test(node.tagName) || node.hidden || node.getAttribute('aria-hidden') === 'true') return;
    const style = getComputedStyle(node);
    if (style.display === 'none' || style.visibility === 'hidden') return;
    const name = node.localName;
    const el = doc.createElement(/^[a-z][a-z0-9]*$/.test(name) ? name : 'div');
    for (const key of attrs) if(node.hasAttribute(key)) {
      const val=node.getAttribute(key);
      if(val.length<=8192) el.setAttribute(key,val);
    }
    parent.append(el);
    for (const child of node.childNodes) copy(child,el);
  }
  try { for(const child of root.childNodes) copy(child,doc.body); }
  catch { return {large:true}; }
  const html=doc.documentElement.outerHTML;
  return html.length>2000000 ? {large:true} : {html,url:location.href};
}
