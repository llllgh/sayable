import { beforeEach, expect, it, vi } from 'vitest';
import { weeklyHash } from '../js/weekly-source.js';
const records = vi.hoisted(() => new Map());
vi.mock('idb-keyval', () => ({
  createStore: () => records, clear: () => records.clear(),
  delMany: keys=>keys.forEach(k=>records.delete(k)),
  keys: () => [...records.keys()], getMany: ks => ks.map(k => records.get(k)),
  get: k => records.get(k), setMany: pairs => pairs.forEach(([k,v]) => records.set(k,v)),
  update: (k,fn) => records.set(k,fn(records.get(k))),
}));
const raw = '# Currents\n\nWarm water travels north.\n\nCold water sinks.';
it('saves a separate stable practice edition without changing the enrolled source or old progress',async()=>{
  const {addSourceArticle,savePracticeEdition,articleById,readingState,listArticles}=await import('../js/reading-library.js');
  const a=await addSourceArticle({raw,source:{url:'https://example.com/currents',assets:[],extras:[]}});
  const s=readingState();s.progress={[a.id]:{index:1,drafts:{note:'kept'}}};
  const book=await articleById(a.id),plan={v:1,ends:[2]},copy=await savePracticeEdition(book,plan);
  expect(copy).toMatchObject({editionOf:a.id,count:1,layout:{units:plan}});
  expect((await savePracticeEdition(book,plan)).id).toBe(copy.id);
  expect(await articleById(a.id)).toMatchObject({count:2,raw});
  expect(s.progress).toEqual({[a.id]:{index:1,drafts:{note:'kept'}}});expect(await listArticles()).toHaveLength(2);
});
it('reopens a URL snapshot and drops annotations without deleting the source or reading position',async()=>{
  const {addSourceArticle,removeArticle,articleById,readingState}=await import('../js/reading-library.js');
  const source={url:'https://www.anthropic.com/research/example',assets:[],extras:[]};
  const book=await addSourceArticle({raw,source});readingState().progress={[book.id]:{index:1,personalMarks:{x:['saved']}}};
  await addSourceArticle({raw:raw+'\n\nA later revision.',source});
  expect((await articleById(book.id)).raw).toBe(raw);
  await removeArticle([{...book,hashes:[]}],book.id,true);
  expect(await articleById(book.id)).toMatchObject({raw,source});expect(readingState().progress[book.id]).toEqual({index:1});
});
it('repairs a legacy TXT on opening, remapping saved positions to unchanged body text',async()=>{
  const {articleById,readingState,addArticle,editArticle}=await import('../js/reading-library.js');
  const source='Ocean Notes\n\nFirst layer\n\nWater moves. Ice melts.\n\nSecond layer\n\nWater sinks.';
  const id=await weeklyHash(source);
  records.set('meta:'+id,{id,title:'Ocean_Notes',layout:{titles:[]},count:5});
  records.set('text:'+id,source);
  const state=readingState();state.progress={[id]:{index:4,readerAnchor:{from:4,block:2,offset:0},fullIndex:2,fullTime:3,offlineSelection:[1,4],reviewCards:{r:{index:2,count:1}},drafts:{saved:'my notes'}}};
  expect(await articleById(id)).toMatchObject({id,title:'Ocean Notes',count:2});
  expect(state.progress[id]).toMatchObject({index:1,readerAnchor:{from:1,block:1,offset:0},fullIndex:0,fullTime:3,offlineSelection:[1],reviewCards:{r:{index:0,count:1}},drafts:{saved:'my notes'}});
  await editArticle(id,{title:'Field notes'});expect(await addArticle(source,'Ocean_Notes.txt')).toMatchObject({id,title:'Field notes',count:2});
});
beforeEach(() => {
  vi.resetModules();
  records.clear();
  const storage = new Map();
  vi.stubGlobal('localStorage', {getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)});
});
it('retains legacy progress and drafts across migration, duplicate imports and archiving', async () => {
  const { migrateReading, listArticles, addArticle, articleById, editArticle, readingState } = await import('../js/reading-library.js');
  const id = await weeklyHash(raw), progress = {index:1,sentence:2,drafts:{example:'My draft'}};
  localStorage.setItem('locue-weekly-pilot-v1', JSON.stringify({custom:raw,progress:{[id]:progress}}));
  await migrateReading();
  await migrateReading();
  await editArticle(id, {title:'Ocean',archived:true});
  const b = await addArticle('# Maps\n\nMaps help us travel.');
  expect((await listArticles()).filter(a=>!a.archived).map(a=>a.id)).toEqual([b.id]);
  await addArticle(raw);
  expect(await listArticles()).toHaveLength(2);
  expect(await articleById(id)).toMatchObject({raw,title:'Ocean',archived:false});
  expect(readingState().progress[id]).toEqual(progress);
  expect(JSON.parse(localStorage.getItem('locue-weekly-pilot-v1')).custom).toBeUndefined();
});
it('retains the old source if the new article cannot be saved', async () => {
  localStorage.setItem('locue-weekly-pilot-v1',JSON.stringify({custom:raw}));
  const { migrateReading } = await import('../js/reading-library.js');
  const spy = vi.spyOn(records,'set').mockImplementationOnce(()=>{throw Error('storage full')});
  try { await expect(migrateReading()).rejects.toThrow('storage full'); }
  finally { spy.mockRestore(); }
  expect(JSON.parse(localStorage.getItem('locue-weekly-pilot-v1')).custom).toBe(raw);
  await migrateReading();
});

it('permanently removes only the selected original and its exclusive learning data', async()=>{
  const {readingState,removeArticle,articleById,addArticle}=await import('../js/reading-library.js');
  const one=await addArticle(raw), two=await addArticle('# Other\n\nCold water sinks.');
  const x=await weeklyHash('Warm water travels north.'), y=await weeklyHash('Cold water sinks.');
  const articles=[{...one,hashes:[x,y]},{...two,hashes:[y],archived:true}];
  const state=readingState();
  Object.assign(state,{progress:{[one.id]:{index:1},[two.id]:{index:0}},focus:{[x]:1,[y]:2},lessons:{['v1:'+x+':warm']:1,['v1:'+y+':cold']:2}});
  await expect(removeArticle(articles,'all')).rejects.toThrow();
  await removeArticle(articles,one.id);
  expect(await articleById(one.id)).toBeNull();
  expect((await articleById(two.id)).title).toBe('Other');
  expect(state).toMatchObject({focus:{[y]:2},progress:{[two.id]:{index:0}}});
  expect(state.progress[one.id]).toBeUndefined();
  expect(state.focus[x]).toBeUndefined();
  expect(Object.keys(state.lessons)).toEqual(['v1:'+y+':cold']);
});

it('archives and deletes a selection without touching an unselected book or shared notes',async()=>{
  const {readingState,removeArticle,articleById,archiveSelection,addArticle}=await import('../js/reading-library.js');
  const one=await addArticle(raw), two=await addArticle('# Also\n\nWarm water travels north.'), keep=await addArticle('# Keep\n\nCold water sinks.');
  const ids=[one.id,two.id];
  await archiveSelection(ids,true);
  expect((await articleById(one.id)).archived).toBe(true);
  expect((await articleById(keep.id)).archived).toBe(false);
  await archiveSelection(ids,false);
  expect((await articleById(two.id)).archived).toBe(false);
  const books=[{...one,hashes:['a','b']},{...two,hashes:['a']},{...keep,hashes:['b']}];
  const s=readingState();Object.assign(s,{focus:{a:1,b:2},lessons:{'v1:a:one':1,'v1:b:two':2},progress:{[one.id]:{},[two.id]:{},[keep.id]:{index:1}}});
  await expect(removeArticle(books,[one.id,'0'.repeat(64)])).rejects.toThrow();
  await removeArticle(books,ids);
  expect(await Promise.all(ids.map(articleById))).toEqual([null,null]);
  expect((await articleById(keep.id)).title).toBe('Keep');
  expect(s.focus).toEqual({b:2});expect(s.lessons).toEqual({'v1:b:two':2});
  expect(s.progress).toEqual({[keep.id]:{index:1}});
});
