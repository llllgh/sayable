import * as S from './store.js';
import { nativeWeeklyReading } from './weekly-config.js';
import { $, esc, toast } from './ui.js';
import { serviceSetup } from './service-setup.js';
import { usageSummary, setUsageReminder, metrics, mergeBackgroundUsage } from './reading-usage.js';
import { backgroundStatus } from './narration-background.js';
import {CEFR_LEVELS,normalizeEnglishLevel} from '../src/core/english-level.ts';
import {openReadingPreferences} from './study-entry.js';
import {page,heading,group,navRow,field,action} from './design-system.js';

export function accountView(app) {
  const p=S.state.profile;
  const row=(id,title,hint)=>navRow(title,{id,hint});
  app.innerHTML=page(heading('我的')+group(row('edit-profile',p.name || '个人资料',p.goal || '昵称、岗位与学习目标'))+
    group(row('reader-prefs','阅读偏好','打开方式、旁白口音与朗读者')+row('service','模型与语音配置')+row('usage','调用用量')+row('storage','存储空间')));
  $('#reader-prefs',app).onclick=()=>openReadingPreferences();
  $('#service',app).onclick=()=>serviceSetup();
  $('#usage',app).onclick=()=>location.hash='usage';
  $('#storage',app).onclick=()=>location.hash='storage';
  $('#edit-profile',app).onclick=()=>location.hash='profile';
}
export function profileView(app) {
  const p=S.state.profile;
  const input=(key,label,max,placeholder)=>field(label,`<input id="profile-${key}" type="text" name="${key}" placeholder="${placeholder}" value="${esc(p[key] || '')}" maxlength="${max}">`,{forId:'profile-'+key});
  app.innerHTML=page(`<form class="ds-form">${input('name','昵称',60,'怎么称呼你')}${input('role','岗位',120,'填写岗位')}
    ${field('学习目标',`<textarea id="profile-goal" name="goal" rows="2" maxlength="500" placeholder="用于哪些工作场景？">${esc(p.goal || '')}</textarea>`,{forId:'profile-goal'})}
    ${field('英语水平（CEFR）',`<select id="profile-level" name="level"><option value="">未填写</option>${CEFR_LEVELS.map(l=>'<option '+(l===p.englishLevel?.cefr?'selected':'')+'>'+l+'</option>').join('')}</select>`,{forId:'profile-level'})}
    ${field('估计能认出的英语词汇量',`<input id="profile-vocabulary" aria-describedby="profile-vocabulary-hint" name="vocabularySize" type="number" min="1" max="100000" step="1" inputmode="numeric" placeholder="选填，如 6000" value="${esc(String(p.vocabularySize??''))}">`,{forId:'profile-vocabulary',hint:'听前选词参考当前段落、英语水平和词汇量。后两项均可留空。'})}
    ${action('保存资料',{variant:'primary',submit:true})}</form>`);
  $('form',app).onsubmit=async e=>{
    e.preventDefault(); const form=e.currentTarget, before={name:p.name,role:p.role,goal:p.goal,englishLevel:p.englishLevel,vocabularySize:p.vocabularySize};
    $('button',form).disabled=true;
    for(const k of ['name','role','goal']) p[k]=form.elements.namedItem(k).value.trim();
    const level=form.elements.level.value;if(level!==(p.englishLevel?.cefr||''))p.englishLevel=level?normalizeEnglishLevel('cefr',level):null;
    p.vocabularySize=form.elements.vocabularySize.value===''?null:Number(form.elements.vocabularySize.value);
    await S.save(); if(S.storageError()){Object.assign(p,before); $('button',form).disabled=false;toast('资料保存失败，请重试');return;}
    if(form.isConnected) location.hash='me';
  };
}
export function usageView(app, synced=false) {
  if(!nativeWeeklyReading){app.innerHTML=page('<p class="ds-note">Web 开发版未记录供应商用量。费用可在对应服务商的账单查看。</p>');return;}
  const u=usageSummary();
  app.innerHTML=`<section class="ds-page"><div class="account-group account-form"><div class="kv"><b>今日调用</b><span>${u.today} 次</span></div>
    <div class="kv"><b>本月调用</b><span>${Object.values(u.totals).reduce((a,b)=>a+b,0)} 次</span></div>
    <div class="kv"><span>学习调用</span><span>${u.learning} 次</span></div><div class="kv"><span>配置测试</span><span>${u.tests} 次</span></div>
    ${u.legacy?'<div class="kv"><span>旧版未分类</span><span>'+u.legacy+' 次</span></div>':''}
    <div class="kv"><span>其中失败</span><span>${u.failed} 次</span></div>
    ${u.lastFailure?'<p class="weekly-note">最近失败：'+esc(u.lastFailure.day)+' · '+(u.lastFailure.purpose==='test'?'配置测试':'学习')+' · '+esc(metrics[u.lastFailure.kind]||'')+'</p>':''}</div>
    <details class="account-group account-form"><summary>按功能查看本月用量</summary>${Object.entries(metrics).map(([k,v])=>'<div class="kv"><span>'+v+'</span><span>'+u.totals[k]+' 次</span></div>').join('')}</details>
    <p class="weekly-note">仅统计本机精读云服务；播放已有录音不计次。离线准备可估算标准旁白与转写价格，实际费用以服务商账单为准。</p>
    <details class="account-group account-form"><summary>每日次数提醒</summary><form><label class="fld"><span>每日调用提醒（次）</span><input type="number" min="1" max="10000" step="1" placeholder="不提醒" value="${u.limit || ''}"><small>达到次数时提醒，不中断生成；留空关闭。</small></label><button class="btn btn-ghost">保存提醒</button></form></details></section>`;
  $('form',app).onsubmit=e=>{e.preventDefault();try{setUsageReminder(Number($('input',e.currentTarget).value));toast('已保存用量提醒');}catch{toast('无法保存提醒');}};
  if(!synced){
    const view=app.firstElementChild;
    void backgroundStatus().then(s=>{
      if(mergeBackgroundUsage(s)&&view.isConnected)usageView(app,true);
    }).catch(()=>{});
  }
}
