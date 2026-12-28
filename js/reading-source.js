import {Capacitor,registerPlugin} from '@capacitor/core';
import {Filesystem,Directory} from '@capacitor/filesystem';
import {parseWeeklySource,weeklyHash,validateWeeklySource} from './weekly-source.js';
import {normalizeSourceURL,extractArticleDocument,walkArticle} from './article-extract.js';
import {esc} from './ui.js';
import {withAudioWrite} from './reading-space.js';

const native=Capacitor.getPlatform()==='android',directory=Directory.Data;
const webFallback=()=>Object.assign(Error('请打开原文，复制英文正文后粘贴到这里。'),{code:'PASTE_ORIGINAL'});
const webClient={
  async fetch({url,page,kind,limit,book,name},signal){
    if(!import.meta.env.DEV)throw webFallback();
    const r=await fetch('/__reading-source',{method:'POST',signal,headers:{'Content-Type':'application/json'},
      body:JSON.stringify({url,kind:page?'page':kind,limit})});
    if(!r.ok)throw Error((await r.json().catch(()=>null))?.error||'未能读取原文，请稍后重试');
    if(page)return r.json();
    const data=await r.blob();
    await Filesystem.writeFile({directory,path:`${folder(book)}/${name}`,recursive:true,data});
    return {bytes:data.size};
  }
};
const api=native?registerPlugin('ReadingSource'):webClient;
export function sourceURL(value){return normalizeSourceURL(value);}
async function parsePage({html,url},identity,manual=false){
  const {root,title,doc}=extractArticleDocument(html,url,{manual});
  const {lines,assets,extras}=await walkArticle(root,doc,{url,title,hash:weeklyHash});
  const raw=['# '+title,...lines].join('\n\n');validateWeeklySource(raw);
  const parsed=parseWeeklySource(raw,{titles:[]});
  const blocks=lines.reduce((count,line)=>{
    const part=parseWeeklySource('# '+title+'\n\n'+line,{titles:[]});
    return count+part.reader.blocks.length;
  },0);
  if(!parsed.paragraphs.length||blocks!==parsed.reader.blocks.length)throw Error('未能可靠解析文章结构');
  return {raw,title,source:{url:identity,assets,extras}};
}

/** One tap: direct HTML first; render once on an extraction miss. Manual opening requires a reader tap. */
export async function fetchSource(input,{manual=false,status=()=>{},signal,client=api}={}){
  const identity=sourceURL(input);
  if(!identity)throw Error('只支持公开 HTTPS 文章链接');
  const url=new URL(input).href;
  const check=()=>{if(signal?.aborted)throw new DOMException('已取消导入','AbortError');};
  const limit=e=>/超过.{0,16}上限|网页过大/.test(e.message);
  check();
  // The server never receives a fragment route: its HTML belongs to the shell, not the requested chapter.
  if(!manual&&!/^#!?\//.test(new URL(url).hash)){
    const page=client===webClient?await client.fetch({url,page:true},signal):await client.fetch({url,page:true});
    check();
    try{return await parsePage({...page,url:page.url||url},identity);}
    catch(e){
      if(limit(e))throw e;
      if(client===webClient){
        try{return await parsePage({...page,url:page.url||url},identity,true);}catch(err){if(limit(err))throw err;throw webFallback();}
      }
      if(!/<script\b/i.test(page.html))throw Object.assign(Error('原文较短或结构不明确，可打开原文后导入。'),{code:'OPEN_ORIGINAL'});
    }
  }
  check();
  if(client===webClient)throw webFallback();
  status(manual?'请在原网页中确认正文。':'正在加载网页正文…');
  const token=crypto.randomUUID(),cancel=()=>{void client.cancelRender({token}).catch(()=>{});};
  signal?.addEventListener('abort',cancel,{once:true});
  try{
    const page=await client.render({url,token,manual});
    check();
    try{return await parsePage(page,manual?(sourceURL(page.url)||identity):identity,manual);}
    catch(e){
      if(limit(e))throw e;
      throw Object.assign(Error(manual?'当前页面未找到可导入的英文正文，可直接粘贴正文。':'未能自动读取，可打开原文或直接粘贴正文。'),{code:'OPEN_ORIGINAL'});
    }
  }finally{signal?.removeEventListener('abort',cancel);}
}
const folder=id=>'reading-original/'+id;
export async function originalFiles(book){
  if(!book.source)return [];
  try{return (await Filesystem.readdir({directory,path:folder(book.id)})).files.filter(f=>f.type==='file');}
  catch(e){if(e.code==='OS-PLUG-FILE-0008'||/not exist|not found|no such/i.test(e.message))return [];throw e;}
}
const downloads=new Map();
export const downloadingOriginals=id=>downloads.has(id);
export function startOriginalDownload(book,progress){
  if(!downloads.has(book.id))downloads.set(book.id,withAudioWrite(()=>downloadOriginals(book,progress),{narration:false}).finally(()=>{
    downloads.delete(book.id);window.dispatchEvent(new CustomEvent('reading-media',{detail:book.id}));
  }));
  return downloads.get(book.id);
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
export async function sourceRenderer(book,episode,signal){
  if(!book.source)return null;
  const files=new Map(),objectURLs=[];
  for(const f of await originalFiles(book)){
    if(signal?.aborted)break;
    if(native)files.set(f.name,Capacitor.convertFileSrc(f.uri));
    else{
      const {data}=await Filesystem.readFile({directory,path:`${folder(book.id)}/${f.name}`});
      if(data instanceof Blob){const u=URL.createObjectURL(data);objectURLs.push(u);files.set(f.name,u);}
    }
  }
  const release=()=>{objectURLs.splice(0).forEach(u=>URL.revokeObjectURL(u));signal?.removeEventListener('abort',release);};
  if(signal?.aborted)release();else if(objectURLs.length)signal?.addEventListener('abort',release,{once:true});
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
  return {release,missing:book.source.assets.filter(a=>!files.has(a.name)).length,after:i=>groups.get(i)||'',at:i=>byParagraph.get(i)||''};
}
