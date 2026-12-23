import {isWeeklyPhrase} from './weekly-phrases.js';

export const selectionTools = '<div class="selection-tools" aria-label="原文选区操作"><small>长按原文选词或划句</small><button type="button" data-selection="meaning" disabled>查词</button><button type="button" data-selection="detail">讲解与追问</button><button type="button" data-selection="pin" disabled>标为重点</button></div>';

// Read both endpoints from the same source element. Offsets also work when
// the selection spans text nodes separated by existing highlights.
export function bindSelection(root, selector, {signal, action, pinned}){
  const bar=root.querySelector('.selection-tools');
  let picked;
  const refresh=()=>{
    const s=window.getSelection(), range=s?.rangeCount?s.getRangeAt(0):null;
    const node=range?.startContainer,el=(node?.nodeType===1?node:node?.parentElement)?.closest(selector);
    const raw=range?.toString()||'', quote=raw.trim();
    picked=null;
    if(el&&root.contains(el)&&el.contains(range.endContainer)&&quote&&/[a-z]/i.test(quote)){
      const before=range.cloneRange();before.selectNodeContents(el);before.setEnd(node,range.startOffset);
      const start=before.toString().length+raw.indexOf(quote);
      if(el.textContent.slice(start,start+quote.length)===quote)picked={el,quote,start};
    }
    bar.querySelector('[data-selection=meaning]').disabled=!picked||!isWeeklyPhrase(el.textContent,quote);
    const pin=bar.querySelector('[data-selection=pin]');pin.disabled=!picked;
    pin.textContent=picked&&pinned(picked)?'取消重点':'标为重点';
  };
  document.addEventListener('selectionchange',refresh,{signal});
  bar.onpointerdown=e=>{if(e.target.closest('button'))e.preventDefault();};
  bar.onclick=e=>{const btn=e.target.closest('button');if(btn&&!btn.disabled)action(btn.dataset.selection,picked);};
  refresh();
}
