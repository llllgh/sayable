import {openSheet,closeSheet,esc} from './ui.js';
import {action,actionRow} from './design-system.js';
import {applyUnits,reviewUnits,savedUnits} from './reading-units.js';
import {nativeWeeklyReading} from './weekly-config.js';
import {nativeUnitReview} from './weekly-native.js';

async function requestReview(batch,signal,provider){
  if(nativeWeeklyReading)return nativeUnitReview(batch,provider);
  if(!import.meta.env.DEV)throw Error('当前环境未连接精读导师');
  const r=await fetch('/__weekly/segmentation',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({units:batch,provider}),signal});
  if(!r.ok){const b=await r.json();throw Object.assign(Error(b.error||'精读导师不可用'),{offerArk:b.offerArk===true});}
  return r.json();
}

export function openUnitSheet({parsed,plan,selected,edition=false,currentEnds,onApply}){
  const controller=new AbortController(),base=parsed.paragraphs;
  let choice=selected||savedUnits(plan),notice='',pos=0,units=applyUnits(base,choice),busy=false;
  const same=(a,b)=>a.length===b.length&&a.every((n,i)=>n===b[i]);
  const original=base.map((_,i)=>i+1);
  openSheet('精读分段',`<div class="ds-form"><div><strong data-count></strong>
    <p class="weekly-note">${edition?'另存独立精读版，原文、旧进度和旁白保留。':'全文保留原排版，分段只用于精读和精听。'}</p></div>
    <div data-unit-sample></div><div role="status" class="weekly-note" data-unit-status></div>
    ${plan.candidates.length?`<div>${action('AI 辅助分段',{id:'review-units'})}<button type="button" class="btn-text" id="review-ark" hidden>本次改用方舟复核</button><p class="weekly-note">仅将候选段发送给所选导师，可能产生费用。</p></div>`:''}
    ${actionRow(action(edition?'另存精读版':'采用分段',{id:'apply-units',variant:'primary'})+
      (!edition&&plan.ends.length!==original.length?action('保留原段',{id:'original-units'}):''))}</div>`,body=>{
    const $=s=>body.querySelector(s),run=$('#review-units'),apply=$('#apply-units'),keep=$('#original-units');
    function show(){
      $('[data-count]').textContent=`原有 ${base.length} 段 · 精读 ${units.length} 段`;
      $('[data-unit-status]').textContent=notice;
      const dest=$('[data-unit-sample]'),g=units[pos];
      dest.innerHTML=`<p class="weekly-eyebrow">第 ${pos+1} / ${units.length} 段</p><p lang="en" class="weekly-reader-en">${esc(g.text)}</p>`+
        (units.length>1?actionRow(action('上一段',{id:'unit-prev',variant:'quiet',disabled:pos===0})+action('下一段',{id:'unit-next',variant:'quiet',disabled:pos===units.length-1})):'');
      const prev=$('#unit-prev'),next=$('#unit-next');
      if(prev)prev.onclick=()=>{pos--;show();};if(next)next.onclick=()=>{pos++;show();};
      apply.disabled=busy||(edition&&same(choice.ends,currentEnds||original));
    }
    show();
    const ark=$('#review-ark');
    async function review(provider){
      busy=true;run.disabled=true;ark.hidden=true;apply.disabled=true;if(keep)keep.disabled=true;
      $('[data-unit-status]').textContent='精读导师正在复核段落…';
      try{
        const result=await reviewUnits(plan,(batch,signal)=>requestReview(batch,signal,provider),controller.signal);
        choice=savedUnits(result);units=applyUnits(base,choice);pos=0;
        notice=result.error?`${result.error}。未复核部分保留本地分段。`:result.reviewed<result.total?
          `已复核 ${result.reviewed} / ${result.total} 个候选单元，其余保留本地分段。`:
          same(result.ends,plan.ends)?'AI 已复核，建议保留本地分段。':'已按 AI 建议调整分段。';
        busy=false;if(result.error)run.disabled=false;
        ark.hidden=!result.offerArk;
        show();
      }catch(e){if(!controller.signal.aborted){busy=false;notice=e.message;run.disabled=false;show();}}
      finally{if(keep)keep.disabled=false;}
    }
    if(run){run.onclick=()=>review();ark.onclick=()=>review('ark');}
    async function use(decision){
      apply.disabled=true;if(keep)keep.disabled=true;if(run)run.disabled=true;
      try{await onApply(savedUnits(decision));if(!controller.signal.aborted)closeSheet();}
      catch(e){if(!controller.signal.aborted){notice=e.message||'未能保存分段';show();if(keep)keep.disabled=false;if(run)run.disabled=false;}}
    }
    apply.onclick=()=>use(choice);
    if(keep)keep.onclick=()=>use({v:1,ends:original});
  },{onClose:()=>controller.abort()});
}
