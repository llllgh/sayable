import {esc} from './ui.js';
import {feedbackInput,checkedFeedback,feedbackVersion,scopeFor,firstDue,missingContinuation} from './work-english.js';
import {weeklyHash} from './weekly-source.js';
const labels={accurate:'意思准确',overstated:'说得过于肯定',contradicted:'与原文相反',missing_key_condition:'遗漏必要限定',uncertain:'需核对',not_applicable:'自由表达'};
export function mountWork({output,paragraphs,index,pos,target,id,save,send,model,setDraft,signal,lessonKey}){
 const root=output.querySelector('[data-work]'),field=output.querySelector('textarea'),source=document.querySelector('#weekly-transcript');
 const max=[1,2].reduce((n,k)=>n===k&&paragraphs[index+k]?.section===paragraphs[index].section?n+1:n,1);
 const heading=document.createElement('div');heading.className='work-prompt';output.querySelector('label').after(heading);
 const choices=target?1:max,lesson=pos.work??={},prefs=pos.workScopes??={};
 const entered=Date.now();
 let count=Math.min(choices,prefs[id]||1),task=target?'example':'retell',pending=false,retrying=false,assisted=!!field.value.trim(),rev=0;
 const key=()=>JSON.stringify([id,count,task,target||'']);
 const sentences=()=>scopeFor(paragraphs,index,count);
 const question=()=>task==='example'?'客户在讨论下一步计划。用这个结构说明你的建议或限制。':task==='client'?'客户追问：这对我们的项目有什么影响？区分原文依据与你的推断。':'向客户用一到三句英语解释这个观点，保留必要限定。';
 const changed=()=>{rev++;paint()};
 field.addEventListener('input',changed);
 const read=()=>lesson[key()]||{};
 function paint(){
  const sensitive=[...new Set(field.value.match(/\b(?:not|no|never|cannot|only|at least|\d+(?:\.\d+)?%?)\b/gi)||[])];
  const rec=read(),f=rec.feedback,show=f&&!retrying&&field.value.trim()===rec.checked;
  root.innerHTML='<div class="work-tools">'+(choices>1?'<label>练习范围 <select data-range>'+Array.from({length:choices},(_,i)=>'<option value="'+(i+1)+'" '+(count===i+1?'selected':'')+'>第 '+(index+1)+(i?'–'+(index+i+1):'')+' 段</option>').join('')+'</select></label>':'')+(!target?'<button type="button" class="btn-text" data-task>'+ (task==='client'?'返回观点复述':'练客户追问')+'</button>':'')+'</div>'+
  '<p>'+esc(question())+'</p>'+(!target&&count===1&&/:\s*$/.test(paragraphs[index].text)?'<p class="weekly-note">'+(choices>1?'本段只引出后文，可连同后续段落练习。':'所选原文未展开后续项目。')+'</p>':'')+
  '<details data-preview><summary>核对将发送的原文 · '+count+' 段</summary><p lang="en">'+sentences().map(esc).join(' ')+'</p></details>'+
  '<button type="button" class="btn btn-ghost" data-check '+(!field.value.trim()||pending||field.readOnly||navigator.onLine===false?'disabled':'')+'>'+(pending?'正在核对…':'检查表达 · 试用')+'</button><small class="weekly-note">'+(sensitive.length?'提交前核对：'+esc(sensitive.join('、'))+'。':'')+(navigator.onLine===false?'离线可保存，联网后可检查。':'')+'只发送所选原文、题目与确认后的文字。草稿自动保存在本机。</small><p role="status" data-status></p>'+
  (show?'<section class="work-feedback"><b>'+labels[f.meaning]+'</b><p>'+esc(f.mainIssue)+'</p>'+f.evidence.slice(0,1).map(e=>'<blockquote lang="en">'+esc(e.quote)+'</blockquote>').join('')+
  '<details><summary>语言与精简建议</summary><p>'+esc(f.grammarIssue||'没有需要单独指出的语法问题。')+'</p><p lang="en">'+esc(f.shorter||'无需再缩短。')+'</p>'+(target?'<small>'+esc(({alternative:'使用了其他自然表达',appropriate:'目标结构使用合适',misused:'目标结构需调整'})[f.targetUse]||'未评目标结构')+'</small>':'')+'</details><button class="btn-text" data-retry>收起建议，重新说</button></section>':'')+
  (retrying?'<button class="btn-text" data-compare>结束重说，对照初答</button>':'')+
  '<button class="btn-text" data-collect '+(!field.value.trim()?'disabled':'')+'>'+ (pos.reviewCards?.[key()]?.due&&!pos.reviewCards[key()].paused?'暂停这条复习':pos.reviewCards?.[key()]?'重新加入复习':'加入换场景复习')+'</button>';
  heading.replaceChildren(...[root.querySelector('.work-tools'),...root.querySelectorAll(':scope > p:not([role]),:scope > details')]);
  const el=s=>root.querySelector(s)||heading.querySelector(s);
  el('[data-range]')?.addEventListener('change',e=>{count=+e.target.value;prefs[id]=count;save();retrying=false;changed()});
  el('[data-task]')?.addEventListener('click',()=>{task=task==='client'?'retell':'client';retrying=false;changed()});
  el('[data-preview]').ontoggle=e=>{if(e.target.open)assisted=true};
  el('[data-check]').onclick=async()=>{
   if(pending||field.readOnly||!field.value.trim()||navigator.onLine===false)return;
   const ticket=rev,k=key(),body=feedbackInput({task,target:target||'',question:question(),sentences:sentences(),answer:field.value});
   if(missingContinuation(body)){el('[data-status]').textContent='所选原文只引出后文，无法核对完整观点。可扩展练习范围；未调用导师。';return}
   pending=true;paint();
   const live=()=>root.isConnected&&rev===ticket&&field.value.trim()===body.answer&&k===key();
   let message='';
   try{
    const cache=await weeklyHash(JSON.stringify([feedbackVersion,await model(),body]));if(!live())return;
    if(rec.cache!==cache){
     const f=checkedFeedback(await send(body),body.sentences);if(!live())return;
     const next={...rec,cache,feedback:f,checked:body.answer,first:rec.first||body.answer,firstAssisted:rec.firstAssisted??assisted,attempts:(rec.attempts||0)+1,retries:(rec.retries||0)+(retrying?1:0),elapsedMs:Date.now()-entered,callCount:(rec.callCount||0)+1,assisted,range:count,index,task,question:body.question,latest:body.answer};
     lesson[k]=next;if(!save()){lesson[k]=rec;throw Error('反馈未保存，请检查存储空间。')}
    }
    retrying=false;
   }catch(e){message=e.message||'暂时无法核对，草稿已保留。'}
   finally{pending=false;if(root.isConnected){paint();if(live())el('[data-status]').textContent=message}}
  };
  el('[data-retry]')?.addEventListener('click',()=>{retrying=true;assisted=false;source.open=false;field.value='';setDraft('');changed();field.focus()});
  el('[data-compare]')?.addEventListener('click',()=>{rec.latest=field.value.trim();save();retrying=false;paint();el('[data-status]').textContent='初答：'+rec.first+' ｜ 重答：'+rec.latest});
  el('[data-collect]').onclick=()=>{
   const cards=pos.reviewCards??={},k=key(),before=cards[k],feedback=show?f:null;
   if(before?.due&&!before.paused)cards[k]={...before,paused:true};
   else cards[k]={...before,index,count,target,lessonKey:target?lessonKey:'',
    question:feedback?.retryCue||'换一个客户项目，说明这一观点意味着什么，以及还不能断定什么。',
    reference:feedback?.shorter||(feedback?.meaning==='accurate'?field.value:''),
    issue:feedback?.mainIssue||'',source:sentences().join(' '),due:firstDue(),level:0,paused:false};
   if(!save()){if(before)cards[k]=before;else delete cards[k];return}
   paint();el('[data-status]').textContent=cards[k].paused?'已暂停。':'已加入，明天再练。';
  };
 }
 for(const event of ['online','offline'])window.addEventListener(event,paint,{signal});
 const observer=new MutationObserver(()=>{if(root.isConnected)paint();else observer.disconnect()});observer.observe(field,{attributes:true,attributeFilter:['readonly']});
 const summary=source.querySelector('summary'),wasHidden=summary.hidden;
 output.addEventListener('toggle',()=>{if(output.open){summary.hidden=false;source.open=false;paint()}else{summary.hidden=wasHidden;if(wasHidden)source.open=true}});
 source.addEventListener('toggle',()=>{if(source.open&&output.open)assisted=true});paint();
}
