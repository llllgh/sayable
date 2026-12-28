import { Directory, Filesystem } from '@capacitor/filesystem';
import { nativeWeeklyReading } from './weekly-config.js';
import { weeklyNativeFolder } from './weekly-native.js';
import { forgetAudioMeta, forgetSpeech, studyIsBusy } from './weekly-reading.js';
import { parseWeeklySource, weeklyHash } from './weekly-source.js';
import {allNarrationIds} from './narration-accent.js';
import { listArticles, articleById, readingState, persistReading, recordsToRemove, removeArticle,readAnalyses,exclusiveHashes } from './reading-library.js';
import { classifyMedia, bytesOf, sizeLabel, totalSize, planClear, withAudioCleanup } from './reading-space.js';
import { $, esc, openSheet, closeSheet } from './ui.js';
import { selectArticles } from './article-selection.js';
import {originalFiles} from './reading-source.js';
import {forgetPreparation} from './reading-preparation.js';
import {routeNavigation} from './design-system.js';

const directory = Directory.Data;
async function inventory() {
  let files = [];
  if (nativeWeeklyReading) {
    try { files = (await Filesystem.readdir({directory,path:weeklyNativeFolder})).files; }
    catch (e) { if (e.code !== 'OS-PLUG-FILE-0008' && !/does not exist|not found/i.test(e.message)) throw e; }
  }
  const articles = [];
  for (const meta of await listArticles()) {
    const book = await articleById(meta.id);
    if (!book) continue;
    const paragraphs=parseWeeklySource(book.raw,book.layout).paragraphs;
    const hashes = await Promise.all(paragraphs.map(p=>weeklyHash(p.text)));
    const recordings=files.length?(await Promise.all(paragraphs.map(p=>allNarrationIds(p.text)))).flat():[];
    const originals=await originalFiles(book);
    articles.push({...meta, hashes,recordings,originals, rawBytes:bytesOf(book.raw), metaBytes:bytesOf(JSON.stringify(meta))});
  }
  const stateBytes = bytesOf(JSON.stringify(readingState()));
  const ids=[...new Set(articles.flatMap(a=>a.hashes))],analyses=await readAnalyses(ids);
  const studyBytes=new Map(ids.map((id,i)=>[id,analyses[i]?bytesOf(JSON.stringify(analyses[i])):0]));
  return {articles, files:classifyMedia(files,articles), stateBytes,studyBytes};
}
function signature(files) {
  return JSON.stringify(files.map(f=>[f.name,f.size,f.mtime]).sort((a,b)=>a[0].localeCompare(b[0])));
}
function recordingSummary(files) {
  const recordings = files.filter(f => f.ext === 'wav'&&!f.study),words=files.filter(f=>f.study);
  const labels=[];
  if (recordings.length) labels.push(`已缓存 ${recordings.length} 段录音，${sizeLabel(totalSize(recordings))}`);
  if(words.length)labels.push('词句发音 '+sizeLabel(totalSize(words)));
  return labels.join(' · ') || (files.length ? '仅剩分句时间戳，'+sizeLabel(totalSize(files)) : '未缓存录音');
}
export async function storageView(app, active, notice = '') {
  routeNavigation('storage');
  app.innerHTML = '<section class="view"><p role="status">正在统计…</p></section>';
  let data;
  try { data = await inventory(); } catch {
    if (active()) app.innerHTML = '<p role="alert">无法读取文件大小，请返回「我的」后重试。</p>'; return;
  }
  if (!active()) return;
  const {articles, files, stateBytes} = data;
  const groups = new Map(articles.map(a => [a.id, files.filter(f=>f.owners.includes(a.id))]));
  const btn = (scope, label) => '<button type="button" class="btn btn-ghost" data-clear="'+scope+'">'+label+'</button>';
  const rawTotal = articles.reduce((n,a)=>n+a.rawBytes,0);
  const otherText = articles.reduce((n,a)=>n+a.metaBytes,stateBytes)+[...data.studyBytes.values()].reduce((a,b)=>a+b,0);
  app.innerHTML = `<section class="view ds-page">
    <div class="shelf-current"><p class="weekly-eyebrow">本机媒体</p><h2>${nativeWeeklyReading ? sizeLabel(totalSize(files)+totalSize(articles.flatMap(a=>a.originals))) : '仅 Android 端统计'}</h2>
    <p>原文媒体 ${sizeLabel(totalSize(articles.flatMap(a=>a.originals)))} · 生成的音频与时间戳 ${sizeLabel(totalSize(files))}</p>
    ${files.length ? btn('all','清理全部生成的音频') : ''}</div>
    <p role="status" ${notice?'':'hidden'}>${esc(notice)}</p><div><div class="shelf-head"><h2>文章与学习记录</h2>${articles.length ? '<button class="btn-text" data-multi>多选</button>' : ''}</div><p class="weekly-note">原文 ${sizeLabel(rawTotal)} · 索引、进度与练习 ${sizeLabel(otherText)}（按 UTF-8 计，不含数据库开销）。清理旁白时保留。</p>
    ${articles.map(a=>{
      const owned = groups.get(a.id), exclusive = planClear(owned,a.id), shared = totalSize(owned)-totalSize(exclusive);
      return `<div class="shelf-row"><div><strong>${esc(a.title)}${a.archived ? ' · 已归档' : ''}</strong><small>原文 ${sizeLabel(a.rawBytes)}${nativeWeeklyReading ? ' · '+recordingSummary(owned) : ''}</small>
        ${a.source?'<small>原文媒体 '+sizeLabel(totalSize(a.originals))+'</small>':''}${shared ? '<small>含共用 '+sizeLabel(shared)+'，单篇清理会保留。</small>' : ''}</div>${btn(a.id,'管理内容')}</div>`;
    }).join('')}
    ${files.some(f=>!f.owners.length) ? '<p class="weekly-note">另有未关联文章的旁白 '+sizeLabel(totalSize(files.filter(f=>!f.owners.length)))+'，可通过「管理全部媒体」释放。</p>' : ''}</div></section>`;
  const refresh=message=>storageView(app,active,message);
  app.querySelectorAll('[data-clear]').forEach(b=>b.onclick=()=>contentActions(data,b.dataset.clear,active,refresh));
  const multi=$('[data-multi]',app);
  if(multi) multi.onclick=()=>selectArticles(app,articles,{
    title:'选择文章',subtitle:a=>(a.archived?'已归档 · ':'')+'原文 '+sizeLabel(a.rawBytes)+(nativeWeeklyReading?' · '+recordingSummary(groups.get(a.id)):''),
    cancel:()=>refresh(''),actions:[{label:'管理所选内容',run:(ids,live)=>contentActions(data,ids,()=>active() && live(),refresh)}]
  });
}
export async function manageSelectedContent(ids,active,refresh,mode) {
  const data=await inventory();
  if(active()) contentActions(data,ids,active,refresh,mode);
}
function contentActions(data,scope,active,refresh,mode) {
    const {articles,files}=data;
    const ids=scope==='all'?[]:Array.isArray(scope)?scope:[scope];
    const books=ids.map(id=>articles.find(a=>a.id===id));
    if(books.some(b=>!b)) throw Error('文章已变化，请重新选择。');
    const target=books.length>1?'选中的 '+books.length+' 篇文章':books[0]?.title || '所有文章（含归档）';
    const previewTitles='<strong>'+esc(target)+'</strong>'+(books.length>1?'<ul class="selected-titles">'+books.map(b=>'<li>'+esc(b.title)+'</li>').join('')+'</ul>':'');
    const kinds=[
      ['media','清理生成的朗读','删除生成的音频和分句时间戳，保留学习记录和原文。'],
      ...(books.length?[['study','清理教学资源','同时删除生成的朗读、讲解、练习和手动重点；保留原文媒体与正文。']]:[]),
      ...(books.some(b=>b.source)?[['original','清理原文媒体','同时删除生成的朗读、教学记录和手动重点；仅保留正文、目录和图注。']]:[]),
      ...(books.length ? [['article',books.length>1?'删除所选文章':'删除整篇文章','从书架移除原文、进度、造句、重点、词组练习及专属媒体，无法撤销。']] : []),
    ];
    const textBytes=data=>data.articles.filter(b=>ids.includes(b.id)).reduce((n,b)=>n+b.rawBytes+b.metaBytes,0)+exclusiveHashes(data.articles,ids).reduce((n,h)=>n+(data.studyBytes.get(h)||0),0)+recordsToRemove(data.articles,ids).reduce((n,[g,k])=>n+bytesOf(JSON.stringify(readingState()[g][k]))+bytesOf(k),0);
    const originalSet=(d,t)=>['original','article'].includes(t)?d.articles.filter(b=>ids.includes(b.id)).flatMap(b=>b.originals.map(f=>({...f,owner:b.id}))):[];
    const estimate=(d,t,items)=>totalSize(items)+totalSize(originalSet(d,t))+(t==='media'?0:textBytes(d)-(t==='article'?0:d.articles.filter(b=>ids.includes(b.id)).reduce((n,b)=>n+b.rawBytes+b.metaBytes,0)));
    function selectTier() {
      openSheet(mode==='downloads'?'管理下载':'管理内容', previewTitles+kinds.filter(([tier])=>mode!=='downloads'||tier!=='article').map(([tier,label,hint])=>{
        const items=planClear(files,scope,'media'),size=estimate(data,tier,items);
        return '<button class="account-row" data-tier="'+tier+'" '+(!size?'disabled':'')+'><span><b class="'+(tier==='article'?'danger':'')+'">'+label+'</b><small>'+hint+'</small></span><span>'+sizeLabel(size)+'</span></button>';
      }).join('')+(books.length?'<p class="weekly-note">未选文章仍在使用的段落资源会保留。</p>':''), body=>{
        body.querySelectorAll('[data-tier]').forEach(el=>el.onclick=()=>confirmTier(el.dataset.tier));
      });
    }
    function confirmTier(tier) {
      const [,label,hint]=kinds.find(item=>item[0]===tier);
      const preview=planClear(files,scope,'media'), full=tier==='article';
      const size=estimate(data,tier,preview);
      openSheet('确认'+label, previewTitles+'<p>'+hint+'</p><p>'+(full?'预计释放约 ':'可释放 ')+sizeLabel(size)+'</p><div class="ds-actions"><button class="btn btn-ghost" data-cancel>取消</button><button class="btn '+(full?'danger':'btn-pri')+'" data-yes>确认'+(full?'永久删除':'清理')+'</button></div>', body=>{
        $('[data-cancel]',body).onclick=()=>closeSheet();
        $('[data-yes]',body).onclick=async e=>{
          e.currentTarget.disabled=true;
          openSheet('正在清理','<p role="status">正在更新本机存储…</p>',null,{dismissible:false});
          let message;
          try {
            message=await withAudioCleanup(async()=>{
              if(studyIsBusy()) throw Error('有学习内容正在生成，请完成后再清理。');
              const fresh=await inventory(), latest=planClear(fresh.files,scope,'media');
              if(signature(preview)!==signature(latest) || books.some(b=>fresh.articles.find(a=>a.id===b.id)?.title!==b.title) ||
                 estimate(fresh,tier,latest)!==size)
                throw Error('内容已变化，请核对最新用量后重试。');
              forgetPreparation((scope==='all'?fresh.articles:books).map(b=>b.id));
              let freed=0,failed=0;
              const touched=new Set();
              for(const f of latest) {
                try {await Filesystem.deleteFile({directory,path:weeklyNativeFolder+'/'+f.name}); freed+=f.size; touched.add(f.id);}
                catch {failed++;}
              }
              forgetAudioMeta(touched);
              for(const a of fresh.articles) if(a.hashes.some(id=>touched.has(id))) {
                const p=readingState().progress?.[a.id]; if(p) delete p.batchReady;
              }
              if(touched.size) persistReading();
              if(failed) return '已释放 '+sizeLabel(freed)+'；'+failed+' 个文件未清理。文章已保留，可重试。';
              if(tier!=='media') {
                await removeArticle(fresh.articles,scope,true);
                forgetSpeech();
                for(const f of originalSet(fresh,tier))await Filesystem.deleteFile({directory,path:'reading-original/'+f.owner+'/'+f.name});
                if(full){await removeArticle(fresh.articles,scope);return '已删除 '+books.length+' 篇文章。';}
                return '已清理所选资源，文章正文已保留。';
              }
              return '已释放 '+sizeLabel(freed)+'。';
            });
          } catch(e) {message=e.message || '清理未完成，请重试。';}
          finally {closeSheet(true);}
          if(active()) await refresh(message);
        };
      });
    }
    if(mode==='delete'&&books.length===1)confirmTier('article');else selectTier();
}
