// node eval/weekly-tutor-comparison.mjs > /tmp/weekly-tutor-results.json
// Add --flash-tiers for three paired rounds of standard vs Economy (96 requests).
// Synthetic public passages only, no retries.
import {weeklyFocusInstructions,weeklyLessonInstructions,cleanWeeklyFocus,cleanWeeklyLesson} from '../js/weekly-phrases.js';
import {analysisInstructions,checkedAnalysis} from '../js/weekly-analysis.js';
import {briefInstructions,checkedBriefs} from '../js/weekly-offline-plan.js';
import {geminiTutorRequest,geminiTutorAnswer,weeklyGeminiModel} from '../js/weekly-gemini.js';
import {weeklyDevProfile} from '../scripts/weekly-dev-profile.js';

const cases=[
 ['pilot','rule out',['A ten-minute check can rule out a network fault.','It cannot prove that the service will handle peak traffic.']],
 ['pricing','break even',['The team expects to break even only if usage doubles.','A lower price per request alone will not cover the fixed fee.']],
 ['ecology','take root',['Seeds can take root in narrow cracks.','Most seedlings still die before the first dry season ends.']],
 ['museum','on loan',['The vase is on loan until May, unless its owner recalls it sooner.','The museum owns the case but not the vase.']],
];
const ds='deepseek-v4-1-flash-economy-261214', env=weeklyDevProfile();
const tiers=process.argv.includes('--flash-tiers');
const models=[tiers?'deepseek-v4-1-flash-261214':weeklyGeminiModel,ds];
if((!tiers && !env.GEMINI_API_KEY) || !env.ARK_API_KEY)throw Error('Missing provider key.');
const ark=new URL(env.ARK_BASE_URL);
if(!['ark.ap-southeast.bytepluses.com','ark.cn-beijing.volces.com'].includes(ark.hostname)||ark.protocol!=='https:')throw Error('Expected official Ark endpoint.');
async function test(model, task, id, instructions, input, validate) {
 const gem=model===weeklyGeminiModel,s=performance.now();
 const req=gem?geminiTutorRequest(model,env.GEMINI_API_KEY,instructions,input):{
   url:ark.href.replace(/\/$/,'')+'/responses',headers:{'Content-Type':'application/json',Authorization:'Bearer '+env.ARK_API_KEY},
   data:{model,store:false,thinking:{type:'disabled'},max_output_tokens:task==='analysis'?2200:700,instructions,input}};
 const row={model,task,id};
 try{
   const r=await fetch(req.url,{method:'POST',headers:req.headers,body:JSON.stringify(req.data),redirect:'error',signal:AbortSignal.timeout(gem?60000:25000)});
   row.status=r.status;if(!r.ok)throw Error('http');
   const b=await r.json();
   if(!gem){row.servedModel=b.model;row.usage=b.usage}
   const answer=gem?geminiTutorAnswer(b):b.status==='completed'?b.output.flatMap(x=>x.content||[]).filter(x=>x.type==='output_text').map(x=>x.text).join(''):'';
   const data=JSON.parse(answer.trim().replace(/^```(?:json)?\s*|\s*```$/g,''));
   row.output=data;validate(data);row.pass=true;
 }catch(e){row.pass=false;row.error=e.name+': '+(e.message||'').slice(0,90)}
 row.seconds=+( (performance.now()-s)/1000 ).toFixed(2);return row;
}
const rows=[];
for(let round=1;round<=(tiers?3:1);round++){
for(const [i,[id,quote,ss]] of cases.entries()){
 const text=ss.join(' '), other=cases[(i+1)%cases.length][2].join(' ');
 const tasks=[
  ['focus',weeklyFocusInstructions,text,d=>{if(!Array.isArray(d.phrases)||!cleanWeeklyFocus(d,text).point)throw Error('missing focus')}],
  ['briefs',briefInstructions,JSON.stringify([text,other].map((text,i)=>({i,text}))),d=>checkedBriefs(d,2)],
  ['analysis',analysisInstructions,JSON.stringify(ss),d=>checkedAnalysis(d,{text,sentences:ss})],
  ['lesson',weeklyLessonInstructions,JSON.stringify({quote,sentence:ss[0]}),d=>cleanWeeklyLesson(d,quote,ss[0])],
 ];
 // Same task pair, limited concurrency; elapsed time includes the complete response.
 for(const [task,instructions,input,validate] of tasks){
  const pair=(round+i)%2?models:[...models].reverse();
  rows.push(...(await Promise.all(pair.map(m=>test(m,task,id,instructions,input,validate)))).map(r=>({...r,round})));
 }
}
}
console.log(JSON.stringify(rows,null,2));
