import {Capacitor,registerPlugin} from '@capacitor/core';
import {Filesystem,Directory} from '@capacitor/filesystem';
import {parseWeeklySource,weeklyHash,validateWeeklySource} from './weekly-source.js';
import {esc} from './ui.js';

const api=registerPlugin('ReadingSource'),directory=Directory.Data;
export function sourceURL(value){
  try{const u=new URL(value);if(u.protocol!=='https:'||u.port||u.username||u.password)return '';
    if(!(u.hostname==='developers.openai.com'&&/^\/cookbook\/examples\/[\w/-]+$/i.test(u.pathname)||u.hostname==='www.anthropic.com'&&/^\/research\/[\w-]+\/?$/.test(u.pathname)))return '';
    return u.origin+u.pathname.replace(/\/$/,'');
  }catch{return '';}
}
const squash=s=>s.replace(/\s+/g,' ').trim();
export async function fetchSource(url){
  const {html}=await api.fetch({url,page:true});
  // Detached template: nothing from the source document executes or loads.
  const tpl=document.createElement('template');tpl.innerHTML=html;
  const doc=tpl.content,article=doc.querySelector('article'), title=squash(doc.querySelector('h1')?.textContent||'');
  if(!article||!title)throw Error('未找到原文，可能是站点验证页。');
  const lines=['# '+title], assets=[],extras=[], seen=new Map();let blocks=0;
  const chapter=/anthropic\.com/.test(new URL(url).host)?3:2;
  async function walk(n){
    if(n.nodeType!==1)return;
    const tag=n.localName;
    if(['nav','script','style','svg','button','h1','figcaption','noscript','aside','footer','template'].includes(tag))return;
    const add=(kind,value)=>extras.push({after:blocks-1,kind,value});
    if(['img','video','audio'].includes(tag)){
      const src=n.getAttribute('src')||n.querySelector('source')?.getAttribute('src');if(!src)return;
      const u=new URL(src,url);if(u.protocol!=='https:')return;
      let i=seen.get(u.href);
      if(i==null){i=assets.length;seen.set(u.href,i);
        const ext=(u.searchParams.get('fm')||u.pathname.split('.').pop()).toLowerCase(),kind=tag==='img'?'image':tag;
        const fmt=/^(png|jpe?g|webp|gif|avif|wav|mp3|m4a|ogg|mp4|webm)$/.test(ext)?ext:{image:'png',audio:'wav',video:'mp4'}[kind];
        assets.push({url:u.href,name:await weeklyHash(u.href)+'.'+fmt,kind});}
      add('asset',{i,caption:squash(n.closest('figure')?.querySelector('figcaption')?.textContent||n.getAttribute('alt')||'')});return;
    }
    if(tag==='iframe'){const u=new URL(n.getAttribute('src')||'',url);if(u.protocol==='https:')add('link',u.href);return;}
    if(tag==='pre'){add('code',n.textContent);return;}
    if(tag==='table'){add('table',[...n.querySelectorAll('tr')].map(row=>[...row.cells].map(c=>squash(c.textContent))));return;}
    if(/^(p|li|blockquote|h[2-6])$/.test(tag)&&!n.querySelector('img,video,audio,iframe,table,p,li,pre')){
      const t=squash(n.textContent);if(!t||t===title)return;
      const line=/^h/.test(tag)?'#'.repeat(+tag[1]<=chapter?2:3)+' '+t:t;
      // Count exactly the text blocks the legacy reader will construct.
      const part=parseWeeklySource('# '+title+'\n\n'+line,{titles:[]});
      if(part.reader.blocks.length){lines.push(line);blocks+=part.reader.blocks.length;}
      return;
    }
    for(const child of n.children)await walk(child);
  }
  await walk(article);const raw=lines.join('\n\n');validateWeeklySource(raw);
  const parsed=parseWeeklySource(raw,{titles:[]});if(!parsed.paragraphs.length||blocks!==parsed.reader.blocks.length)throw Error('未能可靠解析文章结构');
  if(assets.length>200)throw Error('原文媒体数量超过上限');
  return {raw,title,source:{url,assets,extras}};
}
const folder=id=>'reading-original/'+id;
export async function originalFiles(book){
  if(!book.source)return [];
  try{return (await Filesystem.readdir({directory,path:folder(book.id)})).files.filter(f=>f.type==='file');}
  catch(e){if(e.code==='OS-PLUG-FILE-0008'||/not exist|not found|no such/i.test(e.message))return [];throw e;}
}
export async function downloadOriginals(book,progress=()=>{}){
  const existing=new Map((await originalFiles(book)).map(f=>[f.name,f.size]));let bytes=[...existing.values()].reduce((a,b)=>a+b,0),saved=0;
  const errors=[];
  for(const [i,a] of book.source.assets.entries()){
    progress('正在保存原文媒体 '+(i+1)+' / '+book.source.assets.length);
    if(existing.get(a.name)){saved++;continue;}
    try{const {bytes:n}=await api.fetch({url:a.url,kind:a.kind,name:a.name,book:book.id,limit:Math.min(64_000_000,160_000_000-bytes)});bytes+=n;saved++;}
    catch(e){errors.push(e.message||'下载失败');}
  }
  return {saved,errors};
}
export async function sourceRenderer(book,episode){
  if(!book.source)return null;
  const files=new Map((await originalFiles(book)).map(f=>[f.name,Capacitor.convertFileSrc(f.uri)]));
  const groups=new Map(),byParagraph=new Map();
  for(const x of book.source.extras){
    let html='';
    if(x.kind==='asset'){
      const a=book.source.assets[x.value.i],u=files.get(a.name),caption=esc(x.value.caption);
      html='<figure class="original-figure">'+(!u?'<small>原文媒体未下载</small>':a.kind==='image'?'<button type="button" data-image="'+esc(u)+'" aria-label="放大原图"><img loading="lazy" src="'+esc(u)+'" alt="'+caption+'"></button>':'<'+a.kind+' controls playsinline preload="metadata" src="'+esc(u)+'"></'+a.kind+'>')+(caption?'<figcaption>'+caption+'</figcaption>':'')+'</figure>';
    }else if(x.kind==='table')html='<div class="original-table"><table>'+x.value.map(row=>'<tr>'+row.map(c=>'<td>'+esc(c)+'</td>').join('')+'</tr>').join('')+'</table></div>';
    else if(x.kind==='code')html='<pre class="original-code">'+esc(x.value)+'</pre>';
    else if(x.kind==='link')html='<a class="btn-text" target="_blank" rel="noopener noreferrer" href="'+esc(x.value)+'">查看原站互动演示 ↗</a>';
    groups.set(x.after,(groups.get(x.after)||'')+html);
    let j=episode.paragraphs.findLastIndex(p=>p.blockIndex<=x.after);
    if(episode.reader.blocks[x.after]?.kind==='heading')j=episode.paragraphs.findIndex(p=>p.blockIndex>x.after);
    j=Math.max(0,j);byParagraph.set(j,(byParagraph.get(j)||'')+html);
  }
  return {missing:book.source.assets.filter(a=>!files.has(a.name)).length,after:i=>groups.get(i)||'',at:i=>byParagraph.get(i)||''};
}
