import { $, esc } from './ui.js';
import { weeklyHash } from './weekly-source.js';
import { estimateWeeklyBatch } from './weekly-batch.js';
import {studyWork} from './weekly-analysis.js';
import {studyState,studyInventory,prepareStudy} from './weekly-study.js';

// Selection uses article positions; file ownership, billing and verification use text hashes.
export function offlinePanel({app,episode,pos,focus,save,inspect,generate,analyse,pricing,native,alive,back,jump,signal}) {
  const selected=new Set((pos.offlineSelection ?? [pos.index]).filter(i=>episode.paragraphs[i]));
  const failures=pos.offlineFailures ??= {};
  const textErrors=pos.studyFailures ??= {};
  const types=pos.prepareTypes ??= {audio:true,text:true};types.clips??=native;
  let clipFiles=new Map(), choicesOpen=true;
  let rows=[], config={}, phase='scan', paused=false, visible=false, notice='', scanned=false, wake;
  const busy=()=>phase==='running';
  const active=()=>visible && alive();
  const exit=()=>{paused=true;visible=false;back();};
  const listId=i=>'第 '+(i+1)+' 段';
  const readyCount=()=>rows.filter(r=>r.status==='ready').length;
  const offlineLabel=native?'可离线听':'已存于开发服务器';
  function mirror(id,result){for(const r of rows) if(r.id===id) Object.assign(r,result);}
  async function scan() {
    clipFiles=await studyInventory();
    const distinct=new Map();
    const next=episode.paragraphs.map((p,index)=>({p,index}));
    let offset=0;
    await Promise.all(Array.from({length:Math.min(next.length,5)},async()=>{
      while(alive() && offset<next.length) {
        const r=next[offset++];
        r.id=await weeklyHash(r.p.text);
        if(!distinct.has(r.id)) distinct.set(r.id,Promise.all([inspect(r.id),studyState(r.id,clipFiles)]).then(([a,b])=>({...a,...b})));
        Object.assign(r,await distinct.get(r.id));
      }
    }));
    if(!alive()) return;
    rows=next;scanned=true;
  }
  function rowText(r) {
    const data=focus[r.id],brief=r.analysis?.brief || data?.brief;
    const tr=episode.reader?.blocks[r.p.blockIndex]?.translation;
    const en=brief?.en || r.p.sentences[0];
    const zh=brief?.zh || data?.point || tr;
    const status=r.status==='ready' ? offlineLabel+(r.meta?.cuts?.length!==r.p.sentences.length+1?' · 仅整段':'')
      : r.status==='mismatch'?'内容不符 · 可重验':failures[r.id] ? (r.status==='verify'?'待核对':'未就绪') : r.status==='verify'?'已下载 · 待核对':'未生成';
    return `<div class="offline-row"><label><input type="checkbox" data-pick="${r.index}" ${selected.has(r.index)?'checked':''} ${busy()?'disabled':''}>
      <span><b>${listId(r.index)}</b> <small>旁白：${status} · 解析：${r.textReady?'已就绪':r.analysis?.incomplete?'待补解析':r.analysis?'待补发音':'未准备'}</small><span lang="en">${esc(en)}</span>
      <span lang="zh-CN">${zh?(!brief && !data?.point?'原段译文：':'')+esc(zh):'英文原文节选 · 尚无中文大意'}</span></span></label>
      ${failures[r.id] && r.status!=='ready'?'<p class="weekly-note">'+esc(failures[r.id])+'</p>':''}
      ${textErrors[r.id] && !r.textReady?'<p class="weekly-note">'+esc(textErrors[r.id])+'</p>':''}
      ${r.status==='mismatch'&&!busy()?'<button class="btn-text" data-regenerate="'+r.index+'">重新生成旁白 · 计费</button>':''}
      ${!busy()?'<button class="btn-text" data-listen="'+r.index+'">'+(r.status==='ready'?'精听这段':'进入这段')+'</button>':''}</div>`;
  }
  function updateChoice(){
    const work=studyWork(rows,selected,types),jobs=work.filter(t=>t.audio).map(t=>t.row);
    const textCount=work.filter(t=>t.text && (!t.row.analysis||t.row.analysis.incomplete)).length;
    const cached=rows.filter(r=>selected.has(r.index)&&(!types.audio||r.status==='ready')&&(!types.text||r.textReady)).length;
    const newJobs=jobs.filter(r=>!['verify','mismatch'].includes(r.status)), verify=jobs.length-newJobs.length;
    const estimate=rs=>estimateWeeklyBatch(rs.map(r=>({paragraph:r.p,audio:true,focus:false})),config);
    const audio=estimate(newJobs), asr=estimate(jobs);
    let price='';
    if(jobs.length) {
      if((!newJobs.length || audio.audio) && asr.asr){
        const amounts=[0,1].map(i=>((audio.audio?.[i]||0)+asr.asr[i]).toFixed(3));
        price=' · 语音估价（旁白与转写）'+asr.symbol+amounts.join('–');
      } else price=' · 语音按接入点计费';
    }
    $('#offline-choice',app).textContent=(!types.audio&&!types.text&&!types.clips)?'请选择要准备的内容。':`已选 ${selected.size} 段 · 待准备 ${work.length} 份`+price+(textCount?' · 文本解析另计（'+textCount+' 段）':'');
    $('#offline-start',app).textContent=cached&&work.length?'继续准备剩余内容':'准备所选段落';
    $('#offline-start',app).disabled=!work.length || busy();
  }
  function draw(){
    if(!active()) return;
    app.innerHTML=`<section class="view weekly-reading offline-view">
      <header class="shelf-head"><h1>准备文章</h1><button class="btn-text" id="offline-back">返回精读</button></header>
      <p class="offline-summary">${scanned?`旁白 ${readyCount()} / ${rows.length} 段 · 解析 ${rows.filter(r=>r.textReady).length} / ${rows.length} 段`:'正在检查本机内容…'}</p>
      <p role="status" class="weekly-note">${esc(notice)}</p>
      ${!scanned?'<button class="btn-text" id="offline-recheck">重新检查</button>':`<fieldset class="study-types"><legend>准备内容</legend>
      <label><input type="checkbox" data-type="audio" ${types.audio?'checked':''}><span><b>段落旁白</b><small>英文原文录音，支持离线精听</small></span></label>
      <label><input type="checkbox" data-type="text" ${types.text?'checked':''}><span><b>文章解析</b><small>逐句中英对照、重点词、音标、释义和双语例句${native?'；词句发音在手机上生成':''}</small></span></label>${native?`<label><input type="checkbox" data-type="clips" ${types.clips?'checked':''}><span>本机词句发音</span></label>`:''}</fieldset><div class="offline-tools">
      <button class="btn-text" data-select="current">当前段</button><button class="btn-text" data-select="next">从当前段起 5 段</button></div>
      <div class="offline-choice"><p class="weekly-note" id="offline-choice"></p>
      <button class="btn btn-pri" id="offline-start">准备所选段落</button>
      ${busy()?'<button class="btn btn-ghost" id="offline-pause">暂停</button>':''}
      </div><p class="weekly-note">准备时请保持页面打开。离开或断网后可继续，已就绪的录音会跳过。</p>
      <details id="offline-custom" ${choicesOpen?'open':''}><summary>自选段落与查看详情</summary><div class="offline-tools"><button class="btn-text" data-select="all">全选</button><button class="btn-text" data-select="none">清空</button></div>${rows.map((r,i)=>(r.p.section&&r.p.section!==rows[i-1]?.p.section?'<h3>'+esc(r.p.section)+'</h3>':'')+rowText(r)).join('')}</details>`}</section>`;
    $('#offline-back',app).onclick=exit;
    if(!scanned){$('#offline-recheck',app).onclick=open;return;}
    $('#offline-custom',app).ontoggle=e=>{if(e.target.isConnected)choicesOpen=e.target.open;};
    for(const el of app.querySelectorAll('[data-select]')){
      el.disabled=busy();
      el.onclick=()=>{selected.clear(); for(const r of rows) if(el.dataset.select==='all' || el.dataset.select==='current' && r.index===pos.index || el.dataset.select==='next' && r.index>=pos.index && r.index<pos.index+5) selected.add(r.index);
        remember();draw();};
    }
    for(const el of app.querySelectorAll('[data-regenerate]'))el.onclick=async()=>{const r=rows[+el.dataset.regenerate];if(!window.confirm('为'+listId(r.index)+'重新付费生成旁白？'))return;phase='running';draw();try{await generate(r.p,r.id,true);delete failures[r.id]}catch(e){failures[r.id]=e.message}finally{phase='idle';await open()}};
    for(const el of app.querySelectorAll('[data-listen]')) el.onclick=()=>{visible=false;jump(Number(el.dataset.listen),rows[Number(el.dataset.listen)].status==='ready');};
    for(const el of app.querySelectorAll('[data-pick]')) el.onchange=()=>{const i=Number(el.dataset.pick);
      if(el.checked)selected.add(i);else selected.delete(i);remember();updateChoice();};
    for(const el of app.querySelectorAll('[data-type]')){el.disabled=busy();el.onchange=()=>{types[el.dataset.type]=el.checked;save();updateChoice();};}
    $('#offline-start',app).onclick=()=>void run();
    if(busy()) $('#offline-pause',app).onclick=()=>{paused=true;notice='正在保存当前结果，随后暂停。';draw();};
    updateChoice();
  }
  function remember(){pos.offlineSelection=[...selected];save();}
  async function run(){
    if(busy() || !active())return;
    phase='running';paused=document.hidden; let stopped=false, rejected=0;
    draw();
    try {
      wake=await navigator.wakeLock?.request('screen').catch(()=>null);
        for(const task of studyWork(rows,selected,types)){
          const r=task.row;
          if(paused || !active())break;
          if(task.text||task.clips){
            notice='正在准备'+listId(r.index)+'解析和词句发音…';draw();
            try{await prepareStudy(r,analyse,clipFiles,()=>active()&&!paused,types);delete textErrors[r.id];}
            catch(e){textErrors[r.id]=e.message||'解析准备失败';notice=listId(r.index)+'：'+textErrors[r.id];stopped=true;}
            mirror(r.id,await studyState(r.id,clipFiles));save();
            if(stopped||paused||!active())break;
          }
          if(!task.audio)continue;
          if(navigator.onLine===false){notice='尚无本段旁白，请联网后继续。';stopped=true;break;}
          delete failures[r.id];
          notice='正在准备'+listId(r.index)+'…';draw();
          try {
            const before=await inspect(r.id);
            if(before.status!=='ready' && active() && !paused) await generate(r.p,r.id);
            const after=await inspect(r.id);mirror(r.id,after);
            if(after.status!=='ready'){if(paused || !active()) break;throw Error('未通过本机文件检查');}
            delete failures[r.id];save();
          } catch(e){
            const reason=e.message || '准备失败';
            const after=await inspect(r.id).catch(()=>null);if(after) mirror(r.id,after);
            failures[r.id]=reason;save();
            if(e.code==='WEEKLY_NARRATION_MISMATCH' || e.status===422){rejected++;continue;}
            notice=listId(r.index)+'：'+reason+(after?.status==='verify'?' 录音已保留，继续时仅核对。':' 已停止，不会自动重试。');stopped=true;break;
          }
        }
      if(!stopped) notice=paused?'已暂停。再次准备时会跳过已保存的内容。':rejected?`${rejected} 份旁白未通过核对，尚不能离线听。`:'所选内容已准备好。';
    } catch(e){notice=e.message || '准备中断，请重新检查。';}
    finally {await wake?.release().catch(()=>{});wake=null;phase='idle';draw();}
  }
  async function open(){
    if(busy()){visible=true;draw();return;}
    if(!pos.offlineSelection){selected.clear();selected.add(pos.index);}
    visible=true;scanned=false;phase='scan';notice='';draw();window.scrollTo(0,0);
    try{await scan();config=await pricing().catch(()=>({}));}catch(e){notice=e.message || '无法读取本机文件';}
    phase='idle';draw();
  }
  document.addEventListener('visibilitychange',()=>{if(document.hidden && busy())paused=true;},{signal});
  return {open,busy,active};
}
