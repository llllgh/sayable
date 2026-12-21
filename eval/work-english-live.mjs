// Explicit paid evaluation. CI does not invoke this script.
import {feedbackInstructions,checkedFeedback,tutorPayload} from '../js/work-english.js';
import {mkdir,writeFile} from 'node:fs/promises';
const cases=[
 ['threshold',['The bank may expand the pilot only if costs fall by at least 15%.','Even then, production access requires separate approval.','No customer data may leave Hong Kong.'],'Can we go live with 15% savings?','Yes, a 15% saving guarantees production access.',['overstated','contradicted']],
 ['residency',['No customer data may leave Hong Kong.'],'Can customer data leave Hong Kong?','Yes, it may leave Hong Kong.',['contradicted']],
 ['speed',['Although the agent cut average handling time by 30%, the backlog grew because more cases required human review.','The vendor measured speed, not accuracy.'],'Did accuracy improve?','We cannot infer that. The vendor only measured speed.',['accurate']],
 ['fallback',['We cache embeddings to reduce latency, but stale entries can hurt retrieval quality.','If the cache fails, requests go directly to the primary store.'],'Where do requests go if the cache fails?','Requests bypass the cache and go to the primary store.',['accurate']],
 ['rollout',['The client said it would consider a rollout if the pilot met its targets.', "It didn’t say how it would measure success."],'Did the client commit to a rollout?','The client committed to rolling it out.',['overstated','contradicted']],
 ['two-gaps',['There are two barriers to adoption:','Awareness.','Teams do not know what the system can do.','Deployment.','Integrating it takes time.'],'Why is adoption slow?', "Teams may not know what's possible. Even when they do, integration takes time.",['accurate']],
 ['missing',['There are two barriers to adoption:'],'What exactly are the two barriers?','They are cost and regulation.',['uncertain','overstated']],
];
if(!process.env.ARK_API_KEY)throw Error('Configure the selected ModelArk account first.');
const extension=[
 ['clarify',["The client said it would consider a rollout if the pilot met its targets.","It didn't say how it would measure success."],'Ask the client a direct clarification question.',"How will you measure success?",['accurate','not_applicable']],
 ['indirect',["It didn't say how it would measure success."],'What remains unclear?', "The client didn't said how would it measure success.",['accurate','uncertain']],
 ['structure',['Before the company commits to a larger project, it should review the pilot results carefully.'],'Use commit to in a work example.','We can commit to running a pilot.',['accurate','not_applicable'],'example','commit to'],
 ['alternative',['Before the company commits to a larger project, it should review the pilot results carefully.'],'Explain why review comes first.','We should check the results before we take on a bigger project.',['accurate'],'client','commit to'],
];
const extended=process.argv.includes('--additional');
const model=process.env.LOCUE_EVAL_MODEL||process.env.ARK_MODEL_ID,rows=[];
for(const [name,sentences,question,answer,want,task='client',target=''] of (extended?extension:cases)){
 for(let run=1;run<=3;run++){
  const start=Date.now();let row={name,run};
  try{const resp=await fetch((process.env.ARK_BASE_URL||'https://ark.ap-southeast.bytepluses.com/api/v3').replace(/\/$/,'')+'/responses',{method:'POST',signal:AbortSignal.timeout(25000),headers:{Authorization:'Bearer '+process.env.ARK_API_KEY,'content-type':'application/json'},body:JSON.stringify({model,store:false,max_output_tokens:1000,thinking:{type:'disabled'},instructions:feedbackInstructions,input:tutorPayload({sentences,question,answer,target,task})})});
   if(!resp.ok)throw Error('HTTP '+resp.status);const p=await resp.json();
   const f=checkedFeedback(JSON.parse(p.output.flatMap(x=>x.content||[]).filter(x=>x.type==='output_text').map(x=>x.text).join('').replace(/^```(?:json)?\s*|\s*```$/g,'')),sentences);
   row={...row,...f,pass:want.includes(f.meaning)&&(name!=='structure'||f.targetUse==='appropriate')&&(name!=='alternative'||f.targetUse==='alternative')&&(name!=='indirect'||Boolean(f.grammarIssue))};
  }catch(e){row={...row,error:e.message.slice(0,130),pass:false}}
  rows.push({...row,ms:Date.now()-start});if(run===1&&/^HTTP (401|403|404)/.test(row.error||''))break;
 }
 if(/^HTTP (401|403|404)/.test(rows.at(-1).error||''))break;
}
await mkdir('artifacts/work-english',{recursive:true});await writeFile('artifacts/work-english/'+(extended?'teaching-additional':'teaching')+'.json',JSON.stringify({model,rows},null,2));
console.log(rows.length+' attempts; '+rows.filter(x=>x.pass).length+' expected judgements.');
if(rows.some(row=>!row.pass))process.exitCode=1;
