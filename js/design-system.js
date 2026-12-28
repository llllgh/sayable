import {esc} from './ui.js';

// Markup slots and `data` attributes are trusted templates. Text arguments are escaped.
export const page = (content, classes='') => `<section class="view ds-page ${classes}">${content}</section>`;
export const heading = (title, actions='') => `<header class="ds-heading"><h1>${esc(title)}</h1>${actions}</header>`;
export const actionRow = content => `<div class="ds-actions">${content}</div>`;
const filePlus='<svg class="ic" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z M14 2v6h6 M12 12v6 M9 15h6"/></svg>';
export function action(label, {variant='secondary', id='', href='', submit=false, disabled=false, icon}={}) {
  const cls = {primary:'btn btn-pri', secondary:'btn btn-ghost', quiet:'btn-text', danger:'btn danger'}[variant];
  const attrs = `class="${cls}"${id?` id="${esc(id)}"`:''}`;
  const content=(icon==='file-plus'?filePlus:'')+esc(label);
  if (href) return `<a ${attrs} href="${esc(href)}">${content}</a>`;
  return `<button ${attrs} type="${submit?'submit':'button'}"${disabled?' disabled':''}>${content}</button>`;
}
export function field(label, control, {hint='', forId=''}={}) {
  return `<div class="ds-field"><label for="${esc(forId)}">${esc(label)}</label>${control}${hint?`<small id="${esc(forId)}-hint">${esc(hint)}</small>`:''}</div>`;
}
export function choiceRow(label, hint, input) {
  return `<label class="ds-choice">${input}<span>${esc(label)}${hint?`<small>${esc(hint)}</small>`:''}</span></label>`;
}
export function navRow(title, {hint='',id='',data=''}={}) {
  return `<button type="button" class="account-row"${id?` id="${esc(id)}"`:''} ${data}><span><b>${esc(title)}</b>${hint?`<small>${esc(hint)}</small>`:''}</span><span class="ds-chevron" aria-hidden="true"></span></button>`;
}
export const group = content => `<div class="account-group">${content}</div>`;

export function overflowMenu(id,label,items) {
  const target=esc(id);
  return `<span class="ds-overflow"><button type="button" class="ds-more" popovertarget="${target}" aria-label="${esc(label)}" aria-haspopup="menu" aria-expanded="false"><svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor" aria-hidden="true"><circle cx="12" cy="5" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="12" cy="19" r="1.8"/></svg></button><span popover id="${target}" role="menu" aria-label="${esc(label)}" class="ds-menu">${items.map(([key,text,danger])=>`<button type="button" role="menuitem" tabindex="-1" data-command="${esc(key)}"${danger?' class="danger"':''}>${esc(text)}</button>`).join('')}</span></span>`;
}
export function bindOverflow(root,choose) {
  const trigger=root.querySelector('.ds-more'),menu=root.querySelector('.ds-menu');
  const buttons=[...menu.querySelectorAll('[role=menuitem]')];
  menu.onbeforetoggle=e=>trigger.setAttribute('aria-expanded',String(e.newState==='open'));
  menu.ontoggle=()=>{
    if(!menu.matches(':popover-open'))return;
    // Place against the triggering article even in WebViews without CSS anchors.
    const r=trigger.getBoundingClientRect(),pad=8;
    menu.style.left=Math.max(pad,Math.min(r.right-menu.offsetWidth,innerWidth-menu.offsetWidth-pad))+'px';
    menu.style.top=Math.max(pad,Math.min(r.bottom+menu.offsetHeight+pad<=innerHeight?r.bottom:r.top-menu.offsetHeight,innerHeight-menu.offsetHeight-pad))+'px';
    buttons[0]?.focus({preventScroll:true});
  };
  // While scrolling or resizing, don't leave a detached menu floating over another row.
  const dismiss=()=>{if(menu.matches(':popover-open'))menu.hidePopover();};
  menu.addEventListener('beforetoggle',e=>{
    const method=e.newState==='open'?'addEventListener':'removeEventListener';
    window[method]('scroll',dismiss);window[method]('resize',dismiss);
  });
  menu.onclick=e=>{
    const item=e.target.closest('[data-command]');if(!item)return;
    dismiss();trigger.focus({preventScroll:true});choose(item.dataset.command);
  };
  menu.onkeydown=e=>{
    const i=buttons.indexOf(document.activeElement),n=buttons.length;
    const j={ArrowDown:(i+1)%n,ArrowUp:(i+n-1)%n,Home:0,End:n-1}[e.key];
    if(j!==undefined){e.preventDefault();buttons[j].focus();}
    else if(e.key==='Tab'){dismiss();trigger.focus({preventScroll:true});}
  };
}
export const detailRoutes = {
  import:['导入文章','home','书架'], archive:['已归档','home','书架'],
  profile:['个人资料','me','我的'],usage:['调用用量','me','我的'],storage:['存储空间','me','我的']
};
// Route titles and transient children (picker/preparation) share one physical bar.
export function navigation({title='',parent='',backLabel='',onBack=null,reader=false}={}) {
  const bar=document.querySelector('#topbar'),back=bar.querySelector('#nav-back');
  bar.dataset.kind = reader?'reader':title?'detail':'root';
  bar.querySelector('.tb-title').hidden=Boolean(title||reader);
  back.hidden=!(title||reader); back.href='#'+(parent||'home');
  back.setAttribute('aria-label','返回'+backLabel);
  back.querySelector('span').textContent=backLabel;
  back.onclick=onBack ? e=>{e.preventDefault();onBack();}:null;
  const name=bar.querySelector('.nav-title');name.hidden=!title;name.textContent=title;
  bar.querySelector('.reading-nav-title').hidden=!reader;
  bar.querySelector('#reader-options').hidden=true;
}
export function routeNavigation(route) {
  if(route.startsWith('read/')) return navigation({reader:true,parent:'home',backLabel:'书架'});
  const [title,parent,backLabel]=detailRoutes[route]||[];
  navigation({title,parent,backLabel});
}
