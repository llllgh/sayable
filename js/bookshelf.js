import { $, esc, toast, openSheet, closeSheet } from './ui.js';
import { addArticle, archiveSelection, editArticle, listArticles, readingState, persistReading } from './reading-library.js';
import { selectArticles } from './article-selection.js';
import {entrySetting,bindEntrySetting} from './study-entry.js';
import {fetchSource,sourceURL,downloadOriginals} from './reading-source.js';
import {addSourceArticle,articleById} from './reading-library.js';
import {weeklyHash} from './weekly-source.js';
import {withAudioWrite} from './reading-space.js';
import { manageSelectedContent } from './reading-storage-view.js';
import {localDay,reviewAfter,confirmedMeaning} from './work-english.js';
import { plainOutline,titleCandidates,parseWeeklySource,readWeeklySourceFile } from './weekly-source.js';

const bookLink = a => '#read/' + a.id;
function position(a) {
  const p = readingState().progress?.[a.id];
  return p?.completedAt?'阅读完成 · 共 '+a.count+' 段':p ? '第 ' + (p.index + 1) + ' / ' + a.count + ' 段' + (p.mode === 'sentence' ? ' · 第 ' + (p.sentence + 1) + ' 句' : '') : '共 ' + a.count + ' 段';
}
export async function bookshelf(app, active, archive = false) {
  const articles = await listArticles();
  if (!active()) return;
  const current = articles.find(a => !a.archived);
  const rows = articles.filter(a => a.archived === archive);
  const due=articles.filter(a=>!a.archived).flatMap(a=>Object.entries(readingState().progress?.[a.id]?.reviewCards||{}).filter(([,c])=>c.due&&c.due<=localDay()&&!c.paused&&(!c.lastDay||c.lastDay<localDay())).map(([key,card])=>({a,key,card}))).sort((a,b)=>a.card.due.localeCompare(b.card.due)).slice(0,3);
  app.innerHTML = `<section class="view bookshelf">
    <header class="shelf-head"><h1>${archive ? '已归档' : '我的精读'}</h1>${archive ? '<a class="btn-text" href="#home">返回书架</a>' : current ? '<a class="btn btn-ghost" href="#import">＋ 导入文章</a>' : ''}</header>
    ${!archive?entrySetting():''}
    ${!archive&&due.length?`<button id="review-due" class="btn btn-ghost">复习 ${due.length} 条 ›</button>`:''}
    ${!archive && current ? `<section class="shelf-current"><p class="weekly-eyebrow">最近阅读</p><h2>${esc(current.title)}</h2><p>${position(current)}</p><a class="btn btn-pri" href="${bookLink(current)+(readingState().progress?.[current.id]?.completedAt?'/review':'')}">${readingState().progress?.[current.id]?.completedAt?'回顾这篇':'继续精读'} →</a> <button class="btn-text" data-manage="${current.id}">管理</button></section>` : ''}
    ${!archive && !current ? `<section class="shelf-current"><h2>${articles.length ? '文章已归档' : '从第一篇文章开始'}</h2>${articles.length?'<p>学习记录仍保存在归档中。</p><a class="btn btn-pri" href="#archive">从归档恢复</a> <a class="btn-text" href="#import">导入新文章</a>':'<p>粘贴英文或双语原文，也可以先读一篇短样文。</p><a class="btn btn-pri" href="#import">导入文章</a> <button id="sample-read" class="btn-text">试读样文</button>'}</section>` : ''}
    <div class="shelf-head" ${!archive&&rows.length<=1&&!articles.some(a=>a.archived)?'hidden':''}><h2>${archive ? '归档文章' : '文章书架'} <small>${rows.length}</small></h2><div class="weekly-actions">${!archive && articles.some(a=>a.archived) ? '<a class="btn-text" href="#archive">查看归档</a>' : ''}${rows.length>1?'<button class="btn-text" data-multi>多选</button>':''}</div></div>
    ${rows.filter(a=>archive||a!==current).map(a => `<div class="shelf-row">${archive ? '<div>' : '<a href="'+bookLink(a)+'">'}<strong>${esc(a.title)}</strong><small>${position(a)}</small>${archive ? '</div>' : '</a>'}<button class="btn-text" data-manage="${a.id}" aria-label="管理：${esc(a.title)}">管理</button></div>`).join('')}
    ${archive && !rows.length ? '<p class="weekly-note">暂无归档文章。</p>' : ''}</section>`;
  bindEntrySetting(app);
  function drill(n=0){
    if(n>=due.length){closeSheet();void bookshelf(app,active,archive);return}
    const {a,key,card}=due[n];let hinted=false;
    openSheet('换个场景 · '+(n+1)+' / '+due.length,'<p>'+esc(card.question)+'</p><p class="weekly-note">先说一到三句，再自评。</p><textarea data-transfer rows="2" maxlength="500" placeholder="也可记下这次的回答"></textarea><details><summary>看参考与出处</summary><p>'+esc(card.source)+'</p><p>'+esc(card.reference||'')+'</p><p>'+esc(card.issue||'')+'</p><p>'+esc(confirmedMeaning(readingState().explanations||{},card.lessonKey))+'</p><small>'+esc(a.title)+' · 第 '+(card.index+1)+'–'+(card.index+card.count)+' 段</small><button class="btn-text" data-origin>回到所选原文</button></details><div class="weekly-actions">'+[['independent','能独立说'],['assisted','还要再练'],['skip','今天跳过'],['remove','移出复习']].map(([k,v])=>'<button class="btn-text" data-grade="'+k+'">'+v+'</button>').join('')+'</div>',body=>{
      body.querySelector('[data-origin]').onclick=()=>{closeSheet();location.hash=bookLink(a)+'/at/'+card.index+'/'+card.count};
      body.querySelector('details').ontoggle=e=>{if(e.target.open)hinted=true};
      body.querySelectorAll('[data-grade]').forEach(b=>b.onclick=()=>{const cards=readingState().progress[a.id].reviewCards,g=b.dataset.grade;if(g==='remove')delete cards[key];else cards[key]={...reviewAfter(card,hinted&&g==='independent'?'assisted':g),lastAnswer:body.querySelector('[data-transfer]').value.trim()};try{persistReading()}catch{cards[key]=card;toast('未能保存');return}drill(n+1)});
    });
  }
  $('#review-due',app)?.addEventListener('click',()=>drill());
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
    <form class="weekly-import"><label for="weekly-source">文章链接或原文</label><textarea id="weekly-source" rows="6" placeholder="粘贴 OpenAI Cookbook、Anthropic Research 链接，或粘贴文章原文" required></textarea>
    <div id="import-preview" aria-live="polite"></div><div class="weekly-actions"><button class="btn btn-pri">加入书架</button><button type="button" class="btn btn-ghost" id="file-open">选择文件</button><input hidden type="file" accept=".txt,.md,text/plain,text/markdown"></div>
    <p class="weekly-note">支持 TXT、Markdown，每篇最多 500,000 字符。</p><p role="status"></p></form></section>`;
  const field = $('textarea', app), file = $('[type=file]', app), status = $('[role=status]', app);
  let filename = '', revision = 0;
  field.value = state.importDraft || '';let fetched=null;
  function draft() {
    state.importDraft = field.value;
    try { persistReading(); } catch { status.textContent = '草稿未保存；仍可直接加入书架。'; }
  }
  let timer,override,lineBreaks=false;
  const options=()=>({...override,lineBreaks});
  const preview=()=>{const host=$('#import-preview',app);if(!host)return;host.replaceChildren();
    const url=sourceURL(field.value.trim()),btn=$('.weekly-import .btn-pri',app);btn.textContent=url?'预览链接':'加入书架';
    if(url){host.textContent='将保存文章和原文媒体，供离线阅读。';return;}
    if(!field.value.trim()||field.value.length>500000)return;
    const layout=override||plainOutline(field.value),candidates=titleCandidates(field.value.trim());
    const p=parseWeeklySource(field.value,{...layout,lineBreaks}),sections=p.reader.blocks.filter(x=>x.kind==='heading');
    host.innerHTML='<strong>'+esc(p.title)+'</strong><details><summary>导入预览 · '+sections.length+' 节 · '+p.paragraphs.length+' 个练习段</summary>'+sections.map(s=>'<p>'+esc(s.text||s.translation)+'</p>').join('')+p.paragraphs.slice(0,1).map(x=>'<p>'+esc(x.text)+'</p>').join('')+'</details>'+(candidates.length?'<details><summary>调整纯文本结构</summary><label><input type="checkbox" data-lines '+(lineBreaks?'checked':'')+'>按原换行分段</label>'+candidates.map(v=>'<label>'+esc(v.text)+' <select data-role="'+v.i+'">'+[['body','正文'],['title','篇名'],['section','节标题']].map(([k,s])=>'<option value="'+k+'" '+((layout.titleLine===v.i?'title':layout.titles.includes(v.i)?'section':'body')===k?'selected':'')+'>'+s+'</option>').join('')+'</select></label>').join('')+'</details>':'');
    host.onchange=e=>{const el=e.target;if(el.hasAttribute('data-lines'))lineBreaks=el.checked;else if(el.hasAttribute('data-role')){
      const i=Number(el.dataset.role);override={titleLine:el.value==='title'?i:layout.titleLine===i?-1:layout.titleLine,titles:layout.titles.filter(x=>x!==i)};
      if(el.value==='section')override.titles.push(i);
    }preview();host.querySelector('details:last-child').open=true};};
  preview();field.oninput = () => { revision++; fetched=null;filename = '';override=undefined;lineBreaks=false; draft();clearTimeout(timer);timer=setTimeout(preview,240); };
  $('#file-open', app).onclick = () => file.click();
  file.onchange = async () => {
    const selected = file.files[0], ticket = ++revision;
    if (!selected) return;
    try { const raw = await readWeeklySourceFile(selected); if (!active() || ticket !== revision) return; field.value = raw; filename = selected.name;override=undefined;lineBreaks=false; draft();preview(); }
    catch(e) { status.textContent = e.message; }
  };
  $('form', app).onsubmit = async e => {
    e.preventDefault(); const button = $('button', e.currentTarget); if (button.disabled) return;
    button.disabled = true; revision++;
    try {
      clearTimeout(timer);
      const url=sourceURL(field.value.trim());let a;
      if(url){
        field.readOnly=true;$('#file-open',app).disabled=true;
        const existing=await articleById(await weeklyHash(url));
        if(existing){await editArticle(existing.id,{opened:Date.now(),archived:false});a=existing;}
        else if(fetched?.source.url!==url){
          status.textContent='正在读取原文…';fetched=await fetchSource(url);if(!active())return;
          $('#import-preview',app).textContent=fetched.title+' · '+parseWeeklySource(fetched.raw,{titles:[]}).paragraphs.length+' 段 · '+fetched.source.assets.length+' 个媒体';
          button.textContent='加入书架并保存媒体';status.textContent='';button.disabled=false;return;
        }else{
          a=await withAudioWrite(async()=>{const book=await addSourceArticle(fetched);
            const result=await downloadOriginals(book,m=>{status.textContent=m});
            if(result.errors.length)toast('正文已保存；'+result.errors.length+' 个媒体待补下载');return book;
          },{narration:false});
        }
      }else a=await addArticle(field.value, filename,options());
      if (!active()) return;
      state.importDraft = ''; persistReading(); location.hash = bookLink(a);
    } catch(e) { status.textContent = e.message || '文章保存失败'; button.disabled = false; }
    finally{field.readOnly=false;$('#file-open',app)&&($('#file-open',app).disabled=false);}
  };
}
