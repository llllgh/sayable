import { $, esc, toast, openSheet, closeSheet } from './ui.js';
import { addArticle, archiveSelection, editArticle, listArticles, readingState, persistReading } from './reading-library.js';
import { selectArticles } from './article-selection.js';
import {fetchSource,sourceURL} from './reading-source.js';
import {addSourceArticle,articleById,savePracticeEdition} from './reading-library.js';
import {unitPlan,savedUnits} from './reading-units.js';
import {openUnitSheet} from './reading-unit-sheet.js';
import {weeklyHash} from './weekly-source.js';
import { manageSelectedContent } from './reading-storage-view.js';
import {localDay,reviewAfter,confirmedMeaning} from './work-english.js';
import { plainOutline,titleCandidates,parseWeeklySource,readWeeklySourceFile,validateWeeklySource } from './weekly-source.js';
import {autoEnabled,enrollPreparation,forgetPreparation} from './reading-preparation.js';
import {startOriginalDownload} from './reading-source.js';
import {page,heading,action,actionRow,field as formField,choiceRow,routeNavigation,overflowMenu,bindOverflow} from './design-system.js';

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
  const commands=[['rename','修改标题'],['archive',archive?'移回书架':'归档文章'],['downloads','管理下载'],['delete','删除文章',true]];
  const more=a=>overflowMenu('book-menu-'+a.id,'更多操作：'+a.title,
    archive||a.editionOf?commands:[commands[0],['units','精读分段'],...commands.slice(1)]);
  const importLink=(variant,label='导入文章')=>action(label,{href:'#import',variant,icon:'file-plus'});
  const due=articles.filter(a=>!a.archived).flatMap(a=>Object.entries(readingState().progress?.[a.id]?.reviewCards||{}).filter(([,c])=>c.due&&c.due<=localDay()&&!c.paused&&(!c.lastDay||c.lastDay<localDay())).map(([key,card])=>({a,key,card}))).sort((a,b)=>a.card.due.localeCompare(b.card.due)).slice(0,3);
  routeNavigation(archive?'archive':'home');
  app.innerHTML = page(`${archive?'':heading('我的精读',current?importLink('secondary'):'')}
    ${!archive&&due.length?`<button id="review-due" class="btn btn-ghost">复习 ${due.length} 条 ›</button>`:''}
    ${!archive && current ? `<section class="shelf-current"><p class="weekly-eyebrow">最近阅读</p>${more(current)}<h2>${esc(current.title)}</h2><p>${position(current)}</p><a class="btn btn-pri" href="${bookLink(current)+(readingState().progress?.[current.id]?.completedAt?'/review':'')}">${readingState().progress?.[current.id]?.completedAt?'回顾这篇':'继续精读'}</a></section>` : ''}
    ${!archive && !current ? `<section class="shelf-current"><h2>${articles.length ? '文章已归档' : '从第一篇文章开始'}</h2>${articles.length?`<p>学习记录仍保存在归档中。</p><a class="btn btn-pri" href="#archive">从归档恢复</a> ${importLink('quiet','导入新文章')}`:`<p>粘贴英文或双语原文，也可以先读一篇短样文。</p>${importLink('primary')} <button id="sample-read" class="btn-text">试读样文</button>`}</section>` : ''}
    <div class="shelf-head" ${!archive&&rows.length<=1&&!articles.some(a=>a.archived)?'hidden':''}><h2>${archive ? '归档文章' : '文章书架'} <small>${rows.length}</small></h2><div class="weekly-actions">${!archive && articles.some(a=>a.archived) ? '<a class="btn-text" href="#archive">查看归档</a>' : ''}${rows.length>1?'<button class="btn-text" data-multi>多选</button>':''}</div></div>
    ${rows.filter(a=>archive||a!==current).map(a => `<div class="shelf-row">${archive ? '<div>' : '<a href="'+bookLink(a)+'">'}<strong>${esc(a.title)}</strong><small>${position(a)}</small>${archive ? '</div>' : '</a>'}${more(a)}</div>`).join('')}
    ${archive && !rows.length ? '<p class="weekly-note">暂无归档文章。</p>' : ''}`,'bookshelf');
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
      if(!archive)forgetPreparation(ids);
      if(live()) await refresh('已'+(archive?'移回书架':'归档')+' '+ids.length+' 篇');
    }},{label:'管理内容',run:(ids,live)=>manageSelectedContent(ids,()=>active() && live(),refresh)}]
  });
  rows.forEach(a=>{
    const root=document.getElementById('book-menu-'+a.id).parentElement;
    bindOverflow(root,async command=>{
      try {
        if(command==='units'){
          const edition=await articleById(await weeklyHash('locue-practice-v1:'+a.id));
          if(!active())return;
          if(edition){await editArticle(edition.id,{opened:Date.now(),archived:false});location.hash=bookLink(edition);return;}
          const book=await articleById(a.id);if(!book||!active())return;
          const parsed=parseWeeklySource(book.raw,{...book.layout,units:undefined});
          const plan=unitPlan(parsed,book.source?.extras,{lineBreaks:book.layout?.lineBreaks});
          openUnitSheet({parsed,plan,edition:true,currentEnds:book.layout?.units?.ends,onApply:async units=>{
            const saved=await savePracticeEdition(book,units);
            enrollPreparation(saved);
            if(active())location.hash=bookLink(saved);
          }});
        }else if(command==='archive'){
          await editArticle(a.id,{archived:!archive});
          if(!archive){forgetPreparation([a.id]);await refresh('已归档');}
          else if(active())location.hash=bookLink(a);
        }else if(command==='rename'){
          openSheet('修改标题',`<form class="book-edit">${formField('文章标题',`<input type="text" id="book-title" required maxlength="200" enterkeyhint="done" value="${esc(a.title)}">`,{forId:'book-title'})}${actionRow(action('保存标题',{variant:'primary',submit:true}))}</form>`,body=>{
            $('form',body).onsubmit=async e=>{
              e.preventDefault();const title=$('#book-title',body).value.trim();if(!title)return;
              try{await editArticle(a.id,{title});if(active()){closeSheet();await refresh();}}
              catch{toast('标题未保存，请重试');}
            };
          });
        }else await manageSelectedContent([a.id],()=>active()&&root.isConnected,refresh,command);
      }catch{toast('操作失败，请重试');}
    });
  });
}
export function importArticle(app, active) {
  const state = readingState();
  app.innerHTML = page(`<form class="weekly-import ds-form">
    ${formField('文章链接或原文','<textarea id="weekly-source" rows="6" aria-describedby="weekly-source-hint" placeholder="粘贴文章链接、英文或双语原文" required></textarea>',{forId:'weekly-source',hint:'支持 TXT、Markdown，每篇最多 500,000 字符。'})}
    <div id="import-preview" class="ds-preview" aria-live="polite"></div>
    ${!state.preparationNotice&&autoEnabled()?choiceRow('自动准备学习内容','使用已配置的服务，按阅读进度准备译文、词卡和当前口音旁白，可能产生费用。可在阅读偏好中关闭。','<input type="checkbox" id="auto-on-import" checked>'):''}
    <p role="status" class="ds-feedback"></p>
    ${actionRow(action('加入书架',{variant:'primary',submit:true})+action('选择文件',{id:'file-open'}))}
    <input hidden type="file" accept=".txt,.md,text/plain,text/markdown"></form>`);
  const field = $('textarea', app), file = $('[type=file]', app), status = $('[role=status]', app);
  let filename = '', revision = 0, manualUrl='';
  field.value = state.importDraft || '';let fetched=null;
  function draft() {
    state.importDraft = field.value;
    try { persistReading(); } catch { status.textContent = '草稿未保存；仍可直接加入书架。'; }
  }
  let timer,override,lineBreaks=false,selectedUnits;
  const options=()=>({...override,lineBreaks});
  function addUnitPreview(host,parsed,plan){
    if(!parsed.paragraphs.length||plan.ends.length===parsed.paragraphs.length)return;
    host.insertAdjacentHTML('beforeend',action('查看精读分段',{id:'preview-units',variant:'quiet'}));
    const trigger=host.querySelector('#preview-units');
    const label=()=>{trigger.textContent=`精读 ${selectedUnits?.ends.length??plan.ends.length} 段 · ${plan.candidates.length?'查看与 AI 复核':'查看分段'}`;};label();
    trigger.onclick=()=>openUnitSheet({parsed,plan,selected:selectedUnits,onApply:units=>{selectedUnits=units;label();}});
  }
  const preview=()=>{const host=$('#import-preview',app);if(!host)return;host.replaceChildren();
    const url=sourceURL(field.value.trim()),btn=$('.weekly-import .btn-pri',app);btn.textContent=url?'预览链接':'加入书架';
    if(url){host.textContent='将保存文章和原文媒体，供离线阅读。';return;}
    if(!field.value.trim()||field.value.length>500000)return;
    const layout=override||plainOutline(field.value),candidates=titleCandidates(field.value.trim());
    const p=parseWeeklySource(field.value,{...layout,lineBreaks}),sections=p.reader.blocks.filter(x=>x.kind==='heading');
    host.innerHTML='<strong>'+esc(p.title)+'</strong><details><summary>导入预览 · '+sections.length+' 节 · '+p.paragraphs.length+' 个练习段</summary>'+sections.map(s=>'<p>'+esc(s.text||s.translation)+'</p>').join('')+p.paragraphs.slice(0,1).map(x=>'<p>'+esc(x.text)+'</p>').join('')+'</details>'+(candidates.length?'<details><summary>调整纯文本结构</summary><label><input type="checkbox" data-lines '+(lineBreaks?'checked':'')+'>按原换行分段</label>'+candidates.map(v=>'<label>'+esc(v.text)+' <select data-role="'+v.i+'">'+[['body','正文'],['title','篇名'],['section','节标题']].map(([k,s])=>'<option value="'+k+'" '+((layout.titleLine===v.i?'title':layout.titles.includes(v.i)?'section':'body')===k?'selected':'')+'>'+s+'</option>').join('')+'</select></label>').join('')+'</details>':'');
    const plan=unitPlan(p,[],{lineBreaks});
    if(plan.ends.length!==p.paragraphs.length)host.querySelector('details summary').textContent=`导入预览 · ${sections.length} 节 · ${p.paragraphs.length} 个原段`;
    addUnitPreview(host,p,plan);
    host.onchange=e=>{selectedUnits=undefined;const el=e.target;if(el.hasAttribute('data-lines'))lineBreaks=el.checked;else if(el.hasAttribute('data-role')){
      const i=Number(el.dataset.role);override={titleLine:el.value==='title'?i:layout.titleLine===i?-1:layout.titleLine,titles:layout.titles.filter(x=>x!==i)};
      if(el.value==='section')override.titles.push(i);
    }preview();host.querySelector('details:last-of-type').open=true};};
  preview();field.oninput = () => { revision++; fetched=null;selectedUnits=undefined;manualUrl='';status.textContent='';$('#import-preview',app).replaceChildren();filename = '';override=undefined;lineBreaks=false; draft();clearTimeout(timer);timer=setTimeout(preview,240); };
  $('#file-open', app).onclick = () => file.click();
  file.onchange = async () => {
    const selected = file.files[0], ticket = ++revision;
    if (!selected) return;
    try { const raw = await readWeeklySourceFile(selected); if (!active() || ticket !== revision) return; field.value = raw; fetched=null;selectedUnits=undefined;manualUrl='';status.textContent='';filename = selected.name;override=undefined;lineBreaks=false; draft();preview(); }
    catch(e) { status.textContent = e.message; }
  };
  $('form', app).onsubmit = async e => {
    e.preventDefault(); const button = $('[type=submit]', e.currentTarget); if (button.disabled) return;
    button.disabled = true; revision++;
    const controller=new AbortController(),leave=()=>controller.abort();
    window.addEventListener('hashchange',leave,{once:true});
    try {
      delete status.dataset.state;
      clearTimeout(timer);
      field.readOnly=true;$('#file-open',app).disabled=true;
      const url=sourceURL(field.value.trim());let a,newBook=false;
      if(url){
        const existing=await articleById(await weeklyHash(url));
        if(existing){await editArticle(existing.id,{opened:Date.now(),archived:false});a=existing;}
        else if(!fetched){
          status.textContent='正在读取原文…';
          fetched=await fetchSource(field.value.trim(),{manual:manualUrl===url,signal:controller.signal,status:m=>{if(active())status.textContent=m;}});if(!active())return;
          const host=$('#import-preview',app),parsed=parseWeeklySource(fetched.raw,{titles:[]});
          host.textContent=fetched.title+' · '+parsed.paragraphs.length+' 个原段 · '+fetched.source.assets.length+' 个媒体';
          const excerpt=document.createElement('p');excerpt.className='weekly-note';excerpt.textContent=parsed.paragraphs[0].text.slice(0,180);host.append(excerpt);
          addUnitPreview(host,parsed,unitPlan(parsed,fetched.source.extras));
          button.textContent='加入书架并保存媒体';status.textContent='';button.disabled=false;return;
        }else{
          newBook=!await articleById(await weeklyHash(fetched.source.url));
          a=await addSourceArticle(fetched,selectedUnits||savedUnits(unitPlan(parseWeeklySource(fetched.raw,{titles:[]}),fetched.source.extras)));
          if(a.source?.assets?.length)void startOriginalDownload(a).catch(()=>toast('正文已保存；原文媒体可稍后补下载'));
        }
      }else {
        const raw=field.value;validateWeeklySource(raw);
        const layout={...(override||plainOutline(raw)),...options()};
        const existing=await articleById(await weeklyHash(raw));newBook=!existing;
        if(existing){await editArticle(existing.id,{opened:Date.now(),archived:false});a=existing;}
        else a=await addArticle(raw,filename,{...layout,units:selectedUnits||savedUnits(unitPlan(parseWeeklySource(raw,layout),[],layout))});
      }
      const choice=$('#auto-on-import',app);
      if(choice){(state.readerPreferences??={}).autoPrepare=choice.checked;state.preparationNotice=true;persistReading();}
      if(newBook)enrollPreparation(a);
      if (!active()) return;
      state.importDraft = ''; persistReading(); location.hash = bookLink(a);
    } catch(e) { if(!active())return;
      if(e.code==='OPEN_ORIGINAL'){manualUrl=sourceURL(field.value.trim());button.textContent='打开原文';}
      status.dataset.state='error';status.textContent = e.message || '文章保存失败'; button.disabled = false;
      if(e.code==='PASTE_ORIGINAL'){
        const link=document.createElement('a');link.href=sourceURL(field.value.trim());link.target='_blank';link.rel='noopener noreferrer';link.textContent='打开原文 ↗';status.append(' ',link);
      }
    }
    finally{window.removeEventListener('hashchange',leave);field.readOnly=false;if(active())$('#file-open',app).disabled=false;}
  };
}
