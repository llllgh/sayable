import {isWeeklyPhrase} from './weekly-phrases.js';

export const selectionTools = '<div class="selection-tools" role="group" aria-label="所选原文" hidden><button type="button" data-selection="detail">讲解与追问</button><button type="button" data-selection="meaning">查词</button><button type="button" data-selection="pin">标为重点</button></div>';
const element=node=>node?.nodeType===1?node:node?.parentElement;
const clamp=(x,min,max)=>Math.max(min,Math.min(x,max));

// A saved mark is both readable text and a shortcut. Give a second click
// time to start native selection before opening the single-click shortcut.
export function bindMarkActivation(root,activate,signal){
  let timer;
  const cancel=()=>clearTimeout(timer);
  root.addEventListener('pointerdown',cancel,{signal});
  root.addEventListener('click',e=>{
    cancel();
    if(!e.target.closest('[data-phrase]')||getSelection()?.toString().trim())return;
    if(e.detail===0)activate(e);
    else if(e.detail===1)timer=setTimeout(()=>{if(!getSelection()?.toString().trim())activate(e);},320);
  },{signal});
  root.addEventListener('keydown',e=>{
    if((e.key==='Enter'||e.key===' ')&&e.target.closest('[data-phrase]')){e.preventDefault();activate(e);}
  },{signal});
  signal.addEventListener('abort',cancel,{once:true});
}

// Chromium can end a whole-paragraph selection at offset zero of the next
// block, or represent both boundaries as child offsets in a shared parent.
function selectedSource(root,selector){
  const sel=getSelection();
  if(!sel?.rangeCount||sel.isCollapsed)return null;
  const range=sel.getRangeAt(0);
  if(!root.contains(range.commonAncestorContainer))return null;
  // A native paragraph selection can span a hidden translation button on its
  // way to the next block. Match the visible selection, not hidden DOM text.
  const quote=sel.toString().trim();
  if(!/[a-z]/i.test(quote))return null;
  const candidates=new Set([element(range.startContainer)?.closest(selector),element(range.endContainer)?.closest(selector)]);
  const first=range.startContainer.childNodes[range.startOffset];
  if(first?.nodeType===1)candidates.add(first.matches(selector)?first:first.querySelector(selector));
  function match(el){
    if(!el||!root.contains(el)||!range.intersectsNode(el))return null;
    const inside=document.createRange();inside.selectNodeContents(el);
    if(range.compareBoundaryPoints(Range.START_TO_START,inside)>0)inside.setStart(range.startContainer,range.startOffset);
    if(range.compareBoundaryPoints(Range.END_TO_END,inside)<0)inside.setEnd(range.endContainer,range.endOffset);
    const raw=inside.toString();
    if(raw.trim()!==quote)return null; // Never attribute another paragraph's words to this one.
    const prefix=document.createRange();prefix.selectNodeContents(el);prefix.setEnd(inside.startContainer,inside.startOffset);
    const start=prefix.toString().length+raw.indexOf(quote);
    return el.textContent.slice(start,start+quote.length)===quote?{el,quote,start,range:inside}:null;
  }
  for(const el of candidates){const hit=match(el);if(hit)return hit;}
  // A selection beginning in inter-block whitespace may have neither endpoint in the text.
  for(const el of element(range.commonAncestorContainer)?.querySelectorAll(selector)||[]){
    if(!candidates.has(el)){const hit=match(el);if(hit)return hit;}
  }
  return null;
}

function place(bar,picked,root){
  const view=window.visualViewport,clip=picked.el.closest('.weekly-reader-scroll')?.getBoundingClientRect();
  const left=view?.offsetLeft||0,right=left+(view?.width||innerWidth);
  const top=Math.max(view?.offsetTop||0,document.querySelector('#topbar')?.getBoundingClientRect().bottom||0);
  const bottom=Math.min((view?.offsetTop||0)+(view?.height||innerHeight),root.querySelector('.reader-dock')?.getBoundingClientRect().top||Infinity);
  const lines=[...picked.range.getClientRects()].filter(r=>r.width&&r.height&&r.right>left&&r.left<right&&r.bottom>Math.max(top,clip?.top??top)&&r.top<Math.min(bottom,clip?.bottom??bottom));
  if(!lines.length)return false;
  bar.hidden=false;
  const {width,height}=bar.getBoundingClientRect(),first=lines[0],last=lines.at(-1);
  // Leave the Android selection handles below the text and its native copy menu above it.
  const touch=matchMedia('(pointer:coarse)').matches,gap=touch?28:8;
  const above=first.top-height-gap,below=last.bottom+gap;
  const useBelow=below+height<=bottom-4&&(touch||above<top+4);
  const anchor=useBelow?last:first;
  bar.style.left=`${clamp((anchor.left+anchor.right-width)/2,left+4,right-width-4)}px`;
  bar.style.top=`${clamp(useBelow?below:above,top+4,bottom-height-4)}px`;
  return true;
}

export function bindSelection(root,selector,{signal,action,pinned}){
  const bar=root.querySelector('.selection-tools'),meaning=bar.querySelector('[data-selection=meaning]'),pin=bar.querySelector('[data-selection=pin]');
  let picked,frame=0;
  const refresh=()=>{
    frame=0;picked=selectedSource(root,selector);
    if(!picked){bar.hidden=true;return;}
    const heading=picked.el.hasAttribute('data-selection-heading');
    meaning.hidden=heading||!isWeeklyPhrase(picked.el.textContent,picked.quote);
    pin.hidden=heading||!pinned;
    if(!pin.hidden)pin.textContent=pinned(picked)?'取消重点':'标为重点';
    if(!place(bar,picked,root))bar.hidden=true;
  };
  const schedule=()=>{if(!frame)frame=requestAnimationFrame(refresh);};
  // Some Android WebViews consume a double tap without selecting any text.
  // Keep a native word selection when available; otherwise select just this source.
  let touch,lastTap;
  root.addEventListener('pointerdown',e=>{
    if(e.pointerType!=='touch')return;
    const el=e.target.closest(selector);
    if(!e.isPrimary||!el||getSelection()?.toString().trim()){touch=lastTap=null;return;}
    touch={el,id:e.pointerId,x:e.clientX,y:e.clientY,time:e.timeStamp};
  },{signal});
  root.addEventListener('pointermove',e=>{
    if(touch?.id===e.pointerId&&Math.hypot(e.clientX-touch.x,e.clientY-touch.y)>12)touch=lastTap=null;
  },{signal});
  root.addEventListener('pointerup',e=>{
    const t=touch;if(!t||e.pointerId!==t.id)return;
    touch=null;
    if(e.timeStamp-t.time>300){lastTap=null;return;}
    if(lastTap?.el===t.el&&e.timeStamp-lastTap.time<350&&Math.hypot(t.x-lastTap.x,t.y-lastTap.y)<24){
      lastTap=null;
      requestAnimationFrame(()=>{
        const s=getSelection();if(signal.aborted||!t.el.isConnected||!s||s.toString().trim())return;
        const r=document.createRange();r.selectNodeContents(t.el);s.removeAllRanges();s.addRange(r);schedule();
      });
    }else lastTap={...t,time:e.timeStamp};
  },{signal});
  root.addEventListener('pointercancel',()=>{touch=lastTap=null;},{signal});
  // Some Chromium configurations move a collapsed caret through an already
  // focusable highlight on mouse drag. Recover only that failed drag; never
  // replace a real selection, selection-handle gesture or cross-block range.
  let drag;
  const caret=e=>{
    const pos=document.caretPositionFromPoint?.(e.clientX,e.clientY);
    if(pos)return [pos.offsetNode,pos.offset];
    const r=document.caretRangeFromPoint?.(e.clientX,e.clientY);
    return r?[r.startContainer,r.startOffset]:null;
  };
  root.addEventListener('pointerdown',e=>{
    drag=null;
    if(e.pointerType!=='mouse'||e.button||e.shiftKey||!getSelection()?.isCollapsed)return;
    const el=e.target.closest(selector),start=el&&caret(e);
    if(start&&el.contains(start[0]))drag={el,start,x:e.clientX,y:e.clientY};
  },{signal});
  root.addEventListener('pointerup',e=>{
    const d=drag;drag=null;
    if(!d||e.pointerType!=='mouse'||Math.hypot(e.clientX-d.x,e.clientY-d.y)<5||!getSelection()?.isCollapsed)return;
    const end=caret(e);if(end&&d.el.contains(end[0]))getSelection().setBaseAndExtent(...d.start,...end);
  },{signal});
  root.addEventListener('pointercancel',()=>{drag=null;},{signal});
  document.addEventListener('selectionchange',schedule,{signal});
  for(const event of ['pointerup','touchend','dblclick','keyup'])root.addEventListener(event,schedule,{signal,passive:true});
  for(const [target,event] of [[window,'scroll'],[window,'resize'],[window.visualViewport,'scroll'],[window.visualViewport,'resize']])
    target?.addEventListener(event,schedule,{signal,passive:true,capture:true});
  bar.addEventListener('pointerdown',e=>{if(e.target.closest('button'))e.preventDefault();},{signal});
  bar.addEventListener('click',e=>{
    const btn=e.target.closest('button');
    if(!btn||btn.hidden||bar.hidden||!picked)return;
    const hit=picked;picked=null;bar.hidden=true;
    getSelection()?.removeAllRanges();
    action(btn.dataset.selection,hit);
  },{signal});
  signal.addEventListener('abort',()=>{cancelAnimationFrame(frame);bar.hidden=true;},{once:true});
  refresh();
}
