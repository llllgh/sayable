import { createStore, keys, getMany, get, setMany, update, clear, delMany } from 'idb-keyval';
import { parseWeeklySource, plainOutline, validateWeeklySource, weeklyHash } from './weekly-source.js';

const db = createStore('locue-reading-library', 'articles');
const legacyKey = 'locue-weekly-pilot-v1';
let cached;
export function readingState() {
  return cached ??= JSON.parse(localStorage.getItem(legacyKey) || '{}');
}
export function persistReading() { localStorage.setItem(legacyKey, JSON.stringify(readingState())); }
export const readAnalysis=id=>get('study:'+id,db);
export const storeAnalysis=(id,value)=>setMany([['study:'+id,value]],db);
export const readAnalyses=ids=>getMany(ids.map(id=>'study:'+id),db);
export const readPreview=key=>get('preview:'+key,db);
export const savePreview=(key,value)=>setMany([['preview:'+key,value]],db);
export function exclusiveHashes(articles,ids){
  const selected=new Set(ids),keep=new Set(articles.filter(a=>!selected.has(a.id)).flatMap(a=>a.hashes));
  return [...new Set(articles.filter(a=>selected.has(a.id)).flatMap(a=>a.hashes).filter(h=>!keep.has(h)))];
}
export async function resetReading() { await clear(db); cached = undefined; localStorage.removeItem(legacyKey); }

export async function addArticle(raw, filename = '',layout={}) {
  if(/^https?:\/\/\S+$/i.test(raw.trim()))throw Error('这里只收到了网页链接。请复制文章正文，再粘贴到「导入文章」。');
  validateWeeklySource(raw);
  const id = await weeklyHash(raw);
  const metaKey = 'meta:' + id;
  const prior = await get(metaKey, db);
  return saveStructure(raw,id,filename,layout,prior,false);
}
export async function addSourceArticle({raw,source},units){
  const id=await weeklyHash(source.url),prior=await articleById(id);
  if(prior){await editArticle(id,{archived:false,opened:Date.now()});return prior;}
  return saveStructure(raw,id,'',{titles:[],units},{source,title:parseWeeklySource(raw,{titles:[]}).title,structureVersion:2},false);
}
export async function savePracticeEdition(book,units){
  const id=await weeklyHash('locue-practice-v1:'+book.id),existing=await articleById(id);
  if(existing){await editArticle(id,{archived:false,opened:Date.now()});return existing;}
  return saveStructure(book.raw,id,'',{...book.layout,units},{source:book.source,editionOf:book.id,
    title:book.title+' · 精读版',structureVersion:2},false);
}
async function saveStructure(raw,id,filename,requested,prior,opening) {
  const oldLayout={titles:[],...prior?.layout};
  const preserve=prior && (prior.structureVersion || oldLayout.titles?.length || oldLayout.lineBreaks);
  const layout=requested.titles!==undefined?requested:preserve?oldLayout:{...plainOutline(raw),...requested};
  const parsed=parseWeeklySource(raw,layout), ps=parsed.paragraphs;
  if(!ps.length)throw new Error('没有找到英文正文，请粘贴英文或双语文章。');
  const stem=filename.replace(/\.(txt|md)$/i,''),fallback=stem.replaceAll('_',' ')||ps[0].sentences[0].slice(0,72);
  const inferred=parsed.title==='本周文章'?fallback:parsed.title;
  const legacyAuto=prior && !prior.structureVersion && !prior.renamed && parsed.title!=='本周文章' && (prior.title===stem || prior.title.replaceAll('_',' ')===parsed.title);
  const title=prior && !legacyAuto?prior.title:inferred;
  const article={...prior,id,title,layout,count:ps.length,structureVersion:2,archived:opening?prior.archived:false,opened:opening?prior.opened:Date.now()};
  const state=readingState(),before=state.progress?.[id];
  const shape=l=>JSON.stringify([l.titleLine??-1,l.titles||[],!!l.lineBreaks]);
  if(before && prior && shape(oldLayout)!==shape(layout)){
    const old=parseWeeklySource(raw,oldLayout).paragraphs;
    // Match occurrences in source order so repeated paragraphs stay distinct.
    const buckets=new Map(),used=new Map();
    ps.forEach((p,i)=>{if(!buckets.has(p.text))buckets.set(p.text,[]);buckets.get(p.text).push(i)});
    const map=old.map(p=>{const n=used.get(p.text)||0;used.set(p.text,n+1);return buckets.get(p.text)?.[n]});
    const nearest=i=>{for(let j=i;j<map.length;j++)if(map[j]!=null)return map[j];return ps.length-1};
    const pos=structuredClone(before);
    pos.index=nearest(pos.index||0);const p=ps[pos.index];pos.anchor={block:p.blockIndex,offset:p.blockOffset};
    if(map[before.index]==null){pos.sentence=0;delete pos.selected;delete pos.selectedAt}
    if(pos.fullIndex!=null){if(map[pos.fullIndex]==null)pos.fullTime=0;pos.fullIndex=nearest(pos.fullIndex)}
    if(pos.readerAnchor){
      const a=pos.readerAnchor,j=old.findIndex(x=>x.blockIndex===a.block&&x.blockOffset===a.offset);
      if(j<0)delete pos.readerAnchor;
      else{const target=ps[nearest(j)];pos.readerAnchor={from:nearest(a.from??before.index??0),block:target.blockIndex,offset:target.blockOffset}}
    }
    if(pos.offlineSelection)pos.offlineSelection=pos.offlineSelection.map(i=>map[i]).filter(i=>i!=null);
    for(const card of Object.values(pos.reviewCards||{}))if(Number.isInteger(card.index)){
      const end=nearest(card.index+(card.count||1)-1);card.index=nearest(card.index);card.count=Math.max(1,end-card.index+1);
    }
    state.progress[id]=pos;
  }
  try{if(state.progress?.[id]!==before)persistReading();
    await setMany([['meta:'+id,article],['text:'+id,raw]],db);
  }catch(e){if(before && state.progress[id]!==before){state.progress[id]=before;persistReading()}throw e}
  return article;
}
export async function migrateReading() {
  const state = readingState();
  if (!state.custom) return;
  await addArticle(state.custom);
  const original = state.custom;
  delete state.custom;
  try { persistReading(); } catch (err) { state.custom = original; throw err; }
}
export async function listArticles() {
  const ids = (await keys(db)).filter(k => typeof k === 'string' && k.startsWith('meta:'));
  return (await getMany(ids, db)).filter(Boolean).sort((a,b) => b.opened - a.opened);
}
export async function articleById(id) {
  const [meta, raw] = await getMany(['meta:' + id, 'text:' + id], db);
  if(!meta || !raw)return null;
  const current=meta.structureVersion?meta:await saveStructure(raw,id,'',{},meta,true);
  return {...current,raw};
}
export function editArticle(id, changes) {
  return update('meta:' + id, record => {
    if (!record) throw new Error('找不到这篇文章');
    return { ...record, ...changes, ...(changes.title?{renamed:true}:{}) };
  }, db);
}

function selectionIds(scope) {
  const ids=[...new Set(Array.isArray(scope)?scope:[scope])];
  if (!ids.length || ids.some(id=>typeof id!=='string' || !/^[a-f0-9]{64}$/.test(id))) throw Error('请选择有效文章。');
  return ids;
}
export async function archiveSelection(scope, archived) {
  const keys=selectionIds(scope).map(id=>'meta:'+id);
  const rows=await getMany(keys,db);
  if(rows.some(row=>!row || row.archived===archived)) throw Error('文章已变化，请重新选择。');
  await setMany(rows.map((row,i)=>[keys[i],{...row,archived}]),db);
}
export function recordsToRemove(articles, scope, state = readingState()) {
  const ids=selectionIds(scope), selected=new Set(ids);
  const books=articles.filter(a=>selected.has(a.id));
  if(books.length!==ids.length) throw Error('文章已变化，请重新选择。');
  const shared = new Set(articles.filter(a=>!selected.has(a.id)).flatMap(a=>a.hashes));
  const exclusive = new Set(books.flatMap(a=>a.hashes).filter(h=>!shared.has(h)));
  return [
    ...ids.map(id=>['progress',id]),
    ...Array.from(exclusive,h=>['focus',h]),
    ...['lessons','explanations'].flatMap(group => Object.keys(state[group] || {})
      .filter(k=>/^v[12]:/.test(k) && exclusive.has(k.split(':')[1])).map(k=>[group,k]))
  ].filter(([group,k])=>Object.hasOwn(state[group] || {},k));
}
export async function removeArticle(articles, scope, keepText=false) {
  const ids=selectionIds(scope);
  const state=readingState(), records=recordsToRemove(articles,ids,state);
  const saved=records.map(([g,k])=>[g,k,state[g][k]]);
  for(const [g,k] of records) delete state[g][k];
  if(keepText)for(const [g,k,v] of saved)if(g==='progress'){
    state[g][k]=Object.fromEntries(['index','anchor','readerAnchor','sentence','mode','completedAt'].filter(f=>v[f]!==undefined).map(f=>[f,v[f]]));
  }
  try {
    persistReading();
    const exclusive=new Set(exclusiveHashes(articles,ids));
    const previews=(await keys(db)).filter(k=>typeof k==='string'&&k.startsWith('preview:')&&exclusive.has(k.split(':')[2]));
    await delMany([...(keepText?[]:ids.flatMap(id=>['meta:'+id,'text:'+id])),...[...exclusive].map(h=>'study:'+h),...previews],db);
  } catch(e) {
    for(const [g,k,v] of saved) state[g][k]=v;
    persistReading();
    throw e;
  }
}
