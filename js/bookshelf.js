import { $, esc, toast, openSheet, closeSheet } from './ui.js';
import { addArticle, archiveSelection, editArticle, listArticles, readingState, persistReading } from './reading-library.js';
import { selectArticles } from './article-selection.js';
import { manageSelectedContent } from './reading-storage-view.js';
import { readWeeklySourceFile } from './weekly-source.js';

const bookLink = a => '#read/' + a.id;
function position(a) {
  const p = readingState().progress?.[a.id];
  return p?.completedAt?'已学完 · 共 '+a.count+' 段':p ? '第 ' + (p.index + 1) + ' / ' + a.count + ' 段' + (p.mode === 'sentence' ? ' · 第 ' + (p.sentence + 1) + ' 句' : '') : '共 ' + a.count + ' 段';
}
export async function bookshelf(app, active, archive = false) {
  const articles = await listArticles();
  if (!active()) return;
  const current = articles.find(a => !a.archived);
  const rows = articles.filter(a => a.archived === archive);
  app.innerHTML = `<section class="view bookshelf">
    <header class="shelf-head"><h1>${archive ? '已归档' : '我的精读'}</h1>${archive ? '<a class="btn-text" href="#home">返回书架</a>' : current ? '<a class="btn btn-ghost" href="#import">＋ 导入文章</a>' : ''}</header>
    ${!archive && current ? `<section class="shelf-current"><p class="weekly-eyebrow">最近阅读</p><h2>${esc(current.title)}</h2><p>${position(current)}</p><a class="btn btn-pri" href="${bookLink(current)}">${readingState().progress?.[current.id]?.completedAt?'回顾这篇':'继续精读'} →</a> <button class="btn-text" data-manage="${current.id}">管理</button></section>` : ''}
    ${!archive && !current ? `<section class="shelf-current"><h2>${articles.length ? '文章已归档' : '从第一篇文章开始'}</h2>${articles.length?'<p>学习记录仍保存在归档中。</p><a class="btn btn-pri" href="#archive">从归档恢复</a> <a class="btn-text" href="#import">导入新文章</a>':'<p>粘贴英文或双语原文，也可以先读一篇短样文。</p><a class="btn btn-pri" href="#import">导入文章</a> <button id="sample-read" class="btn-text">试读样文</button>'}</section>` : ''}
    <div class="shelf-head" ${!archive&&rows.length<=1&&!articles.some(a=>a.archived)?'hidden':''}><h2>${archive ? '归档文章' : '文章书架'} <small>${rows.length}</small></h2><div class="weekly-actions">${!archive && articles.some(a=>a.archived) ? '<a class="btn-text" href="#archive">查看归档</a>' : ''}${rows.length>1?'<button class="btn-text" data-multi>多选</button>':''}</div></div>
    ${rows.filter(a=>archive||a!==current).map(a => `<div class="shelf-row">${archive ? '<div>' : '<a href="'+bookLink(a)+'">'}<strong>${esc(a.title)}</strong><small>${position(a)}</small>${archive ? '</div>' : '</a>'}<button class="btn-text" data-manage="${a.id}" aria-label="管理：${esc(a.title)}">管理</button></div>`).join('')}
    ${archive && !rows.length ? '<p class="weekly-note">暂无归档文章。</p>' : ''}</section>`;
  const sample=$('#sample-read',app);if(sample)sample.onclick=async()=>{sample.disabled=true;try{
    const a=await addArticle('# A smaller pilot\n\nA small pilot can rule out common problems before a team commits to a larger project. It cannot prove that every customer will see the same results.\n小规模试点可以在团队投入大项目之前排除常见问题，但不能证明每位客户都会得到相同结果。\n\nThe team agreed to start small and review the evidence before expanding the service.\n团队同意从小规模开始，在扩大服务之前审视证据。');if(active())location.hash=bookLink(a);
  }catch(e){sample.disabled=false;toast(e.message);}};
  const multi=$('[data-multi]',app);
  const refresh=async message=>{if(active()){await bookshelf(app,active,archive);if(message) toast(message);}};
  if(multi) multi.onclick=()=>selectArticles(app,rows,{
    title:archive?'选择归档文章':'选择书架文章',subtitle:position,cancel:()=>refresh(),
    actions:[{label:archive?'移回书架':'归档',run:async(ids,live)=>{
      await archiveSelection(ids,!archive);
      if(live()) await refresh('已'+(archive?'移回书架':'归档')+' '+ids.length+' 篇');
    }},{label:'管理内容',run:(ids,live)=>manageSelectedContent(ids,()=>active() && live(),refresh)}]
  });
  app.querySelectorAll('[data-manage]').forEach(button => button.onclick = () => {
    const a = rows.find(item => item.id === button.dataset.manage);
    openSheet('管理文章', `<form class="book-edit"><label class="fld"><span>文章标题</span><input type="text" id="book-title" required maxlength="200" enterkeyhint="done" value="${esc(a.title)}"></label><div class="book-edit-actions"><button class="btn btn-pri">保存标题</button><button type="button" class="btn btn-ghost" id="archive-book">${archive ? '移回书架' : '归档文章'}</button></div></form><button type="button" id="manage-content" class="btn-text">管理下载与删除文章</button>`, body => {
      async function change(data) {
        try { await editArticle(a.id, data); closeSheet(); if (active()) await bookshelf(app, active, archive); }
        catch { toast('保存失败，请重试'); }
      }
      $('form', body).onsubmit = e => { e.preventDefault(); const title = $('#book-title', body).value.trim(); if (title) void change({title}); };
      $('#manage-content',body).onclick=()=>void manageSelectedContent([a.id],active,refresh);
      $('#archive-book', body).onclick = async () => {
        if(!archive){await change({archived:true});return;}
        try{await editArticle(a.id,{archived:false});closeSheet();location.hash=bookLink(a);}catch{toast('恢复失败，请重试');}
      };
    });
  });
}
export function importArticle(app, active) {
  const state = readingState();
  app.innerHTML = `<section class="view weekly-reading"><a href="#home" class="btn-text">← 书架</a><h1>导入文章</h1>
    <form class="weekly-import"><label for="weekly-source">文章原文</label><textarea id="weekly-source" rows="10" placeholder="粘贴英文或双语文章" required></textarea>
    <div class="weekly-actions"><button class="btn btn-pri">加入书架</button><button type="button" class="btn btn-ghost" id="file-open">选择文件</button><input hidden type="file" accept=".txt,.md,text/plain,text/markdown"></div>
    <p class="weekly-note">支持 TXT、Markdown，每篇最多 500,000 字符。</p><p role="status"></p></form></section>`;
  const field = $('textarea', app), file = $('[type=file]', app), status = $('[role=status]', app);
  let filename = '', revision = 0;
  field.value = state.importDraft || '';
  function draft() {
    state.importDraft = field.value;
    try { persistReading(); } catch { status.textContent = '草稿未保存；仍可直接加入书架。'; }
  }
  field.oninput = () => { revision++; filename = ''; draft(); };
  $('#file-open', app).onclick = () => file.click();
  file.onchange = async () => {
    const selected = file.files[0], ticket = ++revision;
    if (!selected) return;
    try { const raw = await readWeeklySourceFile(selected); if (!active() || ticket !== revision) return; field.value = raw; filename = selected.name; draft(); }
    catch(e) { status.textContent = e.message; }
  };
  $('form', app).onsubmit = async e => {
    e.preventDefault(); const button = $('button', e.currentTarget); if (button.disabled) return;
    button.disabled = true; revision++;
    try {
      const a = await addArticle(field.value, filename);
      if (!active()) return;
      state.importDraft = ''; persistReading(); location.hash = bookLink(a);
    } catch(e) { status.textContent = e.message || '文章保存失败'; button.disabled = false; }
  };
}
