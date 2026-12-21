import { createStore, keys, getMany, get, setMany, update, clear, delMany } from 'idb-keyval';
import { parseWeeklySource, validateWeeklySource, weeklyHash } from './weekly-source.js';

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
export function exclusiveHashes(articles,ids){
  const selected=new Set(ids),keep=new Set(articles.filter(a=>!selected.has(a.id)).flatMap(a=>a.hashes));
  return [...new Set(articles.filter(a=>selected.has(a.id)).flatMap(a=>a.hashes).filter(h=>!keep.has(h)))];
}
export async function resetReading() { await clear(db); cached = undefined; localStorage.removeItem(legacyKey); }

export async function addArticle(raw, filename = '',layout={}) {
  if(/^https?:\/\/\S+$/i.test(raw.trim()))throw Error('这里只收到了网页链接。请复制文章正文，再粘贴到「导入文章」。');
  validateWeeklySource(raw);
  const parsed = parseWeeklySource(raw,layout);
  if (!parsed.paragraphs.length) throw new Error('没有找到英文正文，请粘贴英文或双语文章。');
  const id = await weeklyHash(raw);
  const metaKey = 'meta:' + id;
  const prior = await get(metaKey, db);
  const title = parsed.title === '本周文章' ? filename.replace(/\.(txt|md)$/i, '') || parsed.paragraphs[0].sentences[0].slice(0, 72) : parsed.title;
  const article = { title,layout,count: parsed.paragraphs.length, ...prior, id, archived: false, opened: Date.now() };
  await setMany([[metaKey, article], ['text:' + id, raw]], db);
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
  return meta && raw ? { ...meta, raw } : null;
}
export function editArticle(id, changes) {
  return update('meta:' + id, record => {
    if (!record) throw new Error('找不到这篇文章');
    return { ...record, ...changes };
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
export async function removeArticle(articles, scope) {
  const ids=selectionIds(scope);
  const state=readingState(), records=recordsToRemove(articles,ids,state);
  const saved=records.map(([g,k])=>[g,k,state[g][k]]);
  for(const [g,k] of records) delete state[g][k];
  try {
    persistReading();
    await delMany([...ids.flatMap(id=>['meta:'+id,'text:'+id]),...exclusiveHashes(articles,ids).map(h=>'study:'+h)],db);
  } catch(e) {
    for(const [g,k,v] of saved) state[g][k]=v;
    persistReading();
    throw e;
  }
}
