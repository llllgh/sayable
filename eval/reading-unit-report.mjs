// node eval/reading-unit-report.mjs artifacts/segmentation
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
const dir=process.argv[2],load=async n=>JSON.parse(await readFile(join(dir,n),'utf8'));
const [e,a]=await Promise.all([load('experiment.json'),load('source.json')]);
const esc=t=>String(t).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const ws=t=>t.trim().split(/\s+/).length;
const groups=ends=>ends.map((n,i)=>e.atoms.slice(i?ends[i-1]:0,n));
const oldText=e.atoms.map(x=>x.text).join(' ');
const cases=[['现有切法',e.old],['只按标题、附表和长度合并',e.greedy],...e.runs.map((r,i)=>[[`AI · 首次`,`AI · 相同输入复测`,`AI · 隐去原段落标记`][i],r.ends]),...(e.review?.runs||[]).map((r,i)=>['规则合并 + AI 复核 · '+(i?'复测':'首次'),r.ends])].filter(x=>x[1]);
function stats(ends){const gs=groups(ends),lengths=gs.map(g=>ws(g.map(x=>x.text).join(' '))).sort((a,b)=>a-b),n=lengths.length;return [n,gs.filter(g=>g.length===1).length,lengths.filter(x=>x<10).length,(lengths[(n-1)>>1]+lengths[n>>1])/2,lengths.at(-1)];}
function render(ends){
  const gs=groups(ends);
  return gs.map((xs,i)=>{
    const f=xs[0],l=xs.at(-1),prior=gs[i-1]?.at(-1),lines=[];
    for(const x of xs){if(!lines.length||x.startsSourceBlock)lines.push([]);lines.at(-1).push(x.text);}
    const tables=(a.tables||[]).filter(t=>t.after===l.block&&e.atoms[l.id]?.block!==l.block);
    return `${!prior||prior.zone!==f.zone?`<h3>${esc(f.heading||'开篇')}</h3>`:''}<article><small>${String(i+1).padStart(2,'0')}　·　原练习段 ${f.old}${l.old!==f.old?'–'+l.old:''}　·　${ws(xs.map(x=>x.text).join(' '))} 词</small>
    ${lines.map(s=>`<p lang="en">${esc(s.join(' '))}</p>`).join('')}
    ${tables.map(t=>`<details><summary>随段查看原表格</summary><div class="table"><table>${t.value.map(row=>'<tr>'+row.map(x=>`<td>${esc(x)}</td>`).join('')+'</tr>').join('')}</table></div></details>`).join('')}</article>`;
  }).join('');
}
const defaultCase=Math.max(0,cases.findIndex(([s])=>s==='规则合并 + AI 复核 · 首次'));
const html=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Locue · 语义分段实验</title>
<style>*{box-sizing:border-box}body{margin:0;background:#f6f8f5;color:#18282d;font:16px/1.65 system-ui,sans-serif}main{max-width:820px;margin:auto;padding:32px clamp(14px,4vw,40px) 70px}h1{font-size:clamp(25px,5vw,36px);letter-spacing:-.03em;margin:0}h2{font-size:21px;margin:26px 0 8px}h3{margin:26px 0 4px;color:#066875;font-size:17px}.sub,small,footer{color:#526368}a,summary{color:#066875}article{background:white;border-left:3px solid #97c8ca;padding:13px 18px;margin:8px 0 12px}p[lang=en]{font:19px/1.55 Georgia,serif;margin:6px 0}select{padding:10px 8px;max-width:100%;font:inherit}.table{overflow-x:auto}table{border-collapse:collapse;width:100%;font-size:14px}td,th{text-align:left;padding:7px;border-bottom:1px solid #d8dfdd}summary{cursor:pointer}footer{margin-top:24px;border-top:1px solid #d8dfdd;padding-top:12px}</style>
<main><small>Locue / 精读实验 01</small><h1>哪些内容值得放在同一段练？</h1><p>${esc(e.title)}<br><a href="${esc(e.url)}">原网页</a> · 本地导入快照 · ${ws(oldText)} 个正文词（按空白计，不含标题、附表）</p>
<h2>同一原文，不同切法</h2><p>第一行使用 App 现有解析器；第二行无需模型，只在同节、同一侧附表内尽量合并，最多 105 词或 1,000 字符。直接分段的 AI 可以选择句子边界。最后两行只让 AI 复核规则合并的结果：保留原练习段、保护冒号引出的短列表，每个候选单元最多加一道切口，两侧各至少 20 词。此门槛是探索参数，并非学习效果结论。</p>
<div class="table"><table><thead><tr>${['方法','练习段','单句／单项段','少于 10 词','中位词数','最长词数'].map(x=>`<th>${x}</th>`).join('')}</tr></thead><tbody>${cases.map(([s,ends])=>`<tr><td>${s}</td>${stats(ends).map(v=>`<td>${v}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
<p class="sub">一个无标点列表项在这里也算一个句子片段。上表衡量零碎程度，不是教学质量分数。保留原文顺序、覆盖全部片段、不越过章节和附表是硬条件；附表保留在原位置，不计入朗读字数。</p>
<h2>实际读一遍</h2><label>分段方式　<select id="mode">${cases.map(([s],i)=>`<option value="${i}"${i===defaultCase?' selected':''}>${s}</option>`).join('')}</select></label>
${cases.map(([s,ends],i)=>`<section data-case="${i}"${i!==defaultCase?' hidden':''}>${render(ends)}</section>`).join('')}
<footer>成功实验的模型：${esc(e.runs.find(r=>r.served)?.served||e.model)}。本例不修改已导入的文章。每种方法第一次结果是主结果，复测不用于挑选最优输出。相同输入的差异衡量稳定性；隐藏原段落标记仅测试对排版线索的依赖，不代表跨文体验证。表格可展开，非文本媒体未展示。</footer></main>
<script>document.querySelector('#mode').onchange=e=>{for(const s of document.querySelectorAll('[data-case]'))s.hidden=s.dataset.case!==e.target.value}</script></html>`;
await writeFile(join(dir,'comparison.html'),html);
for(const [name,ends]of cases)console.log(name,stats(ends),groups(ends).map(g=>`${g[0].old}–${g.at(-1).old}`).join(' / '));
