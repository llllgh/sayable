import { $, esc, toast } from './ui.js';
import {navigation} from './design-system.js';

export function selectArticles(app, rows, {title, subtitle, cancel, actions}) {
  const selected=new Set();
  const parent=app.dataset.route||'home';
  navigation({title,parent,backLabel:({storage:'存储',archive:'归档'})[parent]||'书架',onBack:cancel});
  app.innerHTML=`<section class="view book-picker">
    <div class="picker-tools"><label><input type="checkbox" data-all>全选</label><span role="status" aria-live="polite"></span></div>
    ${rows.map(row=>`<label class="picker-row"><input type="checkbox" data-id="${esc(row.id)}"><span><strong>${esc(row.title)}</strong><small>${esc(subtitle(row))}</small></span></label>`).join('')}
    <div class="ds-actions picker-actions">${actions.map((a,i)=>`<button type="button" class="btn ${i?'btn-ghost':'btn-pri'}" data-action="${i}" disabled>${esc(a.label)}</button>`).join('')}</div></section>`;
  const root=$('.book-picker',app), all=$('[data-all]',root), boxes=[...root.querySelectorAll('[data-id]')];
  const buttons=[...root.querySelectorAll('[data-action]')];
  const live=()=>root.isConnected;
  let busy=false;
  function sync() {
    all.disabled=busy;
    for(const box of boxes) box.disabled=busy;
    all.checked=boxes.length>0 && selected.size===boxes.length;
    all.indeterminate=selected.size>0 && !all.checked;
    $('[role=status]',root).textContent='已选 '+selected.size+' 篇';
    for(const b of buttons) b.disabled=busy || !selected.size;
  }
  all.onchange=()=>{for(const box of boxes){box.checked=all.checked;if(all.checked) selected.add(box.dataset.id);else selected.delete(box.dataset.id);}sync();};
  for(const box of boxes) box.onchange=()=>{if(box.checked) selected.add(box.dataset.id);else selected.delete(box.dataset.id);sync();};
  for(const b of buttons) b.onclick=async()=>{
    if(busy || !selected.size) return;
    busy=true;sync();
    try {await actions[Number(b.dataset.action)].run([...selected], live);}
    catch(e) {if(live()) toast(e.message || '操作失败，请重试');}
    finally{busy=false;if(live()) sync();}
  };
  sync();
  window.scrollTo(0,0);
}
