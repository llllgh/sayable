import { toast } from './ui.js';
const key = 'locue-reading-usage-v1';
export const metrics = {feedback:'表达反馈',segmentation:'精读分段',analysis:'文章解析',focus:'段落重点',lesson:'词组练习',explanation:'详细讲解与追问',narration:'旁白生成',verify:'旁白转写核对',speak:'即时朗读',dictate:'语音输入'};
const day = date => [date.getFullYear(),String(date.getMonth()+1).padStart(2,'0'),String(date.getDate()).padStart(2,'0')].join('-');
const load = () => JSON.parse(localStorage.getItem(key) || '{"days":{},"limit":0}');
const sum = values => Object.values(values || {}).reduce((a,b)=>a+b,0);
export function usageSummary(date=new Date()) {
  const data=load(), today=day(date), month=today.slice(0,7);
  const totals=Object.fromEntries(Object.keys(metrics).map(k=>[k,0]));
  let learning=0, tests=0, failed=0;
  for(const [d,counts] of Object.entries(data.days)) if(d.startsWith(month)){
    for(const k of Object.keys(metrics)) totals[k]+=counts[k] || 0;
    const c=data.groups?.[d];learning+=c?.learning||0;tests+=c?.test||0;failed+=c?.failed||0;
  }
  return {totals, today:sum(data.days[today]),limit:data.limit,learning,tests,failed,legacy:sum(totals)-learning-tests,lastFailure:data.lastFailure?.day.startsWith(month)?data.lastFailure:null};
}
export function setUsageReminder(value) {
  const d=load(); d.limit=value; localStorage.setItem(key,JSON.stringify(d));
}
// Native snapshots are cumulative; only merge the delta, even after WebView reload.
export function mergeBackgroundUsage(snapshot,date=new Date()){
  if(!snapshot?.id)return;
  try{
    const data=load(),last=data.lastBackground?.id===snapshot.id?data.lastBackground:{};
    const today=day(date);
    const counts=data.days[today]??={},group=(data.groups??={})[today]??={};
    let added=0;
    for(const kind of ['narration','verify']){
      const delta=Math.max(0,(snapshot[kind]||0)-(last[kind]||0));
      if(delta){counts[kind]=(counts[kind]||0)+delta;added+=delta;}
    }
    if(!added)return;
    group.learning=(group.learning||0)+added;
    data.lastBackground={id:snapshot.id,narration:snapshot.narration,verify:snapshot.verify};
    const notify=data.limit>0&&data.notified!==today&&sum(counts)>=data.limit;
    if(notify)data.notified=today;
    localStorage.setItem(key,JSON.stringify(data));
    if(notify)toast('今日精读调用已达到提醒次数');
    return true;
  }catch{}
}
// Count the attempt once. A later failure annotates that same attempt on its original day.
export function beginReadingCall(kind,purpose='learning',date=new Date()) {
  const today=day(date);
  try {
    const d=load(), counts=d.days[today]??={};
    counts[kind]=(counts[kind]||0)+1;
    const g=(d.groups??={})[today]??={};g[purpose]=(g[purpose]||0)+1;
    for(const old of Object.keys(d.days)) if(old < today.slice(0,7)+'-01'){delete d.days[old];delete d.groups[old];}
    const notify=d.limit>0 && d.notified!==today && sum(counts)>=d.limit;
    if(notify) d.notified=today;
    localStorage.setItem(key,JSON.stringify(d));
    if(notify) toast('今日精读调用已达到提醒次数');
  } catch { return ()=>{}; }
  let marked=false;
  return ()=>{if(marked)return;marked=true;try{
    const d=load(),g=d.groups?.[today];if(!g)return;
    g.failed=(g.failed||0)+1;d.lastFailure={day:today,kind,purpose};
    localStorage.setItem(key,JSON.stringify(d));
  }catch{}};
}
export async function trackReadingCall(kind,purpose,work){
  const fail=beginReadingCall(kind,purpose);
  try{return await work();}catch(e){if(e?.name!=='AbortError')fail();throw e;}
}
